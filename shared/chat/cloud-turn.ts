import { getSettings } from "../../extension/ai.js";
import type { Settings } from "../../entrypoints/sidepanel/settings";
import type { Action, Chat, Pending } from "../../entrypoints/sidepanel/state";
import { runTool, type ToolContext } from "../../entrypoints/sidepanel/tools";
import { browserTools } from "../browser-tools";
import {
  cloudEndpoint,
  maxBodyBytes,
  maxCalls,
  maxSteps,
  type CloudCall,
  type CloudRequest,
  type CloudResult,
} from "../cloud";
import { modelRequest } from "./generation";
import { fingerprint, pageAddress, type Consent } from "./protocol";

const actions = {
  run_js: "Run code on this page?",
  observe: "Interact with this page?",
  save_app: "Save this change?",
  navigate: "Navigate this tab?",
  screenshot: "Share a screenshot?",
  list_apps: "Share saved app details?",
  tool_guide: "Share this app’s source?",
  read_docs: "Read this public page?",
  propose_integration: "Read this API’s documentation?",
  scan_api: "Share how this page calls its API?",
  call_action: "Call this API and share the answer?",
};

function confirmation(call: CloudCall, context: ToolContext) {
  switch (call.name) {
    case "list_controls":
    case "inspect":
    case "check_app":
    case "delete_app": // The local executor asks separately with the app name.
      return;
    case "tool_guide":
      if (!call.input.id && !context.draft?.id) return;
      break;
    case "propose_integration": // The user reviews the proposal itself in the chat.
      if (!call.input.docs) return;
      break;
  }
  return actions[call.name];
}

function messages(
  history: Chat | undefined,
  item: Pending,
  prompt: string,
): CloudRequest["messages"] {
  const recent: CloudRequest["messages"] = [];
  for (const message of history?.messages.slice(-40) ?? []) {
    if (message.role === "user")
      recent.push({ role: "user", text: message.text });
    else {
      const text = message.parts
        .map((p) => (p.kind === "text" ? p.text : ""))
        .join("")
        .trim();
      if (text) recent.push({ role: "assistant", text });
    }
  }
  return [...recent, { role: "user", text: prompt, images: item.images }];
}

function validate(calls: CloudCall[], seen: Set<string>) {
  if (!Array.isArray(calls) || calls.length > maxCalls)
    throw new Error("Unexpected tool list from Tansy Cloud.");
  for (const call of calls) {
    if (
      !call ||
      !browserTools.some((t) => t.name === call.name) ||
      typeof call.id !== "string" ||
      !call.id ||
      seen.has(call.id) ||
      !call.input ||
      Array.isArray(call.input) ||
      typeof call.input !== "object"
    )
      throw new Error("Unexpected or duplicate tool from Tansy Cloud.");
    seen.add(call.id);
  }
}

export async function cloudTurn({
  chat,
  history,
  item,
  prompt,
  context,
  signal,
  ask,
  emit,
}: {
  chat: Chat;
  history?: Chat;
  item: Pending;
  prompt: string;
  context: ToolContext;
  signal: AbortSignal;
  ask: (consent: Consent) => Promise<boolean>;
  emit: (action: Action) => void;
}) {
  const request: CloudRequest = {
    messages: messages(history, item, prompt),
    steps: [],
  };
  const seen = new Set<string>();
  const target = item.target;
  let stamp = target?.fingerprint;
  async function checkTarget(navigated = false) {
    signal.throwIfAborted();
    if (!target?.url) return;
    const tab = await browser.tabs.get(target.tabId);
    const current = await fingerprint(tab.url);
    if (!pageAddress(tab.url) || (!navigated && current !== stamp))
      throw new Error(
        "The target page changed. Send a new message from that page.",
      );
    stamp = current;
    return new URL(tab.url!).host;
  }

  for (let step = 0; step < maxSteps; step++) {
    signal.throwIfAborted();
    const { cloud } = (await getSettings()) as Settings;
    if (!cloud?.token || chat.account !== cloud.url)
      throw new Error(
        "Reconnect this Tansy Cloud server in Settings or start a new chat.",
      );
    const url = cloudEndpoint(cloud.url);
    const body = JSON.stringify(request);
    if (new TextEncoder().encode(body).length > maxBodyBytes)
      throw new Error(
        "This chat is too large for Tansy Cloud. Start a new chat or use smaller attachments.",
      );

    let text = "";
    const { calls } = await modelRequest<
      CloudResult,
      { type: "delta"; text: string }
    >(
      { cloud: { url, token: cloud.token, body } },
      {
        signal,
        onEvent(event) {
          text += event.text;
          emit(event);
        },
      },
    );
    signal.throwIfAborted();
    validate(calls, seen);
    if (!calls.length) {
      if (!text.trim())
        throw new Error("Tansy Cloud returned an empty response.");
      return;
    }
    if (step === maxSteps - 1) break;

    const completed: CloudRequest["steps"][number] = { text, calls: [] };
    for (const call of calls) {
      const host = await checkTarget();
      const action = confirmation(call, context);
      if (action) {
        const approved = await ask({
          cloud: action,
          host,
          details: JSON.stringify(call.input, null, 2),
        });
        if (!approved)
          throw new Error("Action declined. Tansy Cloud stopped this request.");
        await checkTarget();
      }
      signal.throwIfAborted();
      emit({ type: "activity", name: call.name });
      const reply = await runTool(call.name, call.input, context);
      signal.throwIfAborted();
      if (call.name === "navigate" && !reply.isError) await checkTarget(true);
      if (call.name === "save_app" && reply.isError)
        emit({ type: "activity", name: "app_rejected" });
      completed.calls.push({ ...call, reply });
    }
    request.steps.push(completed);
  }
  throw new Error(
    "Tansy Cloud reached its step limit. Review the changes before continuing.",
  );
}
