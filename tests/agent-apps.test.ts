import assert from "node:assert/strict";
import { test } from "node:test";
import { runTool, type ToolContext } from "../entrypoints/sidepanel/tools";
import { type HtmlApp, type SiteApp, siteKey } from "../shared/catalog";
import type { ToolReply } from "../shared/protocol";

function fixture() {
  // A folder or template can legitimately have the same raw ID as a site.
  const site: SiteApp = {
    id: "shared",
    kind: "site",
    surface: "page",
    name: "Hide cards",
    version: 1,
    createdAt: 1,
    updatedAt: 1,
    enabled: true,
    matches: ["https://news.example/*"],
    css: ".ad{display:none}",
    js: "",
    world: "USER_SCRIPT",
    features: [],
    runAt: "document_idle",
  };
  const panel: HtmlApp = {
    id: "shared",
    kind: "html",
    surface: "panel",
    name: "Clock",
    source: "chat",
    version: 2,
    createdAt: 1,
    updatedAt: 5,
    capabilities: [],
    html: '<!-- tansy {"name":"Clock","surface":"panel"} -->',
    previous: {
      version: 1,
      html: "old",
      surface: "panel",
      name: "Old",
      capabilities: [],
    },
  };
  const messages: object[] = [];
  const linked: string[] = [];
  const context: ToolContext = {
    tabId: 42,
    readVersions: new Map(),
    draft: { saved: (id) => linked.push(id) },
    onSaved: () => assert.fail("Unexpected site save"),
  };
  Object.assign(globalThis, {
    browser: {
      tabs: {
        get: async () => ({ id: 42, url: "https://news.example:9000/front" }),
      },
      storage: {
        local: {
          get: async () =>
            structuredClone({
              appCatalog: { version: 1, apps: [site, panel] },
            }),
        },
      },
      runtime: {
        sendMessage: async (m: {
          type: string;
          id?: string;
          updatedAt?: number;
        }) => {
          messages.push(m);
          if (m.id && panel.updatedAt !== m.updatedAt)
            return { ok: false, error: "Stale revision" };
          return { ok: true, result: { id: m.id ?? "copy", updatedAt: 6 } };
        },
      },
    },
  });
  return {
    site,
    panel,
    messages,
    linked,
    context,
    call: (name: string, fields = {}) => runTool(name, fields, context),
  };
}

const text = (result: ToolReply) =>
  result.content.map((p) => (p.type === "text" ? p.text : "")).join("");

test("MCP distinguishes colliding app IDs, limits source and locks updates to an explicit SDK read", async () => {
  const { site, panel, messages, call, linked } = fixture();
  const list = JSON.parse(text(await call("list_apps")));
  assert.equal(list[0].id, siteKey(site.id));
  assert.equal(list[1].id, panel.id);
  assert(!("previous" in list[1]) && !("html" in list[1]));
  const input = { id: panel.id, html: panel.html };
  assert((await call("save_app", input)).isError);
  assert((await call("save_app", { id: panel.id, css: "" })).isError);
  const [read] = JSON.parse(text(await call("list_apps", { id: panel.id })));
  assert.equal(read.html, panel.html);
  assert(!("previous" in read));
  assert((await call("save_app", { ...input, enabled: true })).isError);
  assert.equal(messages.length, 0);
  panel.updatedAt++;
  assert.match(text(await call("save_app", input)), /Stale revision/);
  assert.deepEqual(linked, []);
  await call("list_apps", { id: panel.id });
  assert(!(await call("save_app", input)).isError);
  assert.deepEqual(linked, [panel.id]);
  assert.deepEqual(messages.at(-1), {
    type: "save",
    ...input,
    updatedAt: panel.updatedAt,
  });
  assert((await call("save_app", input)).isError);
});

test("An SDK app is changed in parts, and a wrong part saves nothing", async () => {
  const { panel, messages, call } = fixture();
  panel.html += "\n<p>One</p>\n<p>Two</p>";
  const save = (edits: unknown, fields = {}) =>
    call("save_app", { id: panel.id, edits, ...fields });
  const edit = { find: "<p>One</p>", replace: "<p>$& 1</p>" };
  assert.match(text(await save([edit])), /Read the app/);
  await call("list_apps", { id: panel.id });
  for (const [edits, reason] of [
    [[], /at least one/],
    ["[{", /list of/],
    [[{ find: "", replace: "x" }], /needs find/],
    [[edit, { find: "<p>Three</p>", replace: "" }], /Edit 2 matches nothing/],
    [[{ find: "<p>", replace: "<b>" }], /more than one place/],
    [[{ find: "One", replace: "One" }], /change nothing/],
  ] as const)
    assert.match(text(await save(edits)), reason);
  assert((await save([edit], { html: panel.html })).isError);
  assert((await call("save_app", { edits: [edit] })).isError);
  assert.equal(messages.length, 0);
  assert(!(await save([edit])).isError);
  const once = panel.html.replace("One", () => "$& 1");
  assert.deepEqual(messages.at(-1), {
    type: "save",
    id: panel.id,
    html: once,
    updatedAt: 5,
  });
  // A correction builds on what was just saved, unless someone changed it.
  // An older connector passes the list as text.
  const next = JSON.stringify([{ find: "$& 1", replace: "Uno" }]);
  assert.match(text(await save(next)), /Stale revision/);
  panel.updatedAt = 6;
  assert(!(await save(next)).isError);
  assert.equal(
    (messages.at(-1) as { html: string }).html,
    panel.html.replace("One", "Uno"),
  );
});

test("Saving an app says where it leaves the design system", async () => {
  const { panel, call } = fixture();
  Object.assign(globalThis, { __ui: { icons: ["clock"] } });
  try {
    await call("list_apps", { id: panel.id });
    const save = async (header: object, style: string) => {
      const reply = await call("save_tool", {
        html: `<!-- tansy ${JSON.stringify({ name: "Clock", surface: "panel", ...header })} --><style>p{${style}}</style><p>One</p>`,
      });
      assert(!reply.isError);
      return text(reply);
    };
    const wrong = await save({}, "color:#123456;--r-l:2px");
    assert.match(wrong, /"saved":true/);
    assert.match(wrong, /fixed colour \(#123456\)/);
    assert.match(wrong, /The CSS sets --r-l/);
    assert.doesNotMatch(await save({}, "color:var(--ink)"), /fix_with_edits/);
    // Code that changes a website has no screen of its own.
    const site = {
      ui: false,
      surface: "page",
      matches: ["https://a.example/*"],
    };
    assert.doesNotMatch(await save(site, "color:#123456"), /fix_with_edits/);
    // What it says to a person is checked all the same.
    const reply = await call("save_tool", {
      html: `<!-- tansy ${JSON.stringify({ name: "Clock", ...site })} --><script>try { await tk.ai("x") } catch (e) { p.textContent = e.message }</script>`,
    });
    assert.match(text(reply), /Show tk\.why\(error\)/);
  } finally {
    Reflect.deleteProperty(globalThis, "__ui");
  }
});

test("MCP cannot delete a synced file or an unconfirmed or stale app", async () => {
  const { panel, call, messages, context, linked } = fixture();
  const target = { id: panel.id };
  panel.source = "cli";
  await call("list_apps", target);
  context.confirmDelete = async () => true;
  assert((await call("delete_app", target)).isError);
  assert(!(await call("save_tool", { ...target, html: panel.html })).isError);
  assert.equal((messages[0] as { id?: string }).id, undefined);
  assert.deepEqual(linked, ["copy"]);
  panel.source = "chat";
  await call("list_apps", target);
  context.confirmDelete = async () => false;
  assert((await call("delete_app", target)).isError);
  assert.equal(messages.length, 1);
  context.confirmDelete = async () => {
    panel.updatedAt++;
    return true;
  };
  assert.match(text(await call("delete_app", target)), /Stale revision/);
  context.confirmDelete = async (name) => name === panel.name;
  await call("list_apps", target);
  assert(!(await call("delete_app", target)).isError);
  assert.deepEqual(messages.at(-1), {
    type: "remove",
    ...target,
    updatedAt: panel.updatedAt,
  });
});

test("Only direct host patterns avoid prompting. MAIN, new sites and reactivation on other hosts require consent", async () => {
  const { site, call, context } = fixture();
  const consent: object[] = [];
  context.confirmScope = async (sites, main) => {
    consent.push({ sites, main });
    return false;
  };
  const update = (fields: object) =>
    call("save_app", { id: siteKey(site.id), ...fields });
  for (const pattern of [
    "https://news.example/*",
    "*://news.example/*",
    "https://news.example:9000/*",
  ]) {
    const result = await update({ matches: [pattern] });
    // There is no userScripts API in this fixture. Direct scopes reach registration.
    assert.match(text(result), /Allow User Scripts/);
  }
  assert.deepEqual(consent, []);
  for (const pattern of [
    "<all_urls>",
    "https://*.news.example/*",
    "http://news.example/*",
    "https://other.example/*",
  ]) {
    const result = await update({ matches: [pattern] });
    assert.match(text(result), /not approved/);
    assert.deepEqual(consent.at(-1), { sites: [pattern], main: false });
  }
  assert.match(text(await update({ world: "MAIN" })), /not approved/);
  assert.deepEqual(consent.at(-1), { sites: site.matches, main: true });
  site.enabled = false;
  site.matches = ["https://other.example/*"];
  assert.match(text(await update({ enabled: true })), /not approved/);
  assert.deepEqual(consent.at(-1), { sites: site.matches, main: false });
});
