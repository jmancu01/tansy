// A web app with no public API: the agent scans how its page calls the API,
// proposes the page's own sign-in, and the user connects without a token.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { extensionId, install } from "../scripts/install.mjs";

const directory = mkdtempSync(join(tmpdir(), "tansy-session-"));
const extension = join(directory, "extension");
cpSync(resolve("build/chrome"), extension, { recursive: true });
const id = extensionId(
  JSON.parse(readFileSync(join(extension, "manifest.json"))).key,
);
const profile = join(directory, "profile");
const app = "https://app.portal.example";
const api = "https://api.portal.example";

// The page keeps one part of its sign-in in storage and one in memory.
let token = "tok-abcdefgh-1";
const memory = "mem-ijklmnop-1";
const portal = `<!doctype html><title>Portal</title><h1>Portal</h1>
<script>
if (!localStorage.getItem("portal-auth"))
  localStorage.setItem("portal-auth", JSON.stringify({ user: { access_token: "${token}" } }));
const memory = "${memory}";
const call = (path, init = {}) => fetch("${api}" + path, { ...init, headers: {
  authorization: "Bearer " + JSON.parse(localStorage.getItem("portal-auth")).user.access_token,
  "x-session-token": memory, "x-portal-client": "web-7", "x-nonce": String(Math.random()),
} });
call("/v1/leads?limit=2").then((r) => r.json()).then(async (data) => {
  await call("/v1/leads/" + data.items[0].id);
  document.title = "Portal " + data.total;
});
</script>`;
const calls = [];

let context;
try {
  install({
    support: join(directory, "Tansy"),
    hosts: join(profile, "NativeMessagingHosts"),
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
  await context.route(app + "/**", (route) =>
    route.fulfill({ contentType: "text/html", body: portal }),
  );
  await context.route(api + "/**", (route) => {
    const request = route.request();
    const sent = request.headers();
    const url = new URL(request.url());
    const signed =
      sent.authorization === "Bearer " + token &&
      sent["x-session-token"] === memory &&
      sent["x-portal-client"] === "web-7";
    calls.push(
      `${request.method()} ${url.pathname}${url.search} ${signed ? "signed" : "refused"} ${request.postData() ?? ""}`.trim(),
    );
    const lead = { id: "123456", name: "Ada" };
    return route.fulfill({
      status: signed ? 200 : 401,
      contentType: "application/json",
      headers: { "access-control-allow-origin": app },
      body: JSON.stringify(
        !signed
          ? { error: "Sign in" }
          : request.method() === "POST"
            ? { ...request.postDataJSON(), id: "9" }
            : url.pathname === "/v1/leads"
              ? { items: [lead], total: 1 }
              : lead,
      ),
    });
  });

  const panel = await context.newPage();
  await panel.setViewportSize({ width: 380, height: 720 });
  panel.setDefaultTimeout(10000);
  panel.on("pageerror", (error) => console.error(error.message));
  const shot = (name) =>
    process.env.SESSION_SHOT &&
    panel.screenshot({ path: process.env.SESSION_SHOT + name + ".png" });
  const message = panel.getByRole("textbox", { name: "Message" });
  const send = async (text) => {
    await message.fill(text);
    await message.press("Enter");
  };
  const done = () => panel.getByTitle("Send message").waitFor();
  await panel.goto("chrome-extension://" + id + "/sidepanel.html");
  await panel.locator(".ready").waitFor();
  const settings = await context.newPage();
  await settings.goto("chrome://extensions/?id=" + id);
  await settings.locator("#allow-user-scripts").click();
  await settings.close();

  const site = await context.newPage();
  await site.goto(app + "/");
  await site.waitForFunction(() => document.title === "Portal 1");
  await site.bringToFront();
  await panel.locator(".empty #msg").waitFor();

  await send("/connect portal");
  const card = panel.locator(".proposal");
  await card.getByRole("button", { name: "Review and connect" }).waitFor();
  assert.equal(
    await card.locator("div small").textContent(),
    "api.portal.example · your browser sign-in · 2 actions",
  );
  await done();
  await shot(".proposal");
  await card.getByRole("button").click();
  const form = panel.locator(".api-settings form");
  await form.locator("select").waitFor();
  assert.equal(await form.locator("select").inputValue(), "session");
  assert.deepEqual(await form.locator("option").allTextContents(), [
    "Your sign-in at app.portal.example",
    "Bearer token",
    "Public API",
  ]);
  assert.match(
    await form.locator(".sign-in").textContent(),
    /open app\.portal\.example tab.*authorization \(Bearer, kept in localStorage "portal-auth"\), x-session-token \(the value the page sent last\)\. Nothing is copied/,
  );
  assert.equal(await form.locator("[name=token]").count(), 0);
  assert.equal(await form.getByLabel("API address").isDisabled(), true);
  assert.deepEqual(await form.locator(".action-list li").allTextContents(), [
    "GET /v1/leads",
    "POST /v1/leadsasks first",
  ]);
  await shot(".review");
  await form.getByRole("button", { name: "Connect" }).click();
  await card.getByText("Connected").waitFor();
  const stored = () =>
    panel.evaluate(async () => {
      const { integrations } = await chrome.storage.local.get("integrations");
      return {
        portal: integrations?.portal,
        watchers: (await chrome.scripting.getRegisteredContentScripts()).map(
          (script) => script.id,
        ),
      };
    });
  const connected = await stored();
  assert.deepEqual(
    {
      ...connected.portal,
      operations: Object.keys(connected.portal.operations),
    },
    {
      id: "portal",
      origin: api,
      auth: "session",
      headers: { "x-portal-client": "web-7" },
      session: {
        site: app,
        cookies: false,
        headers: [
          {
            name: "authorization",
            prefix: "Bearer ",
            from: {
              store: "local",
              key: "portal-auth",
              path: ["user", "access_token"],
            },
          },
          { name: "x-session-token" },
        ],
      },
      operations: ["get.v1.leads", "post.v1.leads"],
    },
  );
  // The page script stays for the value this site keeps in memory.
  assert.deepEqual(connected.watchers, ["watch:" + app]);

  // The site renews its sign-in. A call reads the current one in the page.
  token = "tok-qrstuvwx-2";
  await site.evaluate((token) => {
    localStorage.setItem(
      "portal-auth",
      JSON.stringify({ user: { access_token: token } }),
    );
  }, token);
  await site.reload();
  await site.waitForFunction(() => document.title === "Portal 1");
  calls.length = 0;
  await send("Improve portal");
  const consent = panel.locator(".api-consent[open]");
  await consent.waitFor();
  assert.match(
    await consent.textContent(),
    /^Send leadsYour agent wants to change data on api\.portal\.example\.POST \/v1\/leads/,
  );
  await shot(".write");
  await consent.getByRole("button", { name: "Send" }).click();
  await panel.getByText("The portal integration works.").waitFor();
  await done();
  assert.deepEqual(calls, [
    "GET /v1/leads?limit=2 signed",
    "GET /v1/leads/123456 signed",
    "GET /v1/leads/123456 signed",
    'POST /v1/leads signed {"name":"Grace"}',
  ]);
  const improved = (await stored()).portal.operations;
  assert.deepEqual(Object.keys(improved), [
    "get.v1.leads",
    "get.v1.leads.id",
    "post.v1.leads",
  ]);
  assert.equal(improved["get.v1.leads.id"].output.properties.id.type, "string");
  await shot("");

  // Without the site there is no sign-in to use, and nothing is sent.
  await site.close();
  calls.length = 0;
  await send("Portal closed");
  await panel.getByText("Open the portal to use it.").waitFor();
  await done();
  assert.deepEqual(calls, []);

  await panel.getByRole("button", { name: "Menu" }).click();
  await panel.locator("#recents").getByTitle("Settings").click();
  await panel.getByRole("button", { name: "Remove Portal" }).click();
  await panel.getByRole("button", { name: "Disconnect" }).click();
  // Removing it also takes the page script off the site.
  await panel.waitForFunction(async () => {
    const { integrations } = await chrome.storage.local.get("integrations");
    const scripts = await chrome.scripting.getRegisteredContentScripts();
    return !integrations?.portal && !scripts.length;
  });
  console.log(
    "An agent scanned a web app, proposed its sign-in, and the user connected it without a token. The agent then tried, added and corrected actions, and a write asked first.",
  );
} catch (error) {
  // Say what the panel showed when a step failed.
  const panel = context
    ?.pages()
    .find((page) => page.url().includes("sidepanel"));
  console.error(
    await panel
      ?.locator("body")
      .innerText()
      .catch(() => ""),
  );
  throw error;
} finally {
  await context?.close();
  rmSync(directory, { recursive: true, force: true });
}
