import {
  connections,
  type Connection,
  type Idea,
  type IdeaService,
} from "../branded/app";
import { command } from "../entrypoints/sidepanel/tool-store";
import { parseTool, withHeader } from "../extension/parse.js";
import { readHtmlApps, type HtmlApp } from "./catalog";
import type { Reference } from "./chat/references";
import { actionTitle } from "./integrations/describe";
import { adopt, integrations, notesGuide } from "./integrations/store";
import {
  check,
  connects,
  downloadIdea,
  find,
  isLinkedKey,
  linkedApps,
  offerOnce,
  setAside,
  show,
  themeOf,
  type Linked,
} from "./linked";

// What an app opened from a link offers to add to Tansy. Each idea becomes an
// ordinary app of the library: it asks for its own access, and the person can
// pause, change or delete it. The light build has no library.

export const isFrom = (app: HtmlApp, share: string, idea?: string) =>
  app.from?.share === share && (!idea || app.from.idea === idea);
export const hasNewer = (app: HtmlApp, idea?: Idea) =>
  !!idea?.app && !!app.from && app.from.version !== idea.version;

// ---------- services of other apps ----------
// The connected app that serves one of them: the one in use now, the one the
// idea names, or any other. Each keeps its own sign-in, and a call goes only
// through the app of its service.
async function providerOf({ id, share }: IdeaService) {
  const used = (await integrations())[id]?.app;
  const apps = await linkedApps();
  const rank = (one: Linked) =>
    one.share === used ? 0 : one.share === share ? 1 : 2;
  for (const one of apps.sort((a, b) => rank(a) - rank(b))) {
    const connection = connections(one.app.access).find(
      ({ service }) => service.id === id,
    );
    if (connection && !one.disabled && (await connects(one, id)))
      return { linked: one, connection };
  }
}
export async function missingServices({ services = [] }: Idea) {
  const found = await Promise.all(services.map(providerOf));
  return services.filter((_, i) => !found[i]);
}

// Services the person is signed in to in a connected app, which the chats and
// the apps of the library do not have yet: see `connect`.
export async function waitingServices() {
  const all = await integrations();
  const found = new Map<string, { id: string; app: string }>();
  for (const one of await linkedApps())
    for (const { service } of connections(one.app.access)) {
      const { id } = service;
      if (one.disabled || Object.hasOwn(all, id) || found.has(id)) continue;
      if (await connects(one, id)) found.set(id, { id, app: one.app.name });
    }
  return [...found.values()];
}

// Lets the library use the services of the app, and the others of an idea. The
// app of each of those has to offer what the idea calls.
async function connect(linked: Linked, idea?: Idea) {
  await adopt(linked.share, connections(linked.app.access));
  const others: Connection[] = [];
  for (const service of idea?.services ?? []) {
    const lacking = (connection?: Connection) =>
      idea!.app?.capabilities.find((capability) => {
        const [, id, action = ""] = capability.split(":");
        return (
          capability.startsWith(`api:${service.id}:`) &&
          id === service.id &&
          !Object.hasOwn(connection?.operations ?? {}, action)
        );
      });
    let provider = await providerOf(service);
    if (provider && lacking(provider.connection)) {
      // Its site may have a newer version by now.
      await check(provider.linked.share).catch(() => {});
      provider = await providerOf(service);
    }
    if (!provider)
      throw Error(`Connect ${service.name} to use “${idea!.title}”.`);
    const action = lacking(provider.connection)?.split(":")[2];
    if (action)
      throw Error(
        `“${idea!.title}” needs “${action}”, which ${provider.linked.app.name} does not have yet.`,
      );
    await adopt(provider.linked.share, [provider.connection]);
    others.push(provider.connection);
  }
  return others;
}

// ---------- in the library ----------
// The title of the idea is the name of the app, in the colors of its business.
function dress({ app }: Linked, { title, description }: Idea, html: string) {
  const { theme = themeOf(app) } = parseTool(html);
  return withHeader(html, { name: title, description, theme });
}

// Puts an idea in the library, or its newer version in the place of the app it
// became. Undo of the app brings back what it was.
export async function saveIdea(linked: Linked, idea: Idea, app?: HtmlApp) {
  const { share } = linked;
  const { id, version } = idea;
  await connect(linked, idea);
  const html = dress(linked, idea, await downloadIdea(share, idea));
  return command<{ id: string; updatedAt: number }>("save", {
    id: app?.id,
    updatedAt: app?.updatedAt,
    html,
    from: { share, idea: id, version },
  });
}

// An app the person left as it came follows its idea. One they changed is
// theirs, and one that wants more access waits for them: the screen of the
// ideas offers both.
async function followIdeas(share: string) {
  const linked = await find(share);
  for (const app of Object.values(await readHtmlApps())) {
    if (!linked?.app.ideas || !isFrom(app, share)) continue;
    const idea = linked.app.ideas.find(({ id }) => id === app.from!.idea);
    if (!idea?.app || !hasNewer(app, idea) || app.updatedAt !== app.from!.at)
      continue;
    const before = parseTool(app.html);
    const next = idea.app;
    const more =
      next.surface !== before.surface ||
      next.capabilities.some((one) => !before.capabilities.includes(one)) ||
      next.matches.some((one) => !before.matches.includes(one));
    if (!more) await saveIdea(linked, idea, app);
  }
}

// One at a time, since each change of a stored app asks for a pass.
let work = Promise.resolve();
const follow = (share: string) =>
  (work = work
    .then(() => followIdeas(share))
    .catch((error) => console.warn("Tansy could not update an app.", error)));

export function registerIdeas() {
  browser.storage.local.onChanged.addListener((changes) => {
    for (const [key, { newValue }] of Object.entries(changes))
      if (newValue && isLinkedKey(key)) void follow((newValue as Linked).share);
  });
}
// The apps added from ideas work with the panel of their business closed, so
// nothing else asks its site for newer versions.
export async function refreshIdeas() {
  const apps = Object.values(await readHtmlApps());
  for (const share of new Set(apps.flatMap(({ from }) => from?.share ?? []))) {
    if (!(await find(share))) continue;
    await check(share).catch((error) => console.warn(error));
    await follow(share);
  }
}

// ---------- the way to them ----------
const waiting = (windowId: number) => "ideaWaits:" + windowId;
// Opens the app that connects a missing service, and comes back once it does.
export async function connectService(
  { id, share }: IdeaService,
  back: string,
  windowId: number,
) {
  const known = (await linkedApps()).find(
    ({ app, disabled }) =>
      !disabled &&
      connections(app.access).some(({ service }) => service.id === id),
  );
  const next = (await find(share)) ? share : (known?.share ?? share);
  await browser.storage.session.set({
    [waiting(windowId)]: { back, share: next },
  });
  await show(windowId, next);
}

// Everything the person can add with an app. `first` is after a sign-in, when
// only an app that has something ready opens it, and only once.
export async function openIdeas(
  share: string,
  windowId: number,
  first = false,
) {
  if (first) {
    const key = waiting(windowId);
    const wait = (await browser.storage.session.get(key))[key] as
      { back: string; share: string } | undefined;
    await browser.storage.session.remove(key);
    if (wait?.share === share) return openIdeas(wait.back, windowId);
  }
  const linked = await find(share);
  if (!linked) throw Error("This app was removed.");
  if (first && !(linked.app.ideas && (await offerOnce(share)))) return false;
  // The panel shows them: see the handoff in main.tsx.
  await browser.storage.session.set({
    openIdeas: share,
    handoffWindow: windowId,
  });
  await setAside(windowId, share);
  await show(windowId);
  return true;
}

// A chat about a service starts with this. The person sees it as a chip with
// the logo of the app, and it goes with their first message.
export async function ideaReference(
  linked: Linked,
  idea?: Idea,
): Promise<Reference> {
  const { share, app } = linked;
  const all = [...connections(app.access), ...(await connect(linked, idea))];
  const list = all.map(({ service, operations }) => ({
    integration: service.id,
    actions: Object.values(operations).map((op) => ({
      id: op.id,
      title: actionTitle(op),
      effect: op.effect,
    })),
  }));
  return {
    kind: "app",
    share,
    label: app.name,
    text:
      `The user connected ${app.name} and wants to build something with it. ` +
      `Connected integrations and their actions: ${JSON.stringify(list)}` +
      all.map(({ service, notes }) => notesGuide(service.id, notes)).join(""),
  };
}
