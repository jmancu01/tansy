import { integrationMessage } from "./integrations";
import { fileURLToPath } from "node:url";
import {
  parseRequest,
  type AssistantEvent,
  type Event,
  type Request,
} from "../shared/protocol";
import { decode, encode } from "./framing";
import { createBridge, type Bridge } from "./bridge";
import { approve, assist } from "./assistant.mjs";
import { HOST_VERSION } from "../extension/host-version.js";
import * as claude from "./claude";
import * as codex from "./codex";

const [claudePath, codexPath, expectedOrigin, origin] = process.argv.slice(2);
if ((!claudePath && !codexPath) || !expectedOrigin || origin !== expectedOrigin)
  process.exit(1);
const providers = {
  claude: { ...claude, binary: claudePath, name: "Claude Code" },
  codex: { ...codex, binary: codexPath, name: "Codex" },
};
let turn: AbortController | undefined;
let bridge: Bridge | undefined;
let connected = true;
const lifetime = new AbortController();

function send(event: Event | AssistantEvent) {
  if (!connected) return;
  try {
    process.stdout.write(encode(event));
  } catch {
    // Chrome accepts at most 1 MB per message from a native host.
    if (event.type === "tool")
      bridge?.resolve(event.id, {
        content: [{ type: "text", text: "The tool input exceeds 1 MB." }],
        isError: true,
      });
    else {
      turn?.abort();
      process.stdout.write(
        encode({ type: "error", message: "The response exceeds 1 MB." }),
      );
    }
  }
}

function shutdown() {
  if (!connected) return;
  connected = false;
  lifetime.abort();
  turn?.abort();
  bridge?.failAll("The Tansy connection closed.");
  bridge?.close();
}
process.stdout.on("error", shutdown);
process.on("SIGTERM", () => {
  shutdown();
  process.stdin.destroy();
});

async function handle(request: Request) {
  if (request.type === "cancel") {
    turn?.abort();
    return;
  }
  if (request.type === "toolResult") {
    bridge?.resolve(request.id, {
      content: request.content,
      isError: request.isError,
    });
    return;
  }
  if (request.type === "approve") {
    approve(request.id, request.allow);
    return;
  }
  if (request.type === "status") {
    const provider = providers[request.provider ?? "claude"];
    try {
      if (!provider.binary) throw new Error("Missing CLI.");
      send({
        ...(await provider.detect(
          provider.binary,
          lifetime.signal,
          request.account,
        )),
        host: HOST_VERSION,
      } as Event);
    } catch {
      send({
        type: "error",
        message:
          "Could not detect " +
          provider.name +
          ". Check the CLI and install the connector again.",
      });
    }
    return;
  }
  if (turn) {
    send({ type: "error", message: "A request is already running." });
    return;
  }
  const controller = new AbortController();
  turn = controller;
  let prefix = "";
  try {
    if (request.type !== "send") {
      const value = await assist(
        request,
        { claude: claudePath, codex: codexPath },
        send,
        controller.signal,
      );
      send(
        controller.signal.aborted
          ? { type: "cancelled" }
          : { type: "result", value },
      );
      return;
    }
    const provider = providers[request.provider ?? "claude"];
    prefix = provider.name + " failed: ";
    if (!provider.binary)
      throw new Error(
        provider.name +
          " is not installed. Open Setup and permissions in Settings.",
      );
    // Only the full agent gets an MCP socket. Account queries and text
    // generation never expose the browser tools, even on a fresh port.
    bridge ??= await createBridge((call) => send({ type: "tool", ...call }));
    if (!connected) {
      bridge.close();
      return;
    }
    const mcp = {
      command: process.execPath,
      args: [fileURLToPath(new URL("./mcp.mjs", import.meta.url))],
      env: {
        TANSY_SOCKET: bridge.path,
        ...(bridge.token ? { TANSY_PIPE_TOKEN: bridge.token } : {}),
      },
    };
    await provider.chat(provider.binary, request, send, controller.signal, mcp);
    send({ type: controller.signal.aborted ? "cancelled" : "done" });
  } catch (error) {
    if (controller.signal.aborted) send({ type: "cancelled" });
    else
      send({
        type: "error",
        message: prefix + (error as Error).message,
      });
  } finally {
    bridge?.failAll("The turn ended before the browser answered.");
    turn = undefined;
  }
}

try {
  for await (const input of decode(process.stdin)) {
    try {
      if (
        input &&
        typeof input === "object" &&
        "type" in input &&
        input.type === "integration"
      ) {
        void integrationMessage(
          input as Record<string, unknown>,
          (event) => send(event as unknown as Event),
          lifetime.signal,
        ).then(
          (value) => send({ type: "result", value }),
          (error) =>
            send({
              type: "error",
              message: /^[A-Z_]+$/.test(error?.message)
                ? error.message
                : "Integration request failed.",
            }),
        );
      } else void handle(parseRequest(input));
    } catch {
      send({ type: "error", message: "Invalid request." });
    }
  }
} catch {
  process.exitCode = 1;
} finally {
  shutdown();
}
