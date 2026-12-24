// Opens the apps of fictional businesses from links in a real Chrome: a small
// local site serves them, and nothing else is reached. Tansy is built for that
// site in its own folder. There is no local connector, no Allow User Scripts and
// no model. SHOTS=dir saves screenshots at 320 and 420 px.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  click,
  fake,
  find,
  granted,
  registered,
  servePage,
  signedOut,
  text,
} from "./branded.mjs";
import { launch, sleep } from "./chrome.mjs";

const root = resolve(import.meta.dirname, "..");
const shots = process.env.SHOTS && resolve(process.env.SHOTS);
if (shots) mkdirSync(shots, { recursive: true });
const temporary = mkdtempSync(join(tmpdir(), "tansy-links-"));

// ---------- the packaged apps ----------
const file = join(temporary, "app.json");
execFileSync(process.execPath, [
  join(root, "scripts/brand.mjs"),
  join(root, "tests/fixtures/brands/harbor"),
  "--package",
  file,
]);
const harbor = JSON.parse(readFileSync(file, "utf8"));
const changed = (change) => {
  const copy = structuredClone(harbor);
  change(copy);
  return copy;
};
// The same service, for another business.
const pier = changed((app) => {
  app.id = "pier";
  app.name = app.access.name = "Pier Notes";
  app.theme = { accent: "#1d5fa8", mode: "light" };
});
// A later version that can also delete notes, through another host.
const more = changed((app) => {
  const { operations, capabilities, service } = app.access;
  app.version = "3.0.0";
  operations["notes.delete"] = {
    ...operations["notes.create"],
    id: "notes.delete",
    title: "Delete note",
    method: "DELETE",
  };
  capabilities.push("api:harbor:notes.delete");
  service.oauth.token = "https://accounts.harbor.example/token";
  app.html = app.html.replace(
    '"api:harbor:notes.create"',
    '"api:harbor:notes.create","api:harbor:notes.delete"',
  );
});
const bad = changed((app) => {
  app.access.capabilities.push("tabs");
  app.html = app.html.replace('"read:maps"', '"read:maps","tabs"');
});
const served = { "harbor-1": harbor, pier_22: pier, "bad-app": bad };

// ---------- the site ----------
const key = readFileSync(join(root, "extension-key.txt"), "utf8").trim();
const extension = createHash("sha256")
  .update(Buffer.from(key, "base64"))
  .digest("hex")
  .slice(0, 32)
  .replace(/./g, (digit) => String.fromCharCode(97 + parseInt(digit, 16)));
const page = `<!doctype html><title>Get the app</title>
<button id="open" style="width:200px;height:80px">Add to Chrome</button>
<script>
const ask = message => chrome.runtime.sendMessage(${JSON.stringify(extension)}, message);
const app = location.pathname.split("/")[2];
const button = document.getElementById("open");
globalThis.chrome?.runtime && ask({ type: "tansy:hello" }).then(({ ok, version }) => {
  if (ok) button.textContent = "Open " + version;
});
button.onclick = async () => { window.answer = await ask({ type: "tansy:open", app }); };
</script>`;
const requests = [];
const site = createServer((request, response) => {
  const [, a, share, name] = request.url.split("/");
  if (name === "app.json") {
    requests.push(request.headers);
    const app = served[share];
    response.writeHead(app ? 200 : 500, { "content-type": "application/json" });
    return response.end(JSON.stringify(app ?? {}));
  }
  response.writeHead(a === "a" ? 200 : 404, { "content-type": "text/html" });
  response.end(page);
});
const stranger = createServer((_, response) => {
  response.writeHead(200, { "content-type": "text/html" });
  response.end(page);
});
const listen = (server) =>
  new Promise((ready) => server.listen(0, () => ready(server.address().port)));
const origin = "http://localhost:" + (await listen(site));
const strange = "http://localhost:" + (await listen(stranger));

const answers = {
  "POST /register": registered,
  "POST /token": granted,
  "GET /teams": {
    teams: [
      { id: "t-1", title: "Docks" },
      { id: "t-2", title: "Pilots" },
    ],
  },
  "GET /notes": { team: "t-2", notes: [] },
  "POST /notes": { id: "note-1" },
};
const connected =
  "document.getElementById('connection')?.dataset.tone === 'ok'";

const out = join(root, "build/test-links");
let chrome;
try {
  execFileSync("pnpm", ["exec", "wxt", "build"], {
    cwd: root,
    env: { ...process.env, TANSY_SITE: origin, TANSY_OUT: "test-links" },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
  assert.deepEqual(manifest.externally_connectable, {
    matches: [origin + "/*"],
  });
  assert(manifest.permissions.includes("identity"));
  // Without a site there is none of this.
  const usual = JSON.parse(
    readFileSync(join(root, "build/chrome/manifest.json"), "utf8"),
  );
  assert.equal(usual.externally_connectable, undefined);
  assert(!usual.permissions.includes("identity"));

  let tab;
  chrome = await launch(out, {
    userScripts: false,
    async before(browser) {
      tab = await browser.open(origin + "/a/harbor-1");
      assert.equal(await tab.ev(text("open")), "Add to Chrome");
      await browser.open("about:blank");
    },
  });
  assert.equal(chrome.extensionId, extension);
  const base = `chrome-extension://${extension}/`;
  const targets = async () =>
    (await chrome.cdp("Target.getTargets", { filter: [{}] })).targetInfos;

  // ---------- just added, with the page of the link open ----------
  await tab.until(`${text("open")} === "Open ${manifest.version}"`);
  await tab.until("document.visibilityState === 'visible'");
  assert(!(await targets()).some(({ url }) => url === base + "welcome.html"));
  const worker = await find(chrome, "service_worker", base + "background.js");
  await worker.ev(`(${fake})(${JSON.stringify(answers)})`);
  await worker.ev("signInWindow = 'approved'");
  const stored = () => worker.ev("chrome.storage.local.get()");

  // The site's page cannot do anything else, and needs a click.
  const quietly = async (page, expression) =>
    (
      await chrome.cdp(
        "Runtime.evaluate",
        { expression, awaitPromise: true, returnByValue: true },
        page.sessionId,
      )
    ).result.value;
  const ask = (message) =>
    quietly(tab, `ask(${JSON.stringify(message)}).then(JSON.stringify)`);
  await sleep(5500); // the last scripted gesture has to run out
  assert.match(
    await ask({ type: "tansy:open", app: "harbor-1" }),
    /"ok":false.*user gesture/,
  );
  for (const app of ["../x", "abc", 7, origin])
    assert.match(await ask({ type: "tansy:open", app }), /not valid/);
  assert.match(await ask({ type: "rpc", app: "harbor-1" }), /not valid/);
  assert.deepEqual(requests, []);

  // ---------- one click opens the app, in its brand ----------
  const press = async (page, x = 100, y = 40) => {
    for (const type of ["mousePressed", "mouseReleased"])
      await chrome.cdp(
        "Input.dispatchMouseEvent",
        { type, x, y, button: "left", clickCount: 1 },
        page.sessionId,
      );
  };
  await press(tab);
  const panel = await find(chrome, "page", base + "sidepanel.html");
  // The app's page is a frame of the panel, with the same origin.
  const inApp = (expression) =>
    `(({document, location, chrome}) => (${expression}))(document.getElementById("linked").contentWindow)`;
  const linked = {
    ev: (expression) => panel.ev(inApp(expression)),
    until: (expression) => panel.until(inApp(expression)),
  };
  const app = (ready) => find(chrome, "iframe", base + "sandbox.html", ready);
  async function shoot(name) {
    if (!shots) return;
    for (const width of [320, 420]) {
      await chrome.cdp(
        "Emulation.setDeviceMetricsOverride",
        { width, height: 720, deviceScaleFactor: 1, mobile: false },
        panel.sessionId,
      );
      await sleep(500);
      await panel.shot(join(shots, `${name}-${width}.png`));
    }
  }

  await linked.until(signedOut);
  await tab.until("window.answer");
  assert.deepEqual(await tab.ev("answer"), { ok: true });
  assert.equal(await linked.ev(text("title")), "Welcome to Harbor Notes");
  assert.equal(
    await linked.ev(text("subtitle")),
    "Send a note to your Harbor team from any page. It can read and change your Harbor data and read the business open in Google Maps.",
  );
  assert.equal(await linked.ev(text("sign-in")), "Sign in to Harbor Notes");
  assert.equal(
    await linked.ev("document.querySelectorAll('#start button').length"),
    1,
  );
  assert.match(
    await linked.ev("document.querySelector('#start .logo').src"),
    /^data:image\/svg/,
  );
  // Tansy itself has not started, so it looks for no connector or model.
  assert.equal(
    await panel.ev("document.getElementById('root').childElementCount"),
    0,
  );
  assert(requests.length);
  for (const headers of requests) {
    assert.equal(headers.cookie, undefined);
    assert.equal(headers.referer, undefined);
  }
  await shoot("1-sign-in");

  // ---------- sign in, choose an account, use it ----------
  await linked.ev(click("sign-in"));
  await linked.until("!document.getElementById('choose').hidden");
  assert.equal(await linked.ev(text("choose-title")), "Choose a team");
  await shoot("2-choose");
  await linked.ev("document.querySelectorAll('#choices button')[1].click()");
  const notes = await app(connected);
  assert.equal(await notes.ev(text("connection")), "Pilots · 0 sent");
  assert.equal(await notes.ev("innerWidth"), await panel.ev("innerWidth"));
  const [asked] = await worker.ev("signIns");
  assert.equal(asked.redirect_uri, `https://${extension}.chromiumapp.org/`);
  await shoot("3-app");
  // The app has no way out but the worker.
  assert.equal(
    await notes.ev(`fetch("${strange}").then(()=>"sent",()=>"refused")`),
    "refused",
  );

  const writes = () =>
    worker.ev(
      "calls.filter(c=>c.method==='POST' && !/register|token/.test(c.url))",
    );
  const type = (page, value) =>
    page.ev(
      `(e=>{e.value=${JSON.stringify(value)};e.dispatchEvent(new Event("change"))})(document.getElementById("text"))`,
    );
  await type(notes, "First");
  await notes.ev(click("send"));
  await notes.until(`${text("result")} === "Sent."`);
  const [first, ...rest] = await writes();
  assert.deepEqual(rest, []);
  assert.deepEqual(JSON.parse(first.body), { text: "First" });
  assert.equal(first.headers["x-harbor-team"], "t-2");
  assert.equal(await panel.ev("document.querySelectorAll('dialog').length"), 0);

  const items =
    "[...document.querySelectorAll('#bar [data-part=list] button')].filter(b=>!b.hidden).map(b=>b.textContent.trim())";
  assert.deepEqual(await linked.ev(items), [
    "Change team",
    "Make your own version",
    "Open Tansy",
    "Sign out",
    "Remove",
  ]);
  if (shots) {
    await linked.ev("document.querySelector('[aria-label=Menu]').click()");
    await shoot("4-menu");
    await linked.ev("document.querySelector('[aria-label=Menu]').click()");
  }

  // ---------- pages reach none of it ----------
  const other = await chrome.open(strange + "/a/harbor-1");
  assert.equal(
    await other.ev("typeof chrome.runtime?.sendMessage"),
    "undefined",
  );
  const maps = await servePage(
    chrome,
    "https://www.google.com/maps/place/Acme/",
    "<!doctype html><h1>Acme Dental</h1>",
  );
  assert.deepEqual(
    await worker.ev(`chrome.tabs.query({url:"https://www.google.com/*"}).then(async ([tab])=>{
      const [{result}] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:async()=>[
        await chrome.storage.local.get().then(()=>"read",()=>"refused"),
        await Promise.race([chrome.runtime.sendMessage({to:"brand",type:"signedIn"}).then(r=>r===undefined?"ignored":"answered",()=>"ignored"),new Promise(r=>setTimeout(r,1000,"ignored"))]),
      ]});
      return result;
    })`),
    ["refused", "ignored"],
  );
  await chrome.cdp("Target.closeTarget", { targetId: maps.targetId });
  await chrome.cdp("Target.closeTarget", { targetId: other.targetId });

  // ---------- the person's own version follows Tansy's rules ----------
  await linked.ev(click("copy"));
  await panel.until("!document.getElementById('linked')");
  await panel.until("!!document.querySelector('#msg')");
  await panel.until(
    `document.getElementById("root").innerText.includes("My Harbor Notes")`,
  );
  await shoot("5-own-version");
  const { appCatalog, integrations } = await stored();
  assert.deepEqual(
    appCatalog.apps.map(({ name, source }) => [name, source]),
    [["My Harbor Notes", "chat"]],
  );
  assert.equal(integrations.harbor.app, "harbor-1");
  const press2 = async (selector) => {
    const node = `document.querySelector(${JSON.stringify(selector)})`;
    await panel.until("!!" + node);
    await panel.ev(node + ".click()");
  };
  const openApps = async () => {
    if (!(await panel.ev("!!document.getElementById('library')"))) {
      await press2("[aria-label='Menu'], [title='Menu']");
      await press2("button[title=Apps]");
    }
    await panel.until(
      "!!document.querySelector('#library [data-run], #library .t')",
    );
  };
  await openApps();
  await shoot("6-apps");
  await press2("[aria-label='Open My Harbor Notes']");
  await panel.until("!!document.querySelector('#approve[open]')");
  assert.equal(
    await panel.ev("document.getElementById('approveDescription').textContent"),
    "Read the business open in Google Maps. Read Harbor data and ask before each change.",
  );
  await press2("#approve [value=yes]");
  const mine = await app(
    `${connected} && document.getElementById("text").value === ""`,
  );
  assert.equal(await mine.ev(text("connection")), "Pilots · 0 sent");
  await type(mine, "Mine");
  await mine.ev(click("send"));
  await panel.until("!!document.querySelector('.api-consent[open]')");
  assert.equal((await writes()).length, 1);
  await shoot("7-own-version-asks");
  await press2(".api-consent .btn:not(.quiet)");
  await mine.until(`${text("result")} === "Sent."`);
  assert.deepEqual(JSON.parse((await writes())[1].body), { text: "Mine" });
  assert.equal((await writes())[1].headers["x-harbor-team"], "t-2");
  await press2("[title='Close viewer']");

  // ---------- the menu of Tansy opens it too ----------
  const reopen = async (name) => {
    await openApps();
    await press2(`[aria-label='Open ${name}']`);
    await panel.until("!!document.getElementById('linked')");
  };
  await reopen("Harbor Notes");
  await app(
    `${connected} && document.getElementById("text").value === "First"`,
  );
  // Its own draft is behind it, untouched.
  assert.equal(await panel.ev("!!document.querySelector('#library')"), true);

  // ---------- a newer version that wants more waits ----------
  served["harbor-1"] = more;
  await linked.ev(click("leave"));
  await reopen("Harbor Notes");
  await linked.until(`${text("title")} === "Harbor Notes has an update"`);
  assert.equal(
    await linked.ev(text("subtitle")),
    "It now also wants to change data with “Delete note” and connect to accounts.harbor.example.",
  );
  assert.equal(
    await linked.ev("document.querySelectorAll('iframe').length"),
    0,
  );
  assert.equal((await stored())["linked:harbor-1"].app.version, "2.3.1");
  await shoot("8-update");
  await linked.ev(click("sign-in"));
  // The service moved its sign-in, so the person signs in again.
  await linked.until(
    `${text("title")} === "Welcome to Harbor Notes" && ${signedOut}`,
  );
  assert.equal((await stored())["linked:harbor-1"].app.version, "3.0.0");
  await linked.ev(click("sign-in"));
  await app(
    `${connected} && document.getElementById("text").value === "First"`,
  );

  // Without the site, the kept copy opens.
  delete served["harbor-1"];
  await linked.ev(click("leave"));
  await reopen("Harbor Notes");
  await app(
    `${connected} && document.getElementById("text").value === "First"`,
  );

  // ---------- another business, apart from the first ----------
  await tab.ev(`location.href = "${origin}/a/pier_22"`);
  await tab.until(
    `location.pathname === "/a/pier_22" && ${text("open")}.startsWith("Open")`,
  );
  await press(tab);
  await linked.until(
    `${signedOut} && ${text("title")} === "Welcome to Pier Notes"`,
  );
  await shoot("9-second-business");
  await linked.ev(click("sign-in"));
  await linked.until("!document.getElementById('choose').hidden");
  await worker.ev(`answers["GET /notes"] = { team: "t-1", notes: [] }`);
  await linked.ev("document.querySelector('#choices button').click()");
  await app(`${connected} && document.getElementById("text").value === ""`);
  const both = await stored();
  assert.equal(both["linked:harbor-1:account"], "t-2");
  assert.equal(both["linked:pier_22:account"], "t-1");
  assert.equal(both["linked:harbor-1:app:draft"], "First");
  assert.equal(both["linked:pier_22:app:draft"], undefined);

  // ---------- an app Tansy does not accept ----------
  await tab.ev(`location.href = "${origin}/a/bad-app"`);
  await tab.until(
    `location.pathname === "/a/bad-app" && ${text("open")}.startsWith("Open")`,
  );
  await press(tab);
  await tab.until("window.answer");
  assert.deepEqual(await tab.ev("answer"), {
    ok: false,
    error: "This app is not available right now.",
  });
  await linked.until(`${text("title")} === "This app did not open"`);
  assert.deepEqual(await linked.ev(items), ["Open Tansy"]);
  assert.equal((await stored())["linked:bad-app"], undefined);
  await shoot("10-unavailable");
  await linked.ev(click("leave"));
  await panel.until("!document.getElementById('linked')");

  // ---------- removing one leaves the other ----------
  await reopen("Harbor Notes");
  await app(connected);
  await linked.ev(click("remove"));
  await linked.until("!!document.querySelector('dialog[open]')");
  await shoot("11-remove");
  await linked.ev("document.querySelector('dialog [data-close=yes]').click()");
  await panel.until("!document.getElementById('linked')");
  await worker.ev("new Promise(r=>setTimeout(r,300))");
  const left = await stored();
  assert.deepEqual(
    Object.keys(left).filter((key) => key.startsWith("linked:harbor-1")),
    ["linked:harbor-1:integration:harbor"],
  );
  assert.deepEqual(Object.keys(left["linked:harbor-1:integration:harbor"]), [
    "client",
  ]);
  assert(left["linked:pier_22:integration:harbor"].grant);
  assert.equal(left.appCatalog.apps.length, 1);
  await openApps();
  await panel.until(
    "!document.querySelector(\"[aria-label='Open Harbor Notes']\")",
  );
  assert(
    await panel.ev(
      "!!document.querySelector(\"[aria-label='Open Pier Notes']\")",
    ),
  );
  await chrome.close();

  // ---------- added with no such page open ----------
  chrome = await launch(out, { userScripts: false });
  await find(chrome, "page", base + "welcome.html");
} finally {
  await chrome?.close();
  site.close();
  stranger.close();
  rmSync(temporary, { recursive: true, force: true });
}
console.log(
  "A link opens a business's app in the panel, and each one stays apart.",
);
