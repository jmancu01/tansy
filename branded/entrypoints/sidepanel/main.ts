import type { Choices } from "../../accounts";
import {
  light,
  to,
  type Opened,
  type Reply,
  type Request,
  type Session,
} from "../../messages";
import { dress, get } from "../../shell";

// Inside Tansy the address says which app this is. An extension of its own has one.
const own = new URLSearchParams(location.search).get("app") ?? undefined;

const reasons: Record<string, string> = {
  ACCESS_DENIED: "Sign-in was cancelled. You can try again.",
  AUTH_EXPIRED: "Your session ended. Sign in again to continue.",
  OFFLINE: "Check your connection and try again.",
  SIGN_IN_TIMEOUT: "The sign-in took too long. Try again.",
};

// `lost` is the error when the worker stopped before it answered.
const send = async (request: Request, lost = ""): Promise<Reply> => {
  const reply: Reply | undefined = await browser.runtime
    .sendMessage({ to, ...request })
    .catch(() => undefined);
  return reply ?? { ok: false, error: lost };
};

// The first screen: a title, a line that explains it and one button.
function start(
  title: string,
  subtitle: string,
  action: string,
  go: () => void,
) {
  get("title").textContent = title;
  get("subtitle").textContent = subtitle;
  get("sign-in").textContent = action;
  get("sign-in").onclick = go;
}
const again = () => location.reload();

// Chrome asks the person about these sites, once and only from a click, so
// nothing may wait before this.
const allow = (hosts?: string[]) =>
  hosts
    ? browser.permissions.request({ origins: hosts }).catch(() => false)
    : Promise.resolve(true);
const allowed = async (hosts?: string[]) =>
  !hosts || browser.permissions.contains({ origins: hosts });
const inWindow = async (type: "copy" | "leave") =>
  send({ type, windowId: (await browser.windows.getCurrent()).id! });

const opened = await send({ type: "open" });
get("bar").hidden = !own;
get("leave").hidden =
  !own || (light && opened.ok && !(opened.result as Opened).others);
if (light) get("leave").textContent = "Your apps";
get("leave").onclick = () => void inWindow("leave");
if (opened.ok) run(opened.result as Opened);
else {
  dress();
  get("sign-out").hidden = true;
  start(
    "This app did not open",
    "Check your connection and try again. If it keeps failing, ask for a new link.",
    "Try again",
    again,
  );
  get("start").hidden = false;
}

function run({ shell, app, update, hosts }: Opened) {
  const { name, account = "" } = shell;
  const ui = dress(shell);
  get("name").textContent = name;
  get("choose-title").textContent = `Choose a ${account}`;
  get("choose-subtitle").textContent = `${name} works in the one you pick.`;
  get("change").textContent = `Change ${account}`;
  get("create").hidden = !shell.createMore;
  get("remove").hidden = !own;

  let frame: HTMLIFrameElement | undefined;

  function show(signedIn: boolean, message = "", tone = "") {
    get("start").hidden = signedIn;
    get("choose").hidden = true;
    get("app").hidden = !signedIn;
    get("bar").hidden = !own && !signedIn;
    get("sign-out").hidden = !signedIn;
    get("copy").hidden = !own || !signedIn || light;
    if (!signedIn) get("change").hidden = true;
    get("message").textContent = message;
    get("message").dataset.tone = tone;
    if (signedIn === !!frame) return;
    // A new sign-in starts the app again: it may be another account.
    frame?.remove();
    frame = undefined;
    if (!signedIn) return;
    frame = document.createElement("iframe");
    frame.title = name;
    frame.allow = "clipboard-write";
    if (own) frame.setAttribute("sandbox", "allow-scripts");
    frame.src = own && !light ? "/linked-sandbox.html" : "/sandbox.html";
    get("app").append(frame);
  }

  const failed = (code = "") =>
    show(
      false,
      reasons[code] ?? `${name} could not sign you in. Try again.`,
      "warn",
    );

  const refused = () =>
    show(
      false,
      `${name} cannot work without those sites. Try again and choose Allow.`,
      "warn",
    );

  // Shows the accounts to choose from when there are several and none is chosen,
  // or when the person asks to change it.
  async function enter(change = false) {
    if (!account) return show(true);
    const reply = await send({ type: "accounts" });
    if (!reply.ok) {
      // The worker has already told every panel about an ended session. For
      // anything else the app opens, and its own calls explain what is wrong.
      if (reply.error !== "AUTH_EXPIRED") show(true);
      return;
    }
    const { choices, chosen } = reply.result as Choices;
    get("change").hidden = choices.length < 2;
    if (choices.length < 2 || (chosen && !change)) return show(true);
    get("choices").replaceChildren(
      ...choices.map(({ value, name }) => {
        const button = document.createElement("button");
        button.dataset.ui = "button";
        button.dataset.size = "large";
        button.dataset.wide = "";
        if (value === chosen) button.dataset.variant = "primary";
        button.textContent = name;
        button.onclick = async () => {
          const reply = await send({ type: "choose", value });
          if (!reply.ok && reply.error !== "AUTH_EXPIRED")
            get("choose-message").textContent =
              reasons[reply.error === "OFFLINE" ? "OFFLINE" : ""] ??
              `${name} could not be opened. Try again.`;
        };
        return button;
      }),
    );
    get("choose-message").textContent = "";
    get("start").hidden = get("app").hidden = true;
    get("bar").hidden = !own;
    get("choose").hidden = false;
  }

  // The app has no access to the extension. It asks this page, which passes on
  // only requests of the app's own kind.
  addEventListener("message", async ({ source, data }: MessageEvent) => {
    const window = frame?.contentWindow;
    if (!window || source !== window) return;
    if (data?.type === "ready" && !frame!.classList.contains("ready")) {
      // The app reaches the network only through the worker.
      const policy = "connect-src 'none'";
      window.postMessage({ type: "run", tool: app, policy }, "*");
      frame!.classList.add("ready");
    }
    if (data?.type === "rpc") {
      const { seq, method, params } = data;
      // A write that got no answer may have been done.
      const write =
        method === "integration" && app.writes.includes(params?.operationId);
      const reply = await send(
        { type: "rpc", method, params },
        write ? "WRITE_UNKNOWN" : "PROVIDER_FAILURE",
      );
      if (frame?.contentWindow === window)
        window.postMessage({ ...reply, type: "reply", seq }, "*");
    }
  });

  // Another window can sign in or out, and a call can find the sign-in expired.
  browser.runtime.onMessage.addListener((message: Session) => {
    if (message?.type !== "session" || message.app !== own) return;
    if (update) return again();
    if (message.reason) return failed(message.reason);
    if (!message.signedIn) return show(false);
    if (message.account === "changed") {
      // The app starts again in the other account.
      frame?.remove();
      frame = undefined;
    }
    void enter();
  });

  get("sign-out").onclick = () => void send({ type: "signOut" });
  get("change").onclick = () => void enter(true);
  get("create").onclick = () =>
    void browser.tabs.create({ url: shell.createMore! });
  get("copy").onclick = async () => {
    const reply = await inWindow("copy");
    if (!reply.ok)
      ui.toast(reply.error || "The copy was not saved. Try again.", {
        tone: "danger",
      });
  };
  get("remove").onclick = async () => {
    if (
      await ui.confirm({
        title: `Remove ${name}?`,
        body: "This signs you out and deletes what it saved in Chrome.",
        action: "Remove",
        tone: "danger",
      })
    )
      void send({ type: "remove" });
  };

  if (update) {
    // The person agreed to less than this version wants.
    const { at, adds } = update;
    start(
      `${name} has an update`,
      `It now also wants to ${adds}.`,
      "Allow and continue",
      async () => {
        if (!(await allow(update.hosts))) return refused();
        await send({ type: "approve", at });
        again();
      },
    );
    return show(false);
  }
  start(
    `Welcome to ${name}`,
    [shell.description, shell.can].filter(Boolean).join(" "),
    `Sign in to ${name}`,
    () => {
      get("message").textContent = "";
      const signIn = async () => {
        if (!(await allow(hosts))) return refused();
        get("message").textContent = "Continue in the window that opened.";
        get("message").dataset.tone = "";
        const reply = await send({ type: "signIn" });
        if (!reply.ok) failed(reply.error);
      };
      void ui.busy(get("sign-in"), signIn());
    },
  );
  void send({ type: "signedIn" }).then(async (reply) => {
    if (!reply.ok || reply.result !== true) return show(false);
    if (await allowed(hosts)) return enter();
    // Taken back in Chrome's settings, or needed since an update of Tansy.
    start(
      `${name} needs access`,
      "Chrome has to allow the sites it works with. You are still signed in.",
      "Allow and continue",
      async () => ((await allow(hosts)) ? again() : refused()),
    );
    show(false);
  });
}
