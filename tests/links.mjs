// Opens the apps of fictional businesses from links in a real Chrome: a small
// local site serves them, and nothing else is reached. Unified Tansy and the
// legacy fixture are built for that site in their own folders and
// go through the same steps. There is no local connector and no model, and Allow
// User Scripts is on only where an app works with pages.
//   node tests/links.mjs [full | store | pages | tabs | updates | services | ideas | versions]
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
  mapsListing,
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
// One that works with pages of its own sites, through code it brings.
const reads = (version, sites, code) =>
  changed((app) => {
    app.id = "scout";
    app.name = app.access.name = "Scout";
    app.version = version;
    app.access.capabilities[0] = "pages";
    app.access.sites = sites;
    app.html = app.html
      .replace(
        '"capabilities":["read:maps"',
        `"matches":${JSON.stringify(sites)},"capabilities":["pages"`,
      )
      .replace("tk.page.read('maps')", `tk.page.run(${JSON.stringify(code)})`);
  });
const bad = changed((app) => {
  app.access.capabilities.push("tabs");
  app.html = app.html.replace('"read:maps"', '"read:maps","tabs"');
});
// The service of a third business.
const pierService = {
  id: "pier",
  origin: "https://api.pier.example",
  auth: "oauth",
  oauth: {
    authorize: "https://login.pier.example/authorize",
    token: "https://login.pier.example/token",
    register: "https://login.pier.example/register",
    scopes: ["boats"],
    resource: "https://api.pier.example",
  },
};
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
// The code of the ideas, by the name of the file, and the files Tansy took.
const codes = {};
const taken = [];
const site = createServer((request, response) => {
  const { pathname, search } = new URL(request.url, "http://localhost");
  const [, a, share, name] = pathname.split("/");
  if (name === "app.json") {
    assert.match(search, /^(\?tansy=\d+(\.\d+)+)?$/);
    if (share === "harbor-1") requests.push(request.headers);
    const app = served[share];
    if (typeof app === "function") return app(response);
    response.writeHead(app ? 200 : 500, { "content-type": "application/json" });
    return response.end(JSON.stringify(app ?? {}));
  }
  if (/^idea-[\w-]+\.json$/.test(name)) {
    const html = codes[name];
    if (html) taken.push(name);
    response.writeHead(html ? 200 : 404, {
      "content-type": "application/json",
    });
    return response.end(JSON.stringify({ format: 1, html }));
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
// Pages an app works with, at any name under people.localhost.
const people = createServer((request, response) => {
  if (request.url === "/away")
    return response.writeHead(302, { location: strange + "/elsewhere" }).end();
  response.writeHead(200, { "content-type": "text/html" });
  response.end(`<!doctype html><body><h1>Person ${request.url}</h1>`);
});
const listen = (server) =>
  new Promise((ready) => server.listen(0, () => ready(server.address().port)));
const origin = "http://localhost:" + (await listen(site));
const strange = "http://localhost:" + (await listen(stranger));
const peoplePort = await listen(people);
const person = (path) => `http://www.people.localhost:${peoplePort}/${path}`;
const peopleSites = ["http://*.people.localhost/*"];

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
for (const name of list(builds.full))
  assert.ok(
    !readFileSync(join(builds.full, name), "latin1").includes(root),
    name + " names the folder it was built in",
  );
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
    "assets/pages.css",
    "assets/sidepanel.css",
    "background.js",
    "chunks/linked.js",
    "chunks/pages.js",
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
  // This old build names the folder it was made in, which can be any word.
  const source = readFileSync(join(builds.store, name), "utf8").replaceAll(
    root.replaceAll("\\", "/"),
    "",
  );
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
  /fetch|'(ai|stop|subscribe)'/,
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
    assert.equal(await linked.ev(text("title")), "Harbor Notes");
    assert.equal(
      await linked.ev(text("subtitle")),
      "Send a note to your Harbor team from any page.",
    );
    assert.deepEqual(await linked.ev(can), [
      "Read and change your Harbor data",
      "Read the business open in Google Maps",
    ]);
    assert.equal(await linked.ev(text("sign-in")), "Sign in");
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
          ["chrome", "log", "store", "integration", "page", "onCleanup", "toast", "confirm", "busy", "copy"],
          ["run", "read"],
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
        : ["Change team", "Edit a copy", "Sign out", "Remove"],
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
      "<!doctype html>" + mapsListing({ name: "Acme Dental" }),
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
      await linked.ev(click("own"));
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
      // Another copy, before any change, opens the same one.
      const [{ id }] = appCatalog.apps;
      await openApps();
      await press2("[aria-label='More for Harbor Notes']");
      await press2("#toolMenu [data-edit]");
      // It has no ideas, and its actions list what the person made with it.
      await panel.until(
        "document.querySelector('.ideas-list b')?.textContent === 'My Harbor Notes'",
      );
      await press2("[aria-label='Open Harbor Notes']");
      await panel.until("!!document.getElementById('linked')");
      await linked.until("!document.getElementById('tabs').hidden");
      await linked.ev(click("own"));
      await panel.until("!!document.querySelector('#msg')");
      assert.deepEqual(
        (await stored()).appCatalog.apps.map((app) => app.id),
        [id],
      );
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
      // The service wears the app's icon, not what Chrome has for its address.
      const worn = "document.querySelector('#approve .access-art img')";
      await panel.until(`${worn}?.naturalWidth > 0`);
      assert.equal(
        await panel.ev(worn + ".src"),
        "data:image/svg+xml," + encodeURIComponent(harbor.icon),
      );
      await shoot("6b-own-version-access");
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
    await linked.until(`${text("title")} === "Harbor Notes" && ${signedOut}`);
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
    await linked.until(`${signedOut} && ${text("title")} === "Pier Notes"`);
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
    assert.deepEqual(await linked.ev(items), []);
    assert.equal(
      await linked.ev(
        "document.getElementById('leave').getAttribute('aria-label')",
      ),
      light ? "Your apps" : "Open Tansy",
    );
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
      assert.equal(
        await linked.ev("document.getElementById('tabs').hidden"),
        false,
      );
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
      strayed.filter(
        (url) => !/^\/(a\/harbor-1|elsewhere|favicon\.ico)$/.test(url),
      ),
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

const inApp = (expression) =>
  `(({document, location}) => (${expression}))(document.getElementById("linked").contentWindow)`;
// A Chrome of its own with unified Tansy, and the app of one link open in it.
async function stage(share, { userScripts = false, answer = answers } = {}) {
  const chrome = await launch(builds.full, { userScripts });
  try {
    const worker = await find(chrome, "service_worker", base + "background.js");
    await worker.ev(`(${fake})(${JSON.stringify(answer)})`);
    await worker.ev("signInWindow = 'approved'");
    const tab = await chrome.open(`${origin}/a/${share}`);
    await tab.until(`${text("open")}.startsWith("Open")`);
    const press = async () => {
      await chrome.cdp("Page.bringToFront", {}, tab.sessionId);
      for (const type of ["mousePressed", "mouseReleased"])
        await chrome.cdp(
          "Input.dispatchMouseEvent",
          { type, x: 100, y: 40, button: "left", clickCount: 1 },
          tab.sessionId,
        );
      return find(chrome, "page", base + "sidepanel.html");
    };
    const self = {
      chrome,
      worker,
      tab,
      press,
      panel: await press(),
      linked: {
        ev: (expression) => self.panel.ev(inApp(expression)),
        until: (expression, ms) => self.panel.until(inApp(expression), ms),
      },
      app: (ready) =>
        find(chrome, "iframe", base + "linked-sandbox.html", ready),
      stored: () => worker.ev("chrome.storage.local.get()"),
      reload: async () => {
        await self.linked.ev("document.title = 'before'");
        await self.linked.ev("location.reload()");
        await self.linked.until(
          "document.title !== 'before' && document.readyState === 'complete' && !!document.title",
        );
      },
      shoot: async (name) => {
        if (!shots) return;
        for (const width of [320, 420]) {
          await chrome.cdp(
            "Emulation.setDeviceMetricsOverride",
            { width, height: 720, deviceScaleFactor: 1, mobile: false },
            self.panel.sessionId,
          );
          await sleep(500);
          mkdirSync(join(shots, share), { recursive: true });
          await self.panel.shot(join(shots, share, `${name}-${width}.png`));
        }
      },
    };
    return self;
  } catch (error) {
    await chrome.close();
    throw error;
  }
}
// Signs in to an app of the fictional service, in its second team.
async function enterTeam({ linked, app }) {
  await linked.until(signedOut);
  await linked.ev(click("sign-in"));
  await linked.until("!document.getElementById('choose').hidden");
  await linked.ev("document.querySelectorAll('#choices button')[1].click()");
  return app(connected);
}
// What the app's own code gets from Tansy, or the error.
const asks = (app, method, params) =>
  app.ev(
    `call(${JSON.stringify(method)}, ${JSON.stringify(params)}).then(r=>r??null, e=>e.message)`,
  );
const fill = (app, value) =>
  app.ev(
    `(e=>{e.value=${JSON.stringify(value)};for(const type of ["input","change"])e.dispatchEvent(new Event(type,{bubbles:true}))})(document.getElementById("text"))`,
  );
const can = "[...document.querySelectorAll('#can li')].map(b=>b.textContent)";
const items =
  "[...document.querySelectorAll('#bar [data-part=list] button')].filter(b=>!b.hidden).map(b=>b.textContent.trim())";

// While the panel stays open, a newer version and the end of an app arrive alone.
async function updatesJourney() {
  const share = "moor-1";
  const versioned = (version, change = () => {}) =>
    changed((app) => {
      app.version = version;
      app.html = app.html.replace("New note", "Version " + version);
      change(app);
    });
  const shows = (version) =>
    `${connected} && document.body.textContent.includes("Version ${version}")`;
  served[share] = versioned("3.0.1");
  const self = await stage(share);
  const { chrome, worker, linked, stored } = self;
  try {
    const record = async () => (await stored())["linked:" + share];
    const kept = async (version) => {
      for (let i = 0; i < 60; i++) {
        const { app, update } = await record();
        if ((update?.app ?? app).version === version) return;
        await sleep(100);
      }
      throw Error("Tansy did not take " + version);
    };
    await linked.until(signedOut);
    // The panel asks every five minutes. Here, twice a second.
    await chrome.cdp("Page.enable", {}, self.panel.sessionId);
    await chrome.cdp(
      "Page.addScriptToEvaluateOnNewDocument",
      {
        source: `{const every = setInterval; setInterval = (run, ms, ...rest) => every(run, ms === 300000 ? 500 : ms, ...rest)}`,
      },
      self.panel.sessionId,
    );
    await self.reload();
    let app = await enterTeam(self);
    await app.until(shows("3.0.1"));
    await fill(app, "Saved draft");
    await self.reload();
    app = await self.app(shows("3.0.1"));

    // ---------- a site slower than the panel, and nothing to press ----------
    const next = versioned("3.0.2");
    served[share] = (response) =>
      setTimeout(() => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(next));
      }, 3500);
    app = await self.app(shows("3.0.2"));
    await app.until("document.getElementById('text').value === 'Saved draft'");

    // ---------- text that is not saved, and then a call, make it wait ----------
    // As if a while had passed since the person or the app last did anything.
    const later = async () => {
      await sleep(300); // what was just typed is saved first
      const shift = (at) =>
        `{const {Date} = ${at}, now = Date.now; Date.now = () => now() + 120000}`;
      await app.ev(shift("window"));
      await self.panel.ev(
        shift("document.getElementById('linked').contentWindow"),
      );
    };
    await fill(app, "Half a sentence");
    await later();
    served[share] = versioned("3.0.3");
    await kept("3.0.3");
    await sleep(3000);
    assert.equal(
      await app.ev("document.getElementById('text').value"),
      "Half a sentence",
    );
    assert(await app.ev(shows("3.0.2")));
    await fill(app, "");
    await later();
    app = await self.app(shows("3.0.3"));

    await worker.ev(`{
      const send = fetch;
      globalThis.held = new Promise(done => { globalThis.release = done });
      fetch = async (url, init) => {
        if (init?.method === "POST" && String(url).endsWith("/notes")) await held;
        return send(url, init);
      };
    }`);
    await app.ev(click("send"));
    await later();
    served[share] = versioned("3.0.4");
    await kept("3.0.4");
    await sleep(3000);
    assert(await app.ev(shows("3.0.3")));
    await worker.ev("release()");
    await app.until(`${text("result")} === "Sent."`);
    await later();
    app = await self.app(shows("3.0.4"));

    // ---------- more access waits for the person ----------
    served[share] = versioned("3.0.5", ({ access }) => {
      access.operations["notes.wipe"] = {
        ...access.operations["notes.create"],
        id: "notes.wipe",
        path: "/wipe",
      };
    });
    await kept("3.0.5");
    await sleep(3000);
    assert(await app.ev(shows("3.0.4")));
    assert.equal((await record()).app.version, "3.0.4");
    served[share] = versioned("3.0.4");
    await kept("3.0.4");

    // ---------- a site that fails is not a site that turns the app off ----------
    const fails = {
      missing: (response) => response.writeHead(404).end("Not found"),
      down: (response) => response.writeHead(503).end(),
      gone: (response) => response.destroy(),
      odd: (response) => {
        response.writeHead(404, { "content-type": "application/json" });
        response.end('{"format":1,"disabled":true}');
      },
      vague: (response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end('{"disabled":true}');
      },
    };
    for (const fail of Object.values(fails)) {
      served[share] = fail;
      await self.reload();
      app = await self.app(shows("3.0.4"));
      assert.equal((await record()).disabled, undefined);
    }

    // ---------- turned off, with text that is not saved ----------
    await fill(app, "Keep me");
    served[share] = { format: 1, disabled: true };
    await linked.until("!document.getElementById('off').hidden");
    assert.match(
      await linked.ev(text("off")),
      /^\s*Harbor Notes is turned off\./,
    );
    await self.shoot("1-off-with-text");
    assert.equal(
      await app.ev("document.getElementById('text').value"),
      "Keep me",
    );
    assert.equal(
      await asks(app, "integration", {
        integrationId: "harbor",
        operationId: "notes.list",
        input: {},
      }),
      "APP_DISABLED",
    );
    await fill(app, "");
    await linked.until(`${text("title")} === "Harbor Notes is turned off"`);
    await self.shoot("2-off");
    assert.equal(
      await linked.ev("document.querySelectorAll('iframe').length"),
      0,
    );
    assert.deepEqual(await linked.ev(items), ["Remove"]);
    const off = await stored();
    assert.equal(off["linked:" + share].app.html, "");
    assert.doesNotMatch(JSON.stringify(off["linked:" + share]), /<script>/);
    // The sign-in and the data are the person's.
    assert(off[`linked:${share}:integration:harbor`].grant);
    assert.equal(off[`linked:${share}:account`], "t-2");
    assert.equal(off[`linked:${share}:app:draft`], "Keep me");
    // Away from the site it stays off.
    served[share] = fails.down;
    await self.reload();
    assert.equal(await linked.ev(text("title")), "Harbor Notes is turned off");

    // ---------- on again, from the open screen ----------
    served[share] = versioned("3.0.6");
    app = await self.app(shows("3.0.6"));
    assert.equal(
      await app.ev("document.getElementById('text').value"),
      "Keep me",
    );

    // ---------- off, and removed ----------
    served[share] = { format: 1, disabled: true };
    await linked.until(`${text("title")} === "Harbor Notes is turned off"`);
    await linked.ev(click("remove"));
    await linked.until("!!document.querySelector('dialog[open]')");
    await linked.ev(
      "document.querySelector('dialog [data-close=yes]').click()",
    );
    await self.panel.until("!document.getElementById('linked')");
    await worker.ev("new Promise(r=>setTimeout(r,300))");
    const left = Object.entries(await stored()).filter(([key]) =>
      key.startsWith("linked:" + share),
    );
    assert.deepEqual(
      left.map(([key, value]) => [key, Object.keys(value)]),
      [[`linked:${share}:integration:harbor`, ["client"]]],
    );

    // ---------- off before it was ever added ----------
    await self.press();
    await linked.until(`${text("title")} === "This app is turned off"`);
    await self.shoot("3-never-added");
    assert.deepEqual(await linked.ev(items), []);
    assert.equal(await record(), undefined);
    served[share] = versioned("3.0.7");
    await self.reload();
    await linked.until(`${text("title")} === "Harbor Notes"`);
  } finally {
    await chrome.close();
  }
}

// An app that opens pages and goes through them, and changes them on each visit.
async function tabsJourney() {
  const share = "guide-1";
  const visitor = (version, mark) => (app) => {
    app.version = version;
    app.page = `<!-- tansy ${JSON.stringify({ name: "Visit", surface: "page", ui: false, matches: peopleSites })} -->
<script>
document.body.dataset.visit = ${JSON.stringify(mark)};
const harbor = tk.integration("harbor");
const { notes } = await harbor.call("notes.list");
document.body.dataset.notes = notes.length;
document.body.dataset.write = await harbor.call("notes.create", { body: { text: "x" } }).then(() => "sent", e => e.message);
document.body.dataset.tabs = await tk.chrome.tabs.query({}).then(() => "seen", e => e.message);
</script>`;
    app.access.visits = peopleSites;
  };
  const guide = (version, change = () => {}) => {
    const app = reads(version, peopleSites, "1");
    app.access.capabilities.push("tabs");
    app.html = app.html
      .replace('["pages"', '["pages"')
      .replace(
        '"api:harbor:notes.create"]',
        '"api:harbor:notes.create","tabs"]',
      );
    change(app);
    return app;
  };
  served[share] = guide("1.0.0");
  const self = await stage(share, { userScripts: true });
  const { chrome, worker, linked, stored } = self;
  try {
    await linked.until(signedOut);
    assert.deepEqual((await linked.ev(can)).slice(-2), [
      "Read and change pages on people.localhost",
      "Open those pages and go through them on its own",
    ]);
    await self.shoot("1-sign-in");
    let app = await enterTeam(self);
    const tabs = (path, ...args) =>
      asks(app, "chrome", { path: "tabs." + path, args });
    const run = (code, tabId) => asks(app, "page.run", { code, tabId });
    const settled = async (id) => {
      for (let i = 0; i < 60; i++) {
        const tab = await tabs("get", id);
        if (tab.status === "complete") return tab;
        await sleep(100);
      }
      throw Error("The page did not load");
    };
    const look =
      "[document.querySelector('h1').textContent, document.visibilityState].join()";

    // ---------- opens a page out of sight, reads it and goes on ----------
    const { id } = await tabs("create", { url: person("a"), active: false });
    assert.equal((await settled(id)).url, person("a"));
    assert.equal(await run(look, id), "Person /a,hidden");
    await tabs("update", id, { url: person("b") });
    await sleep(200);
    await settled(id);
    assert.equal(await run(look, id), "Person /b,hidden");

    // ---------- only on its sites ----------
    for (const url of [strange, "javascript:alert(1)", "chrome://settings", ""])
      for (const [path, ...args] of [
        ["create", { url }],
        ["update", id, { url }],
      ])
        assert.match(await tabs(path, ...args), /not on the sites of this app/);
    const visible = await tabs("query", {});
    assert.deepEqual(
      visible.map(({ url }) => url),
      [person("b")],
    );
    // A page that sends it elsewhere is out of reach, and its address unknown.
    await tabs("update", id, { url: person("away") });
    for (let i = 0; i < 60 && !strayed.includes("/elsewhere"); i++)
      await sleep(100);
    const away = await settled(id);
    assert.equal(away.url, undefined);
    assert.equal(away.title, undefined);
    assert.equal(await run("document.title = 'changed'", id), "NO_PAGE");
    // Nor can it reach or close a tab that is not its own.
    const [own] = await worker.ev(
      `chrome.tabs.query({url: "${origin}/*"}).then(tabs => tabs.map(({id}) => id))`,
    );
    assert.equal(await run("1", own), "NO_PAGE");
    assert.equal(await tabs("get", own), "NO_PAGE");
    assert.match(await tabs("remove", own), /only the tabs it opened/);
    await tabs("remove", id);
    assert.deepEqual(await tabs("query", {}), []);
    // The rest of Chrome is not there.
    for (const path of [
      "tabs.captureVisibleTab",
      "tabs.onUpdated.addListener",
      "cookies.getAll",
      "history.search",
      "downloads.download",
      "scripting.executeScript",
      "storage.local.get",
    ])
      assert.match(
        await asks(app, "chrome", { path, args: [{}] }),
        /^This app cannot use/,
      );

    // ---------- acting on every visit is asked once ----------
    const seen = async (path, mark) => {
      const page = await chrome.open(person(path));
      const ready = mark
        ? `document.body.dataset.visit === "${mark}" && document.body.dataset.tabs`
        : "true";
      await page.until(ready);
      if (!mark) await sleep(700);
      const data = await page.ev("({...document.body.dataset})");
      await chrome.cdp("Target.closeTarget", { targetId: page.targetId });
      return data;
    };
    const scripts = () =>
      worker.ev(
        "chrome.userScripts.getScripts().then(all=>all.map(({id})=>id).filter(id=>id.startsWith('linked:')))",
      );
    const holds = async (count) => {
      for (let i = 0; i < 50; i++) {
        if ((await scripts()).length === count) return;
        await sleep(100);
      }
      assert.equal((await scripts()).length, count);
    };
    served[share] = guide("1.1.0", visitor("1.1.0", "one"));
    await self.reload();
    await linked.until(`${text("title")} === "Scout has an update"`);
    assert.equal(
      await linked.ev(text("subtitle")),
      "It now also wants to change people.localhost on every visit.",
    );
    await self.shoot("2-every-visit");
    assert.deepEqual(await scripts(), []);
    assert.deepEqual(await seen("early"), {});
    // A page that is already open gets it too.
    const waiting = await chrome.open(person("open"));
    await linked.ev(click("sign-in"));
    app = await self.app(connected);
    await waiting.until("document.body.dataset.visit === 'one'");
    // It reads from the service. Writes stay in the panel.
    const first = {
      visit: "one",
      notes: "0",
      write: 'A page script cannot use "integration".',
      tabs: 'A page script cannot use "chrome".',
    };
    assert.deepEqual(await seen("c", "one"), first);
    await self.reload();
    await self.app(connected);

    // ---------- with the panel closed ----------
    await self.panel
      .ev(
        "chrome.windows.getCurrent().then(({id})=>chrome.sidePanel.close({windowId:id}))",
      )
      .catch(() => {});
    await sleep(500);
    assert.deepEqual(await seen("d", "one"), first);

    // ---------- replaced with the version, and gone with the app ----------
    served[share] = guide("1.2.0", visitor("1.2.0", "two"));
    self.panel = await self.press();
    await self.app(connected);
    await waiting.until("document.body.dataset.visit === 'two'");
    assert.equal((await seen("e", "two")).visit, "two");
    assert.equal((await scripts()).length, 1);

    served[share] = { format: 1, disabled: true };
    await self.reload();
    await linked.until(`${text("title")} === "Scout is turned off"`);
    await holds(0);
    assert.deepEqual(await seen("f"), {});
    served[share] = guide("1.2.0", visitor("1.2.0", "two"));
    await self.reload();
    await self.app(connected);
    await holds(1);

    await linked.ev(click("sign-out"));
    await linked.until(signedOut);
    await holds(0);
    assert.deepEqual(await seen("g"), {});
    // A sign-in that starts and is cancelled gives it nothing.
    await worker.ev(
      `signInWindow = "closed"; chrome.storage.local.remove("linked:${share}:integration:harbor")`,
    );
    await linked.ev(click("sign-in"));
    await linked.until(`${text("message")}.includes("cancelled")`);
    await sleep(500);
    assert.deepEqual(await scripts(), []);
    await linked.until("!document.querySelector('#start [data-loading]')");
    await worker.ev("signInWindow = 'approved'");
    await enterTeam(self);
    await holds(1);

    // ---------- the switch of Chrome ----------
    const settings = await chrome.open("chrome://extensions");
    await settings.until("!!chrome.developerPrivate");
    const allow = (on) =>
      settings.ev(
        `chrome.developerPrivate.updateExtensionConfiguration({extensionId:"${extension}",userScriptsAccess:${on}})`,
      );
    await allow(false);
    await linked.until("!document.getElementById('limited').hidden");
    assert.deepEqual(await seen("h"), {});
    await allow(true);
    await linked.until("document.getElementById('limited').hidden");
    await holds(1);
    assert.equal((await seen("i", "two")).visit, "two");

    await linked.ev(click("remove"));
    await linked.until("!!document.querySelector('dialog[open]')");
    await linked.ev(
      "document.querySelector('dialog [data-close=yes]').click()",
    );
    await self.panel.until("!document.getElementById('linked')");
    await holds(0);
    assert.deepEqual(await seen("j"), {});
    assert.deepEqual(
      Object.keys(await stored()).filter((key) => key.endsWith(":visit")),
      [],
    );
  } finally {
    await chrome.close();
  }
}

// An app with two services, one with none, and today's packages turning into them.
async function servicesJourney() {
  const both = changed((app) => {
    const { name, capabilities, service, operations, account } = app.access;
    app.version = "3.0.0";
    const boats = {
      ...operations["notes.list"],
      id: "boats.list",
      path: "/boats",
      output: {},
    };
    app.access = {
      name,
      capabilities: [...capabilities, "api:pier:boats.list"],
      services: [
        { service: pierService, operations: { "boats.list": boats } },
        { service, operations, account },
      ],
    };
    app.html = app.html.replace(
      '"api:harbor:notes.create"',
      '"api:harbor:notes.create","api:pier:boats.list"',
    );
  });
  const free = (version, sites) =>
    changed((app) => {
      app.id = "free";
      app.name = app.access.name = "Free Tool";
      app.description = "Counts what a page shows.";
      app.version = version;
      app.html = `<!-- tansy ${JSON.stringify({ name: "Free", surface: "panel", matches: sites, capabilities: ["pages"] })} -->
<p id="version">${version}</p><script>await tk.store.set("opened", "${version}")</script>`;
      app.access = {
        name: app.name,
        capabilities: ["pages"],
        sites,
        services: [],
      };
    });
  const token = (secret) => ({ ...granted, access_token: secret });
  const share = "suite-1";
  served[share] = harbor;
  const pierToken = "POST https://login.pier.example/token";
  const self = await stage(share, {
    answer: {
      ...answers,
      [pierToken]: token("pier-access"),
      "GET /boats": { boats: 3 },
    },
  });
  const { chrome, worker, linked, stored } = self;
  try {
    // ---------- a person who uses today's package ----------
    let app = await enterTeam(self);
    await fill(app, "Mine");
    await app.until("tk?.store ? true : true").catch(() => {});
    const before = await stored();
    const keyOf = (name) => `linked:${share}:${name}`;
    assert.equal(before[keyOf("account")], "t-2");

    // ---------- the next version adds a service ----------
    served[share] = both;
    await self.reload();
    await linked.until(`${text("title")} === "Harbor Notes has an update"`);
    assert.equal(
      await linked.ev(text("subtitle")),
      "It now also wants to read your Pier data, connect to api.pier.example, and connect to login.pier.example.",
    );
    await linked.ev(click("sign-in"));
    app = await self.app(connected);
    // Still signed in, in the same team and with the same text.
    assert.equal(await app.ev(text("connection")), "Pilots · 0 sent");
    assert.equal(await app.ev("document.getElementById('text').value"), "Mine");
    const after = await stored();
    assert.deepEqual(
      after[keyOf("integration:harbor")],
      before[keyOf("integration:harbor")],
    );
    assert.equal(after[keyOf("account:harbor")], "t-2");
    assert.equal(after[keyOf("account")], undefined);

    // ---------- one service is missing, and the other works ----------
    const boats = () =>
      asks(app, "integration", {
        integrationId: "pier",
        operationId: "boats.list",
        input: {},
      });
    const notes = () =>
      asks(app, "integration", {
        integrationId: "harbor",
        operationId: "notes.list",
        input: {},
      });
    const missing =
      "[...document.querySelectorAll('#missing p')].map(p=>p.textContent).join()";
    await linked.until(`${missing} === "Pier is not connected."`);
    await self.shoot("1-one-missing");
    assert.equal(await boats(), "AUTH_EXPIRED");
    assert.deepEqual(await notes(), { team: "t-2", notes: [] });
    // Connecting it leaves the text the person is writing.
    await fill(app, "Not saved");
    await app.ev("window.same = true");
    await linked.ev("document.querySelector('#missing button').click()");
    await linked.until(`${missing} === ""`);
    assert.deepEqual(await boats(), { boats: 3 });
    assert.equal(await app.ev("window.same"), true);
    assert.equal(
      await app.ev("document.getElementById('text').value"),
      "Not saved",
    );
    // Each one gets its own token and only its own account.
    const sent = await worker.ev(
      "calls.filter(c=>/boats|notes/.test(c.url)).slice(-3).map(c=>[c.url, c.headers.authorization, c.headers['x-harbor-team']??null])",
    );
    for (const [url, bearer, team] of sent)
      assert.deepEqual(
        [bearer, team],
        url.includes("pier")
          ? ["Bearer pier-access", null]
          : ["Bearer access-secret", "t-2"],
      );
    assert.deepEqual(await linked.ev(items), [
      "Change Harbor team",
      "Edit a copy",
      "Disconnect Pier",
      "Disconnect Harbor",
      "Sign out",
      "Remove",
    ]);
    if (shots) {
      await linked.ev("document.querySelector('[aria-label=Menu]').click()");
      await self.shoot("2-menu");
      await linked.ev("document.querySelector('[aria-label=Menu]').click()");
    }

    // ---------- one session ends ----------
    await worker.ev(`{
      answers["GET /boats"] = [401, {}];
      answers["${pierToken}"] = [400, { error: "invalid_grant" }];
    }`);
    assert.equal(await boats(), "AUTH_EXPIRED");
    await linked.until(`${missing} === "Pier is not connected."`);
    assert.equal(await app.ev("window.same"), true);
    assert.deepEqual(await notes(), { team: "t-2", notes: [] });
    // A sign-in that fails says so without closing the app.
    await worker.ev("signInWindow = 'closed'");
    await linked.ev("document.querySelector('#missing button').click()");
    await linked.until(
      "document.body.textContent.includes('Sign-in was cancelled')",
    );
    assert.equal(await app.ev("window.same"), true);
    await worker.ev(`{
      signInWindow = "approved";
      answers["GET /boats"] = { boats: 4 };
      answers["${pierToken}"] = ${JSON.stringify(token("pier-again"))};
    }`);
    await linked.until("!document.querySelector('#missing [data-loading]')");
    await linked.ev("document.querySelector('#missing button').click()");
    await linked.until(`${missing} === ""`);
    assert.deepEqual(await boats(), { boats: 4 });

    // ---------- the person leaves one, then both ----------
    const pick = (label) =>
      linked.ev(
        `[...document.querySelectorAll('#bar [data-part=list] button')].find(b=>b.textContent.trim()==="${label}").click()`,
      );
    await pick("Disconnect Harbor");
    await linked.until(`${missing} === "Harbor is not connected."`);
    assert.deepEqual(await boats(), { boats: 4 });
    const one = await stored();
    assert.equal(one[keyOf("integration:harbor")].grant, undefined);
    assert.equal(one[keyOf("account:harbor")], undefined);
    assert(one[keyOf("integration:pier")].grant);
    assert.equal(one[keyOf("app:draft")], "Not saved");
    assert(!(await linked.ev(items)).some((item) => /^Disconnect/.test(item)));
    await linked.ev(click("sign-out"));
    await linked.until(signedOut);
    assert.doesNotMatch(
      JSON.stringify(
        Object.entries(await stored()).filter(([key]) =>
          key.startsWith(keyOf("")),
        ),
      ),
      /"grant"|draft/,
    );

    // ---------- the first screen has a button for each ----------
    assert.equal(
      await linked.ev(text("subtitle")),
      "Send a note to your Harbor team from any page.",
    );
    assert.deepEqual(await linked.ev(can), [
      "Read your Pier data",
      "Read and change your Harbor data",
      "Read the business open in Google Maps",
    ]);
    assert.deepEqual(
      await linked.ev(
        "[...document.querySelectorAll('#start button')].map(b=>b.textContent.trim())",
      ),
      ["Connect Pier", "Connect Harbor"],
    );
    await self.shoot("3-sign-in");
    await linked.ev("document.querySelector('#more button').click()");
    await linked.until("!document.getElementById('choose').hidden");
    assert.equal(await linked.ev(text("choose-title")), "Choose a Harbor team");
    await linked.ev("document.querySelectorAll('#choices button')[1].click()");
    app = await self.app(connected);
    await linked.until(`${missing} === "Pier is not connected."`);

    // ---------- the person's own version uses both ----------
    await linked.ev(click("own"));
    await self.panel.until("!document.getElementById('linked')");
    await self.panel.until("!!document.querySelector('#msg')");
    const { integrations } = await stored();
    assert.deepEqual(
      Object.values(integrations)
        .map(({ id, app }) => [id, app])
        .sort(),
      [
        ["harbor", share],
        ["pier", share],
      ],
    );

    // ---------- from a service to none, without asking again ----------
    const none = structuredClone(harbor);
    none.version = "4.0.0";
    none.html = `<!-- tansy {"name":"Notes","surface":"panel","capabilities":["read:maps"]} --><p id="version">4.0.0</p><script>1</script>`;
    none.access = {
      name: none.name,
      capabilities: ["read:maps"],
      services: [],
    };
    served[share] = none;
    await self.press();
    await self.app(`${text("version")} === "4.0.0"`);
    const last = await stored();
    assert.equal(last["linked:" + share].agreed, true);
    assert.equal(last[keyOf("integration:harbor")].grant, undefined);

    // ---------- an app with no service asks before it opens ----------
    served["free-1"] = free("1.0.0", peopleSites);
    await self.tab.ev(`location.href = "${origin}/a/free-1"`);
    await self.tab.until(
      `location.pathname === "/a/free-1" && ${text("open")}.startsWith("Open")`,
    );
    await self.press();
    await linked.until(`${text("title")} === "Free Tool"`);
    assert.equal(
      await linked.ev(text("subtitle")),
      "Counts what a page shows.",
    );
    assert.deepEqual(await linked.ev(can), [
      "Read and change pages on people.localhost",
    ]);
    assert.deepEqual(
      await linked.ev(
        "[...document.querySelectorAll('#start button')].map(b=>b.textContent.trim())",
      ),
      ["Open Free Tool"],
    );
    await self.shoot("4-no-sign-in");
    const frames = "document.querySelectorAll('iframe').length";
    assert.equal(await linked.ev(frames), 0);
    // The worker refuses it too.
    const refuses = async (request) =>
      (
        await linked.ev(
          `document.defaultView.chrome.runtime.sendMessage(${JSON.stringify({ to: "brand", ...request })})`,
        )
      ).error;
    const early = { type: "rpc", method: "store.set", params: { key: "a" } };
    assert.equal(await refuses(early), "ACCESS_DENIED");
    // Only the version that was on screen can be agreed to.
    await refuses({ type: "agree", rev: "another" });
    assert.equal((await stored())["linked:free-1"].agreed, undefined);
    const signIns = await worker.ev("signIns.length");
    await linked.ev(click("sign-in"));
    await self.app(`${text("version")} === "1.0.0"`);
    assert.deepEqual(await linked.ev(items), ["Edit a copy", "Remove"]);
    assert.equal((await stored())["linked:free-1:app:opened"], "1.0.0");
    await self.reload();
    await self.app(`${text("version")} === "1.0.0"`);

    // ---------- and again when it wants more ----------
    const wider = [...peopleSites, "https://mail.example/*"];
    served["free-1"] = free("1.1.0", wider);
    await self.reload();
    await linked.until(`${text("title")} === "Free Tool has an update"`);
    assert.equal(
      await linked.ev(text("subtitle")),
      "It now also wants to read and change pages on mail.example.",
    );
    assert.equal(await linked.ev(frames), 0);
    await linked.ev(click("sign-in"));
    await self.app(`${text("version")} === "1.1.0"`);
    await self.reload();
    await self.app(`${text("version")} === "1.1.0"`);
    // Off and on again, it is still agreed to.
    served["free-1"] = { format: 1, disabled: true };
    await self.reload();
    await linked.until(`${text("title")} === "Free Tool is turned off"`);
    served["free-1"] = free("1.1.0", wider);
    await self.reload();
    await self.app(`${text("version")} === "1.1.0"`);
    assert.equal(await worker.ev("signIns.length"), signIns);

    // ---------- a service that an app with none adds ----------
    served["free-1"] = changed((app) => {
      app.version = "2.0.0";
      app.id = "free";
      app.name = app.access.name = "Free Tool";
    });
    await self.reload();
    await linked.until(`${text("title")} === "Free Tool has an update"`);
    await linked.ev(click("sign-in"));
    await linked.until(`${signedOut} && ${text("sign-in")} === "Sign in"`);
  } finally {
    await chrome.close();
  }
}

// An app that brings code for pages: limited until the person turns on Allow
// User Scripts, and then only on the sites they agreed to.
async function pagesJourney() {
  const people = ["https://*.people.example/*"];
  const person = `document.body.dataset.scout = "seen";
    ({ name: document.querySelector("h1").textContent, website: typeof secret,
       phone: typeof globalThis.chrome?.runtime?.sendMessage })`;
  served["scout-1"] = reads("1.0.0", people, person);
  const chrome = await launch(builds.full, { userScripts: false });
  try {
    const worker = await find(chrome, "service_worker", base + "background.js");
    await worker.ev(`(${fake})(${JSON.stringify(answers)})`);
    await worker.ev("signInWindow = 'approved'");
    const tab = await chrome.open(origin + "/a/scout-1");
    await tab.until(`${text("open")}.startsWith("Open")`);
    for (const type of ["mousePressed", "mouseReleased"])
      await chrome.cdp(
        "Input.dispatchMouseEvent",
        { type, x: 100, y: 40, button: "left", clickCount: 1 },
        tab.sessionId,
      );
    const panel = await find(chrome, "page", base + "sidepanel.html");
    const inApp = (expression) =>
      `(({document, location}) => (${expression}))(document.getElementById("linked").contentWindow)`;
    const linked = {
      ev: (expression) => panel.ev(inApp(expression)),
      until: (expression) => panel.until(inApp(expression)),
    };
    const shoot = async (name) => {
      if (!shots) return;
      for (const width of [320, 420]) {
        await chrome.cdp(
          "Emulation.setDeviceMetricsOverride",
          { width, height: 720, deviceScaleFactor: 1, mobile: false },
          panel.sessionId,
        );
        await sleep(500);
        mkdirSync(join(shots, "pages"), { recursive: true });
        await panel.shot(join(shots, "pages", `${name}-${width}.png`));
      }
    };
    const app = (ready) =>
      find(chrome, "iframe", base + "linked-sandbox.html", ready);
    const limited = "!document.getElementById('limited').hidden";

    await linked.until(signedOut);
    assert.equal(
      (await linked.ev(can)).at(-1),
      "Read and change pages on people.example",
    );
    assert.equal(await linked.ev(limited), false);
    await linked.ev(click("sign-in"));
    await linked.until("!document.getElementById('choose').hidden");
    await linked.ev("document.querySelectorAll('#choices button')[1].click()");
    let scout = await app(connected);

    // ---------- off: it says so, and the rest of the app works ----------
    await linked.until(limited);
    assert.match(
      await linked.ev(text("limited")),
      /Scout can’t work with pages yet\. Turn on “Allow User Scripts”/,
    );
    await shoot("1-limited");
    const run = (code) =>
      scout.ev(
        `call("page.run", ${JSON.stringify({ code })}).then(JSON.stringify, e=>e.message)`,
      );
    assert.equal(await run("1"), "USER_SCRIPTS_OFF");
    await scout.ev(click("send"));
    await scout.until(`${text("result")} === "Sent."`);

    // ---------- on: it works without opening the app again ----------
    const settings = await chrome.open("chrome://extensions");
    await settings.until("!!chrome.developerPrivate");
    const allow = (on) =>
      settings.ev(
        `chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true}).then(()=>chrome.developerPrivate.updateExtensionConfiguration({extensionId:"${extension}",userScriptsAccess:${on}}))`,
      );
    await allow(true);
    await linked.until("document.getElementById('limited').hidden");
    // Tansy's own pages and other sites are out of reach.
    assert.equal(await run("1"), "NO_PAGE");
    const profile = (host) =>
      servePage(
        chrome,
        `https://${host}/in/ada`,
        "<!doctype html><body><h1>Ada Marsh</h1><script>var secret = 1</script>",
      );
    const elsewhere = await profile("bank.example");
    assert.equal(await run("document.title = 'changed'"), "NO_PAGE");
    assert.equal(await elsewhere.ev("document.title"), "");
    const page = await profile("www.people.example");
    await scout.ev(click("add"));
    await scout.until(
      'document.getElementById("text").value.startsWith("Ada Marsh")',
    );
    // It changed the page, and saw neither the page's own code nor Tansy.
    assert.equal(
      await scout.ev('document.getElementById("text").value'),
      "Ada Marsh\nundefined\nundefined",
    );
    assert.equal(await page.ev("document.body.dataset.scout"), "seen");
    // Work that takes time answers too.
    assert.equal(
      await run("new Promise(done => setTimeout(done, 200, 'late'))"),
      '"late"',
    );
    await shoot("2-pages");

    // ---------- new code arrives alone, a new site asks ----------
    const reopen = async () => {
      await linked.ev("document.title = 'before'");
      await linked.ev("location.reload()");
      await linked.until("document.title === 'Scout'");
    };
    served["scout-1"] = reads("1.1.0", people, "({ name: 'New code' })");
    await reopen();
    scout = await app(connected);
    await scout.ev(click("add"));
    await scout.until(
      'document.getElementById("text").value.startsWith("New code")',
    );
    const wider = [...people, "https://mail.example/*"];
    served["scout-1"] = reads("1.2.0", wider, person);
    await reopen();
    await linked.until(`${text("title")} === "Scout has an update"`);
    assert.equal(
      await linked.ev(text("subtitle")),
      "It now also wants to read and change pages on mail.example.",
    );
    assert.equal(await linked.ev(limited), false);

    // ---------- turned off again ----------
    await linked.ev(click("sign-in"));
    scout = await app(connected);
    await allow(false);
    await linked.until(limited);
    assert.equal(await run("1"), "USER_SCRIPTS_OFF");
  } finally {
    await chrome.close();
  }
}

async function gone(chrome, { targetId }) {
  for (let left = 50; left; left--) {
    const { targetInfos } = await chrome.cdp("Target.getTargets");
    if (!targetInfos.some((target) => target.targetId === targetId)) return;
    await sleep(100);
  }
  throw Error("The panel is still open.");
}

// Chrome never updates an unpacked folder, so the event of a downloaded version
// comes from the test, and Tansy restarts as the same version.
async function versionsJourney() {
  served["renew-1"] = harbor;
  // Chrome turns an unpacked folder off when it restarts without developer mode,
  // which comes with the switch for user scripts.
  const { chrome, worker, tab, panel, shoot, stored } = await stage("renew-1", {
    userScripts: true,
  });
  try {
    const { version } = read(join(builds.full, "manifest.json"));
    const update = () =>
      tab.ev(`ask({ type: "tansy:update" }).then((r) => JSON.stringify(r))`);
    const refused = (error) => JSON.stringify({ ok: false, error });
    const downloaded = () =>
      worker.ev(`chrome.runtime.onUpdateAvailable.dispatch({version:"9.9.9"})`);
    const notice = `[...document.querySelectorAll(".err")].find(e=>e.textContent.includes("Tansy 9.9.9 is ready"))`;

    // Nothing newer to install.
    assert.equal(await update(), refused("NO_UPDATE"));

    // Tansy's own panel offers it.
    await worker.ev(
      "chrome.windows.getAll().then(ws => Promise.all(ws.map(w => chrome.storage.session.set({['linkedPanel:'+w.id]: ''}))))",
    );
    await panel.until(`!document.querySelector("iframe")`);
    await downloaded();
    await panel.until(`!!${notice}`);
    await shoot("ready");
    const kept = Object.keys(await stored()).sort();

    await tab.ev("window.before = true");
    // From the site, which hears back before Tansy restarts.
    assert.equal(await update(), JSON.stringify({ ok: true }));
    // Its panel closes with it. The offer goes, and what was saved stays.
    await gone(chrome, panel);
    // The page loads again by itself, as it cannot reach Tansy until then.
    await tab.until(
      `!window.before && ${text("open")} === "Open ${version}"`,
      15000,
    );
    const next = await find(chrome, "service_worker", base + "background.js");
    assert.deepEqual(
      await next.ev("chrome.storage.session.get('updateReady')"),
      {},
    );
    const after = Object.keys(await next.ev("chrome.storage.local.get()"));
    for (const key of kept) assert(after.includes(key), key);
  } finally {
    await chrome.close();
  }
}

// What an app offers once it is connected: ready to add, or to ask for.
async function ideasJourney() {
  const share = "ideas-1";
  // Serves the code of an idea, and answers with what the package lists.
  const list = ({ html, ...idea }, header) => {
    codes[`idea-${idea.id}.json`] = html;
    const hash = createHash("sha256").update(html).digest("hex");
    const { matches, capabilities } = header;
    const app = { hash, surface: "page", matches, capabilities };
    return { ...idea, app };
  };
  const headerOf = (more) => ({
    name: "x",
    ui: false,
    matches: peopleSites,
    capabilities: ["api:harbor:notes.list"],
    ...more,
  });
  const dock = (version, more) => {
    const header = headerOf(more);
    return list(
      {
        id: "dock",
        version,
        title: "Notes on people",
        description: "Counts your notes on every person.",
        html: `<!-- tansy ${JSON.stringify(header)} -->
<script>const { notes } = await tk.integration("harbor").call("notes.list");
document.body.dataset.notes = "${version}:" + notes.length;</script>`,
      },
      header,
    );
  };
  const product = list(
    {
      id: "product",
      version: "1.0.0",
      title: "Notes in your product",
      description: "See the notes of a customer on their page.",
      prompt: "Show the notes of each customer in my product.",
      html: `<!-- tansy ${JSON.stringify(headerOf())} --><script>1</script>`,
    },
    headerOf(),
  );
  // One that also needs the service of another app.
  const both = headerOf({
    capabilities: ["api:harbor:notes.list", "api:pier:boats.list"],
  });
  const fleet = {
    ...list(
      {
        id: "fleet",
        version: "1.0.0",
        title: "Boats and notes",
        description: "Shows the boats of every person next to your notes.",
        html: `<!-- tansy ${JSON.stringify(both)} -->
<script>const { boats } = await tk.integration("pier").call("boats.list");
const { notes } = await tk.integration("harbor").call("notes.list");
document.body.dataset.fleet = boats + ":" + notes.length;</script>`,
      },
      both,
    ),
    services: [{ id: "pier", name: "Pier Boats", share: "boats-1" }],
  };
  const boats = (operations) =>
    changed((app) => {
      app.id = "boats";
      app.name = app.access.name = "Pier Boats";
      app.html = `<!-- tansy {"name":"Boats","surface":"panel","capabilities":[]} --><p id="connection" data-tone="ok">Boats</p>`;
      app.access = {
        name: app.name,
        capabilities: [],
        service: pierService,
        operations,
      };
    });
  const boatsList = {
    ...harbor.access.operations["notes.list"],
    id: "boats.list",
    path: "/boats",
    output: {},
  };
  const limits = "The whole team shares ten calls a day.";
  const with_ = (...ideas) =>
    changed((app) => {
      app.ideas = ideas;
      app.access.notes = limits;
    });
  served[share] = with_(dock("1.0.0"), product);
  served["boats-1"] = boats({
    "boats.all": { ...boatsList, id: "boats.all", path: "/all" },
  });
  const self = await stage(share, {
    userScripts: true,
    answer: {
      ...answers,
      "POST https://login.pier.example/token": {
        ...granted,
        access_token: "pier-access",
      },
      "GET /boats": { boats: 3 },
    },
  });
  const { chrome, linked, panel, stored } = self;
  const titles =
    "[...document.querySelectorAll('.ideas-list b')].map(b=>b.textContent)";
  const groups =
    "[...document.querySelectorAll('.ideas-list h2')].map(b=>b.textContent)";
  const apps = async () => (await stored()).appCatalog?.apps ?? [];
  const go = async (selector) => {
    const node = `document.querySelector(${JSON.stringify(selector)})`;
    await panel.until(`!!${node} && !${node}.disabled`);
    await panel.ev(node + ".click()");
  };
  const openIdeas = async () => {
    await linked.until("!document.getElementById('tabs').hidden");
    await linked.ev(click("copy"));
    await panel.until("!document.getElementById('linked')");
    await panel.until("!!document.getElementById('customize')");
  };
  const back = async () => {
    await go("[aria-label='Open Harbor Notes']");
    await panel.until("!!document.getElementById('linked')");
  };
  const visit = async (value) => {
    const page = await chrome.open(person("ana"));
    await page.until(
      `document.body.dataset.notes === ${JSON.stringify(value)}`,
    );
    await chrome.cdp("Target.closeTarget", { targetId: page.targetId });
  };
  try {
    // ---------- the first sign-in leads to them ----------
    await linked.until(signedOut);
    await linked.ev(click("sign-in"));
    await linked.until("!document.getElementById('choose').hidden");
    await linked.ev("document.querySelectorAll('#choices button')[1].click()");
    await panel.until("!document.getElementById('linked')");
    await panel.until("!!document.getElementById('customize')");
    assert.deepEqual(await panel.ev(titles), [
      "Notes on people",
      product.title,
    ]);
    // What is ready and what a chat builds are told apart.
    assert.deepEqual(await panel.ev(groups), ["Ready to add", "Build in chat"]);
    assert.deepEqual(await apps(), []);
    await self.shoot("1-first");

    // The code of an idea comes only when somebody adds it.
    assert.deepEqual(taken, []);

    // ---------- one that is ready asks for its access and works ----------
    await go("[aria-label^='Add Notes on people']");
    await panel.until("!!document.querySelector('#approve[open]')");
    assert.equal(
      await panel.ev("document.getElementById('approveName').textContent"),
      "Allow Notes on people to run?",
    );
    await self.shoot("2-allow");
    await go("#approve [value=yes]");
    await panel.until(
      "!!document.querySelector(\"[aria-label='Pause Notes on people']\")",
    );
    assert.deepEqual(await panel.ev(titles), [
      "Notes on people",
      product.title,
    ]);
    assert.deepEqual(await panel.ev(groups), ["Your actions", "Build in chat"]);
    // The message names the website.
    await panel.until(
      "document.getElementById('toasts').innerText.includes('On. Open or reload people.localhost.')",
    );
    await self.shoot("3-added");
    await visit("1.0.0:0");
    assert.deepEqual(taken, ["idea-dock.json"]);
    const [added] = await apps();
    assert.equal(added.from.at, added.updatedAt);
    // Off and on, as any app.
    await go("[aria-label='Pause Notes on people']");
    await go("[aria-label='Start Notes on people']");
    await panel.until(
      "!!document.querySelector(\"[aria-label='Pause Notes on people']\")",
    );

    // ---------- the two tabs, with the panel as it was ----------
    await back();
    const notes = await self.app(connected);
    await fill(notes, "Half a note");
    await openIdeas();
    await back();
    assert.equal(
      await notes.ev("document.getElementById('text').value"),
      "Half a note",
    );
    assert.equal(
      await linked.ev("document.getElementById('tabs').value"),
      "app",
    );
    await fill(notes, "");

    // ---------- a newer version arrives alone ----------
    await self.app(connected);
    served[share] = with_(dock("1.1.0"), product);
    await self.reload();
    await self.app(connected);
    for (let i = 0; i < 50; i++) {
      if ((await apps())[0].from.version === "1.1.0") break;
      await sleep(100);
    }
    await visit("1.1.0:0");

    // ---------- one that wants more waits for the person ----------
    served[share] = with_(
      dock("1.2.0", {
        capabilities: ["api:harbor:notes.list", "api:harbor:teams.list"],
      }),
      product,
    );
    await self.reload();
    await self.app(connected);
    await openIdeas();
    await panel.until(
      "!!document.querySelector(\"[aria-label='Update Notes on people']\")",
    );
    assert.equal((await apps())[0].from.version, "1.1.0");
    await self.shoot("4-update");
    await go("[aria-label='Update Notes on people']");
    await go("#approve [value=yes]");
    await panel.until(
      "!!document.querySelector(\"[aria-label='Pause Notes on people']\") && !document.querySelector(\"[aria-label='Update Notes on people']\")",
    );
    await visit("1.2.0:0");

    // ---------- one the person changed is theirs ----------
    await panel.ev(
      `chrome.storage.local.get("appCatalog").then(({appCatalog:{apps:[app]}})=>chrome.runtime.sendMessage({type:"save",id:app.id,updatedAt:app.updatedAt,html:app.html.replace("1.2.0:","mine:")}))`,
    );
    await visit("mine:0");
    await back();
    await self.app(connected);
    served[share] = with_(
      dock("1.3.0", {
        capabilities: ["api:harbor:notes.list", "api:harbor:teams.list"],
      }),
      product,
    );
    await self.reload();
    await self.app(connected);
    await openIdeas();
    await panel.until(
      "!!document.querySelector(\"[aria-label='Update Notes on people']\")",
    );
    assert.equal((await apps())[0].from.version, "1.2.0");
    await visit("mine:0");

    // ---------- their own idea, in a chat with the logo of the app ----------
    await go("#customize");
    await panel.until("!!document.querySelector('#msg')");
    await panel.until(
      "document.querySelector('.greet')?.textContent === 'Customize Harbor Notes'",
    );
    await panel.until("!!document.querySelector('.greet img')");
    assert.equal(
      await panel.ev(
        "document.querySelector('.composer .references').innerText.includes('Harbor Notes')",
      ),
      true,
    );
    await self.shoot("5-chat");
    // What the service says about its limits is there for any chat that uses it.
    assert.equal((await stored()).integrations.harbor.notes, limits);
    // It goes on in the page it is for.
    const other = await chrome.open(person("eva"));
    await chrome.cdp("Page.bringToFront", {}, other.sessionId);
    await sleep(500);
    assert.equal(
      await panel.ev("document.querySelector('.greet')?.textContent"),
      "Customize Harbor Notes",
    );

    // ---------- one that starts from code asks for the rest ----------
    await go("[aria-label='Menu']");
    await go("button[title=Apps]");
    await go("[aria-label='More for Harbor Notes']");
    await go("#toolMenu [data-edit]");
    await go("[aria-label^='Add Notes in your product']");
    await panel.until(
      `document.querySelector('#msg')?.value === ${JSON.stringify(product.prompt)}`,
    );
    await panel.until(
      "document.querySelector('.greet')?.textContent === 'Edit Notes in your product'",
    );
    await self.shoot("6-from-code");
    assert.equal((await apps()).length, 2);
    const { integrations } = await stored();
    assert.equal(integrations.harbor.app, share);

    // ---------- code that is not what the listing says is refused ----------
    const menu = async () => {
      await go("[aria-label='Menu']");
      await go("button[title=Apps]");
      await go("[aria-label='More for Harbor Notes']");
      await go("#toolMenu [data-edit]");
      await panel.until("!!document.getElementById('customize')");
    };
    const lists = (title) =>
      panel.until(`!!document.querySelector("[aria-label^='Add ${title}']")`);
    const says = (words) =>
      panel.until(`document.body.innerText.includes(${JSON.stringify(words)})`);
    served[share] = with_(dock("1.3.0"), product, fleet);
    const good = codes["idea-fleet.json"];
    await menu();
    await lists("Boats and notes");

    // ---------- another service is connected first, and then it goes on ----------
    await self.shoot("7-needs-service");
    await go("[aria-label='Connect Pier Boats for Boats and notes']");
    await panel.until(
      "document.getElementById('linked')?.dataset.app === 'boats-1'",
    );
    await linked.until(signedOut);
    await linked.ev(click("sign-in"));
    await panel.until("!document.getElementById('linked')");
    await lists("Boats and notes");
    await panel.until(
      "!document.querySelector(\"[aria-label^='Connect Pier Boats']\")",
    );
    // An app without ideas has its own actions and chat all the same.
    await go("[aria-label='Back to apps']");
    await go("[aria-label='More for Pier Boats']");
    await go("#toolMenu [data-edit]");
    await panel.until(
      "document.querySelector('.ideas-list h1')?.textContent === 'Pier Boats'",
    );
    assert.deepEqual(await panel.ev(titles), []);
    await self.shoot("8-no-ideas");
    await go("#customize");
    await panel.until(
      "document.querySelector('.greet')?.textContent === 'Customize Pier Boats'",
    );
    await menu();
    await lists("Boats and notes");
    // Its app does not have the action yet, and says so.
    await go("[aria-label^='Add Boats and notes']");
    await says("needs “boats.list”, which Pier Boats does not have yet");
    assert.equal((await apps()).length, 2);
    // Nobody is asked about it: the person agreed to less than this.
    served["boats-1"] = boats({ "boats.list": boatsList });
    await go("[aria-label='Back to apps']");
    await go("[aria-label='Open Pier Boats']");
    await linked.until(`${text("title")} === "Pier Boats has an update"`);
    await linked.ev(click("sign-in"));
    await linked.until("!document.getElementById('app').hidden");
    await linked.ev(click("leave"));
    await panel.until("!document.getElementById('linked')");
    await go("[aria-label='More for Harbor Notes']");
    await go("#toolMenu [data-edit]");
    await lists("Boats and notes");
    codes["idea-fleet.json"] = good + " ";
    await go("[aria-label^='Add Boats and notes']");
    await says("does not match its listing");
    codes["idea-fleet.json"] = good.replace(
      '"ui":false',
      '"ui":false,"surface":"background"',
    );
    await go("[aria-label^='Add Boats and notes']");
    await says("asks for something else than its listing says");
    assert.equal((await apps()).length, 2);
    codes["idea-fleet.json"] = good;
    await go("[aria-label^='Add Boats and notes']");
    await go("#approve [value=yes]");
    await panel.until(
      "!!document.querySelector(\"[aria-label='Pause Boats and notes']\")",
    );
    const ana = await chrome.open(person("ana"));
    await ana.until("document.body.dataset.fleet === '3:0'");
    // Each service gets its own token.
    const sent = await self.worker.ev(
      "calls.filter(c=>/\\/(boats|notes)$/.test(c.url)).slice(-6).map(c=>[c.url, c.headers.authorization])",
    );
    assert(sent.some(([url]) => url.includes("pier")));
    for (const [url, bearer] of sent)
      assert.equal(
        bearer,
        url.includes("pier") ? "Bearer pier-access" : "Bearer access-secret",
      );
  } finally {
    await chrome.close();
  }
}

const journeys = {
  // Both use the same link, so one goes after the other.
  full: async () => {
    if (only !== "store") await journey(false);
    if (only !== "full") await journey(true);
  },
  pages: pagesJourney,
  tabs: tabsJourney,
  updates: updatesJourney,
  services: servicesJourney,
  ideas: ideasJourney,
  versions: versionsJourney,
};
const says = {
  full: "A link opens a business's app in the panel, each one stays apart, and the links-only 0.3.0 fixture upgrades to unified Tansy with its session.",
  pages:
    "An app reads and changes pages of its own sites once User Scripts are allowed.",
  tabs: "An app goes through pages of its sites and changes them on every visit.",
  updates:
    "An open panel takes a new version and the end of an app without losing work.",
  services:
    "An app works with two services or none, and today's packages turn into either.",
  ideas:
    "A connected app offers what to add, keeps it up to date and starts a chat about the rest.",
  versions: "A newer Tansy is offered in the panel, and a site can ask for it.",
};
const only = process.argv[2];
try {
  const chosen = only ? [only === "store" ? "full" : only] : Object.keys(says);
  // Each has a Chrome of its own. One that fails does not hide the others.
  const results = await Promise.allSettled(
    chosen.map(async (name) => {
      await journeys[name]();
      console.log(says[name]);
    }),
  );
  const failures = results.flatMap(({ reason }) => (reason ? [reason] : []));
  if (failures.length > 1) throw new AggregateError(failures);
  if (failures.length) throw failures[0];
} finally {
  site.close();
  stranger.close();
  people.close();
  rmSync(temporary, { recursive: true, force: true });
}
