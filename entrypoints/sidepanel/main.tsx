import { IntegrationSetup } from "./integrations/Integrations";
import type { Integration } from "../../shared/integrations/types";
import { HOST_VERSION, IMAGES_VERSION } from "../../extension/host-version.js";
import type { Image } from "../../shared/protocol";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { subscribe, type Connection } from "../../shared/chat/client";
import {
  pageAddress,
  fingerprint,
  type Command,
  type Live,
  type Decision,
} from "../../shared/chat/protocol";
import {
  matchesUrl,
  syncScripts,
  userScriptsAvailable,
} from "../../shared/apps";
import type { Picked } from "../../shared/inspection";
import {
  initial,
  normalize,
  reducer,
  type State,
  type Selection,
  type Access,
  type Action,
  type Pending,
  builderOnly,
  selection,
  sameAccount,
  unfinished,
} from "./state";

import {
  tabKey,
  tabChoice,
  type TabChoice,
} from "../../shared/chat/navigation";
import { pageFromTab, type ToolContext } from "./tools";

import { Blank } from "./Blank";
import { ChatView, providerName, type ComposerDraft } from "./Chat";
import { Recents } from "./Recents";
import { AppsView } from "./Apps";
import { IdeasView } from "./Ideas";
import type { Reference } from "../../shared/chat/references";
import { AppPanel } from "./AppPanel";
import { copyText, getSettings, saveSettings } from "../../extension/connect.js";
import { nativeStatus, signIn } from "../../extension/ai.js";
import { type Approval } from "./builder";
import {
  SettingsView,
  applied,
  fromSettings,
  sameConnection,
  useAccounts,
  type Saved,
  type Settings,
  type Solve,
} from "./settings";
import { showPanel } from "./linked";
import { HealthProvider } from "./AppHealth";
import { LibraryProvider } from "./library";
import { readFrame } from "../../extension/frames.js";
import {
  appKey,
  catalogKey,
  isSiteKey,
  readCatalog,
  siteKey,
  type Catalog,
  type CatalogApp,
} from "../../shared/catalog";
import { ConsentDialog } from "./AppConsent";
import "../../extension/ui/ui.css";
import "../../extension/kit.css";
import "./panel.css";
import "../../extension/connect.css";
import "../../extension/panel.css";
import "./style.css";

// Opened from the keyboard: no movement (panel.css).
addEventListener(
  "keydown",
  () => document.documentElement.setAttribute("data-still", ""),
  true,
);
addEventListener(
  "pointerdown",
  () => document.documentElement.removeAttribute("data-still"),
  true,
);

type View =
  | { screen: "chat" }
  | { screen: "settings" }
  | {
      screen: "integration";
      start: string | Integration;
      from: "chat" | "settings";
    }
  | { screen: "apps" }
  // What an app opened from a link offers to add.
  | { screen: "ideas"; share: string; from: "chat" | "apps" };

function locationFor(tab?: Parameters<typeof pageFromTab>[0]) {
  const page = pageFromTab(tab);
  const tabId = tab?.id;
  const host = page?.host ?? "";
  const standalone = tab?.url === browser.runtime.getURL("/sidepanel.html");
  return { tabId, host, page, standalone };
}

type Location = ReturnType<typeof locationFor>;

function draftKey(location: Location, key?: string, chatId?: string) {
  const scope = chatId ? "chat:" + chatId : "app:" + (key ?? "");
  return `draft:${location.tabId}:${location.host}:${scope}`;
}

function Root({
  saved,
  windowId,
  initialLocation,
  preferences,
  initialApps,
}: {
  initialApps: CatalogApp[];
  saved: State;
  windowId: number;
  initialLocation: Location;
  preferences: Settings;
}) {
  const [settings, setSettings] = useState(preferences);
  const sources = useAccounts();
  // Loaded with the panel, so the model button and menu are right before anyone opens them.
  useEffect(() => void sources.refresh(), []);
  const [prefill, setPrefill] = useState("");

  const [location, setLocation] = useState(initialLocation);
  const locationRef = useRef(location);
  const { page } = location;
  const [connectors, setConnectors] = useState<string[]>([]);
  const [attachment, setAttachment] = useState(true);
  const [state, setState] = useState(saved);
  const current = useRef(saved);
  // A session event and completion can arrive in the same React batch.
  function dispatch(action: Action & { chatId?: string }) {
    current.current = reducer(current.current, action);
    if (action.type === "provider" && !current.current.active) {
      const { draftApp, access } = current.current;
      remember(locationRef.current, { key: draftApp, access });
    }
    setState(current.current);
  }
  const busy = !!state.active && state.running.has(state.active);
  const drafts = useRef(new Map<string, ComposerDraft>());
  // Counts the chats shown, to tell whether the person moved on.
  const visits = useRef(0);
  // The chats of each app that Undo brought back.
  const links = useRef(new Map<string, Record<string, string[]>>());
  const composerKey = draftKey(location, state.draftApp, state.active);
  // An open app brings its own chat. Closing it returns to the tab's chat, so
  // that one is not replaced meanwhile.
  const [viewer, setViewer] = useState<string>();
  const viewerRef = useRef(viewer);
  const detour = useRef(false);
  const cameFrom = useRef<View["screen"]>("chat");
  const [talking, setTalking] = useState(false);
  function remember(where: Location, choice: Omit<TabChoice, "host">) {
    if (where.tabId === undefined || detour.current) return;
    void browser.storage.session
      .set({
        [tabKey(where.tabId)]: { host: where.host, ...choice },
      })
      .catch(() => setStorageError(true));
  }
  const [view, setView] = useState<View>(() =>
    history.state?.install ? { screen: "apps" } : { screen: "chat" },
  );
  const [details, setDetails] = useState(false);
  const [records, setRecords] = useState(initialApps);
  const apps = useMemo(
    () => Object.fromEntries(records.map((app) => [appKey(app), app])),
    [records],
  );
  const sites = useMemo(
    () => records.filter((a) => a.kind === "site"),
    [records],
  );
  const [scripts, setScripts] = useState(userScriptsAvailable);
  const [storageError, setStorageError] = useState(false);
  const appsRef = useRef(apps);
  appsRef.current = apps;

  const probe = useRef<AbortController | null>(null);
  function connect(quiet = false) {
    if (quiet && probe.current && !probe.current.signal.aborted) return;
    probe.current?.abort();
    const controller = new AbortController();
    probe.current = controller;
    if (!quiet) dispatch({ type: "connecting" });
    const { provider, account } = current.current;
    void nativeStatus(provider, account, controller.signal).then(
      (event) => {
        if (controller.signal.aborted) return;
        probe.current = null;
        dispatch(event as Action);
      },
      (error) => {
        if (controller.signal.aborted) return;
        probe.current = null;
        dispatch({
          type: "offline",
          message: error.timeout
            ? `${providerName[provider]} isn’t responding.`
            : undefined,
          // Setup installs what is missing. A slow answer only needs another try.
          fix: error.timeout ? undefined : "setup",
        });
      },
    );
  }
  useEffect(() => {
    if (!state.api) connect();
    return () => probe.current?.abort();
  }, [state.provider, state.account ?? state.provider, state.api]);

  // The fix happens in another tab or in Terminal. Look again on the way back.
  const offline = !state.api && state.status === "offline";
  // It still answers, but without what this version of Tansy added to it.
  const outdated =
    !state.api && state.status === "ready" && (state.host ?? 0) < HOST_VERSION;
  useEffect(() => {
    if (!offline && !outdated) return;
    const check = () => {
      if (!document.hidden) connect(true);
    };
    addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    browser.tabs.onActivated.addListener(check);
    return () => {
      removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
      browser.tabs.onActivated.removeListener(check);
    };
  }, [offline, outdated]);

  const [signingIn, setSigningIn] = useState<{
    account: Selection;
    stop: AbortController;
  }>();
  async function login() {
    const account = selection(current.current);
    const stop = new AbortController();
    signingIn?.stop.abort();
    setSigningIn({ account, stop });
    const here = () =>
      !stop.signal.aborted && sameAccount(current.current, account);
    try {
      await signIn(
        settings,
        account.provider,
        account.account ?? account.provider,
        stop.signal,
      );
      void sources.refresh();
      if (here() && current.current.status !== "ready") connect();
    } catch (error) {
      const { message, offline } = error as Error & { offline?: boolean };
      if (here())
        dispatch({
          type: "offline",
          message: offline ? undefined : message,
          fix: offline ? "setup" : "signin",
        });
    } finally {
      setSigningIn((now) => (now?.stop === stop ? undefined : now));
    }
  }
  const setUp = () =>
    void browser.tabs.create({ url: "welcome.html#connect-" + state.provider });
  function solve(): Solve | undefined {
    if (!offline) return;
    const { provider, fix } = state;
    const title = (state.error ?? providerName[provider] + " isn’t connected").replace(/\.$/, "");
    if (signingIn && sameAccount(signingIn.account, state))
      return {
        title: `Finish signing in to ${providerName[provider]}`,
        hint: "Waiting for your browser…",
        label: "Cancel",
        waiting: true,
        run: () => signingIn.stop.abort(),
      };
    if (fix === "signin")
      return {
        title,
        hint: "Sign in to start chatting.",
        label: "Sign in",
        run: () => void login(),
      };
    if (fix === "setup")
      return {
        title,
        hint: "Finish setup to start chatting.",
        label: "Open setup",
        run: setUp,
      };
    return {
      title,
      hint: "Reconnect to start chatting.",
      label: "Reconnect",
      run: () => connect(),
    };
  }

  function choose(choice: Selection, next: Settings = settings) {
    // Account changes from Settings start a draft, leaving the running chat alone.
    if (busy || state.chats.find((c) => c.id === state.active)?.queue?.length)
      openChat(undefined, viewerRef.current);
    const updated = applied(next, choice);
    if (choice.api && !current.current.api)
      updated.lastNative = selection(current.current);
    if (
      !choice.api &&
      sameAccount(current.current, choice) &&
      current.current.status === "offline"
    )
      connect();
    if (!sameAccount(current.current, choice)) setConnectors([]);
    dispatch({ type: "provider", ...choice });
    setSettings(updated);
    void saveSettings(updated).catch(() => setStorageError(true));
    return updated;
  }
  const sameChoice = (a: Selection, b: Selection) =>
    sameAccount(a, b) && a.model === b.model;
  // The account an Undo has just put back. The chat is already where it was.
  const restored = useRef<Selection>(undefined);
  // Removes a saved connection and goes back to the last account used. What it
  // returns puts back only what nothing newer has replaced.
  function disconnect(fields: readonly Saved[]) {
    const before = settings;
    const was = current.current;
    const place = locationRef.current;
    const rest = { ...before };
    for (const field of fields) delete rest[field];
    const left = fromSettings(
      choose(before.lastNative ?? { provider: "claude" }, rest),
    );
    const after = current.current;
    return async () => {
      const now = (await getSettings()) as Settings;
      if (fields.some((field) => now[field] !== undefined))
        throw new Error("Not restored. A newer connection is already saved.");
      const next = { ...now };
      const put = <K extends keyof Settings>(key: K) => {
        if (before[key] === undefined) delete next[key];
        else next[key] = before[key];
      };
      fields.forEach(put);
      const unchanged = sameChoice(fromSettings(now), left);
      if (unchanged) {
        (["provider", "account", "model", "native"] as const).forEach(put);
        restored.current = fromSettings(next);
      }
      try {
        await saveSettings(next);
      } catch (error) {
        restored.current = undefined;
        throw error;
      }
      setSettings(next);
      const s = current.current;
      // A chat opened or started since then keeps its account.
      if (
        !unchanged ||
        s.active ||
        after.active ||
        s.draftApp !== after.draftApp ||
        !sameChoice(s, after)
      )
        return;
      dispatch({ type: "provider", ...selection(was) });
      const { tabId, host } = locationRef.current;
      if (
        place.tabId !== tabId ||
        place.host !== host ||
        !s.chats.some((c) => c.id === was.active)
      )
        return;
      showChat(place, was.active, was.draftApp, was.access);
      remember(place, { id: was.active, access: was.access });
    };
  }
  useEffect(() => {
    let live = true;
    const handoff = async () => {
      const {
        openApps,
        openIdeas,
        openSettings,
        editApp,
        firstPrompt,
        firstMode,
        handoffWindow,
      } = await browser.storage.session.get([
        "editApp",
        "openApps",
        "openIdeas",
        "openSettings",
        "firstPrompt",
        "firstMode",
        "handoffWindow",
      ]);
      if (handoffWindow !== undefined && handoffWindow !== windowId) return;
      if (!live) return;
      // Another screen, which leaves a running chat alone.
      if (typeof openIdeas === "string") {
        await browser.storage.session.remove(["openIdeas", "handoffWindow"]);
        setView((view) => ({
          screen: "ideas",
          share: openIdeas,
          from:
            view.screen === "ideas"
              ? view.from
              : view.screen === "apps"
                ? "apps"
                : "chat",
        }));
        return;
      }
      if (current.current.running.has(current.current.active ?? "")) return;
      if (openApps) setView({ screen: "apps" });
      else if (openSettings) setView({ screen: "settings" });
      else if (typeof editApp === "string") openChat(undefined, editApp);
      else if (typeof firstPrompt === "string") {
        const prefs = await getSettings();
        if (!live || current.current.running.has(current.current.active ?? ""))
          return;
        if (prefs.provider)
          dispatch({ type: "provider", ...fromSettings(prefs) });
        openChat(
          undefined,
          undefined,
          firstMode === "tool" ? "restricted" : "full",
        );
        setPrefill(firstPrompt);
      } else return;
      await browser.storage.session.remove([
        "editApp",
        "openApps",
        "firstPrompt",
        "firstMode",
        "openSettings",
        "handoffWindow",
      ]);
    };
    const changed = (
      changes: Record<string, { newValue?: unknown; oldValue?: unknown }>,
      area: string,
    ) => {
      if (
        area === "session" &&
        (changes.firstPrompt?.newValue !== undefined ||
          changes.editApp?.newValue ||
          changes.openSettings?.newValue ||
          changes.openIdeas?.newValue ||
          changes.openApps?.newValue)
      )
        void handoff();
      if (area === "local" && changes.settings) {
        const prefs = (changes.settings.newValue ?? {}) as Settings;
        setSettings(prefs);
        const before = fromSettings(
          (changes.settings.oldValue ?? {}) as Settings,
        );
        const after = fromSettings(prefs);
        const own = restored.current && sameChoice(restored.current, after);
        if (own) restored.current = undefined;
        if (
          !own &&
          !current.current.running.has(current.current.active ?? "") &&
          prefs.provider &&
          (!sameAccount(before, after) || before.model !== after.model)
        ) {
          if (!sameAccount(current.current, after)) setConnectors([]);
          dispatch({ type: "provider", ...after });
        }
      }
    };
    browser.storage.onChanged.addListener(changed);
    void handoff();
    return () => {
      live = false;
      browser.storage.onChanged.removeListener(changed);
    };
  }, [busy]);

  useEffect(() => {
    let live = true;
    let changedDuringMount = false;
    function update(next: CatalogApp[]) {
      const keys = new Set(next.map(appKey));
      for (const previous of Object.keys(appsRef.current)) {
        if (!keys.has(previous)) dispatch({ type: "unlink", key: previous });
      }
      setRecords(next);
    }
    const changed = (
      changes: Record<string, { newValue?: unknown }>,
      area: string,
    ) => {
      if (area !== "local" || !(catalogKey in changes)) return;
      changedDuringMount = true;
      const catalog = changes[catalogKey]?.newValue as Catalog | undefined;
      if (catalog && catalog.version !== 1) return setStorageError(true);
      update(catalog?.apps ?? []);
    };
    browser.storage.onChanged.addListener(changed);
    // Cover changes between the initial load and subscribing.
    void readCatalog()
      .then((next) => {
        if (live && !changedDuringMount) update(next);
      })
      .catch(() => setStorageError(true));
    return () => {
      live = false;
      browser.storage.onChanged.removeListener(changed);
    };
  }, []);

  // Chrome can leave the namespace present after a user revokes access.
  useEffect(() => {
    let live = true;
    const check = async () => {
      try {
        await browser.userScripts.getScripts();
        if (live) setScripts(true);
      } catch {
        if (live) setScripts(false);
      }
    };
    void check();
    if (scripts) {
      void browser.runtime
        .sendMessage({ type: "resumePages" })
        .catch(console.warn);
      void syncScripts().catch((e) =>
        dispatch({ type: "notice", message: e.message }),
      );
    }
    const timer = setInterval(check, 1500);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [scripts]);

  const [chatConnection, setChatConnection] =
    useState<Connection>("connecting");
  const client = useRef<ReturnType<typeof subscribe> | undefined>(undefined);
  const [progress, setProgress] = useState(new Map<string, Live>());
  const live = progress.get(state.active ?? "");
  const question = live?.questions[0];
  useEffect(() => {
    let mounted = false;
    const connection = subscribe((message) => {
      if (message.type === "change") return dispatch(message.action);
      if (message.type === "storage") return setStorageError(message.failed);
      if (message.type === "live") {
        setProgress((previous) => {
          const next = new Map(previous);
          if (message.live) next.set(message.id, message.live);
          else next.delete(message.id);
          return next;
        });
        return;
      }
      const s = current.current;
      const chats = new Map(s.chats.map((c) => [c.id, c]));
      for (const chat of message.changed) chats.set(chat.id, chat);
      const next = message.order.flatMap((id) => chats.get(id) ?? []);
      const running = new Map(
        message.live.map(([id, job]) => [id, job.target]),
      );
      const active =
        s.active && message.order.includes(s.active) ? s.active : undefined;
      current.current = { ...s, chats: next, active, running };
      if (!mounted && message.initial && locationRef.current.standalone) {
        mounted = true;
        const waiting = message.live.find(
          ([, job]) => job.questions.length || job.approvals.length,
        );
        const id = active ?? waiting?.[0] ?? next[0]?.id;
        if (id && id !== active)
          current.current = reducer(current.current, { type: "open", id });
      }
      setState(current.current);
      setProgress(new Map(message.live));
      setStorageError(message.failed);
    }, setChatConnection);
    client.current = connection;
    return () => {
      client.current = undefined;
      connection.close();
    };
  }, []);
  async function request(command: Command) {
    if (!client.current) throw new Error("The chat service is disconnected.");
    return client.current.send(command);
  }
  function control(command: Command) {
    void request(command).catch((error) =>
      dispatch({ type: "notice", message: error.message }),
    );
  }
  function respond(question: string, decision: Decision) {
    if (state.active && live)
      control({
        type: "answer",
        id: state.active,
        turn: live.turn,
        question,
        decision,
      });
  }
  // A question for the user must not wait behind a folded conversation.
  const asked = !!live?.approvals.length;
  useEffect(() => {
    if (asked) setTalking(true);
  }, [asked]);
  function answer(call: Approval, decision: Decision) {
    respond(call.id, decision);
  }
  function stop() {
    if (state.active && live)
      control({ type: "stop", id: state.active, turn: live.turn });
  }

  // An older setup on this computer would drop the images.
  function takes(images: Image[]) {
    const { api, host = 0 } = current.current;
    if (!images.length || api || host >= IMAGES_VERSION) return true;
    dispatch({
      type: "notice",
      message:
        "Tansy’s setup on this computer is too old to send images. Open Setup and permissions in Settings.",
    });
    return false;
  }
  const sending = useRef(new Set<string>());
  async function send(
    text: string,
    picks: Picked[] = [],
    retry = false,
    images: Image[] = [],
    removal?: ToolContext["removal"],
    immediate = false,
    references?: Pending["references"],
  ) {
    const s = current.current;
    const id = removal ? undefined : s.active;
    const lock = id ?? composerKey;
    if (
      sending.current.has(lock) ||
      s.status !== "ready" ||
      chatConnection !== "ready"
    )
      return false;
    if (!takes(images)) return false;
    const enqueue =
      !!id &&
      (s.running.has(id) ||
        (!retry && !!s.chats.find((c) => c.id === id)?.queue?.length));
    if (enqueue && retry) return false;
    sending.current.add(lock);
    try {
      const restricted = s.access === "restricted" && !removal;
      const optionalPage = restricted || (s.api === "cloud" && !removal);
      const share = !optionalPage || (attachment && !!page && scripts);
      const [tab] = share
        ? await browser.tabs.query({ active: true, windowId })
        : [];
      const stamp = tab ? await fingerprint(tab.url) : undefined;
      const now = current.current;
      if (
        locationRef.current.tabId !== location.tabId ||
        locationRef.current.host !== location.host ||
        s.active !== now.active ||
        s.draftApp !== now.draftApp ||
        !sameAccount(s, now) ||
        s.access !== now.access
      )
        return false;
      const target =
        tab?.id === undefined
          ? undefined
          : { tabId: tab.id, url: pageAddress(tab.url), fingerprint: stamp };
      if (
        share &&
        (!target ||
          target.tabId !== location.tabId ||
          locationFor(tab).host !== location.host ||
          ((optionalPage || picks.length) &&
            (target.tabId !== page?.tabId || target.url !== page?.url)))
      )
        throw new Error(
          "The active tab changed. Check the page and try again.",
        );
      if (removal) {
        const app = appsRef.current[siteKey(removal.appId)];
        if (app?.kind !== "site" || !matchesUrl(app.matches, tab?.url))
          throw new Error("Open a matching page to test this change.");
        openChat(undefined, siteKey(removal.appId), "full");
      }
      const open = viewerRef.current;
      const screen =
        open && (!optionalPage || attachment) ? await readFrame(open) : "";
      const item: Pending = {
        id: crypto.randomUUID(),
        text,
        references,
        ...(screen ? { screen } : {}),
        picks: share ? picks : [],
        images,
        connectors: restricted ? connectors : [],
        target,
      };
      setPrefill("");
      const owner = id ?? crypto.randomUUID();
      const selected = current.current;
      await request({
        type: "send",
        id: owner,
        item,
        windowId,
        retry,
        removal,
        immediate: immediate && enqueue,
        queuedBehind: id && enqueue ? progress.get(id)?.turn : undefined,
        model: selected.model,
        draft: id
          ? undefined
          : {
              ...selection(selected),
              access: selected.access,
              key: selected.draftApp,
            },
      });
      if (!id) {
        drafts.current.delete(draftKey(location, selected.draftApp));
        remember(location, { id: owner });
      }
      if (
        !id &&
        locationRef.current.tabId === location.tabId &&
        locationRef.current.host === location.host &&
        !current.current.active &&
        current.current.draftApp === selected.draftApp
      )
        dispatch({ type: "open", id: owner });
      return true;
    } catch (error) {
      if (removal) throw error;
      dispatch({ type: "notice", message: (error as Error).message });
      return false;
    } finally {
      sending.current.delete(lock);
    }
  }

  function openChat(
    id?: string,
    key?: string,
    access: Access = builderOnly(current.current) && !(key && isSiteKey(key))
      ? "restricted"
      : "full",
  ) {
    const open = viewerRef.current;
    const about = current.current.chats.find((c) => c.id === id)?.appKeys;
    if (open && key !== open && !about?.includes(open)) {
      viewerRef.current = undefined;
      setViewer(undefined);
      detour.current = false;
    }
    remember(locationRef.current, { id, key: id ? undefined : key, access });
    showChat(locationRef.current, id, key, access);
    if (id && key) control({ type: "focus", id, key });
    setView({ screen: "chat" });
  }

  // A new chat about a connected app, with its logo, and the text of an idea to
  // start from. What was already written there stays.
  function discuss(reference: Reference, prompt = "", key?: string) {
    const name = draftKey(locationRef.current, key);
    const old = drafts.current.get(name);
    const others = old?.references.filter((r) => !r.share) ?? [];
    // Another idea takes the place of the last one.
    const replaced = others.length !== (old?.references.length ?? 0);
    drafts.current.set(name, {
      images: [],
      attachment: true,
      connectors: [],
      ...old,
      text: [prompt, replaced ? "" : old?.text].filter(Boolean).join("\n\n"),
      references: [reference, ...others],
    });
    openChat(undefined, key);
  }

  // Removes one chat, or all of them with every draft. Returns the way back.
  async function removeChats(id?: string) {
    const before = current.current;
    const { chats, active, draftApp } = before;
    const visit = visits.current;
    const written = [...drafts.current].filter(([key]) =>
      id
        ? key.endsWith(":chat:" + id)
        : // A new chat on screen keeps its text, so there is nothing to put back.
          active || key !== draftKey(locationRef.current, draftApp),
    );
    for (const [key] of written) drafts.current.delete(key);
    const isEmpty = (draft?: ComposerDraft) =>
      !draft || !(draft.text || draft.images.length || draft.references.length);
    const putDraftsBack = () => {
      for (const [key, draft] of written)
        if (isEmpty(drafts.current.get(key))) drafts.current.set(key, draft);
    };
    try {
      await request(id ? { type: "remove", id } : { type: "clear" });
    } catch (error) {
      putDraftsBack();
      throw error;
    }
    return async () => {
      await request({
        type: "restore",
        chats: id ? chats.filter((c) => c.id === id) : chats,
        order: chats.map((c) => c.id),
      });
      // An app can come back before the chats about it.
      for (const [key, chats] of links.current)
        if (appsRef.current[key]) await request({ type: "relink", key, chats });
      const now = current.current;
      // Back on screen too, unless something else was opened, chosen or written.
      const reopen =
        active &&
        !now.active &&
        visits.current === visit &&
        sameAccount(now, before) &&
        now.model === before.model &&
        now.chats.some((c) => c.id === active) &&
        isEmpty(
          drafts.current.get(draftKey(locationRef.current, now.draftApp)),
        );
      putDraftsBack();
      if (reopen) showChat(locationRef.current, active);
    };
  }

  function showChat(
    where: Location,
    id?: string,
    key?: string,
    access?: Access,
  ) {
    visits.current++;
    const draft = drafts.current.get(draftKey(where, key, id));
    setPrefill("");
    setDetails(false);
    setConnectors(draft?.connectors ?? []);
    setAttachment(draft?.attachment ?? true);
    dispatch({ type: "open", id, key, access, native: settings.lastNative });
  }

  function resume(where: Location, choice?: TabChoice) {
    const s = current.current;
    const id = s.chats.find((c) => c.id === choice?.id)?.id;
    const key =
      choice?.key && appsRef.current[choice.key] ? choice.key : undefined;
    const access = choice?.access ?? (builderOnly(s) ? "restricted" : s.access);
    showChat(where, id, key, access);
  }

  // The app and the chat about it are one screen: the app above, the chat below.
  function showApp(key?: string) {
    const open = viewerRef.current;
    if (key === open) return;
    viewerRef.current = key;
    setViewer(key);
    setTalking(false);
    if (key) {
      if (!open) cameFrom.current = view.screen;
      const { chats, active, draftApp } = current.current;
      const chat = chats.find((c) => c.id === active);
      if (chat ? !chat.appKeys.includes(key) : draftApp !== key) {
        detour.current = true;
        edit(key);
      } else setView({ screen: "chat" });
      return;
    }
    if (cameFrom.current === "apps") setView({ screen: "apps" });
    if (!detour.current) return;
    detour.current = false;
    const where = locationRef.current;
    const { active, draftApp } = current.current;
    if (where.tabId === undefined) return resume(where);
    void tabChoice(where.tabId, where.host)
      .catch(() => undefined)
      .then((choice) => {
        const now = current.current;
        if (
          !viewerRef.current &&
          locationRef.current.tabId === where.tabId &&
          locationRef.current.host === where.host &&
          now.active === active &&
          now.draftApp === draftApp
        )
          resume(locationRef.current, choice);
      });
  }

  // Ignore stale reads when tabs change faster than Chrome answers the query.
  const navigate = useEffectEvent((next: Location, choice?: TabChoice) => {
    const previous = locationRef.current;
    locationRef.current = next;
    setLocation(next);
    if (previous.tabId === next.tabId && previous.host === next.host) return;
    if (!viewerRef.current) {
      // A chat about a connected app starts in one tab and goes on in the page
      // it is for, when nothing is open there.
      const { active, draftApp } = current.current;
      const from = draftKey(previous);
      const to = draftKey(next);
      const draft = drafts.current.get(from);
      const other = drafts.current.get(to);
      if (
        !active &&
        !draftApp &&
        !choice?.id &&
        !choice?.key &&
        !(other?.text || other?.images.length || other?.references.length) &&
        draft?.references.some((r) => r.share)
      ) {
        drafts.current.delete(from);
        drafts.current.set(to, draft);
      }
      return resume(next, choice);
    }
    // The open app stays while tabs change, and so does what is being written.
    const { active, draftApp, access } = current.current;
    const from = draftKey(previous, draftApp, active);
    const draft = drafts.current.get(from);
    drafts.current.delete(from);
    if (draft) drafts.current.set(draftKey(next, draftApp, active), draft);
    detour.current = true;
    showChat(next, active, draftApp, access);
  });
  useEffect(() => {
    let revision = 0;
    async function update() {
      const token = ++revision;
      const [tab] = await browser.tabs.query({ active: true, windowId });
      if (token !== revision || !tab?.id) return;
      const next = locationFor(tab);
      const last = locationRef.current;
      const choice =
        last.tabId !== tab.id || last.host !== next.host
          ? await tabChoice(tab.id, next.host)
          : undefined;
      if (token === revision) navigate(next, choice);
    }
    function refresh() {
      void update().catch(() => setStorageError(true));
    }
    function activated(info: { windowId: number }) {
      if (info.windowId === windowId) refresh();
    }
    function changed(
      _id: number,
      change: { url?: string; title?: string },
      tab: { active: boolean; windowId: number },
    ) {
      if (
        tab.active &&
        tab.windowId === windowId &&
        (change.url || change.title)
      )
        refresh();
    }
    function forget(id: number) {
      // The open app's draft moves on with the next tab.
      if (viewerRef.current && locationRef.current.tabId === id) return;
      for (const key of drafts.current.keys())
        if (key.startsWith(`draft:${id}:`)) drafts.current.delete(key);
    }
    refresh();
    browser.tabs.onActivated.addListener(activated);
    browser.tabs.onUpdated.addListener(changed);
    browser.tabs.onRemoved.addListener(forget);
    return () => {
      revision++;
      browser.tabs.onActivated.removeListener(activated);
      browser.tabs.onUpdated.removeListener(changed);
      browser.tabs.onRemoved.removeListener(forget);
    };
  }, [windowId]);

  const chat = state.chats.find((c) => c.id === state.active);
  const scope = apps[chat?.appKeys[0] ?? state.draftApp ?? ""];
  const waiting = [...progress]
    .filter(([, p]) => p.approvals.length || p.questions.length)
    .map(([id]) => id);
  const back = () => setView({ screen: "chat" });

  // Bind controls to the chat shown when the user acted, even if the view
  // changes before an animation finishes or the worker acknowledges it.
  // Each removal answers with its undo, or nothing when it did not happen.
  const queue = {
    items: chat?.queue ?? [],
    async remove(itemId: string) {
      if (!chat) return;
      const back = restorer(chat.id, chat.queue);
      try {
        await request({ type: "discard", id: chat.id, itemId });
        return () => back([itemId]);
      } catch (error) {
        dispatch({ type: "notice", message: (error as Error).message });
      }
    },
    held: chat?.held?.id,
    paused: !busy && !!chat?.queue?.length && chat.held?.windowId === undefined,
    async hold(itemId?: string) {
      if (!chat) return false;
      try {
        await request({ type: "hold", id: chat.id, itemId });
        return true;
      } catch (error) {
        dispatch({ type: "notice", message: (error as Error).message });
        return false;
      }
    },
    async update(item: Pending) {
      if (!chat || !takes(item.images)) return false;
      try {
        await request({ type: "update", id: chat.id, item });
        return true;
      } catch (error) {
        dispatch({ type: "notice", message: (error as Error).message });
        return false;
      }
    },
    move(itemId: string, to: number) {
      if (chat) control({ type: "move", id: chat.id, itemId, to });
    },
    async clear() {
      if (!chat?.queue) return;
      const back = restorer(chat.id, chat.queue);
      try {
        const removed = await request({
          type: "clearQueue",
          id: chat.id,
          itemIds: chat.queue.map((item) => item.id),
        });
        if (removed?.length) return () => back(removed);
      } catch (error) {
        dispatch({ type: "notice", message: (error as Error).message });
      }
    },
    sendNow(itemId: string) {
      if (chat)
        control({
          type: "resume",
          id: chat.id,
          itemId,
          windowId,
          turn: live?.turn,
        });
    },
  };
  // One command per message: together, their images can exceed Chrome's limit.
  function restorer(id: string, before: Pending[] = []) {
    return async (removed: string[]) => {
      const ids = before.map((item) => item.id);
      await Promise.all(
        before.flatMap((item, i) =>
          removed.includes(item.id)
            ? [request({ type: "requeue", id, item, ahead: ids.slice(0, i) })]
            : [],
        ),
      );
    };
  }
  function edit(key: string) {
    const { chats } = current.current;
    const existing =
      chats.find((c) => c.appKeys[0] === key) ??
      chats.find((c) => c.appKeys.includes(key));
    // Keep folder imports isolated. Edits always create an independent local copy.
    const app = appsRef.current[key];
    const restricted = app?.kind === "html" && app.source === "cli";
    openChat(existing?.id, key, restricted ? "restricted" : undefined);
  }
  function onFailure(id: string, text: string) {
    if (!chat || chat.appKeys[0] !== id || busy) return false;
    if (!chat.messages.some((m) => m.role === "assistant" && m.fix === text))
      control({ type: "toolError", id: chat.id, text });
    setTalking(true);
    return true;
  }
  return (
    <LibraryProvider
      apps={apps}
      edit={edit}
      onFailure={onFailure}
      viewer={viewer}
      setViewer={showApp}
      covered={view.screen !== "chat"}
      busy={working}
      keepLinks={keepLinks}
    >
      {question && view.screen === "chat" && (
        <ConsentDialog
          key={question.id}
          request={question.request}
          answer={(allow) => respond(question.id, allow ? "once" : "deny")}
        />
      )}
      <HealthProvider
        apps={sites}
        tabId={page?.tabId}
        state={state}
        scripts={scripts}
      >
        {screen()}
        {/* Outside the chat, so replacing the one on screen leaves it open. */}
        {view.screen === "chat" && (
          <Recents
            state={state}
            waiting={waiting}
            open={openChat}
            remove={(id) => removeChats(id)}
            clear={() => removeChats()}
            openApps={() => setView({ screen: "apps" })}
            openSettings={() => setView({ screen: "settings" })}
          />
        )}
      </HealthProvider>
    </LibraryProvider>
  );
  function working(key: string) {
    return state.chats.some(
      (c) => state.running.has(c.id) && c.appKeys.includes(key),
    );
  }
  function keepLinks(key: string) {
    const about = current.current.chats.filter((c) => c.appKeys.includes(key));
    const chats = Object.fromEntries(about.map((c) => [c.id, c.appKeys]));
    return async () => {
      links.current.set(key, chats);
      if (about.length) await request({ type: "relink", key, chats });
    };
  }
  function appPanel(app: CatalogApp) {
    const key = appKey(app);
    return (
      <AppPanel
        key={key}
        app={app}
        chats={state.chats.filter((c) => c.appKeys.includes(key))}
        openChat={(id) => openChat(id, key)}
        newChat={() => openChat(undefined, key)}
        edit={() => {
          setDetails(false);
          requestAnimationFrame(() => document.getElementById("msg")?.focus());
        }}
        busy={working(key)}
        canEdit={
          !builderOnly(state) &&
          state.status === "ready" &&
          chatConnection === "ready"
        }
        removeFeature={async (featureId) => {
          if (app.kind !== "site") return;
          const feature = app.features.find((f) => f.id === featureId);
          if (!feature) return;
          const text = `Remove the feature ${JSON.stringify(feature.name)} (id ${featureId}). Keep every other feature and verify the result.`;
          setDetails(false);
          if (
            !(await send(text, [], false, [], {
              appId: app.id,
              featureId,
              updatedAt: app.updatedAt,
            }))
          ) {
            setDetails(true);
            throw new Error("Connect the browser agent and try again.");
          }
        }}
        removed={() => {
          setDetails(false);
          setView({ screen: "apps" });
        }}
      />
    );
  }
  function screen() {
    switch (view.screen) {
      case "settings":
        return (
          <SettingsView
            openIntegration={(start) =>
              setView({ screen: "integration", start, from: "settings" })
            }
            settings={settings}
            sources={sources}
            choose={choose}
            disconnect={disconnect}
            held={unfinished(
              state,
              state.chats.filter((c) => sameConnection(c, settings)),
            )}
            back={back}
          />
        );
      case "integration": {
        const leave = () =>
          setView({ screen: view.from === "chat" ? "chat" : "settings" });
        return (
          <IntegrationSetup
            start={view.start}
            backTitle={
              view.from === "chat" ? "Back to chat" : "Back to settings"
            }
            back={leave}
            done={leave}
          />
        );
      }
      case "apps":
        return (
          <AppsView
            chats={state.chats}
            scripts={scripts}
            back={() => setView({ screen: "chat" })}
            open={(key) => {
              edit(key);
              setDetails(true);
            }}
            newChat={() => openChat()}
          />
        );
      case "ideas": {
        const { share, from } = view;
        return (
          <IdeasView
            key={share}
            share={share}
            scripts={scripts}
            back={() => setView({ screen: from })}
            backTitle={"Back to " + from}
            open={(key) => {
              edit(key);
              setDetails(true);
            }}
            discuss={discuss}
          />
        );
      }
      default:
        return (
          <ChatView
            key={composerKey}
            options={{
              settings,
              sources,
              chatConnection,
              prefill,
              composerKey,
              drafts: drafts.current,
              writing: live?.writing ?? "",
              approval: live?.approvals[0],
              waiting,
              answer,
              connectors,
              setConnectors,
              attachment,
              setAttachment,
              page,
              settingsView: () => setView({ screen: "settings" }),
              connect: (start) =>
                setView({ screen: "integration", start, from: "chat" }),
            }}
            windowId={windowId}
            state={state}
            app={scope}
            scripts={scripts}
            storageError={storageError}
            send={(text, picks, retry, images, now, references) => {
              setDetails(false);
              setTalking(true);
              return send(
                text,
                picks,
                retry,
                images,
                undefined,
                now,
                references,
              );
            }}
            queue={queue}
            stop={stop}
            solve={solve()}
            update={outdated ? setUp : undefined}
            setProvider={choose}
            openApps={() => setView({ screen: "apps" })}
            details={details}
            setDetails={setDetails}
            appPanel={scope && appPanel(scope)}
            openChat={openChat}
            newChat={() => openChat(undefined, viewer)}
            talking={talking}
            setTalking={setTalking}
          />
        );
    }
  }
}

async function mount() {
  // The chat worker accepts only the canonical panel URL. Consume the setup
  // link before opening its port and keep setup state across a tab reload.
  if (window.location.hash.startsWith("#install=")) {
    const params = new URLSearchParams(window.location.hash.slice(1));
    history.replaceState(
      { install: params.get("install") },
      "",
      window.location.pathname,
    );
  }
  const [{ chats, provider }, settings, currentWindow, apps, [tab]] =
    await Promise.all([
      browser.storage.local.get(["chats", "provider"]),
      getSettings(),
      browser.windows.getCurrent(),
      readCatalog(),
      browser.tabs.query({ active: true, currentWindow: true }),
    ]);
  const saved = normalize(chats);
  const prefs = (settings ?? {}) as Settings;
  const location = locationFor(tab);
  const choice = tab?.id ? await tabChoice(tab.id, location.host) : undefined;
  const active =
    saved.find((c) => c.id === choice?.id) ??
    (location.standalone && !choice ? saved[0] : undefined);
  const chosen =
    active ??
    fromSettings(
      prefs.provider
        ? prefs
        : { provider: provider === "codex" ? "codex" : "claude-code" },
    );
  createRoot(document.getElementById("root")!).render(
    <Root
      initialApps={apps}
      preferences={prefs}
      windowId={currentWindow.id!}
      initialLocation={location}
      saved={{
        ...initial,
        provider: chosen.provider,
        account: chosen.account,
        model: chosen.model,
        api: chosen.api,
        status: chosen.api ? "ready" : "connecting",
        access:
          active?.access ??
          // An API key only builds. What the tab remembers was for another account.
          (builderOnly(chosen)
            ? "restricted"
            : chosen.api === "cloud"
              ? "full"
              : choice?.access) ??
          "full",
        chats: saved,
        active: active?.id,
        draftApp: apps.some((a: CatalogApp) => appKey(a) === choice?.key)
          ? choice?.key
          : undefined,
      }}
    />,
  );
}
// Reads nothing: storage, the apps or the connector may be what failed.
function failed(error: Error) {
  createRoot(document.getElementById("root")!).render(
    <main id="view">
      <div className="chat">
        <div className="empty">
          <Blank
            tiles={["panel", "alert"]}
            title="Tansy couldn’t open"
            role="alert"
          >
            <p>
              Your chats and apps didn’t load. If trying again doesn’t help,
              quit Chrome and open it again.
            </p>
            <button className="btn press" onClick={() => location.reload()}>
              Try again
            </button>
            <button
              className="link"
              onClick={(e) =>
                void copyText(
                  e.currentTarget,
                  `Tansy ${browser.runtime.getManifest().version}\n${error}`,
                )
              }
            >
              <span className="swap">
                <span>Copy error details</span>
                <span>Copied</span>
              </span>
            </button>
          </Blank>
        </div>
      </div>
    </main>,
  );
}
void showPanel(() => void mount().catch(failed)).catch(failed);
