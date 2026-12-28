import { parseTool } from "../extension/parse.js";
import { isCapability } from "../extension/capabilities.js";
import { READERS } from "../extension/readers.js";
import { serviceName } from "../shared/integrations/describe";
import type { Operation, Service } from "../shared/integrations/types";
import {
  canonical,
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
  // `account` is what the service calls each one, e.g. "workspace".
  services: { id: string; name: string; account?: string }[];
  createMore?: string; // only an extension of its own has it
  // Only in Tansy: the icon as an image address, and what the app can do.
  icon?: string;
  can?: string[];
};
export type App = {
  name: string;
  markup: string;
  code: string;
  capabilities: string[];
  theme: Theme;
  errors?: Record<string, string>; // what tk.why says, when it is not in English
  writes: string[]; // as "<service>:<operation>"
  pages?: boolean; // it needs Allow User Scripts for some of what it does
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
// A service the app uses, with a sign-in and an account of its own.
export type Connection = {
  service: Service;
  operations: Record<string, Operation>;
  account?: Account;
  // What somebody who builds with the service has to know, such as a limit that
  // a whole team shares. The chat reads it.
  notes?: string;
};
// What the worker needs to answer the app. An app with one service can name it
// here, as every package did at first. "services" holds any number, or none.
export type Access = {
  name: string;
  capabilities: string[];
  // As Chrome match patterns: where "pages" and "tabs" work, and where the
  // package's own page script runs on every visit.
  sites?: string[];
  visits?: string[];
} & (Connection | { services: Connection[] });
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
  page?: string; // a tool of surface "page", for every visit to a site
  access: Access;
  ideas?: Idea[];
};
// Something the person can add to Tansy once the app is connected. With `app` it
// is ready to use, with `prompt` the person asks for it in their own words, and
// with both the prompt adapts what is ready. The package only lists it: the site
// serves the code apart, for whoever adds it. Each one asks for its own access
// when it starts, as any app the person makes does.
export type Idea = {
  id: string;
  version: string;
  title: string;
  description: string;
  icon?: string; // for one without an app, which brings its own
  prompt?: string;
  app?: IdeaApp;
  // Services of other apps that it needs too.
  services?: IdeaService[];
};
// What the code is and asks for, checked against the code once it is here.
export type IdeaApp = {
  hash: string; // SHA-256 of the code, in hexadecimal
  surface: "page" | "panel" | "background";
  matches: string[];
  capabilities: string[];
  icon?: string; // one that ships with Tansy, by name
};
// `share` is the link of the app that connects it, on the same site.
export type IdeaService = { id: string; name: string; share: string };

export const connections = (access: Access): Connection[] =>
  "services" in access ? access.services : [access];
// The operation behind "api:<service>:<operation>".
export function operationOf(access: Access, service: string, id: string) {
  const { operations = {} } =
    connections(access).find((one) => one.service.id === service) ?? {};
  return Object.hasOwn(operations, id) ? operations[id] : undefined;
}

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

export const everySite = "*://*/*";
// The websites in the app's "matches". Chrome checks each address against them.
function pageSites(matches: string[]) {
  return matches.map((pattern) => {
    if (pattern === "<all_urls>") return everySite;
    check(
      /^(\*|https?):\/\/(\*|(\*\.)?[a-z\d-]+(\.[a-z\d-]+)*)\/\S*$/.test(
        pattern,
      ),
      `"${pattern}" is not a website pattern such as https://*.example.com/*.`,
    );
    return pattern;
  });
}

// What the headers of the package say about pages, for `access`.
export function pageAccess(html: string, page?: unknown) {
  const { capabilities, matches } = parseTool(html);
  const pages = capabilities.includes("pages");
  check(
    pages || !capabilities.includes("tabs"),
    'The app asks for "tabs" without "pages".',
  );
  if (page === undefined) return pages ? { sites: pageSites(matches) } : {};
  check(text(page, 200_000), "The page script takes up to 200 KB of HTML.");
  const visit = parseTool(page);
  check(
    visit.surface === "page" && !visit.ui && !visit.capabilities.length,
    'The page script needs "surface":"page", "ui":false and no capabilities.',
  );
  return {
    ...(pages ? { sites: pageSites(matches) } : {}),
    visits: pageSites(visit.matches),
  };
}

function checkConnection(value: unknown): Connection {
  check(record(value), "A service is missing.");
  const { service } = value;
  checkService(service);
  check(service.oauth, "A business's app signs in with OAuth.");
  check(record(value.operations), "The operations are missing.");
  const operations: Record<string, Operation> = {};
  for (const [key, operation] of Object.entries(value.operations)) {
    checkOperation(operation);
    check(operation.id === key, `Operation "${key}" has another id.`);
    operations[key] = operation;
  }
  const account = checkAccount(value.account, operations);
  const { notes } = value;
  check(
    notes === undefined || text(notes, 2000),
    '"notes" of a service take up to 2,000 characters.',
  );
  return {
    service,
    operations,
    ...(account ? { account } : {}),
    ...(notes ? { notes } : {}),
  };
}
function checkConnections(access: Record<string, unknown>) {
  const { services } = access;
  if (services === undefined) return checkConnection(access);
  check(
    Array.isArray(services) &&
      services.length <= 10 &&
      ["service", "operations", "account", "notes"].every(
        (field) => access[field] === undefined,
      ),
    '"services" is a list of up to 10, instead of "service".',
  );
  const found = services.map(checkConnection);
  check(
    new Set(found.map(({ service }) => service.id)).size === found.length,
    "Two services have the same id.",
  );
  return { services: found };
}

const versioned = (value: unknown): value is string =>
  typeof value === "string" && /^\d{1,5}(\.\d{1,5}){0,3}$/.test(value);
const slug = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(value);

export const isShare = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{4,64}$/.test(value);

export const ideaLimit = 200_000; // characters of code
// The code of an idea, as its listing describes it.
export function describeIdea(html: string): Omit<IdeaApp, "hash"> {
  const { surface, matches, capabilities, icon } = parseTool(html);
  return {
    surface: surface as IdeaApp["surface"],
    matches,
    capabilities,
    ...(icon ? { icon } : {}),
  };
}
// The file a site serves for it, and what that file holds.
export const ideaFile = (id: string) => `idea-${id}.json`;
export function readIdeaCode(value: unknown, { app, title }: Idea) {
  check(
    record(value) && value.format === 1 && text(value.html, ideaLimit),
    `“${title}” did not arrive as it should. Try again.`,
  );
  check(
    app &&
      canonical({ ...describeIdea(value.html), hash: app.hash }) ===
        canonical(app),
    `“${title}” asks for something else than its listing says.`,
  );
  return value.html;
}

const strings = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length <= 100 &&
  value.every((one) => text(one, 300));
const serviceIn = (capability: string) => /^api:([^:]+):/.exec(capability)?.[1];

function checkIdea(value: unknown, actions: Set<string>, own: string[]): Idea {
  check(record(value) && slug(value.id), "An idea needs an id like my-idea.");
  const { id, version, title, description, icon, prompt, app, services } =
    value;
  function says(valid: unknown, problem: string): asserts valid {
    check(valid, `Idea "${id}" ${problem}`);
  }
  says(versioned(version), 'needs a "version" like 1.0.0.');
  says(text(title, 45), 'needs a "title" of up to 45 characters.');
  says(
    text(description, 132),
    'needs a "description" of up to 132 characters.',
  );
  says(icon === undefined || text(icon, 40), 'has an "icon" that is no name.');
  says(app !== undefined || prompt !== undefined, "needs an app or a prompt.");
  says(
    prompt === undefined || text(prompt, 2000),
    "has a prompt that is empty or over 2,000 characters.",
  );
  says(
    services === undefined ||
      (Array.isArray(services) &&
        services.length > 0 &&
        services.length <= 5 &&
        services.every(
          (one) =>
            record(one) &&
            slug(one.id) &&
            text(one.name, 45) &&
            isShare(one.share),
        )),
    'lists up to 5 "services", each with an "id", a "name" and the "share" of its link.',
  );
  const others = ((services ?? []) as IdeaService[]).map(
    ({ id, name, share }) => ({ id, name, share }),
  );
  says(
    new Set([...own, ...others.map(({ id }) => id)]).size ===
      own.length + others.length,
    "names a service twice, or one that the app already has.",
  );
  let known: IdeaApp | undefined;
  if (app !== undefined) {
    says(
      record(app) &&
        typeof app.hash === "string" &&
        /^[\da-f]{64}$/.test(app.hash) &&
        ["page", "panel", "background"].includes(String(app.surface)) &&
        strings(app.matches) &&
        strings(app.capabilities) &&
        (app.icon === undefined || text(app.icon, 40)),
      "does not say what its app is and asks for.",
    );
    const { hash, surface, matches, capabilities, icon } =
      app as unknown as IdeaApp;
    for (const capability of capabilities) {
      says(isCapability(capability), `asks for "${capability}", which is new.`);
      const service = serviceIn(capability);
      says(
        !service ||
          actions.has(capability) ||
          others.some(({ id }) => id === service),
        `asks for "${capability}", which the app does not list.`,
      );
    }
    const unused = others.find(
      ({ id }) => !capabilities.some((one) => serviceIn(one) === id),
    );
    says(
      !unused || prompt !== undefined,
      `names the service "${unused?.id}" and does not use it.`,
    );
    known = {
      hash,
      surface,
      matches,
      capabilities,
      ...(icon ? { icon } : {}),
    };
  }
  return {
    id,
    version,
    title,
    description,
    ...(icon && !known ? { icon } : {}),
    ...(prompt === undefined ? {} : { prompt }),
    ...(known ? { app: known } : {}),
    ...(others.length ? { services: others } : {}),
  };
}
// An idea that this Tansy cannot use, such as one made for a newer version, is
// left out and the app goes on. `strict` refuses it, before it is published.
function readIdeas(
  value: unknown,
  actions: Set<string>,
  own: string[],
  strict: boolean,
) {
  if (value === undefined) return [];
  if (strict)
    check(
      Array.isArray(value) && value.length <= 24,
      '"ideas" is a list of up to 24.',
    );
  const found = new Map<string, Idea>();
  for (const one of Array.isArray(value) ? value.slice(0, 24) : [])
    try {
      const idea = checkIdea(one, actions, own);
      check(!found.has(idea.id), `Two ideas have the id "${idea.id}".`);
      found.set(idea.id, idea);
    } catch (error) {
      if (strict) throw error;
    }
  return [...found.values()];
}

// Refuses an app that could not work or that asks for more than the panel of a
// business gives: pages of the sites it names, page readers and the listed
// actions of its services.
export function readPackage(value: unknown, strict = false) {
  check(record(value) && value.format === 1, "This is not a packaged app.");
  const { id, name, description, version, site, icon, html, page, access } =
    value;
  check(slug(id), '"id" takes lowercase letters, digits and hyphens.');
  check(text(name, 45), '"name" takes up to 45 characters.');
  check(text(description, 132), '"description" takes up to 132 characters.');
  check(versioned(version), '"version" must look like 1.0.0.');
  check(link(site), '"site" must be an HTTPS address.');
  check(
    text(icon, 100_000) && /^\s*(<\?xml|<!--|<svg)/.test(icon),
    "The icon must be an SVG of up to 100 KB.",
  );
  check(text(html, 600_000), "The app takes up to 600 KB of HTML.");
  const theme = checkTheme(value.theme);

  check(record(access), '"access" is missing.');
  const used = checkConnections(access);

  const app = parseTool(html);
  const readers: (keyof typeof READERS)[] = [];
  const { sites, visits }: Pick<Access, "sites" | "visits"> = pageAccess(
    html,
    page,
  );
  const services = "services" in used ? used.services : [used];
  const actions = new Set(
    services.flatMap(({ service, operations }) =>
      Object.keys(operations).map((action) => `api:${service.id}:${action}`),
    ),
  );
  for (const capability of app.capabilities) {
    if (capability === "pages" || capability === "tabs") continue;
    const reader = capability.replace(/^read:/, "");
    if (capability === "read:" + reader && Object.hasOwn(READERS, reader))
      readers.push(reader as keyof typeof READERS);
    else
      check(
        actions.has(capability),
        `The app asks for "${capability}". The panel of a business gives only pages, tabs, page readers and its listed actions.`,
      );
  }
  check(
    access.name === name &&
      JSON.stringify(access.capabilities) ===
        JSON.stringify(app.capabilities) &&
      JSON.stringify([access.sites, access.visits]) ===
        JSON.stringify([sites, visits]),
    '"access" does not match the app.',
  );
  const ideas = readIdeas(
    value.ideas,
    actions,
    services.map(({ service }) => service.id),
    strict,
  );
  // Every package with one service has its fields in this order.
  const { account, notes, ...connection } = {
    account: undefined,
    notes: undefined,
    ...used,
  };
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
    ...(page === undefined ? {} : { page: page as string }),
    access: {
      name,
      ...connection,
      capabilities: app.capabilities,
      ...(sites ? { sites } : {}),
      ...(visits ? { visits } : {}),
      ...(account ? { account } : {}),
      ...(notes ? { notes } : {}),
    } as Access,
    ...(ideas.length ? { ideas } : {}),
  };
  return {
    package: known,
    // The sites this app sends requests to or reads.
    hosts: [
      ...new Set([
        ...services.flatMap(({ service: { origin, oauth } }) =>
          [origin, oauth!.token, oauth!.register].map(
            (url) => new URL(url).origin + "/*",
          ),
        ),
        ...readers.flatMap((reader) => READERS[reader].hosts),
        ...(sites ?? []),
        ...(visits ?? []),
      ]),
    ],
    shell: {
      name,
      description,
      theme,
      services: services.map(({ service: { id }, account }) => ({
        id,
        name: serviceName(id),
        ...(account ? { account: account.label } : {}),
      })),
    } satisfies Shell,
    app: {
      name: app.name,
      markup: app.markup,
      code: app.code,
      capabilities: app.capabilities,
      theme,
      ...(app.errors ? { errors: app.errors } : {}),
      writes: services.flatMap(({ service, operations }) =>
        Object.values(operations)
          .filter((op) => op.effect === "write")
          .map((op) => `${service.id}:${op.id}`),
      ),
      ...(sites || visits ? { pages: true } : {}),
    } satisfies App,
  };
}
