import { aside, onShown, shown, site } from "../../shared/linked";

// The panel of this window shows Tansy, or a business's app opened from a link.
// Tansy starts the first time it is needed and stays behind the app, so drafts
// and running apps are still there on the way back.
export async function showPanel(tansy: () => void) {
  if (!site || location.hash.startsWith("#install=")) return tansy();
  const windowId = (await browser.windows.getCurrent()).id!;
  let started = false;
  let turn = 0;
  let frame: HTMLIFrameElement | undefined;
  async function update() {
    const mine = ++turn;
    const share = await shown(windowId);
    const waits = share || (await aside(windowId));
    if (mine !== turn) return;
    if (frame && frame.dataset.app !== waits) {
      frame.remove();
      frame = undefined;
    }
    // Only the one on screen is "linked": the rest of the panel looks for it.
    if (frame) {
      frame.hidden = !share;
      frame.id = share ? "linked" : "linked-aside";
    }
    if (share && frame) return;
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
    frame = next;
  }
  onShown(windowId, () => void update());
  await update();
}
