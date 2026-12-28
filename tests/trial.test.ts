import assert from "node:assert/strict";
import { test } from "node:test";
import { runTool, type Trial } from "../entrypoints/sidepanel/tools";
import { answering } from "../extension/trial.js";

test("A trial answers only with the examples, and says which are missing", () => {
  const notes: string[] = [];
  const { answer, calls } = answering({
    capabilities: ["api:notes:list"],
    answers: [
      { call: "notes:list", output: [1] },
      { call: "notes:list", error: "OFFLINE" },
      { call: "notes:list", input: { query: { b: 1, a: 2 } }, output: [2] },
    ],
    notes,
  });
  const list = (input = {}) =>
    answer("integration", {
      integrationId: "notes",
      operationId: "list",
      input,
    });
  assert.deepEqual(list(), [1]);
  assert.deepEqual(list({ query: { a: 2, b: 1 } }), [2]);
  assert.throws(() => list(), /OFFLINE/);
  assert.throws(() => list(), /OFFLINE/);
  assert.throws(
    () =>
      answer("integration", {
        integrationId: "notes",
        operationId: "add",
        input: {},
      }),
    /ACCESS_DENIED/,
  );
  assert.throws(() => answer("page.run", { code: "1" }), /NO_PAGE/);
  assert.throws(() => answer("fetch", { url: "https://a.example" }));
  assert.equal(calls.length, 7);
  assert.deepEqual(notes, [
    'The app does not declare "api:notes:add", so this call is refused.',
    "No example answers fetch, so the call failed.",
  ]);
  // What the app saves stays in the trial.
  answer("store.set", { key: "k", value: { a: 1 } });
  assert.deepEqual(answer("store.get", { key: "k" }), { a: 1 });
  const local = (method: string, ...args: unknown[]) =>
    answer("chrome", { path: "storage.local." + method, args });
  local("set", { a: 1 });
  assert.deepEqual(local("get", { a: 0, b: 2 }), { a: 1, b: 2 });
  assert.deepEqual(local("get", null), { a: 1 });
  local("remove", "a");
  assert.deepEqual(local("get", ["a"]), {});
});

test("try_app takes panel apps, examples the service could send and clear steps", async () => {
  const app = (id: string, surface: string) => ({
    id,
    kind: "html",
    surface,
    name: id,
    version: 1,
    createdAt: 1,
    updatedAt: 1,
    capabilities: [],
    html: `<!-- tansy {"name":"${id}","surface":"${surface}"} --><p>Hi</p>`,
  });
  const output = {
    type: "object",
    properties: { n: { type: "integer" } },
    required: ["n"],
    additionalProperties: false,
  };
  const stored = {
    appCatalog: { version: 1, apps: [app("one", "panel"), app("two", "page")] },
    integrations: { notes: { id: "notes", operations: { list: { output } } } },
  };
  Object.assign(globalThis, {
    browser: { storage: { local: { get: async () => stored } } },
  });
  const trials: Trial[] = [];
  const call = async (input: Record<string, unknown>) => {
    const { content, isError } = await runTool("try_app", input, {
      tabId: undefined,
      onSaved: () => {},
      tryApp: async (trial) => {
        trials.push(trial);
        return {
          picture: {
            url: "data:image/png;base64,AAAA",
            height: 900,
            drawn: 900,
          },
          text: "Hi",
          error: null,
          fold: 640,
          notes: [],
          calls: [],
        };
      },
    });
    const text = content.map((p) => (p.type === "text" ? p.text : "")).join("");
    return { content, isError, text };
  };
  assert.match((await call({ id: "two" })).text, /Only panel apps/);
  const wrong = [{ call: "notes:list", output: { n: "1" } }];
  assert.match((await call({ id: "one", answers: wrong })).text, /schema/);
  const both = [{ click: "a", key: "Enter" }];
  assert.match((await call({ id: "one", steps: both })).text, /one of click/);
  assert.equal(trials.length, 0);
  const { content, isError, text } = await call({
    id: "one",
    answers: [{ call: "notes:list", output: { n: 1 } }],
  });
  assert(!isError);
  assert.deepEqual(content[0], {
    type: "image",
    data: "AAAA",
    mimeType: "image/png",
  });
  assert.match(text, /example answers.*640 px.*900 px/s);
  assert.equal(trials[0]!.tool.markup, "<p>Hi</p>");
});
