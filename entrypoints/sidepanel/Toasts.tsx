import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { I } from "../../extension/kit.js";
import { Icon } from "./Chat";

type Options = {
  // How to say it for more than one: "chats removed". Removals that say the
  // same share a toast, which counts them.
  many?: string;
  // How many this removal took.
  count?: number;
  // The menu it was made from. Undo leaves that menu open.
  menu?: string;
  // Runs once when Undo leaves without being pressed.
  expire?: () => void;
};
export type Tell = (
  message: string,
  undo?: () => unknown,
  options?: Options,
) => void;
type Step = {
  at: number;
  count: number;
  undo: () => unknown;
  expire?: () => void;
};
type Notice = Pick<Options, "many" | "menu"> & {
  id: number;
  message: string;
  error?: boolean;
  // What Undo takes back, oldest first.
  steps: Step[];
  // Leaving. It stays mounted while it fades.
  gone?: boolean;
};

function label({ message, many, steps }: Notice) {
  const count = steps.reduce((sum, step) => sum + step.count, 0);
  return many && count > 1 ? `${count} ${many}` : message;
}

// Every removal keeps its own Undo until the toasts have been left alone for a
// while. Messages without one replace only each other.
export function useToasts() {
  const [notices, setNotices] = useState<Notice[]>([]);
  // Two keystrokes can arrive before React renders.
  const list = useRef(notices);
  const host = useRef<HTMLDivElement>(null);
  const ids = useRef(0);
  // Since when the toasts have been left alone.
  const quiet = useRef(0);
  const raise = useRef(false);
  const work = useRef(Promise.resolve());

  const change = useCallback((next: Notice[]) => {
    list.current = next;
    setNotices(next);
  }, []);
  const show = useCallback((added: Omit<Notice, "id">) => {
    quiet.current = performance.now();
    raise.current = true;
    const same = list.current.find(
      (n) => !n.gone && n.steps.length && added.many && n.many === added.many,
    );
    if (same) {
      const steps = [...same.steps, ...added.steps].sort((a, b) => a.at - b.at);
      const merged = { ...same, ...added, steps };
      return change(list.current.map((n) => (n === same ? merged : n)));
    }
    change([
      ...list.current.filter(
        (n) => added.steps.length || n.steps.length || n.error !== added.error,
      ),
      { ...added, id: ++ids.current },
    ]);
  }, []);
  const close = useCallback((id: number) => {
    change(list.current.map((n) => (n.id === id ? { ...n, gone: true } : n)));
    setTimeout(() => change(list.current.filter((n) => n.id !== id)), 220);
  }, []);
  const report = useCallback(
    (e: unknown) =>
      show({
        message: e instanceof Error ? e.message : String(e),
        error: true,
        steps: [],
      }),
    [],
  );
  const tell = useCallback<Tell>(
    (message, undo, { many, count = 1, menu, expire } = {}) => {
      const step = undo && { at: ++ids.current, count, undo, expire };
      show({ message, many, menu, steps: step ? [step] : [] });
    },
    [],
  );

  // Newest first and one at a time: an older removal can depend on what a newer
  // one took. What could not be put back offers Undo again.
  const undo = useCallback((notice: Notice, taken: Step[]) => {
    const left = notice.steps.filter((step) => !taken.includes(step));
    quiet.current = performance.now();
    if (!left.length) close(notice.id);
    else
      change(
        list.current.map((n) =>
          n.id === notice.id ? { ...n, steps: left } : n,
        ),
      );
    work.current = work.current.then(async () => {
      const steps = [...taken];
      try {
        while (steps.length) {
          await steps.at(-1)!.undo();
          steps.pop();
        }
      } catch (error) {
        const { id, gone, ...again } = notice;
        show({ ...again, steps });
        report(error);
      }
    });
  }, []);

  useLayoutEffect(() => {
    if (!raise.current) return;
    raise.current = false;
    const el = host.current!;
    if (el.matches(":popover-open") && el.contains(document.activeElement))
      return;
    // A menu can be open in the top layer. Showing the toasts again puts them above.
    el.hidePopover();
    el.showPopover();
  }, [notices]);

  const timed = notices.some((n) => !n.gone && !n.error);
  useEffect(() => {
    if (!timed) return;
    const check = () => {
      const now = performance.now();
      if (document.hidden || host.current!.matches(":hover, :focus-within"))
        quiet.current = now;
      for (const n of list.current) {
        const life = n.steps.length ? 6000 : 4000;
        if (n.gone || n.error || now - quiet.current < life) continue;
        close(n.id);
        for (const { expire } of n.steps) expire?.();
      }
    };
    // A hidden tab checks rarely, so its time also starts over on the way back.
    const back = () => (quiet.current = performance.now());
    const timer = setInterval(check, 250);
    document.addEventListener("visibilitychange", back);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", back);
    };
  }, [timed]);

  // The toast leaves before the keyboard can walk to it. Text being written
  // keeps its own undo.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const field = e.target as HTMLInputElement;
      if (
        !(e.metaKey || e.ctrlKey) ||
        e.shiftKey ||
        e.altKey ||
        e.key.toLowerCase() !== "z" ||
        field.isContentEditable ||
        (/^(INPUT|TEXTAREA)$/.test(field.tagName) && field.value)
      )
        return;
      const latest = list.current
        .filter((n) => !n.gone && n.steps.length)
        .sort((a, b) => a.steps.at(-1)!.at - b.steps.at(-1)!.at)
        .at(-1);
      if (!latest) return;
      e.preventDefault();
      undo(latest, latest.steps.slice(-1));
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);

  const toasts = (
    <div id="toasts" ref={host} popover="manual">
      {notices.map((n) => (
        <div
          key={n.id}
          role={n.error ? "alert" : "status"}
          className={n.gone ? "toast gone" : "toast"}
          inert={n.gone}
        >
          <span>{label(n)}</span>
          {n.steps.length > 0 && (
            <button
              type="button"
              aria-keyshortcuts="Control+Z Meta+Z"
              // Chrome closes a menu on any press outside it, except on a
              // button that controls it.
              popoverTarget={n.menu}
              onClick={(e) => {
                e.preventDefault();
                undo(n, n.steps);
              }}
            >
              Undo
            </button>
          )}
          {n.error && (
            <button
              type="button"
              aria-label="Close message"
              onClick={() => close(n.id)}
            >
              <Icon html={I.x} />
            </button>
          )}
        </div>
      ))}
    </div>
  );
  return { toasts, tell, report };
}
