import assert from "node:assert/strict";
import test from "node:test";
import {
  postLarge,
  postUpdate,
  readUpdates,
  type Update,
} from "../shared/chat/protocol";

test("An oversized history reaches a reopened panel as one snapshot before the next update", () => {
  const history: Update = {
    type: "sync",
    initial: true,
    failed: false,
    live: [],
    order: ["chat"],
    changed: [
      {
        id: "chat",
        title: "Screenshots",
        updatedAt: 1,
        access: "full",
        provider: "claude",
        appKeys: [],
        messages: [
          {
            role: "user",
            text: "Inspect",
            images: [
              { mimeType: "image/png", data: "a".repeat(5 * 1024 * 1024) },
            ],
          },
        ],
      },
    ],
  };
  const received: Update[] = [];
  const read = readUpdates((update) => received.push(update));
  let parts = 0;
  const port: Parameters<typeof postUpdate>[0] = {
    postMessage(frame) {
      if (frame.type === "sync")
        throw new Error("Message length exceeded maximum allowed length.");
      if (frame.type === "fragment") parts++;
      read(frame);
    },
  };
  postUpdate(port, history);
  const ack: Update = { type: "ack", token: "received" };
  postUpdate(port, ack);
  assert.ok(parts > 1);
  assert.deepEqual(received, [history, ack]);
  assert.throws(
    () =>
      postUpdate(
        {
          postMessage() {
            throw new Error("Disconnected");
          },
        },
        history,
      ),
    /Disconnected/,
  );
});

test("Chats too large for one message reach the worker whole, before the next command", () => {
  const restore = {
    token: "restore",
    command: { type: "restore", text: "a".repeat(5 * 1024 * 1024) },
  };
  const received: unknown[] = [];
  const read = readUpdates<unknown>((message) => received.push(message));
  let parts = 0;
  const port = {
    postMessage(frame: unknown) {
      if (frame === restore)
        throw new Error("Message length exceeded maximum allowed length.");
      parts++;
      read(frame);
    },
  };
  postLarge(port, restore);
  port.postMessage({ token: "next" });
  assert.equal(parts, 3);
  assert.deepEqual(received, [restore, { token: "next" }]);
});
