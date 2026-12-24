import {
  packageLimit,
  readPackage,
  type Access,
  type Package,
} from "../branded/app";
import { light, type Opened } from "../branded/messages";
import { brandSession, type Area } from "../branded/session";
import { describeCapability } from "../extension/capabilities.js";
import { actionTitle, serviceName } from "./integrations/describe";
import { json } from "./integrations/execute";
import type { Operation } from "./integrations/types";
import { canonical } from "./integrations/validate";

// Apps of businesses, opened from a link on one site. Each is kept as the site
// delivered it, apart from the library of apps the person makes and edits.

declare const __SITE__: string;
// Set when Tansy is built (TANSY_SITE). Empty turns links off.
export const site = typeof __SITE__ === "undefined" ? "" : __SITE__;

export const isShare = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{4,64}$/.test(value);

export type Linked = {
  share: string;
  addedAt: number;
  app: Package; // what the person agreed to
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

const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
const list = (items: Iterable<string>) =>
  new Intl.ListFormat("en").format(new Set(items));

// Worded from what the app may do, never by the app.
function describe({ service, operations, capabilities }: Access) {
  const used = new Set(
    capabilities.map(
      (capability) => operations[capability.split(":")[2] ?? ""]?.effect,
    ),
  );
  const parts = capabilities
    .filter((capability) => capability.startsWith("read:"))
    .map((capability) => lower(describeCapability(capability)!));
  const verbs = [used.has("read") && "read", used.has("write") && "change"];
  const verb = verbs.filter(Boolean).join(" and ");
  if (verb) parts.unshift(`${verb} your ${serviceName(service.id)} data`);
  return parts.length ? `It can ${list(parts)}.` : "";
}

// Everything the person agrees to, each with its words.
function scope({ service, operations, capabilities }: Access) {
  const { origin, oauth } = service;
  // The effect is Tansy's to say; the title is only the app's name for it.
  const titled = (op: Operation) =>
    `${op.effect === "read" ? "read" : "change"} data with “${actionTitle(op)}”`;
  return new Map<string, string>([
    ...capabilities.map((capability): [string, string] => {
      const operation = operations[capability.split(":")[2] ?? ""];
      return [
        capability,
        operation
          ? titled(operation)
          : lower(describeCapability(capability) ?? capability),
      ];
    }),
    ...Object.values(operations).map((op): [string, string] => [
      `${op.effect} ${op.method} ${op.path}`,
      titled(op),
    ]),
    ...[origin, oauth!.authorize, oauth!.token, oauth!.register].map(
      (url): [string, string] => [
        new URL(url).origin,
        "connect to " + new URL(url).host,
      ],
    ),
  ]);
}
function added(before: Access, after: Access) {
  const agreed = scope(before);
  return [...scope(after)].flatMap(([key, words]) =>
    agreed.has(key) ? [] : [words],
  );
}

const locked = <T>(share: string, work: () => Promise<T>) =>
  navigator.locks.request(recordKey(share), work) as Promise<T>;
const save = (linked: Linked) =>
  browser.storage.local.set({ [recordKey(linked.share)]: linked });

async function download(share: string) {
  const response = await fetch(`${site}/a/${share}/app.json`, {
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
  return readPackage(await json(response, packageLimit)).package;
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
      if (!now) return save({ share, addedAt: Date.now(), app });
      const waits =
        added(now.app.access, app.access).length > 0 &&
        (await sessionOf(now).signedIn());
      if (!waits) {
        await save({ share, addedAt: now.addedAt, app });
        return release(now.app);
      }
      const same = canonical(now.update?.app) === canonical(app);
      if (!same) await save({ ...now, update: { at: Date.now(), app } });
    });
  })().finally(() => downloads.delete(share));
  downloads.set(share, work);
  return work;
}

// The light build asks Chrome for an app's sites when the person signs in, and
// gives back the ones no other app uses. Its own site is not among them.
async function release(before: Package) {
  if (!light) return;
  const used = (await linkedApps()).flatMap(({ app, update }) =>
    [app, ...(update ? [update.app] : [])].flatMap(
      (app) => readPackage(app).hosts,
    ),
  );
  const origins = readPackage(before).hosts.filter(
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
    console.warn("Tansy could not add the app of this link.", error);
    throw Error("This app is not available right now.");
  }
}

// What the panel shows. The kept copy serves when the site is slow or away.
export async function openLinked(share: string): Promise<Opened> {
  if (await find(share))
    await Promise.race([
      refresh(share, false).catch((error) => console.warn(error)),
      new Promise((resolve) => setTimeout(resolve, 2500)),
    ]);
  else await install(share);
  let linked = await find(share);
  if (!linked) throw Error("This app was removed.");
  // Nobody is signed in, so the sign-in screen asks for all of it.
  if (linked.update && !(await sessionOf(linked).signedIn())) {
    await approve(share, linked.update.at);
    linked = (await find(share))!;
  }
  const { app, update } = linked;
  const { shell, app: tool, hosts } = readPackage(app);
  return {
    shell: { ...shell, icon: iconOf(app), can: describe(app.access) },
    app: tool,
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
export const iconOf = ({ icon }: Package) =>
  "data:image/svg+xml," + encodeURIComponent(icon);

// `at` names the version whose access was on screen.
export const approve = (share: string, at: number) =>
  locked(share, async () => {
    const linked = await find(share);
    if (linked?.update?.at !== at) return;
    await save({ share, addedAt: linked.addedAt, app: linked.update.app });
    await release(linked.app);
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
export const forget = (windowId: number) =>
  browser.storage.session.remove(choiceOf(windowId));
export function onShown(windowId: number, changed: () => void) {
  browser.storage.session.onChanged.addListener((changes) => {
    if (choiceOf(windowId) in changes) changed();
  });
}

// Its sign-in, its data and the app itself go. As after any sign-out, only the
// registration of the client stays.
export async function removeLinked(share: string) {
  const linked = await find(share);
  await locked(share, () => browser.storage.local.remove(recordKey(share)));
  if (linked) await sessionOf(linked).signOut();
  sessions.delete(share);
  const { local, session } = browser.storage;
  const choices = Object.entries(await session.get()).filter(
    ([key, value]) => key.startsWith(choice + ":") && value === share,
  );
  await session.set(Object.fromEntries(choices.map(([key]) => [key, ""])));
  if ((await local.get(choice))[choice] === share) await local.remove(choice);
  if (linked) await release(linked.app);
}
