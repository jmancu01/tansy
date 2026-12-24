import { dress, get } from "../../../branded/shell";
import { showPanel } from "../../../entrypoints/sidepanel/linked";
import {
  iconOf,
  isLinkedKey,
  linkedApps,
  show,
  type Linked,
} from "../../../shared/linked";
import "./home.css";

// What the toolbar opens when there is not exactly one app: the list of them,
// or how to add the first.
dress({ name: "Tansy", icon: "/icons/128.png" });

function row({ share, app }: Linked) {
  const button = document.createElement("button");
  button.dataset.ui = "button";
  button.dataset.size = "large";
  button.dataset.wide = "";
  const icon = document.createElement("img");
  icon.className = "logo";
  icon.alt = "";
  icon.src = iconOf(app);
  button.append(icon, app.name);
  button.onclick = async () =>
    show((await browser.windows.getCurrent()).id!, share);
  return button;
}
async function home() {
  const apps = await linkedApps();
  apps.sort((a, b) => a.app.name.localeCompare(b.app.name));
  get("title").textContent = apps.length ? "Your apps" : "No apps yet";
  get("subtitle").textContent = apps.length
    ? "Pick the one to open here."
    : "A business gives you a link to its app. Open that link and add the app from there.";
  get("choices").replaceChildren(...apps.map(row));
  get("home").hidden = false;
}

void showPanel(() => {
  void home();
  browser.storage.local.onChanged.addListener((changes) => {
    if (Object.keys(changes).some(isLinkedKey)) void home();
  });
});
