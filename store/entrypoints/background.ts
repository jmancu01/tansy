import { forget } from "../../shared/linked";
import { registerLinked, returnToLink } from "../../shared/linked-worker";

export default defineBackground(() => {
  registerLinked();
  // Sign-ins are kept here, and page readers run on websites.
  void browser.storage.local.setAccessLevel({
    accessLevel: "TRUSTED_CONTEXTS",
  });
  void browser.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  // The toolbar starts over: the only app, or the list. Chrome 142 and later
  // say when a panel closes. Before that the window keeps its app.
  browser.sidePanel.onClosed?.addListener(
    ({ windowId }) => void forget(windowId),
  );
  // With no page of a link open there is nothing to show yet.
  browser.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === "install") void returnToLink();
  });
});
