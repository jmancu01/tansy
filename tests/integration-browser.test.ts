import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { browserRuntime } from "../shared/integrations/browser";
import type { Service } from "../shared/integrations/types";
import { create, directory, list, oauth } from "./fixtures/integrations";

const { operations: _, ...base } = directory;
const service: Service = { ...base, auth: "oauth", oauth };
const redirect = "https://extension.chromiumapp.org/";
const key = "integration:directory";
const body = { name: "A", website: "https://a.example" };
const cancelled = () => {
  throw new Error("The user did not approve access.");
};
const notLoaded = () => {
  throw new Error("Authorization page could not be loaded.");
};
const lost = () => {
  throw new TypeError("Failed to fetch");
};

type Page = Record<string, string>;
type Data = { client?: { id: string }; grant?: Record<string, unknown> };

// A browser and a service. The service accepts each renewal token once.
function setup(t: TestContext) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  t.after(() => Object.defineProperty(globalThis, "navigator", original!));
  const held = new Map<string, Promise<unknown>>();
  const network = { onLine: true };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: Object.assign(network, {
      locks: {
        request(name: string, work: () => Promise<unknown>) {
          const turn = (held.get(name) ?? Promise.resolve()).then(work);
          held.set(
            name,
            turn.catch(() => {}),
          );
          return turn;
        },
      },
    }),
  });

  const stored: Record<string, string> = {};
  const saved = () => JSON.parse(stored[key] ?? "{}") as Data;
  const storage = {
    get: async (name: string) =>
      stored[name] ? { [name]: JSON.parse(stored[name]) } : {},
    set: async (items: Record<string, unknown>) => {
      for (const [name, value] of Object.entries(items))
        stored[name] = JSON.stringify(value);
    },
  };
  const state = {
    clients: 0,
    issued: 0,
    renewals: 0,
    challenge: "",
    pages: [] as Page[],
    calls: [] as { url: URL; init: RequestInit }[],
    // Each test replaces the answer it is about.
    visit: (page: Page): string | undefined =>
      `${redirect}?code=code-1&state=${page.state}`,
    renewal: (): Response | undefined => undefined,
    api: (): Response => Response.json([]),
  };
  const transport = (async (url: URL | string, init: RequestInit) => {
    assert.equal(init.credentials, "omit");
    const form = new URLSearchParams(String(init.body));
    if (String(url) === oauth.register) {
      const asked = JSON.parse(String(init.body));
      assert.equal(asked.client_name, "Directory");
      assert.deepEqual(asked.redirect_uris, [redirect]);
      return Response.json({ client_id: "client-" + ++state.clients });
    }
    if (String(url) === oauth.token) {
      const renewal = form.get("grant_type") === "refresh_token";
      if (renewal) {
        state.renewals++;
        const answer = state.renewal();
        if (answer) return answer;
      }
      const valid = renewal
        ? form.get("refresh_token") === "refresh-" + state.issued
        : form.get("code") === "code-1" &&
          form.get("redirect_uri") === redirect &&
          createHash("sha256")
            .update(form.get("code_verifier")!)
            .digest("base64url") === state.challenge;
      if (!valid) return new Response(null, { status: 400 });
      state.issued++;
      return Response.json({
        access_token: "access-" + state.issued,
        refresh_token: "refresh-" + state.issued,
        expires_in: 3600,
      });
    }
    state.calls.push({ url: url as URL, init });
    return state.api();
  }) as typeof fetch;
  const start = (changed: Service = service) =>
    browserRuntime({
      service: changed,
      clientName: "Directory",
      transport,
      storage,
      redirect,
      launch: async (url) => {
        const page = Object.fromEntries(new URL(url).searchParams) as Page;
        state.pages.push(page);
        state.challenge = page.code_challenge!;
        return state.visit(page);
      },
    });
  const expire = () => {
    const now = saved();
    now.grant!.expires = Date.now();
    stored[key] = JSON.stringify(now);
  };
  const sentToken = () =>
    new Headers(state.calls.at(-1)!.init.headers).get("authorization");
  return { state, network, saved, start, expire, sentToken };
}

const fails = (work: Promise<unknown>, message: string) =>
  assert.rejects(work, { message });

test("a user signs in, and a worker that starts again is still signed in", async (t) => {
  const { state, saved, start, sentToken } = setup(t);
  const runtime = start();
  assert.equal(await runtime.signedIn(), false);
  await fails(runtime.execute(list, {}), "AUTH_EXPIRED");
  // Two clicks open one window.
  await Promise.all([runtime.signIn(), runtime.signIn()]);
  assert.equal(state.pages.length, 1);
  const { code_challenge, state: sent, ...page } = state.pages[0]!;
  assert.deepEqual(page, {
    response_type: "code",
    client_id: "client-1",
    redirect_uri: redirect,
    code_challenge_method: "S256",
    scope: "openid email",
    resource: oauth.resource,
  });
  assert.match(sent!, /^[\w-]{32}$/);
  assert.match(code_challenge!, /^[\w-]{43}$/);
  assert.equal(saved().grant?.refresh, "refresh-1");

  const again = start();
  assert.equal(await again.signedIn(), true);
  assert.deepEqual(await again.execute(list, {}), []);
  assert.equal(sentToken(), "Bearer access-1");
  assert.equal(state.calls[0]!.url.href, "https://directory.example/entries");
  assert.equal(state.calls[0]!.init.redirect, "manual");
  assert.equal(state.calls[0]!.init.cache, "no-store");
  // An update that moves the service never sends the access to the new address.
  const moved = start({ ...service, origin: "https://new.example" });
  assert.equal(await moved.signedIn(), false);
  await fails(moved.execute(list, {}), "AUTH_EXPIRED");
  assert.equal(state.calls.length, 1);
});

test("a sign-in that is not completed keeps nothing but the registration", async (t) => {
  const { state, network, saved, start } = setup(t);
  const runtime = start();
  const answers: [typeof state.visit, string][] = [
    [cancelled, "ACCESS_DENIED"],
    [() => undefined, "ACCESS_DENIED"],
    [
      ({ state }) => `${redirect}?error=access_denied&state=${state}`,
      "ACCESS_DENIED",
    ],
    [
      ({ state }) => `${redirect}?error=server_error&state=${state}`,
      "PROVIDER_FAILURE",
    ],
    [() => `${redirect}?code=code-1&state=forged`, "PROVIDER_FAILURE"],
    [() => `${redirect}?code=code-1`, "PROVIDER_FAILURE"],
    [
      ({ state }) => `https://evil.example/?code=code-1&state=${state}`,
      "PROVIDER_FAILURE",
    ],
    [
      () => {
        throw new Error("Authorization page load timed out.");
      },
      "SIGN_IN_TIMEOUT",
    ],
  ];
  for (const [visit, code] of answers) {
    state.visit = visit;
    await fails(runtime.signIn(), code);
    assert.equal(await runtime.signedIn(), false);
  }
  assert.equal(state.issued, 0);
  assert.equal(state.clients, 1);
  assert.deepEqual(Object.keys(saved()), ["client"]);
  // A page that does not load twice is not about the registration.
  state.visit = notLoaded;
  await fails(runtime.signIn(), "PROVIDER_FAILURE");
  network.onLine = false;
  await fails(runtime.signIn(), "OFFLINE");
});

test("signing in again reuses the registration until the service refuses it", async (t) => {
  const { state, saved, start } = setup(t);
  const runtime = start();
  await runtime.signIn();
  await runtime.signOut();
  assert.equal(await runtime.signedIn(), false);
  assert.deepEqual(Object.keys(saved()), ["client"]);
  await fails(runtime.execute(list, {}), "AUTH_EXPIRED");
  await runtime.signIn();
  assert.equal(state.clients, 1);

  // Chrome reports the service's "unknown client" page as one that did not load.
  const visit = state.visit;
  state.visit = (page) =>
    page.client_id === "client-1" ? notLoaded() : visit(page);
  await runtime.signOut();
  await runtime.signIn();
  assert.equal(state.clients, 2);
  assert.equal(saved().client?.id, "client-2");
  assert.equal(await runtime.signedIn(), true);
});

test("an access is renewed once, however many calls and pages wait for it", async (t) => {
  const { state, saved, start, expire, sentToken } = setup(t);
  const runtime = start();
  await runtime.signIn();
  expire();
  await Promise.all([
    runtime.execute(list, {}),
    runtime.execute(list, {}),
    start().execute(list, {}),
  ]);
  assert.equal(state.renewals, 1);
  assert.equal(saved().grant?.refresh, "refresh-2");
  assert.equal(sentToken(), "Bearer access-2");

  // The service may end an access early. The call then runs once more.
  const refuse = () => new Response(null, { status: 401 });
  state.api = () => {
    state.api = () => Response.json([]);
    return refuse();
  };
  assert.deepEqual(await runtime.execute(list, {}), []);
  assert.equal(state.renewals, 2);
  assert.equal(sentToken(), "Bearer access-3");
  state.api = refuse;
  state.calls.length = 0;
  await fails(runtime.execute(create, { body }), "AUTH_EXPIRED");
  assert.equal(state.calls.length, 2);
  assert.equal(state.renewals, 3);
});

test("only a refused renewal signs the user out", async (t) => {
  const { state, start, expire } = setup(t);
  const runtime = start();
  await runtime.signIn();
  expire();
  for (const [renewal, code] of [
    [lost, "OFFLINE"],
    [() => new Response(null, { status: 503 }), "PROVIDER_FAILURE"],
    [() => new Response(null, { status: 429 }), "PROVIDER_FAILURE"],
  ] as const) {
    state.renewal = renewal;
    // The write was never sent, so its outcome is known.
    await fails(runtime.execute(create, { body }), code);
    assert.equal(await runtime.signedIn(), true);
  }
  assert.equal(state.calls.length, 0);
  state.renewal = () => new Response(null, { status: 400 });
  await fails(runtime.execute(list, {}), "AUTH_EXPIRED");
  assert.equal(await runtime.signedIn(), false);
});

test("signing out wins over a renewal or a call that is still running", async (t) => {
  const { state, saved, start, expire } = setup(t);
  const runtime = start();
  await runtime.signIn();
  expire();
  let left: Promise<void> | undefined;
  state.renewal = () => {
    left = runtime.signOut();
    return undefined;
  };
  await fails(runtime.execute(list, {}), "AUTH_EXPIRED");
  await left;
  assert.equal(await runtime.signedIn(), false);
  assert.deepEqual(Object.keys(saved()), ["client"]);
  assert.equal(state.calls.length, 0);
});

test("a write that may have been sent is never reported as offline", async (t) => {
  const { state, network, start } = setup(t);
  const runtime = start();
  await runtime.signIn();
  state.api = lost;
  await fails(runtime.execute(list, {}), "OFFLINE");
  state.calls.length = 0;
  await fails(runtime.execute(create, { body }), "WRITE_UNKNOWN");
  assert.equal(state.calls.length, 1);
  // Chrome hides where a redirect goes and which one it was.
  state.api = () =>
    Object.defineProperties(new Response(), {
      ok: { value: false },
      status: { value: 0 },
      type: { value: "opaqueredirect" },
    });
  await fails(runtime.execute(create, { body }), "WRITE_UNKNOWN");
  await fails(runtime.execute(list, {}), "PROVIDER_FAILURE");
  // An answer that repeats the access never reaches the app.
  state.api = () => Response.json([{ name: "access-1", website: "x" }]);
  await fails(runtime.execute(list, {}), "PROVIDER_FAILURE");
  state.api = () => Response.json([{ name: "A".repeat(800000), website: "" }]);
  await fails(runtime.execute(list, {}), "PROVIDER_FAILURE");
  await fails(runtime.execute(create, { body: {} }), "INVALID_INPUT");

  network.onLine = false;
  state.calls.length = 0;
  await fails(runtime.execute(create, { body }), "OFFLINE");
  assert.equal(state.calls.length, 0);
});
