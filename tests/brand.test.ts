import assert from "node:assert/strict";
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
import { appCalls } from "../branded/calls";
import { loadBrand, readBrand } from "../branded/load";

const harbor = resolve("tests/fixtures/brands/harbor");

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
    // Found among the templates, for another service.
    refuses({ app: "lifty.html" }, /asks for "api:lifty:/);
    refuses({ account: { label: "team" } }, /"account" needs/);
    refuses(
      {
        service: { id: "harbor", origin: "https://api.example", auth: "none" },
      },
      /signs in with OAuth/,
    );
    writeFileSync(join(folder, "brand.json"), JSON.stringify(brand));
    for (const capability of ["tabs", "pages", "api:harbor:notes.delete"]) {
      writeFileSync(
        join(folder, "notes.html"),
        `<!-- tansy {"name":"Notes","capabilities":["${capability}"]} -->`,
      );
      assert.throws(() => loadBrand(folder), /gives only page readers/);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the app reaches only its own data and its declared actions", async () => {
  const { access } = loadBrand(harbor);
  const saved: Record<string, unknown> = {
    "integration:harbor": { grant: { access: "secret" } },
  };
  const sent: unknown[] = [];
  const app = appCalls({
    access,
    runtime: {
      async execute(operation, input) {
        sent.push([(operation as { id: string }).id, input]);
        return { id: "1" };
      },
    },
    storage: {
      get: async (key: string) => ({ [key]: saved[key] }),
      set: async (items: object) => void Object.assign(saved, items),
      remove: async (keys: string | string[]) => {
        for (const key of [keys].flat()) delete saved[key];
      },
      getKeys: async () => Object.keys(saved),
    } as unknown as typeof browser.storage.local,
    readPage: async (name) => ({ name }),
    headers: async () => ({}),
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
  const account = accounts({ access, runtime, storage });
  const app = appCalls({
    access,
    runtime,
    storage,
    readPage: async () => null,
    headers: account.headers,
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
