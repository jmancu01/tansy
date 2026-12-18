import type { Schema } from "../contracts";

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function check(valid: unknown, message: string): asserts valid {
  if (!valid) throw new Error(message);
}

const identifier = /^[a-zA-Z_][\w.-]{0,127}$/;
const reserved = ["constructor", "__proto__", "prototype"];
function name(value: unknown): asserts value is string {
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

function schema(
  value: unknown,
  input: boolean,
  depth = 0,
): asserts value is Schema {
  check(depth <= 24 && record(value), "Missing or invalid schema");
  if (!input && depth > 0 && !Object.keys(value).length) return;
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
      name(key);
      if (input)
        check(
          !/^(?:authorization|password|cookie|(?:api|private)[_-]?key|(?:(?:access|refresh|auth|bearer)[_-]?)?token|(?:client[_-]?)?secret)$/i.test(
            key,
          ),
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

function operation(value: unknown) {
  check(record(value), "Invalid operation");
  fields(value, ["id", "method", "path", "effect", "input", "output"]);
  const { id, method, path, effect, input, output } = value;
  name(id);
  check(
    typeof method === "string" &&
      ["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method),
    "Unsupported method",
  );
  check(
    effect === "write" || effect === "read",
    "Review missing or ambiguous effect",
  );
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

// Validate the editable candidate again on approval, regardless of prior diagnostics.
export function diagnostics(value: unknown, allowEmpty = false): string[] {
  const issues: string[] = [];
  function inspect(label: string, test: () => void) {
    try {
      test();
    } catch (err) {
      issues.push(
        label + ": " + (err instanceof Error ? err.message : "Invalid value"),
      );
    }
  }
  if (!record(value)) return ["Invalid catalog"];
  inspect("Catalog", () =>
    fields(value, [
      "id",
      "origin",
      "auth",
      "revision",
      "headers",
      "operations",
    ]),
  );
  inspect("ID", () => name(value.id));
  inspect("Origin", () => {
    const origin = value.origin;
    check(
      typeof origin === "string" &&
        origin.startsWith("https://") &&
        URL.canParse(origin) &&
        new URL(origin).origin === origin,
      "Expected HTTPS origin only",
    );
  });
  inspect("Authentication", () =>
    check(
      value.auth === "none" || value.auth === "bearer",
      "Missing or unsupported authentication",
    ),
  );
  if (value.headers !== undefined)
    inspect("Headers", () => {
      check(record(value.headers), "Invalid headers");
      for (const [key, v] of Object.entries(value.headers)) {
        check(
          (/^x-[a-z0-9-]+-(workspace|tenant|organization)$/.test(key) &&
            typeof v === "string" &&
            /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v)) ||
            (/^x-[a-z0-9-]+-(contract|version)$/.test(key) &&
              typeof v === "string" &&
              /^[\w.-]{1,80}$/.test(v)),
          "Expected a protocol header or scope UUID",
        );
      }
    });
  const ops = value.operations;
  if (!Array.isArray(ops) || (!allowEmpty && !ops.length))
    return [...issues, "Select at least one operation"];
  const seen = new Set();
  const routes = new Set();
  for (const [i, op] of ops.entries())
    inspect("Operation " + (i + 1), () => {
      operation(op);
      check(!seen.has(op.id), "Duplicate operation ID");
      seen.add(op.id);
      const key = op.method + op.path.replace(/\{[^}]+\}/g, "{}");
      check(!routes.has(key), "Conflicting route");
      routes.add(key);
    });
  return issues;
}
