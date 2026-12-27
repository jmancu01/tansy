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
import type { App, Feature } from "../../shared/apps";
import {
  describeEvidence,
  healthKey,
  type Health,
  type Report,
} from "../../shared/feature-checks";
import type { State } from "./state";
import { I } from "../../extension/kit.js";
import { Icon } from "./Chat";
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
type Choice = "yes" | "no" | "always";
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
  notice?: { appId: string; message: string };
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
    ? "Available when the current reply finishes."
    : state.api
      ? "Choose Claude Code or Codex to repair with AI."
      : state.status === "connecting"
        ? "Connecting to your AI…"
        : state.status !== "ready"
          ? "Reconnect your AI to repair."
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
      if (choice === "always") await setPreference(app, { mode: "always" });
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
        message: "Repair saved. Review the results or undo in Apps.",
      });
    } catch (error) {
      setNotice({
        appId: app.id,
        message: controller.signal.aborted
          ? "Repair cancelled."
          : (error as Error).message,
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

export function FeatureStatus({
  app,
  feature,
}: {
  app: App;
  feature: Feature;
}) {
  const report = useHealth().items.find(
    (item) => item.app.id === app.id,
  )?.report;
  const result = report?.results.find((r) => r.id === feature.id);
  if (!app.enabled) return null;
  return (
    <small className="feature-status" data-result={result?.status}>
      {result
        ? describeEvidence(result)
        : feature.check
          ? "Not checked on this page"
          : "No local check"}
    </small>
  );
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

// Outside the app's own chat and settings: one line that leads to them.
function RepairLine({
  app,
  text,
  label,
  open,
  dismiss,
}: {
  app: App;
  text: string;
  label?: string;
  open?: () => void;
  dismiss: () => void;
}) {
  const { edit } = useLibrary();
  return (
    <div
      className="health-line"
      role={label ? "group" : "status"}
      aria-label={label}
    >
      <span title={`${app.name} · ${text}`}>
        <strong>{app.name}</strong>
        <span>{text}</span>
      </span>
      <button
        type="button"
        data-ui="button"
        data-size="small"
        aria-label={`Review ${app.name}`}
        onClick={() => {
          edit(siteKey(app.id));
          open?.();
        }}
      >
        Review
      </button>
      <button
        type="button"
        className="ib"
        title="Dismiss"
        aria-label={`Dismiss ${app.name}`}
        onClick={dismiss}
      >
        <Icon html={I.x} />
      </button>
    </div>
  );
}

export function RepairNotice({
  app,
  fix,
  openSettings,
}: {
  app?: App;
  fix?: (text: string) => void;
  openSettings?: () => void;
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
  const relevant = app ? items.filter((item) => item.app.id === app.id) : items;
  const own = (i: Item) => !app && !!fix && siteKey(i.app.id) === editing;
  // Its settings, its chat or a draft of one have room for every choice.
  const full = (i: Item) =>
    !!app || siteKey(i.app.id) === (editing ?? drafting);
  const told = notice && relevant.find((i) => i.app.id === notice.appId);
  if (told && !full(told))
    return (
      <RepairLine
        app={told.app}
        text={notice.message}
        open={openSettings}
        dismiss={clear}
      />
    );
  if (told)
    return (
      <div className="health-note" role="status">
        {notice.message}{" "}
        <button type="button" className="link" onClick={clear}>
          Dismiss
        </button>
      </div>
    );
  if (working) {
    const current = relevant.find((item) => item.app.id === working);
    return current ? (
      <div
        className={full(current) ? "health-note" : "health-line"}
        role="status"
      >
        <span title={full(current) ? undefined : current.app.name}>
          <span>Repairing {current.app.name}…</span>
        </span>{" "}
        <button type="button" className="link" onClick={stop}>
          Cancel
        </button>
      </div>
    ) : null;
  }
  // The chat asks after the reply, when its buttons can start. The app's
  // settings keep showing the problem with the reason it has to wait.
  if (busy && !app) return null;
  const failing = relevant.filter(
    (i) =>
      i.report &&
      i.report.failures >= 3 &&
      (app || decision(i.report, i.pref) === "ask"),
  );
  // What this chat is about goes before other apps on the page.
  const item = failing.find(full) ?? failing[0];
  if (!item?.report) return null;
  const { report, pref } = item;
  const failed = report.results.filter((r) => r.status === "failed");
  const names = item.app.features
    .filter((f) => failed.some((r) => r.id === f.id))
    .map((f) => f.name);
  const problem = report.runtimeError ? "Script error" : names.join(", ");
  if (!full(item))
    return (
      <RepairLine
        app={item.app}
        text={report.runtimeError ? problem : "Failed: " + problem}
        label={`${item.app.name} needs attention`}
        open={openSettings}
        dismiss={() => choose(item, "no")}
      />
    );
  const title = (
    <strong>
      {item.app.name} · {problem}
    </strong>
  );
  if (own(item))
    return (
      <div className="health-note" role="group" aria-label="Repair options">
        {title}
        <p>
          Fails on this page. Ask the agent to fix the app, or to update the
          check if your request changed this behavior?
        </p>
        <div data-ui="row">
          <button
            type="button"
            data-ui="button"
            data-size="small"
            disabled={!ready}
            onClick={() => fix!(fixRequest(item.app, report))}
          >
            Fix it
          </button>
          <button
            type="button"
            data-ui="button"
            data-size="small"
            data-variant="ghost"
            onClick={() => choose(item, "no")}
          >
            No
          </button>
        </div>
        {blocked && <small>{blocked}</small>}
      </div>
    );
  const ask = decision(report, pref) === "ask";
  return (
    <div className="health-note" role="group" aria-label="Repair options">
      {title}
      <p>
        {ask ? "Repair with AI?" : "Needs attention."} This shares app code and
        check results and reloads this tab.
      </p>
      <div data-ui="row">
        <button
          type="button"
          data-ui="button"
          data-size="small"
          disabled={!ready}
          onClick={() => choose(item, "yes")}
        >
          {ask ? "Yes" : "Repair with AI"}
        </button>
        {ask && (
          <>
            <button
              type="button"
              data-ui="button"
              data-size="small"
              data-variant="ghost"
              onClick={() => choose(item, "no")}
            >
              No
            </button>
            <button
              type="button"
              data-ui="button"
              data-size="small"
              data-variant="ghost"
              disabled={!ready}
              onClick={() => choose(item, "always")}
            >
              Always for this app
            </button>
          </>
        )}
      </div>
      {blocked && <small>{blocked}</small>}
    </div>
  );
}

export function RepairSettings({ app }: { app: App }) {
  const { items, working } = useHealth();
  const item = items.find((i) => i.app.id === app.id);
  if (!item) return null;
  return (
    <>
      <RepairNotice app={app} />
      <label className="repair-setting">
        AI repairs
        <select
          aria-label="AI repairs"
          value={item.pref.mode ?? "ask"}
          disabled={!!working}
          onChange={(e) => {
            void setPreference(app, {
              mode: e.target.value as Preference["mode"],
              dismissed: "",
            });
          }}
        >
          <option value="ask">Ask me</option>
          <option value="always">Always for this app</option>
          <option value="never">Manual only</option>
        </select>
      </label>
      {item.pref.mode === "always" && (
        <p className="note">
          Automatic repairs share app code and check results with your AI and
          reload the active tab while the panel is open.
        </p>
      )}
    </>
  );
}

export function CheckNow({ app }: { app: CatalogApp }) {
  const { tabId, working } = useHealth();
  const [state, setState] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setState(""), [app.updatedAt, tabId]);
  if (
    app.kind === "site" &&
    (!app.enabled || (!app.js && !app.features.some((f) => f.check)))
  )
    return null;
  async function run() {
    setBusy(true);
    try {
      if (app.kind === "html") {
        setState(await checkSdkApp(app));
        return;
      }
      const reports = (await browser.runtime.sendMessage({
        to: "app-monitor",
        tabId,
      })) as Health;
      if (reports?.[app.id]?.updatedAt !== app.updatedAt) throw new Error();
      setState(reports[app.id]?.runtimeError ? "Script error" : "Checked now");
    } catch (e) {
      setState(
        app.kind === "html"
          ? (e as Error).message
          : "Open or reload a matching page to check this app.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div data-ui="row">
      <button
        type="button"
        data-ui="button"
        data-size="small"
        data-variant="ghost"
        disabled={(app.kind === "site" && !tabId) || busy || !!working}
        onClick={() => void run()}
      >
        {app.surface === "panel" ? "Check code" : "Check now"}
      </button>
      <small aria-live="polite">{state}</small>
    </div>
  );
}
