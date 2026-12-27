import type {
  Access,
  Action,
  Chat,
  Pending,
  Selection,
} from "../../entrypoints/sidepanel/state";
import type { Approval } from "../../entrypoints/sidepanel/builder";
import type { ToolContext } from "../../entrypoints/sidepanel/tools";

export const channel = "tansy-chat";
export type Consent =
  | { name: string }
  | { sites: string[]; main: boolean }
  | { cloud: string; host?: string; details: string };
export type Live = {
  turn: string;
  target?: Pending["target"];
  writing: string;
  approvals: Approval[];
  questions: { id: string; request: Consent }[];
};
export type Decision = "chat" | "once" | "deny";
export type Command =
  | {
      type: "send";
      id: string;
      item: Pending;
      windowId: number;
      retry: boolean;
      draft?: Selection & { access: Access; key?: string };
      model?: string;
      removal?: ToolContext["removal"];
      queuedBehind?: string;
      immediate?: boolean;
    }
  | {
      type: "resume";
      turn?: string;
      id: string;
      itemId: string;
      windowId: number;
    }
  | { type: "stop"; id: string; turn: string }
  // Holds a queued message while it is edited, or lets it go without an item.
  | { type: "hold"; id: string; itemId?: string }
  | {
      type: "answer";
      id: string;
      turn: string;
      question: string;
      decision: Decision;
    }
  | { type: "focus"; id: string; key: string }
  | Extract<
      Action,
      {
        type:
          | "discard"
          | "move"
          | "clearQueue"
          | "update"
          | "requeue"
          | "clear"
          | "remove"
          | "restore"
          | "toolError"
          | "unlink"
          | "relink";
      }
    >;
export type Update =
  // `removed` are the queued messages that a clearQueue took out.
  | { type: "ack"; token: string; error?: string; removed?: string[] }
  | { type: "change"; action: Action & { chatId: string } }
  | { type: "live"; id: string; live?: Live }
  | { type: "storage"; failed: boolean }
  | {
      type: "sync";
      order: string[];
      changed: Chat[];
      live: [string, Live][];
      initial: boolean;
      failed: boolean;
    };

export function pageAddress(url = "") {
  if (!/^https?:/.test(url)) return "";
  const u = new URL(url);
  return u.origin + u.pathname;
}

export async function fingerprint(url = "") {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(url),
  );
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

// History can span many turns with image attachments. Chrome rejects oversized
// messages synchronously. Split only those snapshots, keeping deltas cheap.
type Fragment = { type: "fragment"; data: string; last: boolean };
export function postUpdate(
  port: { postMessage(frame: Update | Fragment): void },
  update: Update,
) {
  if (update.type === "sync") postLarge(port, update);
  else port.postMessage(update);
}
export function postLarge<T>(
  port: { postMessage(frame: T | Fragment): void },
  message: T,
) {
  try {
    port.postMessage(message);
  } catch (error) {
    if (!/length|size|too large/i.test(String(error))) throw error;
    const json = JSON.stringify(message);
    const step = 4 * 1024 * 1024;
    for (let i = 0; i < json.length; i += step) {
      port.postMessage({
        type: "fragment",
        data: json.slice(i, i + step),
        last: i + step >= json.length,
      });
    }
  }
}

// Ports preserve send order. Discard an unfinished snapshot on disconnect.
export function readUpdates<T = Update>(receive: (message: T) => void) {
  let chunks: string[] = [];
  return (frame: T | Fragment) => {
    const part = frame as Fragment;
    if (part.type !== "fragment") return receive(frame as T);
    chunks.push(part.data);
    if (!part.last) return;
    const message = JSON.parse(chunks.join(""));
    chunks = [];
    receive(message);
  };
}
