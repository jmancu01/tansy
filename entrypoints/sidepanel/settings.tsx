import { IntegrationsList } from "./integrations/Integrations";
import { Confirm } from "./integrations/Connections";
import type { Integration } from "../../shared/integrations/types";
import { useEffect, useRef, useState } from "react";
import {
  listAccounts,
  signIn,
  signOut,
  listConnectors,
} from "../../extension/ai.js";
import {
  getSettings,
  saveSettings,
  mountConnect,
} from "../../extension/connect.js";
import { claudeMark, gptMark, vercelMark, I } from "../../extension/kit.js";
import { ModelSelect } from "./ModelSelect";
import { BackButton, Head, Icon, providerName } from "./Chat";
import { matchesWords, walkRows } from "./search";
import type { Selection } from "./state";
import { cloudEndpoint } from "../../shared/cloud";
import {
  Logo,
  remember,
  remembered,
  shortName,
  type Connector,
} from "./connectors";
import { useLibrary } from "./library";
import { command } from "./tool-store";
import type { Provider } from "../../shared/protocol";

export type Settings = {
  provider?: "claude-code" | "codex" | Selection["api"];
  lastNative?: Selection;
  native?: boolean;
  account?: string;
  model?: string;
  cloud?: { url: string; token: string };
  apiKey?: string;
  apiModel?: string;
  apiProvider?: string;
  baseUrl?: string;
  bridgeToken?: string;
  name?: string;
};
export type Account = {
  id: string;
  agent: Provider;
  extra: boolean;
  installed: boolean;
  signedIn: boolean;
  email?: string;
  plan?: string;
  error?: string;
  models: { id: string; name: string; main?: boolean }[];
};
export function fromSettings(s: Settings): Selection {
  // Keep the native provider slot for compatibility, as for other API connections.
  if (s.provider === "cloud")
    return { provider: "codex", api: "cloud", account: s.cloud?.url };
  if (s.provider === "anthropic" || s.provider === "openai")
    return {
      provider: s.provider === "anthropic" ? "claude" : "codex",
      api: s.provider,
    };
  const provider = s.provider === "codex" ? "codex" : "claude";
  return { provider, account: s.account ?? provider, model: s.model };
}
// Whether a chat sends with the key or server the settings have selected.
export const sameConnection = (chat: Selection, s: Settings) =>
  !!chat.api &&
  chat.api === s.provider &&
  (chat.api !== "cloud" || chat.account === s.cloud?.url);
export { applied } from "../../shared/chat/settings";
export const apiNames = {
  cloud: "Tansy Cloud",
  anthropic: "Anthropic API",
  openai: "OpenAI API",
};
// Vercel AI Gateway speaks the OpenAI protocol, so it is saved as an OpenAI-compatible key.
const GATEWAY = {
  baseUrl: "https://ai-gateway.vercel.sh/v1",
  // Cheap, reads images, and open to Vercel's free tier, which refuses Claude.
  model: "openai/gpt-5-mini",
};
const isGateway = (url = "") => /\/\/ai-gateway\.vercel\.sh(\/|:|$)/.test(url);
// An OpenAI-compatible key pointed somewhere else is called what it is.
export function apiName(api: NonNullable<Selection["api"]>, s?: Settings) {
  if (api === "openai" && isGateway(s?.baseUrl)) return "Vercel AI Gateway";
  return api === "openai" && /\/\/([^/]*\.)?openrouter\.ai(\/|:|$)/.test(s?.baseUrl ?? "")
    ? "OpenRouter"
    : apiNames[api];
}
// The Gateway's key is OpenAI-compatible, but it is Vercel's to the person who added it.
export function apiMark(api: NonNullable<Selection["api"]>, size: number, s?: Settings) {
  if (api === "cloud") return I.spark;
  if (api === "anthropic") return claudeMark(size);
  return isGateway(s?.baseUrl) ? vercelMark(size) : gptMark(size);
}
export function label(s: Selection, settings?: Settings) {
  return s.api ? apiName(s.api, settings) : providerName[s.provider];
}

// Only the newest of each family: Opus 5.5 hides Opus 5 and 4.8. The chosen and default ones stay listed.
function newest(models: Account["models"], chosen?: string) {
  const version = /\d+(\.\d+)*/;
  const family = (name: string) => name.replace(version, "");
  const number = (name: string) => name.match(version)?.[0] ?? "";
  const best = new Map<string, string>();
  for (const { name } of models) {
    const top = best.get(family(name));
    if (
      top === undefined ||
      number(name).localeCompare(top, "en", { numeric: true }) > 0
    )
      best.set(family(name), number(name));
  }
  return models.filter(
    (m) =>
      m.main || m.id === chosen || best.get(family(m.name)) === number(m.name),
  );
}

export function useAccounts() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const current = useRef<Promise<unknown> | null>(null);
  async function refresh() {
    if (current.current) return current.current;
    setLoading(true);
    setError("");
    current.current = listAccounts({ native: true })
      .then((list: Account[]) => {
        setAccounts(list);
        return list;
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => {
        setLoading(false);
        setLoaded(true);
        current.current = null;
      });
    return current.current;
  }
  return {
    accounts,
    error,
    loading,
    loaded,
    refresh,
  };
}
export type Sources = ReturnType<typeof useAccounts>;
type Choose = (choice: Selection, settings?: Settings) => void;
// The one action that gets an offline account working, and what to read beside it.
export type Solve = {
  title: string;
  hint: string;
  label: string;
  run: () => void;
  // The user is on it elsewhere. The action only calls it off.
  waiting?: boolean;
};
// What a saved connection keeps in the settings.
const keyFields = ["apiKey", "apiModel", "apiProvider", "baseUrl"] as const;
export type Saved = "cloud" | (typeof keyFields)[number];
export function ModelMenu({
  sources,
  settings,
  value,
  choose,
  openSettings,
  solve,
}: {
  // Given while the account in use is offline: the open menu covers the alert that offers it.
  solve?: Solve;
  sources: Sources;
  settings: Settings;
  value: Selection;
  choose: Choose;
  openSettings: () => void;
}) {
  const selected = (s: Selection) => {
    document.getElementById("models")?.hidePopover();
    choose(s);
  };
  // Offer saved connections alongside signed-in local accounts.
  const signedIn = sources.accounts.filter((a) => a.signedIn);
  const apis = (["cloud", "anthropic", "openai"] as const).filter(
    (p) =>
      p === "cloud"
        ? !!settings.cloud
        : !!settings.apiKey && settings.apiProvider === p,
  );
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const groups = signedIn
    .map((a) => {
      const active = !value.api && a.id === (value.account ?? value.provider);
      const all = a.models.length
        ? newest(a.models, active ? value.model : undefined)
        : [{ id: "", name: providerName[a.agent], main: true }];
      return {
        a,
        active,
        models: all.filter((m) =>
          matchesWords(query, m.name, providerName[a.agent], a.email),
        ),
      };
    })
    .filter((g) => g.models.length);
  const keys = apis.filter((api) =>
    matchesWords(query, apiName(api, settings), api === "cloud" ? undefined : settings.apiModel),
  );
  return (
    <div
      id="models"
      popover="auto"
      onKeyDown={(e) => walkRows(e, search.current, "li > button")}
      onBeforeToggle={(e) => {
        if (e.newState !== "open") return;
        e.currentTarget.style.minHeight = "";
        setQuery("");
        void sources.refresh();
      }}
    >
      <div className="search">
        <input
          // The popover itself focuses this on open; React's autoFocus would only do it on mount.
          ref={(input) => {
            search.current = input;
            input?.setAttribute("autofocus", "");
          }}
          type="text"
          aria-label="Search models"
          placeholder="Search models"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => {
            // The menu hangs from its bottom: hold its height so the box stays put while typing.
            const menu = e.currentTarget.closest<HTMLElement>("#models")!;
            menu.style.minHeight ||= menu.getBoundingClientRect().height + "px";
            setQuery(e.target.value);
          }}
        />
      </div>
      {solve && (
        <div className="solve">
          <p
            data-ui="status"
            data-tone={solve.waiting ? undefined : "warn"}
            data-live={solve.waiting ? "" : undefined}
          >
            {solve.title}
          </p>
          <button
            type="button"
            data-ui="button"
            data-size="small"
            onClick={() => {
              document.getElementById("models")?.hidePopover();
              solve.run();
            }}
          >
            {solve.label}
          </button>
        </div>
      )}
      {!signedIn.length && !apis.length ? (
        !solve &&
        <p>{sources.loading ? "Checking accounts…" : "Nothing connected."}</p>
      ) : (
        !groups.length && !keys.length && <p>No matches.</p>
      )}
      {groups.map(({ a, active, models }) => {
          return (
            <section key={a.id}>
              <h2 title={a.email || undefined}>
                <span>{a.email || "Local account"}</span>
              </h2>
              <ul>
                {models.map((m) => {
                  // No model chosen means the account's default, the starred one.
                  const pressed =
                    active && (value.model ? value.model === m.id : !!m.main);
                  return (
                    <li key={m.id}>
                      <button
                        type="button"
                        aria-pressed={pressed}
                        onClick={() =>
                          selected({
                            provider: a.agent,
                            account: a.id,
                            model: m.id || undefined,
                          })
                        }
                      >
                        <i
                          className="mark"
                          aria-hidden="true"
                          dangerouslySetInnerHTML={{
                            __html: a.agent === "claude" ? claudeMark(14) : gptMark(14),
                          }}
                        />
                        <span>
                          {m.name}
                          {m.main && !!a.models.length && (
                            <i className="star" role="img" aria-label="Default" title="Default">
                              ★
                            </i>
                          )}
                        </span>
                        {pressed && <Icon html={I.check} />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      {keys.map((api) => (
          <ul key={api}>
            <li>
              <button
                type="button"
                aria-pressed={value.api === api}
                onClick={() =>
                  selected(fromSettings({ ...settings, provider: api }))
                }
              >
                <i
                  className="mark"
                  aria-hidden="true"
                  dangerouslySetInnerHTML={{
                    __html: apiMark(api, 14, settings),
                  }}
                />
                <span>
                  {api === "cloud" ? apiNames.cloud : settings.apiModel || apiName(api, settings)}
                </span>
                {value.api === api && <Icon html={I.check} />}
              </button>
            </li>
          </ul>
        ))}
      <footer>
        <button className="link" type="button" onClick={openSettings}>
          Accounts and settings
        </button>
      </footer>
    </div>
  );
}
export function Connectors({
  account,
  enabled,
  change,
}: {
  account: string;
  enabled: string[];
  // Left out when the chat has every connector already: then this only lists them.
  change?: (names: string[]) => void;
}) {
  const [list, setList] = useState<Connector[] | undefined>(() =>
    remembered(account),
  );
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    listConnectors({ native: true }, account)
      .then((rows: Connector[]) => {
        remember(account, rows);
        if (live) setList(rows);
      })
      .catch((e: Error) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [account]);
  return (
    <>
      <h2>Claude connectors</h2>
      {!list?.length && (
        <p>
          {error ||
            (list ? "No connectors available." : "Checking your connectors…")}
        </p>
      )}
      <ul>
        {list && [...list]
          .sort((a, b) => Number(b.status === "connected") - Number(a.status === "connected"))
          .map((c) => {
            const included = enabled.includes(c.name);
            const action = included ? "Remove" : "Add";
            return (
              <li key={c.name}>
                <div>
                  <Logo name={shortName(c.name)} src={c.logo} />
                  <span>{shortName(c.name)}</span>
                  {c.status === "connected" ? (
                    change && (
                      <button
                        type="button"
                        data-ui="button"
                        data-size="small"
                        aria-label={action + " " + shortName(c.name)}
                        onClick={() =>
                          change(included
                            ? enabled.filter((n) => n !== c.name)
                            : [...enabled, c.name])
                        }
                      >
                        {action}
                      </button>
                    )
                  ) : (
                    <small>{c.status === "needs-auth" ? "Needs sign-in" : "Unavailable"}</small>
                  )}
                </div>
              </li>
            );
          })}
      </ul>
      <button
        className="link"
        onClick={() =>
          void browser.tabs.create({
            url: "https://claude.ai/settings/connectors",
          })
        }
      >
        Manage connectors
      </button>
    </>
  );
}

function mark(kind: Provider | NonNullable<Selection["api"]> | "gateway", s?: Settings) {
  const html =
    kind === "claude"
      ? claudeMark(18)
      : kind === "codex"
        ? gptMark(18)
        : kind === "gateway"
          ? vercelMark(18)
          : apiMark(kind, 18, s);
  return (
    <span className="ico">
      <Icon html={html} />
    </span>
  );
}

function Pair() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => mountConnect(ref.current), []);
  return <div ref={ref} className="connect" />;
}
export function SettingsView({
  openIntegration,
  settings,
  sources,
  choose,
  disconnect,
  held,
  back,
}: {
  openIntegration: (start: string | Integration) => void;
  settings: Settings;
  sources: Sources;
  choose: Choose;
  // Removes a saved connection and returns how to put it back.
  disconnect: (fields: readonly Saved[]) => () => Promise<void>;
  // Why the selected one cannot be removed now: a chat still needs it.
  held: string;
  back: () => void;
}) {
  const { report, tell } = useLibrary();
  // The form being filled in: a provider, or the Gateway's shortcut for an OpenAI-compatible key.
  const [page, setPage] = useState<Selection["api"] | "gateway" | "add" | "pair">();
  const form = page === "add" || page === "pair" ? undefined : page;
  const api =
    form === "gateway" ? "openai" : form === "cloud" ? undefined : form;
  const [working, setWorking] = useState<AbortController>();
  const login = useRef<AbortController | null>(null);
  // What waits for a confirmation: an account to remove, or the folder.
  const [asking, setAsking] = useState<string>();
  const [removing, setRemoving] = useState(false);
  useEffect(() => {
    void sources.refresh();
    return () => login.current?.abort();
  }, []);
  const selected = fromSettings(settings);
  const extra = sources.accounts.find(
    (a) => a.extra && a.id === selected.account,
  );
  // The tools folder is for people working on Tansy, so it stays out of sight until one is connected
  // or localStorage.folder is set.
  const folder = !!settings.bridgeToken || !!localStorage.getItem("folder");
  const keyed =
    settings.apiKey &&
    (settings.apiProvider === "anthropic" || settings.apiProvider === "openai")
      ? settings.apiProvider
      : undefined;
  async function add(provider: Provider, account?: string) {
    const controller = new AbortController();
    login.current = controller;
    setWorking(controller);
    try {
      const id = await signIn(settings, provider, account, controller.signal);
      controller.signal.throwIfAborted();
      choose({ provider, account: id });
      setPage(undefined);
      void sources.refresh();
    } catch (e) {
      if (controller.signal.aborted) return;
      // No connector to sign in through: go to that agent's setup instead of saying so.
      if ((e as { offline?: boolean }).offline)
        void browser.tabs.create({ url: `welcome.html#connect-${provider}` });
      else report(e);
    } finally {
      setWorking(undefined);
      login.current = null;
    }
  }
  async function remove(a: Account) {
    setRemoving(true);
    try {
      await signOut(settings, a.id);
      choose({ provider: a.agent });
      void sources.refresh();
      setAsking(undefined);
    } catch (e) {
      report(e);
    } finally {
      setRemoving(false);
    }
  }
  async function unpair() {
    setRemoving(true);
    try {
      await command("unpair");
    } catch {
      /* The folder server may already be offline. */
    }
    try {
      const next = await getSettings();
      delete next.bridgeToken;
      await saveSettings(next);
      setAsking(undefined);
    } catch (e) {
      report(e);
    } finally {
      setRemoving(false);
    }
  }
  const removeButton = (name: string, fields: readonly Saved[]) => (
    <button
      type="button"
      className="remove"
      aria-label={"Remove " + name}
      aria-disabled={!!held}
      title={held || undefined}
      onClick={() => {
        if (!held) tell(name + " removed", disconnect(fields));
      }}
    >
      <span>Remove</span>
      {held && <small>{held}</small>}
    </button>
  );
  const activeApi =
    api === settings.apiProvider &&
    (form === "gateway") === isGateway(settings.baseUrl);
  useEffect(() => {
    if (page === "pair" && settings.bridgeToken) setPage(undefined);
  }, [page, settings.bridgeToken]);
  const cloudForm = (
    <form
      id="cloud"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const token = String(data.get("token") ?? "").trim();
        if (token.length < 32) return report("Enter the access code from your Tansy Cloud server.");
        let url: string;
        try {
          url = cloudEndpoint(String(data.get("url") ?? "").trim());
        } catch (error) {
          return report((error as Error).message);
        }
        const next = { ...settings, provider: "cloud" as const, cloud: { url, token } };
        choose(fromSettings(next), next);
        setPage(undefined);
      }}
    >
      <small className="note">
        Only connect to a server you trust. It and its AI provider receive
        messages, attachments and details from the page you share.
        Review changes before allowing them.
      </small>
      <div className="fields">
        <label className="item">
          <span>Server</span>
          <input name="url" type="url" placeholder="https://…" defaultValue={settings.cloud?.url} autoFocus required />
        </label>
        <label className="item">
          <span>Code</span>
          <input name="token" type="password" placeholder="Tansy code, not an API key" required autoComplete="off" />
        </label>
      </div>
      <button className="btn wide press">Save and use</button>
    </form>
  );
  const keyForm = api && (
    <form
      id="api"
      key={form}
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const get = (k: string) => String(data.get(k) ?? "").trim();
        const baseUrl =
          form === "gateway" ? GATEWAY.baseUrl : get("baseUrl");
        if (baseUrl) {
          const url = new URL(baseUrl);
          if (
            url.username ||
            url.password ||
            !(
              url.protocol === "https:" ||
              (url.protocol === "http:" &&
                ["127.0.0.1", "localhost", "[::1]"].includes(
                  url.hostname,
                ))
            )
          )
            return report("Use HTTPS or a local server.");
        }
        if (!get("apiKey"))
          return report("Enter an API key.");
        if (api === "openai" && !get("model"))
          return report("Enter a model name.");
        choose(
          { provider: api === "anthropic" ? "claude" : "codex", api },
          {
            ...settings,
            apiProvider: api,
            apiKey: get("apiKey"),
            apiModel: get("model"),
            baseUrl,
          },
        );
        setPage(undefined);
      }}
    >
        <div className="fields">
          <label className="item">
            <span>API key</span>
            <input
              name="apiKey"
            placeholder="Paste your key"
              type="password"
              autoFocus
              required
              autoComplete="off"
              defaultValue={activeApi ? settings.apiKey : ""}
            />
          </label>
          {form === "gateway" ? (
            <label className="item">
              <span>Model</span>
              <ModelSelect
                url={GATEWAY.baseUrl}
                initial={(activeApi && settings.apiModel) || GATEWAY.model}
              />
            </label>
          ) : (
            <label className="item">
              <span>Model</span>
              <input
                name="model"
                placeholder={api === "openai" ? "Model name" : "Optional"}
                required={api === "openai"}
                defaultValue={activeApi ? settings.apiModel : ""}
              />
            </label>
          )}
          {form === "openai" && (
            <label className="item">
              <span>Base URL</span>
              <input
                name="baseUrl"
                type="url"
                placeholder="https://api.openai.com/v1"
                defaultValue={activeApi ? settings.baseUrl : ""}
              />
            </label>
          )}
        </div>
      <button className="btn wide press">Save and use</button>
    </form>
  );
  if (page) {
    const names = { ...apiNames, gateway: "Vercel AI Gateway", add: "Add account", pair: "Connect folder" };
    return (
      <>
        <Head
          title={names[page]}
          left={
            <BackButton
              title={form ? "Back to accounts" : "Back to settings"}
              onClick={() => {
                working?.abort();
                setPage(form ? "add" : undefined);
              }}
            />
          }
        />
        <main id="view">
          <div className="plain settings">
            {page === "pair" ? <Pair /> : form ? (
              form === "cloud" ? cloudForm : keyForm
            ) : working ? (
              <button className="item" onClick={() => working.abort()}>
                Waiting for sign-in · Cancel
              </button>
            ) : (
              <div className="choices">
                {(["claude", "codex"] as const).map((p) => {
                  const own = sources.accounts.find((a) => a.id === p);
                  const missing = own?.installed === false;
                  return (
                    <button
                      type="button"
                      className="choice"
                      key={p}
                      disabled={missing}
                      title={missing ? "Install the CLI, then run Setup" : undefined}
                      onClick={() => void add(p, own?.signedIn ? undefined : p)}
                    >
                      {mark(p)}
                      <span>{providerName[p]}</span>
                      {missing ? (
                        <small>Not installed</small>
                      ) : (
                        sources.error && <small title={sources.error}>Unavailable</small>
                      )}
                    </button>
                  );
                })}
                {(["gateway", "anthropic", "openai", "cloud"] as const).map((p) => (
                  <button type="button" key={p} className="choice" onClick={() => setPage(p)}>
                    {mark(p)}
                    <span>{names[p]}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </main>
      </>
    );
  }
  return (
    <>
      <Head
        title="Settings"
        left={<BackButton title="Back to chat" onClick={back} />}
      />
      <main id="view">
        <div className="plain settings">
          <h2>Accounts</h2>
          <div className="list">
            {sources.accounts
              .filter((a) => a.signedIn || (!selected.api && selected.account === a.id))
              .map((a) => (
                <button
                  type="button"
                  className="item"
                  key={a.id}
                  disabled={!!working}
                  aria-pressed={!selected.api && selected.account === a.id}
                  onClick={() =>
                    a.signedIn
                      ? choose({ provider: a.agent, account: a.id })
                      : void add(a.agent, a.id)
                  }
                >
                  {mark(a.agent)}
                  <span className="t">
                    <b>{a.email || providerName[a.agent]}</b>
                    <small>
                      {a.signedIn
                        ? a.plan || providerName[a.agent]
                        : a.error || "Sign in"}
                    </small>
                  </span>
                  {!selected.api && selected.account === a.id && (
                    <Icon html={I.check} />
                  )}
                </button>
              ))}
            {settings.cloud && (
              <div className="keyed">
                <button
                  type="button" className="item" aria-pressed={selected.api === "cloud"}
                  onClick={() => choose(fromSettings({ ...settings, provider: "cloud" }))}
                >
                  {mark("cloud")}
                  <span className="t">
                    <b>Tansy Cloud</b>
                    <small>{URL.parse(settings.cloud.url)?.host}</small>
                  </span>
                  {selected.api === "cloud" && <Icon html={I.check} />}
                </button>
                {selected.api === "cloud" && removeButton("Tansy Cloud", ["cloud"])}
              </div>
            )}
            {keyed && (
              <div className="keyed">
                <button
                  type="button"
                  className="item"
                  aria-pressed={selected.api === keyed}
                  onClick={() =>
                    choose({
                      provider: keyed === "anthropic" ? "claude" : "codex",
                      api: keyed,
                    })
                  }
                >
                  {mark(keyed, settings)}
                  <span className="t">
                    <b>{apiName(keyed, settings)}</b>
                    <small>{settings.apiModel || "API key"}</small>
                  </span>
                  {selected.api === keyed && <Icon html={I.check} />}
                </button>
                {selected.api === keyed && removeButton("API key", keyFields)}
              </div>
            )}
            {sources.loading && !sources.accounts.length && (
              <p className="item">Checking accounts…</p>
            )}
            {working ? (
              <button className="item" onClick={() => working.abort()}>
                Waiting for sign-in · Cancel
              </button>
            ) : (
              <button
                type="button"
                className="item"
                onClick={() => {
                  // Opening the list checks again for a connector that was missing.
                  if (sources.error) void sources.refresh();
                  setPage("add");
                }}
              >
                <span className="ico">
                  <Icon html={I.plus} />
                </span>
                <span className="t">
                  <b>Add account</b>
                </span>
                <Icon html={I.right} />
              </button>
            )}
            {extra && (
              <button
                className="item danger"
                disabled={removing}
                onClick={() => setAsking(extra.id)}
              >
                Remove account
              </button>
            )}
            {extra && asking === extra.id && (
              <Confirm
                question={`Remove ${extra.email || extra.id}? Tansy signs it out.`}
                action="Remove"
                busy={removing}
                cancel={() => setAsking(undefined)}
                confirm={() => void remove(extra)}
              />
            )}
          </div>
          <IntegrationsList open={openIntegration} />
          <div className="list">
            <button
              type="button"
              className="item"
              onClick={() =>
                void browser.tabs.create({ url: "welcome.html#connect" })
              }
            >
              <span className="ico">
                <Icon html={I.gear} />
              </span>
              <span className="t">
                <b>Setup and permissions</b>
              </span>
              <Icon html={I.right} />
            </button>
            {!folder ? null : settings.bridgeToken ? (
              <button
                type="button"
                className="item"
                disabled={removing}
                onClick={() => setAsking("folder")}
              >
                <span className="ico">
                  <Icon html={I.code} />
                </span>
                <span className="t">
                  <b>Disconnect folder</b>
                </span>
              </button>
            ) : (
              <button
                type="button"
                className="item"
                onClick={() => setPage("pair")}
              >
                <span className="ico">
                  <Icon html={I.code} />
                </span>
                <span className="t">
                  <b>Connect folder</b>
                </span>
                <Icon html={I.right} />
              </button>
            )}
            {settings.bridgeToken && asking === "folder" && (
              <Confirm
                question="Disconnect the folder? Its files stop syncing."
                action="Disconnect"
                busy={removing}
                cancel={() => setAsking(undefined)}
                confirm={() => void unpair()}
              />
            )}
          </div>
        </div>
      </main>
    </>
  );
}
