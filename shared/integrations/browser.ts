import { code, deny, execute, fail } from "./execute";
import {
  authorization,
  exchange,
  fresh,
  register,
  Refused,
  renew,
  type Grant,
} from "./grant";
import type { Service } from "./types";
import { checkService, record } from "./validate";

// A service an extension signs in to by itself, with no local connector. The
// tokens stay in the extension's own storage, and only its pages and worker
// use this. Chrome may stop the worker at any step, so whatever has to outlast
// a step is stored before the next one starts.

type Saved = {
  // The registration outlives a sign-out: a service keeps every one it hands out.
  client?: { id: string; redirect: string; register: string };
  grant?: Grant;
  // Where the grant may go. An update that moves the service needs a new sign-in.
  pin?: string;
};

type Options = {
  service: Service;
  clientName: string;
  transport?: typeof fetch;
  storage?: {
    get(key: string): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
  };
  // Shows the sign-in page and resolves to the address it ends on.
  launch?: (url: string) => Promise<string | undefined>;
  redirect?: string;
};

const offline = () => globalThis.navigator?.onLine === false;

export function browserRuntime({
  service,
  clientName,
  transport = fetch,
  storage = browser.storage.local,
  launch = (url) =>
    browser.identity.launchWebAuthFlow({ url, interactive: true }),
  redirect = browser.identity.getRedirectURL(),
}: Options) {
  checkService(service);
  const { oauth } = service;
  if (!oauth) throw Error("This service publishes no sign-in.");
  const key = "integration:" + service.id;
  const pin = service.origin + " " + oauth.token;

  async function read(): Promise<Saved> {
    const saved = (await storage.get(key))[key];
    if (!record(saved)) return {};
    const { client, grant, pin: to } = saved as Saved;
    return { client, ...(grant && to === pin ? { grant, pin } : {}) };
  }
  // Every change starts from what is stored now. The lock is held only for
  // that, so signing out never waits for a renewal.
  async function update(change: (saved: Saved) => Saved) {
    await navigator.locks.request(key, async () =>
      storage.set({ [key]: change(await read()) }),
    );
  }

  // A service that rotates its renewal token accepts each one once, so one
  // caller renews and the others use what it stored.
  async function access(stale?: string): Promise<string> {
    const { grant } = await read();
    if (grant && fresh(grant, stale)) return grant.access;
    return navigator.locks.request(key + ":renew", async () => {
      const { grant } = await read();
      if (!grant) deny("AUTH_EXPIRED");
      if (fresh(grant, stale)) return grant.access;
      let renewed: Grant | undefined;
      try {
        renewed = await renew(oauth!, grant, transport);
      } catch (error) {
        // Only a refusal of the token itself ends the sign-in (RFC 6749, 5.2).
        // A limit or an outage passes, and the token still works afterwards.
        if (error instanceof Refused && ![400, 401].includes(error.status))
          deny("PROVIDER_FAILURE");
        if (code(error, "") !== "AUTH_EXPIRED") throw error;
      }
      // The user may have signed out, or in again, while the service answered.
      let current = false;
      await update((saved) => {
        current = saved.grant?.access === grant.access;
        return current ? { ...saved, grant: renewed } : saved;
      });
      if (!renewed || !current) deny("AUTH_EXPIRED");
      return renewed.access;
    });
  }

  // One round through the service's page. Undefined means the page did not
  // load, which is also how Chrome reports a client the service does not know.
  async function ask(client: string): Promise<Grant | undefined> {
    const { url, state, verifier } = await authorization(
      oauth!,
      client,
      redirect,
    );
    let answer: string | undefined;
    try {
      answer = await launch(url);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "";
      if (/could not be loaded/i.test(reason)) return;
      if (/did not approve/i.test(reason)) deny();
      deny(/timed out/i.test(reason) ? "SIGN_IN_TIMEOUT" : "PROVIDER_FAILURE");
    }
    if (!answer) deny();
    const back = URL.canParse(answer) ? new URL(answer) : undefined;
    // An answer without this request's state belongs to someone else's sign-in.
    if (
      !back ||
      back.origin + back.pathname !== redirect ||
      back.searchParams.get("state") !== state
    )
      deny("PROVIDER_FAILURE");
    const received = back.searchParams.get("code");
    if (!received)
      deny(
        back.searchParams.get("error") === "access_denied"
          ? "ACCESS_DENIED"
          : "PROVIDER_FAILURE",
      );
    return exchange(
      oauth!,
      { client, redirect, code: received, verifier },
      transport,
    );
  }

  async function start() {
    const { client } = await read();
    let grant =
      client?.redirect === redirect && client.register === oauth!.register
        ? await ask(client.id)
        : undefined;
    if (!grant) {
      const id = await register(oauth!, clientName, redirect, transport);
      // Stored first: a sign-in that is left halfway does not register again.
      await update((saved) => ({
        ...saved,
        client: { id, redirect, register: oauth!.register },
      }));
      grant = await ask(id);
    }
    if (!grant) throw fail(offline() ? "OFFLINE" : "PROVIDER_FAILURE");
    await update((saved) => ({ ...saved, grant, pin }));
  }

  // Storage and Chrome have their own messages. Callers only get codes.
  async function coded<T>(work: Promise<T>) {
    try {
      return await work;
    } catch (error) {
      throw fail(code(error, "PROVIDER_FAILURE"));
    }
  }

  let signingIn: Promise<void> | undefined;
  return {
    async signedIn() {
      const { grant } = await read();
      return !!grant && (!!grant.refresh || fresh(grant));
    },
    // A second click waits for the window that is already open.
    signIn: () =>
      (signingIn ??= coded(start()).finally(() => (signingIn = undefined))),
    signOut: () => coded(update(({ client }) => ({ client }))),
    // `headers` are fixed for this call, such as the workspace the user chose.
    execute(
      operation: unknown,
      input: unknown,
      headers?: Record<string, string>,
    ) {
      const send: typeof fetch = async (url, init) => {
        // Chrome does not say why a request failed, so a write counts as unsent
        // only when it was never tried. A read is safe to report as offline.
        const unsent = () =>
          new Error("Offline", { cause: { code: "ENETUNREACH" } });
        if (offline()) throw unsent();
        try {
          // Chrome's cache could answer one account with another's data.
          return await transport(url, { ...init, cache: "no-store" });
        } catch (error) {
          throw record(operation) &&
            operation.effect === "read" &&
            error instanceof TypeError
            ? unsent()
            : error;
        }
      };
      return coded(
        execute(
          { ...service, headers: { ...service.headers, ...headers } },
          operation,
          input,
          {
            transport: send,
            access,
            live: async () => (await read()).grant ?? deny("AUTH_EXPIRED"),
          },
        ),
      );
    },
  };
}
