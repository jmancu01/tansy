import assert from "node:assert/strict";
import { test } from "node:test";
import {
  appKey,
  catalogKey,
  isSiteKey,
  nextHtmlApp,
  readCatalog,
  readHtmlApps,
  siteKey,
  writeHtmlApps,
  writeSiteApps,
} from "../shared/catalog";
import { deleteApp, listApps, saveApp, type App } from "../shared/apps";

const site: App = {
  id: "shared-id",
  name: "Quiet page",
  version: 3,
  features: [
    {
      id: "hide",
      name: "Hide banner",
      check: { selector: ".banner", expect: "hidden" },
    },
  ],
  css: ".banner {display:none}",
  js: "",
  matches: ["https://example.org/*"],
  world: "USER_SCRIPT",
  runAt: "document_idle",
  enabled: false,
  createdAt: 100,
  updatedAt: 300,
};
const html = {
  id: site.id,
  name: "Clock",
  surface: "panel" as const,
  capabilities: ["history"],
  source: "template",
  html: '<!-- tansy {"name":"Clock","surface":"panel","capabilities":["history"]} -->',
  updatedAt: 200,
};

function setup(data: Record<string, unknown>) {
  const writes: Record<string, unknown>[] = [];
  const local = {
    async get(keys: string[]) {
      return structuredClone(
        Object.fromEntries(
          keys.filter((k) => k in data).map((k) => [k, data[k]]),
        ),
      );
    },
    async set(change: Record<string, unknown>) {
      writes.push(change);
      Object.assign(data, structuredClone(change));
    },
    async remove(keys: string[]) {
      for (const key of keys) delete data[key];
    },
  };
  const chrome = {
    storage: { local },
    userScripts: { getScripts: async () => [], configureWorld: async () => {} },
    tabs: { query: async () => [] },
  };
  Object.assign(globalThis, { chrome, browser: chrome });
  return { local, data, writes };
}

test("migration preserves both kinds with the same original ID and leaves runtime state alone", async () => {
  const { id, createdAt, updatedAt, enabled, ...revision } = site;
  const current = { ...site, previous: { ...revision, version: 2, css: "" } };
  const { features, version, ...legacy } = { ...site, id: "older" };
  const runtime = {
    approved: { [id]: ["history"] },
    running: { [id]: true },
    tokens: { [id]: "fixture" },
    ["data:" + id + ":count"]: 8,
    chats: [{ appId: id }, { toolId: id }],
  };
  const { data, writes } = setup({
    apps: [current, legacy],
    tools: { [id]: html },
    ...runtime,
  });
  const [catalog, sites, tools] = await Promise.all([
    readCatalog(),
    listApps(),
    readHtmlApps(),
  ]);
  assert.equal(writes.length, 1);
  assert.deepEqual(catalog.map(appKey), [siteKey(id), siteKey("older"), id]);
  assert(isSiteKey(siteKey(id)));
  assert(!isSiteKey(id));
  assert.deepEqual(sites, [current, { ...legacy, features: [], version: 1 }]);
  assert.deepEqual(tools[id], {
    ...html,
    version: 1,
    createdAt: html.updatedAt,
    kind: "html",
  });
  assert.deepEqual(data, {
    ...runtime,
    [catalogKey]: { version: 1, apps: catalog },
  });
  assert.deepEqual(await readCatalog(), catalog);
  assert.equal(writes.length, 1);
});

test("migration only retires the old keys after a successful write and never reimports stale records", async () => {
  const old = { apps: [site], tools: { [html.id]: html } };
  const { local, data, writes } = setup({ ...old });
  const save = local.set;
  local.set = async () => {
    throw new Error("Disk full");
  };
  await assert.rejects(readCatalog(), /Disk full/);
  assert.deepEqual(data, old);
  local.set = save;
  const migrated = await readCatalog();
  assert.equal(migrated.length, 2);
  await writeHtmlApps({});
  // The worker can exit between publishing and removing legacy storage.
  Object.assign(data, old);
  assert.deepEqual(await readHtmlApps(), {});
  assert.deepEqual(await listApps(), [site]);
  assert.deepEqual(Object.keys(data), [catalogKey]);
  assert.equal(writes.length, 2);
});

test("unsupported versions and corrupt legacy IDs fail without erasing either store", async () => {
  for (const initial of [
    { [catalogKey]: { version: 2, apps: [] }, apps: [site] },
    { apps: [site, site] },
    { tools: { wrong: html } },
  ]) {
    const { writes, data } = setup(structuredClone(initial));
    await assert.rejects(readCatalog());
    assert.equal(writes.length, 0);
    assert.deepEqual(data, initial);
  }
});

test("HTML edits and undo swap one revision and never restore runtime or permissions", () => {
  const first = nextHtmlApp(undefined, html);
  const edit = {
    ...html,
    name: "Timer",
    html: "updated",
    capabilities: [],
    surface: "background" as const,
  };
  const second = nextHtmlApp(first, edit);
  assert.equal(second.version, 2);
  assert(second.updatedAt > first.updatedAt);
  assert.equal(second.previous?.html, first.html);
  assert(!Object.hasOwn(second.previous!, "id"));
  assert(!Object.hasOwn(second.previous!, "previous"));
  const undo = nextHtmlApp(second, html, true);
  assert.equal(undo.version, 1);
  assert.equal(undo.surface, "panel");
  assert.equal(undo.html, html.html);
  assert.equal(undo.previous?.html, edit.html);
  assert(undo.updatedAt > second.updatedAt);
  const redo = nextHtmlApp(undo, edit, true);
  assert.equal(redo.version, 2);
  assert.equal(redo.createdAt, first.createdAt);
  assert.deepEqual(redo.previous, second.previous);
  const branch = nextHtmlApp(undo, { ...edit, html: "branch" });
  assert.equal(branch.version, 3);
  assert.equal(branch.previous?.version, 1);
  assert.equal(nextHtmlApp(undo, html).previous?.version, 2);
  assert.throws(() => nextHtmlApp(first, edit, true), /No previous version/);
  assert.throws(
    () => nextHtmlApp(first, { ...edit, id: "other" }),
    /ID changed/,
  );
});

test("an app remembers the idea it came from, and whether it changed since", () => {
  const from = { share: "link-1", idea: "clock", version: "1.0.0" };
  const added = nextHtmlApp(undefined, { ...html, from });
  assert.deepEqual(added.from, { ...from, at: added.updatedAt });
  const edited = nextHtmlApp(added, { ...html, html: "mine" });
  assert.deepEqual(edited.from, added.from);
  assert.notEqual(edited.from!.at, edited.updatedAt);
  const next = { ...from, version: "1.1.0" };
  const updated = nextHtmlApp(edited, { ...html, html: "new", from: next });
  assert.deepEqual(updated.from, { ...next, at: updated.updatedAt });
  assert.equal(updated.previous?.html, "mine");
  assert(!Object.hasOwn(updated.previous!, "from"));
});

test("concurrent adapter commits merge the latest opposite kind and publish SDK state atomically", async () => {
  const { writes, data } = setup({});
  const app = nextHtmlApp(undefined, html);
  const extras = {
    approved: { [html.id]: [] },
    running: { [html.id]: true },
    tokens: { [html.id]: "fixture" },
  };
  await Promise.all([
    writeHtmlApps({ [app.id]: app }, extras),
    writeSiteApps([site]),
  ]);
  assert.deepEqual(await readHtmlApps(), { [app.id]: app });
  assert.deepEqual(await listApps(), [site]);
  assert(writes.some((write) => write.running && write[catalogKey]));
  assert.deepEqual(data.running, extras.running);
  await Promise.all([writeSiteApps([]), writeHtmlApps({})]);
  assert.deepEqual(await readCatalog(), []);
});

test(
  "a long site verification leaves the catalog unlocked and a stale delete is rejected",
  { timeout: 2000 },
  async () => {
    setup({ apps: [site] });
    const locks = new Set<string>();
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        async request(key: string, action: () => Promise<unknown>) {
          assert(!locks.has(key));
          locks.add(key);
          try {
            return await action();
          } finally {
            locks.delete(key);
          }
        },
      },
    });
    const app = nextHtmlApp(undefined, html);
    const updated = await saveApp(
      { id: site.id, name: "New name" },
      {
        verify: async () => {
          assert.deepEqual([...locks], ["tansy-apps"]);
          await writeHtmlApps({ [app.id]: app });
          assert.deepEqual(await listApps(), [site]);
        },
      },
    );
    assert.equal(updated.version, 4);
    const repeated = await saveApp({
      id: site.id,
      features: [
        {
          name: "Hide banner",
          id: "hide",
          check: { expect: "hidden", selector: ".banner" },
        },
      ],
    });
    assert.equal(repeated.version, 4);
    assert.deepEqual(repeated.previous, updated.previous);
    await assert.rejects(deleteApp(site.id, site.updatedAt), /app changed/);
    assert.deepEqual(await listApps(), [repeated]);
    await deleteApp(site.id, repeated.updatedAt);
    assert.deepEqual(await readCatalog(), [app]);
  },
);
