import assert from "node:assert/strict";
import { test } from "node:test";
import { registerToolRuntime } from "../extension/background.js";
import { surfaceText } from "../extension/library.js";
import { parseTool } from "../extension/parse.js";
import { READERS, readPage } from "../extension/readers.js";
import { hostName } from "../shared/protocol";
import { catalogKey, readCatalog, readHtmlApps, writeHtmlApps } from "../shared/catalog";
import {
  deleteApp,
  listApps,
  putBackApp,
  restoreApp,
  saveApp,
  syncScripts,
} from "../shared/apps";

type RecordMap = Record<string, any>;

function storage() {
  const data: RecordMap = {};
  return {
    data,
    getKeys: async () => Object.keys(data),
    async get(keys: string | string[] | null) {
      const entries = Object.entries(data).filter(
        ([key]) => !keys || [keys].flat().includes(key),
      );
      return structuredClone(Object.fromEntries(entries));
    },
    async set(change: RecordMap) {
      Object.assign(data, structuredClone(change));
    },
    async remove(keys: string | string[]) {
      for (const key of [keys].flat()) delete data[key];
    },
  };
}

function event() {
  type Listener = (...args: any[]) => unknown;
  const listeners = new Set<Listener>();
  return {
    hasListener: (fn: Listener) => listeners.has(fn),
    addListener: (fn: Listener) => listeners.add(fn),
    emit: (...args: any[]) => [...listeners].map((fn) => fn(...args)),
    listeners,
  };
}

// Real message handlers, in-memory Chrome APIs. No profiles or native hosts.
function setup() {
  const scripts = new Map<string, RecordMap>();
  const worlds = new Map<string, RecordMap>();
  const local = storage();
  const granted = new Set<string>();
  const messages: RecordMap[] = [];
  let documents = 0;
  const chrome = {
    storage: { local, session: storage() },
    permissions: {
      onAdded: event(),
      onRemoved: event(),
      getAll: async () => ({ permissions: [...granted] }),
      contains: async ({ permissions }: { permissions: string[] }) =>
        permissions.every((p) => granted.has(p)),
    },
    offscreen: {
      hasDocument: async () => documents > 0,
      createDocument: async () => {
        assert.equal(++documents, 1);
      },
    },
    runtime: {
      id: "id",
      getURL: (path: string) => "chrome-extension://id/" + path,
      getManifest: () => ({ optional_permissions: ["history"] }),
      onMessage: event(),
      getContexts: async () => [{ documentId: "panel" }],
      async sendMessage(message: RecordMap) {
        messages.push(message);
        if (message.op === "open" && message.tool.code.includes("fail-open"))
          return { error: "Sandbox unavailable" };
        if (message.op === "check")
          return {
            error: message.code.includes("const =") ? "Unexpected token" : null,
          };
        return true;
      },
    },
    userScripts: {
      async resetWorldConfiguration(id: string) {
        worlds.delete(id);
      },
      async configureWorld(config: RecordMap) {
        worlds.set(config.worldId ?? "", config);
      },
      async getScripts({ ids }: { ids?: string[] } = {}) {
        return [...scripts.values()].filter((s) => !ids || ids.includes(s.id));
      },
      async register(items: RecordMap[]) {
        for (const s of items) {
          assert(!scripts.has(s.id));
          scripts.set(s.id, s);
        }
      },
      async update(items: RecordMap[]) {
        for (const s of items) {
          assert(scripts.has(s.id));
          if (s.js[0].code.includes("reject-me"))
            throw new Error("Script rejected");
          scripts.set(s.id, s);
        }
      },
      async unregister({ ids }: { ids: string[] }) {
        for (const id of ids) scripts.delete(id);
      },
    },
    alarms: { onAlarm: event(), getAll: async () => [] },
    commands: { onCommand: event() },
    omnibox: { onInputEntered: event() },
    contextMenus: { onClicked: event() },
    notifications: { onClicked: event() },
    tabs: { query: async () => [] },
  };
  const locks = new Map<string, Promise<unknown>>();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (name: string, work: () => unknown) => {
        const result = (locks.get(name) ?? Promise.resolve()).then(work);
        locks.set(
          name,
          result.catch(() => {}),
        );
        return result;
      },
    },
  });
  Object.assign(globalThis, {
    chrome,
    browser: chrome,
    fetch: async () => new Response(""),
  });
  const restore = registerToolRuntime();
  const sender = {
    id: "id",
    documentId: "panel",
    url: chrome.runtime.getURL("sidepanel.html"),
  };
  function send(type: string, fields: RecordMap = {}) {
    return new Promise<RecordMap>((resolve, reject) => {
      const result = chrome.runtime.onMessage.emit(
        { type, ...fields },
        sender,
        (r: RecordMap) =>
          r.ok ? resolve(r.result) : reject(new Error(r.error)),
      );
      assert.deepEqual(result, [true]);
    });
  }
  return { chrome, send, restore, granted, scripts, worlds, local, messages };
}

// What the panel does while its toast offers Undo. Ending it lets the worker erase.
async function offerUndo(undo: string) {
  let end!: () => void;
  const held = new Promise<void>((resolve) => (end = resolve));
  void navigator.locks.request("undo:" + undo, () => held);
  return async () => {
    end();
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
}

const html = (meta: RecordMap = {}, code = "") =>
  "<!-- tansy " +
  JSON.stringify({ name: "Example", ...meta }) +
  " --><script>" +
  code +
  "</script>";

test("App sync and tool cleanup own separate registrations and script worlds", async () => {
  const { send, restore, scripts, worlds } = setup();
  const app = await saveApp({
    matches: ["https://example.com/*"],
    css: "body {color:red}",
  });
  const id = app.id + "-css";
  const other = "cli:my.tool.html";
  for (const tool of [id, other, "cli:my-tool.html"]) {
    await send("save", { id: tool, html: html() });
    await send("run", { id: tool });
  }
  await Promise.all([syncScripts(), restore()]);
  assert(scripts.has(id));
  assert(scripts.has("tool:" + id));
  assert.equal(worlds.get("")?.messaging, false);
  const world = scripts.get("tool:" + other)?.worldId;
  assert.equal(worlds.get(world)?.messaging, true);
  assert.notEqual(world, scripts.get("tool:cli:my-tool.html")?.worldId);
  await send("remove", { id });
  assert(scripts.has(id));
  await deleteApp(app.id);
  assert(!scripts.has(id));
  assert(scripts.has("tool:" + other));
});

test("Undo of a deletion restores an HTML app with its versions, grants, data and running state", async () => {
  const { send, local, scripts } = setup();
  const id = "notes";
  const first = await send("save", { id, html: html() });
  const wide = html({ capabilities: ["tabs"] });
  const second = await send("save", { ...first, html: wide });
  await send("approve", { ...second, capabilities: ["tabs"] });
  await send("run", second);
  await local.set({ "data:notes:list": [1, { done: true }], "data:other:a": 1 });
  // Stopping any app leaves these empty lists behind.
  await local.set({ menus: {}, rules: {}, deferredPages: {} });
  const { tokens, ...before } = structuredClone(local.data);
  let expire = await offerUndo("one");
  const removed = await send("remove", { ...second, undo: "one" });
  assert.equal(removed, undefined);
  assert.deepEqual(await readHtmlApps(), {});
  assert(!scripts.has("tool:" + id) && !local.data.approved[id]);
  const undo = { id, undo: "one" };
  await assert.rejects(send("putBack", { id, undo: "x" }), /no longer/);
  await send("putBack", undo);
  await expire();
  const { tokens: renewed, ...after } = structuredClone(local.data);
  assert.deepEqual(after, { ...before, deletedApps: {} });
  assert.notEqual(renewed[id], tokens[id]);
  assert(scripts.has("tool:" + id));

  // It never replaces an app that took the ID, and a stopped app stays stopped.
  await assert.rejects(send("putBack", undo), /already in your library/);
  await send("stop", { id });
  expire = await offerUndo("two");
  await send("remove", { ...second, undo: "two" });
  await send("putBack", { id, undo: "two" });
  await expire();
  assert(!local.data.running[id] && !scripts.has("tool:" + id));
  assert("data:notes:list" in local.data);
});

test("Saved data of a deleted app goes when its Undo does, and a new app never inherits it", async () => {
  const { send, local } = setup();
  const data = { "data:notes:list": [1], "data:other:a": 1 };
  const kept = () => Object.keys(local.data).filter((k) => /^data:/.test(k));
  const undo = "offer";
  const ref = { id: "notes", undo };
  const seed = async () => {
    const saved = await send("save", { id: "notes", html: html() });
    await local.set(data);
    return saved;
  };
  // The offer ends.
  let expire = await offerUndo(undo);
  await send("remove", { ...(await seed()), undo });
  assert.equal(kept().length, 2);
  await expire();
  await send("status");
  assert.deepEqual(kept(), ["data:other:a"]);
  assert.deepEqual(local.data.deletedApps, {});
  await assert.rejects(send("putBack", ref), /no longer/);

  // Another app takes the ID while Undo is still offered.
  expire = await offerUndo(undo);
  await send("remove", { ...(await seed()), undo });
  await send("save", { id: "notes", html: html({ name: "New" }) });
  assert.deepEqual(kept(), ["data:other:a"]);
  await local.set({ "data:notes:list": ["new"] });
  await assert.rejects(send("putBack", ref), /already in your library/);
  await expire();
  await send("status");
  assert.deepEqual(local.data["data:notes:list"], ["new"]);

  // Without an offer, as when the agent deletes it, nothing stays.
  await send("remove", { id: "notes" });
  assert.deepEqual(kept(), ["data:other:a"]);

  // A failed write deletes nothing.
  expire = await offerUndo(undo);
  const saved = await seed();
  const write = local.set;
  local.set = async () => {
    throw new Error("Disk full");
  };
  await assert.rejects(send("remove", { ...saved, undo }), /Disk full/);
  local.set = write;
  await expire();
  await send("status");
  assert.equal(kept().length, 2);
  assert((await readHtmlApps()).notes);
});

test("A restarted worker erases what a closed panel left and keeps what can still be undone", async () => {
  const { send, local } = setup();
  const saved = await send("save", { id: "notes", html: html() });
  const expire = await offerUndo("open");
  await send("remove", { ...saved, undo: "open" });
  const { deletedApps } = structuredClone(local.data);
  deletedApps.gone = { ...deletedApps.notes, undo: "closed" };
  await local.set({ deletedApps, "data:notes:a": 1, "data:gone:a": 1 });
  registerToolRuntime();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(Object.keys(local.data.deletedApps), ["notes"]);
  assert("data:notes:a" in local.data && !("data:gone:a" in local.data));
  await expire();
});

test("Undo of a deletion restores a site app in its place with its repair choice", async () => {
  const { local, scripts } = setup();
  const matches = ["https://example.com/*"];
  for (const name of ["One", "Two", "Three"]) {
    await saveApp({ name, matches, css: "a{}" });
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  const id = (await listApps())[1]!.id;
  await saveApp({ id, css: "b{}" });
  const key = "appRepair:" + id;
  await local.set({ [key]: { mode: "never" } });
  const before = structuredClone(local.data);
  const deleted = await deleteApp(id);
  assert(!(key in local.data) && !scripts.has(id + "-css"));
  await putBackApp(deleted);
  assert.deepEqual(local.data, before);
  assert(scripts.has(id + "-css"));
  await assert.rejects(putBackApp(deleted), /already in your library/);

  await saveApp({ id, enabled: false });
  await putBackApp(await deleteApp(id));
  assert.equal((await listApps())[1]?.enabled, false);
  assert(!scripts.has(id + "-css"));
});

test("Failed app persistence rolls back registrations and concurrent edits survive startup sync", async () => {
  const { local, scripts } = setup();
  const app = await saveApp({ matches: ["<all_urls>"], js: "before()" });
  const before = structuredClone([...scripts.values()]);
  const set = local.set;
  local.set = async () => {
    throw new Error("Write failed");
  };
  await assert.rejects(saveApp({ id: app.id, js: "after()" }), /Write failed/);
  await assert.rejects(deleteApp(app.id), /Write failed/);
  assert.deepEqual([...scripts.values()], before);
  assert.deepEqual(await listApps(), [app]);
  local.set = set;
  await Promise.all([
    saveApp({ id: app.id, js: "after()" }),
    syncScripts(),
    saveApp({ id: app.id, css: "body {}" }),
  ]);
  assert.equal(scripts.size, 2);
  assert.match(scripts.get(app.id + "-js")?.js[0].code, /after\(\)/);
});

test("Malformed headers and unsafe IDs fail before saving", async () => {
  const { send, local } = setup();
  for (const meta of [
    { capabilities: "tabs" },
    { capabilities: ["unknown"] },
    { matches: [] },
    { matches: "*://example.com/*" },
    { name: {} },
  ]) {
    assert.throws(() => parseTool(html(meta)));
  }
  for (const id of ["__proto__", "constructor", "a::b"]) {
    await assert.rejects(send("save", { id, html: html() }), /Invalid tool ID/);
  }
  assert.deepEqual(local.data, {});
});

test("Approvals check the revision, declared capabilities and current Chrome grant", async () => {
  const { chrome, send, granted, local } = setup();
  const id = "t";
  const meta = { surface: "background", capabilities: ["history"] };
  await send("save", { id, html: html(meta) });
  const { updatedAt, needsApproval } = await send("run", { id });
  assert.deepEqual(needsApproval, ["history"]);
  await assert.rejects(
    send("approve", { id, capabilities: ["tabs"] }),
    /Tool changed/,
  );
  await assert.rejects(
    send("approve", { id, capabilities: needsApproval }),
    /not granted/,
  );
  granted.add("history");
  const onVisited = event();
  Object.assign(chrome, { history: { onVisited } });
  chrome.permissions.onAdded.emit();
  chrome.permissions.onAdded.emit();
  assert.equal(onVisited.listeners.size, 1);
  await send("save", { id, html: html(meta, "1") });
  await assert.rejects(
    send("approve", { id, updatedAt, capabilities: needsApproval }),
    /Tool changed/,
  );
  await send("approve", { id, capabilities: needsApproval });
  await assert.rejects(send("run", { id, updatedAt }), /Tool changed/);
  const { token } = await send("run", { id });
  assert(local.data.running[id]);
  granted.clear();
  chrome.permissions.onRemoved.emit({ permissions: ["history"] });
  assert(!(await send("status")).running[id]);
  await assert.rejects(
    send("rpc", { token, method: "store.get" }),
    /not running/,
  );
  granted.add("history");
  assert.deepEqual((await send("run", { id })).needsApproval, ["history"]);
});

test("Invalid live edits preserve the running version. Expanded scope waits for Run", async () => {
  const { send, scripts, local } = setup();
  const id = "live",
    meta = { matches: ["https://example.com/*"] };
  const original = html(meta, "1");
  await send("save", { id, html: original });
  const { token } = await send("run", { id });
  await assert.rejects(
    send("save", { id, html: html(meta, "const = 1") }),
    /Syntax error/,
  );
  await assert.rejects(
    send("save", { id, html: html(meta, "'reject-me'") }),
    /Script rejected/,
  );
  assert.equal((await readHtmlApps())[id]!.html, original);
  assert.equal(local.data.tokens[id], token);
  assert(scripts.has("tool:" + id));
  await send("save", { id, html: html() });
  assert(!scripts.has("tool:" + id));
  assert(!local.data.running[id]);
  await send("run", { id });
  await send("save", { id, html: html({ capabilities: ["tabs"] }) });
  assert(!local.data.running[id]);
  assert.deepEqual((await send("run", { id })).needsApproval, ["tabs"]);
});

test("Tool data stays private and stale instances cannot act on a new run", async () => {
  const { send, local } = setup();
  const start = async (id: string) => {
    await send("save", { id, html: html({ surface: "panel" }) });
    return (await send("run", { id })).token;
  };
  const [a, b] = await Promise.all([start("cli"), start("cli:one")]);
  await send("rpc", {
    token: b,
    method: "store.set",
    params: { key: "counter", value: 7 },
  });
  const params = { path: "storage.local.get", args: [null] };
  assert.deepEqual(
    await send("rpc", { token: a, method: "chrome", params }),
    {},
  );
  await send("remove", { id: "cli" });
  assert.deepEqual(await send("rpc", { token: b, method: "chrome", params }), {
    counter: 7,
  });
  await send("run", { id: "cli:one" });
  await assert.rejects(
    send("rpc", { token: b, method: "stop" }),
    /not running/,
  );
  await Promise.all([
    send("run", { id: "cli:one" }),
    send("stop", { id: "cli:one" }),
  ]);
  assert(!local.data.running["cli:one"]);
});

test("A discarded panel document cannot leave a phantom tool running", async () => {
  const { chrome, send } = setup();
  await send("save", { id: "p", html: html({ surface: "panel" }) });
  await send("run", { id: "p" });
  assert((await send("status")).running.p);
  chrome.runtime.getContexts = async () => [{ documentId: "another-panel" }];
  assert(!(await send("status")).running.p);
});

test("Stale chat and theme edits neither overwrite newer versions nor recreate deleted tools", async () => {
  const { send } = setup();
  const first = await send("save", { html: html() });
  const next = await send("save", { ...first, html: html({ name: "New" }) });
  await assert.rejects(
    send("save", { ...first, html: html({ name: "Old" }) }),
    /changed or was removed/,
  );
  assert.equal((await send("status")).tools[first.id].name, "New");
  await send("remove", { id: first.id });
  await assert.rejects(
    send("save", { ...next, html: html() }),
    /changed or was removed/,
  );
  assert.deepEqual((await send("status")).tools, {});
});

test("An approved AI tool reaches the selected native provider without folder sync", async () => {
  const { chrome, send, local, messages } = setup();
  const onMessage = event();
  const hosts: string[] = [];
  Object.assign(chrome.runtime, {
    connectNative: (name: string) => {
      hosts.push(name);
      return {
        onMessage,
        onDisconnect: event(),
        disconnect() {},
        postMessage(request: RecordMap) {
          assert.equal(request.type, "complete");
          assert.equal(request.provider, "codex");
          assert.deepEqual(request.messages, [
            { role: "user", content: "hello" },
          ]);
          onMessage.emit({ type: "text", text: "answer" });
          onMessage.emit({ type: "result" });
        },
      };
    },
  });
  await local.set({ provider: "codex" });
  const id = "writer";
  await send("save", {
    id,
    html: html({ surface: "background", capabilities: ["ai"] }),
  });
  await send("approve", { id, capabilities: ["ai"] });
  const { token } = await send("run", { id });
  const answer = await send("rpc", {
    token,
    method: "ai",
    params: { prompt: "hello" },
  });
  assert.equal(answer, "answer");
  assert.deepEqual(hosts, [hostName]);
  assert(!messages.some((m) => m.op === "poll" || m.op === "ai"));
});

test("An extension reload defers page apps until permission returns and rechecks each revision", async () => {
  const { chrome, send, restore, granted, local, scripts } = setup();
  granted.add("history");
  for (const id of ["same", "edited", "stopped", "revoked"]) {
    const capabilities = id === "revoked" ? ["history"] : [];
    await send("save", { id, html: html({ capabilities }) });
    await send("approve", { id, capabilities });
    await send("run", { id });
  }
  const oldToken = local.data.tokens.same;
  const getScripts = chrome.userScripts.getScripts;
  chrome.userScripts.getScripts = async () => {
    throw new Error("Disabled");
  };
  await restore();
  await send("resumePages");
  assert.deepEqual(local.data.running, {});
  assert.deepEqual(Object.keys(local.data.tokens), []);
  await send("save", { id: "edited", html: html({}, "1") });
  await send("stop", { id: "stopped" });
  granted.clear();
  chrome.userScripts.getScripts = getScripts;
  await send("resumePages");
  assert.deepEqual(local.data.running, { same: true });
  assert.deepEqual(local.data.deferredPages, {});
  assert(scripts.has("tool:same"));
  assert(!scripts.has("tool:edited"));
  assert(!scripts.has("tool:revoked"));
  assert(!scripts.has("tool:stopped"));
  const token = local.data.tokens.same;
  assert.notEqual(token, oldToken);
  await send("resumePages");
  assert.equal(local.data.tokens.same, token);
});

test("Restart does not resume a saved tool with missing permissions", async () => {
  const { send, restore, granted, local, messages } = setup();
  const id = "audit";
  granted.add("history");
  await send("save", {
    id,
    html: html({ surface: "background", capabilities: ["history"] }),
  });
  await send("approve", { id, capabilities: ["history"] });
  await send("run", { id });
  granted.clear();
  await restore();
  assert(!local.data.running[id]);
  assert.equal(messages.filter((m) => m.op === "open").length, 1);
  assert.deepEqual((await send("run", { id })).needsApproval, ["history"]);
});

test("An app saved with access Tansy no longer has stays listed, stops and says why", async () => {
  const { send, restore, local, scripts, messages } = setup();
  const gone = /no longer has access to cookies/;
  const old = html({ matches: ["https://example.com/*"], capabilities: ["cookies"] });
  await assert.rejects(send("save", { id: "new", html: old }), gone);
  // Saved, allowed and running when an older Tansy was updated.
  await send("save", {
    id: "session",
    html: html({ matches: ["https://example.com/*"] }),
  });
  await send("run", { id: "session" });
  const apps = await readHtmlApps();
  apps.session = { ...apps.session!, html: old, capabilities: ["cookies"] };
  await writeHtmlApps(apps, { approved: { session: ["cookies"] } });
  await restore();
  assert(!local.data.running.session);
  assert(!scripts.has("tool:session"));
  assert(
    messages.some(({ type, entry }) => type === "log" && gone.test(entry.message)),
  );
  assert.equal(surfaceText((await readHtmlApps()).session), "example.com");
  await assert.rejects(send("run", { id: "session" }), gone);
  // A version that does without it runs.
  await send("save", {
    id: "session",
    html: html({ matches: ["https://example.com/*"] }),
  });
  await send("run", { id: "session" });
  assert(local.data.running.session);
});

test("A sandbox startup failure restores the previous background definition", async () => {
  const { send, local } = setup();
  const id = "scheduled";
  const meta = { surface: "background" };
  const working = html(meta, "1");
  await send("save", { id, html: working });
  await send("run", { id });
  await assert.rejects(
    send("save", { id, html: html(meta, "'fail-open'") }),
    /Sandbox unavailable/,
  );
  assert.equal((await readHtmlApps())[id]!.html, working);
  assert(local.data.running[id]);
});

test("Apps keep only the last two definitions across edits, undo, pause and retry", async () => {
  const { scripts, local } = setup();
  const matches = ["https://example.org/*"];
  const features = ["a", "b", "c", "d"].map((id) => ({
    id,
    name: "Feature " + id,
  }));
  const build = (active: typeof features) => ({
    features: active,
    css: active.map((f) => "." + f.id + " {display:none}").join("\n"),
  });
  let app = await saveApp({ matches, ...build(features.slice(0, 1)) });
  for (let i = 2; i <= 4; i++) {
    app = await saveApp({ id: app.id, ...build(features.slice(0, i)) });
    assert.equal(app.version, i);
    assert.equal(app.previous?.version, i - 1);
    assert(!Object.hasOwn(app.previous!, "previous"));
  }
  const id = app.id;
  const undone = await restoreApp(app);
  assert.equal(undone.version, 3);
  assert.equal(undone.css, build(features.slice(0, 3)).css);
  assert.equal(undone.previous?.version, 4);
  await assert.rejects(restoreApp(app), /app changed/);
  const redone = await restoreApp(undone);
  assert.equal(redone.version, 4);
  const next = await saveApp({ id, ...build(features.slice(1)) });
  assert.equal(next.version, 5);
  assert.deepEqual(next.previous?.features, features);
  assert.deepEqual(next.features, features.slice(1));
  const paused = await saveApp({ id, enabled: false });
  assert.deepEqual(paused.previous, next.previous);
  const back = await restoreApp(paused);
  assert.equal(back.version, 4);
  assert.equal(back.enabled, false);
  assert.equal(scripts.size, 0);
  const enabled = await saveApp({ id, enabled: true });
  assert.equal(enabled.previous?.version, 5);
  assert(scripts.get(id + "-css")?.js[0].code.includes(".a {display:none}"));
  const before = structuredClone(local.data);
  const registrations = structuredClone([...scripts.values()]);
  await assert.rejects(
    saveApp(
      { id, js: "throw new Error()" },
      {
        verify: async () => {
          assert.deepEqual(local.data, before);
          throw new Error("Startup failed");
        },
      },
    ),
    /Startup failed/,
  );
  assert.deepEqual(local.data, before);
  assert.deepEqual([...scripts.values()], registrations);
  assert.equal((await saveApp({ id, ...build(features) })).version, 4);
  assert.equal((await saveApp({ id, name: "Changed" })).version, 6);
});

test("Legacy app definitions remain recoverable after the first edit", async () => {
  const { local } = setup();
  const { version, features, previous, ...legacy } = await saveApp({
    matches: ["https://example.org/*"],
    name: "Original",
    js: "example()",
  });
  delete local.data[catalogKey];
  local.data.apps = [legacy];
  const migrated = await saveApp({ id: legacy.id, js: "updated()" });
  assert.equal(migrated.previous?.version, 1);
  const restored = await restoreApp(migrated);
  assert.equal(restored.js, legacy.js);
  assert.deepEqual(restored.features, []);
  assert.equal(restored.createdAt, legacy.createdAt);
});

test("HTML revisions undo and redo in the same catalog as site edits", async () => {
  const { send, local, scripts } = setup();
  const [site, first] = await Promise.all([
    saveApp({ matches: ["https://example.org/*"], css: "body {color:navy}" }),
    send("save", { html: html({ name: "First" }) }),
  ]);
  const { id } = first;
  assert.equal((await readCatalog()).length, 2);
  assert(!("tools" in local.data));
  assert(!("apps" in local.data));
  await assert.rejects(send("restoreApp", first), /No previous/);
  await assert.rejects(
    send("save", { ...first, html: html({}, "const = 3") }),
    /Syntax error/,
  );
  assert.equal((await readHtmlApps())[id]!.updatedAt, first.updatedAt);
  const second = await send("save", {
    ...first,
    html: html({ name: "Second" }),
  });
  await send("run", second);
  const current = async () => (await readHtmlApps())[id]!;
  const after = await current();
  assert.equal(after.version, 2);
  assert.equal(after.previous?.name, "First");
  await assert.rejects(send("restoreApp", { id }), /revision is required/);
  await assert.rejects(send("restoreApp", first), /changed or was removed/);
  await assert.rejects(send("remove", first), /changed or was removed/);
  const back = await send("restoreApp", second);
  const restored = await current();
  assert.equal(restored.version, 1);
  assert.equal(restored.previous?.version, 2);
  assert.equal(restored.name, "First");
  assert.equal(restored.createdAt, after.createdAt);
  assert(!Object.hasOwn(restored.previous!, "previous"));
  assert(local.data.running[id]);
  assert.match(scripts.get("tool:" + id)?.js[0].code, /"name":"First"/);
  const forward = await send("restoreApp", back);
  assert.equal((await current()).version, 2);
  assert((await current()).updatedAt > back.updatedAt);
  await send("stop", { id });
  const paused = await send("restoreApp", forward);
  assert(!local.data.running[id]);
  await send("save", { ...paused, html: html({ name: "Third" }) });
  assert.equal((await current()).version, 3);
  assert.equal((await current()).previous?.name, "First");
  await send("remove", { id });
  assert.deepEqual(await listApps(), [site]);
});

test("Undo of an HTML revision never resurrects grants or expands scope silently", async () => {
  const { send, local, scripts } = setup();
  const id = "permissions";
  const wide = html({ capabilities: ["tabs"] });
  const narrow = html({ matches: ["https://example.com/*"] });
  const first = await send("save", { id, html: wide });
  await send("approve", { ...first, capabilities: ["tabs"] });
  const { token } = await send("run", first);
  const second = await send("save", { ...first, html: narrow });
  await send("run", second);
  const back = await send("restoreApp", second);
  assert(!local.data.running[id]);
  assert(!scripts.has("tool:" + id));
  assert.deepEqual(local.data.approved[id], []);
  assert.deepEqual((await send("run", back)).needsApproval, ["tabs"]);
  await assert.rejects(
    send("rpc", { token, method: "store.get" }),
    /not running/,
  );
  await send("restoreApp", back);
  assert(!local.data.running[id]);
});

test("Failed writes leave the prior registration, token, undo slot and grants intact", async () => {
  const { send, local, scripts } = setup();
  const first = await send("save", { html: html({ capabilities: ["tabs"] }) });
  const { id } = first;
  await send("approve", { ...first, capabilities: ["tabs"] });
  await send("run", first);
  const before = structuredClone(local.data);
  const registrations = structuredClone([...scripts.values()]);
  const write = local.set;
  local.set = async (change) => {
    if (catalogKey in change) throw new Error("Catalog write failed");
    await write(change);
  };
  for (const edit of [html({ name: "New" }), html({ surface: "background" })]) {
    await assert.rejects(
      send("save", { ...first, html: edit }),
      /Catalog write failed/,
    );
  }
  await assert.rejects(send("remove", first), /Catalog write failed/);
  assert.deepEqual(local.data, before);
  assert.deepEqual([...scripts.values()], registrations);
  assert((await send("status")).running[id]);
});

test("A failed background undo restores both revisions and restarts the current app", async () => {
  const { send } = setup();
  const meta = { surface: "background" };
  const first = await send("save", { html: html(meta, "'fail-open'") });
  const second = await send("save", {
    ...first,
    html: html(meta, "'working'"),
  });
  await send("run", second);
  const before = (await readHtmlApps())[first.id];
  await assert.rejects(send("restoreApp", second), /Sandbox unavailable/);
  assert.deepEqual((await readHtmlApps())[first.id], before);
  assert((await send("status")).running[first.id]);
});

test("Folder updates own synced revisions, removals and restores", async () => {
  const { send, local } = setup();
  const file = "one.html";
  const id = "cli:" + file;
  const sync = async (contents?: string) => {
    globalThis.fetch = async () =>
      Response.json({ tools: contents ? [{ file, html: contents }] : [] });
    await send("bridge-tick");
  };
  await local.set({ settings: { bridgeToken: "test" } });
  await sync(html());
  await sync(html({ name: "Updated" }));
  const saved = (await readHtmlApps())[id]!;
  assert.equal(saved.source, "cli");
  assert.equal(saved.version, 2);
  const ref = { id, updatedAt: saved.updatedAt };
  await assert.rejects(send("save", { ...ref, html: html() }), /synced/);
  await assert.rejects(
    send("save", { ...ref, html: html(), source: "cli" }),
    /synced/,
  );
  await assert.rejects(send("restoreApp", ref), /synced/);
  await assert.rejects(send("remove", ref), /synced/);
  assert.deepEqual((await readHtmlApps())[id], saved);
  await sync();
  assert.deepEqual(await readHtmlApps(), {});
});

test("Panel owners without a live app or visible document cannot leave stale runtime state", async () => {
  const { send, chrome, local } = setup();
  const first = await send("save", { html: html({ surface: "panel" }) });
  await send("run", first);
  await chrome.storage.session.set({ panelOwners: { stale: "panel" } });
  assert.deepEqual((await send("status")).running, {});
  assert.deepEqual(local.data.tokens, {});
  assert.deepEqual(chrome.storage.session.data.panelOwners, {});
});

test("After worker restart, RPC caches only app metadata and checks grants on every call", async () => {
  const { send, local } = setup();
  const id = "cold";
  const token = "existing-run";
  await local.set({
    tools: {
      [id]: {
        id,
        name: "Example",
        surface: "page",
        capabilities: ["tabs"],
        html: html({ capabilities: ["tabs"] }),
        updatedAt: 1,
      },
    },
    running: { [id]: true },
    tokens: { [id]: token },
    approved: { [id]: ["tabs"] },
  });
  const get = local.get;
  let reads = 0;
  local.get = async (keys) => {
    if (!keys || [keys].flat().includes(catalogKey)) reads++;
    return get(keys);
  };
  const tabs = () =>
    send("rpc", {
      token,
      method: "chrome",
      params: { path: "tabs.query", args: [{}] },
    });
  assert.deepEqual(await tabs(), []);
  assert.equal(reads, 1);
  assert.deepEqual(await tabs(), []);
  await local.set({ approved: {} });
  await assert.rejects(tabs(), /capabilities/);
  assert.equal(reads, 1);
});

// Runs a reader as Chrome does: from its text, inside a page. Time passes at once,
// and `later` changes the page after a number of waits.
type Main = { label?: string; feed?: boolean; items?: RecordMap };
function inMaps(
  address: string,
  mains: Main[],
  later: Record<number, () => void> = {},
) {
  let waits = 0;
  const location = new URL(address);
  const node = ({ label, feed, items = {} }: Main) => ({
    getAttribute: () => label,
    querySelector: (query: string) => {
      if (query === '[role="feed"]') return feed ? {} : null;
      if (query === "[data-item-id]") return Object.values(items)[0] ?? null;
      return items[query] ?? null;
    },
  });
  const document = {
    querySelectorAll: () => mains.filter((main) => main.label).map(node),
  };
  const answer = new Function(
    "location",
    "document",
    "setTimeout",
    `return (${READERS.maps.read})()`,
  )(location, document, (done: () => void) => {
    later[++waits]?.();
    queueMicrotask(done);
  });
  return Promise.resolve(answer).then((read) => ({ read, waits }));
}

const place = "https://www.google.com/maps/place/Sample+Studio/@1,2,17z";
const plusCode = { '[data-item-id="oloc"]': {} };
const website = {
  'a[data-item-id="authority"]': { href: "https://sample.example/" },
};
const phone = {
  '[data-item-id^="phone:tel:"]': {
    dataset: { itemId: "phone:tel:+15550100" },
  },
};
const listing: Main = {
  label: " Sample Studio ",
  items: { ...website, ...phone, ...plusCode },
};
const business = {
  name: "Sample Studio",
  website: "https://sample.example/",
  phone: "+15550100",
};

test("The Maps reader returns a listing and nothing from any other page", async () => {
  const read = async (address: string, mains: Main[]) =>
    (await inMaps(address, mains)).read;
  assert.deepEqual(await read(place, [listing]), business);
  // The results stay beside the listing, with or without a name of their own.
  for (const label of [undefined, "Results for studio"])
    assert.deepEqual(await read(place, [{ label, feed: true }, listing]), {
      ...business,
    });
  assert.deepEqual(
    await read(place.replace(".com", ".com.ar"), [
      { label: "Sample Studio", items: plusCode },
    ]),
    { name: "Sample Studio", website: "", phone: "" },
  );
  assert.equal(await read(place, []), null);
  assert.equal(await read(place, [{ label: "Results", feed: true }]), null);
  // The address follows a click on a result a moment later.
  const search = "https://www.google.com/maps/search/studio";
  assert.deepEqual(await read(search, [{ feed: true }, listing]), business);
  assert.equal(await read(search, [{ feed: true }]), null);
  for (const other of [
    "https://www.google.com/search?q=/maps/place/",
    "https://maps.example/maps/place/Sample",
    "https://www.google.com.example/maps/place/Sample",
  ])
    assert.equal(await read(other, [listing]), null);
  // The addresses Chrome grants are the ones the reader accepts.
  for (const host of READERS.maps.hosts)
    assert.deepEqual(
      await read(host.replace("*", "maps/place/Sample"), [listing]),
      business,
    );
});

test("The Maps reader waits for the website and phone of a listing", async () => {
  // Maps shows the name and an empty phone first, then the rest.
  const items: RecordMap = { '[data-item-id="phone:"]': {} };
  const slow = await inMaps(place, [{ ...listing, items }], {
    5: () => {
      delete items['[data-item-id="phone:"]'];
      Object.assign(items, listing.items);
    },
  });
  assert.deepEqual(slow, { read: business, waits: 5 });
  // A business that serves an area has no plus code, so its details have to do.
  const area = await inMaps(place, [
    { ...listing, items: { ...website, ...phone } },
  ]);
  assert.deepEqual(area.read, business);
  assert(area.waits > 10 && area.waits < 30);
});

test("An app reads only the pages of the reader it declares", async () => {
  const { chrome, send } = setup();
  const tabs = [
    { id: 1, url: "https://bank.example/maps/place/x", active: true },
    { id: 2, url: place, active: false },
  ];
  const ran: RecordMap[] = [];
  let closed = false;
  Object.assign(chrome, {
    tabs: {
      query: async ({ url, active }: { url: string[]; active?: boolean }) =>
        tabs.filter(
          (tab) =>
            url.some((host) => tab.url.startsWith(host.slice(0, -1))) &&
            (!active || tab.active),
        ),
    },
    scripting: {
      async executeScript(injection: RecordMap) {
        ran.push(injection);
        if (closed) throw new Error("No tab with id: 2.");
        return [{ result: business }];
      },
    },
  });
  const start = async (id: string, capabilities: string[]) => {
    await send("save", { id, html: html({ surface: "panel", capabilities }) });
    const { needsApproval } = await send("run", { id });
    // No Chrome permission stands behind a reader, so approving asks for none.
    if (needsApproval)
      await send("approve", { id, capabilities: needsApproval });
    const { token } = await send("run", { id });
    return (method: string, params: RecordMap) =>
      send("rpc", { token, method, params });
  };
  const rpc = await start("reader", ["read:maps"]);
  const maps = (tabId?: number) => rpc("page.read", { name: "maps", tabId });

  // Neither the active tab nor a tab the app names is read outside Maps.
  for (const tabId of [undefined, 1, 9]) assert.equal(await maps(tabId), null);
  assert.deepEqual(ran, []);
  assert.deepEqual(await maps(2), business);
  assert.deepEqual(ran.pop(), {
    target: { tabId: 2 },
    func: READERS.maps.read,
    world: "ISOLATED",
  });
  tabs[0]!.active = false;
  tabs[1]!.active = true;
  assert.deepEqual(await maps(), business);
  closed = true;
  assert.equal(await maps(), null);

  // A reader opens no chrome.* namespace, no event and no other page access.
  for (const path of [
    "read:maps.query",
    "tabs.query",
    "scripting.executeScript",
  ])
    await assert.rejects(rpc("chrome", { path, args: [{}] }), /capabilities/);
  await assert.rejects(
    rpc("subscribe", { path: "read:maps.onRead" }),
    /Unsupported event/,
  );
  await assert.rejects(rpc("page.run", { code: "1" }), /"pages" capability/);
  for (const name of ["other", "constructor", undefined])
    await assert.rejects(rpc("page.read", { name }), /capability/);
  const plain = await start("plain", ["pages"]);
  await assert.rejects(plain("page.read", { name: "maps" }), /"read:maps"/);
  await assert.rejects(readPage("other"), /Unknown page reader/);
});

test("An app works with pages only on its sites, and a new site asks again", async () => {
  const { chrome, send } = setup();
  const tabs = [
    { id: 1, url: "https://crm.example/protected", active: true },
    { id: 2, url: "https://bank.example/", active: false },
  ];
  const ran: RecordMap[] = [];
  Object.assign(chrome, {
    tabs: {
      query: async ({ url, active }: { url?: string[]; active?: boolean }) =>
        tabs.filter(
          (tab) =>
            (!url || url.some((m) => tab.url.startsWith(m.slice(0, -1)))) &&
            (!active || tab.active),
        ),
    },
    scripting: {
      executeScript: async ({ target }: RecordMap) => [
        { documentId: "doc-" + target.tabId },
      ],
    },
  });
  Object.assign(chrome.userScripts, {
    async execute({ target }: RecordMap) {
      ran.push(target);
      return [{ result: "ran in " + target.tabId }];
    },
  });
  const app = (matches?: string[]) =>
    html({ surface: "background", capabilities: ["pages"], matches });
  const site = ["https://crm.example/*"];
  const saved = await send("save", { html: app(site) });
  const asked = await send("run", saved);
  assert.deepEqual(asked.needsApproval, ["pages"]);
  assert.deepEqual(asked.sites, site);
  await send("approve", { ...saved, capabilities: ["pages"] });
  let { token } = await send("run", saved);

  const run = (tabId?: number) =>
    send("rpc", { token, method: "page.run", params: { code: "1", tabId } });
  assert.equal(await run(), "ran in 1");
  assert.equal(await run(1), "ran in 1");
  assert.deepEqual(ran.at(-1), { tabId: 1, documentIds: ["doc-1"] });
  await assert.rejects(run(2), /NO_PAGE/);
  tabs[0]!.active = false;
  tabs[1]!.active = true;
  await assert.rejects(run(), /NO_PAGE/);
  assert.equal(ran.length, 2);

  // The same sites keep the approval, and one more takes it back.
  const same = await send("save", {
    ...saved,
    html: app(site) + "<p>Edited</p>",
  });
  assert.equal((await send("status", { summary: true })).running[saved.id], true);
  const wider = await send("save", {
    ...same,
    html: app([...site, "https://mail.example/*"]),
  });
  assert.equal(
    (await send("status", { summary: true })).running[saved.id],
    undefined,
  );
  assert.deepEqual((await send("run", wider)).needsApproval, ["pages"]);

  // Without sites it asks for every website, and works on any tab.
  const open = await send("save", { ...wider, html: app() });
  assert.deepEqual((await send("run", open)).sites, ["<all_urls>"]);
  await send("approve", { ...open, capabilities: ["pages"] });
  ({ token } = await send("run", open));
  assert.equal(await run(2), "ran in 2");
});

test("Checking an SDK app inspects syntax, permissions and runtime without launching it", async () => {
  const { send, scripts } = setup();
  for (const surface of ["page", "panel", "background"]) {
    const saved = await send("save", { html: html({ surface }) });
    assert.deepEqual(await send("checkApp", saved), {
      state: "stopped",
      missing: [],
    });
    assert.deepEqual((await send("status", { summary: true })).running, {});
    await send("run", saved);
    assert.equal(
      (await send("checkApp", saved)).state,
      surface === "page" ? "registered" : surface,
    );
    if (surface === "page") {
      scripts.clear();
      await assert.rejects(send("checkApp", saved), /not registered/);
    }
    await send("stop", saved);
    await assert.rejects(
      send("checkApp", { ...saved, updatedAt: 0 }),
      /changed/,
    );
  }
  const gated = await send("save", {
    html: html({ capabilities: ["history"] }),
  });
  assert.deepEqual(await send("checkApp", gated), {
    state: "stopped",
    missing: ["history"],
  });
});
