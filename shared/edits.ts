export type Edit = { find: string; replace: string };

// A connector from before edits does not describe them, so they come as JSON.
function parse(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    throw new Error("Pass edits as a list of {find, replace}.");
  }
}

// Change parts of a saved app without sending the rest again. Every edit must
// point at one place, so a wrong guess fails instead of changing another part.
export function applyEdits(source: string, input: unknown) {
  const edits = typeof input === "string" ? parse(input) : input;
  if (!Array.isArray(edits) || !edits.length)
    throw new Error("Pass at least one edit.");
  let result = source;
  edits.forEach((edit: Partial<Edit> | null, i) => {
    const { find, replace } = edit ?? {};
    if (typeof find !== "string" || !find || typeof replace !== "string")
      throw new Error(`Edit ${i + 1} needs find and replace as text.`);
    const at = result.indexOf(find);
    if (at < 0 || result.indexOf(find, at + 1) >= 0)
      throw new Error(
        `Edit ${i + 1} ${at < 0 ? "matches nothing" : "matches more than one place"}. Nothing was saved. ` +
          (at < 0
            ? "Copy find exactly from the current source, with its spaces and line breaks."
            : "Add surrounding text to find until it is unique."),
      );
    result = result.slice(0, at) + replace + result.slice(at + find.length);
  });
  if (result === source) throw new Error("The edits change nothing.");
  return result;
}
