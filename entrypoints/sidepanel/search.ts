import type { KeyboardEvent } from "react";

// Every typed word has to appear somewhere in what is known about the row.
export function matchesWords(query: string, ...about: (string | undefined)[]) {
  const text = about.join(" ").toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

// Arrows walk a menu's rows from its search box; Enter takes the first match.
export function walkRows(
  e: KeyboardEvent<HTMLElement>,
  search: HTMLInputElement | null,
  selector: string,
) {
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(selector)];
  const at = rows.indexOf(document.activeElement as HTMLElement);
  if (e.key === "Enter" && document.activeElement === search) {
    e.preventDefault();
    rows[0]?.click();
  } else if (e.key === "ArrowDown") {
    e.preventDefault();
    rows[Math.min(at + 1, rows.length - 1)]?.focus();
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    (at > 0 ? rows[at - 1] : search)?.focus();
  }
}
