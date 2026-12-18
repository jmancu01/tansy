import test from "node:test";
import assert from "node:assert/strict";
import { discover, discoveryCommand } from "../shared/integrations/discovery";
import { choosePages, interpret } from "../shared/integrations/discovery/model";
import {
  approveCatalog,
  describeCatalog,
} from "../shared/integrations/catalog";
import { directory, lifty } from "./fixtures/integrations/catalogs";

test("the command accepts any domain and never maps a brand to an origin", () => {
  assert.equal(discoveryCommand(" /connect "), "");
  assert.equal(discoveryCommand("/connected"), undefined);
  for (const name of ["lifty", "directory", "acme"]) {
    assert.equal(discoveryCommand("/connect " + name), "");
    assert.equal(
      discoveryCommand("Connect to " + name + ".example"),
      "https://" + name + ".example",
    );
  }
  assert.equal(discoveryCommand("Inspect a site"), undefined);
});
test("an arbitrary JSON reference index yields links without following them", async () => {
  const url = "https://api.liftygtm.com/v1/context/stages";
  const result = await discover(url, async (address, options) => {
    assert.equal(address, url);
    assert.equal(options?.credentials, "omit");
    assert.equal(options?.redirect, "error");
    return Response.json({
      instructions:
        "- [leads](/v1/context/leads)\n- [other](https://other.example/docs)\n- [duplicate](/v1/context/leads)\n- [bad](javascript:alert)",
    });
  });
  assert.deepEqual(result.links, [
    "https://api.liftygtm.com/v1/context/leads",
    "https://other.example/docs",
  ]);
});
test("a model can interpret either service but cannot introduce routes, headers or destinations", async () => {
  for (const catalog of [lifty, directory]) {
    const op = catalog.operations[0];
    const text =
      catalog === lifty
        ? JSON.stringify({
            operations: {
              read: {
                method: op.method,
                route: op.path,
                responses: { 200: {} },
              },
              post: { method: "POST", route: op.path, responses: { 405: {} } },
            },
          })
        : "GET /entries";
    const source = { url: catalog.origin + "/docs", text };
    const draft = await interpret([source], async (prompt, system) => {
      assert.deepEqual(JSON.parse(prompt), [source]);
      assert.doesNotMatch(system, /lifty|targeting|directory\.example/i);
      return JSON.stringify({
        ...catalog,
        headers: { "x-demo-contract": "made-up" },
        operations: [
          op,
          { ...op, id: "add", method: "POST" },
          { ...op, id: "guess", path: "/invented" },
        ],
      });
    });
    assert.deepEqual(approveCatalog(draft).operations, [op]);
    assert.deepEqual(draft.candidate.headers, {});
    assert.equal(draft.evidence[op.id], source.url);
    assert.doesNotMatch(describeCatalog(approveCatalog(draft)), /invented/);
    const wrong = await interpret([source], async () =>
      JSON.stringify({
        ...catalog,
        origin: "https://unrelated.example",
        operations: [op],
      }),
    );
    assert.throws(() => approveCatalog(wrong));
  }
});
test("HTML references remain inert and homepage discovery probes standard files", async () => {
  const calls: string[] = [];
  const page = await discover("https://other.example", async (url) => {
    calls.push(String(url));
    if (String(url).endsWith(".json")) return new Response("", { status: 404 });
    if (String(url).endsWith(".txt")) return new Response("[API](/docs)");
    return new Response(
      '<script>GET /hidden</script><a href="/docs">API</a><a href="/api?token=x">Ignore</a>',
    );
  });
  assert.deepEqual(page.links, [
    "https://other.example/docs",
    "https://other.example/llms.txt",
  ]);
  assert.doesNotMatch(page.source.text, /hidden/);
  assert.equal(calls.length, 3);
});
test("direct OpenAPI and catalog files work without inference", async () => {
  for (const data of [
    directory,
    {
      openapi: "3.1.0",
      info: { title: "Demo" },
      servers: [{ url: directory.origin }],
      paths: {
        "/entries": {
          get: {
            "x-effect": "read",
            responses: {
              200: {
                content: { "application/json": { schema: { type: "object" } } },
              },
            },
          },
        },
      },
    },
  ]) {
    const result = await discover("https://docs.example/api", async () =>
      Response.json(data),
    );
    assert.ok(result.draft?.candidate.operations?.length);
  }
});
test("reject unsafe URLs, large documents, invalid model output and missing evidence", async () => {
  const never = async () => {
    throw Error("unexpected request");
  };
  for (const url of [
    "http://example.com",
    "https://user@example.com/api",
    "https://example.com/?token=x",
  ])
    await assert.rejects(discover(url, never), /public HTTPS/);
  await assert.rejects(
    discover(
      "https://example.org/docs",
      async () => new Response("x".repeat(1000001)),
    ),
    /1 MB/,
  );
  const sources = [
    { url: "https://example.org/api", text: "No HTTP documentation." },
  ];
  await assert.rejects(interpret(sources, never), /No supported/);
  await assert.rejects(
    interpret(sources, async () => JSON.stringify(directory)),
    /No supported/,
  );
});

test("a public CLI can suggest a same-site reference without opening it", async () => {
  const home = "https://example.org/";
  const files: Record<string, string> = {
    [home]:
      '<html><a href="https://www.npmjs.com/package/studio">CLI</a></html>',
    "https://registry.npmjs.org/studio/latest": JSON.stringify({
      name: "studio",
      version: "2.0.0",
      bin: { studio: "bin.js" },
    }),
    "https://data.jsdelivr.com/v1/package/npm/studio@2.0.0/flat":
      JSON.stringify({ files: [{ name: "/guide.md", size: 100 }] }),
    "https://cdn.jsdelivr.net/npm/studio@2.0.0/guide.md":
      "studio docs inventory",
    "https://cdn.jsdelivr.net/npm/studio@2.0.0/bin.js":
      'let base="https://api.example.org",other="https://example.org.other.net"; fetch(`${base}/api/docs/${topic}`); throw Error("never run")',
  };
  const calls: string[] = [];
  const page = await discover(home, async (url) => {
    calls.push(String(url));
    return files[String(url)]
      ? new Response(files[String(url)])
      : new Response(null, { status: 404 });
  });
  assert.deepEqual(
    page.references?.map((r) => r.url),
    ["https://api.example.org/api/docs/inventory"],
  );
  assert.ok(!calls.some((url) => url.includes("/api/docs/")));
});
test("interpret accepts wrapped JSON, retries malformed or ambiguous output once and stops", async () => {
  const sources = [{ url: directory.origin + "/docs", text: "GET /entries" }];
  const json = JSON.stringify({
    ...directory,
    note: 'a "quoted" } brace',
    operations: [directory.operations[0]],
  });
  for (const answer of ["truncated {", json + json]) {
    let calls = 0;
    const draft = await interpret(sources, async () =>
      ++calls === 1 ? answer : "Result\n```json\n" + json + "\n```",
    );
    assert.equal(calls, 2);
    assert.equal(draft.candidate.operations?.length, 1);
  }
  let calls = 0;
  await assert.rejects(
    interpret(sources, async () => {
      calls++;
      return "bad";
    }),
    /two attempts/,
  );
  assert.equal(calls, 2);
});
test("goal-based discovery only chooses indexed same-origin pages", async () => {
  const index = "https://docs.example/start";
  const links = [
    "https://other.example/docs",
    "https://docs.example/one",
    "https://docs.example/two",
  ];
  const selected = await choosePages(
    index,
    links,
    "Read entries",
    async (prompt) => {
      assert.deepEqual(JSON.parse(prompt).pages, [
        { id: 0, path: "/one" },
        { id: 1, path: "/two" },
      ]);
      return JSON.stringify({
        pages: [1, 1, -1, "https://other.example/docs", 4],
      });
    },
  );
  assert.deepEqual(selected, ["https://docs.example/two"]);
  await assert.rejects(
    choosePages(index, links, "Do something else", async () => '{"pages":[]}'),
    /No matching/,
  );
});
