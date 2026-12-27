import { tabKey } from "./navigation";
import {
  channel,
  postUpdate,
  readUpdates,
  type Command,
  type Consent,
  type Live,
  type Update,
} from "./protocol";
import {
  initial,
  normalize,
  reducer,
  selection,
  unfinished,
  type Action,
  type Chat,
  type Pending,
  type State,
} from "../../entrypoints/sidepanel/state";
import { historyWriter } from "../../entrypoints/sidepanel/history";
import { grantKey } from "../../entrypoints/sidepanel/builder";
import { decide, getSettings, infer } from "../../extension/ai.js";
import { execute } from "./execute";
import { generate } from "./generation";
import type { ToolContext } from "../../entrypoints/sidepanel/tools";
import { appKey, catalogKey, readCatalog, type Catalog } from "../catalog";
import { applied } from "./settings";
import { nameChat } from "./title";
import type { Settings } from "../../entrypoints/sidepanel/settings";

type Port = ReturnType<typeof browser.runtime.connect>;
type Job = {
  controller: AbortController;
  sendNext?: string;
  live: Live;
  answers: Map<string, (allow: boolean) => void>;
};
type Change = Action & { chatId: string };

// Only this worker starts turns or writes chat history. Panels subscribe to
// changes and can come and go independently of the native or model ports.
export function registerChats() {
  let state: State = initial;
  const jobs = new Map<string, Job>();
  const panels = new Set<Port>();
  const grants = new Map<string, Set<string>>();
  const naming = new Set<string>();
  // The panel that edits a queued message of each chat.
  const editors = new Map<string, Port>();
  let write = historyWriter([]);
  let failed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ready: Promise<void> | undefined;
  let pendingWrites = 0;

  function post(panel: Port, message: Update) {
    try {
      postUpdate(panel, message);
    } catch {
      panels.delete(panel);
      panel.disconnect();
    }
  }
  function broadcast(message: Update) {
    for (const panel of panels) post(panel, message);
  }
  function sync(panel?: Port, previous: Chat[] = []) {
    const old = new Set(previous);
    const message: Update = {
      type: "sync",
      initial: !!panel,
      order: state.chats.map((c) => c.id),
      changed: state.chats.filter((c) => !old.has(c)),
      live: Array.from(jobs, ([id, job]) => [id, job.live]),
      failed,
    };
    if (panel) post(panel, message);
    else broadcast(message);
  }
  function badge() {
    const waiting = [...jobs.values()].some(
      ({ live }) => live.questions.length || live.approvals.length,
    );
    const text = waiting ? "!" : jobs.size ? String(jobs.size) : "";
    void browser.action.setBadgeBackgroundColor({
      color: waiting ? "#AC5200" : "#146343",
    });
    void browser.action.setBadgeText({ text });
  }
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    pendingWrites++;
    return write(state.chats)
      .then(
        () => {
          if (failed) broadcast({ type: "storage", failed: false });
          failed = false;
        },
        (error) => {
          failed = true;
          broadcast({ type: "storage", failed: true });
          throw error;
        },
      )
      .finally(() => {
        pendingWrites--;
      });
  }
  function checkpoint() {
    timer ??= setTimeout(() => void flush().catch(console.warn), 300);
  }

  async function restore() {
    const saved = normalize((await browser.storage.local.get("chats")).chats);
    write = historyWriter(saved);
    state = { ...initial, chats: saved };
    // On a cold start no native connection survived. Keep unsent work
    // paused, even if the last reply looks complete. Never replay a tool.
    for (const chat of saved) {
      if (chat.interrupted) {
        state = reducer(
          { ...state, running: new Map([[chat.id, undefined]]) },
          {
            type: "error",
            chatId: chat.id,
            message:
              "The background session was interrupted. Check the result before retrying.",
          },
        );
      }
    }
    if (state.chats !== saved) await flush();
    badge();
  }

  // Runs beside the first turn, on the account of the chat. A chat that could
  // not be named, or is older than this, gets its title with its next message.
  async function name(chat: Chat, item: Pending) {
    const { id } = chat;
    if (chat.named || naming.has(id) || !item.text.trim()) return;
    naming.add(id);
    try {
      const settings = applied((await getSettings()) as Settings, chat);
      const key = chat.appKeys[0];
      const app = key
        ? (await readCatalog()).find((a) => appKey(a) === key)?.name
        : undefined;
      const first = chat.messages.find((m) => m.role === "user" && m.text);
      const title = await nameChat(
        settings,
        {
          text: first?.role === "user" ? first.text : item.text,
          site: item.target?.url ? new URL(item.target.url).host : undefined,
          app,
        },
        (settings, prompt, system) => {
          const signal = AbortSignal.timeout(45000);
          // An API key answers in the same page as the turns of its chats.
          return chat.api && chat.api !== "cloud"
            ? generate(settings, system, [{ role: "user", content: prompt }], {
                signal,
                onEvent() {},
              })
            : infer({ settings, signal }, { prompt, system });
        },
      );
      const previous = state.chats;
      if (!title || !previous.some((c) => c.id === id)) return;
      state = reducer(state, { type: "name", id, title });
      sync(undefined, previous);
      await flush();
    } finally {
      naming.delete(id);
    }
  }

  function update(id: string, job: Job) {
    if (jobs.get(id) !== job) return;
    broadcast({ type: "live", id, live: job.live });
    badge();
  }
  function ask(id: string, job: Job, request: Consent) {
    const { signal } = job.controller;
    if (signal.aborted || jobs.get(id) !== job) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const key = crypto.randomUUID();
      job.live.questions.push({ id: key, request });
      job.answers.set(key, (allow) => {
        job.answers.delete(key);
        job.live.questions = job.live.questions.filter((q) => q.id !== key);
        update(id, job);
        resolve(allow && !signal.aborted);
      });
      update(id, job);
    });
  }

  async function run(
    id: string,
    item: Pending,
    windowId: number,
    queued: boolean,
    retry = false,
    removal?: ToolContext["removal"],
  ) {
    const previous = state.chats;
    const existing = previous.find((c) => c.id === id);
    if (jobs.has(id) || (queued && existing?.queue?.[0]?.id !== item.id))
      throw new Error("The chat has changed. Review its latest messages.");
    const job: Job = {
      controller: new AbortController(),
      answers: new Map(),
      live: {
        turn: item.id,
        target: item.target,
        writing: "",
        approvals: [],
        questions: [],
      },
    };
    jobs.set(id, job);
    const { signal } = job.controller;
    const { text, picks, images, target } = item;
    state = reducer(state, {
      type: "start",
      id,
      prompt: text,
      references: item.references,
      picks,
      images,
      target,
      retry,
      queued: queued ? item.id : undefined,
    });
    const chat = state.chats[0]!;
    const allowed = grants.get(id) ?? new Set<string>();
    grants.set(id, allowed);
    sync(undefined, previous);
    badge();
    let outcome: Change = { type: "done", chatId: id };
    try {
      // Persist the claim before any side effect or handoff to a provider.
      await flush();
      signal.throwIfAborted();
      void name(chat, item).catch(console.warn);
      await execute({
        chat,
        item,
        windowId,
        removal,
        allowed,
        signal,
        // What the chat shows above this turn, so both always agree.
        history: { ...chat, messages: chat.messages.slice(0, -2) },
        emit(action) {
          if (signal.aborted || jobs.get(id) !== job) return;
          const change = { ...action, chatId: id };
          state = reducer(state, change);
          broadcast({ type: "change", action: change });
          if (action.type === "session" || action.type === "link")
            void flush().catch(console.warn);
          else checkpoint();
        },
        ask: (request) => ask(id, job, request),
        approval: (call) => {
          if (!signal.aborted) {
            job.live.approvals.push(call);
            update(id, job);
          }
        },
        writing: (writing) => {
          if (!signal.aborted) {
            job.live.writing = writing;
            broadcast({ type: "live", id, live: job.live });
          }
        },
      });
      signal.throwIfAborted();
    } catch (error) {
      outcome =
        signal.aborted || (error as Error).name === "AbortError"
          ? { type: "cancelled", chatId: id }
          : { type: "error", message: (error as Error).message, chatId: id };
    } finally {
      job.controller.abort();
      jobs.delete(id);
      for (const answer of job.answers.values()) answer(false);
    }
    const before = state.chats;
    state = reducer(state, outcome);
    const ended = state.chats.find((c) => c.id === id);
    const next = ended?.queue?.[0];
    if (
      next &&
      (outcome.type === "done" ||
        (outcome.type === "cancelled" && job.sendNext === next.id))
    ) {
      // No await between releasing one turn and claiming the next.
      if (ended.held?.id !== next.id) return run(id, next, windowId, true);
      state = reducer(state, { type: "hold", id, itemId: next.id, windowId });
    }
    sync(undefined, before);
    badge();
    await flush();
  }

  // Only the turn visible when the user clicked can be interrupted. A
  // delayed command must never cancel a newer turn or start a different item.
  function prioritize(
    id: string,
    itemId: string,
    turn: string | undefined,
    windowId: number,
  ) {
    const job = jobs.get(id);
    if (job && (job.live.turn !== turn || job.controller.signal.aborted))
      return;
    const chat = state.chats.find((c) => c.id === id);
    const item = chat?.queue?.find((q) => q.id === itemId);
    if (!item || chat?.held?.id === itemId) return;
    state = reducer(state, { type: "move", id, itemId, to: 0 });
    if (job) {
      job.sendNext = itemId;
      job.controller.abort();
      for (const answer of job.answers.values()) answer(false);
    } else {
      void run(id, item, windowId, true).catch(console.warn);
    }
  }

  function send(command: Extract<Command, { type: "send" }>) {
    const { id, item, draft, windowId, retry, removal } = command;
    const chat = state.chats.find((c) => c.id === id);
    if ((draft && chat) || (!draft && !chat))
      throw new Error("This chat changed. Reopen it before sending.");
    const last = chat?.messages.at(-1);
    const paused =
      command.queuedBehind &&
      last?.role === "assistant" &&
      (last.stopped || last.failed);
    if (jobs.has(id) || (!retry && (chat?.queue?.length || paused))) {
      if (retry || removal) throw new Error("This chat is already running.");
      const previous = state.chats;
      state = reducer(state, { type: "enqueue", id, item });
      if (command.immediate)
        prioritize(id, item.id, command.queuedBehind, windowId);
      sync(undefined, previous);
      return flush();
    }
    const source = chat ?? draft!;
    state = {
      ...state,
      ...selection(source),
      model: command.model,
      access: source.access,
      draftApp: draft?.key,
    };
    void run(id, item, windowId, false, retry, removal).catch(console.warn);
  }

  async function handle(
    command: Command,
    panel?: Port,
  ): Promise<string[] | void> {
    if (command.type === "send") return send(command);
    if (command.type === "answer" || command.type === "stop") {
      const job = jobs.get(command.id);
      if (!job || job.live.turn !== command.turn) return;
      if (command.type === "stop") {
        job.sendNext = undefined;
        job.controller.abort();
        for (const answer of job.answers.values()) answer(false);
        return;
      }
      const { question, decision, id } = command;
      const consent = job.answers.get(question);
      if (consent) return consent(decision === "once");
      const call = job.live.approvals.find((a) => a.id === question);
      if (!call) return;
      job.live.approvals = job.live.approvals.filter((a) => a !== call);
      update(id, job);
      await decide({}, question, decision !== "deny");
      if (call.readOnly && decision === "chat" && jobs.get(id) === job)
        grants.get(id)?.add(grantKey(call));
      return;
    }
    if (command.type === "resume") {
      const previous = state.chats;
      prioritize(command.id, command.itemId, command.turn, command.windowId);
      if (state.chats !== previous) {
        sync(undefined, previous);
        await flush();
      }
      return;
    }
    if (
      (command.type === "discard" ||
        command.type === "update" ||
        (command.type === "hold" && command.itemId)) &&
      !state.chats
        .find((c) => c.id === command.id)
        ?.queue?.some(
          (item) =>
            item.id ===
            (command.type === "update" ? command.item.id : command.itemId),
        )
    )
      throw new Error("This message is no longer queued.");
    if (command.type === "hold") {
      const editor = editors.get(command.id);
      if (editor && editor !== panel) {
        if (!command.itemId) return;
        throw new Error("A queued message is being edited in another window.");
      }
      if (command.itemId) {
        if (!panel || !panels.has(panel)) return;
        editors.set(command.id, panel);
      }
    }
    if (command.type === "toolError" && jobs.has(command.id)) return;
    if (command.type === "remove" || command.type === "clear") {
      // Another window can start a turn before this one shows it.
      const reason = unfinished(
        state,
        command.type === "clear"
          ? state.chats
          : state.chats.filter((c) => c.id === command.id),
      );
      if (reason) throw new Error(reason + ".");
    }
    const previous = state.chats;
    const chat =
      "id" in command ? previous.find((c) => c.id === command.id) : undefined;
    // A restored message only waits in the queue. Without a running reply it
    // stays paused until the user resumes it.
    if (command.type === "requeue" && !chat)
      throw new Error("This chat no longer exists.");
    // A message can start before the command arrives. Undo must not repeat it.
    const removed =
      command.type === "clearQueue"
        ? command.itemIds.filter((id) => chat?.queue?.some((q) => q.id === id))
        : undefined;
    state = reducer(
      state,
      command.type === "focus" ? { ...command, type: "open" } : command,
    );
    if (state.chats === previous) return;
    if (command.type === "remove") {
      grants.delete(command.id);
    }
    if (command.type === "clear") {
      grants.clear();
    }
    const now = state.chats.find((c) => c.id === chat?.id);
    if (chat && !now?.held) editors.delete(chat.id);
    sync(undefined, previous);
    // The turn of an edited message came meanwhile, and the queue waited for it.
    const next = now?.queue?.[0];
    if (
      next &&
      chat?.held?.windowId !== undefined &&
      now.held?.id !== next.id &&
      !jobs.has(now.id)
    )
      void run(now.id, next, chat.held.windowId, true).catch(console.warn);
    await flush();
    return removed;
  }

  // An edit is lost with its panel. The message goes back to waiting, and does
  // not leave by itself if its turn had come.
  function abandon(panel: Port) {
    const previous = state.chats;
    for (const [id, editor] of editors)
      if (editor === panel) {
        editors.delete(id);
        state = reducer(state, { type: "hold", id });
      }
    if (state.chats === previous) return;
    sync(undefined, previous);
    void flush().catch(console.warn);
  }

  browser.tabs.onRemoved.addListener((id) => {
    void browser.storage.session.remove(tabKey(id));
  });
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !ready || !changes[catalogKey]) return;
    const next = changes[catalogKey].newValue as Catalog | undefined;
    const previous = changes[catalogKey].oldValue as Catalog | undefined;
    if (!next || next.version !== 1 || previous?.version !== 1) return;
    const keys = new Set(next.apps.map(appKey));
    for (const app of previous.apps)
      if (!keys.has(appKey(app)))
        void handle({ type: "unlink", key: appKey(app) }).catch(console.warn);
  });

  badge();
  browser.runtime.onConnect.addListener((panel) => {
    if (
      panel.name !== channel ||
      panel.sender?.id !== browser.runtime.id ||
      panel.sender.url !== new URL("/sidepanel.html", location.href).href
    )
      return;
    // An idle worker may outlive the last panel (and a history import).
    // Never rehydrate over a running job, an in-flight write or a failed save.
    if (
      !panels.size &&
      !jobs.size &&
      !naming.size &&
      !pendingWrites &&
      !failed &&
      !timer
    )
      ready = undefined;
    ready ??= restore();
    panels.add(panel);
    const attached = ready
      .then(() => {
        if (!disconnected) {
          sync(panel);
        }
      })
      .catch((error) => {
        console.warn(error);
        ready = undefined;
        panels.delete(panel);
        panel.disconnect();
      });
    let disconnected = false;
    panel.onDisconnect.addListener(() => {
      void browser.runtime.lastError;
      disconnected = true;
      panels.delete(panel);
      abandon(panel);
    });
    panel.onMessage.addListener(
      readUpdates(({ token, command }: { token: string; command: Command }) => {
        void attached
          .then(() => {
            if (!ready) throw new Error("Unable to open chat history.");
            return handle(command, panel);
          })
          .then(
            (removed) =>
              post(panel, { type: "ack", token, ...(removed && { removed }) }),
            (error) =>
              post(panel, { type: "ack", token, error: error.message }),
          );
      }),
    );
  });

  return () =>
    !!(jobs.size || naming.size || pendingWrites || timer || editors.size);
}
