// An app can save more than fits in one Chrome message (64 MiB). Deleting it
// must still be undone, and must leave nothing on disk once it cannot.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { chromium } from "playwright";
import { extensionId } from "../scripts/install.mjs";

const directory = mkdtempSync(join(tmpdir(), "tansy-large-data-"));
const extension = join(directory, "extension");
cpSync(resolve("build/chrome"), extension, { recursive: true });
const id = extensionId(
  JSON.parse(readFileSync(join(extension, "manifest.json"))).key,
);
const base = "chrome-extension://" + id + "/";
let context;
try {
  context = await chromium.launchPersistentContext(join(directory, "profile"), {
    channel: "chromium",
    headless: true,
    viewport: { width: 380, height: 720 },
    args: [
      "--disable-extensions-except=" + extension,
      "--load-extension=" + extension,
    ],
  });
  // An extension page that is not the panel, to look at storage from outside.
  const outside = await context.newPage();
  await outside.goto(base + "ui/index.html");
  const seed = (count) =>
    outside.evaluate(async (count) => {
      const html =
        '<!-- tansy {"name":"Archive","surface":"panel"} --><p>Archive</p>';
      const reply = await chrome.runtime.sendMessage({
        type: "save",
        id: "archive",
        html,
      });
      if (!reply.ok) throw new Error(reply.error);
      for (let i = 0; i < count; i++)
        await chrome.storage.local.set({
          ["data:archive:" + i]: String(i).repeat(8 * 2 ** 20),
        });
    }, count);
  const stored = () =>
    outside.evaluate(async () => {
      const { appCatalog, deletedApps } = await chrome.storage.local.get([
        "appCatalog",
        "deletedApps",
      ]);
      const keys = (await chrome.storage.local.getKeys()).filter((key) =>
        key.startsWith("data:"),
      );
      const parts = [];
      for (const key of keys.sort()) {
        const value = (await chrome.storage.local.get(key))[key];
        // Erased since the keys were listed.
        if (value !== undefined) parts.push([key, value.length, value[0], value.at(-1)]);
      }
      return {
        app: appCatalog.apps.find((a) => a.id === "archive"),
        parts,
        waiting: Object.keys(deletedApps ?? {}).length,
      };
    });
  const erased = async () => {
    const end = Date.now() + 8000;
    let now;
    do {
      now = await stored();
      if (!now.parts.length && !now.waiting) return assert(!now.app);
      await outside.waitForTimeout(100);
    } while (Date.now() < end);
    throw new Error("Saved data was left behind: " + JSON.stringify(now));
  };
  // Only a worker that really stopped comes back without the mark.
  const marked = async (set) => {
    const worker =
      context.serviceWorkers().at(-1) ??
      (await context.waitForEvent("serviceworker"));
    return worker.evaluate((set) => (globalThis.before ??= set), set);
  };
  const stopWorker = async () => {
    await marked(true);
    const session = await context.newCDPSession(outside);
    await session.send("ServiceWorker.enable");
    await session.send("ServiceWorker.stopAllWorkers");
    await session.detach();
    await outside.waitForTimeout(300);
  };
  const openApps = async () => {
    const panel = await context.newPage();
    panel.setDefaultTimeout(8000);
    await panel.goto(base + "sidepanel.html");
    await panel.getByRole("button", { name: "Menu" }).click();
    await panel.locator("#recents").getByTitle("Apps").click();
    return panel;
  };
  const undo = (panel) =>
    panel.locator("#toasts").getByRole("button", { name: "Undo" });
  const row = (panel) =>
    panel.getByRole("button", { name: "More for Archive", exact: true });
  const remove = async (panel) => {
    await row(panel).click();
    await panel.locator("#toolMenu [data-delete]").click();
    await undo(panel).waitFor();
    await row(panel).waitFor({ state: "detached" });
  };

  await seed(9);
  const before = await stored();
  assert.equal(before.parts.length, 9);
  let panel = await openApps();
  await remove(panel);
  assert(!(await stored()).app);
  // The pointer keeps the offer open for longer than the worker lives.
  await undo(panel).hover();
  await stopWorker();
  await undo(panel).click();
  await row(panel).waitFor();
  assert.notEqual(await marked(), true);
  assert.deepEqual(await stored(), before);
  console.log("Undo restored 72 MB of saved data after the worker stopped.");

  // Closing the panel ends the offer.
  await remove(panel);
  await panel.close();
  await erased();

  // So does closing it while the worker is stopped, on its next start.
  await seed(1);
  panel = await openApps();
  await remove(panel);
  await undo(panel).hover();
  await stopWorker();
  await panel.close();
  await outside.evaluate(() => chrome.runtime.sendMessage({ type: "status" }));
  await erased();

  // And so does the toast leaving by itself.
  await seed(1);
  panel = await openApps();
  await panel.clock.install();
  await remove(panel);
  assert.equal((await stored()).parts.length, 1);
  await panel.clock.fastForward(7000);
  await undo(panel).waitFor({ state: "detached" });
  await erased();
  console.log("Nothing stays on disk once Undo is gone.");
  await panel.close();

  // Two apps deleted in a row keep their data until each one is restored or
  // its Undo is gone.
  const library = () =>
    outside.evaluate(async () => {
      const { appCatalog, deletedApps, ...all } =
        await chrome.storage.local.get(null);
      return {
        apps: appCatalog.apps.map((a) => a.name).sort(),
        data: Object.entries(all)
          .filter(([key]) => key.startsWith("data:"))
          .sort(),
        waiting: Object.keys(deletedApps ?? {}).sort(),
      };
    });
  const settled = async (expected) => {
    const end = Date.now() + 8000;
    while (
      !isDeepStrictEqual(await library(), expected) &&
      Date.now() < end
    )
      await outside.waitForTimeout(100);
    assert.deepEqual(await library(), expected);
  };
  await outside.evaluate(async () => {
    for (const name of ["Notes", "Timer"]) {
      const id = name.toLowerCase();
      const html = `<!-- tansy ${JSON.stringify({ name, surface: "panel" })} --><p>${name}</p>`;
      const reply = await chrome.runtime.sendMessage({ type: "save", id, html });
      if (!reply.ok) throw new Error(reply.error);
      await chrome.storage.local.set({ [`data:${id}:saved`]: [name, 1] });
    }
  });
  const both = await library();
  assert.deepEqual([both.apps, both.data.length], [["Notes", "Timer"], 2]);
  panel = await openApps();
  await panel.clock.install();
  const rowGone = (name) =>
    panel
      .getByRole("button", { name: "More for " + name, exact: true })
      .waitFor({ state: "detached" });
  const removeBoth = async () => {
    for (const name of ["Notes", "Timer"]) {
      await panel
        .getByRole("button", { name: "More for " + name, exact: true })
        .click();
      await panel.locator("#toolMenu [data-delete]").click();
      await rowGone(name);
    }
    await panel.getByText("2 apps deleted", { exact: true }).waitFor();
    assert.deepEqual(await library(), {
      apps: [],
      data: both.data,
      waiting: ["notes", "timer"],
    });
  };
  await removeBoth();
  await undo(panel).click();
  await settled(both);
  // Restored apps keep their data after the time of their Undo.
  await undo(panel).waitFor({ state: "detached" });
  await panel.clock.fastForward(7000);
  await panel.waitForTimeout(500);
  assert.deepEqual(await library(), both);
  await removeBoth();
  await panel.keyboard.press("Control+z");
  await panel.getByText("App deleted", { exact: true }).waitFor();
  await settled({ ...both, apps: ["Timer"], waiting: ["notes"] });
  await panel.clock.fastForward(7000);
  await undo(panel).waitFor({ state: "detached" });
  await settled({ apps: ["Timer"], data: [both.data[1]], waiting: [] });
  console.log("Two deleted apps come back with their data, or go one by one.");
} finally {
  await context?.close();
  rmSync(directory, { recursive: true, force: true });
}
