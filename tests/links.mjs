// Opens the apps of fictional businesses from links in a real Chrome: a small
// local site serves them, and nothing else is reached. Unified Tansy and the
// legacy fixture are built for that site in their own folders and
// go through the same steps. There is no local connector, no Allow User Scripts
// and no model.
//   node tests/links.mjs [full | store]
//   SHOTS=dir  also saves screenshots at 320 and 420 px, in a folder per build
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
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
const served = {};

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
const strayed = [];
const stranger = createServer((request, response) => {
  strayed.push(request.url);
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
const builds = { full: join(out, "full"), store: join(out, "store") };
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const run = (command, args, env) =>
  promisify(execFile)(command, args, {
    cwd: root,
    env: { ...process.env, TANSY_SITE: origin, ...env },
  });
await Promise.all([
  run("pnpm", ["exec", "wxt", "build"], { TANSY_OUT: "test-links/full" }),
  run("pnpm", ["exec", "wxt", "zip", "store"], { STORE_OUT: out }),
]);

// ---------- what each build asks for and holds ----------
const externally_connectable = { matches: [origin + "/*"] };
const full = read(join(builds.full, "manifest.json"));
assert.deepEqual(full.externally_connectable, externally_connectable);
assert(full.permissions.includes("identity"));
// The full public build can run a linked app and edit a copy, but its agent
// must never advertise the private provider setup tools.
const mcp = readFileSync(join(builds.full, "host/mcp.mjs"), "utf8");
assert.match(mcp, /call_action/);
assert.doesNotMatch(mcp, /propose_integration|read_docs|scan_api/);
// Without a site there is none of this.
const usual = read(join(root, "build/chrome/manifest.json"));
assert.equal(usual.externally_connectable, undefined);
assert(!usual.permissions.includes("identity"));

const { icons, action, description, ...store } = read(
  join(builds.store, "manifest.json"),
);
assert(description.length <= 132);
assert.deepEqual(store, {
  manifest_version: 3,
  name: "Tansy",
  version: "0.3.0",
  minimum_chrome_version: "138",
  permissions: ["identity", "scripting", "sidePanel", "storage"],
  host_permissions: [origin + "/*"],
  optional_host_permissions: ["https://*/*"],
  externally_connectable,
  background: { service_worker: "background.js" },
  side_panel: { default_path: "sidepanel.html" },
  sandbox: { pages: ["sandbox.html"] },
  content_security_policy: {
    extension_pages:
      "script-src 'self'; object-src 'none'; frame-src 'self'; base-uri 'none';",
    sandbox:
      "sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src data:; form-action 'none'; base-uri 'none';",
  },
});
// The legacy fixture models the original keyless upload.
const upload = join(temporary, "upload");
execFileSync("unzip", [
  "-q",
  `${builds.store}-${store.version}.zip`,
  "-d",
  upload,
]);
const list = (folder) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1))
    .sort();
const names = list(builds.store);
assert.deepEqual(list(upload), names);
const unsigned = read(join(builds.store, "manifest.json"));
assert.deepEqual(read(join(upload, "manifest.json")), unsigned);
// Use the same local extension ID for both sides of the upgrade.
writeFileSync(
  join(builds.store, "manifest.json"),
  JSON.stringify({ ...unsigned, key }),
);
// Nothing of the full Tansy is in it.
assert.deepEqual(
  names.map((name) => name.replace(/-[\w-]{8}\.(js|css)$/, ".$1")),
  [
    "assets/messages.css",
    "assets/sidepanel.css",
    "background.js",
    "chunks/linked.js",
    "chunks/messages.js",
    "chunks/sidepanel.js",
    ...[128, 16, 32, 48].map((size) => `icons/${size}.png`),
    "linked.html",
    "manifest.json",
    "sandbox.html",
    "sandbox.js",
    "sdk.js",
    "sidepanel.html",
    "ui/ui.css",
    "ui/ui.js",
  ],
);
const others =
  /claude|codex|openai|anthropic|ai-sdk|native\w*messag|connectNative|user-?scripts?\b|offscreen|\bchats?\b|\bagents?\b|connector|installer|templates?\/|<\/?full>/i;
for (const name of names.filter((name) => /\.(js|html)$/.test(name))) {
  const source = readFileSync(join(builds.store, name), "utf8");
  const found = [
    others.exec(source)?.[0],
    // Only the page of the app makes code from text.
    name !== "sandbox.js" &&
      /\beval\(|new (Async)?Function\b/.exec(source)?.[0],
  ].filter(Boolean);
  assert.deepEqual(found, [], name);
}
assert.doesNotMatch(
  readFileSync(join(builds.store, "sdk.js"), "utf8"),
  /chrome|fetch|page\.run|'(ai|stop|subscribe)'/,
);

const base = `chrome-extension://${extension}/`;
const hostsOf = (app) => [
  ...new Set([
    ...[
      app.access.service.origin,
      app.access.service.oauth.token,
      app.access.service.oauth.register,
    ].map((url) => new URL(url).origin + "/*"),
    "https://www.google.com/*",
    "https://www.google.com.ar/*",
  ]),
];

async function journey(light) {
  Object.assign(served, { "harbor-1": harbor, pier_22: pier, "bad-app": bad });
  requests.length = 0;
  let chrome;
  try {
    // A folder of its own, where the full Tansy takes the place of the light one.
    const folder = join(temporary, light ? "store" : "full");
    cpSync(light ? builds.store : builds.full, folder, { recursive: true });
    const manifest = read(join(folder, "manifest.json"));
    let tab;
    chrome = await launch(folder, {
      userScripts: false,
      async before(browser) {
        tab = await browser.open(origin + "/a/harbor-1");
        assert.equal(await tab.ev(text("open")), "Add to Chrome");
        await browser.open("about:blank");
      },
    });
    assert.equal(chrome.extensionId, extension);
    const targets = async () =>
      (await chrome.cdp("Target.getTargets", { filter: [{}] })).targetInfos;
    const shows = async (page) =>
      (await targets()).some(({ url }) => url === base + page);

    // ---------- just added, with the page of the link open ----------
    await tab.until(`${text("open")} === "Open ${manifest.version}"`);
    await tab.until("document.visibilityState === 'visible'");
    assert(!(await shows("welcome.html")));
    let worker = await find(chrome, "service_worker", base + "background.js");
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
    let panel;
    // Presses the toolbar button itself, in the window of the site's page.
    const toolbar = async () => {
      const { targetId } = (await targets()).find(
        ({ type, url }) => type === "tab" && url.startsWith(origin),
      );
      await chrome.cdp("Extensions.triggerAction", { id: extension, targetId });
      panel = await find(chrome, "page", base + "sidepanel.html");
    };
    const closePanel = async () => {
      await panel
        .ev(
          "chrome.windows.getCurrent().then(({id})=>chrome.sidePanel.close({windowId:id}))",
        )
        .catch(() => {}); // the page is gone before it answers
      for (let i = 0; i < 20 && (await shows("sidepanel.html")); i++)
        await sleep(100);
      assert(!(await shows("sidepanel.html")));
    };
    // Chrome's prompt cannot be pressed from here. Its settings page can allow a
    // site too, and then Chrome answers the same request with no prompt.
    const permit = async (hosts) => {
      const settings = await chrome.open("chrome://extensions");
      await settings.until("!!chrome.developerPrivate");
      for (const host of hosts)
        await settings.ev(
          `chrome.developerPrivate.addHostPermission("${extension}", "${host}")`,
        );
      await chrome.cdp("Target.closeTarget", { targetId: settings.targetId });
    };
    const permitted = async () =>
      (await worker.ev("chrome.permissions.getAll()")).origins.sort();
    if (light) {
      await toolbar();
      await panel.until("!document.getElementById('home').hidden");
      assert.equal(await panel.ev(text("title")), "No apps yet");
      await shoot("12-no-apps");
      // What Chrome says before it adds the extension: only the site itself.
      const warnings = await panel.ev(
        `chrome.management.getPermissionWarningsByManifest(${JSON.stringify(JSON.stringify(unsigned))})`,
      );
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /localhost/);
      await closePanel();
    }

    await press(tab);
    panel = await find(chrome, "page", base + "sidepanel.html");
    // The app's page is a frame of the panel, with the same origin.
    const inApp = (expression) =>
      `(({document, location, chrome}) => (${expression}))(document.getElementById("linked").contentWindow)`;
    const linked = {
      ev: (expression) => panel.ev(inApp(expression)),
      until: (expression) => panel.until(inApp(expression)),
    };
    let legacy = light;
    const app = (ready) =>
      find(
        chrome,
        "iframe",
        base + (legacy ? "sandbox.html" : "linked-sandbox.html"),
        ready,
      );
    async function shoot(name) {
      if (!shots) return;
      for (const width of [320, 420]) {
        await chrome.cdp(
          "Emulation.setDeviceMetricsOverride",
          { width, height: 720, deviceScaleFactor: 1, mobile: false },
          panel.sessionId,
        );
        await sleep(500);
        const folder = join(shots, light ? "store" : "full");
        mkdirSync(folder, { recursive: true });
        await panel.shot(join(folder, `${name}-${width}.png`));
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
    if (!light)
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

    // ---------- Chrome is asked for the sites of this app, and no others ----------
    const reload = async () => {
      await linked.ev("document.title = 'before'");
      await linked.ev("location.reload()");
      await linked.until(`document.title === "Harbor Notes" && ${signedOut}`);
    };
    // Stands in for a person who presses Deny.
    const deny = (page) =>
      page.ev(
        `chrome.permissions.request = async ({origins}) => { chrome.asked = origins; return false; }`,
      );
    if (light) {
      assert.deepEqual(await permitted(), [origin + "/*"]);
      const request = `chrome.permissions.request({origins:${JSON.stringify(hostsOf(harbor))}})`;
      // The real one waits for an answer to its prompt.
      assert.equal(
        await linked.ev(
          `Promise.race([${request}, new Promise(r=>setTimeout(r,1000,"asking"))])`,
        ),
        "asking",
      );
      await panel.ev("location.reload()");
      await linked.until(signedOut);
      await deny(linked);
      await linked.ev(click("sign-in"));
      await linked.until(`${text("message")}.includes("choose Allow")`);
      await linked.until("!document.querySelector('[data-loading]')");
      assert.deepEqual(await linked.ev("chrome.asked"), hostsOf(harbor));
      assert.equal(
        await linked.ev(text("message")),
        "Harbor Notes cannot work without those sites. Try again and choose Allow.",
      );
      assert.deepEqual(await worker.ev("[signIns, calls]"), [[], []]);
      await shoot("14-refused");
      await permit(hostsOf(harbor));
      assert.deepEqual(await permitted(), [origin + "/*"]);
      await reload();
    }

    // ---------- sign in, choose an account, use it ----------
    await linked.ev(click("sign-in"));
    await linked.until("!document.getElementById('choose').hidden");
    assert.equal(await linked.ev(text("choose-title")), "Choose a team");
    if (light)
      assert.deepEqual(
        await permitted(),
        [origin + "/*", ...hostsOf(harbor)].sort(),
      );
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
    // The worker does only what the app declared.
    for (const [method, params] of [
      ["fetch", { url: strange }],
      ["chrome", { path: "tabs.query", args: [{}] }],
      ["page.run", { code: "1" }],
      ["page.read", { name: "other" }],
      ["ai", { prompt: "Hi" }],
      ["subscribe", { path: "tabs.onUpdated" }],
      ["integration", { integrationId: "harbor", operationId: "notes.delete" }],
      ["signOut", {}],
      [7, null],
    ])
      assert.match(
        await notes.ev(
          `call(${JSON.stringify(method)}, ${JSON.stringify(params)}).then(()=>"done", e=>e.message)`,
        ),
        /^This app cannot use/,
      );
    {
      assert.deepEqual(
        await notes.ev(`[
        typeof chrome, typeof RTCPeerConnection, origin,
        String(window.open("${strange}/popup")),
        Object.keys(__tansySdk.api(()=>{},()=>{},()=>{},{}).tk),
        Object.keys(__tansySdk.api(()=>{},()=>{},()=>{},{}).tk.page),
      ]`),
        [
          "undefined",
          "undefined",
          "null",
          "null",
          // prettier-ignore
          ["log", "store", "integration", "page", "onCleanup", "toast", "confirm", "busy", "copy"],
          ["read"],
        ],
      );
      assert.equal(
        await notes.ev(
          `new Promise(done=>{const i=new Image;i.onload=()=>done("loaded");i.onerror=()=>done("refused");i.src="${strange}/image"})`,
        ),
        "refused",
      );
    }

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
    assert.equal(
      await panel.ev("document.querySelectorAll('dialog').length"),
      0,
    );

    const items =
      "[...document.querySelectorAll('#bar [data-part=list] button')].filter(b=>!b.hidden).map(b=>b.textContent.trim())";
    assert.deepEqual(
      await linked.ev(items),
      light
        ? ["Change team", "Sign out", "Remove"]
        : [
            "Change team",
            "Make your own version",
            "Open Tansy",
            "Sign out",
            "Remove",
          ],
    );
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
    // The app reads it through the reader that comes with Tansy.
    await notes.ev(click("add"));
    await notes.until(
      'document.getElementById("text").value.startsWith("Acme Dental")',
    );
    await type(notes, "First");
    await chrome.cdp("Target.closeTarget", { targetId: maps.targetId });
    await chrome.cdp("Target.closeTarget", { targetId: other.targetId });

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

    // ---------- the person's own version follows Tansy's rules ----------
    if (!light) {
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
      await openApps();
      await shoot("6-apps");
      await press2("[aria-label='Open My Harbor Notes']");
      await panel.until("!!document.querySelector('#approve[open]')");
      assert.equal(
        await panel.ev(
          "document.getElementById('approveDescription').textContent",
        ),
        "Read the business open in Google Maps. Read Harbor data and ask before each change.",
      );
      await press2("#approve [value=yes]");
      const mine = await find(
        chrome,
        "iframe",
        base + "sandbox.html",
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
    }

    // ---------- the menu of Tansy opens it too ----------
    const pick = (name) =>
      panel.ev(
        `[...document.querySelectorAll("#home button")].find(b=>b.textContent==="${name}").click()`,
      );
    const rows =
      "[...document.querySelectorAll('#home button')].map(b=>b.textContent)";
    // The light build comes back from its toolbar button: the only app opens, and
    // several are listed.
    const reopen = async (name, others) => {
      if (light) {
        await closePanel();
        await toolbar();
        if (others) {
          await panel.until("!document.getElementById('home').hidden");
          assert.equal(await panel.ev(text("title")), "Your apps");
          assert.deepEqual(await panel.ev(rows), [name, others].sort());
          assert(!(await panel.ev("!!document.getElementById('linked')")));
          await pick(name);
        }
        return panel.until("!!document.getElementById('linked')");
      }
      if (await panel.ev("!!document.getElementById('linked')"))
        await linked.ev(click("leave"));
      await panel.until("!document.getElementById('linked')");
      await openApps();
      await press2(`[aria-label='Open ${name}']`);
      await panel.until("!!document.getElementById('linked')");
    };
    await reopen("Harbor Notes");
    await app(
      `${connected} && document.getElementById("text").value === "First"`,
    );
    // Its own draft is behind it, untouched.
    if (!light)
      assert.equal(
        await panel.ev("!!document.querySelector('#library')"),
        true,
      );

    // ---------- a newer version that wants more waits ----------
    served["harbor-1"] = more;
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
    if (light) {
      await deny(linked);
      await linked.ev(click("sign-in"));
      await linked.until(`${text("message")}.includes("choose Allow")`);
      assert.deepEqual(await linked.ev("chrome.asked"), hostsOf(more));
      assert.equal((await stored())["linked:harbor-1"].app.version, "2.3.1");
      await permit(["https://accounts.harbor.example/*"]);
      await reload();
    }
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

    // An app cannot leave its page for another site.
    if (light) {
      const leaving = await app(connected);
      await leaving.ev(`location.href = "${strange}/away"`).catch(() => {});
      await sleep(500);
    }

    // Without the site, the kept copy opens.
    delete served["harbor-1"];
    await reopen("Harbor Notes");
    await app(
      `${connected} && document.getElementById("text").value === "First"`,
    );

    // The person can take a site back in Chrome's settings.
    if (light) {
      await worker.ev(
        `chrome.permissions.remove({origins:["https://api.harbor.example/*"]})`,
      );
      await reopen("Harbor Notes");
      await linked.until(`${text("title")} === "Harbor Notes needs access"`);
      await shoot("15-needs-access");
      await linked.ev(click("sign-in"));
      await app(connected);
      assert((await permitted()).includes("https://api.harbor.example/*"));
    }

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

    if (light)
      assert.deepEqual(await linked.ev(items), [
        "Change team",
        "Your apps",
        "Sign out",
        "Remove",
      ]);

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
    assert.deepEqual(await linked.ev(items), [
      light ? "Your apps" : "Open Tansy",
    ]);
    assert.equal((await stored())["linked:bad-app"], undefined);
    await shoot("10-unavailable");
    await linked.ev(click("leave"));
    await panel.until("!document.getElementById('linked')");
    if (light) {
      assert.deepEqual(await panel.ev(rows), ["Harbor Notes", "Pier Notes"]);
      await shoot("13-your-apps");
    }

    // ---------- removing one leaves the other ----------
    await reopen("Harbor Notes", "Pier Notes");
    await app(connected);
    await linked.ev(click("remove"));
    await linked.until("!!document.querySelector('dialog[open]')");
    await shoot("11-remove");
    await linked.ev(
      "document.querySelector('dialog [data-close=yes]').click()",
    );
    await panel.until(
      light
        ? "document.getElementById('linked')?.dataset.app === 'pier_22'"
        : "!document.getElementById('linked')",
    );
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
    if (light) {
      // Chrome gets back the site that only the first one used.
      assert.deepEqual(
        await permitted(),
        [origin + "/*", ...hostsOf(pier)].sort(),
      );

      // ---------- the full Tansy takes over what the light one kept ----------
      await app(connected);
      await closePanel();
      const kept = await stored();
      rmSync(folder, { recursive: true });
      cpSync(builds.full, folder, { recursive: true });
      const { id } = await chrome.cdp("Extensions.loadUnpacked", {
        path: folder,
      });
      assert.equal(id, extension);
      worker = await find(
        chrome,
        "service_worker",
        base + "background.js",
        "chrome.runtime.getManifest().permissions.includes('userScripts')",
      );
      await worker.ev(
        `(${fake})(${JSON.stringify({ ...answers, "GET /notes": { team: "t-1", notes: [] } })})`,
      );
      const now = await stored();
      for (const key of Object.keys(kept))
        assert.deepEqual(now[key], kept[key], key);
      assert(!(await shows("welcome.html")));
      await toolbar();
      // The app is still in front, signed in and in the same account.
      await panel.until("!!document.getElementById('linked')");
      legacy = false;
      const pilot = await app(connected);
      assert.equal(await pilot.ev(text("connection")), "Docks · 0 sent");
      assert((await linked.ev(items)).includes("Make your own version"));
      await linked.ev(click("leave"));
      await panel.until("!document.getElementById('linked')");
    } else assert.equal(left.appCatalog.apps.length, 1);
    await openApps();
    await panel.until(
      "!document.querySelector(\"[aria-label='Open Harbor Notes']\")",
    );
    assert(
      await panel.ev(
        "!!document.querySelector(\"[aria-label='Open Pier Notes']\")",
      ),
    );
    assert.deepEqual(
      strayed.filter((url) => !/^\/(a\/harbor-1|favicon\.ico)$/.test(url)),
      [],
    );
    await chrome.close();

    // ---------- added with no such page open ----------
    chrome = await launch(light ? builds.store : builds.full, {
      userScripts: false,
    });
    if (light) {
      await find(chrome, "service_worker", base + "background.js");
      await sleep(1000);
      assert(
        !(await shows("welcome.html")) && !(await shows("sidepanel.html")),
      );
    } else await find(chrome, "page", base + "welcome.html");
  } finally {
    await chrome?.close();
  }
}

try {
  const only = process.argv[2];
  if (only !== "store") {
    await journey(false);
    console.log(
      "A link opens a business's app in the panel, and each one stays apart.",
    );
  }
  if (only !== "full") {
    await journey(true);
    console.log(
      "The links-only 0.3.0 fixture upgrades to unified Tansy and preserves the session.",
    );
  }
} finally {
  site.close();
  stranger.close();
  rmSync(temporary, { recursive: true, force: true });
}
