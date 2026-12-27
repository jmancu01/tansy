import { matchesUrl } from "../shared/apps";
import { light } from "./messages";

// What an app opened from a link does in the pages of the sites it declares.
// Chrome lets code that came from a site run in pages only through the user
// scripts API, once the person turns on "Allow User Scripts". The legacy light
// build has none of it.
export function pagesAllowed() {
  if (light) return Promise.resolve(false);
  // Throws, or has no namespace, while the switch is off.
  return (async () => browser.userScripts.getScripts())().then(
    () => true,
    () => false,
  );
}

const onSites = async (tabId: number, sites: string[]) =>
  (await browser.tabs.query({ url: sites })).some(({ id }) => id === tabId);

// The document of the tab, while it shows one of the sites. It is fixed before
// its address is checked, so code cannot land on another page if the tab moves
// on in between.
export async function pageOn(sites: string[], tabId?: number) {
  if (tabId === undefined) {
    const active = { active: true, lastFocusedWindow: true };
    tabId = (await browser.tabs.query(active))[0]?.id;
  }
  if (tabId === undefined) throw Error("NO_PAGE");
  const [page] = await browser.scripting
    .executeScript({ target: { tabId }, func: () => {} })
    .catch(() => []);
  if (!page || !(await onSites(tabId, sites))) throw Error("NO_PAGE");
  return { tabId, documentIds: [page.documentId] };
}

export async function runInPage(
  app: string,
  sites: string[],
  code: string,
  tabId?: number,
) {
  if (light || !(await pagesAllowed())) throw Error("USER_SCRIPTS_OFF");
  const [answer] = await browser.userScripts.execute({
    target: await pageOn(sites, tabId),
    js: [{ code }],
    // Apart from the page's own code, from Tansy and from other apps.
    world: "USER_SCRIPT",
    worldId: "linked-" + app,
  });
  if (answer?.error) throw Error(answer.error);
  return answer?.result;
}

// The tabs each app opened, for as long as Chrome runs.
const openedKey = (app: string) => "linkedTabs:" + app;
async function openedBy(app: string) {
  const key = openedKey(app);
  return ((await browser.storage.session.get(key))[key] ?? []) as number[];
}
const editOpened = (app: string, edit: (ids: number[]) => number[]) =>
  navigator.locks.request(openedKey(app), async () =>
    browser.storage.session.set({
      [openedKey(app)]: edit(await openedBy(app)),
    }),
  );
export async function hasOpenTabs(app: string) {
  const ids = await openedBy(app);
  return (await browser.tabs.query({})).some(({ id }) => ids.includes(id!));
}

// The part of chrome.tabs an app gets, with the names personal apps use. It sees
// only tabs on its sites, and closes only the ones it opened.
export async function useTabs(
  app: string,
  sites: string[],
  path: unknown,
  args: unknown[],
): Promise<unknown> {
  if (light) throw Error("NO_PAGE");
  const show = (tab: Browser.tabs.Tab, visible: boolean) => ({
    id: tab.id,
    windowId: tab.windowId,
    active: tab.active,
    status: tab.status,
    // A tab it opened may have been sent to a site it did not declare.
    ...(visible ? { url: tab.url, title: tab.title } : {}),
  });
  const address = (value: unknown) => {
    if (typeof value !== "string" || !matchesUrl(sites, value))
      throw Error("That address is not on the sites of this app.");
    return value;
  };
  const changes = (value: unknown) => {
    const { url, active } = (value ?? {}) as Record<string, unknown>;
    return {
      ...(url === undefined ? {} : { url: address(url) }),
      ...(typeof active === "boolean" ? { active } : {}),
    };
  };
  const [first, second] = args;
  const id = Number(first);
  switch (path) {
    case "tabs.query": {
      const mine = new Set(
        (await browser.tabs.query({ url: sites })).map((tab) => tab.id),
      );
      const found = await browser.tabs.query(first ?? {});
      return found
        .filter((tab) => mine.has(tab.id))
        .map((tab) => show(tab, true));
    }
    case "tabs.create": {
      const { url } = (first ?? {}) as { url?: unknown };
      const tab = await browser.tabs.create({
        ...changes(first),
        url: address(url),
      });
      await editOpened(app, (ids) => [...ids, tab.id!]);
      return show(tab, false);
    }
    case "tabs.get":
    case "tabs.update": {
      const visible = await onSites(id, sites);
      if (!visible && !(await openedBy(app)).includes(id))
        throw Error("NO_PAGE");
      if (path === "tabs.get") return show(await browser.tabs.get(id), visible);
      return show((await browser.tabs.update(id, changes(second)))!, false);
    }
    case "tabs.remove": {
      const ids = [first].flat().map(Number);
      const opened = await openedBy(app);
      if (!ids.every((id) => opened.includes(id)))
        throw Error("An app closes only the tabs it opened.");
      await browser.tabs.remove(ids);
      return editOpened(app, (all) => all.filter((id) => !ids.includes(id)));
    }
    default:
      throw Error(`This app cannot use "chrome.${String(path)}".`);
  }
}
