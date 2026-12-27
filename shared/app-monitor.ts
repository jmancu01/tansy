import { catalogKey, getSiteApps, type Catalog } from "./catalog";
import { listApps, matchesUrl, type App } from "./apps";
import {
  checkFeatures,
  healthKey,
  nextReport,
  type Health,
} from "./feature-checks";

// Only matching documents get an observer. It sends no page data and can
// only ask the worker to resample the sending tab.
function watchPage(enabled: boolean, confirm: boolean) {
  const isolated = globalThis as typeof globalThis & {
    chrome: typeof browser;
    __tansyHealth?: { schedule: () => void; stop: () => void };
  };
  if (!enabled) {
    isolated.__tansyHealth?.stop();
    delete isolated.__tansyHealth;
    return;
  }
  if (!isolated.__tansyHealth) {
    let timer = 0;
    const sample = () => {
      timer = 0;
      if (!document.hidden)
        isolated.chrome.runtime.sendMessage({ to: "app-monitor" }).catch(stop);
    };
    const schedule = () => {
      if (!timer && !document.hidden) timer = window.setTimeout(sample, 2000);
    };
    const observer = new MutationObserver(schedule);
    const stop = () => {
      observer.disconnect();
      clearTimeout(timer);
      clearInterval(heartbeat);
      document.removeEventListener("visibilitychange", schedule);
    };
    observer.observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
    });
    document.addEventListener("visibilitychange", schedule);
    // Catch delayed script exceptions even on otherwise static pages.
    const heartbeat = window.setInterval(schedule, 30000);
    isolated.__tansyHealth = { schedule, stop };
  }
  if (confirm) isolated.__tansyHealth.schedule();
}

export async function scriptStatus(tabId: number, app: App) {
  if (!app.js.trim()) return { started: true, error: false };
  const key = JSON.stringify(app.id);
  const [status] = await browser.userScripts.execute<{
    started: boolean;
    error: boolean;
  }>({
    target: { tabId },
    world: app.world,
    injectImmediately: true,
    js: [
      {
        code: `({started:globalThis.__tansyVersions?.[${key}] === ${app.version}, error:globalThis.__tansyErrors?.[${key}] != null})`,
      },
    ],
  });
  if (!status?.result) throw new Error("Could not check the app script.");
  return status.result;
}

export function monitorApps() {
  const refresh = (tabId: number, reset = false) => {
    const key = healthKey(tabId);
    return navigator.locks
      .request(key, async () => {
        const prior = ((await browser.storage.session.get(key))[key] ??
          {}) as Health;
        const tab = await browser.tabs.get(tabId).catch(() => undefined);
        const apps =
          tab?.status === "complete" && /^(https?|file):/.test(tab.url ?? "")
            ? (await listApps()).filter(
                (a) =>
                  a.enabled &&
                  matchesUrl(a.matches, tab.url) &&
                  (a.js.trim() || a.features.some((f) => f.check)),
              )
            : [];
        const next: Health = {};
        if (apps.length) {
          // Do not read the code of every registered app on each DOM update.
          await browser.userScripts.getScripts({
            ids: [apps[0]!.id + (apps[0]!.js.trim() ? "-js" : "-css")],
          });
          for (const app of apps) {
            const status = await scriptStatus(tabId, app);
            // A pre-edit document may still contain the previous script.
            if (!status.started) continue;
            const results = await checkFeatures(tabId, app.features);
            next[app.id] = nextReport(
              app,
              results,
              status.error,
              reset ? undefined : prior[app.id],
            );
          }
        }
        const reports = Object.values(next);
        const previous = Object.keys(prior).length;
        if (!reports.length && !previous) return;
        if (
          tab?.status === "complete" &&
          /^(https?|file):/.test(tab.url ?? "")
        ) {
          await browser.scripting.executeScript({
            target: { tabId },
            func: watchPage,
            args: [
              !!reports.length,
              reports.some((r) => r.failures > 0 && r.failures < 3),
            ],
          });
        }
        if (!reports.length) return browser.storage.session.remove(key);
        const same =
          !reset &&
          previous === reports.length &&
          Object.entries(next).every(([id, r]) => {
            const old = prior[id];
            return (
              old &&
              r.updatedAt === old.updatedAt &&
              r.runtimeError === old.runtimeError &&
              r.failures === old.failures &&
              r.results.length === old.results.length &&
              r.results.every((result, i) => {
                const before = old.results[i];
                return (
                  before &&
                  before.id === result.id &&
                  before.status === result.status &&
                  before.found === result.found &&
                  before.failed === result.failed
                );
              })
            );
          });
        if (!same) await browser.storage.session.set({ [key]: next });
        return next;
      })
      .catch(() => browser.storage.session.remove(key));
  };
  browser.runtime.onMessage.addListener((message, sender, reply) => {
    if (message?.to !== "app-monitor") return;
    if (
      sender.url === browser.runtime.getURL("/sidepanel.html") &&
      Number.isInteger(message.tabId)
    ) {
      void refresh(message.tabId).then((result) => reply(result ?? {}));
      return true;
    }
    if (sender.frameId === 0 && sender.tab?.id) void refresh(sender.tab.id);
  });
  browser.tabs.onUpdated.addListener((id, change) => {
    if (change.status || change.url) refresh(id, true);
  });
  browser.tabs.onActivated.addListener(({ tabId }) => refresh(tabId));
  browser.tabs.onRemoved.addListener(
    (id) => void browser.storage.session.remove(healthKey(id)),
  );
  browser.storage.onChanged.addListener((changes, area) => {
    const changed = changes[catalogKey];
    if (area === "local" && changed) {
      const before = getSiteApps(
        (changed.oldValue as Catalog | undefined)?.apps ?? [],
      );
      const after = getSiteApps(
        (changed.newValue as Catalog | undefined)?.apps ?? [],
      );
      if (
        before.length === after.length &&
        before.every(
          (app, i) =>
            app.id === after[i]?.id && app.updatedAt === after[i]?.updatedAt,
        )
      )
        return;
      const patterns = [...before, ...after].flatMap((app) => app.matches);
      void browser.tabs.query({}).then((tabs) => {
        for (const tab of tabs)
          if (tab.id && matchesUrl(patterns, tab.url)) void refresh(tab.id);
      });
    }
  });
}
