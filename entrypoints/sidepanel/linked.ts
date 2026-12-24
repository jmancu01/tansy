import { onShown, shown, site } from "../../shared/linked";

// The panel of this window shows Tansy, or a business's app opened from a link.
// Tansy starts the first time it is needed and stays behind the app, so drafts
// and running apps are still there on the way back.
export async function showPanel(tansy: () => void) {
  if (!site || location.hash.startsWith("#install=")) return tansy();
  const windowId = (await browser.windows.getCurrent()).id!;
  let started = false;
  async function update() {
    const share = await shown(windowId);
    const frame = document.getElementById("linked") as HTMLIFrameElement | null;
    if (share && frame?.dataset.app === share) return;
    frame?.remove();
    if (!share) {
      if (!started) tansy();
      started = true;
      return;
    }
    const next = document.createElement("iframe");
    next.id = "linked";
    next.dataset.app = share;
    next.title = "App";
    next.allow = "clipboard-write";
    next.src = "/linked.html?app=" + share;
    document.body.append(next);
  }
  onShown(windowId, () => void update());
  await update();
}
