import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test, type TestContext } from "node:test";
import { complete, getSettings } from "../extension/ai.js";
import { normalize } from "../entrypoints/sidepanel/state";

const messages = [{ role: "user", content: "Make a button" }];
const system = "Write a tool";
const openai = { provider: "openai", apiModel: "test", apiKey: "fake" };

function stub(t: TestContext, key: string, value: unknown) {
  const old = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { value, configurable: true });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, key, old);
    else Reflect.deleteProperty(globalThis, key);
  });
}

test("The builder streams compatible API text and rejects a truncated, filtered or disconnected answer", async (t) => {
  let reason = "stop";
  stub(t, "fetch", async () => {
    const event = (choice: object) =>
      "data: " +
      JSON.stringify({ id: "m", choices: [{ index: 0, ...choice }] }) +
      "\n\n";
    let body =
      event({ delta: { role: "assistant", content: "<button>" } }) +
      event({ delta: { content: "Save</button>" } });
    if (reason)
      body += event({ delta: {}, finish_reason: reason }) + "data: [DONE]\n\n";
    return new Response(body, {
      headers: { "content-type": "text/event-stream" },
    });
  });
  const chunks: string[] = [];
  const run = () =>
    complete(openai, system, messages, {
      onEvent: (event: { type: string; text: string }) => {
        if (event.type === "text") chunks.push(event.text);
      },
    });
  assert.equal(await run(), "<button>Save</button>");
  assert.deepEqual(chunks, ["<button>", "Save</button>"]);
  reason = "length";
  await assert.rejects(run(), /cut off/);
  reason = "content_filter";
  await assert.rejects(run(), /declined/);
  reason = "";
  await assert.rejects(run(), /finish/i);
});

test("Restricted native streams reject old hosts and never return partial HTML after a disconnect", async (t) => {
  let old = true;
  stub(t, "chrome", {
    runtime: {
      connectNative() {
        const events = new EventEmitter();
        return {
          onMessage: { addListener: events.on.bind(events, "message") },
          onDisconnect: { addListener: events.on.bind(events, "disconnect") },
          disconnect() {},
          postMessage() {
            if (old)
              events.emit("message", {
                type: "error",
                message: "Invalid request.",
              });
            else {
              events.emit("message", {
                type: "text",
                text: "<button>Save</button>",
              });
              events.emit("disconnect");
            }
          },
        };
      },
    },
  });
  const run = () =>
    complete({ native: true, provider: "claude-code" }, system, messages);
  await assert.rejects(run(), {
    offline: true,
    old: true,
    message: /setup on this computer is out of date/,
  });
  old = false;
  await assert.rejects(run(), { offline: true });
});

test("A saved Chrome built-in model falls back to the agent used before it", async (t) => {
  let settings: object = {
    provider: "builtin",
    lastNative: { provider: "codex", account: "codex", model: "m" },
  };
  stub(t, "chrome", {
    storage: { local: { get: async () => ({ settings }) } },
  });
  assert.deepEqual(await getSettings(), {
    ...settings,
    provider: "codex",
    account: "codex",
    model: "m",
  });
  settings = { provider: "builtin" };
  assert.equal((await getSettings()).provider, undefined);
  const chat = normalize([
    { id: "a", api: "builtin", provider: "codex", messages: [{ role: "user", text: "Hi" }] },
  ])[0]!;
  assert.deepEqual(
    [chat.api, chat.provider, chat.access],
    [undefined, "claude", "restricted"],
  );
});
