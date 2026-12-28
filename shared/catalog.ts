import type { App } from "./apps";

export const catalogKey = "appCatalog";
export type Versioned<R> = R & {
  id: string;
  previous?: R;
  createdAt: number;
  updatedAt: number;
};

export type HtmlRevision = {
  version: number;
  name: string;
  description?: string;
  html: string;
  surface: "page" | "panel" | "background";
  capabilities: string[];
};
// The idea of a linked app that this one was added from. `at` is the edit that
// brought it, so any later one is the person's own.
export type Origin = {
  share: string;
  idea: string;
  version: string;
  at: number;
};
export type HtmlApp = Versioned<HtmlRevision> & {
  kind: "html";
  source?: string;
  from?: Origin;
};
export type SiteApp = App & { kind: "site"; surface: "page" };
export type CatalogApp = SiteApp | HtmlApp;
export type Catalog = { version: 1; apps: CatalogApp[] };

// Keep original IDs for registrations, chat links, grants and private storage.
// HTML IDs already reserve "::", including names from folders and templates.
const sitePrefix = "site::";
export const siteKey = (id: string) => sitePrefix + id;
export const isSiteKey = (key: string) => key.startsWith(sitePrefix);
export const appKey = (app: Pick<CatalogApp, "kind" | "id">) =>
  app.kind === "site" ? siteKey(app.id) : app.id;

// Chrome storage may reorder object keys, including nested feature checks.
// Keep array order meaningful without losing the undo slot to a no-op edit.
function signature(revision: object) {
  return JSON.stringify(revision, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  );
}

// Identity, access, installation state and timestamps never roll back. Keep
// just the opposite revision so repeated restores swap undo and redo.
export function nextVersion<R extends { version: number }>(
  before: Versioned<R> | undefined,
  candidate: R,
  snapshot: (revision: R) => R,
  restore: boolean,
  id = before?.id ?? crypto.randomUUID(),
): Versioned<R> {
  const saved = before?.previous;
  if (restore && !saved) throw new Error("No previous version.");
  const prior = before && snapshot(before);
  const edited = prior && signature(prior) !== signature(candidate);
  const now = Math.max(Date.now(), (before?.updatedAt ?? 0) + 1);
  const version = edited
    ? Math.max(prior.version, saved?.version ?? 0) + 1
    : candidate.version;
  return {
    ...(restore && saved ? saved : { ...candidate, version }),
    id,
    previous: restore || edited ? prior : saved,
    createdAt: before?.createdAt ?? now,
    updatedAt: now,
  };
}

function htmlSnapshot(app: HtmlRevision): HtmlRevision {
  const { version, name, description, html, surface, capabilities } = app;
  return { version, name, description, html, surface, capabilities };
}

export function nextHtmlApp(
  before: HtmlApp | undefined,
  fields: Omit<HtmlRevision, "version"> & {
    id: string;
    source?: string;
    from?: Omit<Origin, "at">;
  },
  restore = false,
): HtmlApp {
  if (before && before.id !== fields.id) throw new Error("App ID changed.");
  const candidate = htmlSnapshot({ ...fields, version: before?.version ?? 1 });
  const next = nextVersion(before, candidate, htmlSnapshot, restore, fields.id);
  const from = fields.from
    ? { ...fields.from, at: next.updatedAt }
    : before?.from;
  return {
    ...next,
    kind: "html",
    source: fields.source ?? before?.source ?? "chat",
    ...(from ? { from } : {}),
  };
}

export const localStorageArea = () =>
  (
    (globalThis as typeof globalThis & { chrome?: typeof browser }).chrome ??
    browser
  ).storage.local;

// The site adapter and the SDK worker serialize their own lifecycle work.
// Only migration and the final catalog merge share this cross-context lock.
let pending = Promise.resolve();
async function locked<T>(action: () => Promise<T>): Promise<T> {
  if (globalThis.navigator?.locks)
    return await navigator.locks.request("tansy-catalog", action);
  // Node fixtures without Web Locks share one process.
  const result = pending.then(action);
  pending = result.then(
    () => {},
    () => {},
  );
  return result;
}

function siteRecord(app: App): SiteApp {
  return { ...app, kind: "site", surface: "page" };
}

function migrate(
  sites: App[] = [],
  tools: Record<string, HtmlApp> = {},
): CatalogApp[] {
  if (
    !Array.isArray(sites) ||
    !tools ||
    typeof tools !== "object" ||
    Array.isArray(tools)
  )
    throw new Error("Cannot migrate invalid app storage.");
  const apps: CatalogApp[] = sites.map((app) =>
    siteRecord({
      ...app,
      version: app.version ?? 1,
      features: app.features ?? [],
    }),
  );
  for (const [id, tool] of Object.entries(tools)) {
    if (!tool || (tool.id != null && tool.id !== id) || id.includes("::"))
      throw new Error("Cannot migrate an invalid HTML app ID.");
    apps.push({
      ...tool,
      id,
      kind: "html",
      version: tool.version ?? 1,
      createdAt: tool.createdAt ?? tool.updatedAt,
    });
  }
  const keys = new Set(apps.map(appKey));
  if (keys.size !== apps.length || apps.some((app) => !app.id))
    throw new Error("Duplicate or missing app ID.");
  return apps;
}

// A committed catalog is authoritative even after an interruption between
// set and remove. Never reimport old rows, which could undo edits or deletions.
async function load(): Promise<CatalogApp[]> {
  const local = localStorageArea();
  const legacy = ["apps", "tools"];
  const stored = await local.get([catalogKey, ...legacy]);
  const catalog = stored[catalogKey] as Catalog | undefined;
  if (
    catalog !== undefined &&
    (catalog?.version !== 1 || !Array.isArray(catalog.apps))
  )
    throw new Error(
      "Unsupported app catalog. Update Tansy before editing apps.",
    );
  if (!legacy.some((key) => Object.hasOwn(stored, key)))
    return catalog?.apps ?? [];
  const apps =
    catalog?.apps ??
    migrate(stored.apps as App[], stored.tools as Record<string, HtmlApp>);
  if (!catalog)
    await local.set({ [catalogKey]: { version: 1, apps } satisfies Catalog });
  await local
    .remove(legacy)
    .catch(() => console.warn("Tansy will retry old app storage cleanup."));
  return apps;
}

export function readCatalog() {
  return locked(load);
}

export function getSiteApps(records: CatalogApp[]): App[] {
  return records.flatMap((record) => {
    if (record.kind !== "site") return [];
    const { kind, surface, ...app } = record;
    return [app];
  });
}

export async function readHtmlApps(): Promise<Record<string, HtmlApp>> {
  const apps = await readCatalog();
  return Object.fromEntries(
    apps.filter((a) => a.kind === "html").map((a) => [a.id, a]),
  );
}

function replace(
  kind: CatalogApp["kind"],
  records: CatalogApp[],
  extras?: Record<string, unknown>,
) {
  return locked(async () => {
    const latest = await load();
    const apps = [...latest.filter((entry) => entry.kind !== kind), ...records];
    await localStorageArea().set({
      ...extras,
      [catalogKey]: { version: 1, apps } satisfies Catalog,
    });
  });
}

export function writeSiteApps(apps: App[]) {
  return replace("site", apps.map(siteRecord));
}

export function writeHtmlApps(
  tools: Record<string, HtmlApp>,
  extras?: Record<string, unknown>,
) {
  return replace("html", Object.values(tools), extras);
}
