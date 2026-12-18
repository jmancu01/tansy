import type { CallInput, Operation, Schema } from "./types";
import { record } from "./validate";

// The operation's own schemas were checked first, so only supported keywords remain.
export function valid(schema: Schema, value: unknown, depth = 0): boolean {
  if (
    depth > 64 ||
    (Array.isArray(schema.enum) && !schema.enum.includes(value))
  )
    return false;
  if (Array.isArray(schema.anyOf))
    return schema.anyOf.some((variant) => valid(variant, value, depth + 1));
  if (!Object.keys(schema).length) return true;
  switch (schema.type) {
    case "null":
      return value === null;
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return Number.isSafeInteger(value);
    case "number":
      return Number.isFinite(value);
    case "array":
      return (
        Array.isArray(value) &&
        value.every((item) => valid(schema.items as Schema, item, depth + 1))
      );
    case "object": {
      if (!record(value)) return false;
      const props = (schema.properties ?? {}) as Record<string, Schema>;
      if (
        Array.isArray(schema.required) &&
        schema.required.some((key) => !Object.hasOwn(value, key))
      )
        return false;
      return Object.entries(value).every(([key, item]) =>
        Object.hasOwn(props, key)
          ? valid(props[key]!, item, depth + 1)
          : schema.additionalProperties !== false,
      );
    }
    default:
      return false;
  }
}

export function destination(
  origin: string,
  operation: Operation,
  input: CallInput,
) {
  const route = operation.path.replace(/\{([\w-]+)\}/g, (_, key) => {
    const value = input.path?.[key];
    if (
      typeof value !== "string" ||
      !value ||
      value === "." ||
      value === ".." ||
      /[\\/%\x00-\x1f]/.test(value)
    )
      throw new Error("INVALID_INPUT");
    return encodeURIComponent(value);
  });
  const url = new URL(route, origin);
  if (
    url.protocol !== "https:" ||
    url.origin !== origin ||
    url.pathname !== route
  )
    throw new Error("INVALID_INPUT");
  for (const [key, value] of Object.entries(input.query ?? {}))
    url.searchParams.set(key, value);
  return url;
}
