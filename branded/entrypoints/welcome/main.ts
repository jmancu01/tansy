import type { Shell } from "../../app";
import { dress, get } from "../../shell";

declare const __SHELL__: Shell;

const { name } = __SHELL__;
dress(__SHELL__);
get("title").textContent = `${name} is ready`;
get("subtitle").textContent =
  `It opens next to the page you are on. Later, open it from the ${name} icon in Chrome's toolbar.`;
get("open").textContent = `Open ${name}`;

// Known before the click: Chrome opens the panel only while the click is fresh.
void browser.windows.getCurrent().then(({ id }) => {
  get("open").onclick = () => void browser.sidePanel.open({ windowId: id! });
});
