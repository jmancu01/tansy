import { parseTool } from "../extension/parse.js";
import { READERS } from "../extension/readers.js";
import type { Operation, Service } from "../shared/integrations/types";
import {
  checkOperation,
  checkService,
  record,
} from "../shared/integrations/validate";

// A business's app as one JSON file. `scripts/brand.mjs --package` writes it, a
// site serves it and Tansy opens it from a link. Both ends read it here, and
// use only what this returns.

export type Theme = { accent: string; mode?: "light" | "dark" | "auto" };

// What the panel and the welcome page know. Nothing here is secret.
export type Shell = {
  name: string;
  description: string;
  theme: Theme;
  account?: string; // what the service calls each one, e.g. "workspace"
  createMore?: string; // only an extension of its own has it
  // Only in Tansy: the icon as an image address, and what the app can do.
  icon?: string;
  can?: string;
};
export type App = {
  name: string;
  markup: string;
  code: string;
  capabilities: string[];
  theme: Theme;
  writes: string[];
};
// How a service with several workspaces per person lists them, and the header
// that names one in each call.
export type Account = {
  label: string;
  action: string;
  list: string;
  value: string;
  name: string;
  detail?: string; // tells apart accounts that share a name
  header: string;
};
// What the worker needs to answer the app.
export type Access = {
  name: string;
  service: Service;
  operations: Record<string, Operation>;
  capabilities: string[];
  account?: Account;
};
export type Package = {
  format: 1;
  version: string;
  id: string;
  name: string;
  description: string;
  site: string;
  icon: string; // SVG source
  theme: Theme;
  html: string;
  access: Access;
};

export const packageLimit = 800_000; // bytes of JSON

export function check(valid: unknown, message: string): asserts valid {
  if (!valid) throw Error(message);
}
export const text = (value: unknown, max: number): value is string =>
  typeof value === "string" && !!value.trim() && value.length <= max;
export const link = (value: unknown): value is string =>
  typeof value === "string" &&
  URL.canParse(value) &&
  new URL(value).protocol === "https:";

function checkTheme(value: unknown): Theme {
  check(
    record(value) &&
      typeof value.accent === "string" &&
      /^#[\da-f]{6}$/i.test(value.accent) &&
      [undefined, "light", "dark", "auto"].includes(value.mode as undefined),
    '"theme" needs an accent like #245fd6 and an optional mode.',
  );
  const { accent, mode } = value as Theme;
  return { accent, ...(mode ? { mode } : {}) };
}

function checkAccount(
  value: unknown,
  operations: Record<string, Operation>,
): Account | undefined {
  if (value === undefined) return;
  check(
    record(value) &&
      ["label", "action", "list", "value", "name", "header"].every((field) =>
        text(value[field], 100),
      ) &&
      (value.detail === undefined || text(value.detail, 100)) &&
      /^[a-z0-9-]+$/.test(String(value.header)) &&
      Object.hasOwn(operations, String(value.action)) &&
      operations[String(value.action)]!.effect === "read",
    '"account" needs label, list, value, name, a lowercase header and an action that reads.',
  );
  const {
    label,
    action,
    list,
    value: field,
    name,
    detail,
    header,
  } = value as Account;
  return {
    label,
    action,
    list,
    value: field,
    name,
    ...(detail ? { detail } : {}),
    header,
  };
}

// Refuses an app that could not work or that asks for more than the panel of a
// business gives: page readers and the listed actions of one service.
export function readPackage(value: unknown) {
  check(record(value) && value.format === 1, "This is not a packaged app.");
  const { id, name, description, version, site, icon, html, access } = value;
  check(
    typeof id === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(id),
    '"id" takes lowercase letters, digits and hyphens.',
  );
  check(text(name, 45), '"name" takes up to 45 characters.');
  check(text(description, 132), '"description" takes up to 132 characters.');
  check(
    typeof version === "string" && /^\d{1,5}(\.\d{1,5}){0,3}$/.test(version),
    '"version" must look like 1.0.0.',
  );
  check(link(site), '"site" must be an HTTPS address.');
  check(
    text(icon, 100_000) && /^\s*(<\?xml|<!--|<svg)/.test(icon),
    "The icon must be an SVG of up to 100 KB.",
  );
  check(text(html, 600_000), "The app takes up to 600 KB of HTML.");
  const theme = checkTheme(value.theme);

  check(record(access), '"access" is missing.');
  const { service } = access;
  checkService(service);
  check(service.oauth, "A business's app signs in with OAuth.");
  check(record(access.operations), "The operations are missing.");
  const operations: Record<string, Operation> = {};
  for (const [key, operation] of Object.entries(access.operations)) {
    checkOperation(operation);
    check(operation.id === key, `Operation "${key}" has another id.`);
    operations[key] = operation;
  }
  const account = checkAccount(access.account, operations);

  const app = parseTool(html);
  const readers: (keyof typeof READERS)[] = [];
  for (const capability of app.capabilities) {
    const reader = capability.replace(/^read:/, "");
    if (capability === "read:" + reader && Object.hasOwn(READERS, reader))
      readers.push(reader as keyof typeof READERS);
    else
      check(
        Object.keys(operations).some(
          (action) => capability === `api:${service.id}:${action}`,
        ),
        `The app asks for "${capability}". The panel of a business gives only page readers and its listed actions.`,
      );
  }
  check(
    access.name === name &&
      JSON.stringify(access.capabilities) === JSON.stringify(app.capabilities),
    '"access" does not match the app.',
  );
  const known: Package = {
    format: 1,
    version,
    id,
    name,
    description,
    site,
    icon,
    theme,
    html,
    access: {
      name,
      service,
      operations,
      capabilities: app.capabilities,
      ...(account ? { account } : {}),
    },
  };
  return {
    package: known,
    // The sites this app sends requests to or reads.
    hosts: [
      ...new Set([
        ...[service.origin, service.oauth.token, service.oauth.register].map(
          (url) => new URL(url).origin + "/*",
        ),
        ...readers.flatMap((reader) => READERS[reader].hosts),
      ]),
    ],
    shell: {
      name,
      description,
      theme,
      ...(account ? { account: account.label } : {}),
    } satisfies Shell,
    app: {
      name: app.name,
      markup: app.markup,
      code: app.code,
      capabilities: app.capabilities,
      theme,
      writes: Object.values(operations)
        .filter((op) => op.effect === "write")
        .map((op) => op.id),
    } satisfies App,
  };
}
