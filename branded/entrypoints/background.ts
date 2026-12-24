import { readPage } from "../../extension/readers.js";
import { browserRuntime } from "../../shared/integrations/browser";
import { accounts } from "../accounts";
import { appCalls } from "../calls";
import type { Access } from "../load";
import type { Reply, Request, Session } from "../messages";

declare const __ACCESS__: Access;

// The only place that uses the sign-in. The panel passes on what the app asks
// and gets back answers.
export default defineBackground(() => {
  const access = __ACCESS__;
  const runtime = browserRuntime({
    service: access.service,
    // The service shows this name when it asks the person for approval.
    clientName: access.name + " for Chrome",
    // Looked up on each call, so a test can stand in for the service.
    transport: (input, init) => fetch(input, init),
  });
  const { local } = browser.storage;
  const account = accounts({ access, runtime, storage: local });
  const app = appCalls({
    access,
    runtime,
    storage: local,
    readPage,
    headers: account.headers,
  });

  // Page readers run on websites, where this storage would be readable too.
  void local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  void browser.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  // Chrome opens a side panel only after a click, so this page offers one.
  browser.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === "install")
      void browser.tabs.create({ url: "/welcome.html" });
  });

  const tell = (session: Omit<Session, "type">) =>
    // No panel may be open.
    void browser.runtime
      .sendMessage({ type: "session", ...session } satisfies Session)
      .catch(() => {});

  async function answer(message: Request): Promise<unknown> {
    switch (message.type) {
      case "signedIn":
        return runtime.signedIn();
      case "signIn":
        await runtime.signIn();
        return tell({ signedIn: true });
      case "signOut":
        await runtime.signOut();
        await app.forget();
        await account.forget();
        return tell({ signedIn: false });
      case "accounts":
        return account.list();
      case "choose":
        await account.choose(message.value);
        return tell({ signedIn: true, account: "changed" });
      case "rpc":
        return app.call(message.method, message.params);
    }
  }

  const panel = browser.runtime.getURL("/sidepanel.html");
  browser.runtime.onMessage.addListener((message: Request, sender, reply) => {
    // Scripts in web pages can send messages too. Only the panel is answered.
    if (sender.id !== browser.runtime.id || sender.url !== panel) return;
    answer(message).then(
      (result) => reply({ ok: true, result } satisfies Reply),
      (cause: unknown) => {
        const error = cause instanceof Error ? cause.message : "";
        if (error === "AUTH_EXPIRED" && message.type !== "signIn")
          tell({ signedIn: false, reason: error });
        if (error === "CHOOSE_ACCOUNT")
          tell({ signedIn: true, account: "missing" });
        reply({ ok: false, error } satisfies Reply);
      },
    );
    return true;
  });
});
