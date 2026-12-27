import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseTool } from "../extension/parse.js";
import { describeAccess, describeWrite } from "../shared/integrations/describe";
import { callIntegration } from "../shared/integrations/dispatch";
import { checkActions, connect } from "../shared/integrations/store";
import type { Operation } from "../shared/integrations/types";
import { checkOperation, checkService } from "../shared/integrations/validate";
import { create, directory, list, read } from "./fixtures/integrations";

import { extension, service } from "./fixtures/integration-library";

test("an operation is a safe, closed and documented call", () => {
  for (const op of [list, create, read]) checkOperation(op);
  const input = (properties: object, required: string[] = []) => ({
    type: "object",
    properties,
    required,
    additionalProperties: false,
  });
  for (const bad of [
    { ...list, path: "/a/../b" },
    { ...list, path: "https://evil.example/x" },
    { ...list, effect: undefined },
    { ...create, method: "PUT", effect: "read" },
    { ...list, input: { type: "object", properties: {} } },
    {
      ...list,
      input: input({ query: input({ api_key: { type: "string" } }) }),
    },
    { ...list, input: input({ body: input({}) }) },
    { ...read, input: input({}) },
    { ...list, output: { type: "string", format: "uri" } },
    { ...list, extra: true },
  ])
    assert.throws(() => checkOperation(bad), JSON.stringify(bad));
});

test("a service pins an HTTPS origin and protocol headers of any API, never credentials", () => {
  checkService(service);
  checkService({ ...service, headers: { "Notion-Version": "2022-06-28" } });
  for (const bad of [
    { ...service, origin: "http://directory.example" },
    { ...service, origin: "https://directory.example/v1" },
    { ...service, auth: "basic" },
    { ...service, id: "a/b" },
    { ...service, headers: { Authorization: "Bearer x" } },
    { ...service, headers: { "X-Api-Key": "abc" } },
    { ...service, headers: { Host: "evil.example" } },
    { ...service, operations: {} },
  ])
    assert.throws(() => checkService(bad), JSON.stringify(bad));
});

test("an app declares actions as capabilities, and saving checks them", async (t) => {
  extension(t);
  const app = (capabilities: string[]) =>
    parseTool(
      "<!-- tansy " +
        JSON.stringify({ name: "Leads", surface: "background", capabilities }) +
        " -->",
    );
  assert.deepEqual(app(["ai", "api:directory:get.entries"]).capabilities, [
    "ai",
    "api:directory:get.entries",
  ]);
  for (const bad of [
    "api:directory",
    "api::x",
    "api:a:b:c",
    "api:a b:c",
    "read:other",
    "read:constructor",
    "read:",
    "maps",
    "other",
  ])
    assert.throws(() => app([bad]), /Unknown capabilities/);
  // One sentence per integration, worded from the actions Tansy stores for it.
  const stored = {
    directory: {
      ...directory,
      operations: { [list.id]: list, [create.id]: create },
    },
  };
  const reads = ["ai", "api:directory:get.entries"];
  assert.deepEqual(describeAccess(reads, stored), [
    "Call your AI provider (may cost money)",
    "Read Directory data",
  ]);
  assert.deepEqual(
    describeAccess([...reads, "api:directory:post.entries"], stored),
    [
      "Call your AI provider (may cost money)",
      "Read Directory data and ask before each change",
    ],
  );
  assert.deepEqual(describeAccess(["api:directory:post.entries"], stored), [
    "Change Directory data, asking each time",
  ]);
  // An action Tansy does not know counts as a change, and every other
  // capability an edited app adds keeps its own sentence.
  assert.deepEqual(
    describeAccess(
      ["api:directory:get.entries", "api:other:get.x", "history"],
      stored,
    ),
    [
      "Read and change browsing history",
      "Read Directory data",
      "Change Other data, asking each time",
    ],
  );
  // Reaching into pages names the sites the app declared.
  const pages = (sites?: string[]) => describeAccess(["pages"], {}, sites)[0];
  assert.equal(
    pages(["https://liftygtm.com/*", "https://*.mail.example/*"]),
    "Read and change pages on liftygtm.com and mail.example",
  );
  assert.equal(
    pages(["https://liftygtm.com/*", "*://*/*"]),
    "Read and change pages on every website",
  );
  assert.equal(pages(), "Read and change pages on every website");
  // The packaged Harbor app reads one kind of page and opens no other.
  const harbor = parseTool(
    readFileSync("tests/fixtures/brands/harbor/notes.html", "utf8"),
  );
  assert(!harbor.capabilities.includes("pages"));
  assert.deepEqual(describeAccess(harbor.capabilities, {}).slice(0, 1), [
    "Read the business open in Google Maps",
  ]);
  // The same file runs in other extensions, so its texts name none of them.
  assert.doesNotMatch(harbor.markup + harbor.code, /Tansy|Settings/);

  await checkActions(["ai", "tabs", "read:maps"]);
  await assert.rejects(
    checkActions(["api:directory:get.entries"]),
    /Connect the "directory"/,
  );
  await connect(
    { ...directory, operations: { [list.id]: list } },
    "private-example-session",
  );
  await checkActions(["ai", "api:directory:get.entries"]);
  await assert.rejects(
    checkActions(["api:directory:post.entries"]),
    /Unknown action/,
  );
  await assert.rejects(
    checkActions(["api:directory:constructor"]),
    /Unknown action/,
  );
});

test("reads run without a prompt, and the panel confirms every write", async (t) => {
  const sent: string[] = [];
  const { panel } = extension(t, async (url, init) => {
    sent.push(init!.method + " " + url);
    return Response.json(init!.body ? JSON.parse(String(init!.body)) : []);
  });
  await connect(
    { ...directory, operations: { [list.id]: list, [create.id]: create } },
    "private-example-session",
  );
  let running = true;
  const call = (operationId: string, input = {}) =>
    callIntegration({ name: "Leads" }, async () => running, {
      integrationId: "directory",
      operationId,
      input,
    });
  const body = { name: "Example", website: "https://example.org" };
  assert.deepEqual(await call("get.entries"), []);
  assert.equal(panel.asked.length, 0);

  await assert.rejects(call("post.entries", { body }), /Open the Tansy panel/);
  panel.answer = false;
  await assert.rejects(call("post.entries", { body }), /declined/);
  panel.answer = true;
  running = false;
  await assert.rejects(call("post.entries", { body }), /stopped or changed/);
  assert.deepEqual(sent, ["GET https://directory.example/entries"]);
  running = true;
  assert.deepEqual(await call("post.entries", { body }), body);
  // The panel is told what to show. The app's name is the only word from the app.
  const { request, ...asked } = panel.asked.at(-1)!;
  assert.deepEqual(asked, {
    to: "integrationApproval",
    name: "Leads",
    title: "Send entries",
    allow: "Send",
    host: "directory.example",
    count: 0,
    rows: [],
    raw: "POST /entries\n" + JSON.stringify({ body }, null, 2),
  });
  assert.equal(sent.length, 2);
  await assert.rejects(call("get.entries.id"), /Connect this integration/);
  await assert.rejects(call("constructor"), /Connect this integration/);
});

test("a write is described from the stored action and the request itself", () => {
  const contact = {
    row_id: "1",
    segment_id: "demo",
    email: "hello@sample.example",
    company_name: "Sample Studio",
    company_domain: "sample.example",
  };
  const body = { import_id: "list", name: "Maps", rows: [contact] };
  const commit: Operation = {
    ...create,
    id: "post.v1.lists.commit",
    path: "/v1/lists/commit",
  };
  const review = describeWrite(directory, commit, { body });
  assert.deepEqual(
    { ...review, raw: undefined },
    {
      title: "Send lists commit",
      allow: "Send",
      host: "directory.example",
      count: 1,
      // The name leads. Identifiers stay in the full request.
      rows: [["Sample Studio", "hello@sample.example", "sample.example"]],
      raw: undefined,
    },
  );
  assert.equal(
    review.raw,
    "POST /v1/lists/commit\n" + JSON.stringify({ body }, null, 2),
  );
  // The service's own summary names the action. The button keeps the method.
  const named = describeWrite(
    directory,
    { ...commit, title: "Save contacts", method: "DELETE" },
    { body },
  );
  assert.deepEqual([named.title, named.allow], ["Save contacts", "Delete"]);
  // Long lists are counted in full and shown in part.
  const many = describeWrite(directory, commit, {
    body: Array.from({ length: 25 }, () => contact),
  });
  assert.deepEqual([many.count, many.rows.length], [25, 20]);
  // Without a list of readable records the request is shown as it is.
  for (const input of [
    { body: { name: "Example", website: "https://example.org" } },
    { body: { rows: [{ row_id: "1" }] } },
    { body: { ids: ["a", "b"] } },
    { path: { id: "1" } },
  ]) {
    const plain = describeWrite(directory, commit, input);
    assert.deepEqual([plain.count, plain.rows], [0, []]);
    assert.ok(plain.raw.endsWith(JSON.stringify(input, null, 2)));
  }
});
