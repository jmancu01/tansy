import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { accounts } from "../branded/accounts";
import type { Area } from "../branded/session";
import {
  connections,
  packageLimit,
  readIdeaCode,
  readPackage,
} from "../branded/app";
import { appCalls } from "../branded/calls";
import { actionsGuide } from "../shared/integrations/store";
import { loadBrand, packBrand, readBrand } from "../branded/load";

const harbor = resolve("tests/fixtures/brands/harbor");
type Links = Parameters<typeof appCalls>[0]["links"];
type Link = Links extends Map<string, infer One> ? One : never;
const one = (
  execute: Link["runtime"]["execute"],
  link: Partial<Link> = {},
): Link => ({ runtime: { execute }, headers: async () => ({}), ...link });

test("a brand gets only the sites its service and its app need", () => {
  const { hosts } = loadBrand(harbor);
  assert.deepEqual(hosts, [
    "https://api.harbor.example/*",
    "https://login.harbor.example/*",
    "https://www.google.com/*",
    "https://www.google.com.ar/*",
  ]);
  // Without the reader, its sites are not asked for.
  const folder = mkdtempSync(join(tmpdir(), "brand-"));
  try {
    cpSync(harbor, folder, { recursive: true });
    const app = join(folder, "notes.html");
    writeFileSync(app, readFileSync(app, "utf8").replace('"read:maps",', ""));
    assert.deepEqual(loadBrand(folder).hosts, hosts.slice(0, 2));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a brand that could not work is refused before the build", () => {
  const folder = mkdtempSync(join(tmpdir(), "brand-"));
  try {
    cpSync(harbor, folder, { recursive: true });
    const brand = readBrand(folder);
    const refuses = (change: object, reason: RegExp) => {
      writeFileSync(
        join(folder, "brand.json"),
        JSON.stringify({ ...brand, ...change }),
      );
      assert.throws(() => loadBrand(folder), reason);
    };
    refuses({ id: "../x" }, /"id"/);
    refuses({ description: "x".repeat(133) }, /132 characters/);
    refuses({ theme: { accent: "pink" } }, /accent/);
    refuses({ createMore: "javascript:alert(1)" }, /HTTPS/);
    refuses({ app: "../notes.html" }, /HTML file/);
    refuses({ app: "missing.html" }, /Found no app/);
    refuses({ app: "tab-manager.html" }, /asks for "tabs"/);
    refuses({ account: { label: "team" } }, /"account" needs/);
    refuses(
      {
        service: { id: "harbor", origin: "https://api.example", auth: "none" },
      },
      /signs in with OAuth/,
    );
    writeFileSync(join(folder, "brand.json"), JSON.stringify(brand));
    for (const capability of [
      "history",
      "network",
      "api:harbor:notes.delete",
    ]) {
      writeFileSync(
        join(folder, "notes.html"),
        `<!-- tansy {"name":"Notes","capabilities":["${capability}"]} -->`,
      );
      assert.throws(
        () => loadBrand(folder),
        /gives only pages, tabs, page readers/,
      );
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a brand is packaged as one file that reads back the same", () => {
  const folder = mkdtempSync(join(tmpdir(), "brand-"));
  try {
    const file = join(folder, "app.json");
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [resolve("scripts/brand.mjs"), ...args], {
        cwd: folder,
        encoding: "utf8",
      });
    assert.equal(run(harbor, "--package", "app.json").status, 0);
    const written = readFileSync(file, "utf8");
    assert.equal(written, packBrand(harbor).app);
    const app = JSON.parse(written);
    assert.deepEqual(readPackage(app).package, app);
    assert.equal(app.format, 1);
    assert.equal(app.key, undefined);

    const both = run(harbor, "--package", "app.json", "--out", "build");
    assert.equal(both.status, 1);
    assert.match(both.stderr, /Usage/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a service can say what somebody who builds with it has to know", () => {
  const folder = mkdtempSync(join(tmpdir(), "brand-"));
  try {
    cpSync(harbor, folder, { recursive: true });
    const brand = readBrand(folder);
    const pack = (notes: unknown) => {
      writeFileSync(
        join(folder, "brand.json"),
        JSON.stringify({ ...brand, notes }),
      );
      return JSON.parse(packBrand(folder).app);
    };
    const notes = "The whole team shares ten calls a day.";
    const app = pack(notes);
    assert.equal(app.access.notes, notes);
    assert.deepEqual(readPackage(app).package, app);
    assert.equal(pack(undefined).access.notes, undefined);
    for (const wrong of ["", 1, "x".repeat(2001)])
      assert.throws(() => pack(wrong), /"notes"/);

    // The chat reads it with the actions, as information.
    const { service, operations } = app.access;
    const guide = (more: object) =>
      actionsGuide({
        integration: { ...service, operations, ...more },
        operations: Object.values(operations),
      });
    assert(guide({ notes }).includes(JSON.stringify(notes)));
    assert(!guide({}).includes("What to know"));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a brand lists ideas, and packs the code of each one apart", () => {
  const folder = mkdtempSync(join(tmpdir(), "brand-"));
  try {
    cpSync(harbor, folder, { recursive: true });
    const brand = readBrand(folder);
    const matches = ["https://dock.example/*"];
    const capabilities = ["api:harbor:notes.list"];
    const code = (more: string[] = []) =>
      `<!-- tansy ${JSON.stringify({ name: "x", icon: "clock", matches, capabilities: [...capabilities, ...more] })} --><p></p>`;
    const write = (more?: string[]) =>
      writeFileSync(join(folder, "dock.html"), code(more));
    write();
    const about = { version: "1.0.0", description: "Shows your notes." };
    const dock = { id: "dock", title: "Notes on Dock", ...about };
    const mine = { id: "mine", title: "In your product", ...about };
    const prompt = "Show my notes in my product.";
    const pier = { id: "pier", name: "Pier", share: "pier_22" };
    const pack = (...ideas: unknown[]) => {
      writeFileSync(
        join(folder, "brand.json"),
        JSON.stringify({ ...brand, ideas }),
      );
      const { app, ideas: files } = packBrand(folder);
      return { app: JSON.parse(app), files };
    };
    const { app, files } = pack(
      { ...dock, app: "dock.html" },
      { ...mine, icon: "user", prompt },
      { ...mine, id: "both", app: "dock.html", prompt },
    );
    const listed = {
      hash: createHash("sha256").update(code()).digest("hex"),
      surface: "page",
      matches,
      capabilities,
      icon: "clock",
    };
    assert.deepEqual(app.ideas, [
      { ...dock, app: listed },
      { ...mine, icon: "user", prompt },
      { ...mine, id: "both", prompt, app: listed },
    ]);
    assert(!JSON.stringify(app).includes("<p></p>"));
    assert.deepEqual(readPackage(app).package, app);
    assert.deepEqual(Object.keys(files), ["idea-dock.json", "idea-both.json"]);
    const file = JSON.parse(files["idea-dock.json"]!);
    assert.equal(readIdeaCode(file, app.ideas[0]), code());
    // An app with none is packaged as it always was.
    assert.equal(pack().app.ideas, undefined);

    // Code that asks for more than its listing says is refused.
    for (const html of [
      code(["tabs"]),
      code().replace("dock.example", "*"),
      code().replace('"name"', '"surface":"background","name"'),
    ])
      assert.throws(
        () => readIdeaCode({ ...file, html }, app.ideas[0]),
        /something else than its listing/,
      );
    for (const value of [null, {}, { format: 1 }, { ...file, format: 2 }])
      assert.throws(() => readIdeaCode(value, app.ideas[0]), /did not arrive/);

    for (const [idea, reason] of [
      [dock, /needs an app or a prompt/],
      [{ ...mine, id: "../x", prompt }, /needs an id/],
      [{ ...mine, version: "new", prompt }, /"version"/],
      [{ ...mine, title: "x".repeat(46), prompt }, /45 characters/],
      [{ ...mine, prompt: " " }, /prompt that is empty/],
      [{ ...mine, icon: 1, prompt }, /"icon"/],
      [{ ...dock, app: "../dock.html" }, /HTML file/],
      [{ ...dock, app: "dock.html", services: [pier] }, /does not use it/],
      [{ ...mine, prompt, services: [{ id: "pier" }] }, /"share"/],
      [{ ...mine, prompt, services: [{ ...pier, id: "harbor" }] }, /already/],
      [{ ...mine, prompt, services: [pier, pier] }, /twice/],
    ] as const)
      assert.throws(() => pack(idea), reason);
    assert.throws(
      () => pack({ ...mine, prompt }, { ...mine, prompt }),
      /Two ideas/,
    );
    // Its own actions have to exist. The others need the app that has them.
    write(["api:harbor:notes.delete"]);
    assert.throws(
      () => pack({ ...dock, app: "dock.html" }),
      /asks for "api:harbor:notes.delete"/,
    );
    write(["api:pier:boats.list"]);
    assert.throws(
      () => pack({ ...dock, app: "dock.html" }),
      /asks for "api:pier:boats.list"/,
    );
    const two = pack({ ...dock, app: "dock.html", services: [pier] }).app;
    assert.deepEqual(two.ideas[0].services, [pier]);

    // Tansy leaves out the ones it cannot use, and the app goes on.
    const { app: _app, ...bare } = app.ideas[0];
    const newer = (more: object) => ({ ...bare, id: "newer", ...more });
    const odd = [
      null,
      newer({ app: { ...listed, hash: "x" } }),
      newer({ app: { ...listed, surface: "window" } }),
      newer({ app: { ...listed, capabilities: ["teleport"] } }),
    ];
    assert.deepEqual(
      readPackage({ ...app, ideas: [...odd, ...app.ideas] }).package,
      app,
    );
    const { ideas: _, ...none } = app;
    for (const ideas of ["x", {}, []])
      assert.deepEqual(readPackage({ ...app, ideas }).package, none);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a packaged app that asks for too much or does not add up is refused", () => {
  const good = JSON.parse(packBrand(harbor).app);
  assert(JSON.stringify(good).length < packageLimit);
  const refuses = (change: (app: any) => void, reason: RegExp) => {
    const app = structuredClone(good);
    change(app);
    assert.throws(() => readPackage(app), reason);
  };
  for (const value of [null, [], "app", {}])
    assert.throws(() => readPackage(value), /not a packaged app/);
  refuses((app) => (app.format = 2), /not a packaged app/);
  refuses((app) => (app.id = "../x"), /"id"/);
  refuses((app) => (app.name = "x".repeat(46)), /45 characters/);
  refuses((app) => (app.version = "latest"), /"version"/);
  refuses((app) => (app.site = "http://harbor.example"), /HTTPS/);
  refuses((app) => (app.icon = "https://harbor.example/icon.svg"), /SVG/);
  refuses((app) => (app.icon = "<svg>" + "x".repeat(100_000)), /100 KB/);
  refuses((app) => (app.html += "x".repeat(600_000)), /600 KB/);
  refuses((app) => (app.theme.accent = "red;}"), /accent/);
  refuses((app) => delete app.access, /"access" is missing/);
  refuses((app) => (app.access.service.auth = "session"), /./);
  refuses((app) => (app.access.service.origin = "http://api.example"), /./);
  refuses((app) => (app.access.account.action = "notes.create"), /"account"/);
  refuses((app) => {
    const { operations } = app.access;
    operations.other = operations["notes.create"];
  }, /has another id/);
  // The sign-in screen words what `access` says, so it has to be the app's.
  refuses((app) => app.access.capabilities.pop(), /does not match/);
  refuses((app) => (app.access.services = []), /instead of "service"/);
  refuses((app) => (app.access.name = "Other"), /does not match/);
  for (const capability of ["history", "network", "api:other:notes.list"])
    refuses((app) => {
      app.html = app.html.replace('"read:maps"', `"${capability}"`);
      app.access.capabilities[0] = capability;
    }, /gives only pages, tabs, page readers/);
  // What the reader does not know goes no further.
  const extra = { ...good, key: "x", access: { ...good.access, more: 1 } };
  assert.deepEqual(readPackage(extra).package, good);
});

test("the app reaches only its own data and its declared actions", async () => {
  const { access } = loadBrand(harbor);
  const saved: Record<string, unknown> = {
    "integration:harbor": { grant: { access: "secret" } },
  };
  const sent: unknown[] = [];
  const app = appCalls({
    access,
    links: new Map([
      [
        "harbor",
        one(async (operation, input) => {
          sent.push([(operation as { id: string }).id, input]);
          return { id: "1" };
        }),
      ],
    ]),
    storage: {
      get: async (key: string) => ({ [key]: saved[key] }),
      set: async (items: object) => void Object.assign(saved, items),
      remove: async (keys: string | string[]) => {
        for (const key of [keys].flat()) delete saved[key];
      },
      getKeys: async () => Object.keys(saved),
    } as unknown as typeof browser.storage.local,
    readPage: async (name) => ({ name }),
    runPage: async () => assert.fail(),
    useTabs: async () => assert.fail(),
  });

  const input = { body: { text: "Hi" } };
  assert.deepEqual(
    await app.call("integration", {
      integrationId: "harbor",
      operationId: "notes.create",
      input,
    }),
    { id: "1" },
  );
  assert.deepEqual(sent, [["notes.create", input]]);
  assert.deepEqual(await app.call("page.read", { name: "maps" }), {
    name: "maps",
  });
  for (const [method, params] of [
    ["integration", { integrationId: "harbor", operationId: "notes.delete" }],
    ["integration", { integrationId: "other", operationId: "notes.create" }],
    ["page.read", { name: "other" }],
    ["page.run", { code: "1" }],
    ["chrome", { path: "tabs.query", args: [] }],
    ["fetch", { url: "https://api.harbor.example" }],
    ["signOut", {}],
    ["store.get", {}],
  ] as const)
    await assert.rejects(app.call(method, params));
  assert.equal(sent.length, 1);

  // A key can have any name and still never reaches the sign-in.
  assert.equal(
    await app.call("store.get", { key: "integration:harbor" }),
    undefined,
  );
  await app.call("store.set", { key: "integration:harbor", value: 1 });
  assert.equal(await app.call("store.get", { key: "integration:harbor" }), 1);
  await app.forget();
  assert.deepEqual(Object.keys(saved), ["integration:harbor"]);
});

test("an app reads only the tab the person is looking at", async () => {
  const { access } = loadBrand(harbor);
  const asked: unknown[][] = [];
  const app = appCalls({
    access,
    links: new Map([["harbor", one(async () => ({}))]]),
    storage: {} as typeof browser.storage.local,
    readPage: async (...args: unknown[]) => void asked.push(args),
    runPage: async () => assert.fail(),
    useTabs: async () => assert.fail(),
  });
  await app.call("page.read", { name: "maps", tabId: 7 });
  assert.deepEqual(asked, [["maps"]]);
  await assert.rejects(app.call("page.read", { name: "mail" }), /cannot use/);
});

test("an app runs code only on the sites its package names", async () => {
  const folder = mkdtempSync(join(tmpdir(), "brand-"));
  try {
    cpSync(harbor, folder, { recursive: true });
    const file = join(folder, "notes.html");
    const html = readFileSync(file, "utf8");
    const load = (matches?: string[]) => {
      writeFileSync(
        file,
        html.replace(
          '"capabilities":["read:maps",',
          `${matches ? `"matches":${JSON.stringify(matches)},` : ""}"capabilities":["pages",`,
        ),
      );
      return loadBrand(folder);
    };
    const sites = ["https://*.linkedin.com/*", "https://www.google.com/maps/*"];
    const { access, hosts } = load(sites);
    assert.deepEqual(access.sites, sites);
    assert.deepEqual(hosts.slice(2), sites);
    const packed = JSON.parse(packBrand(folder).app);
    assert.deepEqual(readPackage(packed).package, packed);
    // What the person agrees to is what the app's own header says.
    packed.access.sites.pop();
    assert.throws(() => readPackage(packed), /does not match/);
    delete packed.access.sites;
    assert.throws(() => readPackage(packed), /does not match/);

    // Any website, as in Tansy.
    assert.deepEqual(load().access.sites, ["*://*/*"]);
    for (const wrong of [
      "linkedin.com",
      "file:///*",
      "chrome://*/*",
      "https://*",
    ])
      assert.throws(() => load([wrong]), /not a website pattern/);

    const ran: unknown[][] = [];
    const app = appCalls({
      access,
      links: new Map([["harbor", one(async () => ({}))]]),
      storage: {} as typeof browser.storage.local,
      readPage: async () => null,
      runPage: async (...args: unknown[]) => void ran.push(args),
      useTabs: async () => assert.fail(),
    });
    // Never the page's own world, and another tab only with "tabs".
    await app.call("page.run", { code: "1", world: "MAIN" });
    assert.deepEqual(ran, [[sites, "1"]]);
    await assert.rejects(
      app.call("page.run", { code: "1", tabId: 7 }),
      /"tabs"/,
    );
    await assert.rejects(app.call("chrome", { path: "tabs.query" }), /"tabs"/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a page script runs on its own sites and leaves writes to the panel", async () => {
  const folder = mkdtempSync(join(tmpdir(), "brand-"));
  try {
    cpSync(harbor, folder, { recursive: true });
    const load = (header: object) => {
      writeFileSync(
        join(folder, "visit.html"),
        `<!-- tansy ${JSON.stringify(header)} --><script>tk.log("hi")</script>`,
      );
      return loadBrand(folder);
    };
    writeFileSync(
      join(folder, "brand.json"),
      JSON.stringify({ ...readBrand(harbor), visit: "visit.html" }),
    );
    const good = {
      name: "Visit",
      surface: "page",
      ui: false,
      matches: ["https://*.people.example/*"],
    };
    const { access, app: tool } = load(good);
    assert.deepEqual(access.visits, good.matches);
    assert.equal(access.sites, undefined);
    assert.equal(tool.pages, true);
    const packed = JSON.parse(packBrand(folder).app);
    assert.deepEqual(readPackage(packed).package, packed);
    delete packed.access.visits;
    assert.throws(() => readPackage(packed), /does not match/);
    for (const wrong of [
      { surface: "panel" },
      { ui: true },
      { capabilities: ["tabs"] },
    ])
      assert.throws(() => load({ ...good, ...wrong }), /page script needs/);

    const app = appCalls({
      access,
      links: new Map([["harbor", one(async () => ({ done: true }))]]),
      storage: { get: async () => ({}) } as unknown as Area,
      readPage: async () => assert.fail(),
      runPage: async () => assert.fail(),
      useTabs: async () => assert.fail(),
    });
    const call = (operationId: string) =>
      app.callFromPage("integration", { integrationId: "harbor", operationId });
    assert.deepEqual(await call("notes.list"), { done: true });
    await assert.rejects(call("notes.create"), /page script cannot/);
    for (const method of ["page.run", "page.read", "chrome", "store.clear", 7])
      await assert.rejects(app.callFromPage(method, {}), /page script cannot/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("an app can use several services, or none", async () => {
  const folder = mkdtempSync(join(tmpdir(), "brand-"));
  try {
    cpSync(harbor, folder, { recursive: true });
    const { service, account, ...brand } = readBrand(harbor) as Record<
      string,
      any
    >;
    const pier = {
      id: "pier-crm",
      origin: "https://api.pier.example",
      auth: "oauth",
      oauth: {
        authorize: "https://pier.example/authorize",
        token: "https://pier.example/token",
        register: "https://pier.example/register",
        scopes: [],
      },
    };
    const write = (services: unknown, capabilities: string[]) => {
      writeFileSync(
        join(folder, "brand.json"),
        JSON.stringify({ ...brand, services }),
      );
      writeFileSync(
        join(folder, "notes.html"),
        `<!-- tansy ${JSON.stringify({ name: "Notes", surface: "panel", matches: ["https://pages.example/*"], capabilities })} --><script>1</script>`,
      );
      return loadBrand(folder);
    };
    const both = [
      { service, account, actions: "actions.json" },
      { service: pier, actions: "actions.json" },
    ];
    // Operations may share an id: the service tells them apart.
    const asked = ["api:harbor:notes.create", "api:pier-crm:notes.list"];
    const { access, app, shell, hosts } = write(both, asked);
    assert.deepEqual(
      connections(access).map(({ service }) => service.id),
      ["harbor", "pier-crm"],
    );
    assert.deepEqual(shell.services, [
      { id: "harbor", name: "Harbor", account: "team" },
      { id: "pier-crm", name: "Pier Crm" },
    ]);
    assert.deepEqual(app.writes, [
      "harbor:notes.create",
      "pier-crm:notes.create",
    ]);
    assert.deepEqual(hosts, [
      "https://api.harbor.example/*",
      "https://login.harbor.example/*",
      "https://api.pier.example/*",
      "https://pier.example/*",
    ]);
    const packed = JSON.parse(packBrand(folder).app);
    assert.deepEqual(readPackage(packed).package, packed);

    // Each call goes to its own service, and one that fails is only that one.
    const sent: string[] = [];
    const calls = appCalls({
      access,
      links: new Map([
        ["harbor", one(async () => Promise.reject(Error("AUTH_EXPIRED")))],
        [
          "pier-crm",
          one(async (operation) => {
            sent.push((operation as { id: string }).id);
            return {};
          }),
        ],
      ]),
      storage: {} as Area,
      readPage: async () => null,
      runPage: async () => null,
      useTabs: async () => null,
    });
    const call = (integrationId: string, operationId: string) =>
      calls.call("integration", { integrationId, operationId, input: {} });
    await assert.rejects(call("harbor", "notes.create"), /AUTH_EXPIRED/);
    await call("pier-crm", "notes.list");
    assert.deepEqual(sent, ["notes.list"]);
    // Declared for the other service only.
    await assert.rejects(call("harbor", "notes.list"), /cannot use/);
    await assert.rejects(call("pier-crm", "notes.create"), /cannot use/);

    assert.throws(() => write([both[0], both[0]], []), /same id/);
    assert.throws(
      () => write(both, ["api:third:notes.list"]),
      /gives only pages/,
    );
    assert.throws(() => write({}, []), /"services" must be a list/);
    assert.throws(
      () => write([{ service: pier, actions: "../x.json" }], []),
      /name of a JSON file/,
    );

    const none = write([], ["pages"]);
    assert.deepEqual(connections(none.access), []);
    assert.deepEqual(none.hosts, ["https://pages.example/*"]);
    assert.deepEqual(none.shell.services, []);
    assert.throws(() => write([], asked), /gives only pages/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a person with several teams chooses one, and one is never asked", async () => {
  const { access } = loadBrand(harbor);
  const saved: Record<string, unknown> = {};
  const row = (ref: string, active = true) => ({
    id: ref,
    title: "Team " + ref,
    active,
  });
  let teams = [row("a"), row("left", false)];
  const storage = {
    get: async (key: string) => ({ [key]: saved[key] }),
    set: async (items: object) => void Object.assign(saved, items),
    remove: async (key: string) => void delete saved[key],
  } as unknown as typeof browser.storage.local;
  const sent: unknown[] = [];
  const runtime = {
    async execute(operation: unknown, _input: unknown, headers?: object) {
      const { id } = operation as { id: string };
      if (id === "teams.list") return { teams };
      sent.push([id, headers]);
      return {};
    },
  };
  const connection = connections(access)[0]!;
  const account = accounts({ connection, key: "account", runtime, storage });
  const app = appCalls({
    access,
    links: new Map([
      [
        "harbor",
        one(runtime.execute, {
          account: connection.account,
          headers: account.headers,
        }),
      ],
    ]),
    storage,
    readPage: async () => null,
    runPage: async () => null,
    useTabs: async () => assert.fail(),
  });
  const notes = () =>
    app.call("integration", {
      integrationId: "harbor",
      operationId: "notes.list",
      input: {},
    });

  await notes();
  assert.deepEqual(sent, [["notes.list", { "x-harbor-team": "a" }]]);

  // The next person has two, and the first one's choice is not theirs.
  teams = [row("b"), row("c")];
  assert.deepEqual(await account.list(), {
    choices: [
      { value: "b", name: "Team b" },
      { value: "c", name: "Team c" },
    ],
  });
  await assert.rejects(notes(), /CHOOSE_ACCOUNT/);
  await assert.rejects(account.choose("a"), /ACCESS_DENIED/);
  assert.equal(sent.length, 1);
  await account.choose("c");
  await notes();
  assert.deepEqual(sent[1], ["notes.list", { "x-harbor-team": "c" }]);

  // Two teams of the same name are told apart.
  teams.push({ ...row("d"), title: "Team c" });
  assert.deepEqual(
    (await account.list()).choices.map(({ name }) => name),
    ["Team b", "Team c (c)", "Team c (d)"],
  );
  await account.forget();
  assert.deepEqual(saved, {});
});
