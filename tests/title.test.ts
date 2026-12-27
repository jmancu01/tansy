import assert from "node:assert/strict";
import test from "node:test";
import { nameChat, readTitle } from "../shared/chat/title";
import { initial, normalize, reducer } from "../entrypoints/sidepanel/state";
import type { Settings } from "../entrypoints/sidepanel/settings";

test("A title keeps its words and loses what models add around them", () => {
  assert.equal(readTitle("Título: Ocultar el panel"), "Ocultar el panel");
  assert.equal(readTitle('\n**"Hide the sidebar."**\nMore'), "Hide the sidebar");
  assert.equal(readTitle('Quitar "Social" de Gmail'), 'Quitar "Social" de Gmail');
  assert.equal(readTitle('"Social" y "Promos"'), '"Social" y "Promos"');
  assert.equal(readTitle("I can help with that. ".repeat(6)), "");
});

test("The small model names a chat, then the chat's own model, then nobody", async () => {
  const about = { text: "saca el sidebar", site: "example.com", app: "Notes" };
  const settings: Settings = { provider: "codex", model: "big" };
  const asked: (string | undefined)[] = [];
  const answer = (replies: Record<string, string>) => {
    asked.length = 0;
    return nameChat(settings, about, async (option, prompt) => {
      asked.push(option.model);
      assert.match(prompt, /Site: example\.com\nApp: Notes\n<message>\nsaca/);
      const reply = replies[option.model!];
      if (reply === undefined) throw new Error("Unknown model");
      return reply;
    });
  };
  assert.equal(await answer({ "gpt-6-luna": "Sacar el sidebar" }), "Sacar el sidebar");
  assert.deepEqual(asked, ["gpt-6-luna"]);
  assert.equal(await answer({ big: "Sacar la barra" }), "Sacar la barra");
  assert.deepEqual(asked, ["gpt-6-luna", "big"]);
  assert.equal(await answer({}), undefined);
});

test("A chat starts with its message as title and keeps the one it is given", () => {
  let state = reducer(initial, {
    type: "start",
    id: "a",
    prompt: "## Se arregla\n\nen el cliente",
  });
  assert.equal(state.chats[0]?.title, "Se arregla en el cliente");
  const { updatedAt } = state.chats[0]!;
  state = reducer(state, { type: "name", id: "a", title: "Arreglo" });
  const [saved] = normalize(JSON.parse(JSON.stringify(state.chats)));
  assert.equal(saved?.title, "Arreglo");
  assert.equal(saved?.named, true);
  assert.equal(saved?.updatedAt, updatedAt);
  assert.equal(reducer(state, { type: "name", id: "gone", title: "x" }).chats.length, 1);
});
