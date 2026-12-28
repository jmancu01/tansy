import type { Access, App, Shell } from "../app";
import type { Opened, Reply, Request } from "../messages";
import { brandSession } from "../session";

declare const __SHELL__: Shell;
declare const __APP__: App;
declare const __ACCESS__: Access;

export default defineBackground(() => {
  const { local } = browser.storage;
  const session = brandSession({
    access: __ACCESS__,
    clientName: __ACCESS__.name + " for Chrome",
    storage: local,
  });

  // Page readers run on websites, where this storage would be readable too.
  void local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  void browser.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  // Chrome opens a side panel only after a click, so this page offers one.
  browser.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === "install")
      void browser.tabs.create({ url: "/welcome.html" });
  });

  const panel = browser.runtime.getURL("/sidepanel.html");
  browser.runtime.onMessage.addListener((message: Request, sender, reply) => {
    // Scripts in web pages can send messages too. Only the panel is answered.
    if (sender.id !== browser.runtime.id || sender.url !== panel) return;
    switch (message.type) {
      case "open":
        reply({
          ok: true,
          result: { shell: __SHELL__, app: __APP__ } satisfies Opened,
        } satisfies Reply);
        return;
      case "approve":
      case "agree":
      case "copy":
      case "ideas":
      case "leave":
      case "remove":
      case "check":
      case "working":
        return;
    }
    void session.answer(message).then(reply);
    return true;
  });
});
