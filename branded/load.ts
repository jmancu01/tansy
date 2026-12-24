import { existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseTool } from "../extension/parse.js";
import { READERS } from "../extension/readers.js";
import type { Operation, Service } from "../shared/integrations/types";
import {
  checkOperation,
  checkService,
  record,
} from "../shared/integrations/validate";

export type Theme = { accent: string; mode?: "light" | "dark" | "auto" };

// What the side panel and the welcome page know. Nothing here is secret.
export type Shell = {
  name: string;
  description: string;
  createMore: string;
  theme: Theme;
  account?: string; // what the service calls each one, e.g. "workspace"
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

const templates = resolve(import.meta.dirname, "../extension/templates");

function check(valid: unknown, message: string): asserts valid {
  if (!valid) throw Error(message);
}
const text = (value: unknown, max: number): value is string =>
  typeof value === "string" && !!value.trim() && value.length <= max;
const link = (value: unknown): value is string =>
  typeof value === "string" &&
  URL.canParse(value) &&
  new URL(value).protocol === "https:";
const json = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));

export const readBrand = (folder: string) => {
  const brand = json(join(folder, "brand.json"));
  check(record(brand), "brand.json must hold an object.");
  return brand;
};

// The brand's own folder comes first, then the templates Tansy ships.
export function readApp(folder: string, name: unknown) {
  check(
    text(name, 100) && basename(name) === name,
    'brand.json "app" must be the name of an HTML file.',
  );
  const file = [folder, templates]
    .map((place) => join(place, name))
    .find(existsSync);
  check(file, `Found no app "${name}" in the brand or in the templates.`);
  return parseTool(readFileSync(file, "utf8"));
}

// Read a brand and refuse one that could not work or that asks for more than a
// branded extension gives. The build uses only what this returns.
export function loadBrand(folder: string) {
  const brand = readBrand(folder);
  const { id, name, description, version, site, createMore, key } = brand;
  const { theme, service } = brand;
  check(
    typeof id === "string" && /^[a-z][a-z0-9-]*$/.test(id),
    'brand.json "id" takes lowercase letters, digits and hyphens.',
  );
  check(text(name, 45), 'brand.json "name" takes up to 45 characters.');
  check(
    text(description, 132),
    'brand.json "description" takes up to 132 characters.',
  );
  check(
    typeof version === "string" && /^\d+(\.\d+){0,3}$/.test(version),
    'brand.json "version" must look like 1.0.0.',
  );
  check(link(site), 'brand.json "site" must be an HTTPS address.');
  check(link(createMore), 'brand.json "createMore" must be an HTTPS address.');
  check(
    key === undefined || text(key, 1000),
    'brand.json "key" must be the public key of the extension.',
  );
  check(
    record(theme) &&
      typeof theme.accent === "string" &&
      /^#[\da-f]{6}$/i.test(theme.accent) &&
      [undefined, "light", "dark", "auto"].includes(theme.mode as undefined),
    'brand.json "theme" needs an accent like #245fd6 and an optional mode.',
  );
  checkService(service);
  const { oauth } = service;
  check(oauth, "A branded extension signs in with OAuth.");

  const list = json(join(folder, "actions.json"));
  check(Array.isArray(list), "actions.json must hold a list.");
  const operations: Record<string, Operation> = {};
  for (const operation of list) {
    checkOperation(operation);
    operations[operation.id] = operation;
  }

  const { account } = brand;
  check(
    account === undefined ||
      (record(account) &&
        ["label", "action", "list", "value", "name", "header"].every((field) =>
          text(account[field], 100),
        ) &&
        (account.detail === undefined || text(account.detail, 100)) &&
        /^[a-z0-9-]+$/.test(String(account.header)) &&
        Object.hasOwn(operations, String(account.action)) &&
        operations[String(account.action)]!.effect === "read"),
    'brand.json "account" needs label, list, value, name, a lowercase header and an action that reads.',
  );
  const choice = account as Account | undefined;

  const app = readApp(folder, brand.app);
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
        `The app asks for "${capability}". A branded extension gives only page readers and the actions in actions.json.`,
      );
  }
  const colors = theme as Theme;
  return {
    id,
    name,
    description,
    version,
    site,
    key,
    // The browser asks the person for these sites when the extension is added.
    hosts: [
      ...new Set([
        ...[service.origin, oauth.token, oauth.register].map(
          (url) => new URL(url).origin + "/*",
        ),
        ...readers.flatMap((reader) => READERS[reader].hosts),
      ]),
    ],
    shell: {
      name,
      description,
      createMore,
      theme: colors,
      ...(choice ? { account: choice.label } : {}),
    } satisfies Shell,
    app: {
      name: app.name,
      markup: app.markup,
      code: app.code,
      capabilities: app.capabilities,
      theme: colors,
      writes: list.filter((op) => op.effect === "write").map((op) => op.id),
    } satisfies App,
    access: {
      name,
      service,
      operations,
      capabilities: app.capabilities,
      ...(choice ? { account: choice } : {}),
    } satisfies Access,
  };
}
