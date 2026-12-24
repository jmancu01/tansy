// The runtime of an app and the list of capabilities are written once, in
// extension/, for every build. Lines between <full> and </full> serve only the
// full Tansy: agents, page tools and chrome.* calls. This leaves them out.
export function trim(source: string) {
  const kept: string[] = [];
  let cut = false;
  for (const line of source.split("\n")) {
    const [, end] = /^\s*\/\/ <(\/?)full>/.exec(line) ?? [];
    if (end === undefined) {
      if (!cut) kept.push(line);
      continue;
    }
    if (cut !== !!end) throw Error("A <full> part does not open and close.");
    cut = !cut;
  }
  if (cut) throw Error("A <full> part is not closed.");
  return kept.join("\n");
}
