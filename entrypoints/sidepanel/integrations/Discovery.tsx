import { analyzePages } from "../../../shared/integrations/discovery/ondemand";
import { Link2, ChevronRight } from "lucide-react";
import { ServiceIcon } from "./ServiceIcon";
import { useState, useRef, useEffect } from "react";
import { getSettings, infer } from "../../../extension/ai.js";
import {
  discover,
  type DiscoveryResult,
} from "../../../shared/integrations/discovery";
import type { Reference } from "../../../shared/integrations/discovery/package-docs";
import { hasOperations } from "../../../shared/integrations/discovery/model";
import type { Draft } from "../../../shared/integrations/contracts";

export function Discovery({
  initialUrl,
  onBrowse,
  busy,
  run,
  clear,
  accept,
}: {
  initialUrl?: string;
  onBrowse: (value: boolean) => void;
  busy: boolean;
  run: (work: () => Promise<void>) => Promise<void>;
  clear: () => void;
  accept: (draft: Draft, index?: string) => void;
}) {
  const [url, setUrl] = useState(initialUrl ?? "");
  const [page, setPage] = useState<DiscoveryResult>();
  const [links, setLinks] = useState<string[]>([]);
  const [found, setFound] = useState<Draft>();
  const [ids, setIds] = useState<string[]>([]);
  const [reference, setReference] = useState<Reference>();
  const [status, setStatus] = useState("");

  const [manual, setManual] = useState(false);
  const [filter, setFilter] = useState("");
  const started = useRef(false);
  useEffect(() => {
    if (initialUrl && !started.current) {
      started.current = true;
      void run(async () => {
        try {
          await inspect(initialUrl);
        } catch (e) {
          onBrowse(false);
          throw e;
        }
      });
    }
  }, [initialUrl]);
  const host =
    page && new URL(page.source.url).hostname.replace(/^(www|api)\./, "");
  const sameSite = page?.links.some(
    (link) => new URL(link).origin === new URL(page.source.url).origin,
  );
  const direct = page && !page.draft && hasOperations(page.source);
  const ready = page && (page.links.length > 0 || direct || page.draft);
  const visible =
    page?.links.filter((link) =>
      link
        .toLowerCase()
        .replace(/[-_]/g, " ")
        .includes(filter.trim().toLowerCase()),
    ) ?? [];
  function reset() {
    setReference(undefined);

    setManual(false);
    setFilter("");
    clear();
    setPage(undefined);
    onBrowse(false);
    setFound(undefined);
    setLinks([]);
  }
  function review(draft: Draft) {
    if (
      !draft.candidate.operations?.length ||
      draft.candidate.operations.some(
        (o) =>
          !o ||
          typeof o.id !== "string" ||
          typeof o.path !== "string" ||
          typeof o.method !== "string",
      )
    ) {
      accept(draft);
      return;
    }
    setFound(draft);
    setIds(
      draft.candidate.operations
        .filter((o) => o.effect === "read" && o.method === "GET")
        .map((o) => o.id),
    );
  }
  async function inspect(address: string, ref?: Reference) {
    setStatus("Looking for public API documentation…");
    reset();

    let result = await discover(
      /^https?:\/\//i.test(address) ? address : "https://" + address,
    );
    if (result.references?.length === 1) {
      const candidate = result.references[0]!;
      setStatus(
        "Checking public documentation on " + new URL(candidate.url).host + "…",
      );
      try {
        const index = await discover(candidate.url);
        if (index.links.length || index.draft || hasOperations(index.source)) {
          result = index;
          ref = candidate;
        }
      } catch {
        // Keep the suggested address available for a manual retry.
      }
    }
    if (
      !result.links.some(
        (link) => new URL(link).origin === new URL(result.source.url).origin,
      )
    )
      setManual(true);
    if (ref && new URL(result.source.url).origin === new URL(ref.url).origin)
      setReference(ref);
    onBrowse(
      !!(
        result.draft ||
        result.links.length ||
        result.references?.length ||
        hasOperations(result.source)
      ),
    );
    setPage(result);
    if (result.draft) review(result.draft);
  }
  async function analyze() {
    if (!page) return;
    clear();
    setFound(undefined);
    const settings = await getSettings();
    const ask = (prompt: string, system: string) =>
      infer({ settings }, { prompt, system });
    const selected = links;
    setStatus("Reading public documentation…");
    const sources = selected.length
      ? (await Promise.all(selected.map((link) => discover(link)))).map(
          (p) => p.source,
        )
      : [page.source];
    setStatus("Checking which actions are available…");
    const documented = sources.map((source) =>
      reference && new URL(source.url).origin === new URL(reference.url).origin
        ? { ...source, protocol: reference.protocol }
        : source,
    );
    review(await analyzePages(documented, ask));
  }
  return (
    <fieldset disabled={busy} className="discovery">
      {!ready && !busy && (
        <>
          <legend>Website or API documentation</legend>
          <div className="website-input">
            <Link2 size={17} />
            <input
              type="url"
              autoFocus={initialUrl === ""}
              aria-label="Public documentation URL"
              placeholder="https://example.com/docs"
              value={url}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  url.trim() &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  void run(() => inspect(url.trim(), reference));
                }
              }}
              onChange={(e) => {
                reset();
                setUrl(e.target.value);
              }}
            />
          </div>
          <button
            type="button"
            disabled={!url.trim()}
            onClick={() => void run(() => inspect(url.trim()))}
          >
            Find documentation
          </button>
          {page && !page.references?.length && (
            <p>
              We couldn’t find API documentation here. Try a direct link or
              paste it below.
            </p>
          )}
          {page?.references?.map((ref) => (
            <button
              type="button"
              key={ref.url}
              title={ref.url}
              onClick={() => void run(() => inspect(ref.url, ref))}
            >
              Check {new URL(ref.url).host}
              {page.references!.length > 1 ? new URL(ref.url).pathname : ""}
            </button>
          ))}
        </>
      )}
      {busy && (
        <p role="status" className="discovery-progress">
          {status}
        </p>
      )}
      {ready && page && !busy && (
        <>
          <div className="discovery-site">
            <ServiceIcon key={host} origin={page.source.url} name={host!} />
            <div>
              <strong>{host}</strong>
              <small>Public documentation found</small>
            </div>
            <button type="button" onClick={reset}>
              Change
            </button>
          </div>
          {!found && !page.draft && (
            <>
              {!!page.links.length && sameSite && !manual && (
                <>
                  <h3>One connection for all your apps</h3>
                  <p>
                    When you build an app, your model reads the public
                    documentation it needs. Each app declares its own actions.
                    You approve each request before it runs.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      const headers = Object.fromEntries(
                        (reference?.protocol ?? "")
                          .split("\n")
                          .filter((line) => /^x-/i.test(line))
                          .map((line) => line.split(": ")),
                      );
                      accept(
                        {
                          candidate: {
                            id: host!.split(".")[0],
                            origin: new URL(page.source.url).origin,
                            auth: reference?.protocol.includes(
                              "Authentication: Bearer",
                            )
                              ? "bearer"
                              : "none",
                            headers,
                            operations: [],
                          },
                          issues: [],
                          evidence: {},
                        },
                        page.source.url,
                      );
                    }}
                  >
                    Set up connection
                  </button>
                </>
              )}
              {!!page.links.length && manual && (
                <>
                  <h3>Choose documentation</h3>
                  <p>
                    Select pages to import a fixed set of actions. This won’t
                    grant access to your account.
                  </p>
                  {page.links.length > 6 && (
                    <input
                      type="search"
                      placeholder="Filter pages"
                      aria-label="Filter pages"
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                    />
                  )}
                  <div className="stage-list">
                    {!visible.length && <p>No matching pages</p>}
                    {visible.map((link) => (
                      <div className="reference" key={link}>
                        <label>
                          <input
                            type="checkbox"
                            checked={links.includes(link)}

                            onChange={(e) => {
                              clear();
                              setLinks(
                                e.target.checked
                                  ? [...links, link]
                                  : links.filter((x) => x !== link),
                              );
                            }}
                          />
                          <span title={link}>
                            {new URL(link).pathname
                              .split("/")
                              .filter(Boolean)
                              .at(-1)
                              ?.replace(/[-_]/g, " ") || new URL(link).host}
                            {new URL(link).host !==
                              new URL(page.source.url).host && (
                              <small>{new URL(link).host}</small>
                            )}
                          </span>
                        </label>
                        <button
                          type="button"
                          aria-label={"Open " + link}
                          onClick={() =>
                            void run(() => inspect(link, reference))
                          }
                        >
                          <ChevronRight size={16} />
                        </button>
                      </div>
                    ))}
                  </div>
                  <button
                    type="button"
                    disabled={!links.length && !direct}
                    onClick={() => void run(analyze)}
                  >
                    {links.length
                      ? "Analyze " +
                        links.length +
                        (links.length === 1 ? " page" : " pages")
                      : direct
                        ? "Analyze this index"
                        : "Select pages"}
                  </button>
                </>
              )}
              {!!page.links.length && sameSite && (
                <button
                  className="alternate"
                  type="button"
                  onClick={() => {
                    clear();
                    setManual(!manual);
                  }}
                >
                  {manual
                    ? "Use shared connection"
                    : "Import specific actions instead"}
                </button>
              )}
              {!page.links.length && direct && (
                <>
                  <p>
                    Your model will read this public document to find available
                    actions. Your account stays disconnected.
                  </p>
                  <button type="button" onClick={() => void run(analyze)}>
                    Find actions
                  </button>
                </>
              )}
            </>
          )}
          {found && (
            <>
              <h3>Choose actions to review</h3>
              <p>
                Nothing will run now. Actions that change data start unchecked.
              </p>
              {found.candidate.operations?.map((op, i) => (
                <label key={i}>
                  <input
                    type="checkbox"
                    checked={ids.includes(op.id)}
                    onChange={(e) => {
                      clear();
                      setIds(
                        e.target.checked
                          ? [...ids, op.id]
                          : ids.filter((id) => id !== op.id),
                      );
                    }}
                  />{" "}
                  {op.id.replace(/[._-]/g, " ")}
                  <small>
                    {op.effect === "read" && op.method === "GET"
                      ? "Read"
                      : "Write"}{" "}
                    · {op.method} {op.path}
                  </small>
                </label>
              ))}
              {!!found.issues.length && (
                <details>
                  <summary>Import notes ({found.issues.length})</summary>
                  {found.issues.map((issue, i) => (
                    <p key={i}>{issue}</p>
                  ))}
                </details>
              )}
              <button
                type="button"
                disabled={!ids.length}
                onClick={() =>
                  accept({
                    ...found,
                    issues: [],
                    candidate: {
                      ...found.candidate,
                      operations: found.candidate.operations?.filter((o) =>
                        ids.includes(o.id),
                      ),
                    },
                  })
                }
              >
                Review selected operations
              </button>
              <button
                type="button"
                className="alternate"
                onClick={() => (page.draft ? reset() : setFound(undefined))}
              >
                Go back
              </button>
            </>
          )}
          <details className="discovery-source">
            <summary>Documentation source</summary>
            <p>{page.source.url}</p>
            {reference && <p>Found via {reference.packageName}</p>}
            {found &&
              [...new Set(Object.values(found.evidence))].map((link) => (
                <p key={link}>{link}</p>
              ))}
          </details>
        </>
      )}
    </fieldset>
  );
}
