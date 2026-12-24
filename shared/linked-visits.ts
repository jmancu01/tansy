import type { Browser } from "wxt/browser";
import { pagesAllowed } from "../branded/pages";
import { pageScripts } from "../extension/background.js";
import { parseTool } from "../extension/parse.js";
import { isActive, linkedApps, panelSession, type Linked } from "./linked";

// The page script of an app opened from a link runs on every visit to its sites,
// with the panel closed too, as a personal page tool does. It runs only while
// the app is on and the person is signed in, which is how they agreed to it.
// Everything here follows what is stored: one pass makes Chrome's registrations
// match it, after any change and each time Chrome or Tansy starts.

type Script = Browser.userScripts.RegisteredUserScript;
type Sources = NonNullable<Script["js"]>;
const prefix = "linked:";
const idOf = (share: string) => prefix + share;
const worldOf = (share: string) => "linked-visit-" + share;
const tokenKey = (share: string) => idOf(share) + ":visit";
const tokenOf = async (share: string) =>
  (await browser.storage.local.get(tokenKey(share)))[tokenKey(share)] as
    string | undefined;

async function scriptOf(linked: Linked) {
  const { share, app, disabled } = linked;
  if (disabled || !app.page || !(await isActive(linked))) return;
  let token = await tokenOf(share);
  if (!token) {
    token = `${prefix}${share}:${crypto.randomUUID()}`;
    await browser.storage.local.set({ [tokenKey(share)]: token });
  }
  const tool = parseTool(app.page);
  return {
    id: idOf(share),
    matches: app.access.visits!,
    js: (await pageScripts(
      { ...tool, id: idOf(share), name: app.name, theme: app.theme },
      token,
    )) as Sources,
    runAt: tool.runAt as Script["runAt"],
    world: "USER_SCRIPT",
    worldId: worldOf(share),
  } satisfies Script;
}
const signature = ({ matches, js, runAt }: Script) =>
  JSON.stringify([matches, js?.map(({ code }) => code), runAt]);

const inTabs = async (
  query: Browser.tabs.QueryInfo,
  share: string,
  js: Script["js"],
) =>
  Promise.allSettled(
    (await browser.tabs.query(query)).map((tab) =>
      browser.userScripts.execute({
        target: { tabId: tab.id! },
        js: js as [{ code: string }],
        world: "USER_SCRIPT",
        worldId: worldOf(share),
      }),
    ),
  );
// The SDK listens for this in every page where the script runs.
const stop = (share: string) =>
  inTabs({}, share, [
    {
      code: `document.dispatchEvent(new CustomEvent(${JSON.stringify("tansy-stop-" + idOf(share))}))`,
    },
  ]);

async function sync() {
  if (!(await pagesAllowed())) return;
  const registered = new Map(
    (await browser.userScripts.getScripts())
      .filter(({ id }) => id.startsWith(prefix))
      .map((script) => [script.id, script]),
  );
  for (const linked of await linkedApps()) {
    const script = await scriptOf(linked);
    if (!script) continue;
    const { share } = linked;
    const before = registered.get(script.id);
    registered.delete(script.id);
    if (before && signature(before) === signature(script)) continue;
    await browser.userScripts.configureWorld({
      worldId: worldOf(share),
      messaging: true,
    });
    if (before) {
      await browser.userScripts.update([script]);
      await stop(share);
    } else await browser.userScripts.register([script]);
    await inTabs({ url: script.matches }, share, script.js);
  }
  for (const id of registered.keys()) {
    const share = id.slice(prefix.length);
    await browser.userScripts.unregister({ ids: [id] });
    // Without its token a copy still open in a page gets no answer.
    await browser.storage.local.remove(tokenKey(share));
    await stop(share);
    await browser.userScripts.resetWorldConfiguration(worldOf(share));
  }
}
export const syncVisits = () =>
  navigator.locks
    .request("linked-visits", sync)
    .catch((error) =>
      console.warn("Tansy could not update the page scripts of apps.", error),
    );

async function answer(token: string, method: unknown, params: unknown) {
  const share = token.slice(prefix.length, token.lastIndexOf(":"));
  if (token !== (await tokenOf(share))) throw Error("This app is not running.");
  return (await panelSession(share)).answerPage(method, params);
}

export function registerVisits() {
  browser.runtime.onUserScriptMessage?.addListener(
    (message, _sender, reply) => {
      const { token, method, params } = message ?? {};
      if (typeof token !== "string" || !token.startsWith(prefix)) return;
      void answer(token, method, params)
        .catch((error: Error) => ({ ok: false, error: error.message }))
        .then(reply);
      return true;
    },
  );
  // The app itself or its sign-in changed.
  browser.storage.local.onChanged.addListener((changes) => {
    if (
      Object.keys(changes).some((key) =>
        /^linked:[\w-]+(:integration:.*)?$/.test(key),
      )
    )
      void syncVisits();
  });
  // An open panel says so when the person turns on Allow User Scripts.
  browser.runtime.onMessage.addListener((message) => {
    if (message?.type === "resumePages") void syncVisits();
  });
}
