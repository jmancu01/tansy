import { useRef, useState } from "react";
import { I } from "../../extension/kit.js";
import { Icon, pageIcon, targetHost } from "./Chat";
import { useLibrary } from "./library";
import { matchesWords, walkRows } from "./search";
import { unfinished, type Chat, type State } from "./state";

// Today, Yesterday, then everything older. Chats arrive newest first.
function byDay(chats: Chat[], today: number, yesterday: number) {
  const days = new Map<string, Chat[]>();
  for (const chat of chats) {
    const day =
      chat.updatedAt >= today
        ? "Today"
        : chat.updatedAt >= yesterday
          ? "Yesterday"
          : "Earlier";
    days.set(day, [...(days.get(day) ?? []), chat]);
  }
  return [...days];
}

// A time today or yesterday, a weekday this week, then a date.
function when(at: number, yesterday: number) {
  const date = new Date(at);
  if (at >= yesterday)
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const week = new Date(yesterday);
  week.setDate(week.getDate() - 5);
  if (at >= week.getTime())
    return date.toLocaleDateString("en", { weekday: "short" });
  return date.toLocaleDateString("en", {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === new Date().getFullYear()
      ? {}
      : { year: "numeric" }),
  });
}

// Messages keep only the host. A local server is rarely on https.
function siteUrl(host: string) {
  const local = /^(localhost|127\.|\[::1\])/.test(host);
  return (local ? "http://" : "https://") + host + "/";
}

const siteOf = (chat: Chat) =>
  chat.messages.findLast((m) => m.role === "user" && m.site) as
    | { site: string }
    | undefined;

export function Recents({
  state,
  waiting,
  open,
  remove,
  clear,
  openApps,
  openSettings,
}: {
  state: State;
  waiting: string[];
  open: (id: string) => void;
  // Both resolve to what puts the chats back.
  remove: (id: string) => Promise<() => Promise<void>>;
  clear: () => Promise<() => Promise<void>>;
  openApps: () => void;
  openSettings: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const { chats, running } = state;
  const { tell, report } = useLibrary();
  const close = () => menu.current?.hidePopover();
  const held = unfinished(state, chats);
  async function removed(count: number, work: Promise<() => Promise<void>>) {
    try {
      const undo = await work;
      tell("Chat removed", undo, {
        many: "chats removed",
        count,
        menu: menu.current?.id,
      });
    } catch (error) {
      report(error);
    }
  }
  const today = new Date().setHours(0, 0, 0, 0);
  const yesterday = new Date(today - 1).setHours(0, 0, 0, 0);
  // People remember what they asked for or where, not only the title.
  const found = query.trim()
    ? chats.filter((c) =>
        matchesWords(
          query,
          c.title,
          ...c.messages.flatMap((m) =>
            m.role === "user" ? [m.text, m.site] : [],
          ),
        ),
      )
    : chats;

  return (
    <div
      id="recents"
      ref={menu}
      popover="auto"
      onKeyDown={(e) => walkRows(e, search.current, "li > button:not(.ib)")}
      onBeforeToggle={(e) => {
        if (e.newState === "open") setQuery("");
      }}
    >
      {chats.length > 0 && (
        <label className="find">
          <Icon html={I.search} />
          <input
            // The popover itself focuses this on open; React's autoFocus would only do it on mount.
            ref={(input) => {
              search.current = input;
              input?.setAttribute("autofocus", "");
            }}
            type="text"
            aria-label="Search chats"
            placeholder="Search chats"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      )}
      {/* The one chat history: every chat, newest first, grouped by day. */}
      <div id="past">
        {!found.length && <p>{chats.length ? "No matches" : "No chats"}</p>}
        {byDay(found, today, yesterday).map(([day, chats]) => (
          <section key={day}>
            <h2>{day}</h2>
            <ul>
              {chats.map((c) => {
                const live = running.has(c.id);
                const queued = c.queue?.length ?? 0;
                const asking = waiting.includes(c.id);
                const status = asking
                  ? "Awaiting approval"
                  : live
                    ? "Running"
                    : queued
                      ? "Paused"
                      : "";
                const target = running.get(c.id)?.url;
                const site = siteOf(c)?.site;
                const url = target ?? (site && siteUrl(site));
                return (
                  <li key={c.id}>
                    <button
                      type="button"
                      title={[
                        c.title,
                        targetHost(url),
                        status,
                        queued && `${queued} queued`,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      aria-current={c.id === state.active || undefined}
                      onClick={() => {
                        close();
                        open(c.id);
                      }}
                    >
                      {url ? (
                        <img
                          src={pageIcon(url)}
                          alt=""
                          width="16"
                          height="16"
                          loading="lazy"
                        />
                      ) : (
                        <Icon html={I.spark} />
                      )}
                      <span>
                        <span>{c.title}</span>
                        {status && (
                          <small data-status={asking ? "waiting" : status}>
                            {status}
                            {queued > 0 && ` · ${queued} queued`}
                          </small>
                        )}
                      </span>
                      {!status && (
                        <time dateTime={new Date(c.updatedAt).toISOString()}>
                          {when(c.updatedAt, yesterday)}
                        </time>
                      )}
                    </button>
                    {!status && (
                      <button
                        type="button"
                        className="ib"
                        title="Remove from history"
                        aria-label={"Remove " + c.title + " from history"}
                        onClick={(e) => {
                          // The row leaves, so focus moves to one that stays.
                          const rows = [
                            ...menu.current!.querySelectorAll<HTMLElement>(
                              "li > button:not(.ib)",
                            ),
                          ];
                          const at = rows.indexOf(
                            e.currentTarget
                              .previousElementSibling as HTMLElement,
                          );
                          (rows[at + 1] ?? rows[at - 1])?.focus();
                          void removed(1, remove(c.id));
                        }}
                      >
                        <Icon html={I.x} />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
      {/* Below the list, not in it: a long history would hide it. */}
      {chats.length > 0 && !query.trim() && (
        <button
          type="button"
          className="link"
          aria-label="Clear all"
          aria-disabled={!!held}
          title={held || undefined}
          onClick={() => {
            if (held) return;
            close();
            void removed(chats.length, clear());
          }}
        >
          <span>Clear all</span>
          {held && <small>{held}</small>}
        </button>
      )}
      <nav aria-label="Tansy">
        <button type="button" title="Apps" onClick={openApps}>
          <Icon html={I.tool} />
          Apps
        </button>
        <button type="button" title="Settings" onClick={openSettings}>
          <Icon html={I.gear} />
          Settings
        </button>
      </nav>
    </div>
  );
}
