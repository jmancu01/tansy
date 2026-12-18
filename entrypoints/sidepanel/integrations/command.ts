// "/connect <service>" asks to connect an API. Returns what follows the command,
// or "" when nothing does yet. A prefix of the command counts too, so the
// composer can suggest it while the user types.
export function connectCommand(draft: string) {
  const [, word = "", service = ""] =
    /^(\/\S*)\s*(.*)$/s.exec(draft.trim()) ?? [];
  if (!word || !"/connect".startsWith(word.toLowerCase())) return;
  if (!service) return "";
  return word.length === "/connect".length ? service : undefined;
}
