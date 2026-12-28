import { accountKey } from "../branded/accounts";
import {
  connections,
  everySite,
  ideaFile,
  ideaLimit,
  isShare,
  operationOf,
  packageLimit,
  readIdeaCode,
  readPackage,
  type Access,
  type Idea,
  type Package,
  type Theme,
} from "../branded/app";
import { light, type Off, type Opened } from "../branded/messages";
import { hasOpenTabs } from "../branded/pages";
import { brandSession, type Area } from "../branded/session";
import { describeCapability } from "../extension/capabilities.js";
import {
  actionTitle,
  listOf as list,
  serviceName,
  siteOf as pagesOf,
} from "./integrations/describe";
import { json } from "./integrations/execute";
import type { Operation } from "./integrations/types";
import { canonical, record } from "./integrations/validate";

// Apps of businesses, opened from a link on one site. Each is kept as the site
// delivered it, apart from the library of apps the person makes and edits.

declare const __SITE__: string;
// Set when Tansy is built (TANSY_SITE). Empty turns links off.
export const site = typeof __SITE__ === "undefined" ? "" : __SITE__;

export { isShare };

export type Linked = {
  share: string;
  addedAt: number;
  rev?: string; // another one each time this is saved
  // What the person agreed to. While the site has the app turned off this has
  // no code: the rest says what comes back without asking again.
  app: Package;
  disabled?: true;
  agreed?: true; // only for an app with no service, where no sign-in says it
  update?: { at: number; app: Package }; // waits for their approval
};

const recordKey = (share: string) => "linked:" + share;
export const isLinkedKey = (key: string) => /^linked:[\w-]+$/.test(key);

export async function find(share: string) {
  const key = recordKey(share);
  return (await browser.storage.local.get(key))[key] as Linked | undefined;
}
export async function linkedApps() {
  const { local } = browser.storage;
  const keys = (await local.getKeys()).filter(isLinkedKey);
  return Object.values(await local.get(keys)) as Linked[];
}

// Every app has its own corner of Chrome's storage: sign-in, account and data.
function area(share: string) {
  const { local } = browser.storage;
  const prefix = recordKey(share) + ":";
  const rename = (items: object, change: (key: string) => string) =>
    Object.fromEntries(
      Object.entries(items).map(([key, value]) => [change(key), value]),
    );
  return {
    get: async (key: string) =>
      rename(await local.get<Record<string, unknown>>(prefix + key), (name) =>
        name.slice(prefix.length),
      ),
    set: (items: object) => local.set(rename(items, (key) => prefix + key)),
    remove: (keys: string | string[]) =>
      local.remove([keys].flat().map((key) => prefix + key)),
    getKeys: async () =>
      (await local.getKeys())
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(prefix.length)),
  } as unknown as Area;
}

// Kept while the worker runs, so a second click finds the open sign-in.
const sessions = new Map<
  string,
  { access: string; session: ReturnType<typeof brandSession> }
>();
function sessionOf({ share, app }: Linked) {
  const access = canonical(app.access);
  const kept = sessions.get(share);
  if (kept?.access === access) return kept.session;
  const session = brandSession({
    access: app.access,
    clientName: app.name + " in Tansy",
    storage: area(share),
    app: share,
  });
  sessions.set(share, { access, session });
  return session;
}
export async function linkedSession(share: string) {
  const linked = await find(share);
  if (!linked) throw Error("AUTH_EXPIRED");
  return sessionOf(linked);
}
const signsIn = ({ access }: Package) => connections(access).length > 0;
// Whether the person agreed to what the app can do, and still does.
export const isActive = async (linked: Linked) =>
  signsIn(linked.app) ? sessionOf(linked).active() : !!linked.agreed;

export const connects = (linked: Linked, service: string) =>
  sessionOf(linked).signedIn(service);

// Whether a version with more access has to wait for them.
const hasSaid = async (linked: Linked) =>
  (await isActive(linked)) || sessionOf(linked).asking();

// For the app itself, in the panel and in pages. The person's own versions keep
// using linkedSession.
export async function panelSession(share: string, type?: string) {
  const linked = await find(share);
  if (!linked) throw Error("AUTH_EXPIRED");
  if (linked.disabled && type !== "signOut") throw Error("APP_DISABLED");
  if (!signsIn(linked.app) && !linked.agreed) throw Error("ACCESS_DENIED");
  return sessionOf(linked);
}

const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const onItsOwn = "open those pages and go through them on its own";
const everyVisit = (sites: string) => `change ${sites} on every visit`;

const verbs = { read: "read", write: "change" };
const dataOf = (doing: string, service: string) =>
  `${doing} your ${serviceName(service)} data`;

// Worded from what the app may do, never by the app.
function describe(access: Access): string[] {
  const { capabilities, sites, visits } = access;
  const parts = connections(access).flatMap(({ service: { id } }) => {
    const used = new Set(
      capabilities.map((capability) => {
        const [, service, action = ""] = capability.split(":");
        return service === id && operationOf(access, id, action)?.effect;
      }),
    );
    const doing = (["read", "write"] as const)
      .filter((effect) => used.has(effect))
      .map((effect) => verbs[effect]);
    return doing.length ? [dataOf(doing.join(" and "), id)] : [];
  });
  parts.push(
    ...capabilities
      .filter((capability) => capability.startsWith("read:"))
      .map((capability) => lower(describeCapability(capability)!)),
  );
  if (sites) parts.push(`read and change pages on ${list(sites.map(pagesOf))}`);
  if (capabilities.includes("tabs")) parts.push(onItsOwn);
  if (visits) parts.push(everyVisit(list(visits.map(pagesOf))));
  return parts.map(upper);
}

// Everything the person agrees to, each with its words. A service they do not
// have yet (`known`) is one thing to them, whatever its operations.
function scope(access: Access, known?: string[]) {
  const { capabilities, sites = [], visits = [] } = access;
  const all = connections(access);
  // The effect is Tansy's to say; the title is only the app's name for it.
  const titled = (service: string, op: Operation) =>
    known && !known.includes(service)
      ? dataOf(verbs[op.effect], service)
      : `${verbs[op.effect]} ${all.length > 1 ? serviceName(service) + " " : ""}data with “${actionTitle(op)}”`;
  return new Map<string, string>([
    ...sites.map((pattern): [string, string] => [
      "page " + pattern,
      "read and change pages on " + pagesOf(pattern),
    ]),
    ...visits.map((pattern): [string, string] => [
      "visit " + pattern,
      everyVisit(pagesOf(pattern)),
    ]),
    ...capabilities.flatMap((capability): [string, string][] => {
      // Its sites say it.
      if (capability === "pages") return [];
      if (capability === "tabs") return [[capability, onItsOwn]];
      const [, service = "", action = ""] = capability.split(":");
      const operation = operationOf(access, service, action);
      return [
        [
          capability,
          operation
            ? titled(service, operation)
            : lower(describeCapability(capability) ?? capability),
        ],
      ];
    }),
    ...all.flatMap(({ service: { id, origin, oauth }, operations }) => [
      ...Object.values(operations).map((op): [string, string] => [
        `${id} ${op.effect} ${op.method} ${op.path}`,
        titled(id, op),
      ]),
      ...[origin, oauth!.authorize, oauth!.token, oauth!.register].map(
        (url): [string, string] => [
          new URL(url).origin,
          "connect to " + new URL(url).host,
        ],
      ),
    ]),
  ]);
}
function added(before: Access, after: Access) {
  const agreed = scope(before);
  // Every website covers any other.
  const covered = (key: string) =>
    agreed.has(key) ||
    (/^(page|visit) /.test(key) &&
      agreed.has(key.split(" ")[0] + " " + everySite));
  const known = connections(before).map(({ service }) => service.id);
  return [...scope(after, known)].flatMap(([key, words]) =>
    covered(key) ? [] : [words],
  );
}

const locked = <T>(share: string, work: () => Promise<T>) =>
  navigator.locks.request(recordKey(share), work) as Promise<T>;
const save = (linked: Linked) =>
  browser.storage.local.set({
    [recordKey(linked.share)]: { ...linked, rev: crypto.randomUUID() },
  });

// Puts a version in the place of the one the person has. Every service in both
// keeps its sign-in and its account, and the app keeps its data.
async function replace(now: Linked, app: Package, agreed: boolean) {
  const { share, addedAt } = now;
  const session = sessionOf(now);
  const saved = area(share);
  const next = connections(app.access).map(({ service }) => service.id);
  const before = connections(now.app.access).map(({ service }) => service.id);
  const moved: string[] = [];
  for (const id of before.filter((id) => next.includes(id))) {
    const from = accountKey(now.app.access, id);
    const to = accountKey(app.access, id);
    const chosen = (await saved.get(from))[from];
    if (from === to || chosen === undefined) continue;
    await saved.set({ [to]: chosen });
    moved.push(from);
  }
  await save({
    share,
    addedAt,
    app,
    ...(agreed && !signsIn(app) ? { agreed } : {}),
  });
  await saved.remove(moved);
  for (const id of before.filter((id) => !next.includes(id)))
    await session.signOut(id);
  await release(now.app);
}

// The app as the site has it now, or nothing when the site turned it off. Only
// that exact answer does: any failure throws, and the kept copy goes on.
async function download(share: string) {
  const answer = await fetchFile(share, "app.json", packageLimit);
  if (record(answer) && answer.format === 1 && answer.disabled === true) return;
  return readPackage(answer).package;
}
async function fetchFile(share: string, file: string, limit: number) {
  // The site can ask people with an old Tansy to update it.
  const { version } = browser.runtime.getManifest();
  const response = await fetch(`${site}/a/${share}/${file}?tansy=${version}`, {
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    cache: "no-cache",
    signal: AbortSignal.timeout(10_000),
  });
  if (
    !response.ok ||
    !response.headers.get("content-type")?.startsWith("application/json")
  )
    throw Error("The site answered " + response.status);
  return (await json(response, limit)) as unknown;
}

// The code of an idea, only as the listing the person saw describes it.
export async function downloadIdea(share: string, idea: Idea) {
  // JSON takes more characters than the code it carries.
  const file = ideaFile(idea.id);
  const answer = await fetchFile(share, file, ideaLimit * 3).catch((error) => {
    console.warn(error);
    throw Error(
      `“${idea.title}” could not be downloaded. Check your connection and try again.`,
    );
  });
  const html = readIdeaCode(answer, idea);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(html),
  );
  const hash = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  // The site can change between the listing and this.
  if (hash !== idea.app!.hash)
    throw Error(`“${idea.title}” does not match its listing. Try again.`);
  return html;
}

const downloads = new Map<string, Promise<void>>();
// Takes what the site serves now. An app that wants more than the person agreed
// to waits next to the one they have.
function refresh(share: string, install: boolean) {
  const busy = downloads.get(share);
  if (busy) return busy;
  const work = (async () => {
    const app = await download(share);
    await locked(share, async () => {
      const now = await find(share);
      // Removed while the site answered.
      if (!now && !install) return;
      if (!app) {
        if (!now) throw Error("APP_DISABLED");
        if (now.disabled) return;
        // The code goes. The sign-in and what the person saved are theirs, and
        // stay until they remove the app.
        const { page: _, ideas: __, ...known } = now.app;
        const { update: ___, ...rest } = now;
        return save({ ...rest, app: { ...known, html: "" }, disabled: true });
      }
      if (!now) return save({ share, addedAt: Date.now(), app });
      if (!now.update && !now.disabled && canonical(now.app) === canonical(app))
        return;
      if (!(await hasSaid(now)) || !added(now.app.access, app.access).length)
        return replace(now, app, await isActive(now));
      const same = canonical(now.update?.app) === canonical(app);
      const { disabled, ...on } = now;
      if (!same || disabled)
        await save({ ...on, update: { at: Date.now(), app } });
    });
  })().finally(() => downloads.delete(share));
  downloads.set(share, work);
  return work;
}

const hostsOf = (app: Package) => (app.html ? readPackage(app).hosts : []);

// The light build asks Chrome for an app's sites when the person signs in, and
// gives back the ones no other app uses. Its own site is not among them.
async function release(before: Package) {
  if (!light) return;
  const used = (await linkedApps()).flatMap(({ app, update }) =>
    [app, ...(update ? [update.app] : [])].flatMap(hostsOf),
  );
  const origins = hostsOf(before).filter(
    (host) => host !== site + "/*" && !used.includes(host),
  );
  if (origins.length) await browser.permissions.remove({ origins });
}

// Adds the app when it is new.
export async function install(share: string) {
  if (await find(share)) return;
  try {
    await refresh(share, true);
  } catch (error) {
    if (error instanceof Error && error.message === "APP_DISABLED") throw error;
    console.warn("Tansy could not add the app of this link.", error);
    throw Error("This app is not available right now.");
  }
}

// What the panel shows. The kept copy serves when the site is slow or away.
export async function openLinked(share: string): Promise<Opened | Off> {
  if (await find(share))
    await Promise.race([
      refresh(share, false).catch((error) => console.warn(error)),
      new Promise((resolve) => setTimeout(resolve, 2500)),
    ]);
  else
    try {
      await install(share);
    } catch (error) {
      if ((error as Error).message === "APP_DISABLED") return { off: true };
      throw error;
    }
  let linked = await find(share);
  if (!linked) throw Error("This app was removed.");
  // Nobody is signed in, so the first screen asks for all of it.
  if (linked.update && !(await hasSaid(linked))) {
    await approve(share, linked.update.at, false);
    linked = (await find(share))!;
  }
  const { app, update, rev } = linked;
  if (linked.disabled) {
    const shell = { name: app.name, theme: themeOf(app), icon: iconOf(app) };
    return { off: true, rev, shell };
  }
  // Turned on again with more access: there is no older code, and the screen
  // that asks for it runs none.
  const { shell, app: tool, hosts } = readPackage(app.html ? app : update!.app);
  return {
    rev,
    shell: {
      ...shell,
      theme: themeOf(app),
      icon: iconOf(app),
      can: describe(app.access),
    },
    app: { ...tool, theme: themeOf(app) },
    ...(!signsIn(app) && !linked.agreed ? { ask: true } : {}),
    ...(light ? { hosts, others: (await linkedApps()).length > 1 } : {}),
    ...(update
      ? {
          update: {
            at: update.at,
            adds: list(added(app.access, update.app.access)),
            ...(light ? { hosts: readPackage(update.app).hosts } : {}),
          },
        }
      : {}),
  };
}
// A business brings its accent. Inside Tansy the app is as light as the rest of
// the panel. The light build is only a frame around the app.
export const themeOf = ({ theme }: Package): Theme =>
  light ? theme : { accent: theme.accent, mode: "light" };
export const iconOf = ({ icon }: Package) =>
  "data:image/svg+xml," + encodeURIComponent(icon);

// Asks the site again, for a panel that stays open.
export const check = (share: string) => refresh(share, false);
export const working = (share: string) => hasOpenTabs(share);

// `at` names the version whose access was on screen.
export const approve = (share: string, at: number, agreed = true) =>
  locked(share, async () => {
    const linked = await find(share);
    if (linked?.update?.at !== at) return;
    await replace(linked, linked.update.app, agreed);
  });

// The first screen of an app with no sign-in. `rev` is the version it described.
export const agree = (share: string, rev?: string) =>
  locked(share, async () => {
    const linked = await find(share);
    if (!linked || linked.disabled || linked.rev !== rev) return;
    await save({ ...linked, agreed: true });
  });

// Which app a window's panel shows. Each window keeps its own choice, and a new
// one starts with the last choice made. Empty is Tansy itself. The light build
// has little else to show: it opens the only app, or lists them when there are
// several, each time the panel opens.
const choice = "linkedPanel";
const choiceOf = (windowId: number) => choice + ":" + windowId;
export async function shown(windowId: number) {
  const key = choiceOf(windowId);
  const { local, session } = browser.storage;
  const own = (await session.get(key))[key] as string | undefined;
  if (light) {
    const apps = await linkedApps();
    const share = own || (apps.length === 1 ? apps[0]!.share : "");
    // The full Tansy starts with this one if it takes over.
    if (share) await local.set({ [choice]: share });
    return share;
  }
  if (own !== undefined) return own;
  const last = (await local.get(choice))[choice] as string | undefined;
  const share = last && (await find(last)) ? last : "";
  await session.set({ [key]: share });
  return share;
}
export async function show(windowId: number, share = "") {
  await browser.storage.session.set({ [choiceOf(windowId)]: share });
  await browser.storage.local.set({ [choice]: share });
}
// The app whose actions are on screen. Its panel waits behind them, with what
// the person wrote in it.
const asideOf = (windowId: number) => "linkedAside:" + windowId;
export const setAside = (windowId: number, share: string) =>
  browser.storage.session.set({ [asideOf(windowId)]: share });
export const endAside = (windowId: number) =>
  browser.storage.session.remove(asideOf(windowId));
export async function aside(windowId: number) {
  const key = asideOf(windowId);
  return (await browser.storage.session.get(key))[key] as string | undefined;
}
export function onAsideEnd(windowId: number, share: string, ended: () => void) {
  const changed = (
    changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
  ) => {
    const change = changes[asideOf(windowId)];
    if (change?.oldValue === share && !change.newValue) ended();
  };
  browser.storage.session.onChanged.addListener(changed);
  return () => browser.storage.session.onChanged.removeListener(changed);
}
export const forget = (windowId: number) =>
  browser.storage.session.remove([choiceOf(windowId), asideOf(windowId)]);
export function onShown(windowId: number, changed: () => void) {
  browser.storage.session.onChanged.addListener((changes) => {
    if (choiceOf(windowId) in changes || asideOf(windowId) in changes)
      changed();
  });
}

// The ideas of an app open by themselves once: true only the first time.
const offered = "offered";
export async function offerOnce(share: string) {
  const own = area(share);
  if ((await own.get(offered))[offered]) return false;
  await own.set({ [offered]: true });
  return true;
}

// Its sign-in, its data and the app itself go. As after any sign-out, only the
// registration of the client stays.
export async function removeLinked(share: string) {
  const linked = await find(share);
  await locked(share, () => browser.storage.local.remove(recordKey(share)));
  if (linked) await sessionOf(linked).signOut();
  await area(share).remove(offered);
  sessions.delete(share);
  const { local, session } = browser.storage;
  const choices = Object.entries(await session.get()).filter(
    ([key, value]) => key.startsWith(choice + ":") && value === share,
  );
  await session.set(Object.fromEntries(choices.map(([key]) => [key, ""])));
  if ((await local.get(choice))[choice] === share) await local.remove(choice);
  if (linked) await release(linked.app);
}
