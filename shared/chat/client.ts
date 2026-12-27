import {
  channel,
  postLarge,
  readUpdates,
  type Command,
  type Update,
} from "./protocol";

export type Connection = "connecting" | "ready" | "unavailable";

// runtime.connect returns a port even if Chrome still has an older worker
// registered. Only the worker's initial snapshot proves it accepts commands.
export function subscribe(
  receive: (message: Exclude<Update, { type: "ack" }>) => void,
  status: (connection: Connection) => void,
) {
  let port: ReturnType<typeof browser.runtime.connect> | undefined;
  let ready = false;
  let closed = false;
  let delay = 250;
  let retry: ReturnType<typeof setTimeout>;
  let timeout: ReturnType<typeof setTimeout>;
  let warning: ReturnType<typeof setTimeout>;
  const waiting = new Map<
    string,
    (error?: string, removed?: string[]) => void
  >();

  function connecting() {
    ready = false;
    status("connecting");
    warning = setTimeout(() => status("unavailable"), 3000);
  }

  function reset() {
    port = undefined;
    clearTimeout(timeout);
    // A lost acknowledgement can mean the worker already executed the
    // request. Reconnect the observer without replaying any command.
    for (const settle of waiting.values())
      settle("Connection lost. Check the chat before sending again.");
    waiting.clear();
  }

  function connect() {
    if (closed) return;
    const p = browser.runtime.connect({ name: channel });
    port = p;
    function disconnected() {
      if (port !== p) return;
      reset();
      if (ready) connecting();
      if (!closed && browser.runtime.id) {
        retry = setTimeout(connect, delay);
        delay = Math.min(5000, delay * 2);
      }
    }
    // A different extension page may have kept the port open even though
    // no chat worker answered. Retry the handshake in that case too.
    timeout = setTimeout(() => {
      disconnected();
      p.disconnect();
    }, 15000);
    p.onMessage.addListener(
      readUpdates((message) => {
        if (port !== p) return;
        if (!ready) {
          if (message.type !== "sync" || !message.initial) return;
          clearTimeout(timeout);
          clearTimeout(warning);
          delay = 250;
          ready = true;
          status("ready");
        }
        if (message.type !== "ack") return receive(message);
        waiting.get(message.token)?.(message.error, message.removed);
        waiting.delete(message.token);
      }),
    );
    p.onDisconnect.addListener(() => {
      void browser.runtime.lastError;
      disconnected();
    });
  }
  connecting();
  connect();
  return {
    send(command: Command) {
      return new Promise<string[] | undefined>((resolve, reject) => {
        if (!ready || !port)
          return reject(
            new Error("Chat is reconnecting. Try again when connected."),
          );
        const token = crypto.randomUUID();
        waiting.set(token, (error, removed) =>
          error ? reject(new Error(error)) : resolve(removed),
        );
        try {
          // Chats that come back can carry many images.
          if (command.type === "restore") postLarge(port, { token, command });
          else port.postMessage({ token, command });
        } catch (error) {
          waiting.delete(token);
          reject(error);
        }
      });
    },
    close() {
      closed = true;
      clearTimeout(retry);
      clearTimeout(warning);
      const p = port;
      reset();
      p?.disconnect();
    },
  };
}
