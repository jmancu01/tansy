import { readPage } from "../extension/readers.js";
import { browserRuntime } from "../shared/integrations/browser";
import { record } from "../shared/integrations/validate";
import { accountKey, accounts } from "./accounts";
import { connections, type Access } from "./app";
import { appCalls } from "./calls";
import type { Reply, Request, Session, TansyRequest } from "./messages";
import { runInPage, useTabs } from "./pages";

export type Area = Pick<
  typeof browser.storage.local,
  "get" | "set" | "remove" | "getKeys"
>;

// The worker's side of one business's app, and the only place that uses its
// sign-ins. The panel passes on what the app asks and gets back answers.
export function brandSession({
  access,
  clientName,
  storage,
  app: name,
}: {
  access: Access;
  // The service shows this name when it asks the person for approval.
  clientName: string;
  storage: Area;
  app?: string;
}) {
  // Each service has its own sign-in, tokens and account. One that is missing or
  // has expired does not stop the others.
  const links = new Map(
    connections(access).map((connection) => {
      const { service } = connection;
      const runtime = browserRuntime({
        service,
        clientName,
        storage,
        // Looked up on each call, so a test can stand in for the service.
        transport: (input, init) => fetch(input, init),
      });
      const key = accountKey(access, service.id);
      const chosen = accounts({ connection, key, runtime, storage });
      return [
        service.id,
        {
          account: connection.account,
          runtime,
          headers: chosen.headers,
          accounts: chosen,
        },
      ];
    }),
  );
  const linkOf = (service: string) => {
    const link = links.get(service);
    if (!link) throw Error("ACCESS_DENIED");
    return link;
  };
  const app = appCalls({
    access,
    links,
    storage,
    readPage,
    runPage: (...args) => runInPage(name ?? "own", ...args),
    useTabs: (...args) => useTabs(name ?? "own", ...args),
  });
  const tell = (session: Omit<Session, "type" | "app">) =>
    // No panel may be open.
    void browser.runtime
      .sendMessage({ type: "session", app: name, ...session } satisfies Session)
      .catch(() => {});

  async function connected() {
    const found = [];
    for (const [id, { runtime }] of links)
      if (await runtime.signedIn()) found.push(id);
    return found;
  }
  let signingIn = 0;
  async function signIn(service: string) {
    signingIn++;
    try {
      await linkOf(service).runtime.signIn();
    } finally {
      signingIn--;
    }
    tell({ service, signedIn: true });
  }
  // Of one service, or of all of them with what the app kept.
  async function signOut(service?: string) {
    const leaving = service === undefined ? links.values() : [linkOf(service)];
    for (const { runtime, accounts } of leaving) {
      await runtime.signOut();
      await accounts.forget();
    }
    if (service === undefined) await app.forget();
    tell({ service, signedIn: false });
  }
  async function run(
    message: Exclude<Request, TansyRequest | { type: "open" }>,
  ): Promise<unknown> {
    switch (message.type) {
      case "signedIn":
        return connected();
      case "signIn":
        return signIn(message.service);
      case "signOut":
        return signOut(message.service);
      case "accounts":
        return linkOf(message.service).accounts.list();
      case "choose": {
        const { service, value } = message;
        await linkOf(service).accounts.choose(value);
        return tell({ service, signedIn: true, account: "changed" });
      }
      case "rpc":
        return app.call(message.method, message.params);
    }
  }
  // `service` is the one the work is about.
  async function settle(
    work: Promise<unknown>,
    service: unknown,
    type?: string,
  ): Promise<Reply> {
    try {
      return { ok: true, result: await work };
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : "";
      if (typeof service === "string" && links.has(service)) {
        if (error === "AUTH_EXPIRED" && type !== "signIn")
          tell({ service, signedIn: false, reason: error });
        if (error === "CHOOSE_ACCOUNT")
          tell({ service, signedIn: true, account: "missing" });
      }
      return { ok: false, error };
    }
  }
  const serviceOf = (params: unknown) =>
    record(params) ? params.integrationId : undefined;
  return {
    // The person agreed to the app by signing in, to any of its services.
    active: async () => (await connected()).length > 0,
    signedIn: (service: string) => linkOf(service).runtime.signedIn(),
    // A sign-in is open: they are agreeing to what the app is now.
    asking: () => signingIn > 0,
    signOut,
    send: app.send,
    answer: (message: Parameters<typeof run>[0]) =>
      settle(
        run(message),
        message.type === "rpc"
          ? serviceOf(message.params)
          : "service" in message && message.service,
        message.type,
      ),
    answerPage: (method: unknown, params: unknown) =>
      settle(app.callFromPage(method, params), serviceOf(params)),
  };
}
