import { FileUp, Link2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { I } from "../../../extension/kit.js";
import {
  findDocumentation,
  sameConnection,
} from "../../../shared/integrations/actions";
import { readPage, type Page } from "../../../shared/integrations/discover";
import { discoverOAuth } from "../../../shared/integrations/oauth";
import { openApi, type Imported } from "../../../shared/integrations/openapi";
import { describeHeader } from "../../../shared/integrations/session";
import { show } from "../../../shared/linked";
import {
  addOperations,
  connect,
  disconnect,
} from "../../../shared/integrations/store";
import type {
  Integration,
  Operation,
} from "../../../shared/integrations/types";
import { routeKey } from "../../../shared/integrations/validate";
import { BackButton, Head, Icon } from "../Chat";
import { title, useIntegrations } from "./Proposal";
import { ServiceIcon } from "./ServiceIcon";
import "./integrations.css";

// The local connector answers with codes, so nothing private reaches the panel.
const codes: Record<string, string> = {
  INVALID_INPUT: "Check the name, the API address and the fixed headers.",
  AUTH_EXPIRED: "Enter the bearer token on its own, without spaces.",
  SECURE_STORE_UNAVAILABLE:
    "The access could not be stored. Tokens and sign-ins need macOS Keychain.",
  ACCESS_DENIED: "The sign-in was cancelled or refused.",
  SIGN_IN_TIMEOUT: "The sign-in was not finished in time. Try again.",
  PROVIDER_FAILURE: "The service did not complete the sign-in.",
  OFFLINE: "The service could not be reached.",
};
export const integrationError = (error: unknown) =>
  error instanceof Error
    ? (codes[error.message] ?? error.message)
    : "Something went wrong.";

// Its sign-in belongs to an app opened from a link, which is where to change it.
const openApp = async (share: string) =>
  show((await browser.windows.getCurrent()).id!, share);

export function IntegrationsList({
  open,
}: {
  open: (start: string | Integration) => void;
}) {
  const all = Object.values(useIntegrations());
  const [removing, setRemoving] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function remove(id: string) {
    setBusy(true);
    setError("");
    try {
      await disconnect(id);
      setRemoving(undefined);
    } catch (e) {
      setError(integrationError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <h2>Integrations</h2>
      <div className="list integrations-list">
        {all.map((integration) => {
          const { id, origin, operations } = integration;
          const count = Object.keys(operations).length;
          return (
            <div key={id}>
              <div className="keyed">
                <button
                  type="button"
                  className="item"
                  disabled={busy}
                  title="Update the connection"
                  onClick={() =>
                    integration.app
                      ? void openApp(integration.app)
                      : open(integration)
                  }
                >
                  <ServiceIcon origin={origin} name={id} />
                  <span className="t">
                    <b>{title(id)}</b>
                    <small>
                      {new URL(origin).host} · {count}{" "}
                      {count === 1 ? "action" : "actions"}
                    </small>
                  </span>
                </button>
                <button
                  type="button"
                  className="remove"
                  disabled={busy}
                  aria-label={"Remove " + title(id)}
                  onClick={() => setRemoving(id)}
                >
                  Remove
                </button>
              </div>
              {removing === id && (
                <div className="integration-confirm">
                  <span>
                    Disconnect {title(id)}? Apps that use it stop working.
                  </span>
                  <button
                    disabled={busy}
                    onClick={() => setRemoving(undefined)}
                  >
                    Cancel
                  </button>
                  <button disabled={busy} onClick={() => void remove(id)}>
                    Disconnect
                  </button>
                </div>
              )}
            </div>
          );
        })}
        <button type="button" className="item" onClick={() => open("")}>
          <span className="ico">
            <Icon html={I.plus} />
          </span>
          <span className="t">
            <b>Add integration</b>
          </span>
          <Icon html={I.right} />
        </button>
        {error && <p role="alert">{error}</p>}
      </div>
    </>
  );
}

// What the user reviews before connecting. Headers are edited as "Name: value" lines.
type Draft = Omit<Integration, "headers" | "operations"> & {
  headers: string;
  operations: Operation[];
  skipped?: number;
  options?: string[];
};

const headerLines = (headers: Integration["headers"] = {}) =>
  Object.entries(headers)
    .map(([name, value]) => name + ": " + value)
    .join("\n");
const parseHeaders = (text: string) =>
  Object.fromEntries(
    text
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => {
        const at = line.indexOf(":");
        return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
      }),
  );

// An OpenAPI file describes every action at once, so nothing is left to look up.
function withSpec(
  draft: Draft,
  { service, operations, skipped, options }: Imported,
) {
  const routes = new Set(operations.map(routeKey));
  return {
    ...draft,
    headers: headerLines({
      ...service.headers,
      ...parseHeaders(draft.headers),
    }),
    docs: undefined,
    skipped,
    options,
    operations: [
      ...operations,
      ...draft.operations.filter((op) => !routes.has(routeKey(op))),
    ],
  };
}

async function fromPage(page: Page): Promise<Draft> {
  const { hostname, origin } = new URL(page.url);
  const site = hostname.replace(/^(www|docs|developers?|api)\./, "");
  const { service } = page.openapi ?? {};
  // Documentation often lives beside the API it describes.
  const api = page.openapi
    ? page.openapi.service.origin
    : page.text
        .match(/https:\/\/api\.[\w.-]+/g)
        ?.find((address) => address === "https://api." + site);
  const draft: Draft = {
    id: service?.id || site.split(".")[0]!,
    origin: api ?? origin,
    auth: service?.auth ?? "bearer",
    headers: "",
    docs: page.url,
    operations: [],
  };
  // A bearer-protected API can publish a way to obtain the token. Only
  // discover it on the site we read, never on a host picked from page text.
  if (draft.auth !== "none" && draft.origin === origin) {
    const oauth = await discoverOAuth(origin).catch(() => undefined);
    if (oauth) {
      draft.auth = "oauth";
      draft.oauth = oauth;
    }
  }
  return page.openapi ? withSpec(draft, page.openapi) : draft;
}

// Three ways in: an address to look up, a connection to update, or an agent's
// proposal to review. An app that needs the integration fixes its name.
export function IntegrationSetup({
  start,
  name,
  proposed,
  backTitle,
  back,
  done,
}: {
  start: string | Integration;
  name?: string;
  proposed?: boolean;
  backTitle: string;
  back: () => void;
  done: () => void;
}) {
  const given = typeof start === "string" ? undefined : start;
  const editing = !!given && !proposed;
  const [url, setUrl] = useState(given ? "" : (start as string));
  const [draft, setDraft] = useState<Draft | undefined>(
    given && {
      ...given,
      headers: headerLines(given.headers),
      operations: Object.values(given.operations),
    },
  );
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const upload = useRef<HTMLInputElement>(null);
  const connection = useRef<HTMLDialogElement>(null);
  const saved = useIntegrations();
  const current =
    proposed && draft && Object.hasOwn(saved, draft.id)
      ? saved[draft.id]
      : undefined;
  // The agent may offer the site's own sign-in. The user can still pick a token.
  const offered = given?.session;
  const signIn = draft?.oauth;
  const service = (draft: Draft) => {
    const { headers, skipped, options, operations, session, oauth, ...rest } =
      draft;
    const fixed = parseHeaders(headers);
    return {
      ...rest,
      ...(Object.keys(fixed).length ? { headers: fixed } : {}),
      ...(rest.auth === "session" ? { session: offered } : {}),
      ...(rest.auth === "oauth" ? { oauth: signIn } : {}),
    };
  };
  // More actions for a connection that stays as it is need no token again.
  const keeps = !!current && sameConnection(current, service(draft!));

  async function run(label: string, work: () => Promise<void>) {
    setStatus(label);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(integrationError(e));
    } finally {
      setStatus("");
    }
  }
  const find = (address: string) =>
    run("Looking for public API documentation…", async () => {
      const page = await findDocumentation(
        /^https:\/\//i.test(address) ? address : "https://" + address,
      );
      setDraft({ ...(await fromPage(page)), ...(name ? { id: name } : {}) });
    });
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    // "/connect example.com" starts looking right away.
    if (url.includes(".")) void find(url);
    else if (proposed && given?.docs)
      void run("Reading the documentation…", async () => {
        const { openapi } = await readPage(given.docs!);
        if (openapi) setDraft((draft) => draft && withSpec(draft, openapi));
      });
  }, []);

  const save = (token?: string) =>
    run(
      draft?.auth === "oauth" && !keeps
        ? "Sign in on the page Tansy opened. This screen continues when you are done."
        : "Connecting…",
      async () => {
        if (!draft) return;
        const { operations } = draft;
        const next = service(draft);
        const taken = Object.hasOwn(saved, next.id) && saved[next.id]!;
        // A proposal for the same API updates the connection of that name.
        if (!editing && taken && !(proposed && taken.origin === next.origin))
          throw Error(
            "This name is taken. Choose another or remove that integration first.",
          );
        if (keeps && !token) await addOperations(next.id, operations);
        else
          await connect(
            {
              ...next,
              operations: Object.fromEntries(
                operations.map((op) => [op.id, op]),
              ),
            },
            token,
          );
        done();
      },
    );
  const change = (fields: Partial<Draft>) => setDraft({ ...draft!, ...fields });
  const busy = !!status;
  const count = draft?.operations.length ?? 0;
  const actions = count + (count === 1 ? " action" : " actions");
  return (
    <>
      <Head
        title={
          editing
            ? "Update integration"
            : proposed
              ? "Review integration"
              : "Add integration"
        }
        left={<BackButton title={backTitle} onClick={back} />}
      />
      <main id="view">
        <div className="plain settings api-settings">
          {busy && <p role="status">{status}</p>}
          {!draft && !busy && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void find(url.trim());
              }}
            >
              <label htmlFor="integration-url">
                Website or API documentation
              </label>
              <div className="website-input">
                <Link2 size={17} />
                <input
                  id="integration-url"
                  type="text"
                  inputMode="url"
                  autoFocus
                  placeholder="https://example.com/docs"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </div>
              <button disabled={!url.trim()}>Find documentation</button>
              <input
                ref={upload}
                type="file"
                hidden
                aria-label="OpenAPI file"
                accept=".json"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file)
                    void run("Reading the file…", async () => {
                      const imported = openApi(JSON.parse(await file.text()));
                      setDraft(
                        withSpec(
                          {
                            id: imported.service.id || "api",
                            origin: imported.service.origin ?? "https://",
                            auth: imported.service.auth ?? "bearer",
                            headers: "",
                            operations: [],
                          },
                          imported,
                        ),
                      );
                    });
                }}
              />
              <button
                type="button"
                className="alternate"
                onClick={() => upload.current?.click()}
              >
                <FileUp size={15} /> Upload an OpenAPI file instead
              </button>
            </form>
          )}
          {draft && !busy && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const token = new FormData(e.currentTarget).get("token");
                void save(
                  typeof token === "string" && token ? token : undefined,
                );
              }}
            >
              <div className="service">
                <ServiceIcon origin={draft.origin} name={draft.id} />
                <div>
                  <strong>{title(draft.id)}</strong>
                  <small>
                    {count
                      ? actions +
                        (draft.skipped
                          ? `, ${draft.skipped} left out because Tansy cannot describe them safely`
                          : "")
                      : !draft.docs && "No actions yet"}
                    {draft.docs &&
                      `${count ? ". More are looked up" : "Tansy looks up actions"} on ${new URL(draft.docs).host} when an app needs them`}
                  </small>
                </div>
                {!given && !name && (
                  <button type="button" onClick={() => setDraft(undefined)}>
                    Change
                  </button>
                )}
              </div>
              {proposed && (
                <p>
                  {draft.auth === "session"
                    ? `Your agent proposed this from how ${new URL(offered!.site).host} works in your browser. Check the API address and the actions before you connect.`
                    : "Your agent proposed this from public sources. Check the API address, the fixed headers and the actions against the provider’s documentation before you connect."}
                </p>
              )}
              <label>
                Name
                <input
                  disabled={editing || !!name}
                  value={draft.id}
                  onChange={(e) => change({ id: e.target.value })}
                />
              </label>
              <label>
                API address
                <input
                  disabled={["session", "oauth"].includes(draft.auth)}
                  value={draft.origin}
                  onChange={(e) =>
                    change({ origin: e.target.value.trim(), oauth: undefined })
                  }
                />
              </label>
              <label>
                Authentication
                <select
                  value={draft.auth}
                  onChange={(e) =>
                    change({
                      auth: e.target.value as Integration["auth"],
                      // The sign-in was found for one address only.
                      ...(e.target.value === "session"
                        ? { origin: given!.origin }
                        : {}),
                    })
                  }
                >
                  {signIn && (
                    <option value="oauth">
                      Sign in with {title(draft.id)}
                    </option>
                  )}
                  {offered && (
                    <option value="session">
                      Your sign-in at {new URL(offered.site).host}
                    </option>
                  )}
                  <option value="bearer">Bearer token</option>
                  <option value="none">Public API</option>
                </select>
              </label>
              {draft.auth === "bearer" && (
                <input
                  type="password"
                  name="token"
                  autoComplete="off"
                  aria-label="Bearer token"
                  placeholder={
                    keeps ? "Bearer token (empty keeps yours)" : "Bearer token"
                  }
                  required={!keeps}
                />
              )}
              {draft.auth === "oauth" && signIn && (
                <p className="sign-in">
                  You sign in on {new URL(signIn.authorize).host}, in a tab
                  Tansy opens. That is the sign-in {new URL(draft.origin).host}{" "}
                  publishes for its API. Tansy’s local connector receives the
                  access, keeps it in macOS Keychain and renews it. There is no
                  token to paste.
                </p>
              )}
              {draft.auth === "session" && offered && (
                <p className="sign-in">
                  Tansy calls the API from your open{" "}
                  {new URL(offered.site).host} tab, signed in the way that page
                  is
                  {offered.headers.length || offered.cookies
                    ? ": " +
                      [
                        ...offered.headers.map(describeHeader),
                        ...(offered.cookies ? ["its cookies"] : []),
                      ].join(", ")
                    : ""}
                  . Nothing is copied out of the page, and there is no token to
                  paste. Keep a signed-in tab of the site open while apps use
                  it.
                </p>
              )}
              {draft.options?.map((header) => (
                <label key={header}>
                  {header
                    .replace(/^x-/, "")
                    .replace(/-/g, " ")
                    .replace(/^./, (first) => first.toUpperCase())}
                  <input
                    placeholder="Optional"
                    value={parseHeaders(draft.headers)[header] ?? ""}
                    onChange={(e) => {
                      const { [header]: _, ...rest } = parseHeaders(
                        draft.headers,
                      );
                      const value = e.target.value.trim();
                      change({
                        headers: headerLines(
                          value ? { ...rest, [header]: value } : rest,
                        ),
                      });
                    }}
                  />
                </label>
              ))}
              <button
                className="alternate"
                type="button"
                onClick={() => connection.current?.showModal()}
              >
                Review headers and actions
              </button>
              <dialog ref={connection} aria-label="Connection details">
                <h2>Connection details</h2>
                <label>
                  Fixed headers
                  <textarea
                    rows={2}
                    placeholder="X-Api-Version: 2024-01-01"
                    value={draft.headers}
                    onChange={(e) => change({ headers: e.target.value })}
                  />
                </label>
                {count > 0 && (
                  <>
                    <p>{actions}</p>
                    <ul className="action-list">
                      {draft.operations.map((op) => (
                        <li key={op.id}>
                          <code>
                            {op.method} {op.path}
                          </code>
                          {op.effect === "write" && <small>asks first</small>}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                <button type="button" className="btn" onClick={() => connection.current?.close()}>
                  Done
                </button>
              </dialog>
              <p>
                Apps share this connection. You approve each change.
                {draft.auth === "bearer" &&
                  " The token stays in macOS Keychain through the local connector."}
                {draft.auth === "session" &&
                  " Through this sign-in an app can do what you can do on the site, within the actions listed here."}
              </p>
              <button>
                {keeps
                  ? "Add actions"
                  : draft.auth === "oauth"
                    ? "Sign in and connect"
                    : editing
                      ? "Update connection"
                      : "Connect"}
              </button>
            </form>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      </main>
    </>
  );
}
