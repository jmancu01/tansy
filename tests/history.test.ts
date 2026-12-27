import assert from "node:assert/strict";
import test from "node:test";
import {
  initial,
  normalize,
  reducer,
  type Chat,
} from "../entrypoints/sidepanel/state";
import { mergeHistory } from "../entrypoints/sidepanel/history";

test("A browser chat keeps its CLI session and app when switching to a builder and back", () => {
  const chats = normalize([
    {
      id: "original",
      provider: "claude",
      sessionId: "session",
      appId: "app",
      messages: [{ role: "assistant", text: "Saved" }],
    },
  ]);
  let state = reducer(
    { ...initial, chats, active: "original" },
    { type: "open", access: "restricted" },
  );
  state = reducer(state, { type: "start", id: "new", prompt: "A clock" });
  state = reducer(state, { type: "link", id: "new", key: "clock" });
  state = reducer(state, {
    type: "reply",
    id: "new",
    text: "Ready",
  });
  state = reducer(state, { type: "done", chatId: "new" });
  assert.equal(state.chats[0]?.sessionId, undefined);
  assert.deepEqual(state.chats[0]?.appKeys, ["clock"]);
  state = reducer(
    { ...state, chats: normalize(JSON.parse(JSON.stringify(state.chats))) },
    { type: "open", id: "original" },
  );
  assert.equal(state.access, "full");
  assert.equal(state.chats[1]?.sessionId, "session");
  assert.deepEqual(state.chats[1]?.appKeys, ["site::app"]);
  assert.deepEqual(
    state.chats[1]?.messages[0]?.role === "assistant" &&
      state.chats[1].messages[0].parts,
    [{ kind: "text", text: "Saved" }],
  );
  state = reducer(state, { type: "open", id: "new" });
  assert.equal(state.access, "restricted");
  assert.equal(state.chats[0]?.appKeys[0], "clock");
});

test("Retry replaces just the failed builder turn", () => {
  const start = { type: "start", id: "test", prompt: "Prompt" } as const;
  let state = reducer({ ...initial, access: "restricted" }, start);
  state = reducer(state, { type: "error", message: "offline", chatId: "test" });
  state = reducer(state, { ...start, retry: true });
  assert.deepEqual(state.chats[0]?.messages, [
    { role: "user", text: "Prompt" },
    { role: "assistant", parts: [] },
  ]);
  assert.equal(reducer(state, { type: "clear" }), state);
  assert.ok(
    reducer(state, { type: "open", access: "full" }).running.has("test"),
  );
});

test("API chats stay in the builder. Browser restores the user's native account", () => {
  const api = reducer(initial, {
    type: "provider",
    provider: "codex",
    api: "openai",
  });
  assert.equal(api.access, "restricted");
  const browser = reducer(api, {
    type: "open",
    access: "full",
    native: { provider: "claude", account: "claude-2" },
  });
  assert.equal(browser.api, undefined);
  assert.equal(browser.provider, "claude");
  assert.equal(browser.account, "claude-2");
  assert.equal(browser.status, "connecting");
});

test("A window's chat edit preserves independent adds, deletions and edits from other windows", () => {
  const chat = (id: string, updatedAt: number): Chat => ({
    id,
    title: id,
    access: "full",
    appKeys: [],
    updatedAt,
    messages: [],
    provider: "codex",
  });
  const first = chat("a", 1),
    second = chat("b", 2),
    removed = chat("removed", 3);
  const newer = chat("b", 5),
    another = chat("another", 6),
    edited = chat("a", 7);
  assert.deepEqual(
    mergeHistory(
      [another, newer, first],
      [removed, second, first],
      [edited, removed, second],
    ),
    [edited, another, newer],
  );
  assert.deepEqual(mergeHistory([another, first], [first], []), [another]);
});

test("A native HTML preview retains its CLI session, site link and streamed reply", () => {
  let state = reducer(
    { ...initial, draftApp: "site::site" },
    {
      type: "start",
      id: "mixed",
      prompt: "Add a panel clock",
    },
  );
  state = reducer(state, { type: "session", chatId: "mixed", id: "session" });
  state = reducer(state, { type: "delta", chatId: "mixed", text: "Here " });
  state = reducer(state, { type: "link", id: "mixed", key: "clock" });
  state = reducer(state, { type: "delta", chatId: "mixed", text: "it is." });
  const [chat] = normalize(JSON.parse(JSON.stringify(state.chats)));
  assert.equal(chat?.access, "full");
  assert.equal(chat?.sessionId, "session");
  assert.deepEqual(chat?.appKeys, ["clock", "site::site"]);
  const message = chat?.messages.at(-1);
  assert(message?.role === "assistant");
  assert.equal(message.previewId, "clock");
  assert.deepEqual(message.parts, [{ kind: "text", text: "Here it is." }]);
  const detached = reducer(state, { type: "unlink", key: "clock" });
  assert.deepEqual(detached.chats[0]?.appKeys, ["site::site"]);
  assert.equal(detached.chats[0]?.messages.length, 2);
});

test("Legacy HTML and API chats stay restricted when reopened", () => {
  for (const legacy of [
    { toolId: "app" },
    { mode: "tool" },
    { api: "openai", mode: "agent" },
  ]) {
    const chats = normalize([{ ...legacy, id: "legacy", messages: [] }]);
    const restored = reducer(
      { ...initial, chats },
      { type: "open", id: "legacy" },
    );
    assert.equal(restored.access, "restricted");
  }
});

test("Opening an app focuses the right record in a shared chat without granting access to another app", () => {
  const chats = normalize([
    {
      id: "shared",
      mode: "agent",
      sessionId: "cli",
      appId: "same",
      toolId: "same",
      messages: [],
    },
  ]);
  const opened = reducer(
    { ...initial, chats },
    { type: "open", id: "shared", key: "site::same" },
  );
  assert.deepEqual(opened.chats[0]?.appKeys, ["site::same", "same"]);
  assert.equal(opened.chats[0]?.sessionId, "cli");
  assert.equal(opened.access, "full");
  const again = reducer(opened, {
    type: "open",
    id: "shared",
    key: "unrelated",
  });
  assert.deepEqual(again.chats[0]?.appKeys, ["site::same", "same"]);
  const restored = reducer(again, { type: "open", id: "shared", key: "same" });
  assert.deepEqual(restored.chats[0]?.appKeys, ["same", "site::same"]);
});

test("An offline account keeps what fixes it until it answers again", () => {
  const signedIn = (value: boolean) =>
    ({ type: "status", provider: "claude", version: "1", signedIn: value }) as const;
  let state = reducer(initial, { type: "offline", fix: "setup" });
  assert.equal(state.status, "offline");
  assert.equal(state.fix, "setup");
  assert.ok(state.error);
  state = reducer(state, signedIn(false));
  assert.equal(state.fix, "signin");
  state = reducer(state, { type: "offline", message: "Too slow." });
  assert.equal(state.error, "Too slow.");
  assert.equal(state.fix, undefined);
  state = reducer(state, signedIn(true));
  assert.equal(state.status, "ready");
  assert.equal(state.error, undefined);
});
