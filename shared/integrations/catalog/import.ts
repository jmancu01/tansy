import type { Schema } from "../contracts";
import { record } from "./validate";

function object(v: unknown): Schema {
  return record(v) ? v : {};
}

function operationId(method: string, path: string) {
  return (
    method.toLowerCase() + path.replace(/[^\w-]+/g, ".").replace(/\.$/, "")
  );
}

function closed(properties: Schema, required: string[]) {
  return { type: "object", properties, required, additionalProperties: false };
}

function jsonBody(value: unknown) {
  return object(object(object(value).content)["application/json"]).schema;
}

function authentication(doc: Schema, security: unknown) {
  if (
    security === undefined ||
    (Array.isArray(security) && security.length === 0)
  )
    return "none";
  if (!Array.isArray(security) || security.length !== 1 || !record(security[0]))
    return;
  const keys = Object.keys(security[0]);
  if (keys.length !== 1) return;
  const scheme = object(
    object(object(doc.components).securitySchemes)[keys[0]!],
  );
  if (scheme.type === "http" && scheme.scheme === "bearer") return "bearer";
}

export function openApi(doc: Schema) {
  if (typeof doc.openapi !== "string" || !doc.openapi.startsWith("3."))
    throw Error();
  const server =
    Array.isArray(doc.servers) &&
    doc.servers.length === 1 &&
    object(doc.servers[0]).url;
  const url =
    typeof server === "string" && URL.canParse(server)
      ? new URL(server)
      : undefined;
  const origin =
    url && (server === url.origin || server === url.origin + url.pathname)
      ? url.origin
      : undefined;
  const prefix = url?.pathname.replace(/\/$/, "") ?? "";
  const auth = new Set<string | undefined>();
  const operations: Schema[] = [];
  const evidence: string[] = [];
  // Only expand local schema references. Bound expansion even for cyclic or branching documents.
  let remaining = 10000;
  function normalize(raw: unknown, depth = 0): Schema {
    if (--remaining < 0 || depth > 24) throw Error();
    const value = object(raw);
    if (typeof value.$ref === "string" && Object.keys(value).length === 1) {
      const key = /^#\/components\/schemas\/([\w.-]+)$/.exec(value.$ref)?.[1];
      return key
        ? normalize(object(object(doc.components).schemas)[key], depth + 1)
        : {};
    }
    const result = { ...value };
    for (const key of ["description", "title", "example", "examples"])
      delete result[key];
    if (record(result.properties))
      result.properties = Object.fromEntries(
        Object.entries(result.properties).map(([k, v]) => [
          k,
          normalize(v, depth + 1),
        ]),
      );
    if (result.items) result.items = normalize(result.items, depth + 1);
    return result;
  }

  for (const [route, item] of Object.entries(object(doc.paths))) {
    const resource = object(item);
    for (const [verb, raw] of Object.entries(resource)) {
      if (
        ![
          "get",
          "post",
          "put",
          "delete",
          "patch",
          "head",
          "trace",
          "options",
          "$ref",
        ].includes(verb)
      )
        continue;
      const op = object(raw);
      const method = verb.toUpperCase();
      const path = prefix + route;
      auth.add(
        authentication(
          doc,
          Object.hasOwn(op, "security") ? op.security : doc.security,
        ),
      );
      const properties: Schema = {};
      const required: string[] = [];
      let supported = !(
        "servers" in resource ||
        "servers" in op ||
        "$ref" in resource ||
        "$ref" in op
      );
      const params: Schema[] = [];
      for (const list of [resource.parameters, op.parameters]) {
        if (list === undefined) continue;
        if (!Array.isArray(list)) {
          supported = false;
          continue;
        }
        for (const p of list) {
          if (
            !record(p) ||
            (p.in !== "path" && p.in !== "query") ||
            (p.required !== undefined && typeof p.required !== "boolean") ||
            (p.style !== undefined &&
              p.style !== (p.in === "path" ? "simple" : "form")) ||
            typeof p.name !== "string"
          )
            supported = false;
          else params.push(p);
        }
      }
      for (const group of ["path", "query"]) {
        const args = params.filter((p) => p.in === group);
        if (!args.length) continue;
        const fields = Object.fromEntries(
          args.map((p) => [p.name, normalize(p.schema)]),
        );
        if (Object.keys(fields).length !== args.length) supported = false;
        const keys = args
          .filter((p) => p.required === true)
          .map((p) => String(p.name));
        properties[group] = closed(fields, keys);
        if (keys.length) required.push(group);
      }
      if ("requestBody" in op) {
        properties.body = normalize(jsonBody(op.requestBody));
        if (object(op.requestBody).required === true) required.push("body");
      }
      const responses = Object.entries(object(op.responses)).filter(([code]) =>
        /^2\d\d$/.test(code),
      );
      operations.push({
        id: op.operationId ?? operationId(method, path),
        method,
        path,
        input: supported ? closed(properties, required) : undefined,
        output:
          responses.length === 1
            ? normalize(jsonBody(responses[0]![1]))
            : undefined,
        effect: op["x-effect"],
      });
      evidence.push("paths." + route + "." + verb);
    }
  }
  const title = object(doc.info).title;
  const id =
    doc["x-id"] ??
    (typeof title === "string"
      ? title.toLowerCase().replace(/\W+/g, "-")
      : undefined);
  return {
    candidate: {
      id,
      origin,
      auth: auth.size === 1 ? [...auth][0] : undefined,
      operations,
      headers: doc["x-headers"],
    },
    evidence,
  };
}

// Unstructured text contributes route evidence only. Explicit fields are reviewable data.
export function markdown(text: string) {
  const operations: Schema[] = [];
  const evidence: string[] = [];
  const candidate: Schema = { operations };
  let op: Schema | undefined;
  const supplied = new Set<string>();
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    const field =
      /^\s*(id|origin|auth|effect|input|output)\s*:\s*(.+?)\s*$/i.exec(line);
    if (field) {
      const key = field[1]!.toLowerCase();
      const target = op ?? candidate;
      // Conflicting declarations require a reviewer to supply the final value.
      if (supplied.has(key)) {
        target[key] = null;
        continue;
      }
      supplied.add(key);
      if (key === "input" || key === "output") {
        try {
          target[key] = JSON.parse(field[2]!);
        } catch {
          target[key] = undefined;
        }
      } else target[key] = field[2];
      continue;
    }
    const route = /\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[^\s`]+)/.exec(line);
    if (!route) continue;
    const method = route[1]!,
      path = route[2]!;
    supplied.clear();
    op = { id: operationId(method, path), method, path };
    operations.push(op);
    evidence.push("Line " + (i + 1));
  }
  return { candidate, evidence };
}
