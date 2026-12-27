// One chat asks about an open panel app and changes it, with both in view.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { extensionId, install } from "../scripts/install.mjs";

const directory = mkdtempSync(join(tmpdir(), "tansy-app-chat-"));
const extension = join(directory, "extension");
cpSync(resolve("build/chrome"), extension, { recursive: true });
const id = extensionId(
  JSON.parse(readFileSync(join(extension, "manifest.json"))).key,
);
const profile = join(directory, "profile");
const server = createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end("<!doctype html><title>Site</title><h1>Site</h1>");
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const siteUrl = "http://127.0.0.1:" + server.address().port + "/";
let context, panel;
try {
  install({
    support: join(directory, "Tansy"),
    hosts: join(profile, "NativeMessagingHosts"),
    codex: resolve("tests/fake-codex.mjs"),
    claude: resolve("tests/fake-claude.mjs"),
  });
  context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    viewport: { width: 900, height: 700 },
    args: [
      "--disable-extensions-except=" + extension,
      "--load-extension=" + extension,
    ],
  });
  const site = await context.newPage();
  await site.goto(siteUrl);
  panel = await context.newPage();
  await panel.setViewportSize({ width: 380, height: 720 });
  panel.setDefaultTimeout(5000);
  panel.on("pageerror", (error) => console.error(error.message));
  await panel.goto("chrome-extension://" + id + "/sidepanel.html");
  await panel.locator(".ready").waitFor();
  // The welcome page opens by itself in front of the site.
  const welcome = () => context.pages().find((p) => /welcome/.test(p.url()));
  while (!welcome()) await panel.waitForTimeout(50);
  await welcome().close();
  await site.bringToFront();
  await panel.waitForFunction(async (url) => {
    const [tab] = await chrome.tabs.query({ active: true });
    return tab?.url === url;
  }, siteUrl);
  const shots = process.env.TANSY_SHOTS;
  const shoot = async (name) => {
    if (shots) await panel.screenshot({ path: join(shots, name + ".png") });
  };
  const button = (name) => panel.getByRole("button", { name, exact: true });
  const message = panel.getByRole("textbox", { name: "Message" });
  const done = () => panel.getByTitle("Send message").waitFor();
  async function send(text) {
    await message.fill(text);
    await message.press("Enter");
  }
  const fromMenu = async (name) => {
    await button("Menu").click();
    await panel.locator("#recents").getByTitle(name).click();
  };

  await send("Build a board");
  await panel.getByText("Build a board: done.").waitFor();
  await done();
  await button("Open app").click();
  const board = panel.frameLocator("#stage iframe:not([hidden])");
  await board.getByText("Acme Dental").waitFor();
  assert.equal(await panel.locator("#messages").count(), 0);
  const boxOf = (selector) => panel.locator(selector).boundingBox();
  await send("Why did it fail?");
  await panel.getByText("The provider limited the rate.").waitFor();
  await done();
  await shoot("1-answer");
  const [above, below] = [await boxOf("#viewer"), await boxOf("#view")];
  assert(above.height > 250 && above.y + above.height <= below.y + 1);
  assert(below.y + below.height <= 720);
  const topRow = () => board.locator("p").first().textContent();
  assert.equal(await topRow(), "enrich-company failed");
  await send("Put the reason first");
  await panel.getByText("Put the reason first: done.").waitFor();
  await done();
  await board.getByText("Acme Dental").waitFor();
  assert.equal(await topRow(), "Rate limited by provider");
  await shoot("2-changed");
  await button("Undo to v1").click();
  await board.locator("p").getByText("enrich-company failed").waitFor();
  await panel.waitForFunction(
    () => !!document.querySelector("#viewer:not([hidden]) iframe"),
  );
  // Fold the conversation, and what is being written follows a change of tab.
  await message.fill("Half a thought");
  await panel.locator(".talk [aria-expanded]").click();
  await panel.locator("#messages").waitFor({ state: "detached" });
  await shoot("3-folded");
  const elsewhere = await context.newPage();
  await elsewhere.goto(siteUrl + "flow");
  await elsewhere.bringToFront();
  await panel.waitForTimeout(300);
  assert.equal(await message.inputValue(), "Half a thought");
  assert(await panel.locator("#viewer").isVisible());
  await elsewhere.close();
  await site.bringToFront();
  await panel.waitForTimeout(300);
  assert.equal(await message.inputValue(), "Half a thought");
  // New access is asked for over the open app, which then comes back.
  await send("List my tabs");
  await panel.getByRole("button", { name: "Allow access" }).waitFor();
  await shoot("4-access");
  await panel.getByRole("button", { name: "Allow access" }).click();
  await board.getByText("Acme Dental").waitFor();
  await panel.getByText("List my tabs: done.").waitFor();
  await done();
  await panel.getByTitle("Close viewer").click();
  await send("Is it still open?");
  await panel.getByText("The board is closed.").waitFor();
  await done();
  // From Apps it opens with its own chat, and Back returns to Apps.
  await fromMenu("Apps");
  await button("Open Board").locator("b").click();
  await panel.locator(".talk").getByText("Build a board").waitFor();
  await panel.getByTitle("Close viewer").click();
  // Chrome sends a click to what is on screen, and until the next frame that is
  // the app, whose frame has its own process. Wait for the viewer to be gone.
  await panel.locator("#viewer").waitFor({ state: "hidden" });
  // Deleting acts at once, and Undo brings back everything that went with it.
  const everything = () =>
    panel.evaluate(async () => {
      const all = await chrome.storage.local.get(null);
      const app = all.appCatalog.apps.find((a) => a.name === "Board");
      return {
        app,
        approved: all.approved,
        saved: Object.entries(all).filter(([key]) => key.startsWith("data:")),
        chats: all.chats.map((c) => [c.id, c.appKeys]),
      };
    });
  await panel.evaluate(async () => {
    const { appCatalog } = await chrome.storage.local.get("appCatalog");
    const { id } = appCatalog.apps.find((a) => a.name === "Board");
    await chrome.storage.local.set({ [`data:${id}:notes`]: ["Call Acme"] });
  });
  const kept = await everything();
  assert(kept.app.previous && kept.approved[kept.app.id].length);
  await button("More for Board").click();
  await panel.locator("#toolMenu [data-delete]").click();
  await button("More for Board").waitFor({ state: "detached" });
  await panel.locator("#stage iframe").waitFor({ state: "detached" });
  // Its saved data waits on disk: tests/large-data.mjs checks when it goes.
  assert.equal((await everything()).app, undefined);
  await panel.locator("#toasts").getByRole("button", { name: "Undo" }).click();
  await panel.locator("#stage iframe").waitFor({ state: "attached" });
  assert.deepEqual(await everything(), kept);
  // A panel app is deleted from its settings too.
  await button("More for Board").click();
  await button("Edit in chat").click();
  await panel.locator(".scope").click();
  await button("Delete app").click();
  await panel.getByRole("heading", { name: "Apps", exact: true }).waitFor();
  await button("More for Board").waitFor({ state: "detached" });
  console.log("One chat asked about an open app and changed it in view.");

  // Few apps need no search. With more, it finds them and the templates.
  const find = panel.getByRole("textbox", { name: "Search apps" });
  assert.equal(await find.count(), 0);
  await panel.evaluate(async (match) => {
    const { appCatalog } = await chrome.storage.local.get("appCatalog");
    const base = { version: 1, createdAt: 1, features: [], capabilities: [] };
    const page = (name, i) => ({
      ...base, id: `22222222-2222-4222-8222-22222222222${i}`, kind: "site", surface: "page",
      name, matches: [match], enabled: false, css: "p { color: teal }", js: "", world: "USER_SCRIPT",
      runAt: "document_idle", updatedAt: 100 + i,
    });
    const side = (name, i) => ({
      ...base, id: "side" + i, kind: "html", source: "chat", surface: "panel", name,
      description: name + " in the panel", updatedAt: 10 + i,
      html: `<!-- tansy ${JSON.stringify({ name, surface: "panel" })} --><p>${name}</p>`,
    });
    appCatalog.apps = [
      ...["Teal text", "Wide page", "Plain page"].map(page),
      ...["Notes", "Timer", "Recipes", "Budget", "Reading", "Links", "Words", "Fonts", "Tides"].map(side),
    ];
    await chrome.storage.local.set({ appCatalog });
  }, "http://127.0.0.1/*");
  await find.waitFor();
  const names = () => panel.locator("#library [data-key] b").allTextContents();
  await find.fill("panel TIDES");
  assert.deepEqual(await names(), ["Tides"]);
  await find.fill("127.0.0.1");
  assert.deepEqual(await names(), ["Plain page", "Wide page", "Teal text"]);
  await find.press("ArrowDown");
  await panel.keyboard.press("ArrowDown");
  assert.equal(await panel.evaluate(() => document.activeElement.getAttribute("aria-label")), "Wide page");
  await panel.keyboard.press("ArrowUp");
  await panel.keyboard.press("ArrowUp");
  assert.ok(await find.evaluate((input) => input === document.activeElement));
  await find.fill("calculator");
  assert.deepEqual(await names(), ["Calculator"]);
  await panel.getByRole("heading", { name: "Templates" }).waitFor();
  await find.fill("nothing like this");
  await panel.locator("#tools").getByText("No matches").waitFor();
  assert.equal(await panel.getByText("No apps yet").isVisible(), false);

  // The list and the app's settings show its code in the same dialog.
  const code = panel.getByRole("dialog", { name: "Teal text code" });
  const seen = async () => {
    await code.getByRole("heading", { name: "Teal text" }).waitFor();
    const text = await code.innerText();
    await code.getByRole("button", { name: "Close code" }).click();
    await code.waitFor({ state: "hidden" });
    return text;
  };
  await find.fill("teal");
  await button("More for Teal text").click();
  await panel.locator("#toolMenu").getByText("View code").click();
  const fromList = await seen();
  assert.match(fromList, /color: teal/);
  await find.press("Enter");
  await button("View code").click();
  assert.equal(await seen(), fromList);

  // Short lists say how many more there are and show them.
  await panel.locator(".scope").click();
  await button("New chat").click();
  const links = panel.getByRole("navigation", { name: "On this site" });
  await links.getByText("Show 1 more app", { exact: true }).click();
  assert.equal(await panel.evaluate(() => document.activeElement.textContent), "Teal textApp");
  await button("Add").click();
  await button("Add context").click();
  const picker = panel.locator("#more");
  await picker.getByText("Show 4 more apps").click();
  assert.equal(await picker.getByText("Show 4 more apps").count(), 0);
  await picker.getByText("Tides", { exact: true }).click();
  await panel.locator("#ask .references").getByText("Tides").waitFor();
  console.log("Apps are searched, their code looks the same and short lists open.");
} catch (error) {
  if (process.env.TANSY_SHOTS)
    await panel?.screenshot({
      path: join(process.env.TANSY_SHOTS, "failed.png"),
    });
  throw error;
} finally {
  await context?.close();
  server.close();
  rmSync(directory, { recursive: true, force: true });
}
