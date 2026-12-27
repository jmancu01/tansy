import { ArrowRight, ShieldCheck } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { openFrame, closeFrame, hasFrame } from "../../extension/frames.js";
import { toolIcon } from "../../extension/tool-icons.js";
import { describeAccess } from "../../shared/integrations/describe";
import { integrations } from "../../shared/integrations/store";
import type { Integration } from "../../shared/integrations/types";
import { I } from "../../extension/kit.js";

import { AppUndo } from "./AppUndo";
import { BackButton, Head, Icon } from "./Chat";
import { loadToolUI } from "./tool-ui";
import { ServiceIcon } from "./integrations/ServiceIcon";
import { parseTool, previewable } from "../../extension/parse.js";

import { command, removeTool, type Tool } from "./tool-store";
import { appKey, type CatalogApp } from "../../shared/catalog";
import { deleteApp, putBackApp, saveApp } from "../../shared/apps";
type Inventory = {
  apps: Record<string, CatalogApp>;
  running: Record<string, boolean>;
};
type Approval = {
  id: string;
  name: string;
  capabilities: string[];
  updatedAt: number;
  // Worded from the integrations the user connected, never by the app.
  about?: string[];
  services?: Integration[];
};
type RunResult = Approval & {
  needsApproval?: string[];
  sites?: string[];
  token: string;
  tool: object;
  surface: Tool["surface"];
  tabs?: number;
};
type Actions = Inventory & {
  // The panel app open above the chat.
  viewer?: string;
  run: (id: string) => Promise<boolean>;
  stop: (id: string) => Promise<boolean>;
  edit: (id: string) => void;
  remove: (app: CatalogApp) => Promise<void>;
  // Something went wrong. It stays until the user closes it.
  report: (error: unknown) => void;
  // Something happened. With `undo` the message offers to take it back.
  tell: (message: string, undo?: () => unknown) => void;
};
type Notice = { message: string; error?: boolean; undo?: () => unknown };
const Library = createContext<Actions | null>(null);
export const useLibrary = () => useContext(Library)!;

function appIcon(app?: CatalogApp) {
  try {
    const { icon, surface, art } = parseTool(app?.kind === "html" && app.html);
    return toolIcon(icon, surface, 24, art);
  } catch {
    return "";
  }
}

function PermissionDialog({
  approval,
  app,
  answer,
}: {
  approval: Approval;
  app?: CatalogApp;
  answer: (allow: boolean) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState("");
  // Close before unmounting, so focus returns to what opened the dialog.
  function done(allow: boolean) {
    ref.current?.close();
    answer(allow);
  }
  async function approve() {
    setWaiting(true);
    try {
      const optional = browser.runtime.getManifest().optional_permissions ?? [];
      const permissions = optional.filter((p) =>
        approval.capabilities.includes(p.split(".")[0]!),
      );
      const granted =
        !permissions.length ||
        (await browser.permissions.request({ permissions } as Parameters<
          typeof browser.permissions.request
        >[0]));
      if (!granted)
        throw new Error(
          "Chrome did not grant access. This app has not started.",
        );
      done(true);
    } catch (e) {
      setWaiting(false);
      setError((e as Error).message);
    }
  }
  return (
    <dialog
      id="approve"
      ref={ref}
      aria-labelledby="approveName"
      aria-describedby="approveDescription"
      onCancel={() => done(false)}
    >
      <div className="access-art" aria-hidden="true">
        {approval.services?.length ? (
          <>
            <Icon html={appIcon(app)} />
            <ArrowRight size={18} />
            {approval.services.map(({ id, origin }) => (
              <ServiceIcon key={id} origin={origin} name={id} />
            ))}
          </>
        ) : (
          <span>
            <ShieldCheck />
          </span>
        )}
      </div>
      <h2 id="approveName">Allow {approval.name} to run?</h2>
      <p id="approveDescription">{approval.about?.join(". ")}.</p>
      {error && <p role="alert">{error}</p>}
      <div className="two-btn">
        <button
          value="no"
          className="btn quiet press"
          onClick={() => done(false)}
        >
          Cancel
        </button>
        <button
          value="yes"
          disabled={waiting}
          className="btn press"
          onClick={() => void approve()}
        >
          Allow access
        </button>
      </div>
    </dialog>
  );
}

// Frames stay mounted when the user returns to chat. Only explicit Stop,
// deletion, or closing the panel should discard a running panel tool.
function Toast({
  notice,
  close,
  report,
}: {
  notice?: Notice;
  close: () => void;
  report: (error: unknown) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState(false);
  // Keep the last message mounted so the toast can leave instead of vanishing.
  const last = useRef(notice);
  if (notice) last.current = notice;
  const shown = last.current;
  useLayoutEffect(() => {
    if (!notice) return;
    setHeld(false);
    // A menu can be open in the top layer. Showing the toast again puts it above.
    host.current?.hidePopover();
    host.current?.showPopover();
  }, [notice]);
  useEffect(() => {
    if (!notice || notice.error || held) return;
    let id: ReturnType<typeof setTimeout>;
    const wait = () => {
      clearTimeout(id);
      if (!document.hidden) id = setTimeout(close, notice.undo ? 6000 : 4000);
    };
    wait();
    document.addEventListener("visibilitychange", wait);
    return () => {
      clearTimeout(id);
      document.removeEventListener("visibilitychange", wait);
    };
  }, [notice, held]);
  async function undo() {
    close();
    try {
      await last.current!.undo!();
    } catch (error) {
      report(error);
    }
  }
  // The toast leaves before the keyboard can walk to it. Text being written
  // keeps its own undo.
  useEffect(() => {
    if (!notice?.undo) return;
    const key = (e: KeyboardEvent) => {
      const field = e.target as HTMLInputElement;
      if (
        !(e.metaKey || e.ctrlKey) ||
        e.shiftKey ||
        e.altKey ||
        e.key.toLowerCase() !== "z" ||
        field.isContentEditable ||
        (/^(INPUT|TEXTAREA)$/.test(field.tagName) && field.value)
      )
        return;
      e.preventDefault();
      void undo();
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [notice]);
  return (
    <div id="toasts" ref={host} popover="manual">
      {shown && (
        <div
          role={shown.error ? "alert" : "status"}
          className={notice ? "toast" : "toast gone"}
          inert={!notice}
          onPointerEnter={() => setHeld(true)}
          onPointerLeave={() => setHeld(false)}
          onFocus={() => setHeld(true)}
          onBlur={() => setHeld(false)}
        >
          <span>{shown.message}</span>
          {shown.undo && (
            <button
              type="button"
              aria-keyshortcuts="Control+Z Meta+Z"
              onClick={() => void undo()}
            >
              Undo
            </button>
          )}
          {shown.error && (
            <button type="button" aria-label="Close message" onClick={close}>
              <Icon html={I.x} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function LibraryProvider({
  children,
  edit,
  onFailure,
  apps,
  viewer,
  setViewer,
  covered,
  busy,
  keepLinks,
}: {
  apps: Record<string, CatalogApp>;
  children: ReactNode;
  edit: (id: string) => void;
  onFailure: (id: string, text: string) => boolean;
  viewer?: string;
  setViewer: (id?: string) => void;
  // Another screen, such as Settings, is over the open app.
  covered: boolean;
  busy: (id: string) => boolean;
  // Remembers which chats are about an app. Returns how to link them again.
  keepLinks: (id: string) => () => Promise<void>;
}) {
  const [active, setActive] = useState<Record<string, boolean>>({});
  const running = useMemo(() => {
    const statuses = { ...active };
    for (const app of Object.values(apps))
      if (app.kind === "site") statuses[appKey(app)] = app.enabled;
    return statuses;
  }, [active, apps]);
  const stage = useRef<HTMLDivElement>(null);
  const [approval, setApproval] = useState<Approval>();
  const pending = useRef<{
    request: Approval;
    resolve: (allow: boolean) => void;
  } | null>(null);
  const inFlight = useRef(new Set<string>());
  const [notice, setNotice] = useState<Notice>();
  const report = useCallback(
    (e: unknown) =>
      setNotice({
        message: e instanceof Error ? e.message : String(e),
        error: true,
      }),
    [],
  );
  const tell = useCallback(
    (message: string, undo?: () => unknown) => setNotice({ message, undo }),
    [],
  );
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++revision.current;
    const next = await command<Pick<Inventory, "running">>("status", {
      summary: true,
    });
    if (id === revision.current) setActive(next.running);
  }, []);
  function answer(request: Approval, allow: boolean) {
    // Chrome can answer a permission prompt after the user cancelled our dialog.
    if (pending.current?.request !== request) return;
    pending.current.resolve(allow);
    pending.current = null;
    setApproval(undefined);
  }
  async function run(id: string, show = true, reloading = false) {
    if (inFlight.current.has(id) || pending.current) return false;
    if (hasFrame(id)) {
      if (show) setViewer(id);
      return true;
    }
    inFlight.current.add(id);
    try {
      const app = apps[id];
      if (app?.kind === "site") {
        await saveApp(
          { id: app.id, enabled: true },
          { expectedUpdatedAt: app.updatedAt },
        );
        return true;
      }
      let result = await command<RunResult>("run", {
        id,
        updatedAt: reloading ? undefined : app?.updatedAt,
      });
      if (result.needsApproval) {
        // Another run can request a permission while this command is in flight.
        if (!show || pending.current) return false;
        const all = await integrations();
        if (pending.current) return false;
        const used = new Set(
          result.needsApproval.map((c) => /^api:([^:]+):/.exec(c)?.[1] ?? ""),
        );
        const request = {
          id,
          name: apps[id]?.name || result.name || "This app",
          capabilities: result.needsApproval,
          updatedAt: result.updatedAt,
        };
        const allowed = await new Promise<boolean>((resolve) => {
          const review = {
            ...request,
            about: describeAccess(request.capabilities, all, result.sites),
            services: Object.values(all).filter((s) => used.has(s.id)),
          };
          pending.current = { request: review, resolve };
          setApproval(review);
        });
        if (!allowed) return false;
        await command("approve", request);
        result = await command<RunResult>("run", {
          id,
          updatedAt: request.updatedAt,
        });
        if (result.needsApproval)
          throw new Error("The app changed. Review its permissions again.");
      }
      if (result.surface === "panel") {
        const frame = openFrame(stage.current!, id, result.token, result.tool);
        frame.dataset.tool = id;
        frame.hidden = !show;
        if (show) setViewer(id);
      } else if (result.surface === "page" && !result.tabs)
        tell("On. Open or reload a matching website.");
      else if (result.surface === "background")
        tell("Running in the background.");
      return true;
    } catch (e) {
      report(e);
      return false;
    } finally {
      inFlight.current.delete(id);
      void refresh().catch(report);
    }
  }
  async function stop(id: string) {
    try {
      const app = apps[id];
      if (app?.kind === "site") {
        await saveApp(
          { id: app.id, enabled: false },
          { expectedUpdatedAt: app.updatedAt },
        );
        return true;
      }
      await command("stop", { id });
      closeFrame(id);
      await refresh();
      return true;
    } catch (e) {
      report(e);
      return false;
    }
  }
  // What a deleted app leaves on disk goes when its Undo does.
  const expiry = useRef(new WeakMap<() => unknown, () => void>());
  useEffect(() => {
    const undo = notice?.undo;
    return () => {
      if (undo) expiry.current.get(undo)?.();
    };
  }, [notice]);
  async function remove(app: CatalogApp) {
    const key = appKey(app);
    const relink = keepLinks(key);
    const open = hasFrame(key);
    const undo = async () => {
      expiry.current.delete(undo);
      await putBack();
      await relink();
      if (open) await latest.current.run(key, false, true);
    };
    let putBack: () => Promise<void>;
    if (app.kind === "site") {
      const deleted = await deleteApp(app.id, app.updatedAt);
      putBack = () => putBackApp(deleted);
    } else {
      const removed = await removeTool(app);
      putBack = removed.putBack;
      expiry.current.set(undo, removed.expire);
    }
    tell("App deleted", undo);
  }
  const latest = useRef({ run, viewer, setViewer, onFailure });
  latest.current = { run, viewer, setViewer, onFailure };
  useEffect(() => {
    void refresh().catch(report);
    const receive = (m: any) => {
      if (m?.to !== "panel") return;
      if (m.type === "stopped") {
        closeFrame(m.id);
        const { run, viewer, setViewer } = latest.current;
        if (viewer === m.id) {
          const close = () =>
            latest.current.viewer === m.id && setViewer(undefined);
          if (m.updated)
            void run(m.id, true, true).then((open) => open || close());
          else close();
        }
      }
      if (m.type === "reloaded" && hasFrame(m.id)) {
        closeFrame(m.id);
        void latest.current.run(m.id, latest.current.viewer === m.id, true);
      }
      if (["changed", "stopped", "reloaded"].includes(m.type))
        void refresh().catch(report);
      if (
        m.type === "log" &&
        m.entry.level === "error" &&
        !latest.current.onFailure(m.entry.id, m.entry.message)
      )
        report(m.entry.message);
    };
    browser.runtime.onMessage.addListener(receive);
    return () => browser.runtime.onMessage.removeListener(receive);
  }, [refresh, report]);
  const lastViewer = useRef(viewer);
  if (viewer) lastViewer.current = viewer;
  useEffect(() => {
    if (!viewer) return;
    for (const frame of stage.current!.querySelectorAll("iframe"))
      frame.hidden = frame.dataset.tool !== viewer;
  }, [viewer]);
  useEffect(() => {
    if (!viewer) return;
    const opener = document.activeElement as HTMLElement | null;
    const { setViewer } = latest.current;
    document
      .querySelector<HTMLElement>('#viewer [title="Close viewer"]')
      ?.focus({ preventScroll: true });
    const escape = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        !(e.target as Element).closest?.("#view") &&
        !document.querySelector(":popover-open, dialog[open]")
      )
        setViewer(undefined);
    };
    addEventListener("keydown", escape);
    return () => {
      removeEventListener("keydown", escape);
      opener?.focus({ preventScroll: true });
    };
  }, [viewer]);
  return (
    <Library.Provider
      value={{ apps, running, viewer, run, stop, edit, remove, report, tell }}
    >
      {children}
      <section
        id="viewer"
        aria-label={apps[lastViewer.current ?? ""]?.name}
        data-docked={!!viewer && !covered}
        hidden={!viewer || covered}
        inert={!viewer || covered}
        aria-hidden={!viewer || covered}
      >
        <Head
          title={apps[lastViewer.current ?? ""]?.name}
          left={
            <BackButton
              title="Close viewer"
              onClick={() => setViewer(undefined)}
            />
          }
        >
          {viewer && apps[viewer] && (
            <AppUndo app={apps[viewer]} busy={busy(viewer)} />
          )}
        </Head>
        <div id="stage" ref={stage} />
      </section>
      {approval && (
        <PermissionDialog
          approval={approval}
          app={apps[approval.id]}
          answer={(allow) => answer(approval, allow)}
        />
      )}
      <Toast notice={notice} close={() => setNotice(undefined)} report={report} />
    </Library.Provider>
  );
}

// This module also runs in the standalone component gallery. Load the packaged
// copy to preserve its relative preview and stylesheet URLs.
type Block = HTMLElement & {
  stop: () => void;
  html: () => string;
  setRunning: (on: boolean) => void;
};
type BlockModule = {
  toolBlock: (opts: object) => Block;
  writingBlock: (
    skin: string,
  ) => HTMLElement & { update: (text: string) => void };
};
async function blocks() {
  await loadToolUI();
  return import(
    /* @vite-ignore */ new URL("./ui/block.js", location.href).href
  ) as Promise<BlockModule>;
}
export function ToolPreview({ id, skin }: { id: string; skin: string }) {
  const { apps, running, run, stop, report } = useLibrary();
  const tool = apps[id]?.kind === "html" ? apps[id] : undefined,
    ref = useRef<HTMLDivElement>(null);
  const block = useRef<{ id: string; skin: string; el: Block } | null>(null);
  const latest = useRef({ run, stop });
  latest.current = { run, stop };
  useEffect(() => {
    const node = ref.current;
    const current = block.current;
    // Keep Customize open when this preview saved its own theme.
    if (
      tool &&
      current?.id === id &&
      current.skin === skin &&
      current.el.html() === tool.html
    )
      return;
    current?.el.stop();
    block.current = null;
    if (!tool || !node) return;
    let cancelled = false;
    void blocks()
      .then(({ toolBlock }) => {
        if (cancelled) return;
        const panel = tool.surface === "panel";
        let updatedAt = tool.updatedAt;
        const el = toolBlock({
          html: tool.html,
          skin,
          runLabel: panel ? "Open" : "Run",
          running: !panel && !!running[id],
          previewHeight: "var(--preview-height)",
          onRun: async () => (await latest.current.run(id)) && !panel,
          onStop: () => latest.current.stop(id),
          onTheme: async (_: unknown, html: string) => {
            try {
              const result = await command<{ updatedAt: number }>("save", {
                id,
                html,
                updatedAt,
              });
              updatedAt = result.updatedAt;
            } catch (error) {
              report(error);
            }
          },
        });
        node.append(el);
        block.current = { id, skin, el };
      })
      .catch(report);
    return () => {
      cancelled = true;
    };
  }, [tool?.html, id, skin]);
  useEffect(
    () => () => {
      block.current?.el.stop();
      block.current = null;
    },
    [],
  );
  useEffect(
    () =>
      block.current?.el.setRunning(tool?.surface !== "panel" && !!running[id]),
    [running, id, tool],
  );
  return tool ? (
    <div
      className="tool-preview"
      data-frame={previewable(tool.html)}
      ref={ref}
    />
  ) : (
    <p className="note">App unavailable</p>
  );
}
export function Writing({ text, skin }: { text: string; skin: string }) {
  const { report } = useLibrary();
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(text);
  latest.current = text;
  const block = useRef<ReturnType<BlockModule["writingBlock"]> | null>(null);
  useEffect(() => {
    const node = ref.current!;
    let cancelled = false;
    void blocks()
      .then(({ writingBlock }) => {
        if (cancelled) return;
        const el = writingBlock(skin);
        node.append(el);
        block.current = el;
        el.update(latest.current);
      })
      .catch(report);
    return () => {
      cancelled = true;
      block.current?.remove();
    };
  }, [skin]);
  useEffect(() => block.current?.update(text), [text]);
  return <div ref={ref} />;
}
