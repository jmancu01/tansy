import { readPage } from "../extension/readers.js";
import { browserRuntime } from "../shared/integrations/browser";
import { accounts } from "./accounts";
import type { Access } from "./app";
import { appCalls } from "./calls";
import type { Reply, Request, Session, TansyRequest } from "./messages";

export type Area = Pick<
  typeof browser.storage.local,
  "get" | "set" | "remove" | "getKeys"
>;

// The worker's side of one business's app, and the only place that uses its
// sign-in. The panel passes on what the app asks and gets back answers.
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
  const runtime = browserRuntime({
    service: access.service,
    clientName,
    storage,
    // Looked up on each call, so a test can stand in for the service.
    transport: (input, init) => fetch(input, init),
  });
  const account = accounts({ access, runtime, storage });
  const app = appCalls({
    access,
    runtime,
    storage,
    readPage,
    headers: account.headers,
  });
  const tell = (session: Omit<Session, "type" | "app">) =>
    // No panel may be open.
    void browser.runtime
      .sendMessage({ type: "session", app: name, ...session } satisfies Session)
      .catch(() => {});

  async function signOut() {
    await runtime.signOut();
    await app.forget();
    await account.forget();
    tell({ signedIn: false });
  }
  async function run(
    message: Exclude<Request, TansyRequest | { type: "open" }>,
  ): Promise<unknown> {
    switch (message.type) {
      case "signedIn":
        return runtime.signedIn();
      case "signIn":
        await runtime.signIn();
        return tell({ signedIn: true });
      case "signOut":
        return signOut();
      case "accounts":
        return account.list();
      case "choose":
        await account.choose(message.value);
        return tell({ signedIn: true, account: "changed" });
      case "rpc":
        return app.call(message.method, message.params);
    }
  }
  return {
    signedIn: runtime.signedIn,
    signOut,
    send: app.send,
    async answer(message: Parameters<typeof run>[0]): Promise<Reply> {
      try {
        return { ok: true, result: await run(message) };
      } catch (cause) {
        const error = cause instanceof Error ? cause.message : "";
        if (error === "AUTH_EXPIRED" && message.type !== "signIn")
          tell({ signedIn: false, reason: error });
        if (error === "CHOOSE_ACCOUNT")
          tell({ signedIn: true, account: "missing" });
        return { ok: false, error };
      }
    },
  };
}
