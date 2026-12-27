import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { siteKey, type CatalogApp } from "../../shared/catalog";
import { checkSdkApp } from "./tool-store";
import type { App } from "../../shared/apps";
import {
  describeEvidence,
  healthKey,
  type Health,
  type Report,
} from "../../shared/feature-checks";
import type { State } from "./state";
import { I } from "../../extension/kit.js";
import { Note } from "./Blank";
import { Icon } from "./Chat";
import { checked, fixError, needsRepair, problem } from "./app-state";
import { useLibrary } from "./library";
import {
  decision,
  incident,
  preferenceKey,
  repair,
  setPreference,
  type Preference,
} from "./repair";
import "./health.css";

type Item = { app: App; report?: Report; pref: Preference };
type Choice = "yes" | "no";
type HealthState = {
  items: Item[];
  tabId?: number;
  ready: boolean;
  busy: boolean;
  blocked?: string;
  // The app key of the chat on screen, and of the draft when there is no chat yet.
  editing?: string;
  drafting?: string;
  working?: string;
  notice?: { appId: string; message: string; tone: "ok" | "warn" | "danger" };
  choose: (item: Item, choice: Choice) => void;
  clear: () => void;
  stop: () => void;
};
const Context = createContext<HealthState | null>(null);
export const useHealth = () => useContext(Context)!;

export function HealthProvider({
  children,
  apps,
  tabId,
  state,
  scripts,
}: {
  children: ReactNode;
  apps: App[];
  tabId?: number;
  state: State;
  scripts: boolean;
}) {
  const [snapshot, setSnapshot] = useState<{ tabId?: number; items: Item[] }>({
    items: [],
  });
  const [working, setWorking] = useState<string>();
  const [notice, setNotice] = useState<HealthState["notice"]>();
  const task = useRef<AbortController | null>(null);
  // A repair reloads the tab and uses the native host, so it waits for an
  // idle, connected native agent.
  const blocked = state.running.size
    ? "Available when the current reply finishes"
    : state.api
      ? "Choose Claude Code or Codex to fix this with AI"
      : state.status === "connecting"
        ? "Connecting to your AI…"
        : state.status !== "ready"
          ? "Reconnect your AI to fix this"
          : undefined;
  const ready = scripts && !blocked && !working;
  const editing = state.chats.find((c) => c.id === state.active)?.appKeys[0];
  const wasRunning = useRef(!!state.running.size);
  useEffect(() => {
    // The agent's reloads can fail checks mid-turn. Resample the page when
    // the turn ends so a deferred prompt reflects the page as it was left.
    if (wasRunning.current && !state.running.size && tabId && scripts)
      void browser.runtime
        .sendMessage({ to: "app-monitor", tabId })
        .catch(() => {});
    wasRunning.current = !!state.running.size;
  }, [state.running.size]);
  useEffect(() => {
    let rev = 0;
    const key = tabId && healthKey(tabId);
    const prefs = apps.map((a) => preferenceKey(a.id));
    const read = async () => {
      const id = ++rev;
      const stored = await browser.storage.local.get(prefs);
      const reports =
        key && scripts
          ? ((await browser.storage.session.get(key))[key] as Health)
          : undefined;
      if (id === rev)
        setSnapshot({
          tabId,
          items: apps.map((app) => {
            const report = reports?.[app.id];
            return {
              app,
              report:
                app.enabled && report?.updatedAt === app.updatedAt
                  ? report
                  : undefined,
              pref: (stored[preferenceKey(app.id)] ?? {}) as Preference,
            };
          }),
        });
    };
    const changed = (changes: Record<string, unknown>, area: string) => {
      if (
        (area === "session" && key && key in changes) ||
        (area === "local" && prefs.some((k) => k in changes))
      )
        void read();
    };
    browser.storage.onChanged.addListener(changed);
    void read();
    return () => {
      rev++;
      browser.storage.onChanged.removeListener(changed);
    };
  }, [apps, tabId, scripts]);

  const items = useMemo(
    () =>
      snapshot.tabId === tabId
        ? snapshot.items.filter((item) => apps.includes(item.app))
        : [],
    [snapshot, tabId, apps],
  );
  const stop = () => task.current?.abort();
  useEffect(
    () => stop,
    [tabId, state.running.size, state.provider, state.account, state.api, scripts],
  );
  useEffect(() => {
    setNotice(undefined);
  }, [tabId]);
  const launch = async ({ app, report }: Item, choice: Choice | "auto") => {
    if (!report || !tabId || task.current) return;
    const controller = new AbortController();
    task.current = controller;
    if (choice !== "no") setWorking(app.id);
    setNotice(undefined);
    try {
      if (choice === "no") {
        await setPreference(app, { dismissed: incident(report) });
        return;
      }
      await repair(
        app,
        report,
        tabId,
        state,
        choice === "auto",
        controller.signal,
      );
      setNotice({
        appId: app.id,
        message: "Fixed with AI",
        tone: "ok",
      });
    } catch (error) {
      setNotice({
        appId: app.id,
        ...(controller.signal.aborted
          ? { message: "Fix cancelled. The app did not change.", tone: "warn" }
          : { message: fixError(error as Error), tone: "danger" }),
      });
    } finally {
      task.current = null;
      setWorking(undefined);
    }
  };
  useEffect(() => {
    if (!ready || !tabId) return;
    const next = items.find(
      ({ app, report, pref }) =>
        app.id !== notice?.appId && report && decision(report, pref) === "auto",
    );
    if (next) void launch(next, "auto");
  }, [items, ready, notice, tabId]);
  return (
    <Context.Provider
      value={{
        items,
        tabId,
        ready,
        busy: !!state.running.size,
        blocked,
        editing,
        drafting: editing ? undefined : state.draftApp,
        working,
        notice,
        choose: launch,
        clear: () => setNotice(undefined),
        stop,
      }}
    >
      {children}
    </Context.Provider>
  );
}

// The app's report on the active tab, and whether AI is fixing it now.
export function useReport(app: { id: string }) {
  const { items, working } = useHealth();
  const item = items.find((i) => i.app.id === app.id);
  return { item, report: item?.report, fixing: working === app.id };
}

// The chat's own agent decides whether a failing check still matches what the
// user asked for. An unattended repair cannot know that and keeps the checks.
function fixRequest(app: App, report: Report) {
  const problems = report.results
    .filter((r) => r.status === "failed")
    .map((r) => {
      const name = app.features.find((f) => f.id === r.id)?.name ?? r.id;
      return `"${name}" (${r.id}): ${describeEvidence(r)}`;
    });
  if (report.runtimeError) problems.unshift("its JavaScript throws an error");
  return `"${app.name}" fails on this page: ${problems.join("; ")}. Decide whether each failing check still describes what I asked for. If it does, fix the app and keep the check. If my request changed or removed that behavior, update or remove the check in the same edit. Then verify the result.`;
}

// Outside the app's own chat and settings: a short note that leads to them.
function RepairLine({
  app,
  text,
  tone = "warn",
  label,
  open,
  dismiss,
}: {
  app: App;
  text: string;
  tone?: "ok" | "warn" | "danger";
  label?: string;
  open: () => void;
  dismiss: () => void;
}) {
  const { edit } = useLibrary();
  return (
    <div
      className="health-line"
      role={label ? "group" : undefined}
      aria-label={label}
    >
      <Note tone={tone}>
        <p title={`${app.name} · ${text}`}>
          <strong>{app.name}</strong>
          <span>{text}</span>
        </p>
        <button
          type="button"
          data-ui="button"
          data-size="small"
          aria-label={`Review ${app.name}`}
          onClick={() => {
            edit(siteKey(app.id));
            open();
          }}
        >
          Review
        </button>
        <Dismiss name={app.name} onClick={dismiss} />
      </Note>
    </div>
  );
}

const Dismiss = ({ name, onClick }: { name?: string; onClick: () => void }) => (
  <button
    type="button"
    className="ib"
    title="Dismiss"
    aria-label={name ? `Dismiss ${name}` : "Dismiss"}
    onClick={onClick}
  >
    <Icon html={I.x} />
  </button>
);

const sharing = "Shares app code and check results with your AI and reloads this tab";

function Notice() {
  const { notice, clear } = useHealth();
  return (
    <Note tone={notice!.tone}>
      <p>{notice!.message}</p>
      <Dismiss onClick={clear} />
    </Note>
  );
}

// In the app's settings: what is wrong and the one button that fixes it.
export function AppRepair({ app, children }: { app: App; children: ReactNode }) {
  const { ready, blocked, working, notice, choose, stop } = useHealth();
  const { item, report, fixing } = useReport(app);
  const failing = !fixing && needsRepair(report);
  return (
    <>
      {notice?.appId === app.id && <Notice />}
      {failing && <p>{problem(app, report!)}</p>}
      <div data-ui="row">
        {/* One element for both, so the focus stays when one turns into the other. */}
        {(fixing || failing) && (
          <button
            type="button"
            data-ui="button"
            data-variant={failing ? "primary" : undefined}
            aria-describedby={failing ? "fix-scope" : undefined}
            disabled={failing && !ready}
            onClick={() => (fixing ? stop() : choose(item!, "yes"))}
          >
            {fixing ? "Cancel" : "Fix with AI"}
          </button>
        )}
        {children}
      </div>
      {failing && (
        <small id="fix-scope">
          {blocked ?? (working ? "Available when the other app is fixed" : sharing)}
        </small>
      )}
    </>
  );
}

// In the chat: the whole question in the app's own chat, one line elsewhere.
export function RepairNotice({
  fix,
  openSettings,
}: {
  fix: (text: string) => void;
  openSettings: () => void;
}) {
  const {
    items,
    ready,
    busy,
    blocked,
    editing,
    drafting,
    working,
    notice,
    choose,
    clear,
    stop,
  } = useHealth();
  // Its chat or a draft of one has room for every choice.
  const full = (i: Item) => siteKey(i.app.id) === (editing ?? drafting);
  const told = notice && items.find((i) => i.app.id === notice.appId);
  if (told)
    return full(told) ? (
      <Notice />
    ) : (
      <RepairLine
        app={told.app}
        text={notice.message}
        tone={notice.tone}
        open={openSettings}
        dismiss={clear}
      />
    );
  if (working) {
    const current = items.find((item) => item.app.id === working);
    return current ? (
      <div className="health-line">
        <Note tone="waiting">
          <p title={current.app.name}>
            <span>Fixing {current.app.name} with AI…</span>
          </p>
          <button
            type="button"
            data-ui="button"
            data-size="small"
            onClick={stop}
          >
            Cancel
          </button>
        </Note>
      </div>
    ) : null;
  }
  // The chat asks after the reply, when its buttons can start.
  if (busy) return null;
  const failing = items.filter(
    (i) => i.report && decision(i.report, i.pref) === "ask",
  );
  // What this chat is about goes before other apps on the page.
  const item = failing.find(full) ?? failing[0];
  if (!item?.report) return null;
  const { app, report } = item;
  const label = app.name + " needs attention";
  if (!full(item))
    return (
      <RepairLine
        app={app}
        text={problem(app, report)}
        label={label}
        open={openSettings}
        dismiss={() => choose(item, "no")}
      />
    );
  // An existing chat has an agent that knows what was asked for. A draft of
  // one does not, so its fix is the same as in the settings.
  const own = siteKey(app.id) === editing;
  return (
    <div role="group" aria-label={label}>
      <Note tone="warn">
        <p>
          {problem(app, report)}
          {(blocked || !own) && <small>{blocked ?? sharing}</small>}
        </p>
        <button
          type="button"
          data-ui="button"
          data-size="small"
          disabled={!ready}
          onClick={() =>
            own ? fix(fixRequest(app, report)) : choose(item, "yes")
          }
        >
          Fix with AI
        </button>
        <Dismiss onClick={() => choose(item, "no")} />
      </Note>
    </div>
  );
}

export function RepairSettings({ app }: { app: App }) {
  const { working } = useHealth();
  const { item } = useReport(app);
  if (!item) return null;
  const mode = item.pref.mode ?? "ask";
  return (
    <label data-ui="item">
      <div>
        <b>If it stops working</b>
        {mode === "always" && (
          <small id="repair-scope">
            Shares app code and check results with your AI and reloads the
            active tab while this panel is open
          </small>
        )}
      </div>
      <select
        aria-label="If it stops working"
        aria-describedby={mode === "always" ? "repair-scope" : undefined}
        value={mode}
        disabled={!!working}
        onChange={(e) => {
          void setPreference(app, {
            mode: e.target.value as Preference["mode"],
            dismissed: "",
          });
        }}
      >
        <option value="ask">Ask me</option>
        <option value="always">Fix with AI</option>
        <option value="never">Do nothing</option>
      </select>
    </label>
  );
}

// Checks an app now, and says what the last check covered.
function useCheck(app: CatalogApp) {
  const { tabId, working } = useHealth();
  const { report } = useReport(app);
  const [told, setTold] = useState("");
  const [busy, setBusy] = useState(false);
  const last =
    app.kind === "html"
      ? ""
      : report
        ? checked(app, report)
        : "Not checked on this page";
  // What was told is over once the page gives another result.
  useEffect(() => setTold(""), [app.updatedAt, tabId, last]);
  async function run() {
    setBusy(true);
    setTold("");
    try {
      if (app.kind === "html") {
        setTold(await checkSdkApp(app));
        return;
      }
      const reports = (await browser.runtime.sendMessage({
        to: "app-monitor",
        tabId,
      })) as Health;
      const next = reports?.[app.id];
      if (next?.updatedAt !== app.updatedAt) throw new Error();
      setTold("Checked now: " + checked(app, next).replace(/^./, (c) => c.toLowerCase()));
    } catch (e) {
      setTold(
        app.kind === "html"
          ? (e as Error).message
          : "Open or reload a matching page to check this app",
      );
    } finally {
      setBusy(false);
    }
  }
  return {
    run,
    busy,
    disabled: (app.kind === "site" && !tabId) || busy || !!working,
    text: busy ? "Checking…" : told || last,
  };
}

// A row of the app's settings.
export function CheckRow({ app }: { app: CatalogApp }) {
  const { run, busy, disabled, text } = useCheck(app);
  return (
    <button
      type="button"
      data-ui="item"
      aria-label="Check now"
      aria-describedby="check-result"
      aria-busy={busy}
      disabled={disabled}
      onClick={() => void run()}
    >
      <div>
        <b>Check now</b>
        <small id="check-result" aria-live="polite">
          {text}
        </small>
      </div>
      <Icon html={I.retry} />
    </button>
  );
}

// In the code of a panel app, where the check is about that code.
export function CheckCode({ app }: { app: CatalogApp }) {
  const { run, disabled, text } = useCheck(app);
  return (
    <div data-ui="row">
      <button
        type="button"
        data-ui="button"
        data-size="small"
        data-variant="ghost"
        disabled={disabled}
        onClick={() => void run()}
      >
        Check code
      </button>
      <small aria-live="polite">{text}</small>
    </div>
  );
}
