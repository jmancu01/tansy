import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseTool } from "../extension/parse.js";
import { checkOperation, record } from "../shared/integrations/validate";
import {
  check,
  describeIdea,
  ideaFile,
  ideaLimit,
  link,
  packageLimit,
  pageAccess,
  readPackage,
  text,
} from "./app";

const templates = resolve(import.meta.dirname, "../extension/templates");
const json = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));

export const readBrand = (folder: string) => {
  const brand = json(join(folder, "brand.json"));
  check(record(brand), "brand.json must hold an object.");
  return brand;
};

// The brand's own folder comes first, then the templates Tansy ships.
function readHtml(folder: string, name: unknown) {
  check(
    text(name, 100) && basename(name) === name,
    'An "app" in brand.json must be the name of an HTML file.',
  );
  const file = [folder, templates]
    .map((place) => join(place, name))
    .find(existsSync);
  check(file, `Found no app "${name}" in the brand or in the templates.`);
  return readFileSync(file, "utf8");
}
export const readApp = (folder: string, name: unknown) =>
  parseTool(readHtml(folder, name));

// Read a brand and refuse one that could not work or that asks for more than a
// business's app gets. The build uses only what this returns.
export function loadBrand(folder: string) {
  const {
    app,
    visit,
    actions,
    createMore,
    key,
    service,
    account,
    notes,
    services,
    ideas,
    ...brand
  } = readBrand(folder);
  check(link(createMore), 'brand.json "createMore" must be an HTTPS address.');
  check(
    key === undefined || text(key, 1000),
    'brand.json "key" must be the public key of the extension.',
  );
  const operations = (file: unknown) => {
    check(
      text(file, 100) && basename(file) === file,
      '"actions" of a service must be the name of a JSON file.',
    );
    const list = json(join(folder, file));
    check(Array.isArray(list), `${file} must hold a list.`);
    for (const operation of list) checkOperation(operation);
    return Object.fromEntries(list.map((op) => [op.id, op]));
  };
  check(
    services === undefined ||
      (Array.isArray(services) &&
        services.every(record) &&
        service === undefined &&
        account === undefined &&
        notes === undefined),
    'brand.json "services" must be a list, instead of "service", "account" and "notes".',
  );
  const html = readHtml(folder, app);
  const page = visit === undefined ? undefined : readHtml(folder, visit);
  check(
    ideas === undefined || (Array.isArray(ideas) && ideas.every(record)),
    'brand.json "ideas" must be a list.',
  );
  const codes = new Map<string, string>();
  const content = {
    ...brand,
    format: 1,
    icon: readFileSync(join(folder, "icon.svg"), "utf8"),
    html,
    ...(page === undefined ? {} : { page }),
    access: {
      name: brand.name,
      ...(services
        ? {
            services: services.map(({ service, account, notes, actions }) => ({
              service,
              operations: operations(actions),
              account,
              notes,
            })),
          }
        : { service, operations: operations("actions.json"), account, notes }),
      capabilities: parseTool(html).capabilities,
      ...pageAccess(html, page),
    },
    // As in the brand itself, "app" names the file with the code.
    ideas: ideas?.map(({ app, ...idea }) => {
      if (app === undefined) return idea;
      const html = readHtml(folder, app);
      check(
        text(html, ideaLimit),
        `${app} takes up to ${ideaLimit / 1000} KB of HTML.`,
      );
      codes.set(String(idea.id), html);
      const hash = createHash("sha256").update(html).digest("hex");
      return { ...idea, app: { hash, ...describeIdea(html) } };
    }),
  };
  const read = readPackage(content, true);
  const { id, name, description, version, site, access } = read.package;
  return {
    ...read,
    codes,
    id,
    name,
    description,
    version,
    site,
    key,
    access,
    shell: { ...read.shell, createMore },
  };
}

// The files a site serves for a link that opens this app in Tansy: the app, and
// the code of each idea that has some.
export function packBrand(folder: string) {
  const { package: app, codes } = loadBrand(folder);
  const text = (value: object) => JSON.stringify(value, null, 2) + "\n";
  const file = text(app);
  check(
    Buffer.byteLength(file) <= packageLimit,
    `The packaged app takes up to ${packageLimit / 1000} KB.`,
  );
  return {
    app: file,
    ideas: Object.fromEntries(
      [...codes].map(([id, html]) => [
        ideaFile(id),
        text({ format: 1, id, html }),
      ]),
    ),
  };
}
