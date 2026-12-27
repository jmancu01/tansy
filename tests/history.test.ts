import assert from "node:assert/strict";
import test from "node:test";
import {
  initial,
  normalize,
  reducer,
  type Chat,
  type Pending,
  type State,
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

test("Trying again keeps a reply with content and replaces an empty attempt, in every chat", () => {
  const kinds = [
    { access: "full" },
    { access: "restricted" },
    { access: "full", api: "cloud" },
  ] as const;
  const start = { type: "start", id: "test", prompt: "Prompt" } as const;
  const failed = { type: "error", message: "offline", chatId: "test" } as const;
  const prompts = (state: State) =>
    state.chats[0]!.messages.filter((m) => m.role === "user").length;
  for (const kind of kinds) {
    const first = reducer({ ...initial, ...kind }, start);
    const session = { type: "session", chatId: "test", id: "cli" } as const;
    const empty = reducer(reducer(first, session), failed);
    const replaced = reducer(empty, { ...start, retry: true });
    assert.equal(prompts(replaced), 1);
    // The CLI session only held the attempt that was replaced.
    assert.equal(replaced.chats[0]?.sessionId, undefined);

    const said = reducer(
      reducer(replaced, { type: "delta", chatId: "test", text: "Half" }),
      failed,
    );
    const used = reducer(
      reducer(replaced, { type: "activity", chatId: "test", name: "save_app" }),
      failed,
    );
    for (const state of [said, used]) {
      const again = reducer(state, { ...start, retry: true });
      assert.deepEqual(
        again.chats[0]!.messages.slice(0, 2),
        state.chats[0]!.messages,
      );
      assert.equal(prompts(again), 2);
      // A second attempt that fails at once leaves the first one in place.
      const third = reducer(reducer(again, failed), { ...start, retry: true });
      assert.equal(prompts(third), 2);
    }
  }
});

test("Undo puts queued messages back in place without starting them", () => {
  const item = (id: string): Pending => ({
    id,
    text: id,
    picks: [],
    images: [],
    connectors: [],
  });
  const ids = (state: State) => state.chats[0]!.queue!.map((q) => q.id);
  const back = (state: State, id: string, ahead: string[]) =>
    reducer(state, { type: "requeue", id: "test", item: item(id), ahead });
  const queued = (...list: string[]) =>
    list.reduce<State>(
      (state, id) =>
        reducer(state, { type: "enqueue", id: "test", item: item(id) }),
      reducer(initial, { type: "start", id: "test", prompt: "Prompt" }),
    );
  const without = (state: State, ...itemIds: string[]) =>
    reducer(state, { type: "clearQueue", id: "test", itemIds });

  const removed = without(queued("a", "b", "c"), "b");
  assert.deepEqual(ids(back(removed, "b", ["a"])), ["a", "b", "c"]);
  // "a" was sent meanwhile.
  const sent = without(removed, "a");
  assert.deepEqual(ids(back(sent, "b", ["a"])), ["b", "c"]);
  // A message queued after clearing stays behind the restored ones.
  let cleared = reducer(without(queued("a", "b"), "a", "b"), {
    type: "enqueue",
    id: "test",
    item: item("new"),
  });
  cleared = back(back(cleared, "a", []), "b", ["a"]);
  assert.deepEqual(ids(cleared), ["a", "b", "new"]);
  assert.deepEqual(ids(back(cleared, "b", ["a"])), ["a", "b", "new"]);
  const idle = back(
    reducer(without(queued("a"), "a"), { type: "done", chatId: "test" }),
    "a",
    [],
  );
  assert.equal(idle.running.size, 0);
  assert.equal(idle.chats[0]?.messages.length, 2);
  assert.deepEqual(ids(idle), ["a"]);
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

  // Undoing the deletion puts the app back where it was in the chat.
  const undo = {
    type: "relink" as const,
    key: "clock",
    chats: { mixed: ["clock", "site::site"], gone: ["clock"] },
  };
  const back = reducer(detached, undo);
  assert.deepEqual(back.chats, state.chats);
  assert.deepEqual(reducer(back, undo).chats, back.chats);
  const moved = reducer(detached, { type: "link", id: "mixed", key: "newer" });
  assert.deepEqual(reducer(moved, undo).chats[0]?.appKeys, [
    "newer",
    "site::site",
    "clock",
  ]);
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
