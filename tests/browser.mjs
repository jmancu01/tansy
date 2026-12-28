import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, cpSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { chromium } from "playwright";
import { HOST_VERSION, IMAGES_VERSION } from "../extension/host-version.js";
import { extensionId, install } from "../scripts/install.mjs";

const directory = mkdtempSync(join(tmpdir(), "tansy-"));
const extension = join(directory, "extension");
cpSync(resolve("build/chrome"), extension, { recursive: true });
const id = extensionId(
  JSON.parse(readFileSync(join(extension, "manifest.json"))).key,
);
const profile = join(directory, "profile");
const account = join(directory, "account");
process.env.TANSY_FAKE_ACCOUNT = account;
const config = {
  support: join(directory, "Tansy"),
  hosts: join(profile, "NativeMessagingHosts"),
  codex: resolve("tests/fake-codex.mjs"),
  claude: resolve("tests/fake-claude.mjs"),
};
// A details card that loads its items with fetch, and a replica that renders
// the same items locally.
const flow = `<!doctype html><html><head><title>Flow</title>
<style>body{font:16px system-ui;margin:0;padding:12px}.card{border:1px solid #ccc;margin:8px;padding:8px;width:300px}</style></head>
<body><h1>Flow</h1>
<div class="card" id="original"><button id="open" aria-expanded="false" aria-controls="details">Details</button><section id="details" hidden><ul id="items"></ul></section></div>
<div class="card" id="replica"><button id="open2" aria-expanded="false" aria-controls="details2">Details</button><section id="details2" hidden><ul id="items2"></ul></section></div>
<script>
const $ = (id) => document.getElementById(id);
const item = (text) => Object.assign(document.createElement("li"), { textContent: text });
$("open").addEventListener("click", async () => {
  const items = await (await fetch("/items")).json();
  $("items").replaceChildren(...items.map(item));
  $("open").setAttribute("aria-expanded", "true");
  $("details").hidden = false;
});
$("open2").addEventListener("click", () => {
  for (const text of ["Shipping", "Returns"]) $("items2").append(item(text));
  $("open2").setAttribute("aria-expanded", "true");
  $("details2").hidden = false;
});
</script></body></html>`;
// A video site with two Shorts shelves and a value only the page's own
// JavaScript can see. With lateFrame it also starts a slow iframe after its
// load event, as LinkedIn does, so Chrome reports the tab as loading again
// while the top document is already complete.
let changedSite = false;
let lateFrame = false;
const server = createServer((req, res) => {
  if (req.url === "/items") {
    res.writeHead(200, { "Content-Type": "application/json" });
    setTimeout(() => res.end(JSON.stringify(["Shipping", "Returns"])), 150);
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html" });
  if (req.url === "/flow") return res.end(flow);
  if (req.url === "/late") {
    setTimeout(() => res.end("<!doctype html><p>Late</p>"), 1500);
    return;
  }
  const late = lateFrame
    ? `<script>addEventListener("load", () => setTimeout(() => document.body.append(Object.assign(document.createElement("iframe"), { src: "/late", hidden: true })), 100))</script>`
    : "";
  res.end(`<!doctype html><html><head><title>Videos</title>
<style>body{font:16px system-ui;margin:0}.short{background:#fdd;height:120px;margin:8px}.video{background:#ddf;height:80px;margin:8px}</style>
<script>window.pageValue = 42</script>${late}</head>
<body><h1>Home</h1><section class="video">Video one</section><section data-short class="${changedSite ? "new-short" : "short"}">Short one</section>
<section class="video">Video two</section><section data-short class="${changedSite ? "new-short" : "short"}">Short two</section></body></html>`);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const siteUrl = "http://127.0.0.1:" + server.address().port + "/";

let context;
// TANSY_CHROME=1 uses the installed Google Chrome, which only loads an
// unpacked extension over the DevTools protocol.
const installed = !!process.env.TANSY_CHROME;
const launch = async () => {
  const context = await chromium.launchPersistentContext(profile, {
    channel: installed ? "chrome" : "chromium",
    executablePath: installed ? process.env.CHROME : undefined,
    headless: true,
    viewport: { width: 900, height: 700 },
    ignoreDefaultArgs: installed ? ["--disable-extensions"] : [],
    args: installed
      ? ["--enable-unsafe-extension-debugging"]
      : [
          "--disable-extensions-except=" + extension,
          "--load-extension=" + extension,
        ],
  });
  if (installed) {
    const session = await context.browser().newBrowserCDPSession();
    await session.send("Extensions.loadUnpacked", { path: extension });
  }
  return context;
};
try {
  install(config);
  context = await launch();
  const panel = await context.newPage();
  await panel.setViewportSize({ width: 380, height: 720 });
  panel.setDefaultTimeout(8000);
  panel.on("pageerror", (error) => console.error(error.message));
  const button = (name) => panel.getByRole("button", { name, exact: true });
  const message = panel.getByRole("textbox", { name: "Message" });
  // waitForFunction checks the Promise itself before storage resolves.
  // Poll completed reads and return the exact snapshot that met the condition.
  async function waitForChats(matches) {
    const deadline = Date.now() + 8000;
    do {
      const chats = await panel.evaluate(
        async () => (await chrome.storage.local.get("chats")).chats ?? [],
      );
      if (matches(chats)) return chats;
      await new Promise((resolve) => setTimeout(resolve, 30));
    } while (Date.now() < deadline);
    throw new Error("Timed out waiting for saved chat state: " + matches);
  }
  async function send(text) {
    await message.fill(text);
    await message.press("Enter");
  }
  // Apps and history live in the header menu, the picker in the + menu and the
  // agent in the model menu.
  const fromMenu = async (page, name) => {
    await page.getByRole("button", { name: "Menu" }).click();
    await page.locator("#recents").getByTitle(name).click();
  };
  const pickElement = async () => {
    await button("Add").click();
    await panel
      .locator("#more")
      .getByRole("button", { name: /Pick something|Stop picking/ })
      .click();
  };
  const done = () => panel.getByTitle("Send message").waitFor();
  const ready = () => panel.locator(".ready").waitFor();
  // Resume takes the place of Stop, and ignores the clicks meant for that one.
  const resume = async () => {
    await button("Resume").waitFor();
    await panel.waitForTimeout(550);
    await button("Resume").click();
  };
  await panel.goto("chrome-extension://" + id + "/sidepanel.html");
  await ready();
  assert.equal(
    await panel.getByRole("status").getAttribute("title"),
    "Test CLI",
  );
  await panel.getByRole("note").waitFor();

  // Turn on Chrome's "Allow User Scripts" switch for Tansy.
  const settings = await context.newPage();
  await settings.goto("chrome://extensions/?id=" + id);
  await settings.locator("#allow-user-scripts").click();
  await settings.close();
  await panel.getByRole("note").waitFor({ state: "detached" });
  console.log("User scripts banner and toggle detection passed.");

  const height = () => message.evaluate((el) => el.clientHeight);
  const initialHeight = await height();
  await message.fill("One\nTwo\nThree\nFour");
  assert.ok((await height()) > initialHeight);
  await message.fill("Line\n".repeat(50));
  assert.ok(await message.evaluate((el) => el.scrollHeight > el.clientHeight));
  await message.fill("");
  assert.equal(await height(), initialHeight);

  // A downloaded version is offered only while a restart loses nothing.
  const downloaded = (updateReady) =>
    panel.evaluate(
      (updateReady) =>
        updateReady
          ? chrome.storage.session.set({ updateReady })
          : chrome.storage.session.remove("updateReady"),
      updateReady,
    );
  const offer = panel.getByRole("button", { name: "Update now" });
  await downloaded("9.9.9");
  await offer.waitFor();
  await panel.getByText("Tansy 9.9.9 is ready").waitFor();
  await message.fill("Not sent yet");
  await offer.waitFor({ state: "detached" });
  await message.fill("");
  await offer.waitFor();
  await send("Wait");
  await panel.getByText("Hello 🌊").waitFor();
  assert.equal(await offer.count(), 0);
  await panel.getByRole("button", { name: "Stop response" }).click();
  await offer.waitFor();
  await downloaded();
  await offer.waitFor({ state: "detached" });
  await panel.getByTitle("New chat").click();

  await send("Hi");
  await panel.getByText("Hello 🌊", { exact: true }).waitFor();
  await done();
  await panel.reload();
  await ready();
  await send("Again");
  await panel.getByText("Resumed conversation").waitFor();
  await done();
  await panel.getByTitle("New chat").click();
  await send("Fail");
  await panel.getByText(/Fake failure detail/).waitFor();
  const turns = panel.locator("#messages .turn");
  const savedMessages = async () =>
    (
      await panel.evaluate(
        async () => (await chrome.storage.local.get("chats")).chats[0],
      )
    ).messages.length;
  await button("Try again").click();
  // The retry clears the old error first, so wait for its own.
  await waitForChats(([chat]) => !chat.interrupted && chat.messages[1].failed);
  await panel.getByText(/Fake failure detail/).waitFor();
  assert.equal(await turns.count(), 2);
  assert.equal(await savedMessages(), 2);
  console.log("Chat, resume, stop and error details passed.");

  // A small model names the chat beside its first turn. Without an answer, as
  // for "Fail", the chat keeps its message.
  await panel.getByTitle("New chat").click();
  await send("Tell me your name please");
  await done();
  await button("Menu").click();
  const menu = panel.locator("#past");
  await menu.getByText("Asking for a name", { exact: true }).waitFor();
  await menu.getByText("Fail", { exact: true }).waitFor();
  await panel.keyboard.press("Escape");
  await button("Try again").click();
  await turns.nth(3).waitFor();
  await done();
  assert.equal(await turns.count(), 4);
  console.log("A new chat gets a title from a small model.");

  const openRecent = async (title) => {
    await button("Menu").click();
    await panel.locator("#past").getByText(title, { exact: true }).click();
  };
  const pending = panel.getByRole("region", { name: "Queued messages" });
  const waiting = () => pending.locator(".unsent > p").allInnerTexts();
  await panel.getByTitle("New chat").click();
  await send("Wait");
  await panel.getByText("Hello 🌊").waitFor();
  await send("First queued");
  await pending.getByText("First queued").waitFor();
  await send("Discard me");
  const removeRow = pending.getByRole("button", {
    name: "Remove queued message Discard me",
  });
  const undo = panel
    .locator(".toast:not(.gone)")
    .getByRole("button", { name: "Undo" });
  await removeRow.click();
  await removeRow.waitFor({ state: "detached" });
  await undo.click();
  await pending.locator("li").nth(1).getByText("Discard me").waitFor();
  await removeRow.click();
  await removeRow.waitFor({ state: "detached" });
  // Editing a sent message works during a reply and keeps the draft.
  await message.fill("Still writing");
  await button("Edit and send again").click();
  assert.equal(await message.inputValue(), "Wait\nStill writing");
  await message.fill("");
  const model = panel.getByRole("button", { name: "AI provider" });
  assert.ok(await model.isDisabled());
  assert.match(await model.getAttribute("title"), /Wait for the reply/);
  // Nothing in a row or a sent message waits for the pointer.
  await panel.mouse.move(0, 0);
  for (const name of ["Send now", "Edit queued message"])
    assert.equal(
      await pending
        .getByRole("button", { name })
        .first()
        .evaluate((el) => getComputedStyle(el).opacity),
      "1",
    );
  assert.equal(
    await panel
      .locator(".turn.user .acts")
      .first()
      .evaluate((el) => getComputedStyle(el).opacity),
    "1",
  );
  await send("Second queued");
  await pending.getByText("Second queued").waitFor();
  await pending
    .locator("li")
    .filter({ hasText: "Second queued" })
    .press("Alt+ArrowUp");
  await pending.locator("li").first().getByText("Second queued").waitFor();
  await panel.reload();
  await ready();
  await pending.locator("li").first().getByText("Second queued").waitFor();
  await pending.locator("li").first().press("Alt+ArrowDown");
  await pending.locator("li").first().getByText("First queued").waitFor();
  await message.press("ArrowUp");
  await panel.waitForFunction(
    () => document.querySelector("#msg").value === "Second queued",
  );
  // It keeps its place while it is edited.
  await pending.getByText("Editing in the composer").waitFor();
  assert.deepEqual(await waiting(), ["First queued", "Second queued"]);
  assert.equal(await button("Clear queue").count(), 0);
  await button("Update queued message").click();
  await pending.getByText("Editing").waitFor({ state: "detached" });
  assert.equal(await message.inputValue(), "");
  assert.deepEqual(await waiting(), ["First queued", "Second queued"]);
  await button("New chat").click();
  await send("Parallel wait");
  await panel.getByText("Still running").waitFor();
  const runs = panel.getByRole("navigation", { name: "Running chats" });
  await runs.getByRole("button").nth(1).waitFor();
  await button("Menu").click();
  await panel
    .locator("#past li")
    .filter({ hasText: /^Wait/ })
    .getByText("Running · 2 queued")
    .waitFor();
  const clearAll = button("Clear all");
  assert.equal(await clearAll.getAttribute("aria-disabled"), "true");
  assert.equal(await clearAll.getAttribute("title"), "A chat is running");
  await clearAll.getByText("A chat is running").waitFor();
  await panel.keyboard.press("Escape");
  await runs.getByRole("button", { name: /^Wait ·/ }).click();
  // Clicking Stop again must not resume what waits.
  await button("Stop response").click({ clickCount: 3, delay: 60 });
  await button("Resume").waitFor();
  await pending.getByText("Queue paused").waitFor();
  await runs.getByRole("button", { name: /^Parallel wait ·/ }).waitFor();
  assert.equal(await runs.getByRole("button").count(), 1);
  await resume();
  await openRecent("Parallel wait");
  await button("Stop response").waitFor();
  const records = await waitForChats((chats) => {
    const chat = chats.find((c) => c.title === "Wait");
    return chat?.messages.length === 6 && !chat.interrupted;
  });
  const first = records.find((c) => c.title === "Wait");
  const second = records.find((c) => c.title === "Parallel wait");
  assert.notEqual(first.sessionId, second.sessionId);
  assert.equal(first.messages[1].stopped, true);
  assert.deepEqual(
    first.messages.filter((m) => m.role === "user").map((m) => m.text),
    ["Wait", "First queued", "Second queued"],
  );
  for (const index of [3, 5])
    assert.equal(
      first.messages[index].parts[0].text,
      first.messages[index - 1].text + " " + first.sessionId,
    );
  await send("Fail");
  await pending.getByText("Fail").waitFor();
  await send("After failure");
  await pending.getByText("After failure").waitFor();
  await button("Stop response").click();
  await resume();
  await panel.getByText(/Fake failure detail/).waitFor();
  await button("Resume").waitFor();
  await panel.reload();
  await ready();
  await pending.getByText("After failure").waitFor();
  await button("Resume").click();
  await panel.getByText("Resumed conversation").waitFor();
  await done();
  console.log(
    "Parallel sessions, FIFO, scoped stop, failure pause and reload passed.",
  );

  const site = await context.newPage();
  site.setDefaultTimeout(8000);
  await site.goto(siteUrl);
  await site.bringToFront();
  // The two MCP sessions are open together. Finish the first in the
  // background, then check both its queued tool call and its unsent draft.
  await panel.locator(".empty #msg").waitFor();
  await send("Hold videos");
  await site.waitForFunction(() => document.body.dataset.hold === "yes");
  await send("Read the new tab");
  await pending.getByText("Read the new tab").waitFor();
  assert.equal(
    await panel.locator(".turn-host").textContent(),
    new URL(siteUrl).host,
  );
  // A queued message names its site only when another one is on screen.
  assert.equal(await pending.locator("li small").count(), 0);
  const elsewhere = await context.newPage();
  await elsewhere.goto(siteUrl.replace("127.0.0.1", "localhost"));
  await elsewhere.bringToFront();
  await panel.locator(".empty #msg").waitFor();
  await openRecent("Hold videos");
  await pending
    .locator("li small")
    .getByText(new URL(siteUrl).host, { exact: true })
    .waitFor();
  await elsewhere.close();
  await site.bringToFront();
  // The panel is back on the first tab once the site needs no name.
  await pending.locator("li small").waitFor({ state: "detached" });
  await pending.getByText("Read the new tab").waitFor();
  await message.fill("Keep this draft");
  const flowTab = await context.newPage();
  await flowTab.goto(siteUrl + "flow");
  await flowTab.bringToFront();
  const links = panel.getByRole("navigation", { name: "On this site" });
  await links.getByText("Hold videos").waitFor();
  if (process.env.TANSY_NAV)
    await panel.screenshot({ path: process.env.TANSY_NAV });
  assert.equal(await message.inputValue(), "");
  assert.equal(await panel.locator("#messages").count(), 0);
  await links.getByTitle("Add context from Hold videos").click();
  await message.fill("Draft in Flow");
  await site.bringToFront();
  await pending.getByText("Read the new tab").waitFor();
  assert.equal(await message.inputValue(), "Keep this draft");
  assert.equal(await panel.locator("#ask .references").count(), 0);
  await flowTab.bringToFront();
  await button("Remove context from Hold videos").click();
  assert.equal(await message.inputValue(), "Draft in Flow");
  await button("Add").click();
  await button("Add context").click();
  if (process.env.TANSY_CONTEXT)
    await panel.screenshot({ path: process.env.TANSY_CONTEXT, animations: "disabled" });
  await panel.getByRole("searchbox").fill("Hold videos");
  await panel.locator("#more").getByText("Hold videos").click();
  await panel.locator("#ask .references").getByText("Hold videos").waitFor();
  await send("Hold flow");
  await flowTab.waitForFunction(() => document.body.dataset.hold === "yes");
  await site.evaluate(() => document.dispatchEvent(new Event("release")));
  // Only the chat on screen is still working, so the pills are gone.
  await panel
    .getByRole("navigation", { name: "Running chats" })
    .waitFor({ state: "detached" });
  assert.equal(await panel.getByText("New target is Videos").count(), 0);
  await site.bringToFront();
  await panel.getByText("New target is Videos").waitFor();
  assert.equal(await message.inputValue(), "Keep this draft");
  await flowTab.bringToFront();
  await button("Stop response").waitFor();
  assert.equal(await message.inputValue(), "");
  // The most recent reply belongs to the other tab.
  await panel.reload();
  await ready();
  await button("Stop response").waitFor();
  await flowTab.evaluate(() => document.dispatchEvent(new Event("release")));
  await panel.getByText("Released Flow").waitFor();
  await done();
  await flowTab.close();
  await site.bringToFront();
  await panel.getByText("Released Videos").waitFor();
  await site.goto(siteUrl.replace("127.0.0.1", "localhost"));
  await panel.locator(".empty #msg").waitFor();
  assert.equal(await message.inputValue(), "");
  assert.equal(await links.count(), 0);
  await panel.reload();
  await ready();
  await panel.locator(".empty #msg").waitFor();
  await site.goto(siteUrl);
  await panel.getByText("Released Videos").waitFor();
  console.log("Two live MCP sessions, queued tab ownership and drafts passed.");

  // A queued request must not run on a different document after a reload.
  await button("New chat").click();
  await send("Wait after reload");
  await panel.getByText("Still running").waitFor();
  await send("Read the new tab");
  await pending.getByText("Read the new tab").waitFor();
  await waitForChats(
    ([chat]) => chat?.title === "Wait after reload" && chat.queue?.length === 1,
  );
  await panel.reload();
  await ready();
  await panel.getByText("Still running").waitFor();
  await button("Stop response").click();
  await button("Resume").waitFor();
  await site.goto(siteUrl + "?different=1");
  await site.bringToFront();
  await resume();
  await panel.getByText(/target tab closed or changed/).waitFor();
  assert.equal(await panel.getByText("New target is Videos").count(), 0);
  await site.goto(siteUrl);
  console.log(
    "Reload reconnects to the running turn and queued targets reject URL changes.",
  );

  // Discard the entire panel document. Only the service worker can answer
  // the MCP calls, consume the queue and hold the consent request now.
  const panelUrl = panel.url();
  const worker = context.serviceWorkers()[0];
  const badge = () => worker.evaluate(() => chrome.action.getBadgeText({}));
  await button("New chat").click();
  await send("Hold videos");
  await site.waitForFunction(() => document.body.dataset.hold === "yes");
  await send("Try a wider scope");
  await pending.getByText("Try a wider scope").waitFor();
  await button("New chat").click();
  await send("Parallel wait");
  await panel.getByText("Still running").waitFor();
  assert.equal(await badge(), "2");
  await panel.goto("about:blank");
  await site.evaluate(() => document.dispatchEvent(new Event("release")));
  await worker.evaluate(async () => {
    for (let i = 0; i < 160; i++) {
      if ((await chrome.action.getBadgeText({})) === "!") return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("No pending consent while the panel was closed");
  });
  await panel.goto(panelUrl);
  await ready();
  await panel.getByRole("navigation", { name: "Running chats" })
    .getByRole("button", { name: /Hold videos.*Awaiting approval/ }).click();
  await panel.locator("#app-consent[open]").waitFor();
  await panel.reload();
  await ready();
  await panel
    .locator("#app-consent[open]")
    .getByRole("button", { name: "Cancel" })
    .click();
  await panel.getByText("Scope denied.").waitFor();
  await done();
  assert.equal(await badge(), "1");
  await button("Menu").click();
  await panel
    .locator("#past li")
    .filter({ hasText: "Running" })
    .getByText("Parallel wait", { exact: true })
    .click();
  await button("Stop response").click();
  await done();
  assert.equal(await badge(), "");
  console.log(
    "Panel teardown preserves both turns, the queue, live approvals and the badge.",
  );

  // Stop the worker itself in this temporary profile. Neither the running
  // prompt nor its queue should be submitted again by a replacement worker.
  await button("New chat").click();
  await send("Wait after reload");
  await panel.getByText("Still running").waitFor();
  await send("Deferred queued");
  await pending.getByText("Deferred queued").waitFor();
  await waitForChats(
    ([chat]) => chat?.queue?.[0]?.text === "Deferred queued" && chat.sessionId,
  );
  const control = await context.newCDPSession(panel);
  await control.send("ServiceWorker.enable");
  await control.send("ServiceWorker.stopAllWorkers");
  await panel.getByText(/background session was interrupted/).waitFor();
  await pending.getByText("Deferred queued").waitFor();
  await button("Resume").click();
  await panel.getByText(/^Deferred queued [a-f0-9-]+$/).waitFor();
  await done();
  await control.detach();
  console.log(
    "Worker interruption restores a paused queue without replaying side effects.",
  );

  await button("New chat").click();
  await send("Wait");
  await panel.getByText("Hello 🌊").waitFor();
  await send("Later queued");
  await pending.getByText("Later queued").waitFor();
  await send("Priority queued");
  await pending
    .locator("li")
    .filter({ hasText: "Priority queued" })
    .press("Control+Enter");
  await panel.getByText(/^Later queued [a-f0-9-]+$/).waitFor();
  await done();
  const priority = await panel.evaluate(
    async () => (await chrome.storage.local.get("chats")).chats[0],
  );
  assert.equal(priority.messages[1].stopped, true);
  assert.deepEqual(
    priority.messages.filter((m) => m.role === "user").map((m) => m.text),
    ["Wait", "Priority queued", "Later queued"],
  );
  await send("Wait after reload");
  await panel.getByText("Still running").waitFor();
  await send("Remove one");
  await pending.getByText("Remove one").waitFor();
  await send("Remove two");
  await send("Remove three");
  const rows = pending.locator("li");
  await rows.nth(2).getByText("Remove three").waitFor();
  // The queue ends the conversation and only names another site.
  assert.equal(await panel.locator(".log > .queue:last-child").count(), 1);
  assert.equal(await rows.locator("small").count(), 0);
  // The rows around a removed one wait for the pointer to leave.
  const removeOf = (name) =>
    pending.getByRole("button", { name: "Remove queued message " + name });
  const top = async (name) =>
    (await rows.filter({ hasText: name }).boundingBox()).y;
  await removeOf("Remove two").hover();
  const places = [await top("Remove one"), await top("Remove three")];
  await removeOf("Remove two").click();
  await removeOf("Remove two").waitFor({ state: "detached" });
  assert.deepEqual([await top("Remove one"), await top("Remove three")], places);
  await panel.mouse.move(200, 20);
  await rows.nth(2).waitFor({ state: "detached" });
  await undo.click();
  await rows.nth(1).getByText("Remove two").waitFor();
  // With the keyboard, the next row takes the focus.
  await rows.nth(1).press("Delete");
  await removeOf("Remove two").waitFor({ state: "detached" });
  assert.match(
    await panel.evaluate(() => document.activeElement.ariaLabel),
    /^Queued message 2 of 2, not sent: Remove three/,
  );
  await undo.click();
  await rows.nth(1).getByText("Remove two").waitFor();
  const clear = pending.getByRole("button", { name: "Clear queue" });
  await clear.click();
  await pending.waitFor({ state: "detached" });
  // The reply stops before Undo: the queue comes back in order and paused.
  await button("Stop response").click();
  await done();
  await undo.click();
  await button("Resume").waitFor();
  assert.deepEqual(await waiting(), [
    "Remove one",
    "Remove two",
    "Remove three",
  ]);
  assert.match(await model.getAttribute("title"), /Send or clear the queue/);
  assert.ok(
    !(await panel.locator(".turn.user").allInnerTexts()).some((t) =>
      t.includes("Remove"),
    ),
  );
  await clear.click();
  await pending.waitFor({ state: "detached" });
  await send("Wait after reload");
  await panel.getByText("Still running").nth(1).waitFor();
  await send("Button queued");
  await pending.getByRole("button", { name: "Send now" }).click();
  await panel.getByText(/^Button queued [a-f0-9-]+$/).waitFor();
  await done();
  await send("Wait after reload");
  await panel.getByText("Still running").nth(2).waitFor();
  await message.fill("Shortcut queued");
  await message.press("Control+Enter");
  await panel.getByText(/^Shortcut queued [a-f0-9-]+$/).waitFor();
  await done();
  await send("Wait after reload");
  await panel.getByText("Still running").nth(3).waitFor();
  await send("Next queued");
  await pending.getByText("Next queued").waitFor();
  await message.press("Control+Shift+Enter");
  await panel.getByText(/^Next queued [a-f0-9-]+$/).waitFor();
  await done();
  console.log("Queue reorder, edit, clear and the send-now controls passed.");

  await button("New chat").click();
  await site.evaluate(() => delete document.body.dataset.hold);
  await send("Hold videos");
  await site.waitForFunction(() => document.body.dataset.hold === "yes");
  for (const text of ["First", "Second", "Third"]) {
    await send(text + " queued");
    await pending.getByText(text + " queued").waitFor();
  }
  await send("Fourth queued");
  await pending.getByText("Show all 4 queued").waitFor();
  assert.deepEqual(await waiting(), ["First queued", "Second queued"]);
  // Moving the last one on screen down opens the list, and nothing else moves.
  const placeOf = async (text) => (await pending.getByText(text).boundingBox()).y;
  const firstPlace = await placeOf("First queued");
  const down = await button("Move down Second queued").boundingBox();
  await panel.mouse.click(down.x + 10, down.y + 10);
  await pending.locator("li").nth(2).getByText("Second queued").waitFor();
  assert.equal(await placeOf("First queued"), firstPlace);
  // Another message is under the pointer now, but the same one moves on.
  await panel.mouse.click(down.x + 10, down.y + 10);
  await pending.locator("li").nth(3).getByText("Second queued").waitFor();
  assert.deepEqual(
    await waiting(),
    ["First", "Third", "Fourth", "Second"].map((n) => n + " queued"),
  );
  assert.equal(
    await button("Move down Second queued").getAttribute("title"),
    "Already the last one",
  );
  await button("Show fewer").click();
  assert.deepEqual(await waiting(), ["First queued", "Third queued"]);

  // An edited message waits when its turn comes, even after it moved. The
  // queue goes on from it, in order, once it is updated.
  await message.fill("Keep writing");
  await button("Edit queued message First queued").click();
  await pending.getByText("Editing in the composer").waitFor();
  assert.equal(await message.inputValue(), "First queued");
  await message.fill("First changed queued");
  await button("Move up Third queued").click();
  await pending.locator("li").first().getByText("Third queued").waitFor();
  await site.evaluate(() => document.dispatchEvent(new Event("release")));
  await panel.getByText(/^Third queued [a-f0-9-]+$/).waitFor();
  await waitForChats(
    ([chat]) => chat.held?.windowId !== undefined && !chat.interrupted,
  );
  await button("Stop response").waitFor({ state: "detached" });
  assert.equal(await panel.locator(".turn.user").count(), 2);
  assert.equal(await pending.getByText("Queue paused").count(), 0);
  await message.press("Enter");
  await panel.getByText(/^Second queued [a-f0-9-]+$/).waitFor();
  await done();
  assert.equal(await message.inputValue(), "Keep writing");
  assert.deepEqual(await panel.locator(".turn.user .me").allInnerTexts(), [
    "Hold videos",
    "Third queued",
    "First changed queued",
    "Fourth queued",
    "Second queued",
  ]);

  // Cancel leaves the message and the draft as they were.
  await message.fill("");
  await send("Wait after reload");
  await panel.getByText("Still running").waitFor();
  await send("One queued");
  await pending.getByText("One queued").waitFor();
  await message.fill("Keep writing");
  await message.press("Alt+ArrowUp");
  await button("Cancel editing").waitFor();
  await message.fill("Not this");
  // The buttons that take each other's place ignore a second click.
  await button("Cancel editing").dblclick();
  await button("Edit queued message One queued").dblclick({ delay: 60 });
  await button("Cancel editing").click({ delay: 600 });
  assert.equal(await message.inputValue(), "Keep writing");
  assert.deepEqual(await waiting(), ["One queued"]);
  // It can leave the queue from another window. The edit is not lost.
  await message.press("Alt+ArrowUp");
  await button("Cancel editing").waitFor();
  await message.fill("My edit");
  await panel.evaluate(async () => {
    const { chats } = await chrome.storage.local.get("chats");
    const port = chrome.runtime.connect({ name: "tansy-chat" });
    await new Promise((resolve) => {
      port.onMessage.addListener((m) => m.type === "ack" && resolve());
      const { id, queue } = chats[0];
      const command = { type: "discard", id, itemId: queue[0].id };
      port.postMessage({ token: "gone", command });
    });
    port.disconnect();
  });
  await panel.getByText("That message left the queue").waitFor();
  assert.equal(await message.inputValue(), "My edit\nKeep writing");
  // Closing the panel ends the edit, and the message only waits its turn.
  await message.fill("");
  await send("Two queued");
  await pending.getByText("Two queued").waitFor();
  await message.press("ArrowUp");
  await button("Cancel editing").waitFor();
  await panel.reload();
  await ready();
  await button("Edit queued message Two queued").waitFor();
  await waitForChats(([chat]) => !chat.held && chat.queue.length === 1);
  await button("Send now").click();
  await panel.getByText(/^Two queued [a-f0-9-]+$/).waitFor();
  await done();
  console.log("A queued message is edited in place and never sent meanwhile.");

  // An app error in the chat can be fixed during a later reply. The fix waits
  // in the queue once, and what the user is writing stays.
  await button("New chat").click();
  await send("Hi");
  await panel.getByText("Hello 🌊", { exact: true }).waitFor();
  await done();
  const [{ id: broken }] = await waitForChats(
    ([chat]) =>
      chat.messages[0].text === "Hi" &&
      chat.messages.length === 2 &&
      !chat.interrupted,
  );
  await panel.evaluate(async (id) => {
    const port = chrome.runtime.connect({ name: "tansy-chat" });
    await new Promise((resolve, reject) => {
      port.onMessage.addListener((m) => {
        if (m.type !== "ack") return;
        if (m.error) reject(new Error(m.error));
        else resolve();
      });
      port.postMessage({
        token: "fix",
        command: { type: "toolError", id, text: "total is not defined" },
      });
    });
    port.disconnect();
  }, broken);
  const fix = panel.locator("#messages").getByRole("button", { name: "Fix it" });
  await fix.waitFor();
  await send("Wait after reload");
  await panel.getByText("Still running").waitFor();
  await message.fill("Still writing");
  await panel.locator("input[data-attach]").setInputFiles({
    name: "page.png",
    mimeType: "image/png",
    buffer: await panel.screenshot(),
  });
  const attached = panel.locator("#ask .thumb");
  await attached.waitFor();
  assert.equal(await panel.locator("#messages button:disabled").count(), 0);
  await fix.dblclick();
  await pending.getByText("Fix this app error: total is not defined").waitFor();
  await fix.waitFor({ state: "detached" });
  assert.equal(await pending.locator("li").count(), 1);
  assert.equal(await message.inputValue(), "Still writing");
  assert.equal(await attached.count(), 1);
  await button("Stop response").click();
  // A draft keeps the send button, so the message itself goes on.
  await pending.getByText("Queue paused").waitFor();
  assert.equal(await button("Resume").count(), 0);
  await pending.getByRole("button", { name: "Send now" }).click();
  await pending.waitFor({ state: "detached" });
  const [fixed] = await waitForChats(
    ([chat]) => !chat.interrupted && chat.messages.length === 7,
  );
  assert.equal(
    fixed.messages[5].text,
    "Fix this app error: total is not defined",
  );
  assert.equal(fixed.messages[5].images, undefined);
  assert.equal(await message.inputValue(), "Still writing");
  assert.equal(await attached.count(), 1);
  await fix.waitFor();
  await message.fill("");
  await button("Remove image 1").click();
  console.log("Fix it queues once during a reply and keeps the draft.");

  const shortsHidden = (hidden) =>
    site.waitForFunction(
      (hidden) =>
        [...document.querySelectorAll(".short")].every(
          (e) => (getComputedStyle(e).display === "none") === hidden,
        ),
      hidden,
    );
  await shortsHidden(false);
  lateFrame = true;
  await site.reload();
  await panel.getByTitle("New chat").click();
  await send("Hide shorts");
  try {
    await panel
      .getByText("Saved No Shorts. Verified: none on")
      .waitFor({ timeout: 20000 });
  } catch (error) {
    console.error(await panel.locator("main").innerText());
    throw error;
  }
  await panel.getByText("Looked at the page").first().waitFor();
  await panel
    .locator(".trail")
    .filter({ hasText: "Local results" })
    .first()
    .getByRole("button")
    .click();
  await panel
    .getByText(/shorts: Passed · 2 checked/)
    .first()
    .waitFor();
  await button("Close activity").click();
  await panel.locator(".scope").getByText("No Shorts").waitFor();
  await shortsHidden(true);
  await site.reload();
  await shortsHidden(true);
  assert.equal(await site.evaluate(() => document.body.dataset.tansy), "on");
  if (process.env.TANSY_SCREENSHOT)
    await panel.screenshot({ path: process.env.TANSY_SCREENSHOT });
  lateFrame = false;
  console.log(
    "The agent saw the page, ran JavaScript, saved an app and verified it, although an iframe kept loading after the page load.",
  );

  await site.goto(siteUrl + "flow");
  await panel.getByTitle("New chat").click();
  await send("Inspect details");
  await site.waitForFunction(() => document.body.dataset.waiting === "true");
  const other = await context.newPage();
  await other.goto(siteUrl);
  await other.bringToFront();
  await links.getByText("Inspect details").click();
  await panel.getByText(/This message goes to/).waitFor();
  await site.evaluate(() => document.dispatchEvent(new Event("continue-test")));
  try {
    await panel
      .getByText(/^Inspected o\d+: the replica matches\.$/)
      .waitFor({ timeout: 20000 });
  } catch (error) {
    console.error(await panel.locator("main").innerText());
    throw error;
  }
  await panel.getByText("Listed controls").first().waitFor();
  await panel.getByText("Observed what changed").first().waitFor();
  await done();
  assert.equal(
    await site.locator("#open").getAttribute("aria-expanded"),
    "true",
  );
  assert.equal(await other.title(), "Videos");
  await send("Read the new tab");
  await panel.getByText("New target is Videos").waitFor();
  await done();
  await other.close();
  await site.bringToFront();
  console.log(
    "The agent inspected the original tab in the background, skipped capture and retargeted on the next message.",
  );

  // A native conversation can inspect the page and then build and edit a panel app.
  assert.equal(await panel.locator(".modes, [title=Tools]").count(), 0);
  await send("Build a clock");
  await panel.getByText("Panel clock is ready.").waitFor();
  await done();
  await panel.locator("[data-tool-block]").waitFor();
  await panel.reload();
  await ready();
  await send("Update the clock");
  await panel.getByText("Updated clock is ready.").waitFor();
  await done();
  await send("Try a wider scope");
  await panel
    .getByRole("dialog", { name: "Allow site access?" })
    .getByText("Cancel")
    .click();
  await panel.getByText("Scope denied.").waitFor();
  await done();
  await send("Try deleting the clock");
  const deletion = panel.getByRole("dialog", { name: "Delete app?" });
  assert.equal(
    await deletion
      .getByRole("button", { name: "Delete app" })
      .evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(198, 40, 40)",
  );
  await deletion.getByText("Cancel").click();
  await panel.getByText("Deletion denied.").waitFor();
  await done();
  // The header title opens the app's controls.
  await panel.locator(".scope").getByText("Updated clock").click();
  await button("Undo to v1").click();
  await panel.locator(".scope").getByText("Panel clock").waitFor();
  await button("Redo to v2").click();
  await panel.locator(".scope").getByText("Updated clock").waitFor();
  assert.equal(await panel.locator('.app-panel details, [role="switch"]').count(), 0);
  await button("View code").click();
  await button("Check code").click();
  await panel.locator(".app-panel").getByText("Syntax valid · Stopped").waitFor();
  await button("Close code").click();
  await panel.locator(".app-panel").getByText("Inspect details", { exact: true }).waitFor();
  await fromMenu(panel, "Apps");
  assert.equal(await panel.locator("#library .t:not([data-template])").count(), 2);
  assert.equal(await panel.locator("#library li.on").count(), 1);
  // The name launches a panel app. Opening the editor is a separate choice.
  await button("Open Updated clock").locator("b").click();
  await panel.locator("#viewer").waitFor();
  // Its chat stays under it, folded.
  assert.equal(await panel.locator(".app-panel, #messages").count(), 0);
  assert.equal(
    await message.getAttribute("placeholder"),
    "Ask or change anything…",
  );
  await panel.getByTitle("Close viewer").click();
  // Until the next frame Chrome still sends clicks to the app on screen.
  await panel.locator("#viewer").waitFor({ state: "hidden" });
  await button("More for Updated clock").click();
  await button("Edit in chat").click();
  await panel.locator(".scope").click();
  const clockSettings = panel.getByRole("group", { name: "Updated clock settings" });
  await button("Open app").click();
  await panel.getByTitle("Close viewer").click();
  await panel.locator("#viewer").waitFor({ state: "hidden" });
  await button("Undo to v1").click();
  await panel.locator("#stage iframe").waitFor({ state: "attached" });
  await panel.locator(".scope").getByText("Panel clock").waitFor();
  await button("Redo to v2").click();
  await clockSettings.getByRole("button", { name: "Stop", exact: true }).click();
  await fromMenu(panel, "Apps");
  await button("More for Updated clock").click();
  await panel.locator("#toolMenu [data-delete]").click();
  await button("More for Updated clock").waitFor({ state: "detached" });
  await panel.getByTitle("Back to chat").click();
  await site.bringToFront();
  console.log(
    "One chat inspected a site, built an app, resumed and edited it in place.",
  );

  // Pick an element. The selecting click must not reach the page.
  await site.reload();
  const overlay = (present) =>
    site.waitForFunction(
      (present) => !!document.querySelector("tansy-overlay") === present,
      present,
    );
  await panel.getByTitle("New chat").click();
  await pickElement();
  await panel.locator('.more[aria-pressed="true"]').waitFor();
  await overlay(true);
  await panel.keyboard.press("Escape");
  await panel.locator('.more[aria-pressed="false"]').waitFor();
  await overlay(false);
  await pickElement();
  await overlay(true);
  const box = await site.locator("#open").boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await site.mouse.move(x - 4, y);
  await site.mouse.move(x, y);
  const selected = (kind) =>
    site.locator(`tansy-overlay[data-selected="${kind}"]`).waitFor({
      state: "attached",
    });
  await selected("button");
  if (process.env.TANSY_OVERLAY) {
    await site.waitForTimeout(500);
    await site.screenshot({ path: process.env.TANSY_OVERLAY });
    await panel.screenshot({ path: process.env.TANSY_PICKING });
  }
  // Arrow keys in the panel adjust the selection on the page.
  await panel.keyboard.press("ArrowUp");
  await selected("div");
  await panel.keyboard.press("ArrowDown");
  await selected("button");
  await site.mouse.click(x, y);
  const chip = panel.locator(".composer .pick");
  await chip.getByText("button", { exact: true }).waitFor();
  await chip.getByText("Details").waitFor();
  assert.equal(
    await site.locator("#open").getAttribute("aria-expanded"),
    "false",
  );
  assert.equal(await panel.locator('.more[aria-pressed="true"]').count(), 0);
  await overlay(false);
  await message.fill("Make these green");
  await chip.getByRole("button", { name: "+1" }).click();
  await chip.getByRole("button", { name: "All 2" }).waitFor();
  assert.equal(await message.inputValue(), "Make these green");
  assert.equal(await panel.locator(".user").count(), 0);
  if (process.env.TANSY_COMPOSER) {
    await panel.waitForTimeout(500);
    await panel.screenshot({ path: process.env.TANSY_COMPOSER });
  }
  await message.fill("");
  assert.equal(
    await message.getAttribute("placeholder"),
    "What should happen to these?",
  );
  await send("What is this?");
  await panel
    .getByText('You picked button "Details" and its twin')
    .waitFor({ timeout: 20000 });
  assert.equal(await chip.count(), 0);
  const sent = panel.locator(".user .pick");
  await sent.getByText("All 2").waitFor();
  await sent.hover();
  await overlay(true);
  if (process.env.TANSY_PICK)
    await panel.screenshot({ path: process.env.TANSY_PICK });
  console.log(
    "The picker selects without clicking, adjusts, cancels, groups and highlights.",
  );

  await message.hover();
  await overlay(false);
  await message.fill("Unsent draft");
  await pickElement();
  await overlay(true);
  await site.mouse.move(x - 4, y);
  await site.mouse.move(x, y);
  await selected("button");
  await site.mouse.click(x, y);
  await chip.getByText("Details").waitFor();
  await button("Menu").click();
  await panel
    .locator("#past")
    .getByText("Hide shorts", { exact: true })
    .click();
  await panel.locator(".scope").getByText("No Shorts").waitFor();
  assert.equal(await message.inputValue(), "");
  assert.equal(await chip.count(), 0);
  console.log("Recent chats open without the previous draft or selections.");

  // Reconciliation in either runtime must preserve the other's registrations.
  const htmlTool = async (page, type) => {
    const reply = await page.evaluate(async (type) => {
      const html =
        '<!-- tansy {"name":"Mark videos","ui":false,"matches":["http://127.0.0.1/*"]} -->' +
        '<script>document.body.dataset.videos = "marked"; tk.onCleanup(() => delete document.body.dataset.videos);</script>';
      return chrome.runtime.sendMessage({ type, id: "mark-videos", html });
    }, type);
    assert.equal(reply.ok, true, reply.error);
  };
  const marked = (page) =>
    page.waitForFunction(() => document.body.dataset.videos === "marked");
  await site.goto(siteUrl);
  await site.locator(".short").first().waitFor({ state: "attached" });
  await htmlTool(panel, "save");
  await htmlTool(panel, "run");
  await marked(site);
  await fromMenu(panel, "Apps");
  await panel.getByText("1 chat").waitFor();
  await panel.getByRole("heading", { name: "Templates" }).waitFor();
  assert(
    await panel
      .locator("#tools")
      .evaluate(
        (el) =>
          el.scrollHeight <= el.clientHeight ||
          getComputedStyle(el).overflowY === "auto",
      ),
  );
  await button("Mark videos").click();
  // Without chats there is one way to change it, which starts the first one.
  await button("Edit in chat").waitFor();
  assert.equal(await button("New chat about this app").count(), 0);
  await fromMenu(panel, "Apps");
  await panel.getByRole("heading", { name: "Templates" }).waitFor();
  await button("Pause Mark videos").waitFor();
  assert.equal(await panel.locator('#library [role="switch"]').count(), 0);
  if (process.env.TANSY_LIBRARY)
    await panel.screenshot({
      path: process.env.TANSY_LIBRARY,
      animations: "disabled",
    });
  await button("Pause No Shorts").click();
  await shortsHidden(false);
  await site.reload();
  await shortsHidden(false);
  await marked(site);
  await button("Start No Shorts").click();
  await shortsHidden(true);
  await button("No Shorts").click();
  await button("New chat about this app").click();
  await panel.locator(".scope").getByText("No Shorts").waitFor();
  await send("Rename the app");
  await panel.getByText("Renamed the app.").waitFor();
  await panel.locator(".scope").getByText("No Shorts v2").waitFor();
  await panel.locator(".scope").click();
  await panel.locator(".app-panel").getByRole("button", { name: /Hide shorts/ }).waitFor();
  await panel.locator(".app-panel").getByRole("button", { name: /Rename the app/ }).waitFor();
  // The screen is about the app, so its name is the title and not the chat's.
  assert.equal(await panel.locator(".scope").innerText(), "No Shorts v2");
  if (process.env.TANSY_APPS)
    await panel.screenshot({ path: process.env.TANSY_APPS });
  console.log("Starting, pausing, chatting about and editing apps passed.");

  // Pausing and undoing are in view without pointing at the header.
  await panel.keyboard.press("Escape");
  await panel.locator(".app-panel").waitFor({ state: "detached" });
  const header = panel.getByRole("banner");
  const power = header.getByRole("button", { name: /^(Pause|Start) No Shorts/ });
  await panel.evaluate(() => document.activeElement?.blur());
  await panel.locator("#view").hover();
  await panel.setViewportSize({ width: 320, height: 720 });
  for (const action of [power, button("Undo to v1")]) {
    assert(
      await action.evaluate((el) =>
        el.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
      ),
    );
    const { x, width } = await action.boundingBox();
    assert(x >= 0 && x + width <= 320);
  }
  await panel.setViewportSize({ width: 380, height: 720 });
  if (process.env.TANSY_HEADER)
    await panel.screenshot({ path: process.env.TANSY_HEADER });
  await power.click();
  await shortsHidden(false);
  await power.click();
  await shortsHidden(true);
  await panel.locator(".scope").click();
  if (process.env.TANSY_HEADER)
    await panel.screenshot({
      path: process.env.TANSY_HEADER.replace(".png", "-open.png"),
    });
  // A paused app says so first, next to its one primary action, and leaves out
  // what needs it running.
  const shorts = panel.getByRole("group", { name: "No Shorts v2 settings" });
  const primary = shorts.locator('[data-variant="primary"]');
  const only = async (name) => {
    await shorts.getByRole("heading", { name, exact: true }).waitFor();
    assert.equal(await primary.count(), 1);
  };
  await shorts.getByRole("button", { name: "Pause No Shorts v2" }).click();
  await only("Paused");
  assert.equal(await primary.innerText(), "Start");
  assert(await primary.evaluate((el) => el === document.activeElement));
  for (const name of ["Remove a feature", "Check now"])
    assert.equal(await button(name).count(), 0);
  assert.equal(await shorts.getByLabel("If it stops working").count(), 0);
  await primary.click();
  await shortsHidden(true);
  // Its script runs from the next load on, so until then nothing was checked.
  await only(/^(Running|Working)$/);
  assert.equal(await primary.innerText(), "Edit in chat");
  // The way back to the chat is ready to write in.
  await primary.click();
  await shorts.waitFor({ state: "detached" });
  await panel.waitForFunction(() => document.activeElement?.id === "msg");
  await panel.locator(".scope").click();

  await button("Undo to v1").click();
  await button("Redo to v2").click();
  await button("Remove a feature").click();
  await panel.keyboard.press("Escape");
  await panel.getByRole("dialog").waitFor({ state: "hidden" });
  await shorts.waitFor();
  await button("Remove a feature").click();
  await button("Remove Hide Shorts with AI").click();
  await panel
    .getByText("Removed Shorts and kept the marker.")
    .waitFor({ timeout: 12500 })
    .catch(async (error) => {
      console.error(await panel.locator("body").innerText());
      throw error;
    });
  await shortsHidden(false);
  assert.equal(await site.evaluate(() => document.body.dataset.tansy), "on");
  const savedApp = () =>
    panel.evaluate(async () =>
      (await chrome.storage.local.get("appCatalog")).appCatalog.apps.find(
        (a) => a.kind === "site",
      ),
    );
  const edited = await savedApp();
  assert.equal(edited.version, 3);
  assert.deepEqual(
    edited.features.map((f) => f.id),
    ["marker"],
  );
  assert.equal(edited.previous.version, 2);
  assert(!edited.previous.previous);
  await button("Undo to v2").click();
  await button("Redo to v3").waitFor();
  await shortsHidden(true);
  await marked(site);
  console.log(
    "Selective feature removal, failed checks and one-click undo passed.",
  );

  // Later checks need an app whose chat has a long title.
  await panel.evaluate(async () => {
    const { chats } = await chrome.storage.local.get("chats");
    for (const chat of chats)
      if (chat.title === "Rename the app")
        chat.title =
          "Rename the app and keep every other feature exactly as it was before this change";
    await chrome.storage.local.set({ chats });
  });
  // Restart without the bridge. The saved app still runs.
  await context.close();
  install({ ...config, uninstall: true });
  context = await launch();
  // --load-extension reinstalls the unpacked extension on every launch, so
  // wait until the background has restored the registrations.
  if (installed) {
    // Loading it over the protocol again turns "Allow User Scripts" back off.
    const toggle = await context.newPage();
    await toggle.goto("chrome://extensions/?id=" + id);
    const allow = toggle.locator("#allow-user-scripts");
    if (!(await allow.locator("cr-toggle").isChecked())) await allow.click();
    await toggle.close();
  }
  const restarted = await context.newPage();
  await restarted.goto("chrome-extension://" + id + "/sidepanel.html");
  // Without the bridge, the setup takes the place of the empty composer.
  await restarted.getByRole("button", { name: "Menu", exact: true }).waitFor();
  await restarted.waitForFunction(
    async () =>
      (await chrome.userScripts.getWorldConfigurations()).some(
        (world) => world.worldId === "ts-tool-mark-videos" && world.messaging,
      ) &&
      (await chrome.userScripts.getScripts()).some((s) =>
        s.id.endsWith("-css"),
      ) &&
      (await chrome.storage.local.get("running")).running?.["mark-videos"] &&
      (await chrome.userScripts.getScripts()).some(
        (s) => s.id === "tool:mark-videos",
      ),
  );
  const offline = await context.newPage();
  offline.setDefaultTimeout(8000);
  await offline.goto(siteUrl);
  await offline.waitForFunction(() =>
    [...document.querySelectorAll(".short")].every(
      (e) => getComputedStyle(e).display === "none",
    ),
  );
  await marked(offline);
  await htmlTool(restarted, "stop");
  await offline.waitForFunction(() => !document.body.dataset.videos);
  await offline.reload();
  await offline.waitForFunction(
    () => getComputedStyle(document.querySelector(".short")).display === "none",
  );
  await htmlTool(restarted, "run");
  await marked(offline);
  console.log("Apps and HTML tools coexist across edits, stop and restart.");
  await restarted.getByRole("navigation", { name: "On this site" })
    .getByText("No Shorts v2", { exact: true }).click();
  await restarted.locator(".err").getByRole("button", { name: "Open setup" }).waitFor();
  // The open menu covers that alert, so it offers the same way out.
  await restarted.getByRole("button", { name: "AI provider" }).click();
  await restarted.locator("#models").getByRole("button", { name: "Open setup" }).waitFor();
  await restarted.keyboard.press("Escape");
  await restarted.getByRole("button", { name: "Redo to v3" }).click();
  await restarted.getByRole("button", { name: "Undo to v2" }).click();
  await restarted.getByRole("button", { name: "Redo to v3" }).waitFor();
  await offline.waitForFunction(
    () => getComputedStyle(document.querySelector(".short")).display === "none",
  );
  install(config);
  // Setup happens in another tab. Coming back is enough.
  await offline.bringToFront();
  await restarted.bringToFront();
  await restarted.locator(".ready").waitFor();
  assert.equal(await restarted.locator(".err").count(), 0);
  console.log("Saved apps run after a restart without the bridge.");

  writeFileSync(account, "out");
  const signedOut = await context.newPage();
  signedOut.setDefaultTimeout(8000);
  await signedOut.goto("chrome-extension://" + id + "/sidepanel.html");
  await signedOut.locator(".err").getByText("Claude Code is signed out.").waitFor();
  // A new chat that cannot start gives its place to what it needs.
  await signedOut.getByRole("button", { name: "New chat", exact: true }).click();
  await signedOut.locator(".blank").getByRole("heading", { name: "Claude Code is signed out" }).waitFor();
  assert.equal(await signedOut.locator("#msg").count(), 0);
  // A reply can only be tried again with a model that answers.
  await signedOut.getByRole("button", { name: "Menu" }).click();
  await signedOut.locator("#past").getByText("Hide shorts", { exact: true }).click();
  await signedOut.locator(".turn .acts").last().waitFor();
  await signedOut.locator(".err").getByText("Claude Code is signed out.").waitFor();
  const again = signedOut.getByRole("button", { name: "Try again" });
  assert.equal(await again.count(), 0);
  // The open model menu covers the alert, so it offers the same way out.
  await signedOut.getByRole("button", { name: "AI provider" }).click();
  await signedOut.locator("#models").getByRole("button", { name: "Sign in" }).click();
  await signedOut.locator(".ready").waitFor();
  assert.equal(readFileSync(account, "utf8"), "in");
  await again.waitFor();
  assert.equal(await signedOut.locator(".err").count(), 0);
  await signedOut.close();
  rmSync(account);
  console.log("A signed-out account signs in from the chat.");

  await offline.bringToFront();
  // This fake Codex reports no account, so the model menu leaves it out. Choose it as saved settings would.
  await restarted.evaluate(() =>
    chrome.storage.local.set({ settings: { provider: "codex" } }),
  );
  await restarted.locator(".ready").waitFor();
  assert.equal(
    await restarted.getByRole("status").getAttribute("title"),
    "codex-cli test",
  );
  const codexMessage = restarted.getByRole("textbox", { name: "Message" });
  await codexMessage.fill("Codex tools");
  await codexMessage.press("Enter");
  await restarted.getByText(/Codex saw image\/jpeg, text/).waitFor();
  console.log("Codex uses the browser tools.");

  await fromMenu(restarted, "Apps");
  await restarted
    .getByRole("button", { name: "No Shorts v2", exact: true })
    .click();
  const state = (name) => restarted.getByRole("heading", { name, exact: true });
  await state("Working").waitFor({ timeout: 8000 });
  await restarted.getByRole("button", { name: "Check now" }).click();
  await restarted.getByText("Checked now: 2 of 2 features checked").waitFor({ timeout: 5000 });
  await offline.evaluate(() =>
    document.querySelectorAll("[data-short]").forEach((e) => e.remove()),
  );
  // What is not on the page any more is not counted, nor is it a failure.
  await restarted.getByText("1 of 2 features checked", { exact: true }).waitFor({ timeout: 8000 });
  await state("Working").waitFor();
  const fixIt = restarted.getByRole("button", { name: "Fix with AI", exact: true });
  assert.equal(await fixIt.count(), 0);
  changedSite = true;
  await offline.reload();
  await state("Needs attention").waitFor({ timeout: 12000 });
  const panelSettings = restarted.locator(".app-panel");
  await panelSettings.getByText("Not working: Hide Shorts").waitFor();
  assert.equal(await panelSettings.getByText("Not working", { exact: true }).count(), 1);
  await panelSettings.getByText(/^Shares app code/).waitFor();
  assert.equal(await panelSettings.locator('[data-variant="primary"]').innerText(), "Fix with AI");
  // The chat about the app hands the failure to its own agent, which knows
  // whether the edit changed what the check should expect. It asks only
  // while the agent is idle, so Fix with AI can always start.
  // Closing the app panel leaves the chat's own prompt.
  await restarted.locator(".scope").click();
  const line = restarted.getByRole("group", { name: "No Shorts v2 needs attention" });
  await line.getByText("Not working: Hide Shorts").waitFor();
  await fixIt.waitFor();
  const reply = restarted.getByRole("textbox", { name: "Message" });
  await reply.fill("Wait");
  await reply.press("Enter");
  await line.waitFor({ state: "detached" });
  await restarted.getByTitle("Stop response").click();
  await fixIt.waitFor({ timeout: 12000 });
  assert.equal(await fixIt.isEnabled(), true);
  await fixIt.click();
  await restarted
    .getByText(/fails on this page: "Hide Shorts" \(shorts\): Failed · 2 of/)
    .waitFor();
  await restarted.getByText("Resumed", { exact: true }).last().waitFor();
  // The fake agent changed nothing, so the same failure is offered again.
  await fixIt.waitFor({ timeout: 12000 });
  // Any other chat gets a short note, which leads to the app's settings.
  const newChat = restarted.getByRole("button", { name: "New chat", exact: true });
  await newChat.click();
  await line.getByRole("button", { name: "Review No Shorts v2" }).waitFor();
  await line.getByText("Not working: Hide Shorts").waitFor();
  assert.equal(await fixIt.count(), 0);
  assert.ok((await line.getByRole("alert").boundingBox()).height < 56);
  assert.deepEqual(
    await line.locator("p > *").evaluateAll((parts) =>
      parts.map((part) => part.scrollWidth <= part.clientWidth),
    ),
    [true, true],
    "neither the name nor the problem is cut",
  );
  await line.getByRole("button", { name: "Review No Shorts v2" }).click();
  await fixIt.waitFor();
  await newChat.click();
  await line.getByRole("button", { name: "Dismiss No Shorts v2" }).click();
  await line.waitFor({ state: "detached" });
  await restarted.evaluate(async () => {
    const { local } = chrome.storage;
    const keys = await local.getKeys();
    await local.remove(keys.filter((key) => key.startsWith("appRepair:")));
  });
  await line.waitFor();
  await fromMenu(restarted, "Apps");
  await restarted
    .getByRole("button", { name: "No Shorts v2", exact: true })
    .click();
  // Dismissing it in the chat stops the question. The settings still offer it.
  await restarted.getByRole("button", { name: "Edit in chat" }).click();
  await line.getByRole("button", { name: "Dismiss", exact: true }).click();
  await line.waitFor({ state: "detached" });
  await restarted.locator(".scope").click();
  await offline.reload();
  await fixIt.waitFor({ timeout: 12000 });
  await restarted
    .getByLabel("If it stops working", { exact: true })
    .selectOption("always");
  await restarted
    .getByText("Fixed with AI", { exact: true })
    .waitFor({ timeout: 15000 })
    .catch(async (e) => {
      console.error(await restarted.locator("body").innerText());
      throw e;
    });
  await state("Working").waitFor();
  assert.equal(
    await offline.locator("[data-short]").first().isVisible(),
    false,
  );
  const repaired = await restarted.evaluate(async () =>
    (await chrome.storage.local.get("appCatalog")).appCatalog.apps.find(
      (a) => a.kind === "site",
    ),
  );
  assert.equal(repaired.previous.version, 2);
  assert.deepEqual(repaired.features, repaired.previous.features);
  await restarted.getByLabel("If it stops working", { exact: true }).selectOption("ask");
  await restarted.getByRole("button", { name: "Dismiss", exact: true }).click();
  await restarted.getByRole("button", { name: "Undo to v2" }).click();
  await fixIt.click({ timeout: 12000 });
  await restarted
    .getByText("Fixed with AI", { exact: true })
    .waitFor({ timeout: 15000 });
  await state("Working").waitFor();
  assert.equal(
    await restarted.getByLabel("If it stops working", { exact: true }).inputValue(),
    "ask",
  );
  assert.equal(await offline.evaluate(() => document.body.dataset.tansy), "on");
  console.log(
    "Local checks, dismissal, restricted automatic repair and preserved evidence passed.",
  );
  // A long chat title never pushes the controls of this screen out of the panel.
  await restarted
    .locator(".app-panel")
    .getByText(/^Rename the app and keep every other feature/)
    .waitFor();
  for (const width of [320, 380, 600]) {
    await restarted.setViewportSize({ width, height: 720 });
    assert.deepEqual(
      await restarted.evaluate(() =>
        [
          ...document.querySelectorAll(
            ".phead button, .app-panel :is(button, select)",
          ),
        ]
          .filter((el) => el.checkVisibility())
          .filter((el) => {
            const { left, right } = el.getBoundingClientRect();
            return left < 0 || right > innerWidth;
          })
          .map((el) => el.ariaLabel || el.textContent),
      ),
      [],
      "Controls outside the panel at " + width,
    );
  }
  await restarted.setViewportSize({ width: 380, height: 720 });
  // Deleting acts at once. Undo brings back the app, its versions, how it is
  // repaired, that it was on, and its chats.
  const everything = () =>
    restarted.evaluate(async () => {
      const all = await chrome.storage.local.get(null);
      const app = all.appCatalog.apps.find((a) => a.kind === "site");
      return {
        app,
        repair: app && all["appRepair:" + app.id],
        chats: all.chats.map((c) => [c.id, c.appKeys]),
      };
    });
  const kept = await everything();
  assert(kept.app.previous && kept.app.enabled && kept.repair);
  await restarted.getByRole("button", { name: "Delete app" }).click();
  await offline.waitForFunction(() =>
    [...document.querySelectorAll("[data-short]")].every(
      (e) => getComputedStyle(e).display !== "none",
    ),
  );
  assert.equal((await everything()).app, undefined);
  await restarted.locator("#toasts").getByRole("button", { name: "Undo" }).click();
  await restarted
    .getByRole("button", { name: kept.app.name, exact: true })
    .click();
  await restarted.locator(".app-panel").getByText(/^Rename the app and/).waitFor();
  assert.deepEqual(await everything(), kept);
  await offline.waitForFunction(() =>
    [...document.querySelectorAll("[data-short]")].every(
      (e) => getComputedStyle(e).display === "none",
    ),
  );
  // Each kind of removal keeps its own Undo, in any order. The chat removed
  // after its app is about that app again.
  const undoOf = (message) =>
    restarted
      .locator(".toast:not(.gone)")
      .filter({ has: restarted.getByText(message, { exact: true }) })
      .getByRole("button", { name: "Undo" });
  await restarted.getByRole("button", { name: "Delete app" }).click();
  await undoOf("App deleted").waitFor();
  await restarted.getByTitle("Back to chat").click();
  await restarted.getByRole("button", { name: "Menu" }).click();
  await restarted
    .getByRole("button", {
      name: "Remove Hide shorts from history",
      exact: true,
    })
    .click();
  await undoOf("Chat removed").waitFor();
  await undoOf("App deleted").click();
  await undoOf("App deleted").waitFor({ state: "detached" });
  await undoOf("Chat removed").click();
  for (let i = 0; i < 100; i++) {
    if (isDeepStrictEqual(await everything(), kept)) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.deepEqual(await everything(), kept);
  await fromMenu(restarted, "Apps");
  await restarted
    .getByRole("button", { name: kept.app.name, exact: true })
    .click();
  await restarted.getByRole("button", { name: "Delete app" }).click();
  await restarted
    .getByRole("button", { name: "Mark videos", exact: true })
    .waitFor();
  await offline.waitForFunction(() =>
    [...document.querySelectorAll("[data-short]")].every(
      (e) => getComputedStyle(e).display !== "none",
    ),
  );
  await marked(offline);
  await htmlTool(restarted, "remove");
  await restarted.getByText("No apps yet").waitFor();
  await offline.waitForFunction(() => !document.body.dataset.videos);
  await restarted.getByTitle("Back to chat").click();
  // Chats live in the menu: open it, find the chat, then remove one from history.
  await restarted.getByRole("button", { name: "Menu" }).click();
  const past = restarted.locator("#past");
  await past
    .getByText("Hide shorts", { exact: true })
    .waitFor();
  const before = await past.locator("li").count();
  const find = restarted.getByRole("textbox", { name: "Search chats" });
  assert.ok(await find.evaluate((input) => input === document.activeElement));
  await find.fill("SHORTS hide");
  await past.getByText("Hide shorts", { exact: true }).waitFor();
  assert.ok((await past.locator("li").count()) < before);
  await find.fill("nothing like this");
  await past.getByText("No matches").waitFor();
  await find.fill("");
  await find.press("ArrowDown");
  assert.ok(
    await past
      .locator("li button")
      .first()
      .evaluate((row) => row === document.activeElement),
  );
  await past.locator("li").last().getByTitle("Remove from history").click();
  await restarted.waitForFunction(
    async (count) =>
      document.querySelectorAll("#past li").length === count &&
      (await chrome.storage.local.get("chats")).chats.length === count,
    before - 1,
  );
  // Undo brings back the same records, the chat on screen and what was being
  // written in it.
  const saved = () =>
    restarted.evaluate(async () =>
      JSON.stringify((await chrome.storage.local.get("chats")).chats),
    );
  const savedAs = async (expected) => {
    const deadline = Date.now() + 8000;
    while ((await saved()) !== expected && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(await saved(), expected);
  };
  await undoOf("Chat removed").click();
  // The menu stays open, so the chat is seen coming back to its place.
  await past.locator("li").nth(before - 1).waitFor();
  assert.ok(await past.isVisible());
  // Removals in a row share a toast. The keyboard takes back the latest one,
  // the button all of them.
  const all = await saved();
  const titles = () => past.locator("li > button:not(.ib)").allInnerTexts();
  const listed = await titles();
  for (let i = 0; i < 3; i++) {
    await past.locator("li").nth(1).getByTitle("Remove from history").click();
    await undoOf(i ? `${i + 1} chats removed` : "Chat removed").waitFor();
  }
  await restarted.keyboard.press("Control+z");
  await undoOf("2 chats removed").waitFor();
  await past.locator("li").nth(before - 3).waitFor();
  assert.deepEqual(await titles(), [listed[0], ...listed.slice(3)]);
  await undoOf("2 chats removed").click();
  await savedAs(all);
  assert.deepEqual(await titles(), listed);
  assert.ok(await past.isVisible());
  await past.getByText("Hide shorts", { exact: true }).click();
  const writing = restarted.getByRole("textbox", { name: "Message" });
  await writing.fill("Still writing");
  const complete = await saved();
  await restarted.getByRole("button", { name: "Menu" }).click();
  await past
    .getByRole("button", {
      name: "Remove Hide shorts from history",
      exact: true,
    })
    .click();
  await restarted.getByText("Chat removed", { exact: true }).waitFor();
  await restarted.waitForFunction(
    () => document.querySelector("#msg").value === "",
  );
  // Not even the chat on screen takes the menu with it.
  assert.ok(await past.isVisible());
  await undoOf("Chat removed").click();
  await restarted.waitForFunction(
    () => document.querySelector("#msg").value === "Still writing",
  );
  await savedAs(complete);
  assert.ok(await past.isVisible());
  await restarted.getByRole("button", { name: "Clear all" }).click();
  await restarted
    .getByText(before + " chats removed", { exact: true })
    .waitFor();
  await savedAs("[]");
  // A message written meanwhile stays on screen, and the old draft waits.
  await writing.fill("Something newer");
  await undoOf(before + " chats removed").click();
  await savedAs(complete);
  assert.equal(await writing.inputValue(), "Something newer");
  await writing.fill("");
  await restarted.getByRole("button", { name: "Menu" }).click();
  await past.getByText("Hide shorts", { exact: true }).click();
  assert.equal(await writing.inputValue(), "Still writing");
  await writing.fill("");
  await restarted.getByTitle("New chat").click();
  console.log(
    "Deleting an app removes it and keeps its chats, which are in the menu.",
  );

  // Upgrade a real profile with colliding legacy IDs, version history, a
  // paused site, an SDK permission, private data and both chat formats.
  const legacyId = "9d17a840-489f-4f16-80c8-b82f5248bbc7";
  await restarted.evaluate(async (id) => {
    await chrome.storage.local.remove("appCatalog");
    const site = {
      id,
      name: "Legacy site",
      version: 3,
      matches: ["https://example.com/*"],
      enabled: false,
      css: "body{color:tan}",
      js: "",
      features: [],
      world: "USER_SCRIPT",
      runAt: "document_idle",
      createdAt: 1,
      updatedAt: 3,
    };
    const html =
      '<!-- tansy {"name":"Legacy panel","surface":"panel","capabilities":["tabs"]} --><p>Legacy content</p>';
    await chrome.storage.local.set({
      apps: [
        { ...site, previous: { ...site, name: "Earlier site", version: 2 } },
      ],
      tools: {
        [id]: {
          id,
          html,
          name: "Legacy panel",
          surface: "panel",
          source: "chat",
          capabilities: ["tabs"],
          updatedAt: 2,
        },
      },
      approved: { [id]: ["tabs"] },
      ["data:" + id + ":saved"]: "private",
      chats: [
        {
          id: "first",
          mode: "agent",
          appId: id,
          provider: "claude",
          title: "Site chat",
          messages: [],
          updatedAt: 2,
        },
        {
          id: "second",
          mode: "tool",
          toolId: id,
          provider: "claude",
          title: "Panel chat",
          messages: [],
          updatedAt: 1,
        },
      ],
    });
  }, legacyId);
  await restarted.reload();
  await fromMenu(restarted, "Apps");
  const migrated = async () =>
    restarted.evaluate(async (id) => {
      const data = await chrome.storage.local.get([
        "appCatalog",
        "apps",
        "tools",
        "approved",
        "data:" + id + ":saved",
      ]);
      return [
        data.appCatalog.apps.map((a) => [a.kind, a.id, a.version]).sort(),
        data.apps === undefined && data.tools === undefined,
        data.approved[id],
        data["data:" + id + ":saved"],
      ];
    }, legacyId);
  const expected = [
    [
      ["html", legacyId, 1],
      ["site", legacyId, 3],
    ],
    true,
    ["tabs"],
    "private",
  ];
  assert.deepEqual(await migrated(), expected);
  await restarted
    .getByRole("button", { name: "More for Legacy panel", exact: true })
    .click();
  await restarted.getByRole("button", { name: "Edit in chat", exact: true }).click();
  await restarted.locator(".scope").click();
  await restarted.locator(".app-panel").getByText("Panel chat", { exact: true }).waitFor();
  assert.equal(
    await restarted.locator(".app-panel").getByText("Site chat", { exact: true }).count(),
    0,
  );
  await fromMenu(restarted, "Apps");
  await restarted.getByRole("button", { name: "Start Legacy site" }).waitFor();
  await restarted
    .getByRole("button", { name: "Legacy site", exact: true })
    .click();
  await restarted.locator(".app-panel").getByText("Site chat", { exact: true }).waitFor();
  await restarted.getByRole("button", { name: "Undo to v2" }).waitFor();
  await restarted.reload();
  await restarted.getByRole("button", { name: "Menu" }).waitFor();
  assert.deepEqual(await migrated(), expected);
  console.log(
    "Legacy app and chat migration is idempotent, including colliding IDs.",
  );

  // An older connector still works. The chat asks for the update, and stops
  // once the connector answers with the current version.
  const old = await context.newPage();
  await old.addInitScript((version) => {
    window.connector = version;
    chrome.runtime.connectNative = () => {
      let reply;
      return {
        onMessage: { addListener: (listener) => (reply = listener) },
        onDisconnect: { addListener() {} },
        disconnect() {},
        postMessage: ({ type, provider }) =>
          type === "status" &&
          setTimeout(() =>
            reply({ type, provider, signedIn: true, version: "old", host: window.connector }),
          ),
      };
    };
  }, IMAGES_VERSION);
  await old.goto("chrome-extension://" + id + "/sidepanel.html");
  await old.locator(".ready").waitFor();
  await old.getByRole("button", { name: "New chat", exact: true }).click();
  const update = old.getByRole("button", { name: "Update setup" });
  await update.waitFor();
  const setup = context.waitForEvent("page");
  await update.click();
  assert.match((await setup).url(), /welcome\.html#connect-(claude|codex)$/);
  await (await setup).close();
  // It has taken images since version 3, so it keeps taking them.
  await old.locator("[data-attach]").setInputFiles({
    name: "dot.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    ),
  });
  await old.getByRole("textbox", { name: "Message" }).fill("An image for the old one");
  await old.getByRole("textbox", { name: "Message" }).press("Enter");
  await old.locator(".turn").getByText("An image for the old one").waitFor();
  assert.equal(await old.getByText("too old to send images").count(), 0);
  await old.evaluate((version) => {
    window.connector = version;
    dispatchEvent(new Event("focus"));
  }, HOST_VERSION);
  await update.waitFor({ state: "detached" });
  await old.close();
  console.log("An old connector keeps working while the chat asks to update it.");
} finally {
  await context?.close();
  server.close();
  rmSync(directory, { recursive: true, force: true });
}
