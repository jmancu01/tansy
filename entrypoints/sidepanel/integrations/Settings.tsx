import { ClipboardPaste, FileUp, Link2 } from "lucide-react";
import { Discovery } from "./Discovery";
import { useState, useEffect, useRef } from "react";
import {
  compileCatalog,
  approveCatalog,
} from "../../../shared/integrations/catalog";
import {
  connections,
  host,
  type Connection,
} from "../../../shared/integrations/client";
import type { Catalog } from "../../../shared/integrations/contracts";
import "./settings.css";

import { BackButton, Head, Icon } from "../Chat";
import { I } from "../../../extension/kit.js";

import { ServiceIcon } from "./ServiceIcon";

async function save(next: Connection[]) {
  await browser.storage.local.set({ integrationAccounts: next });
}

export function IntegrationsList({ add }: { add: () => void }) {
  const [accounts, setAccounts] = useState<Connection[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<string>();
  useEffect(() => {
    const refresh = () => void connections().then(setAccounts);
    const changed = (changes: Record<string, unknown>) => {
      if ("integrationAccounts" in changes) refresh();
    };
    refresh();
    browser.storage.local.onChanged.addListener(changed);
    return () => browser.storage.local.onChanged.removeListener(changed);
  }, []);
  async function update(c: Connection, remove = false) {
    setError("");
    setBusy(true);
    try {
      if (remove) await host("disconnect", { accountRef: c.accountRef });
      const current = await connections();
      await save(
        remove
          ? current.filter((a) => a.accountRef !== c.accountRef)
          : current.map((a) =>
              a.accountRef === c.accountRef
                ? { ...a, attached: !a.attached }
                : a,
            ),
      );
      setRemoving(undefined);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not update integration.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <h2>Integrations</h2>
      <div className="list integrations-list">
        {accounts.map((c) => {
          const name = c.catalog.id
            .replace(/[-_.]+/g, " ")
            .replace(/\b\w/g, (s) => s.toUpperCase());
          const domain = new URL(c.catalog.origin).host;
          return (
            <div key={c.accountRef}>
              <div className="keyed">
                <button
                  type="button"
                  className="item"
                  disabled={busy}
                  aria-pressed={c.attached}
                  aria-label={
                    (c.attached ? "Detach " : "Attach ") +
                    name +
                    (c.attached ? " from builder" : " to builder")
                  }
                  onClick={() => void update(c)}
                >
                  <ServiceIcon origin={c.catalog.origin} name={name} />
                  <span className="t">
                    <b>{name}</b>
                    <small>
                      {domain}
                      {c.index ? " · On demand" : ""}
                    </small>
                  </span>
                  {c.attached && <Icon html={I.check} />}
                </button>
                <button
                  type="button"
                  className="remove"
                  disabled={busy}
                  aria-label={"Remove " + name}
                  onClick={() => setRemoving(c.accountRef)}
                >
                  Remove
                </button>
              </div>
              {removing === c.accountRef && (
                <div className="integration-confirm">
                  <span>Disconnect {name}?</span>
                  <button
                    disabled={busy}
                    onClick={() => setRemoving(undefined)}
                  >
                    Cancel
                  </button>
                  <button disabled={busy} onClick={() => void update(c, true)}>
                    Disconnect
                  </button>
                </div>
              )}
            </div>
          );
        })}
        <button type="button" className="item" disabled={busy} onClick={add}>
          <span className="ico">
            <Icon html={I.plus} />
          </span>
          <span className="t">
            <b>Add integration</b>
          </span>
          <Icon html={I.right} />
        </button>
        {!!accounts.length && (
          <p className="note">
            Select integrations to share their API operations with the builder.
          </p>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </>
  );
}

export function IntegrationSettings({
  initialUrl,
  back,
  fromChat,
  done,
}: {
  initialUrl: string;
  back: () => void;
  fromChat: boolean;
  done: () => void;
}) {
  const [index, setIndex] = useState<string>();
  const [manual, setManual] = useState(false);
  const upload = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [source, setSource] = useState("");
  const [draft, setDraft] = useState("");
  const [review, setReview] = useState<Catalog>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not update integrations.",
      );
    } finally {
      setBusy(false);
    }
  }

  function reset(text: string) {
    setIndex(undefined);
    setEditing(false);
    setSource(text);
    setReview(undefined);
    setDraft("");
    setError("");
  }
  async function analyze() {
    setReview(undefined);
    const text = source.trim();
    const format = text.startsWith("{")
      ? JSON.parse(text).openapi
        ? "openapi"
        : "catalog"
      : "markdown";
    const result = await compileCatalog({ format, text });
    setDraft(JSON.stringify(result.candidate, null, 2));
    setError(result.issues.join("\n"));
  }
  async function connect(token?: string) {
    if (!review) return;
    if (
      index &&
      (review.operations.length || review.origin !== new URL(index).origin)
    )
      throw Error(
        "Keep the original API origin and leave operations empty for on-demand discovery.",
      );
    const current = await connections();
    if (current.some((c) => c.catalog.id === review.id))
      throw new Error("Disconnect the existing account first.");
    const accountRef = await host("connect", {
      catalog: review,
      token,
      indexed: !!index,
    });
    if (typeof accountRef !== "string")
      throw new Error("Update the local connector and try again.");
    try {
      await save([
        ...current,
        { catalog: review, accountRef, attached: !!index, index },
      ]);
    } catch (e) {
      await host("disconnect", { accountRef });
      throw e;
    }
    done();
  }
  return (
    <>
      <Head
        title="Add integration"
        left={
          <BackButton
            title={fromChat ? "Back to chat" : "Back to settings"}
            onClick={back}
          />
        }
      />
      <main id="view">
        <div className="plain settings api-settings">
          <div className="integration-start" hidden={!!draft}>
            <input
              ref={upload}
              type="file"
              hidden
              aria-label="Load documentation"
              accept=".json,.md,.txt"
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file)
                  void run(async () => {
                    reset(await file.text());
                    setManual(true);
                  });
              }}
            />
            {!manual ? (
              <Discovery
                initialUrl={initialUrl}
                onBrowse={setBrowsing}
                busy={busy}
                run={run}
                clear={() => reset("")}
                accept={(result, url) => {
                  reset("");
                  setIndex(url);
                  setDraft(JSON.stringify(result.candidate, null, 2));
                  setError(result.issues.join("\n"));
                  if (!result.issues.length) {
                    try {
                      setReview(approveCatalog(result, !!url));
                    } catch (e) {
                      setError((e as Error).message);
                    }
                  }
                }}
              />
            ) : (
              <div className="manual-api">
                <label>
                  API documentation
                  <textarea
                    disabled={busy}
                    rows={4}
                    value={source}
                    placeholder="Paste OpenAPI JSON, a catalog or Markdown without credentials"
                    onChange={(e) => reset(e.target.value)}
                  />
                </label>
                <button
                  disabled={busy || !source.trim()}
                  onClick={() => void run(analyze)}
                >
                  Analyze API
                </button>
              </div>
            )}
            {(!browsing || manual) && (!busy || manual) && (
              <div className="list import-options">
                <button
                  className="item"
                  disabled={busy}
                  onClick={() => {
                    reset("");
                    setManual(!manual);
                    setBrowsing(false);
                  }}
                >
                  <span className="ico">
                    {manual ? (
                      <Link2 size={18} />
                    ) : (
                      <ClipboardPaste size={18} />
                    )}
                  </span>
                  <span className="t">
                    <b>{manual ? "Use a website" : "Paste documentation"}</b>
                  </span>
                  <Icon html={I.right} />
                </button>
                <button
                  className="item"
                  disabled={busy}
                  onClick={() => upload.current?.click()}
                >
                  <span className="ico">
                    <FileUp size={18} />
                  </span>
                  <span className="t">
                    <b>Upload a file</b>
                    <small>OpenAPI, JSON or Markdown</small>
                  </span>
                  <Icon html={I.right} />
                </button>
              </div>
            )}
          </div>
          {draft && (
            <div className="review-actions">
              <button onClick={() => reset(source)}>Change source</button>
              {review && (
                <button onClick={() => setEditing(!editing)}>
                  {editing ? "Hide JSON" : "Edit JSON"}
                </button>
              )}
            </div>
          )}
          {draft && (!review || editing) && (
            <>
              <label>
                Review and edit catalog (set each effect to read or write)
                <textarea
                  rows={9}
                  value={draft}
                  onChange={(e) => {
                    setDraft(e.target.value);
                    setReview(undefined);
                  }}
                />
              </label>
              <button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    setReview(
                      approveCatalog(
                        {
                          candidate: JSON.parse(draft),
                          issues: [],
                          evidence: {},
                        },
                        !!index,
                      ),
                    );
                    setEditing(false);
                  })
                }
              >
                Validate catalog
              </button>
            </>
          )}
          {review && !editing && (
            <form
              key={review.revision}
              onSubmit={(e) => {
                e.preventDefault();
                const token = new FormData(e.currentTarget).get("token");
                void run(() =>
                  connect(typeof token === "string" ? token : undefined),
                );
              }}
            >
              <div className="item">
                <ServiceIcon origin={review.origin} name={review.id} />
                <span className="t">
                  <b>{review.id}</b>
                  <small>{review.auth}</small>
                </span>
              </div>
              <p>{review.origin}</p>
              {index && (
                <>
                  <p>
                    Shared across apps. Your builder can look up actions in the
                    public documentation when needed.
                  </p>
                  <label>
                    Authentication{" "}
                    <select
                      value={review.auth}
                      onChange={(e) => {
                        const next = approveCatalog(
                          {
                            candidate: {
                              ...review,
                              auth: e.target.value as Catalog["auth"],
                            },
                            issues: [],
                            evidence: {},
                          },
                          true,
                        );
                        setReview(next);
                        setDraft(JSON.stringify(next, null, 2));
                      }}
                    >
                      <option value="none">Public API</option>
                      <option value="bearer">Bearer token</option>
                    </select>
                  </label>
                </>
              )}
              {Object.entries(review.headers ?? {}).map(([k, v]) => (
                <p key={k}>
                  {k} = {v}
                </p>
              ))}
              {review.operations.map((op) => (
                <p key={op.id}>
                  {op.effect} · {op.method} {op.path}
                </p>
              ))}
              {review.auth === "bearer" && (
                <input
                  type="password"
                  name="token"
                  autoComplete="off"
                  aria-label="Bearer token"
                  placeholder="Bearer token"
                  required
                />
              )}
              <p>
                Requires the local connector. Bearer tokens are stored in macOS
                Keychain.
              </p>
              <button disabled={busy}>Approve and connect</button>
            </form>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      </main>
    </>
  );
}
