import { to, type Reply, type Request } from "../branded/messages";
import {
  agree,
  approve,
  check,
  endAside,
  install,
  isShare,
  openLinked,
  panelSession,
  removeLinked,
  show,
  site,
  working,
} from "./linked";
import { askedUpdate, registerUpdates, update } from "./updates";

const linkOf = (url = "") => {
  if (!URL.canParse(url) || new URL(url).origin !== site) return;
  const [, share] = /^\/a\/([^/]+)\/?$/.exec(new URL(url).pathname) ?? [];
  return isShare(share) ? share : undefined;
};

// The full Tansy adds what its library needs: see shared/linked-copy.ts.
type Library = {
  copy?: (share: string, windowId: number) => Promise<void>;
  ideas?: (
    share: string,
    windowId: number,
    first?: boolean,
  ) => Promise<boolean>;
  remove?: (share: string) => Promise<void>;
  busy?: () => boolean; // while a chat works, Tansy must not restart
};
async function answer(
  share: string,
  message: Request,
  { copy, ideas, remove = removeLinked }: Library,
): Promise<unknown> {
  switch (message.type) {
    case "open":
      return openLinked(share);
    case "approve":
      return approve(share, message.at);
    case "agree":
      return agree(share, message.rev);
    case "copy":
      if (!copy) throw Error("This build keeps no copies.");
      return copy(share, message.windowId);
    case "ideas":
      return ideas?.(share, message.windowId, message.first) ?? false;
    case "leave":
      await endAside(message.windowId);
      return show(message.windowId);
    case "remove":
      return remove(share);
    case "check":
      return check(share);
    case "working":
      return working(share);
  }
}
const settle = (work: Promise<unknown>): Promise<Reply> =>
  work.then(
    (result) => ({ ok: true, result }),
    (error: Error) => ({ ok: false, error: error.message }),
  );

export function registerLinked(library: Library = {}) {
  registerUpdates();
  if (!site) return;
  // Only the page of an installed app is answered, and only for that app.
  const page = browser.runtime.getURL("/linked.html") + "?app=";
  browser.runtime.onMessage.addListener(
    (message: Request & { to?: string }, sender, reply) => {
      if (
        message?.to !== to ||
        sender.id !== browser.runtime.id ||
        !sender.url?.startsWith(page)
      )
        return;
      const share = sender.url.slice(page.length);
      if (!isShare(share)) return;
      // prettier-ignore
      const own = ["open", "approve", "agree", "copy", "ideas", "leave", "remove", "check", "working"];
      void (
        own.includes(message.type)
          ? settle(answer(share, message, library))
          : panelSession(share, message.type).then(
              (session) =>
                session.answer(message as Parameters<typeof session.answer>[0]),
              (error: Error): Reply => ({ ok: false, error: error.message }),
            )
      ).then(reply);
      return true;
    },
  );

  // A page loses Tansy when it restarts, until the page loads again.
  browser.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === "update")
      void askedUpdate().then((asked) => asked && returnToLink());
  });

  // Chrome passes on messages from the site alone (externally_connectable).
  // This checks it again, and leaves out pages of the site inside other pages.
  browser.runtime.onMessageExternal.addListener((message, sender, reply) => {
    const windowId = sender.tab?.windowId;
    if (sender.origin !== site || sender.frameId !== 0 || !windowId) return;
    if (message?.type === "tansy:hello")
      return reply({
        ok: true,
        version: browser.runtime.getManifest().version,
      });
    if (message?.type === "tansy:update") {
      void settle(update(library.busy ?? (() => false))).then(reply);
      return true;
    }
    if (message?.type !== "tansy:open" || !isShare(message.app))
      return reply({ ok: false, error: "This link is not valid." });
    // Chrome opens the panel only while it handles the click, so this comes
    // before anything that waits.
    const opening = browser.sidePanel.open({ windowId });
    const share: string = message.app;
    void settle(
      opening.then(async () => {
        await show(windowId, share);
        await install(share);
      }),
    ).then(({ ok, ...rest }) => reply(ok ? { ok } : { ok, ...rest }));
    return true;
  });
}

// Tansy was just added or updated from the page of a link: go back there, where the page
// now offers to open the app. False when no such page is open.
export async function returnToLink() {
  if (!site) return false;
  const tabs = (await browser.tabs.query({})).filter((tab) => linkOf(tab.url));
  const [tab] = tabs.sort(
    (a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0),
  );
  if (tab?.id === undefined) return false;
  await browser.tabs.update(tab.id, { active: true });
  await browser.windows.update(tab.windowId, { focused: true });
  await browser.tabs.reload(tab.id);
  return true;
}
