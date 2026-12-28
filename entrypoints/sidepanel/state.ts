import { validReferences, type Reference } from "../../shared/chat/references";
import type { Event, Image, Provider } from "../../shared/protocol";
import type { Picked } from "../../shared/inspection";
import { siteKey, isSiteKey } from "../../shared/catalog";

// Access belongs to the conversation. The app's surface never selects a model or grants access.
export type Access = "full" | "restricted";
export type Selection = {
  provider: Provider;
  account?: string;
  model?: string;
  api?: "anthropic" | "openai" | "cloud";
};
// A direct API key only has access to the HTML builder. Cloud has its own
// browser agent and never uses a native session or the user's API key.
export const builderOnly = (s: Selection) => !!s.api && s.api !== "cloud";

export type Part =
  | { kind: "text"; text: string }
  | { kind: "tool"; name: string; detail?: string };
export type Message =
  | {
      role: "user";
      text: string;
      site?: string;
      references?: Reference[];
      picks?: Picked[];
      images?: Image[];
    }
  | {
      role: "assistant";
      parts: Part[];
      failed?: string;
      previewId?: string;
      stopped?: boolean;
      fix?: string;
    };
// A queued prompt is inert on restore. Never persist a port, an API key or a grant.
export type Pending = {
  id: string;
  text: string;
  picks: Picked[];
  images: Image[];
  connectors: string[];
  references?: Reference[];
  // What the open app showed when the message was sent.
  screen?: string;
  target?: { tabId: number; url: string; fingerprint?: string };
};
export type Chat = Selection & {
  access: Access;
  // Most recently edited app first. A conversation can create more than one.
  appKeys: string[];
  id: string;
  sessionId?: string;
  title: string;
  // A model wrote the title. Until then it is the start of the first message.
  named?: true;
  updatedAt: number;
  messages: Message[];
  queue?: Pending[];
  // The queued message open in a composer. It is not sent until the edit ends.
  // `windowId` is there once its turn came, and the queue goes on from it then.
  held?: { id: string; windowId?: number };
  interrupted?: boolean;
};
export type State = Selection & {
  access: Access;
  chats: Chat[];
  // The chat on screen, or undefined for a new chat scoped to draftApp.
  active?: string;
  draftApp?: string;
  running: ReadonlyMap<string, Pending["target"]>;
  status: "connecting" | "ready" | "offline";
  version?: string;
  // The installed connector's version. An older one lacks the newer tools.
  host?: number;
  error?: string;
  // What gets an offline account working again. Without it, only trying again.
  fix?: "setup" | "signin";
};
export const initial: State = {
  access: "full",
  provider: "claude",
  chats: [],
  running: new Map(),
  status: "connecting",
};

export type Action =
  | Event
  | {
      type: "open";
      id?: string;
      key?: string;
      access?: Access;
      native?: Selection;
    }
  | { type: "reply"; id: string; text: string }
  | { type: "toolError"; id: string; text: string }
  | { type: "enqueue"; id: string; item: Pending }
  | { type: "discard"; id: string; itemId: string }
  // Without an item, the edit is over.
  | { type: "hold"; id: string; itemId?: string; windowId?: number }
  // The edited message keeps its place, wherever it was moved meanwhile.
  | { type: "update"; id: string; item: Pending }
  | { type: "move"; id: string; itemId: string; to: number }
  | { type: "clearQueue"; id: string; itemIds: string[] }
  // Undo of a removal. `ahead` are the messages that were in front of it.
  | { type: "requeue"; id: string; item: Pending; ahead: string[] }
  | { type: "clear" }
  | { type: "name"; id: string; title: string }
  | ({ type: "provider" } & Selection)
  | { type: "remove"; id: string }
  // Puts removed chats back where they were in `order`, the list at the time.
  | { type: "restore"; chats: Chat[]; order: string[] }
  | { type: "link"; id: string; key: string }
  | { type: "unlink"; key: string }
  // Undo of unlink, with the apps each chat had before it.
  | { type: "relink"; key: string; chats: Record<string, string[]> }
  | {
      type: "start";
      id: string;
      prompt: string;
      picks?: Picked[];
      images?: Image[];
      references?: Reference[];
      retry?: boolean;
      queued?: string;
      target?: Pending["target"];
    }
  | { type: "connecting" }
  | { type: "offline"; message?: string; fix?: State["fix"] };

function validPending(item: Pending | null): item is Pending {
  return (
    !!item &&
    typeof item.id === "string" &&
    typeof item.text === "string" &&
    (item.references === undefined || validReferences(item.references)) &&
    (item.screen === undefined || typeof item.screen === "string") &&
    Array.isArray(item.images) &&
    Array.isArray(item.picks) &&
    Array.isArray(item.connectors) &&
    item.connectors.every((c) => typeof c === "string") &&
    (!item.target ||
      (Number.isInteger(item.target.tabId) &&
        typeof item.target.url === "string" &&
        typeof item.target.fingerprint === "string"))
  );
}

// The start of a message, without the marks of a pasted Markdown heading or list.
function plainTitle(text: string) {
  return text
    .replace(/^\s*(?:[#>*-]+\s+)+/, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

// Older versions stored assistant replies as plain text.
export function normalize(chats: unknown): Chat[] {
  if (!Array.isArray(chats)) return [];
  return chats.flatMap((chat) => {
    if (!chat || typeof chat.id !== "string" || !Array.isArray(chat.messages))
      return [];
    const messages: Message[] = chat.messages.map(
      (m: {
        role: string;
        text?: string;
        parts?: Part[];
        picks?: unknown;
        images?: unknown;
        site?: unknown;
        references?: unknown;
        toolId?: string;
        previewId?: string;
        failed?: string;
        stopped?: boolean;
        fix?: string;
      }) =>
        m.role === "user"
          ? {
              role: "user",
              text: m.text ?? "",
              ...(typeof m.site === "string" ? { site: m.site } : {}),
              ...(validReferences(m.references)
                ? { references: m.references }
                : {}),
              ...(Array.isArray(m.picks) && m.picks.length
                ? { picks: m.picks as Picked[] }
                : {}),
              ...(Array.isArray(m.images) && m.images.length
                ? { images: m.images as Image[] }
                : {}),
            }
          : {
              role: "assistant",
              previewId: m.previewId ?? m.toolId,
              failed: m.failed,
              stopped: m.stopped,
              fix: m.fix,
              parts:
                m.parts ?? (m.text ? [{ kind: "text", text: m.text }] : []),
            },
    );
    return [
      {
        id: chat.id,
        access:
          builderOnly(chat) ||
          chat.access === "restricted" ||
          chat.mode === "tool" ||
          (!chat.access && !chat.mode && chat.toolId)
            ? "restricted"
            : "full",
        appKeys: Array.isArray(chat.appKeys)
          ? [
              ...new Set<string>(
                chat.appKeys.filter((key: unknown) => typeof key === "string"),
              ),
            ]
          : [
              ...(typeof chat.toolId === "string" ? [chat.toolId] : []),
              ...(typeof chat.appId === "string" ? [siteKey(chat.appId)] : []),
            ],
        // Chats made with Chrome's removed built-in model continue on Claude, still restricted.
        ...(chat.api === "builtin"
          ? { provider: "claude" }
          : {
              account: chat.account,
              model: chat.model,
              api: chat.api,
              provider: chat.provider === "codex" ? "codex" : "claude",
            }),
        sessionId: chat.api === "cloud" ? undefined : chat.sessionId,
        title: plainTitle(
          chat.title ??
            (messages[0]?.role === "user" ? messages[0].text : "Chat"),
        ),
        ...(chat.named === true ? { named: true as const } : {}),
        updatedAt: chat.updatedAt ?? 0,
        messages,
        interrupted: chat.interrupted === true,
        queue: Array.isArray(chat.queue) ? chat.queue.filter(validPending) : [],
      },
    ];
  });
}

function edit(state: State, id: string | undefined, change: (c: Chat) => Chat) {
  if (!id) return state;
  return {
    ...state,
    chats: state.chats.map((c) => (c.id === id ? change(c) : c)),
  };
}

// A message that left the queue is no longer being edited.
function requeued(chat: Chat, queue: Pending[] = []): Chat {
  return {
    ...chat,
    queue,
    held: queue.some((item) => item.id === chat.held?.id)
      ? chat.held
      : undefined,
  };
}

function lastAssistant(chat: Chat, change: (parts: Part[]) => Part[]): Chat {
  const last = chat.messages.at(-1);
  if (last?.role !== "assistant") return chat;
  return {
    ...chat,
    updatedAt: Date.now(),
    messages: [
      ...chat.messages.slice(0, -1),
      { ...last, parts: change(last.parts) },
    ],
  };
}

function finish(
  state: State,
  id: string,
  outcome: "done" | "cancelled" | "error",
  message?: string,
) {
  const running = new Map(state.running);
  running.delete(id);
  return edit({ ...state, running }, id, (c) => {
    const last = c.messages.at(-1);
    return last?.role === "assistant"
      ? {
          ...c,
          interrupted: false,
          messages: [
            ...c.messages.slice(0, -1),
            outcome === "done"
              ? last
              : outcome === "cancelled"
                ? { ...last, stopped: true }
                : { ...last, failed: message },
          ],
        }
      : c;
  });
}

// An attempt that failed before it said or did anything. Trying again takes its
// place; a reply with any content stays in the chat and in the history.
function withoutEmptyAttempt(messages: Message[]) {
  const [prompt, reply] = messages.slice(-2);
  return prompt?.role === "user" &&
    reply?.role === "assistant" &&
    !reply.previewId &&
    !reply.parts.some((p) => p.kind === "tool" || p.text.trim())
    ? messages.slice(0, -2)
    : messages;
}

// Why chats cannot be removed now: something in them is still to happen.
export function unfinished({ running }: State, chats: Chat[]) {
  return chats.some((c) => running.has(c.id))
    ? "A chat is running"
    : chats.some((c) => c.queue?.length)
      ? "A chat has queued messages"
      : "";
}

export function selection(s: Selection): Selection {
  return {
    provider: s.provider,
    account: s.account,
    model: s.model,
    api: s.api,
  };
}
export function sameAccount(a: Selection, b: Selection) {
  return (
    a.provider === b.provider &&
    (a.account ?? a.provider) === (b.account ?? b.provider) &&
    a.api === b.api
  );
}
const agentName = (provider: State["provider"]) =>
  provider === "codex" ? "Codex" : "Claude Code";
function focusApp(chat: Chat, key: string) {
  return [key, ...chat.appKeys.filter((other) => other !== key)];
}

export function reducer(
  state: State,
  action: Action & { chatId?: string },
): State {
  const owner = action.chatId;
  if (owner && !state.running.has(owner)) return state;
  switch (action.type) {
    case "connecting":
      return { ...state, status: "connecting", error: undefined, fix: undefined };
    case "offline":
      return {
        ...state,
        status: "offline",
        error: action.message ?? agentName(state.provider) + " isn’t connected.",
        fix: action.fix,
      };
    case "status":
      if (action.provider !== state.provider) return state;
      return {
        ...state,
        version: action.version,
        host: action.host,
        status: action.signedIn ? "ready" : "offline",
        error: action.signedIn
          ? undefined
          : agentName(action.provider) + " is signed out.",
        fix: action.signedIn ? undefined : "signin",
      };
    case "open": {
      const chat = state.chats.find((c) => c.id === action.id);
      const access =
        chat?.access ??
        (state.api === "cloud" ? "full" : action.access) ??
        (builderOnly(state) ? "restricted" : "full");
      const next: Selection =
        chat ??
        (access === "full" && builderOnly(state)
          ? (action.native ?? { provider: state.provider })
          : state);
      const changed = !sameAccount(next, state);
      const key = action.key;
      // Opening a shared conversation from an app targets the selected app,
      // even if a different one was edited more recently in that chat.
      const focused =
        chat &&
        !state.running.has(chat.id) &&
        !chat.queue?.length &&
        key &&
        chat.appKeys[0] !== key &&
        chat.appKeys.includes(key)
          ? edit(state, chat.id, (c) => ({ ...c, appKeys: focusApp(c, key) }))
          : state;
      return {
        ...focused,
        ...selection(next),
        access,
        active: chat?.id,
        draftApp: chat ? undefined : action.key,
        status: next.api ? "ready" : changed ? "connecting" : state.status,
        error: changed || state.status === "ready" ? undefined : state.error,
      };
    }
    case "provider": {
      if (state.active && state.running.has(state.active)) return state;
      const chat = state.chats.find((c) => c.id === state.active);
      const keep = sameAccount(state, action);
      const key = keep ? state.draftApp : (chat?.appKeys[0] ?? state.draftApp);
      return {
        ...state,
        ...selection(action),
        access: builderOnly(action)
          ? "restricted"
          : action.api || state.api
            ? "full"
            : state.access,
        active: keep ? state.active : undefined,
        draftApp: builderOnly(action) && key && isSiteKey(key) ? undefined : key,
        status: action.api ? "ready" : keep ? state.status : "connecting",
        error: keep ? state.error : undefined,
      };
    }
    case "link":
      return edit(state, action.id, (c) => {
        const last = c.messages.at(-1);
        return {
          ...c,
          appKeys: focusApp(c, action.key),
          messages:
            last?.role === "assistant" && !isSiteKey(action.key)
              ? [...c.messages.slice(0, -1), { ...last, previewId: action.key }]
              : c.messages,
        };
      });
    case "unlink":
      return {
        ...state,
        draftApp: state.draftApp === action.key ? undefined : state.draftApp,
        chats: state.chats.map((c) =>
          c.appKeys.includes(action.key)
            ? { ...c, appKeys: c.appKeys.filter((key) => key !== action.key) }
            : c,
        ),
      };
    case "relink":
      return {
        ...state,
        chats: state.chats.map((c) => {
          const before = action.chats[c.id];
          if (!before || c.appKeys.includes(action.key)) return c;
          const rest = before.filter((key) => key !== action.key);
          // A chat that moved on to another app keeps that one first.
          const same = rest.join("\n") === c.appKeys.join("\n");
          return { ...c, appKeys: same ? before : [...c.appKeys, action.key] };
        }),
      };
    case "reply":
      return edit(state, action.id, (c) =>
        lastAssistant(c, (parts) => [
          ...parts.filter((p) => p.kind === "tool"),
          { kind: "text", text: action.text },
        ]),
      );
    case "toolError":
      return edit(state, action.id, (c) => ({
        ...c,
        messages: [
          ...c.messages,
          {
            role: "assistant",
            parts: [],
            failed: action.text,
            fix: action.text,
          },
        ],
      }));
    case "enqueue":
      return edit(state, action.id, (c) => ({
        ...c,
        queue: [...(c.queue ?? []), action.item],
      }));
    case "move":
      return edit(state, action.id, (chat) => {
        const queue = [...(chat.queue ?? [])];
        const from = queue.findIndex((item) => item.id === action.itemId);
        if (
          from < 0 ||
          from === action.to ||
          action.to < 0 ||
          action.to >= queue.length
        )
          return chat;
        const [item] = queue.splice(from, 1);
        queue.splice(action.to, 0, item!);
        return { ...chat, queue };
      });
    case "clearQueue":
      return edit(state, action.id, (chat) =>
        requeued(
          chat,
          chat.queue?.filter((item) => !action.itemIds.includes(item.id)),
        ),
      );
    case "hold":
      return edit(state, action.id, (chat) => ({
        ...chat,
        held: action.itemId
          ? {
              id: action.itemId,
              windowId:
                action.windowId ??
                (chat.held?.id === action.itemId
                  ? chat.held.windowId
                  : undefined),
            }
          : undefined,
      }));
    case "update":
      return edit(state, action.id, (chat) => ({
        ...chat,
        queue: chat.queue?.map((q) =>
          q.id === action.item.id ? action.item : q,
        ),
        held: chat.held?.id === action.item.id ? undefined : chat.held,
      }));
    case "requeue":
      return edit(state, action.id, (chat) => {
        const queue = [...(chat.queue ?? [])];
        if (queue.some((item) => item.id === action.item.id)) return chat;
        // Those already sent are gone, and newer messages stay behind.
        const at =
          queue.findLastIndex((item) => action.ahead.includes(item.id)) + 1;
        queue.splice(at, 0, action.item);
        return { ...chat, queue };
      });
    case "discard":
      return edit(state, action.id, (c) =>
        requeued(
          c,
          c.queue?.filter((item) => item.id !== action.itemId),
        ),
      );
    case "clear":
      return unfinished(state, state.chats)
        ? state
        : {
            ...state,
            chats: [],
            active: undefined,
            draftApp: undefined,
          };
    case "remove":
      if (
        unfinished(
          state,
          state.chats.filter((c) => c.id === action.id),
        )
      )
        return state;
      return {
        ...state,
        chats: state.chats.filter((c) => c.id !== action.id),
        active: state.active === action.id ? undefined : state.active,
      };
    case "restore": {
      const chats = [...state.chats];
      const place = (id: string) => action.order.indexOf(id);
      for (const chat of normalize(action.chats)) {
        if (chats.some((c) => c.id === chat.id)) continue;
        // After every chat that was above it, and any created since (-1).
        const above = chats.findLastIndex((c) => place(c.id) < place(chat.id));
        chats.splice(above + 1, 0, chat);
      }
      return chats.length === state.chats.length ? state : { ...state, chats };
    }
    case "name":
      return edit(state, action.id, (c) => ({
        ...c,
        title: action.title,
        named: true,
      }));
    case "start": {
      const existing = state.chats.find((c) => c.id === action.id);
      if (
        state.running.has(action.id) ||
        (action.queued && existing?.queue?.[0]?.id !== action.queued)
      )
        return state;
      const chat: Chat = existing ?? {
        id: action.id,
        appKeys: state.draftApp ? [state.draftApp] : [],
        ...selection(state),
        access: state.access,
        title: plainTitle(action.prompt) || "Image",
        updatedAt: Date.now(),
        messages: [],
      };
      const kept = action.retry
        ? withoutEmptyAttempt(chat.messages)
        : chat.messages;
      const next: Chat = {
        ...chat,
        ...selection(action.queued ? chat : state),
        // A CLI session that only holds the replaced attempt starts over too.
        sessionId: kept.length ? chat.sessionId : undefined,
        interrupted: true,
        held: chat.held && { id: chat.held.id },
        queue: action.queued ? chat.queue?.slice(1) : chat.queue,
        updatedAt: Date.now(),
        messages: [
          ...kept,
          {
            role: "user",
            text: action.prompt,
            ...(action.target?.url &&
            URL.canParse(action.target.url) &&
            /^https?:/.test(action.target.url)
              ? { site: new URL(action.target.url).host }
              : {}),
            ...(action.references?.length
              ? { references: action.references }
              : {}),
            ...(action.picks?.length ? { picks: action.picks } : {}),
            ...(action.images?.length ? { images: action.images } : {}),
          },
          { role: "assistant", parts: [] },
        ],
      };
      return {
        ...state,
        ...(action.queued
          ? {}
          : { active: action.id, draftApp: undefined, error: undefined }),
        running: new Map(state.running).set(action.id, action.target),
        chats: [next, ...state.chats.filter((c) => c.id !== action.id)],
      };
    }
    case "session":
      return edit(state, owner, (c) => ({
        ...c,
        sessionId: action.id,
      }));
    case "delta":
      return edit(state, owner, (c) =>
        lastAssistant(c, (parts) => {
          const last = parts.at(-1);
          if (last?.kind === "text")
            return [
              ...parts.slice(0, -1),
              { ...last, text: last.text + action.text },
            ];
          const text = action.text.replace(/^\s+/, "");
          return text ? [...parts, { kind: "text", text }] : parts;
        }),
      );
    case "activity":
      return edit(state, owner, (c) =>
        lastAssistant(c, (parts) => [
          ...parts,
          { kind: "tool", name: action.name, detail: action.detail },
        ]),
      );
    case "tool":
      return state;
    case "notice":
      if (owner && owner !== state.active)
        return edit(state, owner, (c) =>
          lastAssistant(c, (parts) => [
            ...parts,
            { kind: "text", text: action.message },
          ]),
        );
      return { ...state, error: action.message };
    case "cancelled":
    case "done":
      return owner ? finish(state, owner, action.type) : state;
    case "error":
      if (owner) return finish(state, owner, "error", action.message);
      return {
        ...state,
        status: state.status === "connecting" ? "offline" : state.status,
        error: action.message,
      };
  }
}
