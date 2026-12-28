import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { I } from "../../extension/kit.js";
import { parseTool } from "../../extension/parse.js";
import { matchesUrl } from "../../shared/apps";
import { appKey, type CatalogApp } from "../../shared/catalog";
import { chatReference, type Reference } from "../../shared/chat/references";
import { Icon } from "./Chat";
import { useLibrary } from "./library";
import { useLinked } from "./use-linked";
import { iconOf } from "../../shared/linked";
import type { Chat } from "./state";
import { pageFromTab } from "./tools";

const icons = { chat: I.clock, app: I.tool, tab: I.page };

function forPage(app: CatalogApp, url: string) {
  if (app.surface !== "page") return false;
  try {
    const patterns: string[] =
      app.kind === "site" ? app.matches : parseTool(app.html).matches;
    return matchesUrl(
      patterns.filter((p) => p !== "<all_urls>" && !p.includes("://*/")),
      url,
    );
  } catch {
    return false;
  }
}

// The first rows of a list, then a button that says how many it holds back.
function Some<T>({
  items,
  limit,
  kind,
  row,
}: {
  items: T[];
  limit: number;
  kind: string;
  row: (item: T) => ReactNode;
}) {
  const list = useRef<HTMLUListElement>(null);
  const [all, setAll] = useState(false);
  const rest = all ? 0 : items.length - limit;
  if (!items.length) return null;
  return (
    <>
      <ul ref={list}>
        {(rest > 0 ? items.slice(0, limit) : items).map((item, i) => (
          <li key={i}>{row(item)}</li>
        ))}
      </ul>
      {rest > 0 && (
        <button
          type="button"
          className="link"
          onClick={() => {
            flushSync(() => setAll(true));
            list.current?.children[limit]?.querySelector("button")?.focus();
          }}
        >
          Show {rest} more {rest === 1 ? kind : kind + "s"}
        </button>
      )}
    </>
  );
}

export function SiteLinks({
  page,
  chats,
  open,
  attach,
}: {
  page: { host: string; url: string };
  chats: Chat[];
  open: (id: string) => void;
  attach: (reference: Reference) => void;
}) {
  const { apps, edit } = useLibrary();
  const matching = useMemo(
    () =>
      Object.values(apps)
        .filter((app) => forPage(app, page.url))
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [apps, page.url],
  );
  const recent = chats.filter(
    (c) =>
      c.messages.some((m) => m.role === "user" && m.site === page.host) ||
      matching.some((app) => c.appKeys.includes(appKey(app))),
  );
  if (!matching.length && !recent.length) return null;
  return (
    <nav className="site-links" aria-label="On this site">
      <h2>On {page.host}</h2>
      <Some
        items={matching}
        limit={2}
        kind="app"
        row={(app) => (
          <button type="button" onClick={() => edit(appKey(app))}>
            <Icon html={I.tool} />
            <span>{app.name}</span>
            <small>App</small>
          </button>
        )}
      />
      <Some
        items={recent}
        limit={2}
        kind="chat"
        row={(c) => (
          <div>
            <button type="button" onClick={() => open(c.id)} title={c.title}>
              <Icon html={I.clock} />
              <span>{c.title}</span>
            </button>
            <button
              type="button"
              className="add-context"
              title={"Add context from " + c.title}
              aria-label={"Add context from " + c.title}
              onClick={() => attach(chatReference(c))}
            >
              <Icon html={I.plus} /> Context
            </button>
          </div>
        )}
      />
    </nav>
  );
}

// The logo of an app opened from a link, over a soft light of its own colors.
export function LinkedMark({ app }: { app: Parameters<typeof iconOf>[0] }) {
  return (
    <span className="linked-mark">
      <img src={iconOf(app)} alt="" aria-hidden="true" />
      <img src={iconOf(app)} alt="" />
    </span>
  );
}
export function LinkedLogo({
  share,
  large,
}: {
  share: string;
  large?: boolean;
}) {
  const app = useLinked()?.find((one) => one.share === share)?.app;
  if (!app) return null;
  return large ? (
    <LinkedMark app={app} />
  ) : (
    <img className="linked-logo" src={iconOf(app)} alt="" />
  );
}

export function References({
  items,
  remove,
}: {
  items: Reference[];
  remove?: (index: number) => void;
}) {
  if (!items.length) return null;
  return (
    <div className="references">
      {items.map((item, i) => (
        <span key={i} title={item.label + "\n" + item.text}>
          {item.share ? (
            <LinkedLogo share={item.share} />
          ) : (
            <Icon html={icons[item.kind]} />
          )}
          <span>{item.label}</span>
          {remove && (
            <button
              type="button"
              aria-label={"Remove context from " + item.label}
              onClick={() => remove(i)}
            >
              ×
            </button>
          )}
        </span>
      ))}
    </div>
  );
}

export function ContextPicker({
  chats,
  windowId,
  back,
  attach,
}: {
  chats: Chat[];
  windowId: number;
  back: () => void;
  attach: (reference: Reference) => void;
}) {
  const { apps } = useLibrary();
  const [query, setQuery] = useState("");
  const [tabs, setTabs] = useState<Reference[]>([]);
  useEffect(() => {
    void browser.tabs.query({ windowId, active: false }).then((list) =>
      setTabs(
        list.flatMap((tab) => {
          const page = pageFromTab(tab);
          return page
            ? [{ kind: "tab", label: page.title, text: page.url }]
            : [];
        }),
      ),
    );
  }, [windowId]);
  const matches = (name: string) =>
    name.toLowerCase().includes(query.trim().toLowerCase());
  const groups = [
    {
      name: "Chats · Brief excerpts",
      kind: "chat",
      items: chats.filter((c) => matches(c.title)).map(chatReference),
    },
    {
      name: "Apps · Description",
      kind: "app",
      items: Object.values(apps)
        .filter((a) => matches(a.name))
        .map((a): Reference => ({
          kind: "app",
          label: a.name,
          text: (
            "v" +
            a.version +
            " · " +
            (a.kind === "html"
              ? a.description || a.surface
              : a.features.map((f) => f.name).join(", "))
          ).slice(0, 1000),
        })),
    },
    {
      name: "Tabs · Title and address",
      kind: "tab",
      items: tabs.filter((t) => matches(t.label + " " + t.text)),
    },
  ].filter((group) => group.items.length);
  return (
    <>
      <div className="context-search">
        <button
          type="button"
          className="ib"
          onClick={back}
          aria-label="Back to Add"
        >
          ←
        </button>
        <input
          type="search"
          autoFocus
          placeholder="Search chats, apps and tabs"
          aria-label="Search chats, apps and tabs"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {!groups.length && <h2>No matches</h2>}
      {groups.map((group) => (
        <section key={group.name}>
          <h2>{group.name}</h2>
          <Some
            items={group.items}
            limit={8}
            kind={group.kind}
            row={(r) => (
              <button type="button" onClick={() => attach(r)} title={r.text}>
                <Icon html={icons[r.kind]} />
                <span>{r.label}</span>
              </button>
            )}
          />
        </section>
      ))}
    </>
  );
}
