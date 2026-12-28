import { Check, CornerDownLeft, Play, Plug } from "lucide-react";
import { connectCommand, commandName } from "./integrations/command";
import { Proposal } from "./integrations/Proposal";
import {
  ContextPicker,
  LinkedLogo,
  References,
  SiteLinks,
} from "./Context";
import type { Reference } from "../../shared/chat/references";
import type { Connection } from "../../shared/chat/client";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { RepairNotice } from "./AppHealth";
import { Blank, Note } from "./Blank";
import { AppUndo } from "./AppUndo";
import { flushSync } from "react-dom";
import Markdown from "react-markdown";
import { keys, Queue, type Queued } from "./Queue";
import { when } from "./history";
import { claudeMark, gptMark, I } from "../../extension/kit.js";
import {
  ModelMenu,
  Connectors,
  label,
  type Settings,
  type Solve,
  type Sources,
  apiMark,
} from "./settings";
import { useLibrary, ToolPreview, Writing } from "./library";
import type { Approval } from "./builder";
import { copyText } from "../../extension/connect.js";
import { onReadyUpdate, readyUpdate } from "../../shared/updates";
import type { Selection } from "./state";
import { appKey, type CatalogApp } from "../../shared/catalog";
import type { Picked } from "../../shared/inspection";
import { maxImages, type Image } from "../../shared/protocol";
import { readImage, Thumbs } from "./attachments";
import { connectorStep, Logo, shortName } from "./connectors";
import type { Chat, Part, State } from "./state";
import { highlight, startPick, type PickSession } from "./tools";

export const providerName = { claude: "Claude Code", codex: "Codex" };

export const Icon = ({ html }: { html: string }) => (
  <span className="i" aria-hidden dangerouslySetInnerHTML={{ __html: html }} />
);

// Chats working at once: one pill each, to see them and switch between them.
function Running({
  chats,
  active,
  waiting,
  open,
}: {
  chats: { id: string; title: string; url?: string }[];
  active?: string;
  waiting: string[];
  open: (id: string) => void;
}) {
  return (
    <nav className="running" aria-label="Running chats">
      {chats.map((c) => {
        const host = targetHost(c.url);
        const asking = waiting.includes(c.id);
        const about = [c.title, host, asking ? "Awaiting approval" : "Running"]
          .filter(Boolean)
          .join(" · ");
        return (
          <button
            key={c.id}
            type="button"
            className="press"
            title={about}
            aria-label={about}
            aria-current={c.id === active || undefined}
            data-waiting={asking || undefined}
            onClick={() => open(c.id)}
          >
            {host ? (
              <img src={pageIcon(c.url!)} alt="" />
            ) : (
              <Icon html={I.spark} />
            )}
            <span>{c.title || host}</span>
            <i aria-hidden />
          </button>
        );
      })}
    </nav>
  );
}

export function AppPower({ app, main }: { app: CatalogApp; main?: boolean }) {
  const { running, run, stop } = useLibrary();
  const key = appKey(app);
  const on = !!running[key];
  const label = on ? "Pause" : "Start";
  return (
    <button
      type="button"
      data-ui="button"
      data-size="small"
      data-variant={main && !on ? "primary" : undefined}
      aria-label={label + " " + app.name}
      onClick={() => void (on ? stop(key) : run(key))}
    >
      {label}
    </button>
  );
}

export function Head({
  title,
  tabs,
  left,
  children,
}: {
  title?: ReactNode;
  tabs?: ReactNode;
  left: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="phead" data-ui="header">
      {left}
      {tabs || <h1 id="title">{title}</h1>}
      <div className="actions" data-part="actions">
        {children}
      </div>
    </header>
  );
}

const steps: Record<string, { label: string; icon: string }> = {
  screenshot: { label: "Looked at the page", icon: I.page },
  run_js: { label: "Ran JavaScript", icon: I.code },
  navigate: { label: "Navigated", icon: I.right },
  list_controls: { label: "Listed controls", icon: I.text },
  inspect: { label: "Inspected an element", icon: I.spark },
  observe: { label: "Observed what changed", icon: I.clock },
  list_apps: { label: "Read apps", icon: I.tool },
  tool_guide: { label: "Read app format", icon: I.code },
  save_tool: { label: "Saved app", icon: I.check },
  save_app: { label: "Save request", icon: I.tool },
  check_app: { label: "Checked app", icon: I.tool },
  try_app: { label: "Tried the app", icon: I.tool },
  app_evidence: { label: "Local results", icon: I.text },
  app_rejected: { label: "App not saved", icon: I.x },
  delete_app: { label: "Deleted app", icon: I.x },
  read_docs: { label: "Read documentation", icon: I.text },
  propose_integration: { label: "Proposed an integration", icon: I.tool },
  scan_api: { label: "Scanned how the page calls its API", icon: I.text },
  call_action: { label: "Tried an action", icon: I.tool },
  command: { label: "Ran a command", icon: I.chip },
  Bash: { label: "Ran a command", icon: I.chip },
};
// Claude Code loads deferred tools with ToolSearch. It is not a user-visible step.
const hidden = new Set(["ToolSearch"]);
type ToolPart = Extract<Part, { kind: "tool" }>;
const toolName = (part: ToolPart) => part.name.replace(/^mcp__tansy__/, "");
const stepOf = (name: string) => steps[name] ?? { label: name, icon: I.tool };

function Trail({
  parts,
  live,
  account,
}: {
  parts: ToolPart[];
  live: boolean;
  account: string;
}) {
  const activity = useRef<HTMLDialogElement>(null);
  const view = (part: ToolPart) => {
    const name = toolName(part);
    const used = connectorStep(name, account);
    return {
      name,
      used,
      label: used ? `${used.name}: ${used.action}` : stepOf(name).label,
    };
  };
  const labels = [
    ...new Set(
      parts.map((p) => {
        const { used, label } = view(p);
        return used ? "used " + used.name : label;
      }),
    ),
  ];
  const logos = new Map(
    parts.flatMap((p) => {
      const { used } = view(p);
      return used ? [[used.name, used.logo] as const] : [];
    }),
  );
  const label = live
    ? view(parts.at(-1)!).label
    : labels
        .map((l, i) =>
          i
            ? l[0]!.toLowerCase() + l.slice(1)
            : l[0]!.toUpperCase() + l.slice(1),
        )
        .join(", ");
  return (
    <div className="trail">
      <button
        type="button"
        className="step"
        aria-haspopup="dialog"
        onClick={() => activity.current?.showModal()}
      >
        {[...logos].map(([name, logo]) => (
          <Logo key={name} name={name} src={logo} />
        ))}
        <span className={live ? "shine" : undefined}>{label}</span>
        <Icon html={I.right} />
      </button>
      <dialog ref={activity} aria-label="Activity">
        <div className="app-line">
          <h2 className="grow">Activity</h2>
          <button
            type="button"
            className="ib"
            aria-label="Close activity"
            onClick={() => activity.current?.close()}
          >
            <Icon html={I.x} />
          </button>
        </div>
        <ol>
          {parts.map((part, i) => {
            const { name, used, label } = view(part);
            return (
              <li key={i}>
                <i>
                  {used ? (
                    <Logo name={used.name} src={used.logo} />
                  ) : (
                    <Icon html={stepOf(name).icon} />
                  )}
                </i>
                <div>
                  {label}
                  {part.detail && name !== "screenshot" && (
                    <small>{part.detail}</small>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </dialog>
    </div>
  );
}

// Text stays where it was said; the tool calls between two pieces of text share one line.
function Parts({
  parts,
  live,
  account,
}: {
  parts: Part[];
  live: boolean;
  account: string;
}) {
  const groups: (string | ToolPart[] | ToolPart)[] = [];
  for (const part of parts) {
    if (part.kind === "text") groups.push(part.text);
    else if (part.name === "integration_proposed") groups.push(part);
    else if (!hidden.has(toolName(part))) {
      const last = groups.at(-1);
      if (Array.isArray(last)) last.push(part);
      else groups.push([part]);
    }
  }
  return groups.map((group, i) =>
    Array.isArray(group) ? (
      <Trail
        key={i}
        parts={group}
        live={live && i === groups.length - 1}
        account={account}
      />
    ) : typeof group === "object" ? (
      <Proposal key={i} detail={group.detail} />
    ) : (
      <div key={i} className="say" data-ui="response">
        <Reply text={group} />
      </div>
    ),
  );
}

function Reply({ text }: { text: string }) {
  return (
    <Markdown
      skipHtml
      components={{
        a: ({ href, children }) => (
          <a href={href} target="_blank" rel="noreferrer">
            {children}
          </a>
        ),
        pre: ({ children }) => <Code>{children}</Code>,
      }}
    >
      {text}
    </Markdown>
  );
}

function CopyButton({ text, label }: { text: () => string; label: string }) {
  const library = useLibrary();
  return (
    <button
      type="button"
      className="ib"
      aria-label={label}
      title={label}
      onClick={(e) =>
        void copyText(e.currentTarget, text()).then((ok) => {
          if (!ok) library.report("Could not copy this.");
        })
      }
    >
      <span className="swap">
        <span>
          <Icon html={I.copy} />
        </span>
        <span>
          <Icon html={I.check} />
        </span>
      </span>
    </button>
  );
}

function Code({ children }: { children?: ReactNode }) {
  const block = useRef<HTMLPreElement>(null);
  return (
    <div className="code">
      <pre ref={block}>{children}</pre>
      <CopyButton
        label="Copy code"
        text={() => block.current?.textContent ?? ""}
      />
    </div>
  );
}

// Elements chosen with the picker, as chips in the composer and in sent messages.
export function Picks({
  picks,
  windowId,
  remove,
  toggleAll,
}: {
  picks: Picked[];
  windowId: number;
  remove?: (index: number) => void;
  toggleAll?: (index: number) => void;
}) {
  return (
    <div className="picks">
      {picks.map((p, i) => (
        <span
          key={p.selector}
          className="pick"
          title={p.all && p.similar ? p.similar.selector : p.selector}
          onMouseEnter={() => void highlight(windowId, p)}
          onMouseLeave={() => void highlight(windowId, null)}
        >
          <Icon html={I.page} />
          <b>{p.kind}</b>
          {p.label && <span className="pickLabel">{p.label}</span>}
          {p.similar &&
            (toggleAll ? (
              <button
                type="button"
                className="all"
                aria-pressed={!!p.all}
                title={
                  p.all
                    ? "Only this element"
                    : `All ${p.similar.count} similar elements`
                }
                onClick={() => toggleAll(i)}
              >
                {p.all ? `All ${p.similar.count}` : `+${p.similar.count - 1}`}
              </button>
            ) : (
              p.all && <small>All {p.similar.count}</small>
            ))}
          {remove && (
            <button
              type="button"
              className="unpick"
              title="Remove selection"
              onClick={() => remove(i)}
            >
              <Icon html={I.x} />
            </button>
          )}
        </span>
      ))}
    </div>
  );
}

// How much of a scrolling element is left under what it shows.
const below = (el: HTMLElement) =>
  el.scrollHeight - el.scrollTop - el.clientHeight;

const fixPrompt = (error: string) => "Fix this app error: " + error;

export function targetHost(url?: string) {
  return url && URL.canParse(url) ? new URL(url).host : "";
}

// Chrome's cached icon for the page, so nothing is fetched from the site.
export function pageIcon(url: string) {
  return `${browser.runtime.getURL("/")}_favicon/?pageUrl=${encodeURIComponent(url)}&size=32`;
}

export type ComposerDraft = {
  references: Reference[];
  text: string;
  images: Image[];
  attachment: boolean;
  connectors: string[];
  // The queued message this text edits, as it was, and its picks.
  edit?: Queued;
  picks?: Picked[];
};

export function ChatView({
  queue,
  windowId,
  options,
  state,
  app,
  scripts,
  storageError,
  send,
  stop,
  solve: solution,
  update,
  setProvider,
  openApps,
  details,
  setDetails,
  appPanel,
  openChat,
  newChat,
  talking,
  setTalking,
}: {
  windowId: number;
  state: State;
  queue: {
    items: Queued[];
    // Both answer with how to undo them.
    remove: (id: string) => Promise<(() => unknown) | undefined>;
    move: (id: string, to: number) => void;
    clear: () => Promise<(() => unknown) | undefined>;
    sendNow: (id: string) => void;
    // The message in a composer, which waits there until its edit ends.
    held?: string;
    paused: boolean;
    hold: (id?: string) => Promise<boolean>;
    update: (item: Queued) => Promise<boolean>;
  };
  app?: CatalogApp;
  scripts: boolean;
  storageError: boolean;
  send: (
    text: string,
    picks: Picked[],
    retry?: boolean,
    images?: Image[],
    now?: boolean,
    references?: Reference[],
  ) => Promise<boolean>;
  stop: () => void;
  // How to get the account in use working again, while it is offline.
  solve?: Solve;
  // Opens the setup that updates an old connector, which still works meanwhile.
  update?: () => void;
  setProvider: (choice: Selection) => void;
  options: {
    settings: Settings;
    sources: Sources;
    chatConnection: Connection;
    prefill: string;
    composerKey: string;
    drafts: Map<string, ComposerDraft>;
    writing: string;
    page: { tabId: number; host: string; url: string } | null;
    attachment: boolean;
    setAttachment: (b: boolean) => void;
    connectors: string[];
    setConnectors: (names: string[]) => void;
    approval?: Approval;
    waiting: string[];
    answer: (call: Approval, answer: "chat" | "once" | "deny") => void;
    settingsView: () => void;
    connect: (start: string) => void;
  };
  openApps: () => void;
  details: boolean;
  setDetails: (open: boolean) => void;
  appPanel?: ReactNode;
  openChat: (id: string) => void;
  newChat: () => void;
  // Whether the conversation is unfolded under the open app.
  talking: boolean;
  setTalking: (open: boolean) => void;
}) {
  const { provider, error, running } = state;
  const { run, viewer, tell } = useLibrary();
  const docked = !!viewer;
  const status =
    options.chatConnection === "ready" ? state.status : "connecting";
  const solve = status === "offline" ? solution : undefined;
  const chat = state.chats.find((c) => c.id === state.active);
  const busy = !!chat && running.has(chat.id);
  const target = chat && running.get(chat.id);
  const host = targetHost(target?.url);
  const queueing = busy || queue.items.length > 0;
  const restricted = state.access === "restricted";
  const optionalPage = restricted || state.api === "cloud";
  // An edit has its own draft, so what was being written waits untouched.
  const editKey = "edit:" + state.active;
  const [editing, setEditing] = useState(options.drafts.get(editKey)?.edit);
  const [saving, setSaving] = useState(false);
  const saved = options.drafts.get(editing ? editKey : options.composerKey);
  const [draft, setDraft] = useState(saved?.text ?? options.prefill);
  const [choosing, setChoosing] = useState(false);
  const [references, setReferences] = useState<Reference[]>(
    saved?.references ?? [],
  );
  // The connected app that a new chat is about.
  const about = references.find((r) => r.share);
  function attach(item: Reference) {
    close("more");
    setReferences((list) =>
      list.some(
        (r) =>
          r.kind === item.kind &&
          r.label === item.label &&
          r.text === item.text,
      )
        ? list
        : [...list, item],
    );
    input.current?.focus();
  }
  const [menuOpens, setMenuOpens] = useState(0);
  const { approval, page } = options;
  const activeModel = state.api
    ? undefined
    : options.sources.accounts
        .find((a) => a.id === (state.account ?? provider))
        ?.models.find((m) => (state.model ? m.id === state.model : m.main));
  // The button names the model from its first paint: the last name seen for this
  // choice, or one read from its id, until the account list arrives.
  const nameKey = `modelName:${state.account ?? provider}:${state.model ?? ""}`;
  const shownModel =
    activeModel?.name ||
    (!state.api && localStorage.getItem(nameKey)) ||
    (state.model && modelName(state.model)) ||
    label(state, options.settings);
  // On a first open nothing is known yet: show the name once, rather than swap it.
  const unnamed =
    !state.api &&
    !state.model &&
    !localStorage.getItem(nameKey) &&
    !options.sources.loaded;
  useEffect(() => {
    if (activeModel) localStorage.setItem(nameKey, activeModel.name);
  }, [nameKey, activeModel?.name]);
  useEffect(() => {
    if (options.prefill) setDraft(options.prefill);
  }, [options.prefill]);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const follow = useRef(true);
  const [away, setAway] = useState(false);
  const [images, setImages] = useState<Image[]>(saved?.images ?? []);
  const [picks, setPicks] = useState<Picked[]>((editing && saved?.picks) || []);
  useLayoutEffect(() => {
    options.drafts.set(editing ? editKey : options.composerKey, {
      text: draft,
      images,
      references,
      attachment: options.attachment,
      connectors: options.connectors,
      ...(editing && { edit: editing, picks }),
    });
  }, [
    options.composerKey,
    draft,
    images,
    references,
    editing,
    picks,
    options.attachment,
    options.connectors,
    options.drafts,
  ]);
  const [dropping, setDropping] = useState(false);
  const chooser = useRef<HTMLInputElement>(null);
  const [fileError, setFileError] = useState("");
  async function addFiles(files: Iterable<File>) {
    const all = [...files];
    const pictures = all.filter((f) => f.type.startsWith("image/"));
    const read = await Promise.allSettled(
      pictures.slice(0, maxImages).map(readImage),
    );
    const added = read.flatMap((r) =>
      r.status === "fulfilled" ? [r.value] : [],
    );
    setFileError(
      pictures.length < all.length
        ? "Only images can be attached."
        : pictures.length + images.length > maxImages
          ? `You can attach up to ${maxImages} images.`
          : added.length < read.length
            ? "That image could not be read."
            : "",
    );
    setImages((list) => [...list, ...added].slice(0, maxImages));
    input.current?.focus();
  }
  // Anywhere on the panel takes a drop, so a missed target never opens the file instead.
  const drop = useRef(addFiles);
  drop.current = addFiles;
  useEffect(() => {
    const files = (e: DragEvent) => e.dataTransfer?.types.includes("Files");
    const over = (e: DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      setDropping(true);
    };
    const leave = (e: DragEvent) => {
      if (!e.relatedTarget) setDropping(false);
    };
    const dropped = (e: DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      setDropping(false);
      void drop.current(e.dataTransfer!.files);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", dropped);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", dropped);
    };
  }, []);
  useLayoutEffect(() => {
    if (follow.current && log.current)
      log.current.scrollTop = log.current.scrollHeight;
  }, [chat, options.writing, approval, talking]);
  useEffect(() => {
    const el = log.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (follow.current) el.scrollTop = el.scrollHeight;
      // The end can come on screen, or leave it, without a scroll event.
      else setAway(below(el) >= 60);
    });
    observer.observe(el);
    for (const part of el.children) observer.observe(part);
    return () => observer.disconnect();
  }, [state.active, talking, docked, queue.items.length > 0]);
  useEffect(() => {
    follow.current = true;
    // Removing the chat on screen leaves the menu open, with its focus.
    if (document.querySelector("#recents:popover-open")) return;
    if (!busy || document.activeElement === document.body)
      input.current?.focus();
  }, [busy, state.active]);
  const [picking, setPicking] = useState<PickSession | null>(null);
  const [pickError, setPickError] = useState("");
  useEffect(() => {
    aside.current = [];
    // An edited message keeps its own page.
    if (!editing) setPicks([]);
    setPickError("");
  }, [page?.tabId, page?.url]);
  async function togglePick() {
    if (picking) return picking.cancel();
    setPickError("");
    let session: PickSession;
    try {
      session = await startPick(windowId);
    } catch (error) {
      setPickError((error as Error).message);
      return;
    }
    setPicking(session);
    const picked = await session.result;
    setPicking(null);
    if (!picked) return;
    setPicks((list) =>
      [...list.filter((p) => p.selector !== picked.selector), picked].slice(-6),
    );
    input.current?.focus();
  }
  // The page rarely has keyboard focus while picking, so the panel relays keys.
  useEffect(() => {
    if (!picking) return;
    const keys = (e: KeyboardEvent) => {
      const action = {
        Escape: picking.cancel,
        ArrowUp: () => picking.step("up"),
        ArrowDown: () => picking.step("down"),
        Enter: picking.confirm,
      }[e.key];
      if (!action || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      action();
    };
    window.addEventListener("keydown", keys, true);
    return () => {
      window.removeEventListener("keydown", keys, true);
      picking.cancel();
    };
  }, [picking]);
  function retry() {
    const last = chat?.messages.findLast((m) => m.role === "user");
    if (last?.role === "user")
      void send(
        last.text,
        last.picks ?? [],
        true,
        last.images,
        false,
        last.references,
      );
  }
  const written = !!draft.trim() || images.length > 0;
  // A restart would lose what is written here or for any other page.
  const [newer, setNewer] = useState<string>();
  useEffect(() => {
    void readyUpdate().then(setNewer);
    return onReadyUpdate(setNewer);
  }, []);
  const unsent =
    written ||
    !!editing ||
    [...options.drafts].some(
      ([key, { text, images }]) =>
        key !== options.composerKey && (text.trim() || images.length),
    );
  const [dismissed, dismiss] = useState("");
  const connect =
    picking ||
    editing ||
    images.length ||
    picks.length ||
    references.length ||
    draft === dismissed
      ? undefined
      : connectCommand(draft);
  const suggestConnect = connect === "";
  const setup = connect !== undefined && (restricted || !connect);
  const canSubmit =
    !picking &&
    written &&
    (editing
      ? !saving && options.chatConnection === "ready"
      : setup || status === "ready");
  const submitLabel = setup
    ? "Connect an API"
    : editing
      ? "Update queued message"
      : queueing
        ? "Queue message"
        : "Send message";
  async function submit(now = false) {
    if (!canSubmit) return;
    if (editing) return void finishEdit(editing);
    if (setup) {
      if (!restricted) return setDraft(commandName + " ");
      setDraft("");
      return options.connect(connect);
    }
    follow.current = true;
    if (await send(draft.trim(), picks, false, images, now, references)) {
      // A tab switch can unmount the composer before the worker acknowledges.
      const cached = options.drafts.get(options.composerKey);
      if (cached) {
        if (cached.text === draft) cached.text = "";
        cached.images = cached.images.filter(
          (image) => !images.includes(image),
        );
        cached.references = cached.references.filter(
          (r) => !references.includes(r),
        );
      }
      setReferences((list) => list.filter((r) => !references.includes(r)));
      setDraft((current) => (current === draft ? "" : current));
      setImages((current) =>
        current.filter((image) => !images.includes(image)),
      );
      setFileError("");
      setPicks([]);
    }
  }
  // Already waiting in the queue, or what the agent is answering now.
  function asked(text: string) {
    const last = chat?.messages.findLast((m) => m.role === "user");
    return (
      queue.items.some((item) => item.text === text) ||
      (busy && last?.role === "user" && last.text === text)
    );
  }
  function fits(added: Image[] = []) {
    const fit = images.length + added.length <= maxImages;
    setFileError(fit ? "" : "Remove some images before editing this message.");
    return fit;
  }
  // Goes above what is being written, which is never lost.
  function compose(m: Pick<Queued, "text" | "references"> & { images?: Image[] }) {
    setDraft((d) => [m.text, d].filter(Boolean).join("\n"));
    setImages((list) => [...(m.images ?? []), ...list]);
    setReferences((list) => [...(m.references ?? []), ...list]);
    input.current?.focus();
  }
  // The picks of the draft that waits. The rest of it is in `options.drafts`.
  const aside = useRef<Picked[]>([]);
  function write(d?: Partial<ComposerDraft>) {
    setDraft(d?.text ?? "");
    setImages(d?.images ?? []);
    setReferences(d?.references ?? []);
    setPicks(d?.picks ?? []);
    setFileError("");
    input.current?.focus();
  }
  async function edit(item: Queued) {
    // The message can already be running by the time this reaches the worker.
    if (editing || !(await queue.hold(item.id))) return;
    const { text, images, references = [], picks: chosen } = item;
    const opened = { text, images, references, picks: chosen, edit: item };
    // The panel may show another chat by now. The edit waits in this one.
    options.drafts.set(editKey, {
      ...opened,
      attachment: options.attachment,
      connectors: options.connectors,
    });
    aside.current = picks;
    setTalking(true);
    setEditing(item);
    write(opened);
  }
  function closeEdit() {
    options.drafts.delete(editKey);
    setEditing(undefined);
    const draft = options.drafts.get(options.composerKey);
    write(draft && { ...draft, picks: aside.current });
  }
  async function finishEdit(item: Queued) {
    setSaving(true);
    const updated = await queue.update({
      ...item,
      text: draft.trim(),
      images,
      picks,
      references: references.length ? references : undefined,
    });
    if (updated) closeEdit();
    setSaving(false);
  }
  const queued = queue.items.some((item) => item.id === editing?.id);
  useEffect(() => {
    if (!editing || saving || options.chatConnection !== "ready") return;
    // A new connection to the worker, which forgets what this panel holds.
    if (queued) {
      if (queue.held !== editing.id) void queue.hold(editing.id);
      return;
    }
    // Removed or sent from another window. What was changed is not lost.
    const changed =
      draft !== editing.text ||
      images.length !== editing.images.length ||
      references.length !== (editing.references?.length ?? 0);
    closeEdit();
    if (!changed) return;
    compose({ text: draft, images, references });
    tell("That message left the queue. Your edit is in the composer");
  }, [editing, saving, queued, queue.held, options.chatConnection]);
  const locked = editing && "Finish editing the queued message first";
  // Elements belong to the page the message goes to.
  const elsewhere =
    editing &&
    (editing.target?.tabId !== page?.tabId ||
      editing.target?.url !== page?.url);
  // After Stop, the button that takes its place ignores the clicks that were
  // still meant for it.
  const stopped = useRef(0);
  useLayoutEffect(() => {
    if (!busy && stopped.current === Infinity)
      stopped.current = performance.now() + 500;
  }, [busy]);
  // Shows more or less of the queue below what is on screen, which stays put.
  function unfold(change: () => void) {
    follow.current = false;
    flushSync(change);
    // Following the end again would move the messages, even by a little.
    if (log.current) follow.current = below(log.current) < 1;
  }
  const skin = "tansy";
  const filled = !!chat?.messages.length;
  const needsSetup =
    status === "offline" &&
    !options.settings.provider &&
    !app &&
    !about &&
    !state.chats.length;
  // With nothing written yet, what the chat needs first takes its place.
  const started = written || !!picks.length || !!references.length;
  const [composing, setComposing] = useState(started);
  // Clearing the text while offline leaves the composer under the cursor.
  if (started !== composing && (started || status !== "offline"))
    setComposing(started);
  const blocked =
    !filled && !app && !docked && !composing && !queue.items.length
      ? solve
      : undefined;
  const renew = newer && !state.running.size && !unsent && (
    <Note tone="ok">
      <p>Tansy {newer} is ready. Updating closes this panel.</p>
      <button
        className="btn small press"
        onClick={() => browser.runtime.reload()}
      >
        Update now
      </button>
    </Note>
  );
  const alerts = (
    <>
      {/* The app's settings say what is wrong by themselves. */}
      {!(details && app && !docked) && (
        <RepairNotice
          fix={(text) => void send(text, [])}
          openSettings={() => setDetails(true)}
        />
      )}
      {renew}
      {options.chatConnection === "unavailable" && (
        <Note tone="warn">
          <p>
            Chat can’t connect. Reload Tansy, then reopen the panel. Reloading
            stops active chats and clears unsent drafts.
          </p>
          <button
            className="btn small press"
            onClick={() => browser.runtime.reload()}
          >
            Reload Tansy
          </button>
        </Note>
      )}
      {update && (
        <Note tone="warn">
          <p>
            Tansy’s setup on this computer is out of date. Update it so your
            agent can try the apps it builds.
          </p>
          <button className="btn small press" onClick={update}>
            Update setup
          </button>
        </Note>
      )}
      {storageError && (
        <Note>
          <p>Chrome could not save this conversation.</p>
        </Note>
      )}
      {error && !blocked && (
        <Note tone={!solve ? "danger" : solve.waiting ? "waiting" : "warn"}>
          <p>
            {!solve
              ? error
              : solve.title + (solve.waiting ? " in your browser." : ".")}
          </p>
          {solve && (
            <button
              data-solve=""
              className={`btn small press${solve.waiting ? " quiet" : ""}`}
              onClick={solve.run}
            >
              {solve.label}
            </button>
          )}
        </Note>
      )}
      {pickError && (
        <Note>
          <p>{pickError}</p>
        </Note>
      )}
      {fileError && (
        <Note>
          <p>{fileError}</p>
        </Note>
      )}
    </>
  );
  const composer = (
    <form
      className="box composer"
      data-ui="ask"
      id="ask"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {!editing && !restricted && page && target && target.tabId !== page.tabId && (
        <p className="next-tab" title={page.url}>
          This message goes to {page.host}
        </p>
      )}
      <References
        items={references}
        remove={(i) => setReferences((list) => list.filter((_, j) => i !== j))}
      />
      {images.length > 0 && (
        <Thumbs
          images={images}
          remove={(index) =>
            setImages((list) => list.filter((_, j) => j !== index))
          }
        />
      )}
      <input
        ref={chooser}
        type="file"
        accept="image/*"
        multiple
        hidden
        data-attach=""
        onChange={(e) => {
          void addFiles(e.target.files ?? []);
          e.target.value = "";
        }}
      />
      {picks.length > 0 && (
        <Picks
          picks={picks}
          windowId={windowId}
          remove={(index) =>
            setPicks((list) => list.filter((_, j) => j !== index))
          }
          toggleAll={(index) =>
            setPicks((list) =>
              list.map((p, j) => (j === index ? { ...p, all: !p.all } : p)),
            )
          }
        />
      )}
      <textarea
        rows={1}
        ref={input}
        id="msg"
        aria-describedby={suggestConnect ? "connect-help" : undefined}
        aria-label="Message"
        placeholder={
          editing
            ? "Edit the queued message…"
            : queueing
              ? "Queue a follow-up…"
              : picks.length
                ? picks.length > 1 || picks[0]?.all
                  ? "What should happen to these?"
                  : "What should change here?"
                : docked
                  ? "Ask or change anything…"
                  : app
                    ? "What should change in this app?"
                    : about
                      ? "What do you want to build?"
                    : filled
                      ? "Reply…"
                      : "Ask about this page or build an app…"
        }
        value={draft}
        onChange={(e) => {
          dismiss("");
          setDraft(e.target.value);
        }}
        onPaste={(e) => {
          const files = [...e.clipboardData.files];
          // Copied text often carries a picture of itself; the text wins.
          if (!files.length || e.clipboardData.getData("text/plain")) return;
          e.preventDefault();
          void addFiles(files);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (suggestConnect && e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            dismiss(draft);
            return;
          }
          if (
            suggestConnect &&
            e.key === "Tab" &&
            !e.shiftKey &&
            draft !== commandName + " "
          ) {
            e.preventDefault();
            setDraft(commandName + " ");
            return;
          }
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void submit(e.metaKey || e.ctrlKey);
          }
          // Up in an empty box, or with Alt in any, edits the last queued message.
          const last = queue.items.at(-1);
          if (
            e.key === "ArrowUp" &&
            (e.altKey || (!draft && !images.length)) &&
            last &&
            !editing
          ) {
            e.preventDefault();
            void edit(last);
          }
        }}
      />
      {suggestConnect && (
        <button
          id="connect-help"
          type="button"
          className="command-match"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void submit()}
        >
          <span className="command-icon">
            <Plug size={18} />
          </span>
          <span>
            <b>{commandName}</b>
            <small>
              {restricted || !/\s$/.test(draft)
                ? "Connect an app or API"
                : "Name the service or paste its website"}
            </small>
          </span>
          <kbd aria-label="Enter">
            <CornerDownLeft size={13} />
          </kbd>
        </button>
      )}
      <div className="tools" data-part="bar">
        <span id="context">
          <button
            type="button"
            className="ib more"
            data-ui="button"
            data-size="small"
            data-variant="ghost"
            popoverTarget="more"
            aria-label="Add"
            title="Add"
            aria-pressed={!!picking}
          >
            <Icon html={I.plus} />
            {restricted && !!options.connectors.length && (
              <em>{options.connectors.length}</em>
            )}
          </button>
          {!editing && optionalPage && (docked || (scripts && page)) && (
            <button
              type="button"
              className="ctx"
              data-ui="chip"
              aria-pressed={options.attachment}
              data-use-page=""
              title={
                !options.attachment
                  ? docked
                    ? "What the app shows is not included"
                    : "Page context is off"
                  : docked
                    ? "Include what the app shows and this page"
                    : "Include this page’s text and layout"
              }
              onClick={() => {
                options.setAttachment(!options.attachment);
                setPicks([]);
              }}
            >
              <Icon html={I.page} />
              <span>{docked && app ? app.name : page?.host}</span>
            </button>
          )}
        </span>
        <span className="grow" data-grow="" />
        <span
          id="pickModel"
          className={status}
          title={state.version}
          role="status"
        >
          {/* Offline is said once: by the message above when there is one. */}
          {(status === "connecting" || (status === "offline" && !error)) && (
            <small>{status === "connecting" ? "Connecting…" : "Offline"}</small>
          )}
          <button
            type="button"
            className="model"
            data-ui="button"
            data-size="small"
            data-variant="ghost"
            popoverTarget="models"
            aria-label="AI provider"
            disabled={queueing}
            title={
              busy
                ? "Wait for the reply to change the model"
                : queueing
                  ? "Send or clear the queue to change the model"
                  : undefined
            }
            style={unnamed ? { visibility: "hidden" } : undefined}
          >
            <i
              className="mark"
              aria-hidden="true"
              dangerouslySetInnerHTML={{
                __html: state.api
                  ? apiMark(state.api, 14, options.settings)
                  : provider === "claude"
                    ? claudeMark(14)
                    : gptMark(14),
              }}
            />
            <span>{shownModel}</span>
            <Icon html={I.down} />
          </button>
        </span>
        <span
          id="go"
          onClickCapture={(e) => {
            if (busy || !e.detail || !(performance.now() < stopped.current))
              return;
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          {busy && (written || editing) && (
            <button
              type="submit"
              className="go press add-queue"
              data-part="send"
              title={
                setup || editing
                  ? submitLabel
                  : "Add to queue (Enter). ⌘ Enter sends it now"
              }
              aria-label={setup || editing ? submitLabel : "Add to queue"}
              disabled={!canSubmit}
            >
              {editing ? <Check size={18} /> : <Icon html={I.up} />}
            </button>
          )}
          {busy ? (
            <button
              type="button"
              className="go press"
              data-part="send"
              title="Stop response"
              aria-label="Stop response"
              onClick={(e) => {
                stopped.current = e.detail ? Infinity : 0;
                stop();
              }}
            >
              <Icon html={I.stop} />
            </button>
          ) : queue.paused && !written && !editing && !picking ? (
            <button
              type="button"
              className="go press resume"
              data-part="send"
              title={`Resume the queue (${keys.sendNext})`}
              onClick={() => queue.sendNow(queue.items[0]!.id)}
            >
              <Play size={14} />
              Resume
            </button>
          ) : (
            <button
              type="submit"
              className="go press"
              data-part="send"
              title={submitLabel}
              aria-label={submitLabel}
              disabled={!canSubmit}
            >
              {editing ? <Check size={18} /> : <Icon html={I.up} />}
            </button>
          )}
        </span>
      </div>
    </form>
  );
  const close = (id: string) => document.getElementById(id)?.hidePopover();
  // In the order they started, so a pill does not move while you reach for it.
  const atWork = [...running].flatMap(([id, target]) => {
    const c = state.chats.find((c) => c.id === id);
    return c ? [{ id, title: c.title, url: target?.url }] : [];
  });
  // The chat on screen needs no pill when it is the only one working.
  // The app's settings are about the app, so its name keeps that place there.
  const switching =
    !(app && details) &&
    (atWork.length > 1 || atWork.some((c) => c.id !== state.active));
  const title = options.waiting.length ? "Awaiting approval" : chat?.title;
  const appState =
    app &&
    `${app.kind === "site" && !app.enabled ? "Paused · " : ""}v${app.version}`;
  const escape = (e: ReactKeyboardEvent) => {
    if (e.key === "Escape") setDetails(false);
  };
  // Keep the editor mounted while viewing app settings so drafts survive navigation.
  const appButton = app && (
    <button
      type="button"
      className="scope"
      aria-label={details ? "Back to chat" : app.name + " settings"}
      title={
        details
          ? app.name
          : [title, app.name, appState].filter(Boolean).join(" · ")
      }
      onClick={() => setDetails(!details)}
      onKeyDown={escape}
    >
      {details && <Icon html={I.left} />}
      {switching ? (
        <Icon html={I.tool} />
      ) : (
        <span>
          <b>{(!details && title) || app.name}</b>
          {!details && (
            <small>{title ? `${app.name} · ${appState}` : appState}</small>
          )}
        </span>
      )}
      {!details && !switching && <Icon html={I.gear} />}
    </button>
  );
  return (
    <>
      {!docked && (
        <Head
          title={appButton || title}
          tabs={
            switching && (
              <Running
                chats={atWork}
                active={state.active}
                waiting={options.waiting}
                open={openChat}
              />
            )
          }
          left={
            <button
              type="button"
              className="ib"
              popoverTarget="recents"
              aria-label="Menu"
              title="Menu"
            >
              <Icon html={I.side} />
            </button>
          }
        >
          {switching && appButton}
          {app?.surface === "panel" && !details && (
            <button
              type="button"
              data-ui="button"
              data-size="small"
              onClick={() => void run(appKey(app))}
            >
              Open app
            </button>
          )}
          {app && (
            <span className="app-actions">
              <AppUndo app={app} busy={busy} />
              {app.surface !== "panel" && !details && <AppPower app={app} />}
            </span>
          )}
          {(filled || app) && (
            <button
              type="button"
              className="ib"
              title="New chat"
              aria-label="New chat"
              onClick={newChat}
            >
              <Icon html={I.edit} />
            </button>
          )}
        </Head>
      )}
      {app && details && !docked && (
        <div className="app-bar" onKeyDown={escape}>
          {appPanel}
        </div>
      )}
      <main
        id="view"
        data-docked={docked || undefined}
        hidden={!!app && details && !docked}
        onKeyDown={(e) => {
          const next = queue.items[0];
          if (
            next &&
            e.key === "Enter" &&
            e.shiftKey &&
            (e.metaKey || e.ctrlKey)
          ) {
            e.preventDefault();
            if (!e.repeat && next.id !== queue.held) queue.sendNow(next.id);
            return;
          }
          if (docked && e.key === "Escape" && !e.defaultPrevented)
            setTalking(false);
        }}
      >
        {!scripts && !docked && <ScriptsBanner />}
        <div className="chat">
          {filled || docked ? (
            <>
              {docked && filled && (
                <div className="talk">
                  <button
                    type="button"
                    aria-expanded={talking}
                    onClick={() => setTalking(!talking)}
                  >
                    <Icon html={I.down} />
                    {/* The queue folds with the conversation, so it is counted here. */}
                    <span className={busy && !talking ? "shine" : undefined}>
                      {talking || !(busy || queue.items.length)
                        ? chat.title
                        : [
                            busy ? "Working…" : queue.paused && "Paused",
                            queue.items.length > 0 &&
                              `${queue.items.length} queued`,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="ib"
                    title="New chat"
                    aria-label="New chat"
                    onClick={newChat}
                  >
                    <Icon html={I.edit} />
                  </button>
                </div>
              )}
              {filled && (talking || !docked) && (
                <div
                  className="log"
                  data-ui="thread"
                  ref={log}
                  onScroll={(e) => {
                    follow.current = below(e.currentTarget) < 60;
                    setAway(!follow.current);
                  }}
                >
                  <div id="messages" role="log" aria-label="Conversation">
                    {chat.messages.map((m, i) => {
                      if (m.role === "user")
                        return (
                          <div key={i} className="turn user">
                            {m.references && (
                              <References items={m.references} />
                            )}
                            {m.images && <Thumbs images={m.images} />}
                            {m.text && (
                              <p
                                className="me"
                                data-ui="message"
                                data-from="user"
                              >
                                {m.text}
                              </p>
                            )}
                            {m.picks?.length ? (
                              <Picks picks={m.picks} windowId={windowId} />
                            ) : null}
                            <div className="acts">
                              {m.text && (
                                <CopyButton label="Copy" text={() => m.text} />
                              )}
                              <button
                                type="button"
                                className="ib"
                                aria-label="Edit and send again"
                                title={locked ?? "Edit and send again"}
                                aria-disabled={!!editing || undefined}
                                onClick={() =>
                                  !editing && fits(m.images) && compose(m)
                                }
                              >
                                <Icon html={I.edit} />
                              </button>
                            </div>
                          </div>
                        );
                      const live = busy && i === chat.messages.length - 1;
                      const said = m.parts
                        .flatMap((p) => (p.kind === "text" ? [p.text] : []))
                        .join("\n\n");
                      return (
                        <div key={i} className="turn assistant">
                          <Parts
                            parts={m.parts}
                            live={live}
                            account={chat.account ?? chat.provider}
                          />
                          {live && options.writing && (
                            <Writing text={options.writing} skin={skin} />
                          )}
                          {m.previewId &&
                            m.previewId !== viewer &&
                            (chat.messages
                              .slice(i + 1)
                              .some(
                                (n) =>
                                  n.role === "assistant" &&
                                  n.previewId === m.previewId,
                              ) ? (
                              <p className="note">Earlier version</p>
                            ) : (
                              <ToolPreview id={m.previewId} skin={skin} />
                            ))}
                          {live && approval && (
                            <div className="ask" data-ui="approval">
                              <p>
                                <b>{shortName(approval.connector)}</b> ·{" "}
                                {approval.tool.replaceAll("_", " ")}
                              </p>
                              <pre>
                                {JSON.stringify(approval.input, null, 2)}
                              </pre>
                              <div>
                                <button
                                  className="btn small press"
                                  onClick={() =>
                                    options.answer(approval, "once")
                                  }
                                >
                                  Allow
                                </button>
                                {approval.readOnly && (
                                  <button
                                    className="btn small quiet press"
                                    onClick={() =>
                                      options.answer(approval, "chat")
                                    }
                                  >
                                    Allow for this chat
                                  </button>
                                )}
                                <button
                                  className="btn small quiet press"
                                  onClick={() =>
                                    options.answer(approval, "deny")
                                  }
                                >
                                  Don’t allow
                                </button>
                              </div>
                            </div>
                          )}
                          {live ? (
                            <p className="step">
                              <span className="shine">Working…</span>
                              {host && (
                                <small
                                  className="turn-host"
                                  title={target?.url}
                                >
                                  {host}
                                </small>
                              )}
                            </p>
                          ) : m.failed ? (
                            // Offline, the alert below has the button that helps.
                            <Note>
                              <p>{m.failed}</p>
                              {status === "offline" ? null : m.fix ? (
                                !asked(fixPrompt(m.fix)) && (
                                  <button
                                    type="button"
                                    className="btn small"
                                    onClick={() =>
                                      void send(fixPrompt(m.fix!), [])
                                    }
                                  >
                                    Fix it
                                  </button>
                                )
                              ) : (
                                i === chat.messages.length - 1 && (
                                  <button
                                    type="button"
                                    className="btn small"
                                    onClick={() => retry()}
                                  >
                                    Try again
                                  </button>
                                )
                              )}
                            </Note>
                          ) : m.stopped ? (
                            <p className="step">You stopped this reply</p>
                          ) : !m.parts.length ? (
                            <p className="step">Response interrupted</p>
                          ) : (
                            said && (
                              <div className="acts">
                                <CopyButton label="Copy" text={() => said} />
                                {status !== "offline" && i === chat.messages.length - 1 && (
                                  <button
                                    type="button"
                                    className="ib"
                                    title="Try again"
                                    aria-label="Try again"
                                    onClick={retry}
                                  >
                                    <Icon html={I.retry} />
                                  </button>
                                )}
                              </div>
                            )
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <Queue
                    items={queue.items}
                    busy={busy}
                    paused={queue.paused}
                    host={page?.host}
                    windowId={windowId}
                    held={queue.held}
                    editing={editing?.id}
                    locked={locked}
                    unfold={unfold}
                    remove={(id) =>
                      void queue.remove(id).then(
                        (undo) =>
                          undo &&
                          tell("Message removed", undo, {
                            many: "messages removed",
                          }),
                      )
                    }
                    edit={(item) => void edit(item)}
                    cancel={() => {
                      closeEdit();
                      void queue.hold();
                    }}
                    sendNow={queue.sendNow}
                    move={queue.move}
                    clear={() =>
                      void queue
                        .clear()
                        .then((undo) => undo && tell("Queue cleared", undo))
                    }
                  />
                </div>
              )}
              <div className="foot">
                {away && (talking || !docked) && (
                  <button
                    type="button"
                    className="latest"
                    aria-label="Jump to latest"
                    title="Jump to latest"
                    onClick={() => {
                      follow.current = true;
                      setAway(false);
                      log.current?.scrollTo({ top: log.current.scrollHeight });
                    }}
                  >
                    <Icon html={I.down} />
                  </button>
                )}
                {alerts}
                {composer}
              </div>
            </>
          ) : needsSetup ? (
            <div className="empty">
              {renew}
              <Blank
                tiles={["color", "eye-off"]}
                title="Get started with Tansy"
              >
                <p>Add a ready-made app, or choose a model to build your own.</p>
                <button className="btn press" onClick={openApps}>
                  Browse apps and templates
                </button>
                <button
                  className="link"
                  onClick={() =>
                    void browser.tabs.create({ url: "welcome.html" })
                  }
                >
                  Choose a model
                </button>
              </Blank>
            </div>
          ) : (
            <div className="empty">
              {!blocked && app?.surface !== "panel" && (
                <h1 className="greet">
                  {about && <LinkedLogo share={about.share!} large />}
                  <span>
                    {app
                      ? "Edit " + app.name
                      : about
                        ? "Customize " + about.label
                        : "What are we shipping?"}
                  </span>
                </h1>
              )}
              {alerts}
              {blocked ? (
                <Blank
                  tiles={[
                    provider === "claude" ? claudeMark(20) : gptMark(20),
                    "link",
                  ]}
                  title={blocked.title}
                  role="alert"
                >
                  {blocked.waiting ? (
                    <p data-ui="status" data-live="">
                      {blocked.hint}
                    </p>
                  ) : (
                    <p>{blocked.hint}</p>
                  )}
                  <button
                    className={`btn press${blocked.waiting ? " quiet" : ""}`}
                    onClick={blocked.run}
                  >
                    {blocked.label}
                  </button>
                  <button className="link" onClick={options.settingsView}>
                    Use another model
                  </button>
                </Blank>
              ) : (
                composer
              )}
              {page && !app && !about && (
                <SiteLinks
                  page={page}
                  chats={state.chats}
                  open={openChat}
                  attach={attach}
                />
              )}
            </div>
          )}
        </div>
      </main>
      <div
        id="more"
        popover="auto"
        onBeforeToggle={(e) => {
          if (e.newState === "open") setMenuOpens((n) => n + 1);
          else setChoosing(false);
        }}
      >
        {choosing ? (
          <ContextPicker
            chats={state.chats.filter((c) => c.id !== state.active)}
            windowId={windowId}
            back={() => setChoosing(false)}
            attach={attach}
          />
        ) : (
          <>
            <ul>
              <li>
                <button type="button" onClick={() => setChoosing(true)}>
                  <Icon html={I.clock} />
                  <span>Add context</span>
                  <Icon html={I.right} />
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => {
                    close("more");
                    chooser.current?.click();
                  }}
                >
                  <Icon html={I.plus} />
                  <span>Add images</span>
                </button>
              </li>
              <li>
                <button
                  type="button"
                  title={
                    elsewhere
                      ? "Open the page of the queued message to select elements"
                      : scripts
                        ? "Select an element on the page"
                        : "Turn on Allow User Scripts to select elements"
                  }
                  disabled={!scripts || elsewhere}
                  onClick={() => {
                    close("more");
                    if (optionalPage) options.setAttachment(true);
                    void togglePick();
                  }}
                >
                  <Icon html={I.page} />
                  <span>
                    {picking ? "Stop picking" : "Pick something on the page"}
                  </span>
                </button>
              </li>
            </ul>
            {provider === "claude" && !state.api && !editing && menuOpens > 0 && (
              <Connectors
                key={menuOpens}
                account={state.account ?? "claude"}
                enabled={options.connectors}
                change={restricted ? options.setConnectors : undefined}
              />
            )}
          </>
        )}
      </div>
      {dropping && <div className="dropzone">Drop images to attach</div>}
      <ModelMenu
        settings={options.settings}
        sources={options.sources}
        value={state}
        choose={setProvider}
        openSettings={options.settingsView}
        solve={solve}
      />
    </>
  );
}

export function ScriptsBanner() {
  return (
    <div id="warn" role="note">
      <span>Tansy can’t change pages yet. Turn on “Allow User Scripts”.</span>
      <button
        className="btn small press"
        onClick={() =>
          void browser.tabs.create({
            url: "chrome://extensions/?id=" + browser.runtime.id,
          })
        }
      >
        Open extension details
      </button>
    </div>
  );
}

export function ChatRow({
  chat,
  app,
  open,
  remove,
}: {
  chat: Chat;
  app?: Pick<CatalogApp, "name">;
  open: (id: string) => void;
  remove?: (id: string) => void;
}) {
  const summary = (
    <>
      <b>{chat.title}</b>
      <small>
        {app ? app.name + " · " : ""}
        {label(chat)}
        {chat.updatedAt
          ? " · " + when(chat.updatedAt)
          : ""}
      </small>
    </>
  );
  if (!remove)
    return (
      <button data-ui="item" type="button" onClick={() => open(chat.id)}>
        <div>{summary}</div>
      </button>
    );
  return (
    <div className="item">
      <button type="button" className="t" onClick={() => open(chat.id)}>
        {summary}
      </button>
      <button
        type="button"
        className="ib"
        title="Remove from history"
        aria-label="Remove from history"
        onClick={() => remove(chat.id)}
      >
        <Icon html={I.x} />
      </button>
    </div>
  );
}

export function BackButton({
  onClick,
  title,
}: {
  onClick: () => void;
  title: string;
}) {
  return (
    <button
      type="button"
      className="ib"
      title={title}
      aria-label={title}
      onClick={onClick}
    >
      <Icon html={I.left} />
    </button>
  );
}

// "claude-opus-5-5" reads as "Opus 5.5"; anything else is left as it is.
function modelName(id: string) {
  const [, family, major, minor] =
    id.match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/) ?? [];
  if (!family) return id;
  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${[major, minor].filter(Boolean).join(".")}`;
}
