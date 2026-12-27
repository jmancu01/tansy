// Messages written while the agent is still working. They wait on top of the
// composer, in the order they will be sent, and go one at a time.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "./Chat";
import { source } from "./attachments";
import { I } from "../../extension/kit.js";
import type { Pending } from "./state";

export type Queued = Pending;

const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
// Opened or pressed from the keyboard: nothing travels (see panel.css).
const still = () =>
  calm() || document.documentElement.hasAttribute("data-still");

const several = (names: string[]) =>
  names.length > 1 ? `${names[0]} +${names.length - 1}` : names[0];

// What the text of a message does not say: its attachments, and its site when
// it is not the one on screen.
function extras({ images, picks, references = [], target }: Queued, host?: string) {
  const site =
    target?.url && URL.canParse(target.url) ? new URL(target.url).host : "";
  return [
    site !== host && site,
    images.length > 1 && `${images.length} images`,
    several(picks.map((p) => [p.kind, p.label].filter(Boolean).join(" "))),
    several(references.map((r) => r.label)),
  ]
    .filter(Boolean)
    .join(" · ");
}

// Rows that left keep their place, empty, so the others do not move.
function keep(before: string[], now: string[]) {
  const left = before.filter((id) => now.includes(id));
  return left.every((id, i) => id === now[i])
    ? [...before, ...now.slice(left.length)]
    : now;
}

// The keyboard goes on from the next row, or from the composer after the last.
function focusNear(row: Element) {
  const near = row.nextElementSibling ?? row.previousElementSibling;
  ((near ?? document.getElementById("msg")) as HTMLElement | null)?.focus();
}

export function Queue({
  items,
  busy,
  host,
  remove,
  edit,
  sendNow,
  move,
  clear,
}: {
  items: Queued[];
  busy: boolean;
  // The site on screen.
  host?: string;
  remove: (id: string) => void;
  edit: (item: Queued) => void;
  sendNow: (id: string) => void;
  move: (id: string, to: number) => void;
  clear: () => void;
}) {
  const list = useRef<HTMLOListElement>(null);
  const places = useRef(new Map<string, { top: number; height: number }>());
  const [dragged, setDragged] = useState<string>();
  // From the first row it touches until it leaves the queue, what the pointer
  // is aiming at stays under it.
  const [held, setHeld] = useState(false);
  const section = useRef<HTMLElement>(null);
  // Removing the pressed button can swallow its leave event, so ask where the
  // pointer went as well.
  useEffect(() => {
    if (!held) return;
    const moved = (e: PointerEvent) => {
      if (!section.current?.contains(e.target as Node)) setHeld(false);
    };
    document.addEventListener("pointerover", moved);
    return () => document.removeEventListener("pointerover", moved);
  }, [held]);
  const shown = useRef<string[]>([]);
  const ids = items.map((item) => item.id);
  const slots = held && !dragged ? keep(shown.current, ids) : ids;

  // Rows that stay glide to their new place when one leaves or they are reordered.
  useLayoutEffect(() => {
    shown.current = slots;
    if (!items.length) setHeld(false);
    const rows = [...(list.current?.children ?? [])] as HTMLElement[];
    const next = new Map(
      rows.map((row) => [
        row.dataset.id!,
        { top: row.offsetTop, height: row.offsetHeight },
      ]),
    );
    for (const row of rows) {
      const before = places.current.get(row.dataset.id!);
      const by = before ? before.top - next.get(row.dataset.id!)!.top : 0;
      if (by && !still())
        row.animate(
          [{ transform: `translateY(${by}px)` }, { transform: "none" }],
          { duration: 220, easing: "cubic-bezier(.22,1,.36,1)" },
        );
    }
    places.current = next;
  }, [slots.join()]);

  if (!items.length) return null;
  return (
    <section
      ref={section}
      className="queue"
      aria-label="Queued messages"
      onPointerLeave={() => setHeld(false)}
    >
      <header>
        <h2 aria-live="polite">
          {busy ? "Up next" : "Queue paused"}
          {items.length > 1 && <small>{items.length}</small>}
        </h2>
        {items.length > 1 && (
          <button
            type="button"
            data-ui="button"
            data-size="small"
            data-variant="ghost"
            onClick={clear}
          >
            Clear
          </button>
        )}
        {/* The second click of a double click would act on the message after. */}
        <button
          type="button"
          data-ui="button"
          data-size="small"
          data-variant={busy ? undefined : "primary"}
          onClick={(e) => e.detail < 2 && sendNow(items[0]!.id)}
        >
          {busy ? "Stop and send next" : "Resume"}
        </button>
      </header>
      <ol ref={list} onPointerEnter={() => setHeld(true)}>
        {slots.map((id) => {
          const i = ids.indexOf(id);
          const item = items[i];
          if (!item)
            return (
              <li
                key={id}
                data-id={id}
                aria-hidden
                style={{ height: places.current.get(id)?.height }}
              />
            );
          const label =
            item.text || (item.images.length ? "Image" : "Picked element");
          const about = extras(item, host);
          return (
            <li
              key={id}
              data-id={id}
              data-dragged={dragged === id || undefined}
              draggable={items.length > 1}
              tabIndex={0}
              aria-label={[`${i + 1} of ${items.length}: ${label}`, about]
                .filter(Boolean)
                .join(" · ")}
              aria-keyshortcuts="Enter Delete Alt+ArrowUp Alt+ArrowDown Control+Enter Meta+Enter"
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", label);
                setDragged(id);
              }}
              onDragOver={(e) => {
                if (!dragged) return;
                e.preventDefault();
                if (dragged === id || e.currentTarget.getAnimations().length)
                  return;
                move(dragged, i);
              }}
              onDrop={(e) => dragged && e.preventDefault()}
              onDragEnd={() => setDragged(undefined)}
              onKeyDown={(e) => {
                const row = e.currentTarget;
                if (e.target !== row) return;
                if (e.altKey && e.key === "ArrowUp") move(id, i - 1);
                else if (e.altKey && e.key === "ArrowDown") move(id, i + 1);
                else if (e.key === "Enter" && (e.metaKey || e.ctrlKey))
                  sendNow(id);
                else if (e.key === "Enter") edit(item);
                else if (e.key === "Backspace" || e.key === "Delete") {
                  focusNear(row);
                  remove(id);
                } else return;
                e.preventDefault();
              }}
            >
              {items.length > 1 && <i aria-hidden>{i + 1}</i>}
              {item.images[0] && <img src={source(item.images[0])} alt="" />}
              <div onDoubleClick={() => edit(item)}>
                <span title={label}>{label}</span>
                {about && <small title={about}>{about}</small>}
              </div>
              <button
                type="button"
                className="ib"
                title="Edit"
                aria-label={"Edit queued message " + label}
                onClick={() => edit(item)}
              >
                <Icon html={I.edit} />
              </button>
              {/* Notify the worker immediately so the next turn cannot claim a row during an exit animation. */}
              <button
                type="button"
                className="ib"
                title="Remove"
                aria-label={"Remove queued message " + label}
                onClick={(e) => {
                  if (!e.detail) focusNear(e.currentTarget.closest("li")!);
                  remove(id);
                }}
              >
                <Icon html={I.x} />
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
