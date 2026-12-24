import type { Operation, Schema, Service } from "./types";
import { checkOperation, checkService, record, routeKey } from "./validate";

export type Imported = {
  service: Partial<Service>;
  operations: Operation[];
  skipped: number;
  // Optional headers most actions accept, such as an account or a workspace.
  options: string[];
};

const constants = (headers: Record<string, string>) =>
  checkService({ id: "x", origin: "https://x.example", auth: "none", headers });

const object = (v: unknown): Schema => (record(v) ? v : {});
const jsonBody = (v: unknown) =>
  object(object(object(v).content)["application/json"]).schema;

export const routeId = (method: string, path: string) =>
  method.toLowerCase() + path.replace(/[^\w-]+/g, ".").replace(/\.$/, "");

function authentication(doc: Schema, security: unknown) {
  if (security === undefined || (Array.isArray(security) && !security.length))
    return "none";
  if (!Array.isArray(security) || security.length !== 1) return;
  const [key, ...rest] = Object.keys(object(security[0]));
  const scheme = object(object(object(doc.components).securitySchemes)[key!]);
  if (!rest.length && scheme.type === "http" && scheme.scheme === "bearer")
    return "bearer";
}

// Import an OpenAPI 3 document without a model. Each operation is reduced to the
// supported schema subset; one that cannot be expressed safely is skipped.
export function openApi(doc: Schema): Imported {
  if (typeof doc.openapi !== "string" || !doc.openapi.startsWith("3."))
    throw Error("Expected an OpenAPI 3 document in JSON.");
  const server =
    Array.isArray(doc.servers) &&
    doc.servers.length === 1 &&
    object(doc.servers[0]).url;
  const url =
    typeof server === "string" && URL.canParse(server)
      ? new URL(server)
      : undefined;
  const prefix = url?.pathname.replace(/\/$/, "") ?? "";
  // Only local references are expanded. Bound the work for cyclic documents.
  let budget = 20000;
  function project(raw: unknown, input: boolean, depth = 0): Schema {
    if (--budget < 0 || depth > 24) throw Error();
    let value = object(raw);
    if (typeof value.$ref === "string") {
      const key = /^#\/components\/schemas\/([\w.-]+)$/.exec(value.$ref)?.[1];
      if (!key) throw Error();
      value = object(object(object(doc.components).schemas)[key]);
      return project(value, input, depth + 1);
    }
    const { type, properties, required, items } = value;
    if (type === "object" || (type === undefined && record(properties))) {
      const fields: Schema = {};
      for (const [key, child] of Object.entries(object(properties))) {
        try {
          fields[key] = project(child, input, depth + 1);
        } catch (error) {
          // An optional field Tansy cannot describe is left out of the input.
          if (!input) fields[key] = {};
          else if (Array.isArray(required) && required.includes(key))
            throw error;
        }
      }
      return {
        type: "object",
        properties: fields,
        required: Array.isArray(required)
          ? required.filter((key) => Object.hasOwn(fields, key))
          : [],
        ...(input ? { additionalProperties: false } : {}),
      };
    }
    if (type === "array")
      return { type, items: project(items, input, depth + 1) };
    if (
      typeof type === "string" &&
      ["string", "number", "integer", "boolean", "null"].includes(type)
    )
      return Array.isArray(value.enum) ? { type, enum: value.enum } : { type };
    // Unions and untyped values pass as any JSON in a response, never in a request.
    if (input) throw Error();
    return {};
  }

  const auth = new Set<string | undefined>();
  const headers: Record<string, string> = {};
  const operations: Operation[] = [];
  const routes = new Set<string>();
  const ids = new Set<string>();
  const offered = new Map<string, number>();
  let skipped = 0;
  for (const [route, item] of Object.entries(object(doc.paths))) {
    const resource = object(item);
    for (const verb of ["get", "post", "put", "patch", "delete"]) {
      if (!Object.hasOwn(resource, verb)) continue;
      const op = object(resource[verb]);
      const method = verb.toUpperCase() as Operation["method"];
      const path = prefix + route;
      try {
        if ("servers" in resource || "servers" in op || "$ref" in resource)
          throw Error();
        const properties: Schema = {};
        const required: string[] = [];
        const params = [resource.parameters, op.parameters]
          .flatMap((list) => (Array.isArray(list) ? list : []))
          .map(object);
        for (const group of ["path", "query"]) {
          const args = params.filter((p) => p.in === group);
          if (!args.length) continue;
          const needed = args.filter((p) => p.required === true);
          properties[group] = {
            type: "object",
            properties: Object.fromEntries(
              args.map((p) => [p.name, { type: "string" }]),
            ),
            required: needed.map((p) => p.name),
            additionalProperties: false,
          };
          if (needed.length) required.push(group);
        }
        // A required header with one allowed value is a protocol constant that
        // every request can carry. Any other required header is unsupported.
        const fixed: Record<string, string> = {};
        for (const p of params) {
          if (p.in !== "header" || p.required !== true) continue;
          const name = String(p.name).toLowerCase();
          const allowed = object(p.schema).enum;
          const value =
            Array.isArray(allowed) && allowed.length === 1 && allowed[0];
          if (typeof value !== "string" || (headers[name] ?? value) !== value)
            throw Error();
          fixed[name] = value;
        }
        constants(fixed);
        if ("requestBody" in op) {
          properties.body = project(jsonBody(op.requestBody), true);
          if (object(op.requestBody).required === true) required.push("body");
        }
        const ok = Object.entries(object(op.responses)).find(([code]) =>
          /^2\d\d$/.test(code),
        );
        const id =
          typeof op.operationId === "string" &&
          /^[a-zA-Z_][\w.-]*$/.test(op.operationId)
            ? op.operationId
            : routeId(method, path);
        const summary =
          typeof op.summary === "string"
            ? op.summary.replace(/\s+/g, " ").trim()
            : "";
        const operation = {
          id,
          ...(summary && summary.length <= 80 ? { title: summary } : {}),
          method,
          path,
          effect:
            op["x-effect"] === "read" || op["x-effect"] === "write"
              ? op["x-effect"]
              : method === "GET"
                ? "read"
                : "write",
          input: {
            type: "object",
            properties,
            required,
            additionalProperties: false,
          },
          output: ok ? project(jsonBody(ok[1]), false) : {},
        };
        checkOperation(operation);
        if (ids.has(id) || routes.has(routeKey(operation))) throw Error();
        ids.add(id);
        routes.add(routeKey(operation));
        operations.push(operation);
        Object.assign(headers, fixed);
        const optional = params
          .filter((p) => p.in === "header" && p.required !== true)
          .filter((p) => object(p.schema).type === "string")
          .map((p) => String(p.name).toLowerCase());
        for (const name of new Set(optional))
          offered.set(name, (offered.get(name) ?? 0) + 1);
        auth.add(
          authentication(
            doc,
            Object.hasOwn(op, "security") ? op.security : doc.security,
          ),
        );
      } catch {
        skipped++;
      }
    }
  }
  const title = object(doc.info).title;
  return {
    service: {
      id:
        typeof title === "string"
          ? title.toLowerCase().replace(/\W+/g, "-").replace(/^-|-$/g, "")
          : undefined,
      origin: url?.origin,
      auth: auth.size === 1 ? ([...auth][0] as Service["auth"]) : undefined,
      headers,
    },
    operations,
    skipped,
    // A header on a few calls belongs to those requests, not to the connection.
    options: [...offered.keys()].filter((name) => {
      if (offered.get(name)! * 2 <= operations.length || name in headers)
        return false;
      try {
        constants({ [name]: "x" });
        return true;
      } catch {
        return false;
      }
    }),
  };
}
