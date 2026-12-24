import type { Choices } from "../../accounts";
import type { App } from "../../load";
import type { Reply, Request, Session } from "../../messages";
import { dress, get, shell } from "../../shell";

declare const __APP__: App;

const { name } = shell;
const ui = dress();
get("title").textContent = `Welcome to ${name}`;
get("subtitle").textContent = shell.description;
get("sign-in").textContent = `Sign in to ${name}`;
get("name").textContent = name;
const { account = "" } = shell;
get("choose-title").textContent = `Choose a ${account}`;
get("choose-subtitle").textContent = `${name} works in the one you pick.`;
get("change").textContent = `Change ${account}`;

const reasons: Record<string, string> = {
  ACCESS_DENIED: "Sign-in was cancelled. You can try again.",
  AUTH_EXPIRED: "Your session ended. Sign in again to continue.",
  OFFLINE: "Check your connection and try again.",
  SIGN_IN_TIMEOUT: "The sign-in took too long. Try again.",
};

// `lost` is the error when the worker stopped before it answered.
const send = async (request: Request, lost = ""): Promise<Reply> => {
  const reply: Reply | undefined = await browser.runtime
    .sendMessage(request)
    .catch(() => undefined);
  return reply ?? { ok: false, error: lost };
};

let frame: HTMLIFrameElement | undefined;

function show(signedIn: boolean, message = "", tone = "") {
  get("start").hidden = signedIn;
  get("choose").hidden = true;
  get("app").hidden = !signedIn;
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
  frame.src = "/sandbox.html";
  get("app").append(frame);
}

const failed = (code = "") =>
  show(
    false,
    reasons[code] ?? `${name} could not sign you in. Try again.`,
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
  get("choose").hidden = false;
}

// The app has no access to the extension. It asks this page, which passes on
// only requests of the app's own kind.
addEventListener("message", async ({ source, data }: MessageEvent) => {
  const app = frame?.contentWindow;
  if (!app || source !== app) return;
  if (data?.type === "ready" && !frame!.classList.contains("ready")) {
    app.postMessage({ type: "run", tool: __APP__ }, "*");
    frame!.classList.add("ready");
  }
  if (data?.type === "rpc") {
    const { seq, method, params } = data;
    // A write that got no answer may have been done.
    const write =
      method === "integration" && __APP__.writes.includes(params?.operationId);
    const reply = await send(
      { type: "rpc", method, params },
      write ? "WRITE_UNKNOWN" : "PROVIDER_FAILURE",
    );
    if (frame?.contentWindow === app)
      app.postMessage({ ...reply, type: "reply", seq }, "*");
  }
});

// Another window can sign in or out, and a call can find the sign-in expired.
browser.runtime.onMessage.addListener((message: Session) => {
  if (message?.type !== "session") return;
  if (message.reason) return failed(message.reason);
  if (!message.signedIn) return show(false);
  if (message.account === "changed") {
    // The app starts again in the other account.
    frame?.remove();
    frame = undefined;
  }
  void enter();
});

get("sign-in").onclick = () => {
  get("message").textContent = "Continue in the window that opened.";
  get("message").dataset.tone = "";
  void ui.busy(
    get("sign-in"),
    send({ type: "signIn" }).then((reply) =>
      reply.ok ? undefined : failed(reply.error),
    ),
  );
};
get("sign-out").onclick = () => void send({ type: "signOut" });
get("change").onclick = () => void enter(true);
get("create").onclick = () =>
  void browser.tabs.create({ url: shell.createMore });

void send({ type: "signedIn" }).then((reply) =>
  reply.ok && reply.result === true ? enter() : show(false),
);
