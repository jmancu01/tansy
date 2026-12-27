import assert from "node:assert/strict";
import { test } from "node:test";
import { EventEmitter } from "node:events";
import { nativeTurn } from "../entrypoints/sidepanel/native-turn";
import type { Event, Request } from "../shared/protocol";

test("A lost port, late events and cancellation affect only the owning turn", async (t) => {
  const ports: EventEmitter[] = [];
  const sent: Request[][] = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, "browser");
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "browser", original);
    else Reflect.deleteProperty(globalThis, "browser");
  });
  Object.defineProperty(globalThis, "browser", {
    configurable: true,
    value: {
      runtime: {
        connectNative() {
          const port = new EventEmitter();
          const requests: Request[] = [];
          ports.push(port);
          sent.push(requests);
          return {
            onMessage: {
              addListener: (fn: (event: Event) => void) => port.on("event", fn),
            },
            onDisconnect: {
              addListener: (fn: () => void) => port.on("disconnect", fn),
            },
            disconnect: () => port.emit("disconnect"),
            postMessage: (request: Request) => requests.push(request),
          };
        },
      },
    },
  });
  function start(prompt: string) {
    const controller = new AbortController();
    const events: Event[] = [];
    const turn = nativeTurn(
      { type: "send", prompt },
      { tabId: 1, onSaved: () => {} },
      controller.signal,
      (event) => events.push(event),
    );
    return { controller, turn, events };
  }
  const a = start("A"),
    b = start("B");
  ports[0]!.emit("event", { type: "delta", text: "partial" });
  ports[0]!.emit("disconnect");
  await assert.rejects(a.turn, /lost its connection/);
  const resumed = start("A again");
  ports[0]!.emit("event", { type: "delta", text: "stale" });
  ports[0]!.emit("event", { type: "done" });
  ports[1]!.emit("event", { type: "session", id: "second" });
  resumed.controller.abort();
  await assert.rejects(resumed.turn, { name: "AbortError" });
  ports[1]!.emit("event", { type: "done" });
  await b.turn;
  assert.deepEqual(a.events, [{ type: "delta", text: "partial" }]);
  assert.deepEqual(resumed.events, []);
  assert.deepEqual(b.events, [{ type: "session", id: "second" }]);
  assert.deepEqual(
    sent.map((items) => items.map((r) => r.type)),
    [["send"], ["send"], ["send", "cancel"]],
  );
});
