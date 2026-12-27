#!/usr/bin/env node
import { text } from "node:stream/consumers";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { connectMcp, textOf } from "./mcp-client.mjs";

const args = process.argv.slice(2);
function write(event) {
  console.log(JSON.stringify(event));
}
// Read mcp_servers.tansy.* overrides the way Codex parses -c values.
function server() {
  const config = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== "-c") continue;
    const [, key, value] =
      args[i + 1].match(/^mcp_servers\.tansy\.(\w+)=(.*)$/s) ?? [];
    if (!key) continue;
    config[key] =
      key === "env"
        ? JSON.parse(value.replace(/(\w+)=/g, '"$1":'))
        : JSON.parse(value);
  }
  return config;
}
if (args[0] === "--version") console.log("codex-cli test");
else if (args[0] === "login") {
  assert.deepEqual(args, ["login", "status"]);
  console.error("Private account details");
  process.exitCode = process.env.TANSY_SIGNED_OUT ? 1 : 0;
} else if (args.includes("--ephemeral")) {
  assert(args.includes("read-only") && args.includes("--ignore-user-config"));
  assert(!args.includes("--dangerously-bypass-approvals-and-sandbox"));
  const input = await text(process.stdin);
  const message = input.match(/<message>\n([\s\S]*)\n<\/message>/)?.[1];
  if (message !== undefined) {
    assert.equal(args[args.indexOf("-m") + 1], "gpt-6-luna");
    write({
      type: "item.completed",
      item: { type: "agent_message", text: message },
    });
    write({ type: "turn.completed" });
    process.exit(0);
  }
  const app = JSON.parse(input.split("\n\n---\n\n").at(-1));
  assert.equal(app.results.find((r) => r.id === "shorts").failed, 2);
  assert.deepEqual(Object.keys(app).sort(), [
    "css",
    "features",
    "js",
    "results",
    "runtimeError",
  ]);
  write({
    type: "item.completed",
    item: {
      type: "agent_message",
      text: JSON.stringify({
        css: "[data-short]{display:none!important}",
        js: app.js,
      }),
    },
  });
  write({ type: "turn.completed" });
} else {
  assert.equal(args[0], "exec");
  assert.equal(args.at(-1), "-");
  assert(args.includes("--json"));
  assert(args.includes("--dangerously-bypass-approvals-and-sandbox"));
  assert(!args.includes("--sandbox") && !args.includes("--ignore-user-config"));
  const input = await text(process.stdin);
  const prompt = input.replace(/^[\s\S]*<\/tansy-context>\n\n/, "");
  const resume = args.indexOf("resume");
  if (resume < 0 && /save_app/.test(input))
    assert(input.startsWith("You are Tansy"));
  const thread_id = resume < 0 ? randomUUID() : args[resume + 1];
  write({
    type: "thread.started",
    thread_id: prompt === "Mismatch" ? randomUUID() : thread_id,
  });
  write({ type: "turn.started" });
  write({
    type: "item.completed",
    item: { type: "reasoning", text: "Private reasoning" },
  });
  if (prompt === "Wait") setInterval(() => {}, 1000);
  else if (prompt === "Fail")
    write({ type: "turn.failed", error: { message: "Fake Codex failure" } });
  else {
    let reply = resume < 0 ? prompt : "Resumed";
    if (prompt === "Codex tools") {
      const mcp = await connectMcp(server());
      write({
        type: "item.started",
        item: {
          type: "mcp_tool_call",
          server: "tansy",
          tool: "screenshot",
          arguments: {},
        },
      });
      const shot = await mcp.call("screenshot");
      mcp.close();
      reply =
        "Codex saw " +
        shot.content.map((p) => p.mimeType ?? p.type).join(", ") +
        ": " +
        textOf(shot);
    }
    write({
      type: "item.completed",
      item: { type: "agent_message", text: reply },
    });
    write({ type: "turn.completed" });
  }
}
