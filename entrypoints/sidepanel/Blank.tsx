import type { ReactNode } from "react";
import { I, sp } from "../../extension/kit.js";
import { toolIcon } from "../../extension/tool-icons.js";

const Tile = ({ html }: { html: string }) => (
  <i dangerouslySetInnerHTML={{ __html: html }} />
);

// The empty state of Apps, for a view that is only its next step. It reads
// nothing, so it also works when the panel could not start.
export function Blank({
  tiles: [left, right],
  title,
  role,
  children,
}: {
  // Names from tool-icons.js, or a mark of its own. They sit behind Tansy's.
  tiles: [string, string];
  title: string;
  role?: "alert";
  children: ReactNode;
}) {
  const draw = (tile: string) =>
    tile.startsWith("<") ? tile : toolIcon(tile, "page", 20);
  return (
    <div className="open">
      <div className="blank" role={role}>
        <div className="fan" aria-hidden="true">
          <Tile html={draw(left)} />
          <Tile html={draw(right)} />
          <Tile html={sp.mark(26)} />
        </div>
        <h1>{title}</h1>
        {children}
      </div>
    </div>
  );
}

// The design system's note, for a problem beside the work it interrupts.
export function Note({
  tone = "danger",
  children,
}: {
  // Waiting is no problem: it turns instead of warning. Ok is good news.
  tone?: "ok" | "warn" | "danger" | "waiting";
  children: ReactNode;
}) {
  return (
    <div
      className="err"
      data-ui="note"
      data-tone={tone === "waiting" ? undefined : tone}
      role={tone === "ok" || tone === "waiting" ? "status" : "alert"}
    >
      {tone === "waiting" ? (
        <i data-ui="spinner" aria-hidden="true" />
      ) : (
        <i
          data-ui="icon"
          aria-hidden="true"
          dangerouslySetInnerHTML={{ __html: tone === "ok" ? I.check : toolIcon("alert", "page", 16) }}
        />
      )}
      {children}
    </div>
  );
}
