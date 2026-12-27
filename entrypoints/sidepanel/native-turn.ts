import { hostName, type Event, type Request } from "../../shared/protocol";
import { runTool, type ToolContext } from "./tools";

// One port owns one CLI turn, including its MCP calls. Closing a turn must
// never disconnect another chat or forward a late result to the next turn.
export function nativeTurn(
  request: Extract<Request, { type: "send" }>,
  context: ToolContext,
  signal: AbortSignal,
  emit: (event: Event) => void,
) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const port = browser.runtime.connectNative(hostName);
    let closed = false;
    function finish(error?: Error) {
      if (closed) return;
      closed = true;
      signal.removeEventListener("abort", cancel);
      port.disconnect();
      if (error) reject(error);
      else resolve();
    }
    function cancel() {
      try {
        port.postMessage({ type: "cancel" });
      } catch {
        /* Already disconnected. */
      }
      finish(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
    port.onDisconnect.addListener(() => {
      void browser.runtime.lastError;
      finish(new Error("Tansy lost its connection to this computer during this reply."));
    });
    port.onMessage.addListener(async (event: Event) => {
      if (closed) return;
      switch (event.type) {
        case "done":
          return finish();
        case "cancelled":
          return finish(new DOMException("Cancelled", "AbortError"));
        case "error":
          return finish(new Error(event.message));
        case "status":
          return;
        case "tool":
          try {
            const reply = await runTool(event.name, event.input, context);
            if (closed) return;
            if (event.name === "save_app" && reply.isError)
              emit({ type: "activity", name: "app_rejected" });
            port.postMessage({
              type: "toolResult",
              id: event.id,
              ...reply,
            } satisfies Request);
          } catch (error) {
            finish(error as Error);
          }
          return;
        default:
          emit(event);
      }
    });
    try {
      port.postMessage(request);
    } catch (error) {
      finish(error as Error);
    }
  });
}
