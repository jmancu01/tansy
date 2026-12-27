// Exercise the packaged extension and real server with a simulated model and no native host.
import assert from "node:assert/strict";
import { once } from "node:events";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { MockLanguageModelV4 } from "ai/test";
import { agent } from "../cloud/agent.ts";

const token = "fixture-only-cloud-access-token-123456";
const inspect = { id: "look", name: "inspect", input: { selector: "#promo" } };
const save = {
  id: "hide",
  name: "save_app",
  input: {
    name: "Quiet shop",
    matches: ["http://127.0.0.1/*"],
    css: "#promo { display: none !important }",
    features: [
      {
        id: "hide-promo",
        name: "Hide promotion",
        check: { selector: "#promo", expect: "hidden" },
      },
    ],
  },
};
const requests = [];
const titled = [];
let pendingResponse;
// What an OpenAI-compatible API key received, and how to end the reply it holds.
const keyed = [];
let endKeyed;
async function keyedReply(req, res) {
  assert.equal(req.headers.authorization, "Bearer sk-example");
  let body = "";
  for await (const chunk of req) body += chunk;
  const chunk = (delta, finish_reason = null) =>
    `data: ${JSON.stringify({ id: "reply", object: "chat.completion.chunk", created: 1, model: "example", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
  const end = (content) => {
    res.write(chunk({ content }));
    res.end(chunk({}, "stop") + "data: [DONE]\n\n");
  };
  res.writeHead(200, { "content-type": "text/event-stream" });
  if (body.includes("<message>")) return end("Example title");
  const last = JSON.parse(body).messages.at(-1).content;
  keyed.push(last);
  if (last.includes("Hold")) {
    res.write(chunk({ content: "Working on it. " }));
    endKeyed = end;
  } else end("Answered with the key.");
}
const server = createServer(async (req, res) => {
  if (req.url === "/v1/chat/completions") return keyedReply(req, res);
  if (req.url !== "/api/agent") {
    res.writeHead(200, { "content-type": "text/html" });
    return res.end(
      '<!doctype html><title>Shop</title><h1>Products</h1><aside id="promo">Flash sale</aside>',
    );
  }
  if (req.method !== "POST" || req.headers.authorization !== "Bearer " + token)
    return res.writeHead(401).end();
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  // The title of a chat runs beside its first turn, in no set order.
  if (body.prompt?.includes("<message>")) titled.push(body);
  else requests.push(body);
  const run = (model) =>
    agent(
      new Request("http://127.0.0.1/api/agent", {
        method: req.method,
        headers: {
          authorization: req.headers.authorization,
          "content-type": req.headers["content-type"],
        },
        body: Buffer.concat(chunks),
      }),
      token,
      model,
    );
  if (body.kind === "inference") {
    const response = await run(
      new MockLanguageModelV4({
        doGenerate: {
          content: [{ type: "text", text: "A short answer." }],
          finishReason: { unified: "stop" },
          usage: { inputTokens: { total: 8 }, outputTokens: { total: 4 } },
        },
      }),
    );
    res.writeHead(response.status, Object.fromEntries(response.headers));
    return res.end(await response.text());
  }
  res.writeHead(200, { "content-type": "application/x-ndjson" });
  const write = (event) => res.write(JSON.stringify(event) + "\n");
  if (body.messages.at(-1).text.includes("Ask before running")) {
    write({
      type: "done",
      calls: [
        {
          id: "js",
          name: "run_js",
          input: { code: "document.body.dataset.ran = 1" },
        },
      ],
    });
    return res.end();
  }
  if (body.messages.at(-1).text.includes("Without the page")) {
    write({ type: "delta", text: "No page attached." });
    write({ type: "done", calls: [] });
    return res.end();
  }
  if (body.messages.at(-1).text.includes("Wait for me")) {
    // Leave the response open. Seeing this text and then stopping exercises
    // incremental rendering and cancellation, not just buffered playback.
    pendingResponse = res;
    write({ type: "delta", text: "Waiting for your signal." });
    return;
  }
  // Only the provider response is simulated on the main path. Both sides
  // must agree on how to serialize tool calls, chat history and results.
  const next = [inspect, save][body.steps.length];
  const frames = next
    ? [
        {
          type: "tool-call",
          toolCallId: next.id,
          toolName: next.name,
          input: JSON.stringify(next.input),
        },
      ]
    : [
        { type: "text-start", id: "t" },
        { type: "text-delta", id: "t", delta: "The promotion is hidden." },
        { type: "text-end", id: "t" },
      ];
  frames.push({
    type: "finish",
    finishReason: { unified: next ? "tool-calls" : "stop" },
    usage: { inputTokens: { total: 8 }, outputTokens: { total: 4 } },
  });
  const model = new MockLanguageModelV4({
    doStream: {
      stream: new ReadableStream({
        start(controller) {
          for (const frame of frames) controller.enqueue(frame);
          controller.close();
        },
      }),
    },
  });
  const response = await run(model);
  assert.equal(response.status, 200);
  for await (const chunk of response.body) res.write(chunk);
  res.end();
});

const dir = mkdtempSync(join(tmpdir(), "tansy-cloud-"));
const extension = join(dir, "extension");
const launch = () =>
  chromium.launchPersistentContext(join(dir, "profile"), {
    channel: "chromium",
    headless: true,
    args: [
      "--disable-extensions-except=" + extension,
      "--load-extension=" + extension,
    ],
  });
let context;
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port + "/";
  cpSync(resolve("build/chrome"), extension, { recursive: true });
  // A fresh extension ID cannot connect to a developer's installed connector.
  const path = join(extension, "manifest.json");
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  delete manifest.key;
  writeFileSync(path, JSON.stringify(manifest));
  context = await launch();
  context.setDefaultTimeout(12000);
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker"));
  const id = new URL(worker.url()).hostname;
  const details = await context.newPage();
  await details.goto("chrome://extensions/?id=" + id);
  await details.locator("#allow-user-scripts").click();
  await details.close();

  const panel = await context.newPage();
  await panel.setViewportSize({ width: 380, height: 720 });
  await panel.goto("chrome-extension://" + id + "/sidepanel.html");
  const button = (name) => panel.getByRole("button", { name, exact: true });
  await button("Menu").click();
  await panel.locator("#recents").getByTitle("Settings").click();
  await button("Add account").click();
  await panel
    .locator(".choices")
    .getByText("Tansy Cloud", { exact: true })
    .click();
  const form = panel.locator("#cloud");
  await form.locator("[name=url]").fill(url + "api/agent");
  await form.locator("[name=token]").fill(token);
  await form.evaluate((el) => el.requestSubmit());
  await form.waitFor({ state: "hidden" });
  await panel.getByTitle("Back to chat").click();
  await panel.locator(".model").filter({ hasText: "Tansy Cloud" }).waitFor();

  const shop = await context.newPage();
  await shop.goto(url + "?token=private#fragment");
  await shop.bringToFront();
  const message = panel.getByRole("textbox", { name: "Message" });
  async function send(text) {
    await message.fill(text);
    await message.press("Enter");
  }
  const pageChip = panel.locator("[data-use-page]");
  await pageChip.waitFor();
  await send("Hide the promotion on this site");
  const consent = panel.locator("#app-consent[open]");
  await consent.waitFor();
  assert.equal(await shop.locator("#promo").isVisible(), true);
  assert.equal(requests.length, 2);
  assert.match(requests[0].messages.at(-1).text, /Hide the promotion/);
  assert.ok(!JSON.stringify(requests[0]).includes("private"));
  const inspected = requests[1].steps[0].calls[0];
  assert.equal(inspected.id, inspect.id);
  assert.match(inspected.reply.content[0].text, /Flash sale/);
  await consent.locator(".btn:not(.quiet)").click();
  await panel.getByText("The promotion is hidden.", { exact: true }).waitFor();
  await panel.getByTitle("Send message").waitFor();
  assert.equal(requests.length, 3);
  const saved = requests[2].steps[1].calls[0];
  assert.equal(saved.id, save.id);
  assert.match(saved.reply.content[0].text, /hide-promo: Passed · 1 checked/);

  const hidden = (page) =>
    page.waitForFunction(() => {
      const promo = document.querySelector("#promo");
      return promo && getComputedStyle(promo).display === "none";
    });
  await hidden(shop);
  await shop.reload();
  await hidden(shop);
  await send("Wait for me");
  await panel.getByText("Waiting for your signal.", { exact: true }).waitFor();
  // A server in use cannot be removed, and the button says why.
  await button("Menu").click();
  await panel.locator("#recents").getByTitle("Settings").click();
  const removeCloud = button("Remove Tansy Cloud");
  await removeCloud.getByText("A chat is running").waitFor();
  assert.equal(await removeCloud.getAttribute("aria-disabled"), "true");
  await removeCloud.evaluate((el) => el.click());
  assert.ok(
    await panel.evaluate(
      async () => (await chrome.storage.local.get("settings")).settings.cloud,
    ),
  );
  await panel.getByTitle("Back to chat").click();
  await button("Stop response").click();
  if (!pendingResponse.destroyed)
    await once(pendingResponse, "close", {
      signal: AbortSignal.timeout(10000),
    });
  await panel.getByTitle("Send message").waitFor();
  assert.equal(requests.length, 4);
  assert.ok(
    requests[3].messages.some(
      (m) =>
        m.role === "assistant" && m.text.includes("The promotion is hidden."),
    ),
  );
  const chats = await panel.evaluate(
    async () => (await chrome.storage.local.get("chats")).chats,
  );
  assert.ok(!JSON.stringify(chats).includes(token));
  assert.ok(
    chats.some((chat) => chat.appKeys.some((key) => key.startsWith("site::"))),
  );

  // Trying again keeps the reply in the chat and in what the server receives.
  await button("New chat").click();
  await pageChip.click();
  await send("Without the page");
  const answers = panel.getByText("No page attached.", { exact: true });
  await answers.waitFor();
  await panel.getByTitle("Send message").waitFor();
  await button("Try again").click();
  await answers.nth(1).waitFor();
  await panel.getByTitle("Send message").waitFor();
  assert.deepEqual(
    requests.at(-1).messages.map((m) => m.role),
    ["user", "assistant", "user"],
  );
  assert.equal(await panel.locator("#messages .turn").count(), 4);
  await button("New chat").click();

  await send("Ask before running");
  await consent.waitFor();
  await consent.locator(".quiet").click();
  await panel.getByText(/Action declined/).waitFor();
  assert.equal(await shop.evaluate(() => document.body.dataset.ran), undefined);
  // Even an approval must not apply a pending operation to a different
  // document that happens to have the same origin and path.
  await send("Ask before running after navigation");
  await consent.waitFor();
  await shop.goto(url + "?changed=1");
  await consent.locator(".btn:not(.quiet)").click();
  await panel.getByText(/The target page changed/).waitFor();
  assert.equal(await shop.evaluate(() => document.body.dataset.ran), undefined);

  await button("New chat").click();
  await pageChip.click();
  await send("Without the page");
  await panel.getByText("No page attached.", { exact: true }).waitFor();
  assert.ok(!requests.at(-1).messages.at(-1).text.includes("127.0.0.1"));
  assert.match(titled[0].prompt, /^Site: 127\.0\.0\.1/);
  assert.ok(!titled.at(-1).prompt.includes("127.0.0.1"));
  assert.ok(!JSON.stringify(titled).includes("private"));
  assert.equal(requests.length, 9);
  await context.close();
  context = await launch();
  // Chrome reinstalls unpacked extensions on startup. Wait until Tansy has
  // registered the saved CSS before opening the target page.
  const restored = await context.newPage();
  await restored.goto("chrome-extension://" + id + "/sidepanel.html");
  await restored.locator(".model").filter({ hasText: "Tansy Cloud" }).waitFor();
  await restored.waitForFunction(async () =>
    (await chrome.userScripts.getScripts()).some((script) =>
      script.id.endsWith("-css"),
    ),
  );

  const offline = await context.newPage();
  await offline.goto(url);
  await hidden(offline);

  // An approved app can request text without attaching to the restored chat.
  const ai = await restored.evaluate(async () => {
    const id = "cloud-app";
    async function command(type, options = {}) {
      const response = await chrome.runtime.sendMessage({
        type,
        id,
        ...options,
      });
      if (!response.ok) throw new Error(response.error);
      return response.result;
    }
    await command("save", {
      html: '<!-- tansy {"name":"AI test","surface":"background","capabilities":["ai"]} -->\n<script>tk.log("Ready");</script>',
    });
    const first = await command("run");
    await command("approve", {
      capabilities: first.needsApproval,
      updatedAt: first.updatedAt,
    });
    await command("run");
    const { tokens } = await chrome.storage.local.get("tokens");
    return chrome.runtime.sendMessage({
      type: "rpc",
      token: tokens[id],
      method: "ai",
      params: { prompt: "Answer briefly." },
    });
  });
  assert.deepEqual(ai, { ok: true, result: "A short answer." });
  assert.equal(requests.length, 10);
  assert.deepEqual(requests.at(-1), {
    kind: "inference",
    prompt: "Answer briefly.",
    system: "Answer concisely.",
  });
  console.log(
    "Cloud setup, tools, consent, streaming, stop and offline restart passed.",
  );

  // Removing a saved connection can be undone, and never over a newer one.
  const control = (name) =>
    restored.getByRole("button", { name, exact: true });
  const openSettings = async () => {
    await control("Menu").click();
    await restored.locator("#recents").getByTitle("Settings").click();
  };
  const settings = () =>
    restored.evaluate(
      async () => (await chrome.storage.local.get("settings")).settings,
    );
  const change = (values) =>
    restored.evaluate(async (values) => {
      const { settings } = await chrome.storage.local.get("settings");
      await chrome.storage.local.set({ settings: { ...settings, ...values } });
    }, values);
  const until = async (matches) => {
    for (let i = 0; i < 100; i++) {
      const now = await settings();
      if (matches(now)) return now;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("Unexpected settings: " + matches);
  };
  const undoOf = (message) =>
    restored
      .locator(".toast:not(.gone)")
      .filter({ has: restored.getByText(message, { exact: true }) })
      .getByRole("button", { name: "Undo" });
  await openSettings();
  const connected = await settings();
  await control("Remove Tansy Cloud").click();
  await until((s) => !s.cloud && s.provider === "claude-code");
  await undoOf("Tansy Cloud removed").click();
  assert.deepEqual(await until((s) => s.cloud), connected);
  await control("Remove Tansy Cloud").click();
  await until((s) => !s.cloud);
  const newer = { url: "https://new.example/api/agent", token: "n".repeat(40) };
  await change({ cloud: newer });
  await undoOf("Tansy Cloud removed").click();
  await restored.getByText(/^Not restored/).waitFor();
  // What could not be put back can be tried again, beside the reason.
  await undoOf("Tansy Cloud removed").waitFor();
  assert.deepEqual((await settings()).cloud, newer);
  await control("Close message").click();

  // An OpenAI-compatible key goes back to the account used before it.
  await change({
    provider: "openai",
    apiProvider: "openai",
    apiKey: "sk-example",
    apiModel: "example-model",
    baseUrl: "",
    lastNative: { provider: "claude", account: "claude", model: "example" },
  });
  await control("Remove API key").click();
  const removed = await until((s) => !s.apiKey);
  assert.equal(removed.provider, "claude-code");
  assert.equal(removed.model, "example");
  // A choice made since the removal stays. Only the key comes back.
  await change({ provider: "codex", account: "codex", model: "" });
  await undoOf("API key removed").click();
  assert.equal((await until((s) => s.apiKey)).provider, "codex");

  // Another kind of removal does not take the Undo of the key.
  // The keyboard takes back the latest one first.
  const list = () =>
    restored.evaluate(async () => {
      const { chats } = await chrome.storage.local.get("chats");
      return chats.map((c) => c.id);
    });
  const ids = await list();
  const withKey = await change({ provider: "openai" }).then(settings);
  await control("Remove API key").click();
  await until((s) => !s.apiKey);
  await restored.getByTitle("Back to chat").click();
  await control("Menu").click();
  await restored
    .locator("#past li")
    .first()
    .getByTitle("Remove from history")
    .click();
  await undoOf("Chat removed").waitFor();
  await undoOf("API key removed").waitFor();
  await restored.keyboard.press("Control+z");
  await undoOf("Chat removed").waitFor({ state: "detached" });
  for (let i = 0; i < 100 && (await list()).length < ids.length; i++)
    await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(await list(), ids);
  assert.equal((await settings()).apiKey, undefined);
  await restored.keyboard.press("Control+z");
  assert.deepEqual(await until((s) => s.apiKey), withKey);
  await restored.keyboard.press("Escape");
  await change({ provider: "codex", account: "codex", model: "" });
  await openSettings();

  // The tab remembers full access from its last draft. A key chosen elsewhere
  // still answers itself, never through the browser agent of another account.
  await restored.getByTitle("Back to chat").click();
  await restored.goto("chrome-extension://" + id + "/ui/index.html");
  await change({ provider: "openai", baseUrl: url + "v1" });
  await restored.goto("chrome-extension://" + id + "/sidepanel.html");
  await restored.locator(".ready").waitFor();
  const write = async (text) => {
    await restored.locator("#msg").fill(text);
    await restored.locator("#msg").press("Enter");
  };
  await write("Hold this reply");
  await restored.getByText("Working on it.").waitFor();
  assert.equal(keyed.length, 1);
  await write("Send this next");
  const queue = restored.locator(".queue");
  await queue.getByText("Send this next").waitFor();
  // The key stays while a chat still needs it: running, then queued.
  const removeKey = control("Remove API key");
  await openSettings();
  await removeKey.getByText("A chat is running").waitFor();
  await removeKey.evaluate((el) => el.click());
  assert.equal((await settings()).apiKey, "sk-example");
  // The reply does not load, so it is asked to repair it. Then the queue waits.
  endKeyed("<!-- tansy {broken} -->\n<p>Hi</p>");
  await removeKey.getByText("A chat has queued messages").waitFor();
  assert.equal(keyed.length, 2);
  await removeKey.evaluate((el) => el.click());
  assert.equal((await settings()).apiKey, "sk-example");
  await restored.getByTitle("Back to chat").click();
  await control("Resume queue").click();
  await restored.getByText("Answered with the key.").waitFor();
  // Nothing needs it now. Undo leaves the chat as it was, and usable.
  await openSettings();
  await removeKey.click();
  await until((s) => !s.apiKey);
  await undoOf("API key removed").click();
  await until((s) => s.apiKey);
  await restored.getByTitle("Back to chat").click();
  await write("Hold it again");
  await restored.getByText("Working on it.").nth(1).waitFor();
  await write("Wait for the key");
  await queue.getByText("Wait for the key").waitFor();
  const sentWithKey = keyed.length;
  // Another window can take the key away at the same moment. The reply stops
  // there, with no repair, and the queue waits below the reason.
  await change({ provider: "codex", apiProvider: "", apiKey: "" });
  await restored
    .getByText("Set up this API provider again in Settings.")
    .waitFor();
  await queue.getByText("Queue paused").waitFor();
  await queue.getByText("Wait for the key").waitFor();
  assert.equal(keyed.length, sentWithKey);
  await control("Remove queued message Wait for the key").click();
  await control("New chat").click();
  await change({ model: "example" });
  await openSettings();

  // The folder asks in place, with no native dialog.
  restored.on("dialog", () => assert.fail("Unexpected native dialog"));
  await change({ bridgeToken: "fixture-only" });
  await control("Disconnect folder").click();
  await control("Cancel").click();
  assert.equal((await settings()).bridgeToken, "fixture-only");
  await control("Disconnect folder").click();
  await control("Disconnect").click();
  await until((s) => !s.bridgeToken);

  // Without a connector, a new chat gives its place to the way into setup.
  await restored.getByTitle("Back to chat").click();
  await restored.getByRole("heading", { name: "Codex isn’t connected" }).waitFor();
  assert.equal(await restored.locator("#msg").count(), 0);
  await control("Use another model").click();
  await restored.getByTitle("Back to chat").click();
  const opened = context.waitForEvent("page");
  await control("Open setup").click();
  assert.match((await opened).url(), /welcome\.html#connect-codex$/);

  // A proposal says what to do and offers no button that cannot do it.
  const operation = (name) => ({
    id: name,
    method: "GET",
    path: "/" + name,
    effect: "read",
    input: { type: "object", properties: {}, additionalProperties: false },
    output: {},
  });
  const proposed = (id, names) => ({
    kind: "tool",
    name: "integration_proposed",
    detail: JSON.stringify({
      id,
      origin: `https://api.${id}.example`,
      auth: "none",
      operations: Object.fromEntries(names.map((n) => [n, operation(n)])),
      actions: names.length,
    }),
  });
  const store = await context.newPage();
  await store.goto("chrome-extension://" + id + "/ui/index.html");
  await restored.close();
  await store.evaluate(
    (values) => chrome.storage.local.set(values),
    {
      integrations: {
        directory: {
          id: "directory",
          origin: "https://api.directory.example",
          auth: "none",
          operations: { entries: operation("entries") },
        },
      },
      chats: [
        {
          id: "proposals",
          provider: "claude",
          access: "full",
          appKeys: [],
          title: "Proposals",
          updatedAt: Date.now(),
          messages: [
            { role: "user", text: "Connect them" },
            {
              role: "assistant",
              parts: [
                proposed("harbor", ["notes"]),
                proposed("directory", ["entries", "people"]),
              ],
            },
          ],
        },
      ],
    },
  );
  const devtools = await context.newCDPSession(store);
  await devtools.send("ServiceWorker.enable");
  await devtools.send("ServiceWorker.stopAllWorkers");
  await store.goto("chrome-extension://" + id + "/sidepanel.html");
  const proposals = store.locator(".proposal");
  await proposals.nth(1).waitFor();
  assert.match(await proposals.nth(0).innerText(), /open its app from the original link/);
  assert.match(await proposals.nth(1).innerText(), /1 new action not added[\s\S]*Connected/);
  assert.equal(await proposals.getByRole("button").count(), 0);

  // A failed first read leaves a way to try again.
  await store.addInitScript(() => {
    if (sessionStorage.getItem("broken"))
      chrome.storage.local.get = () => Promise.reject(new Error("Unreadable"));
  });
  await store.evaluate(() => sessionStorage.setItem("broken", "1"));
  await store.reload();
  await store.getByRole("heading", { name: "Tansy couldn’t open" }).waitFor();
  // The raw error is for a report, not the explanation.
  assert.doesNotMatch(await store.locator("body").innerText(), /Unreadable/);
  await store.evaluate(() => {
    navigator.clipboard.writeText = async (text) => (window.report = text);
  });
  await store.getByRole("button", { name: "Copy error details" }).click();
  assert.match(await store.evaluate(() => window.report), /^Tansy \d.*\nError: Unreadable$/);
  await store.evaluate(() => sessionStorage.removeItem("broken"));
  await store.getByRole("button", { name: "Try again" }).click();
  await store.locator("#msg").waitFor();

  // Text written before the connection fails keeps its composer, also once cleared.
  await store.addInitScript(() => {
    const listeners = [];
    window.hangUp = () => listeners.forEach((listener) => listener());
    chrome.runtime.connectNative = () => ({
      onDisconnect: { addListener: (listener) => listeners.push(listener) },
      onMessage: { addListener() {} },
      postMessage() {},
      disconnect() {},
    });
  });
  await store.reload();
  await store.getByRole("button", { name: "New chat", exact: true }).click();
  await store.locator("#msg").fill("Hold this");
  await store.evaluate(() => window.hangUp());
  await store.locator(".err").getByRole("button", { name: "Open setup" }).waitFor();
  assert.equal(await store.locator("#msg").inputValue(), "Hold this");
  await store.locator("#msg").fill("");
  assert.equal(await store.locator("#msg").count(), 1);
  console.log("Removing, undoing and recovering connections passed.");
} finally {
  await context?.close();
  server.close();
  server.closeAllConnections();
  rmSync(dir, { recursive: true, force: true });
}
