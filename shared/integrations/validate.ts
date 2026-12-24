import type { Operation, Schema, Service } from "./types";

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// One text per value, whatever order its keys are in. Chrome's storage sorts them.
export const canonical = (value: unknown) =>
  JSON.stringify(value, (_, item) =>
    record(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : item,
  );

function check(valid: unknown, message: string): asserts valid {
  if (!valid) throw new Error(message);
}

const identifier = /^[a-zA-Z_][\w.-]{0,127}$/;
const reserved = ["constructor", "__proto__", "prototype"];
export function checkName(value: unknown): asserts value is string {
  check(
    typeof value === "string" &&
      identifier.test(value) &&
      !reserved.includes(value),
    "Invalid identifier",
  );
}

function fields(value: Schema, keys: string[]) {
  check(
    Object.keys(value).every((k) => keys.includes(k)),
    "Unsupported field",
  );
}

// Credentials belong to the account, never to an input field or a fixed header.
const credential =
  /^(?:authorization|password|cookie|(?:x[_-])?(?:api|private)[_-]?key|(?:(?:x|access|refresh|auth|bearer)[_-]?)*token|(?:client[_-]?)?secret)$/i;

function schema(
  value: unknown,
  input: boolean,
  depth = 0,
): asserts value is Schema {
  check(depth <= 24 && record(value), "Missing or invalid schema");
  // An empty output schema accepts any JSON.
  if (!input && !Object.keys(value).length) return;
  if (!input && Array.isArray(value.anyOf)) {
    fields(value, ["anyOf"]);
    check(value.anyOf.length > 0, "Missing response variants");
    for (const variant of value.anyOf) schema(variant, false, depth + 1);
    return;
  }
  const {
    type,
    properties = {},
    required = [],
    additionalProperties,
    items,
  } = value;
  if (type === "object") {
    fields(value, ["type", "properties", "required", "additionalProperties"]);
    check(
      record(properties) &&
        Array.isArray(required) &&
        required.every(
          (k) => typeof k === "string" && Object.hasOwn(properties, k),
        ),
      "Invalid required fields or properties",
    );
    check(
      input
        ? additionalProperties === false
        : additionalProperties === undefined ||
            typeof additionalProperties === "boolean",
      "Close input objects with additionalProperties false",
    );
    for (const [key, child] of Object.entries(properties)) {
      checkName(key);
      if (input)
        check(
          !credential.test(key),
          "Use account authentication for credentials",
        );
      schema(child, input, depth + 1);
    }
  } else if (type === "array") {
    fields(value, ["type", "items"]);
    schema(items, input, depth + 1);
  } else {
    fields(value, ["type", "enum"]);
    check(
      typeof type === "string" &&
        ["string", "number", "integer", "boolean", "null"].includes(type),
      "Unsupported schema type",
    );
    if ("enum" in value) {
      check(
        Array.isArray(value.enum) &&
          value.enum.length &&
          value.enum.every((v) =>
            type === "integer"
              ? Number.isSafeInteger(v)
              : type === "null"
                ? v === null
                : type === "number"
                  ? Number.isFinite(v)
                  : typeof v === type &&
                    (typeof v !== "string" || /^[\w.-]{1,80}$/.test(v)),
          ),
        "Unsupported enum",
      );
    }
  }
}

// Two operations are the same call when their method and path shape match.
export const routeKey = (op: Pick<Operation, "method" | "path">) =>
  op.method + " " + op.path.replace(/\{[^}]+\}/g, "{}");

export function checkOperation(value: unknown): asserts value is Operation {
  check(record(value), "Invalid operation");
  fields(value, ["id", "title", "method", "path", "effect", "input", "output"]);
  const { id, title, method, path, effect, input, output } = value;
  checkName(id);
  check(
    title === undefined ||
      (typeof title === "string" && /^\S(?:.{0,78}\S)?$/.test(title)),
    "Invalid title",
  );
  check(
    typeof method === "string" &&
      ["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method),
    "Unsupported method",
  );
  check(effect === "write" || effect === "read", "Missing effect");
  check(
    !["PUT", "PATCH", "DELETE"].includes(method) || effect === "write",
    "Mutation requires write effect",
  );
  check(
    typeof path === "string" &&
      path.startsWith("/") &&
      path
        .slice(1)
        .split("/")
        .every(
          (segment) =>
            segment !== "." &&
            segment !== ".." &&
            /^(?:[\w.~\-]+|\{[A-Za-z_][\w-]*\})$/.test(segment),
        ),
    "Unsafe route",
  );
  schema(input, true);
  schema(output, false);
  check(input.type === "object", "Expected object input");
  const props = (input.properties ?? {}) as Record<string, Schema>;
  fields(props, ["path", "query", "body"]);
  check(method !== "GET" || !props.body, "GET body unsupported");
  for (const group of [props.path, props.query]) {
    if (group)
      check(
        group.type === "object" &&
          Object.values(group.properties ?? {}).every(
            (s) => s.type === "string",
          ),
        "Expected string parameters",
      );
  }
  const params = Array.from(path.matchAll(/\{([^}]+)\}/g), (m) => m[1]);
  const route = props.path;
  check(
    Object.keys(route?.properties ?? {}).length === new Set(params).size &&
      params.every(
        (p) =>
          Array.isArray(input.required) &&
          input.required.includes("path") &&
          Array.isArray(route?.required) &&
          route.required.includes(p),
      ),
    "Path parameters must match required input",
  );
}

const httpsOrigin = (value: unknown) =>
  typeof value === "string" &&
  value.startsWith("https://") &&
  URL.canParse(value) &&
  new URL(value).origin === value;
const headerName = /^[a-z][a-z0-9-]{0,63}$/i;
const short = (value: unknown, max: number) =>
  typeof value === "string" && value.length > 0 && value.length <= max;

function checkSession(value: unknown) {
  check(record(value), "Invalid session");
  fields(value, ["site", "cookies", "headers"]);
  const { site, cookies, headers } = value;
  check(
    httpsOrigin(site) && typeof cookies === "boolean" && Array.isArray(headers),
    "Invalid session",
  );
  check(headers.length <= 12, "Invalid session");
  for (const header of headers) {
    check(record(header), "Invalid session");
    fields(header, ["name", "prefix", "from"]);
    const { name, prefix, from } = header;
    check(
      typeof name === "string" &&
        headerName.test(name) &&
        (prefix === undefined ||
          (typeof prefix === "string" && /^[A-Za-z]{1,16} $/.test(prefix))),
      "Invalid session",
    );
    if (from === undefined) continue;
    check(record(from), "Invalid session");
    fields(from, ["store", "key", "path"]);
    check(
      ["local", "session", "cookie", "meta"].includes(from.store as string) &&
        short(from.key, 300) &&
        (from.path === undefined ||
          (Array.isArray(from.path) &&
            from.path.length <= 8 &&
            from.path.every((part) => short(part, 100)))),
      "Invalid session",
    );
  }
}

const httpsAddress = (value: unknown) => {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password;
};

function checkOAuth(value: unknown) {
  check(record(value), "Invalid sign-in");
  fields(value, ["authorize", "token", "register", "scopes", "resource"]);
  const { authorize, token, register, scopes, resource } = value;
  check(
    [authorize, token, register].every(httpsAddress) &&
      (resource === undefined || httpsAddress(resource)) &&
      Array.isArray(scopes) &&
      scopes.length <= 20 &&
      scopes.every(
        (scope) => typeof scope === "string" && /^[\w.:/-]{1,80}$/.test(scope),
      ),
    "Invalid sign-in",
  );
}

export function checkService(value: unknown): asserts value is Service {
  check(record(value), "Invalid integration");
  fields(value, ["id", "origin", "auth", "headers", "session", "oauth"]);
  const { id, origin, auth, headers = {}, session, oauth } = value;
  checkName(id);
  check(
    httpsOrigin(origin),
    "Enter the API address as an HTTPS origin, such as https://api.example.com",
  );
  check(
    typeof auth === "string" &&
      ["none", "bearer", "session", "oauth"].includes(auth),
    "Unsupported authentication",
  );
  check(
    (auth === "oauth") === (oauth !== undefined),
    "A sign-in belongs to an integration that signs in with the service",
  );
  if (oauth !== undefined) checkOAuth(oauth);
  check(
    (auth === "session") === (session !== undefined),
    "A session belongs to an integration that signs in through the browser",
  );
  if (session !== undefined) checkSession(session);
  check(record(headers), "Invalid headers");
  for (const [key, text] of Object.entries(headers))
    check(
      headerName.test(key) &&
        !credential.test(key) &&
        !/^(?:host|content-|proxy-|transfer-|connection$)/i.test(key) &&
        typeof text === "string" &&
        /^[\w.:/ -]{1,120}$/.test(text),
      "Fixed headers hold protocol constants only, never credentials",
    );
}

export const routeId = (method: string, path: string) =>
  method.toLowerCase() + path.replace(/[^\w-]+/g, ".").replace(/\.$/, "");
