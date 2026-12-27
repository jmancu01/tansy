import { describeCapability } from "../../extension/capabilities.js";
import { routeId } from "./validate";
import type { CallInput, Integration, Operation } from "./types";
import { record } from "./validate";

// Every text a consent dialog shows is built here, from the integration the
// user reviewed and from the request itself. An app never words its own prompt.
const verbs = {
  GET: "Get",
  POST: "Send",
  PUT: "Replace",
  PATCH: "Update",
  DELETE: "Delete",
};
const words = (text: string) =>
  text
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/[\W_]+/g, " ")
    .trim()
    .toLowerCase();

export const serviceName = (id: string) =>
  id.replace(/[-_.]+/g, " ").replace(/\b\w/g, (s) => s.toUpperCase());

// The service's own summary, else its operation name, else the method and the
// end of the route: "Send conferences commit", "Get entries by id".
export function actionTitle(op: Operation) {
  if (op.title) return op.title;
  const parts = op.path.split("/").filter((p) => p && !/^v\d+$/i.test(p));
  const last = parts.at(-1) ?? "";
  const text =
    op.id !== routeId(op.method, op.path)
      ? words(op.id)
      : [
          verbs[op.method],
          ...parts.filter((p) => !p.startsWith("{")).slice(-2),
          ...(last.startsWith("{") ? ["by", last] : []),
        ]
          .map(words)
          .join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Whether the match patterns cover every website.
export const everywhere = (patterns: string[]) =>
  patterns.some((pattern) => /^(<all_urls>|(\*|https?):\/\/\*\/)/.test(pattern));

export const siteOf = (pattern: string) =>
  everywhere([pattern])
    ? "every website"
    : (pattern.split("/")[2]?.replace(/^\*\./, "") ?? pattern);

export const listOf = (items: Iterable<string>) =>
  new Intl.ListFormat("en").format(new Set(items));

// One sentence per browser capability and one per integration. An action the
// library does not know counts as a change.
export function describeAccess(
  capabilities: string[],
  all: Record<string, Integration>,
  sites: string[] = ["<all_urls>"],
) {
  const lines: string[] = [];
  const effects = new Map<string, Set<string>>();
  for (const capability of capabilities) {
    const [, id, action] = /^api:([^:]+):([^:]+)$/.exec(capability) ?? [];
    if (!id || !action) {
      const about = describeCapability(capability);
      lines.push(
        capability === "pages"
          ? `${about} on ${everywhere(sites) ? "every website" : listOf(sites.map(siteOf))}`
          : about,
      );
      continue;
    }
    const known = Object.hasOwn(all, id) ? all[id]!.operations : {};
    const effect = Object.hasOwn(known, action)
      ? known[action]!.effect
      : "write";
    effects.set(id, (effects.get(id) ?? new Set()).add(effect));
  }
  for (const [id, found] of effects) {
    const name = serviceName(id);
    lines.push(
      !found.has("write")
        ? `Read ${name} data`
        : found.has("read")
          ? `Read ${name} data and ask before each change`
          : `Change ${name} data, asking each time`,
    );
  }
  return lines;
}

const identifier = /(?:^|_)(?:id|ref)$|Id$/;

// What the panel asks before a write. A list of records in the body is shown
// as rows of their readable values. The whole request is always included.
export function describeWrite(
  integration: Integration,
  op: Operation,
  input: CallInput,
) {
  const { body } = input;
  const lists = Array.isArray(body)
    ? [body]
    : record(body)
      ? Object.values(body).filter(Array.isArray)
      : [];
  const records: Record<string, unknown>[] =
    lists.find((list) => list.length && list.every(record)) ?? [];
  const rows = records.slice(0, 20).map((row) => {
    const shown = Object.entries(row).filter(
      ([key, value]) =>
        !identifier.test(key) &&
        (typeof value === "number" || (typeof value === "string" && value)),
    );
    const head = shown.find(([key]) => /name|title/i.test(key)) ?? shown[0];
    return [head, ...shown.filter((field) => field !== head)]
      .slice(0, 4)
      .map((field) => String(field?.[1] ?? "").slice(0, 120));
  });
  const readable = rows.every((row) => row[0]);
  return {
    title: actionTitle(op),
    allow: verbs[op.method],
    host: new URL(integration.origin).host,
    count: readable ? records.length : 0,
    rows: readable ? rows : [],
    raw: `${op.method} ${op.path}\n${JSON.stringify(input, null, 2)}`,
  };
}
