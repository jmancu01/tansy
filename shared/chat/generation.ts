import { getSettings } from "../../extension/ai.js";
import { offscreen } from "../../extension/background.js";
import type { AssistantEvent } from "../protocol";
import type { Settings } from "../../entrypoints/sidepanel/settings";

// Use the existing offscreen page for long HTTP streams, even when a
// provider takes time to send its first token. Only the port verified
// below receives the selected provider's configuration, never a broadcast.
// Removing or replacing the key stops the request, with any retry it had left.
export async function generate(
  settings: Settings,
  system: string,
  messages: unknown[],
  live: { signal: AbortSignal; onEvent: (event: AssistantEvent) => void },
) {
  const { provider, apiKey, apiModel, baseUrl, model } = settings;
  const gone = new AbortController();
  const check = (saved?: Settings) => {
    if (saved?.apiKey !== apiKey)
      gone.abort(new Error("Set up this API provider again in Settings."));
  };
  const changed = (changes: Record<string, { newValue?: unknown }>) => {
    if (changes.settings) check(changes.settings.newValue as Settings);
  };
  browser.storage.local.onChanged.addListener(changed);
  try {
    check((await getSettings()) as Settings);
    return await modelRequest<string, AssistantEvent>(
      {
        settings: { provider, apiKey, apiModel, baseUrl, model },
        system,
        messages,
      },
      { ...live, signal: AbortSignal.any([live.signal, gone.signal]) },
    );
  } finally {
    browser.storage.local.onChanged.removeListener(changed);
  }
}

export function modelRequest<Result, Event>(
  payload: object,
  live: { signal: AbortSignal; onEvent: (event: Event) => void },
) {
  return new Promise<Result>((resolve, reject) => {
    const { signal } = live;
    signal.throwIfAborted();
    const name = crypto.randomUUID();
    let connected: ReturnType<typeof browser.runtime.connect> | undefined;
    let closed = false;
    const timer = setTimeout(
      () => finish(new Error("The model page did not connect.")),
      10000,
    );
    function finish(error?: unknown, value?: Result) {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      browser.runtime.onConnect.removeListener(accept);
      signal.removeEventListener("abort", cancel);
      connected?.disconnect();
      if (error) reject(error);
      else if (value !== undefined) resolve(value);
      else reject(new Error("The model returned no response."));
    }
    const cancel = () => finish(signal.reason);
    function accept(port: ReturnType<typeof browser.runtime.connect>) {
      if (
        port.name !== name ||
        port.sender?.id !== browser.runtime.id ||
        port.sender.url !== new URL("/offscreen.html", location.href).href
      )
        return;
      browser.runtime.onConnect.removeListener(accept);
      connected = port;
      clearTimeout(timer);
      port.onDisconnect.addListener(() => {
        void browser.runtime.lastError;
        finish(new Error("The model page disconnected."));
      });
      port.onMessage.addListener((message) => {
        if (closed) return;
        if (message.type === "done") finish(undefined, message.value);
        else if (message.type === "error") finish(new Error(message.message));
        else if (message.type === "event") live.onEvent(message.event);
      });
      try {
        port.postMessage(payload);
      } catch (error) {
        finish(error);
      }
    }
    browser.runtime.onConnect.addListener(accept);
    signal.addEventListener("abort", cancel, { once: true });
    void offscreen({ op: "chat", name }).catch(finish);
  });
}
