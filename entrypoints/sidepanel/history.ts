import { normalize, type Chat } from "./state";

// A separate side panel can be open in each window. Write only the records
// changed here, preserving unrelated chats and removals in other windows.
export function mergeHistory(stored: Chat[], before: Chat[], after: Chat[]) {
  const previous = new Map(before.map((c) => [c.id, c]));
  const kept = new Set(after.map((c) => c.id));
  const result = new Map(
    stored
      .filter((c) => !previous.has(c.id) || kept.has(c.id))
      .map((c) => [c.id, c]),
  );
  for (const chat of after) {
    if (previous.get(chat.id) !== chat) result.set(chat.id, chat);
  }
  return [...result.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function historyWriter(saved: Chat[]) {
  let before = saved;
  return (chats: Chat[]) =>
    navigator.locks.request("tansy-history", async () => {
      if (chats === before) return;
      const stored = await browser.storage.local.get("chats");
      await browser.storage.local.set({
        chats: mergeHistory(normalize(stored.chats), before, chats),
      });
      before = chats;
    });
}

// A time from `since` on, a weekday in the days before, then a date. `since` is
// today, unless the list itself says which chats are from yesterday.
export function when(at: number, since = new Date().setHours(0, 0, 0, 0)) {
  const date = new Date(at);
  if (at >= since)
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const week = new Date(since);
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
