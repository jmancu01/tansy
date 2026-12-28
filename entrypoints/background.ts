import { monitorApps } from "../shared/app-monitor";
import "../extension/ui/ui.js";
import { registerChats } from "../shared/chat/worker";
import { useLocalCommands } from "./sidepanel/tool-store";
import {
  registerToolRuntime,
  chatToolCommand,
} from "../extension/background.js";
import { syncScripts } from "../shared/apps";
import { copyLinked, removeWithConnection } from "../shared/linked-copy";
import { openIdeas, refreshIdeas, registerIdeas } from "../shared/ideas";
import { registerVisits, syncVisits } from "../shared/linked-visits";
import { registerLinked, returnToLink } from "../shared/linked-worker";

export default defineBackground(() => {
  const restoreTools = registerToolRuntime();
  useLocalCommands(chatToolCommand);
  const busy = registerChats();
  monitorApps();
  registerLinked({
    copy: copyLinked,
    ideas: openIdeas,
    remove: removeWithConnection,
    busy,
  });
  registerIdeas();
  registerVisits();
  // Sign-ins and API keys are kept here. Nothing Tansy runs in a page reads it.
  void browser.storage.local.setAccessLevel({
    accessLevel: "TRUSTED_CONTEXTS",
  });
  void browser.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

  function prepare() {
    // Earlier versions registered restricted content scripts per site.
    void browser.scripting.unregisterContentScripts().catch(console.warn);
    void syncScripts().catch((error) =>
      console.warn("Tansy could not register apps.", error),
    );
    void restoreTools().catch((error: unknown) =>
      console.warn("Tansy could not restore tools.", error),
    );
    void syncVisits();
    void refreshIdeas().catch(console.warn);
  }

  browser.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === "install")
      void returnToLink().then((returned) => {
        if (!returned) void browser.tabs.create({ url: "welcome.html" });
      });
    prepare();
  });
  browser.runtime.onStartup.addListener(prepare);
});
