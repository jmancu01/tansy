import type { Linked } from "../../../shared/linked";
import type { Choices } from "../../accounts";
import {
  light,
  to,
  type Off,
  type Opened,
  type Reply,
  type Request,
  type Session,
} from "../../messages";
import { pagesAllowed } from "../../pages";
import { dress, get } from "../../shell";

// Inside Tansy the address says which app this is. An extension of its own has one.
const own = new URLSearchParams(location.search).get("app") ?? undefined;

const reasons: Record<string, string> = {
  ACCESS_DENIED: "Sign-in was cancelled. You can try again.",
  AUTH_EXPIRED: "Your session ended. Sign in again to continue.",
  OFFLINE: "Check your connection and try again.",
  SIGN_IN_TIMEOUT: "The sign-in took too long. Try again.",
};

const tell = (request: Request): Promise<Reply | undefined> =>
  browser.runtime.sendMessage({ to, ...request }).catch(() => undefined);
// What was asked for the person or the app: a new version waits for it.
let calls = 0;
let lastCall = 0;
// `lost` is the error when the worker stopped before it answered.
const send = async (request: Request, lost = ""): Promise<Reply> => {
  calls++;
  const reply = await tell(request);
  calls--;
  lastCall = Date.now();
  return reply ?? { ok: false, error: lost };
};

type Action = { text: string; go: (button: HTMLElement) => void };
function button({ text, go }: Action, look: Record<string, string>) {
  const made = document.createElement("button");
  Object.assign(made.dataset, { ui: "button", ...look });
  made.textContent = text;
  made.onclick = () => go(made);
  return made;
}
const big = { size: "large", wide: "" };

// The first screen: a title, a line that explains it and a button. An app with
// several services has one for each.
function start(
  title: string,
  subtitle: string,
  action: string,
  go: Action["go"],
  more: Action[] = [],
  can: string[] = [],
) {
  get("title").textContent = title;
  get("subtitle").textContent = subtitle;
  get("can").hidden = !can.length;
  get("can").replaceChildren(
    ...can.map((text) => {
      const line = document.createElement("li");
      line.textContent = text;
      return line;
    }),
  );
  get("sign-in").textContent = action;
  get("sign-in").onclick = () => go(get("sign-in"));
  get("more").replaceChildren(...more.map((action) => button(action, big)));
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
const inWindow = async (
  type: "copy" | "ideas" | "leave",
  more: { first?: boolean } = {},
) =>
  send({ type, windowId: (await browser.windows.getCurrent()).id!, ...more });

// The worker stores each new version, and the end of the app. The panel takes it
// by starting again, once `ready` says that nothing is lost.
let latest: Linked | undefined;
if (own && !light)
  browser.storage.local.onChanged.addListener((changes) => {
    const now = changes["linked:" + own]?.newValue as Linked | undefined;
    if (now) latest = now;
  });
function follow(rev?: string, ready?: (next: Linked) => Promise<boolean>) {
  if (!own || light) return;
  const check = () => void tell({ type: "check" });
  setInterval(check, 5 * 60_000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) check();
  });
  let looking = false;
  setInterval(async () => {
    if (looking || calls || !latest || latest.rev === rev) return;
    looking = true;
    if (!ready || (await ready(latest))) again();
    looking = false;
  }, 1000);
}

const opened = await send({ type: "open" });
get("bar").hidden = !own;
get("leave").hidden =
  !own || (light && opened.ok && !(opened.result as Opened).others);
const home = light ? "Your apps" : "Open Tansy";
get("leave").setAttribute("aria-label", home);
get("leave").onclick = () => void inWindow("leave");
if (opened.ok && (opened.result as Off).off) ended(opened.result as Off);
else if (opened.ok) run(opened.result as Opened);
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

function offerRemove(ui: ReturnType<typeof dress>, name: string) {
  get("remove").hidden = !own;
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
}

function ended({ shell, rev }: Off) {
  const ui = dress(shell);
  get("sign-out").hidden = true;
  if (shell) {
    get("name").textContent = shell.name;
    offerRemove(ui, shell.name);
  }
  start(
    `${shell?.name ?? "This app"} is turned off`,
    shell ? "What you saved stays in Chrome until you remove it." : "",
    home,
    () => void inWindow("leave"),
  );
  get("start").hidden = false;
  // It can come back.
  follow(rev);
}

function run({ shell, app, update, hosts, rev, ask }: Opened) {
  const { name, services } = shell;
  type Service = (typeof services)[number];
  const several = services.length > 1;
  // The services the person is signed in to, and those with accounts to change.
  const connected = new Set<string>();
  const changeable = new Set<string>();
  const ui = dress(shell);
  get("name").textContent = name;
  get("create").hidden = !shell.createMore;
  offerRemove(ui, name);

  let frame: HTMLIFrameElement | undefined;

  // The rest of the app works without the switch, so this only says what is off.
  const needsPages = !!own && !light && !!app.pages;
  let couldUse = false;
  async function checkPages() {
    if (!needsPages) return;
    const allowed = await pagesAllowed();
    get("limited").hidden = allowed || !frame;
    // The worker registers the page scripts that waited for the switch.
    if (allowed && !couldUse)
      void browser.runtime.sendMessage({ type: "resumePages" }).catch(() => {});
    couldUse = allowed;
  }
  if (needsPages) {
    get("limited").querySelector("p")!.textContent =
      `${name} can’t work with pages yet. Turn on “Allow User Scripts”.`;
    get("limited").querySelector("button")!.onclick = () =>
      void browser.tabs.create({
        url: "chrome://extensions/?id=" + browser.runtime.id,
      });
    // Chrome does not announce a change to the switch.
    setInterval(checkPages, 1500);
  }

  // What depends on each service: its items in the menu and, over the app, the
  // ones that are missing. The others work without them.
  const items: HTMLElement[] = [];
  function list() {
    for (const item of items.splice(0)) item.remove();
    const add = (before: string, action: Action, id = "") => {
      const item = button(action, {});
      delete item.dataset.ui;
      item.id = id;
      get(before).before(item);
      items.push(item);
    };
    for (const { id, name, account } of services) {
      if (!connected.has(id)) continue;
      if (changeable.has(id))
        add(
          "create",
          {
            text: `Change ${several ? name + " " : ""}${account}`,
            go: () => void enter(id),
          },
          several ? "" : "change",
        );
      if (connected.size > 1)
        add("sign-out", {
          text: `Disconnect ${name}`,
          go: () => void send({ type: "signOut", service: id }),
        });
    }
    get("missing").replaceChildren(
      ...(frame && !get("app").hidden ? services : [])
        .filter(({ id }) => !connected.has(id))
        .map((service) => {
          const note = document.createElement("div");
          Object.assign(note.dataset, { ui: "note", tone: "warn" });
          const text = document.createElement("p");
          text.textContent = `${service.name} is not connected.`;
          const go = (button: HTMLElement) =>
            void ui.busy(button, signIn(service));
          note.append(text, button({ text: "Connect", go }, { size: "small" }));
          return note;
        }),
    );
  }

  function show(open: boolean, message = "", tone = "") {
    turn++;
    get("start").hidden = open;
    get("choose").hidden = true;
    get("app").hidden = !open;
    get("bar").hidden = !own && !open;
    get("sign-out").hidden = !open || !services.length;
    get("tabs").hidden = get("own").hidden = !own || !open || light;
    get("message").textContent = message;
    get("message").dataset.tone = tone;
    if (open !== !!frame) {
      // A new sign-in starts the app again: it may be another account.
      frame?.remove();
      frame = open ? openApp() : undefined;
      void checkPages();
    }
    list();
  }
  function openApp() {
    const frame = document.createElement("iframe");
    frame.title = name;
    frame.allow = "clipboard-write";
    if (own) frame.setAttribute("sandbox", "allow-scripts");
    frame.src = own && !light ? "/linked-sandbox.html" : "/sandbox.html";
    get("app").append(frame);
    return frame;
  }

  const failed = (code = "", from = name) => {
    const text = reasons[code] ?? `${from} could not sign you in. Try again.`;
    // The app goes on with its other services.
    if (frame) ui.toast(text, { tone: "danger" });
    else show(false, text, "warn");
  };

  const refused = () =>
    show(
      false,
      `${name} cannot work without those sites. Try again and choose Allow.`,
      "warn",
    );

  // The first sign-in leads to everything the person can add, or back to the
  // idea that needed this app.
  let welcome = false;
  async function signIn(service: Service) {
    // Another version, with other access, may have taken the place of this one.
    if (latest && latest.rev !== rev && !frame) return again();
    if (!(await allow(hosts))) return refused();
    if (!frame) {
      get("message").textContent = "Continue in the window that opened.";
      get("message").dataset.tone = "";
    }
    welcome = !!own && !light && !frame;
    const reply = await send({ type: "signIn", service: service.id });
    if (!reply.ok) welcome = false;
    if (!reply.ok) failed(reply.error, several ? service.name : name);
  }

  // Opens the app, or first the accounts to choose from: when a service has
  // several and none is chosen, or when the person asks to `change` one.
  let turn = 0;
  async function enter(change?: string) {
    const mine = ++turn;
    const found: { service: Service; answer: Choices }[] = [];
    const look = services
      .filter(({ id, account }) => account && connected.has(id))
      .filter(({ id }) => !change || id === change)
      .map(async (service) => {
        const { id } = service;
        const reply = await send({ type: "accounts", service: id });
        // The worker has already told every panel about an ended session. For
        // anything else the app opens, and its own calls explain what is wrong.
        if (!reply.ok) {
          if (reply.error === "AUTH_EXPIRED") connected.delete(id);
          return;
        }
        const answer = reply.result as Choices;
        if (answer.choices.length > 1) {
          changeable.add(id);
          if (!answer.chosen || change) found.push({ service, answer });
        } else changeable.delete(id);
        if (several) list();
      });
    // One service that is slow does not hold back the others.
    await Promise.race([
      Promise.all(look),
      ...(several ? [new Promise((done) => setTimeout(done, 3000))] : []),
    ]);
    if (mine !== turn || (services.length && !connected.size)) return;
    if (!found[0]) {
      // This panel may give its place to them, and waits behind as it is.
      if (welcome) await inWindow("ideas", { first: true });
      welcome = false;
      if (mine !== turn) return;
      return show(true);
    }
    const { service, answer } = found[0];
    get("choose-title").textContent =
      `Choose a ${several ? service.name + " " : ""}${service.account}`;
    get("choose-subtitle").textContent = `${name} works in the one you pick.`;
    get("choices").replaceChildren(
      ...answer.choices.map(({ value, name: text }) =>
        button(
          {
            text,
            go: async () => {
              const reply = await send({
                type: "choose",
                service: service.id,
                value,
              });
              if (!reply.ok && reply.error !== "AUTH_EXPIRED")
                get("choose-message").textContent =
                  reasons[reply.error === "OFFLINE" ? "OFFLINE" : ""] ??
                  `${name} could not be opened. Try again.`;
            },
          },
          value === answer.chosen ? { ...big, variant: "primary" } : big,
        ),
      ),
    );
    get("choose-message").textContent = "";
    get("start").hidden = get("app").hidden = true;
    get("bar").hidden = !own;
    get("choose").hidden = false;
    list();
  }

  let asking = 0; // calls of the app that wait for an answer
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
    if (data?.type === "quiet") heard?.(data);
    if (data?.type === "rpc") {
      const { seq, method, params } = data;
      // A write that got no answer may have been done.
      const write =
        method === "integration" &&
        app.writes.includes(`${params?.integrationId}:${params?.operationId}`);
      asking++;
      const reply = await send(
        { type: "rpc", method, params },
        write ? "WRITE_UNKNOWN" : "PROVIDER_FAILURE",
      );
      asking--;
      if (frame?.contentWindow === window)
        window.postMessage({ ...reply, type: "reply", seq }, "*");
    }
  });

  // Another window can sign in or out, and a call can find the sign-in expired.
  browser.runtime.onMessage.addListener((message: Session) => {
    if (message?.type !== "session" || message.app !== own) return;
    if (update) again();
    else if (services.length) void take(message);
  });
  async function take(message: Session) {
    const { service, signedIn, reason, account } = message;
    if (signedIn) connected.add(service!);
    else if (service) connected.delete(service);
    else connected.clear();
    if (!connected.size)
      return show(false, reason && reasons[reason], reason && "warn");
    if (signedIn) {
      // The app starts again in the other account. With one more service it does
      // only when nothing is lost: it can use the service either way.
      const state = !account && frame && (await quiet());
      if (
        account === "changed" ||
        (state && !state.unsent && !state.busy && !asking)
      ) {
        frame?.remove();
        frame = undefined;
      }
      return enter();
    }
    // It was choosing an account of the one that left.
    if (!get("choose").hidden) return enter();
    list();
  }

  get("sign-out").onclick = () => void send({ type: "signOut" });
  get("create").onclick = () =>
    void browser.tabs.create({ url: shell.createMore! });
  // The other half of the app: what the person has added to Tansy with it. This
  // page waits behind that screen, so it goes back to its own tab.
  const tabs = get<HTMLElement & { value: string }>("tabs");
  get("copy").onclick = async () => {
    const reply = await inWindow("ideas");
    tabs.value = "app";
    if (!reply.ok)
      ui.toast("Tansy did not answer. Try again.", { tone: "danger" });
  };
  get("own").onclick = async () => {
    const reply = await inWindow("copy");
    if (!reply.ok)
      ui.toast(reply.error || "The copy was not saved. Try again.", {
        tone: "danger",
      });
  };

  // What the app is in the middle of. An app that does not answer is left alone.
  type Quiet = { unsent: boolean; busy: boolean; idle: number };
  let heard: ((state?: Quiet) => void) | undefined;
  const quiet = () =>
    new Promise<Quiet | undefined>((done) => {
      heard = done;
      frame?.contentWindow?.postMessage({ type: "quiet" }, "*");
      setTimeout(done, 1000);
    });
  follow(rev, async (next) => {
    if (!frame) return true;
    // More access waits for the next time the app opens.
    if (next.update && !next.disabled) return false;
    const state = await quiet();
    if (!state) return false;
    get("off").hidden = !(next.disabled && state.unsent);
    // The worker already refuses the app. Its page stays only for that text.
    if (next.disabled) return !state.unsent;
    // Just opened, or left alone for a minute. Then not in the middle of a call,
    // a dialog, a text or a walk through tabs it opened.
    const calm = state.idle === Infinity ? 2000 : 60_000;
    if (state.unsent || state.busy || state.idle < calm) return false;
    if (Date.now() - lastCall < calm) return false;
    const working = await tell({ type: "working" });
    return !!working?.ok && !working.result && !calls;
  });
  get("off").querySelector("p")!.textContent =
    `${name} is turned off. Copy what you wrote before you close it.`;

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
  const { description: about, can } = shell;
  if (ask) {
    // No sign-in will ask, so this screen does.
    const open = async () => {
      if (!(await allow(hosts))) return refused();
      await send({ type: "agree", rev });
      again();
    };
    start(name, about, `Open ${name}`, open, [], can);
    return show(false);
  }
  const [first, ...rest] = services.map((service) => ({
    text: several ? `Connect ${service.name}` : "Sign in",
    go: (button: HTMLElement) => {
      get("message").textContent = "";
      void ui.busy(button, signIn(service));
    },
  }));
  if (first) start(name, about, first.text, first.go, rest, can);
  void send({ type: "signedIn" }).then(async (reply) => {
    for (const id of reply.ok ? (reply.result as string[]) : [])
      connected.add(id);
    if (services.length && !connected.size) return show(false);
    if (await allowed(hosts)) return enter();
    // Taken back in Chrome's settings, or needed since an update of Tansy.
    start(
      `${name} needs access`,
      services.length
        ? "Chrome has to allow the sites it works with. You are still signed in."
        : "Chrome has to allow the sites it works with.",
      "Allow and continue",
      async () => ((await allow(hosts)) ? again() : refused()),
    );
    show(false);
  });
}
