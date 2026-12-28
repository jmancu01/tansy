import { command } from "../entrypoints/sidepanel/tool-store";
import { withHeader } from "../extension/parse.js";
import { readHtmlApps } from "./catalog";
import { adopt, disconnect, integrations } from "./integrations/store";
import { connections } from "../branded/app";
import { find, removeLinked, show, themeOf } from "./linked";

// What an app opened from a link has to do with the library of the full Tansy.
// The light build has no library.

// The person's own version is an ordinary app of the library, with Tansy's
// rules. It calls the services through the sign-ins of the app it comes from.
export async function copyLinked(share: string, windowId: number) {
  const linked = await find(share);
  if (!linked) throw Error("This app was removed.");
  if (!linked.app.html) throw Error("This app is turned off.");
  const { name, html, access } = linked.app;
  await adopt(share, connections(access));
  const copy = withHeader(html, {
    name: "My " + name,
    theme: themeOf(linked.app),
  });
  // One they have not changed yet is still the copy they want.
  const untouched = Object.values(await readHtmlApps()).find(
    (app) => app.html === copy,
  );
  const { id } =
    untouched ?? (await command<{ id: string }>("save", { html: copy }));
  // The panel opens a chat about it: see the handoff in main.tsx.
  await browser.storage.session.set({ editApp: id, handoffWindow: windowId });
  await show(windowId);
}

// An own version still names the service, and works again after a new sign-in.
export async function removeWithConnection(share: string) {
  await removeLinked(share);
  const apps = Object.values(await readHtmlApps());
  for (const [id, { app }] of Object.entries(await integrations()))
    if (
      app === share &&
      !apps.some(({ capabilities }) =>
        capabilities.some((capability) => capability.startsWith(`api:${id}:`)),
      )
    )
      await disconnect(id);
}
