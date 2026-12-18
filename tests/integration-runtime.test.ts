import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRuntime } from "../host/integrations";
import { approveCatalog } from "../shared/integrations/catalog";
import type { Catalog } from "../shared/integrations/contracts";
import { directory } from "./fixtures/integrations/catalogs";

const token = "private-example-session";
const entry = { name: "Demo", website: "https://demo.example" };
const approved = (candidate: Catalog) =>
  approveCatalog({ candidate, issues: [], evidence: {} });
const catalog = approved(directory);
const read = {
  integrationId: catalog.id,
  revision: catalog.revision,
  operationId: "entries.list",
  input: {},
};
const write = {
  ...read,
  operationId: "entries.create",
  input: { body: entry },
};
async function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tansy-runtime-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const credentials = new Map<string, string>();
  const secrets = {
    async put(ref: string, value: string) {
      credentials.set(ref, value);
    },
    async get(ref: string) {
      return credentials.get(ref) ?? "";
    },
    async remove(ref: string) {
      credentials.delete(ref);
    },
  };
  const sent: Request[] = [];
  const mock = {
    offline: false,
    respond: (req: Request) =>
      Response.json(req.method === "GET" ? [entry] : entry),
  };
  const restart = () =>
    createRuntime({
      directory: dir,
      secrets,
      offline: () => mock.offline,
      transport: async (url, init) => {
        const req = new Request(url, init);
        sent.push(req);
        return mock.respond(req);
      },
    });
  const runtime = restart();
  const accountRef = await runtime.connect(catalog, token);
  const context = {
    appId: "tool",
    accountRef,
    grantRef: await runtime.grant("tool", accountRef, read.operationId),
  };
  const writer = {
    ...context,
    grantRef: await runtime.grant("tool", accountRef, write.operationId),
  };
  return {
    dir,
    secrets,
    credentials,
    sent,
    mock,
    restart,
    runtime,
    context,
    writer,
  };
}
test("approved reads and writes survive restart without storing tokens in metadata", async (t) => {
  const { dir, restart, sent, context, writer } = await fixture(t);
  for (const file of readdirSync(dir))
    assert.ok(!readFileSync(join(dir, file), "utf8").includes(token));
  const runtime = restart();
  assert.deepEqual(await runtime.execute(context, read), [entry]);
  assert.deepEqual(await runtime.execute(writer, write), entry);
  assert.deepEqual(
    sent.map((r) => r.method),
    ["GET", "POST"],
  );
  assert.equal(sent[0]!.url, "https://directory.example/entries");
  assert.equal(sent[0]!.headers.get("authorization"), "Bearer " + token);
  assert.deepEqual(await sent[1]!.json(), entry);
});
test("identity, scope, schema and destination checks precede dispatch", async (t) => {
  const { runtime, sent, context, writer } = await fixture(t);
  const other = await runtime.connect(catalog, token);
  for (const change of [
    { accountRef: other },
    { grantRef: "../escape" },
    { appId: "forged" },
  ])
    await assert.rejects(
      runtime.execute({ ...context, ...change }, read),
      /ACCESS_DENIED/,
    );
  for (const change of [
    { revision: "old" },
    { integrationId: "other" },
    { operationId: "other" },
    { url: "https://other.example" },
    { appId: "forged" },
    { input: { query: {}, headers: {} } },
  ])
    await assert.rejects(runtime.execute(context, { ...read, ...change }));
  await assert.rejects(runtime.execute(context, write), /ACCESS_DENIED/);
  await assert.rejects(
    runtime.execute(writer, {
      ...write,
      input: { body: { ...entry, extra: true } },
    }),
    /INVALID_INPUT/,
  );
  for (const limits of [
    { fields: ["name"] },
    { resources: { "body.name": "Other" } },
  ]) {
    const grantRef = await runtime.grant(
      "tool",
      context.accountRef,
      write.operationId,
      limits,
    );
    await assert.rejects(
      runtime.execute({ ...writer, grantRef }, write),
      /ACCESS_DENIED/,
    );
  }
  await assert.rejects(
    runtime.connect({ ...catalog, origin: "https://wrong.example" }, token),
    /INVALID_INPUT/,
  );
  assert.equal(sent.length, 0);
});
test("public catalog encodes path and query, rejects traversal and sends reviewed headers only", async (t) => {
  const { runtime, sent, context } = await fixture(t);
  const params = {
    type: "object",
    properties: { key: { type: "string" } },
    required: ["key"],
    additionalProperties: false,
  };
  const api = approved({
    ...catalog,
    auth: "none",
    headers: { "x-test-version": "v1" },
    operations: [
      {
        ...directory.operations[0],
        path: "/items/{key}",
        input: {
          ...params,
          properties: { path: params, query: params },
          required: ["path"],
        },
      },
    ],
  });
  const accountRef = await runtime.connect(api);
  const access = {
    ...context,
    accountRef,
    grantRef: await runtime.grant("tool", accountRef, read.operationId),
  };
  const call = (key: string) =>
    runtime.execute(access, {
      ...read,
      revision: api.revision,
      input: { path: { key }, query: { key: "a&b" } },
    });
  for (const path of ["..", "%2f", "//other.example", "../bad"])
    await assert.rejects(call(path), /INVALID_INPUT/);
  await call("a b");
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.url, "https://directory.example/items/a%20b?key=a%26b");
  assert.equal(sent[0]!.headers.get("x-test-version"), "v1");
  assert.ok(!sent[0]!.headers.has("authorization"));
  await runtime.disconnect(accountRef);
});
test("offline, revoked, unavailable and disconnected accounts fail closed", async (t) => {
  const { runtime, sent, mock, context, writer, secrets, credentials } =
    await fixture(t);
  mock.offline = true;
  await assert.rejects(runtime.execute(writer, write), /OFFLINE/);
  await runtime.revoke(writer.grantRef);
  mock.offline = false;
  await assert.rejects(runtime.execute(writer, write), /ACCESS_DENIED/);
  secrets.get = async () => {
    throw Error(token);
  };
  await assert.rejects(runtime.execute(context, read), {
    message: "SECURE_STORE_UNAVAILABLE",
  });
  secrets.get = async () => {
    await runtime.revoke(context.grantRef);
    return token;
  };
  await assert.rejects(runtime.execute(context, read), /ACCESS_DENIED/);
  const grantRef = await runtime.grant(
    "tool",
    context.accountRef,
    read.operationId,
  );
  await runtime.disconnect(context.accountRef);
  assert.equal(credentials.size, 0);
  const accountRef = await runtime.connect(catalog, token);
  await assert.rejects(
    runtime.execute({ ...context, accountRef, grantRef }, read),
    /ACCESS_DENIED/,
  );
  assert.equal(sent.length, 0);
});
test("never follows redirects, exposes malformed output or retries uncertain writes", async (t) => {
  const { runtime, sent, mock, context, writer } = await fixture(t);
  mock.respond = () => Response.redirect("https://other.example");
  await assert.rejects(runtime.execute(context, read), /PROVIDER_FAILURE/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.redirect, "manual");
  mock.respond = () => Response.json([{ ...entry, name: token }]);
  await assert.rejects(runtime.execute(context, read), {
    message: "PROVIDER_FAILURE",
  });
  mock.respond = () => Response.json([{ ...entry, extra: true }]);
  await assert.rejects(runtime.execute(context, read), /PROVIDER_FAILURE/);
  mock.respond = () => new Response(token, { status: 401 });
  await assert.rejects(runtime.execute(context, read), {
    message: "AUTH_EXPIRED",
  });
  mock.respond = () => {
    throw Error(token);
  };
  await assert.rejects(runtime.execute(writer, write), {
    message: "WRITE_UNKNOWN",
  });
  assert.equal(sent.filter((r) => r.method === "POST").length, 1);
});

test("Lifty targeting uses its client contract and never grants prospect creation", async (t) => {
  const { lifty } = await import("./fixtures/integrations/catalogs");
  const { runtime, sent, mock } = await fixture(t);
  const approvedLifty = approved(lifty);
  const accountRef = await runtime.connect(approvedLifty, token);
  const appId = "targeting-panel";
  const operationId = "targeting.get";
  const grantRef = await runtime.grant(appId, accountRef, operationId);
  mock.respond = () => Response.json({ segment: "Independent gyms" });
  assert.deepEqual(
    await runtime.execute(
      { accountRef, appId, grantRef },
      {
        integrationId: lifty.id,
        revision: approvedLifty.revision,
        operationId,
        input: {},
      },
    ),
    { segment: "Independent gyms" },
  );
  await assert.rejects(
    runtime.grant(appId, accountRef, "prospects.create"),
    /UNSUPPORTED_OPERATION/,
  );
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.url, lifty.origin + "/v1/workspace/targeting");
  assert.equal(sent[0]!.method, "GET");
  assert.equal(
    sent[0]!.headers.get("x-lifty-client-contract"),
    lifty.headers["x-lifty-client-contract"],
  );
  assert.equal(sent[0]!.headers.get("Authorization"), "Bearer " + token);
});
