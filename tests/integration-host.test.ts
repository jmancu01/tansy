import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRuntime } from "../host/integrations";
import { signIn } from "../host/integrations/oauth";
import {
  create,
  directory,
  list,
  oauth,
  provider,
  read,
} from "./fixtures/integrations";

const token = "private-example-session";
const { operations: _, ...service } = directory;

function setup(
  t: TestContext,
  respond: (url: URL, init: RequestInit) => Response | Promise<Response>,
) {
  const dir = mkdtempSync(join(tmpdir(), "tansy-host-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const secrets = new Map<string, string>();
  const sent: { url: URL; init: RequestInit }[] = [];
  const runtime = createRuntime({
    directory: dir,
    secrets: {
      put: async (ref, value) => void secrets.set(ref, value),
      get: async (ref) => {
        if (!secrets.has(ref)) throw new Error();
        return secrets.get(ref)!;
      },
      remove: async (ref) => void secrets.delete(ref),
    },
    transport: (async (url: URL, init: RequestInit) => {
      sent.push({ url, init });
      return respond(url, init);
    }) as typeof fetch,
  });
  return { dir, secrets, sent, runtime };
}

test("the credential only travels to the pinned destination with reviewed headers", async (t) => {
  const { dir, sent, runtime } = setup(t, () => Response.json([]));
  await runtime.connect(service, token);
  for (const name of readdirSync(dir))
    assert.doesNotMatch(readFileSync(join(dir, name), "utf8"), /private/);
  assert.deepEqual(await runtime.execute("directory", list, {}), []);
  const { url, init } = sent[0]!;
  assert.equal(url.href, "https://directory.example/entries");
  const headers = new Headers(init.headers);
  assert.equal(headers.get("authorization"), "Bearer " + token);
  assert.equal(headers.get("x-directory-version"), "2024-01-01");
  assert.equal(init.redirect, "manual");
  assert.equal(init.credentials, "omit");

  await runtime
    .execute("directory", read, {
      path: { id: "a b" },
      query: { q: "x&y" },
    })
    .catch(() => {});
  assert.equal(
    sent[1]!.url.href,
    "https://directory.example/entries/a%20b?q=x%26y",
  );
});

test("identity, operation and input checks precede any request", async (t) => {
  const { sent, runtime } = setup(t, () => Response.json({}));
  await runtime.connect(service, token);
  const denied = (work: Promise<unknown>, code: string) =>
    assert.rejects(work, { message: code });
  await denied(runtime.execute("other", list, {}), "ACCESS_DENIED");
  await denied(runtime.execute("../directory", list, {}), "ACCESS_DENIED");
  await denied(
    runtime.execute("directory", { ...list, path: "//evil.example/x" }, {}),
    "UNSUPPORTED_OPERATION",
  );
  await denied(
    runtime.execute("directory", { ...list, path: "/a/../b" }, {}),
    "UNSUPPORTED_OPERATION",
  );
  await denied(
    runtime.execute("directory", list, { body: {} }),
    "INVALID_INPUT",
  );
  await denied(
    runtime.execute("directory", create, {
      body: { name: "A", website: "https://a.example", admin: true },
    }),
    "INVALID_INPUT",
  );
  for (const id of ["..", "a/b", "a%2fb", ""])
    await denied(
      runtime.execute("directory", read, { path: { id } }),
      "INVALID_INPUT",
    );
  await denied(
    runtime.connect({ ...service, origin: "http://x.example" }, token),
    "INVALID_INPUT",
  );
  await denied(
    runtime.connect({ ...service, headers: { authorization: "x" } }, token),
    "INVALID_INPUT",
  );
  await denied(
    runtime.connect({ ...service, id: "bad" }, "has space"),
    "AUTH_EXPIRED",
  );
  await denied(
    runtime.connect({ ...service, id: "open", auth: "none" }, token),
    "INVALID_INPUT",
  );
  assert.equal(sent.length, 0);
});

test("provider failures stay sanitized and an uncertain write is sent once", async (t) => {
  let reply = () =>
    new Response(null, {
      status: 302,
      headers: { location: "https://evil.example" },
    });
  const { sent, runtime } = setup(t, () => reply());
  await runtime.connect(service, token);
  const body = { name: "A", website: "https://a.example" };
  await assert.rejects(runtime.execute("directory", list, {}), {
    message: "PROVIDER_FAILURE",
  });
  assert.equal(sent.length, 1);
  reply = () => new Response(null, { status: 401 });
  await assert.rejects(runtime.execute("directory", list, {}), {
    message: "AUTH_EXPIRED",
  });
  reply = () => Response.json([{ name: token, website: "x" }]);
  await assert.rejects(runtime.execute("directory", list, {}), {
    message: "PROVIDER_FAILURE",
  });
  reply = () => Response.json({ unexpected: true });
  await assert.rejects(runtime.execute("directory", list, {}), {
    message: "PROVIDER_FAILURE",
  });
  reply = () => {
    throw new Error("timeout");
  };
  sent.length = 0;
  await assert.rejects(runtime.execute("directory", create, { body }), {
    message: "WRITE_UNKNOWN",
  });
  assert.equal(sent.length, 1);
  reply = () => {
    throw Object.assign(new Error("fetch failed"), {
      cause: { code: "ENOTFOUND" },
    });
  };
  await assert.rejects(runtime.execute("directory", create, { body }), {
    message: "OFFLINE",
  });
  // A successful call may answer without content.
  reply = () => new Response(null, { status: 204 });
  assert.equal(
    await runtime.execute("directory", { ...create, output: {} }, { body }),
    null,
  );
});

test("connecting again rotates the credential, and disconnecting removes it", async (t) => {
  const { secrets, sent, runtime } = setup(t, () => Response.json([]));
  await runtime.connect(service, token);
  await runtime.connect(
    { ...service, origin: "https://api.directory.example" },
    "rotated",
  );
  await runtime.execute("directory", list, {});
  assert.equal(sent[0]!.url.origin, "https://api.directory.example");
  assert.equal(
    new Headers(sent[0]!.init.headers).get("authorization"),
    "Bearer rotated",
  );
  await runtime.handle({ action: "disconnect", id: "directory" });
  assert.equal(secrets.size, 0);
  await assert.rejects(runtime.execute("directory", list, {}), {
    message: "ACCESS_DENIED",
  });
  // Removing again succeeds, and a name can never reach another folder.
  await runtime.disconnect("directory");
  await assert.rejects(runtime.disconnect("../directory"), {
    message: "INVALID_INPUT",
  });
  await assert.rejects(runtime.handle({ action: "unknown" }), {
    message: "INVALID_INPUT",
  });
  assert.equal(sent.length, 1);
});

test("a browser sign-in never reaches the connector", async (t) => {
  const { dir, runtime } = setup(t, () => Response.json([]));
  const session = { site: "https://app.example", cookies: true, headers: [] };
  await assert.rejects(
    runtime.connect({ ...service, auth: "session", session }),
    /INVALID_INPUT/,
  );
  assert.deepEqual(readdirSync(dir), []);
});

test("a public API needs no credential and an unavailable secure store fails closed", async (t) => {
  const { sent, secrets, runtime } = setup(t, () => Response.json([]));
  await runtime.connect({ ...service, id: "open", auth: "none" });
  await runtime.execute("open", list, {});
  assert.equal(new Headers(sent[0]!.init.headers).has("authorization"), false);
  await runtime.connect(service, token);
  secrets.clear();
  await assert.rejects(runtime.execute("directory", list, {}), {
    message: "SECURE_STORE_UNAVAILABLE",
  });
  assert.equal(sent.length, 1);
});

const signedIn = { ...service, auth: "oauth" as const, oauth };

test("a user signs in on the service's page, and the connector keeps and renews the access", async (t) => {
  const { state, respond, browser } = provider();
  const { dir, secrets, sent, runtime } = setup(t, respond);
  await assert.rejects(runtime.connect(signedIn), /INVALID_INPUT/);
  await assert.rejects(
    runtime.connect(signedIn, "token", browser()),
    /INVALID_INPUT/,
  );
  await runtime.connect(signedIn, undefined, browser());
  const record = readFileSync(join(dir, "directory.json"), "utf8");
  assert.deepEqual(JSON.parse(record).oauth, oauth);
  assert.doesNotMatch(record, /access-|refresh-|client-1/);
  const stored = () => JSON.parse(secrets.get("directory")!);
  assert.deepEqual(
    { ...stored(), expires: stored().expires > Date.now() },
    {
      access: "access-1",
      refresh: "refresh-1",
      expires: true,
      client: "client-1",
    },
  );
  const authorization = () =>
    new Headers(sent.at(-1)!.init.headers).get("authorization");
  assert.deepEqual(await runtime.execute("directory", list, {}), []);
  assert.equal(authorization(), "Bearer access-1");
  assert.equal(state.renewals, 0);

  // An access that ran out is renewed once, however many calls wait for it.
  secrets.set(
    "directory",
    JSON.stringify({ ...stored(), expires: Date.now() }),
  );
  await Promise.all(
    [1, 2, 3].map(() => runtime.execute("directory", list, {})),
  );
  assert.equal(state.renewals, 1);
  assert.equal(authorization(), "Bearer access-2");
  assert.equal(stored().refresh, "refresh-2");
  assert.deepEqual(readdirSync(dir), ["directory.json"]);

  // The service may end an access early. The refusal renews it and the call runs again.
  state.revoked = "Bearer access-2";
  assert.deepEqual(await runtime.execute("directory", list, {}), []);
  assert.equal(authorization(), "Bearer access-3");
  assert.equal(state.renewals, 2);

  // A renewal the service refuses means signing in again.
  secrets.set(
    "directory",
    JSON.stringify({ ...stored(), refresh: "stolen", expires: Date.now() }),
  );
  await assert.rejects(runtime.execute("directory", list, {}), /AUTH_EXPIRED/);
  await runtime.disconnect("directory");
  assert.equal(secrets.size, 0);
});

test("a sign-in the user refuses or leaves changes nothing", async (t) => {
  const { respond, browser } = provider();
  const { dir, secrets, runtime } = setup(t, respond);
  await runtime.connect(service, token);
  await assert.rejects(
    runtime.connect(signedIn, undefined, browser(false)),
    /ACCESS_DENIED/,
  );
  await assert.rejects(
    signIn(
      oauth,
      async () => Response.json({ client_id: "client-1" }),
      () => {},
      { wait: 30 },
    ),
    /SIGN_IN_TIMEOUT/,
  );
  // An extension that stopped waiting ends the sign-in at once.
  const left = new AbortController();
  await assert.rejects(
    runtime.connect(signedIn, undefined, () => left.abort(), left.signal),
    /SIGN_IN_TIMEOUT/,
  );
  await assert.rejects(
    signIn(
      { ...oauth, register: "https://login.example/none" },
      async () => new Response(null, { status: 404 }),
      () => {},
    ),
    /PROVIDER_FAILURE/,
  );
  // The token connection from before is still there.
  assert.equal(
    JSON.parse(readFileSync(join(dir, "directory.json"), "utf8")).auth,
    "bearer",
  );
  assert.equal(secrets.get("directory"), token);
});
