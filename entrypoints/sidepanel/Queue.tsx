// Messages written while the agent is still working. They wait at the end of
// the conversation, in the order they will be sent, and go one at a time.
import {
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Pause,
  Pencil,
  X,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { Thumbs } from "./attachments";
import { Picks, targetHost } from "./Chat";
import { References } from "./Context";
import type { Pending } from "./state";

export type Queued = Pending;

// More than this, and only the next ones are on screen.
const limit = 3;
const mac = /mac/i.test(navigator.platform);
export const keys = {
  sendNext: mac ? "⌘⇧↵" : "Ctrl+Shift+Enter",
  editLast: mac ? "⌥↑" : "Alt+↑",
};

const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
// Opened or pressed from the keyboard: nothing travels (see panel.css).
const still = () =>
  calm() || document.documentElement.hasAttribute("data-still");

// Messages that left keep their place, empty, so the others do not move.
function keep(before: string[], now: string[]) {
  const left = before.filter((id) => now.includes(id));
  return left.every((id, i) => id === now[i])
    ? [...before, ...now.slice(left.length)]
    : now;
}

// The keyboard goes on from the next message, or from the composer after the last.
function focusNear(row: Element) {
  const near = row.nextElementSibling ?? row.previousElementSibling;
  ((near ?? document.getElementById("msg")) as HTMLElement | null)?.focus();
}

export function Queue({
  items,
  busy,
  paused,
  host,
  windowId,
  held,
  editing,
  locked,
  unfold,
  remove,
  edit,
  cancel,
  sendNow,
  move,
  clear,
}: {
  items: Queued[];
  busy: boolean;
  // Nothing is sent until the person resumes.
  paused: boolean;
  // The site on screen.
  host?: string;
  windowId: number;
  // The message open in a composer, and the one open in this composer.
  held?: string;
  editing?: string;
  // Why another message cannot be edited now.
  locked?: string;
  // Shows more or less of the queue, without moving what is on screen.
  unfold: (change: () => void) => void;
  remove: (id: string) => void;
  edit: (item: Queued) => void;
  cancel: () => void;
  sendNow: (id: string) => void;
  move: (id: string, to: number) => void;
  clear: () => void;
}) {
  const section = useRef<HTMLElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const places = useRef(new Map<string, { top: number; height: number }>());
  const [all, setAll] = useState(false);
  // From the first message it touches until it leaves the queue, what the
  // pointer is aiming at stays under it.
  const [near, setNear] = useState(false);
  // Removing the pressed button can swallow its leave event, so ask where the
  // pointer went as well.
  useEffect(() => {
    if (!near) return;
    const moved = (e: PointerEvent) => {
      if (!section.current?.contains(e.target as Node)) setNear(false);
    };
    document.addEventListener("pointerover", moved);
    return () => document.removeEventListener("pointerover", moved);
  }, [near]);
  const shown = useRef<string[]>([]);
  const folds = items.length > limit;
  const ids = items.map((item) => item.id);
  const next = folds && !all ? ids.slice(0, limit - 1) : ids;
  const kept = near ? keep(shown.current, ids) : next;
  // A folded list does not grow under the pointer.
  const slots =
    near && !all && kept.length > limit
      ? kept.slice(0, shown.current.length)
      : kept;

  // The message being edited is on screen when its edit starts.
  const at = editing ? ids.indexOf(editing) : -1;
  useLayoutEffect(() => {
    if (at < 0) return;
    if (at >= next.length) unfold(() => setAll(true));
    list.current
      ?.querySelector(`[data-id="${editing}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [editing]);

  // Messages that stay glide to their new place when one leaves or moves.
  useLayoutEffect(() => {
    shown.current = slots;
    if (!items.length) setNear(false);
    const rows = [...(list.current?.children ?? [])] as HTMLElement[];
    const now = new Map(
      rows.map((row) => [
        row.dataset.id!,
        { top: row.offsetTop, height: row.offsetHeight },
      ]),
    );
    for (const row of rows) {
      const before = places.current.get(row.dataset.id!);
      const by = before ? before.top - now.get(row.dataset.id!)!.top : 0;
      if (by && !still())
        row.animate(
          [{ transform: `translateY(${by}px)` }, { transform: "none" }],
          { duration: 220, easing: "cubic-bezier(.22,1,.36,1)" },
        );
    }
    places.current = now;
  }, [slots.join()]);

  // After a move, another message is under the pointer. Until the pointer
  // moves too, its clicks go on moving the same one.
  const aim = useRef<{ id: string; x: number; y: number } | undefined>(
    undefined,
  );
  function step(id: string, by: number) {
    const to = ids.indexOf(id) + by;
    if (to < 0 || to >= ids.length) return;
    const go = () => move(id, to);
    if (to < next.length) return go();
    unfold(() => setAll(true));
    go();
  }
  function press(e: MouseEvent, id: string, by: number) {
    if (!e.detail) return step(id, by);
    const { clientX: x, clientY: y } = e;
    const last = aim.current;
    const same = last && Math.hypot(last.x - x, last.y - y) < 4;
    aim.current = { id: same ? last.id : id, x, y };
    step(aim.current.id, by);
  }

  if (!items.length) return null;
  return (
    <section
      ref={section}
      className="queue"
      aria-label="Queued messages"
      onPointerLeave={() => setNear(false)}
    >
      <ol ref={list} id="queued" onPointerEnter={() => setNear(true)}>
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
          // Buttons trade places when pressed. The second click of a double
          // click (`detail`) was not meant for the one that is there now.
          const { text, images, picks, references } = item;
          const label = text || (images.length ? "Image" : "Picked element");
          const site = targetHost(item.target?.url);
          const mine = id === editing;
          const away = !mine && id === held;
          return (
            <li
              key={id}
              data-id={id}
              data-editing={mine || undefined}
              tabIndex={0}
              aria-label={`Queued message ${i + 1} of ${items.length}, not sent: ${label}`}
              aria-current={mine || undefined}
              aria-keyshortcuts="Enter Delete Alt+ArrowUp Alt+ArrowDown Control+Enter Meta+Enter"
              onKeyDown={(e) => {
                if (mine || away || e.shiftKey) return;
                const row = e.currentTarget;
                if (e.altKey && e.key === "ArrowUp") step(id, -1);
                else if (e.altKey && e.key === "ArrowDown") step(id, 1);
                // The rest belongs to the button that has the focus.
                else if (e.target !== row) return;
                else if (e.key === "Enter" && (e.metaKey || e.ctrlKey))
                  sendNow(id);
                else if (e.key === "Enter") locked || edit(item);
                else if (e.key === "Backspace" || e.key === "Delete") {
                  focusNear(row);
                  remove(id);
                } else return;
                e.preventDefault();
              }}
            >
              <div className="unsent">
                {images.length > 0 && <Thumbs images={images} />}
                {text && <p>{text}</p>}
                {picks.length > 0 && (
                  <Picks picks={picks} windowId={windowId} />
                )}
                <References items={references ?? []} />
                {site && site !== host && (
                  <small title={item.target!.url}>{site}</small>
                )}
              </div>
              {mine || away ? (
                <div className="acts">
                  <span>
                    {mine
                      ? "Editing in the composer"
                      : "Editing in another window"}
                  </span>
                  {mine && (
                    <button
                      type="button"
                      data-ui="button"
                      data-size="small"
                      data-variant="ghost"
                      aria-label="Cancel editing"
                      onClick={(e) => e.detail < 2 && cancel()}
                    >
                      Cancel
                    </button>
                  )}
                </div>
              ) : (
                <div className="acts">
                  {items.length > 1 && (
                    <>
                      <button
                        type="button"
                        className="ib"
                        title={i ? "Move up" : "Already the next one"}
                        aria-label={"Move up " + label}
                        aria-disabled={!i || undefined}
                        onClick={(e) => press(e, id, -1)}
                      >
                        <ChevronUp size={16} />
                      </button>
                      <button
                        type="button"
                        className="ib"
                        title={
                          i < items.length - 1
                            ? "Move down"
                            : "Already the last one"
                        }
                        aria-label={"Move down " + label}
                        aria-disabled={i === items.length - 1 || undefined}
                        onClick={(e) => press(e, id, 1)}
                      >
                        <ChevronDown size={16} />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    data-ui="button"
                    data-size="small"
                    data-variant="ghost"
                    title={
                      (busy
                        ? "Stop the reply and send this now"
                        : "Send this and resume the queue") +
                      (i ? "" : ` (${keys.sendNext})`)
                    }
                    onClick={(e) => e.detail < 2 && sendNow(id)}
                  >
                    <ArrowUp size={14} />
                    Send now
                  </button>
                  <button
                    type="button"
                    className="ib"
                    title={
                      locked ??
                      "Edit in the composer" +
                        (i === items.length - 1 ? ` (${keys.editLast})` : "")
                    }
                    aria-label={"Edit queued message " + label}
                    aria-disabled={!!locked || undefined}
                    onClick={(e) => locked || (e.detail < 2 && edit(item))}
                  >
                    <Pencil size={15} />
                  </button>
                  {/* Notify the worker immediately so the next turn cannot claim a message during an exit animation. */}
                  <button
                    type="button"
                    className="ib"
                    title="Remove from queue"
                    aria-label={"Remove queued message " + label}
                    onClick={(e) => {
                      if (e.detail > 1) return;
                      if (!e.detail) focusNear(e.currentTarget.closest("li")!);
                      remove(id);
                    }}
                  >
                    <X size={16} />
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <footer>
        <span role="status">
          {paused && (
            <>
              <Pause size={14} aria-hidden />
              Queue paused
            </>
          )}
        </span>
        {items.length > 1 && !held && (
          <button
            type="button"
            data-ui="button"
            data-size="small"
            data-variant="ghost"
            onClick={clear}
          >
            Clear queue
          </button>
        )}
        {folds && (
          <button
            type="button"
            data-ui="button"
            data-size="small"
            data-variant="ghost"
            aria-expanded={all}
            aria-controls="queued"
            onClick={() => {
              if (!all) return unfold(() => setAll(true));
              setNear(false);
              unfold(() => setAll(false));
            }}
          >
            {all ? "Show fewer" : `Show all ${items.length} queued`}
            <ChevronDown size={14} />
          </button>
        )}
      </footer>
    </section>
  );
}
