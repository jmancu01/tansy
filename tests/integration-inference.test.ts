import assert from "node:assert/strict";
import { test } from "node:test";
import { createGateway } from "ai";
import { agent } from "../cloud/agent";
import { infer } from "../extension/ai.js";

const token = "test-only-" + "x".repeat(32);
const url = "https://gateway.example/api/agent";
const settings = { provider: "cloud", cloud: { url, token } };

test("app inference sends one tool-free request with server credentials", async (t) => {
  const bodies: string[] = [];
  const model = createGateway({
    apiKey: "server-secret",
    fetch: async (_, init) => {
      bodies.push(String(init?.body));
      assert.equal(
        new Headers(init?.headers).get("authorization"),
        "Bearer server-secret",
      );
      return Response.json({
        content: [{ type: "text", text: "Answer" }],
        finishReason: { unified: "stop" },
        usage: { inputTokens: { total: 5 }, outputTokens: { total: 1 } },
      });
    },
  })("openai/gpt-5-mini");
  t.mock.method(
    globalThis,
    "fetch",
    async (target: string, init: RequestInit) => {
      assert.equal(target, url);
      assert.equal(init.redirect, "error");
      assert.equal(init.credentials, "omit");
      return agent(new Request(target, init), token, model);
    },
  );
  const input = {
    prompt: "Sample",
    system: "Use short phrases.",
    model: "override",
    provider: "codex",
  };
  assert.equal(await infer({ settings }, input), "Answer");
  assert.equal(bodies.length, 1);
  assert.match(bodies[0]!, /Use short phrases/);
  assert.doesNotMatch(bodies[0]!, /test-only-|override|codex/);
  assert.equal(JSON.parse(bodies[0]!).tools?.length ?? 0, 0);
  for (const [secret, extra, status] of [
    ["invalid", {}, 401],
    [token, { model: "override" }, 400],
    [token, { tools: [] }, 400],
  ] as const) {
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      credentials: "omit",
      headers: {
        authorization: "Bearer " + secret,
        "content-type": "application/json",
      },
      body: JSON.stringify({ kind: "inference", prompt: "hi", ...extra }),
    });
    assert.equal(response.status, status);
  }
  assert.equal(bodies.length, 1);
});

test("provider failure is sanitized without fallback and cancellation skips inference", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => {
    throw new Error("private key");
  });
  await assert.rejects(
    infer({ settings }, { prompt: "hi" }),
    /^Error: App AI could not answer\. Check your selected account in Settings\.$/,
  );
  await assert.rejects(
    infer({ settings, signal: AbortSignal.abort() }, { prompt: "hi" }),
    { name: "AbortError" },
  );
  assert.equal(fetch.mock.callCount(), 1);
});

test("both local providers use the chosen account without connectors or Gateway", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => {
    throw new Error();
  });
  const requests: unknown[] = [];
  let emit: (event: unknown) => void;
  const chrome = {
    runtime: {
      connectNative: () => ({
        onDisconnect: { addListener() {} },
        onMessage: {
          addListener(fn: typeof emit) {
            emit = fn;
          },
        },
        postMessage(request: unknown) {
          requests.push(request);
          emit({ type: "text", text: "Local answer" });
          emit({ type: "result" });
        },
        disconnect() {},
      }),
    },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  Object.defineProperty(globalThis, "chrome", {
    configurable: true,
    value: chrome,
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "chrome", previous);
    else Reflect.deleteProperty(globalThis, "chrome");
  });
  for (const [provider, agent] of [
    ["claude-code", "claude"],
    ["codex", "codex"],
  ] as const) {
    const account = agent + "-2";
    assert.equal(
      await infer({ settings: { provider, account } }, { prompt: "hi" }),
      "Local answer",
    );
    assert.deepEqual(requests.pop(), {
      type: "complete",
      provider: agent,
      account,
      system: "Answer concisely.",
      messages: [{ role: "user", content: "hi" }],
      model: undefined,
      connectors: undefined,
    });
  }
  assert.equal(fetch.mock.callCount(), 0);
});
