import { launch } from "./chrome.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { create, list } from "./fixtures/integrations.ts";

// The local connector runs for real with a throwaway home. Only its outbound
// requests are replaced, and each one is written down.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "tansy-integration-"));
const preload = path.join(home, "transport.mjs");
const log = path.join(home, "calls");
// A fictional service also signs a user in. It refuses the code at the end, so
// the test never writes to the Keychain of whoever runs it.
const signIns = path.join(home, "sign-ins");
fs.writeFileSync(
  preload,
  `
import fs from 'node:fs';
globalThis.fetch=async(url,init)=>{
 if(String(url).startsWith("https://login.members.example/")){
  fs.appendFileSync(${JSON.stringify(signIns)},new URL(url).pathname+' '+init.body+'\\n');
  return String(url).endsWith("/register")?Response.json({client_id:"client-1"}):Response.json({error:"invalid_grant"},{status:400});
 }
 if(String(url)!=="https://directory.example/entries")throw Error("Unexpected request");
 fs.appendFileSync(${JSON.stringify(log)},init.method+' '+(init.body??'')+'\\n');
 return Response.json(init.body?JSON.parse(init.body):[]);
};`,
);
const width = Number(process.env.INTEGRATION_WIDTH) || 360;
let chrome;
try {
  chrome = await launch(path.resolve("build/chrome"), {
    claude: path.resolve("tests/fake-claude.mjs"),
    env: {
      ...process.env,
      HOME: home,
      NODE_OPTIONS: "--import=" + pathToFileURL(preload).href,
    },
  });
  const panel = await chrome.open(
    "chrome-extension://" + chrome.extensionId + "/sidepanel.html",
  );
  await chrome.cdp(
    "Emulation.setDeviceMetricsOverride",
    { width, height: 780, deviceScaleFactor: 1, mobile: false },
    panel.sessionId,
  );
  const shot = (name, page = panel) =>
    process.env.INTEGRATION_SHOT &&
    page.shot(process.env.INTEGRATION_SHOT + name + ".png");
  const click = async (selector, page = panel) => {
    const node = "document.querySelector(" + JSON.stringify(selector) + ")";
    await page.until("!!" + node);
    await page.ev(node + ".click()");
  };
  const fill = (selector, value, event = "input", page = panel) =>
    page.ev(`(()=>{
    const el=document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(el.constructor.prototype,"value").set.call(el,${JSON.stringify(value)});
    el.dispatchEvent(new Event(${JSON.stringify(event)},{bubbles:true}));
  })()`);
  const key = (key) =>
    panel.ev(
      `document.querySelector("#msg").dispatchEvent(new KeyboardEvent("keydown",{key:${JSON.stringify(key)},bubbles:true,cancelable:true}))`,
    );
  const logged = (text) =>
    panel.until(
      `chrome.storage.session.get('logs').then(s=>s.logs?.some(l=>l.message.includes(${JSON.stringify(text)})))`,
    );
  await panel.until(
    'document.querySelector("#msg") && !!document.querySelector(".ready")',
  );

  // The composer suggests the command from its first character.
  for (const text of ["/", "/c", "/connec"]) {
    await fill("#msg", text);
    await panel.until(
      `document.querySelector("#connect-help")?.offsetHeight>0`,
    );
  }
  await shot(".command");
  await key("Escape");
  await panel.until('!document.querySelector("#connect-help")');
  await fill("#msg", "/conn");
  await key("Tab");
  await panel.until('document.querySelector("#msg").value==="/connect "');
  // Enter completes the command and waits for the name of a service.
  await fill("#msg", "/connec");
  await key("Enter");
  await panel.until('document.querySelector("#msg").value==="/connect "');
  await panel.until(
    `document.querySelector("#connect-help small").textContent==="Name the service or paste its website"`,
  );
  await key("Enter");
  assert.equal(
    await panel.ev('document.querySelector("#msg").value'),
    "/connect ",
  );

  // The agent reads public documentation in the worker. Serve one page of it.
  const { targetInfos } = await chrome.cdp("Target.getTargets", {
    filter: [{}],
  });
  const worker = await chrome.attach(
    targetInfos.find(
      (t) => t.type === "service_worker" && t.url.includes(chrome.extensionId),
    ).targetId,
  );
  const members = "https://api.members.example";
  const login = "https://login.members.example";
  const pages = {
    "https://directory.example/docs":
      "Version 2026-01-01. GET /entries lists entries. " +
      "x".repeat(2000) +
      " POST /search finds entries.",
    "https://directory.example/about": "A directory of businesses.",
    // An API that publishes its own sign-in.
    "https://members.example/": "<p>Welcome to Members</p>",
    [members + "/openapi.json"]: JSON.stringify({
      openapi: "3.0.0",
      info: { title: "Members" },
      components: {
        securitySchemes: { token: { type: "http", scheme: "bearer" } },
      },
      security: [{ token: [] }],
      paths: { "/v1/members": { get: {} } },
    }),
    [members + "/.well-known/oauth-protected-resource"]: JSON.stringify({
      resource: members + "/mcp",
      authorization_servers: [login],
      scopes_supported: ["openid"],
    }),
    [login + "/.well-known/oauth-authorization-server"]: JSON.stringify({
      issuer: login,
      authorization_endpoint: login + "/authorize",
      token_endpoint: login + "/token",
      registration_endpoint: login + "/register",
      code_challenge_methods_supported: ["S256"],
    }),
  };
  const serve = `(()=>{
    const real=globalThis.fetch, pages=${JSON.stringify(pages)};
    globalThis.fetch=(url,init)=>/^https:\\/\\/[\\w.]+\\.example\\//.test(String(url))
      ? Promise.resolve(Object.hasOwn(pages,String(url))
        ? new Response(pages[String(url)])
        : new Response(null,{status:404}))
      : real(url,init);
  })()`;
  await worker.ev(serve);
  await panel.ev(serve);
  await fill("#msg", "/connect directory.example");
  await key("Enter");
  await panel.until(
    `document.querySelector(".proposal button")?.textContent==="Review and connect"`,
    20000,
  );
  assert.equal(
    await panel.ev(`document.querySelector(".proposal small").textContent`),
    "directory.example · 2 actions",
  );
  assert.equal(
    (await panel.ev(`chrome.storage.local.get('integrations')`)).integrations,
    undefined,
  );
  await panel.until(`!document.querySelector(".shine")`);
  await shot(".proposal");
  await click(".proposal button");
  await panel.until(
    `document.querySelector('.api-settings form select')?.value==="none"`,
  );
  assert.deepEqual(
    await panel.ev(
      `Array.from(document.querySelectorAll('.api-settings label input, .api-settings textarea, .api-settings .action-list li'),n=>n.matches('li')?n.textContent:n.value)`,
    ),
    [
      "directory",
      "https://directory.example",
      "x-directory-version: 2026-01-01",
      "GET /entries",
      "POST /searchasks first",
    ],
  );
  assert.equal(
    await panel.ev(`!!document.querySelector('.api-settings [name=token]')`),
    false,
  );
  await click(".api-settings form > button.alternate");
  await panel.until('!!document.querySelector(".api-settings dialog[open] textarea")');
  await shot(".review");
  await click(".api-settings dialog button");
  await click(".api-settings form > button:last-of-type");
  await panel.until(
    `document.querySelector(".proposal > small")?.textContent==="Connected" || document.querySelector('.api-settings [role=alert]')?.textContent`,
  );
  await shot("");
  const saved = await panel.ev(`chrome.storage.local.get('integrations')`);
  const any = { type: "object", additionalProperties: false };
  assert.deepEqual(saved.integrations.directory, {
    id: "directory",
    origin: "https://directory.example",
    auth: "none",
    headers: { "x-directory-version": "2026-01-01" },
    docs: "https://directory.example/docs",
    operations: {
      "get.entries": {
        id: "get.entries",
        method: "GET",
        path: "/entries",
        effect: "read",
        input: any,
        output: {},
      },
      "post.search": {
        id: "post.search",
        method: "POST",
        path: "/search",
        effect: "write",
        input: any,
        output: {},
      },
    },
  });

  // An API that publishes a sign-in connects without a token. The user signs
  // in on the service's page, and the connector receives the answer.
  await fill("#msg", "/connect members");
  await key("Enter");
  const card = `Array.from(document.querySelectorAll(".proposal")).at(-1)`;
  await panel.until(
    `document.querySelectorAll(".proposal").length===2 && ${card}.querySelector("button")?.textContent==="Review and connect"`,
    20000,
  );
  assert.equal(
    await panel.ev(`${card}.querySelector("small").textContent`),
    "api.members.example · sign in to connect · 1 action",
  );
  await panel.until(`!document.querySelector(".shine")`);
  await panel.ev(`${card}.querySelector("button").click()`);
  await panel.until(
    `document.querySelector('.api-settings form select')?.value==="oauth"`,
  );
  assert.deepEqual(
    await panel.ev(
      `[document.querySelector('.api-settings form select').selectedOptions[0].textContent, !!document.querySelector('.api-settings [name=token]'), document.querySelector('.api-settings form > button:last-of-type').textContent]`,
    ),
    ["Sign in with Members", false, "Sign in and connect"],
  );
  assert.match(
    await panel.ev(
      `document.querySelector('.api-settings .sign-in').textContent`,
    ),
    /^You sign in on login\.members\.example, in a tab Tansy opens\..*no token to paste/,
  );
  await shot(".sign-in");
  const signInTab = async () => {
    await click(".api-settings form > button:last-of-type");
    await panel.until(
      `chrome.tabs.query({}).then(tabs=>tabs.some(t=>(t.pendingUrl||t.url).startsWith(${JSON.stringify(login)})))`,
    );
    return panel.ev(
      `chrome.tabs.query({}).then(tabs=>tabs.map(t=>({id:t.id,url:t.pendingUrl||t.url})).find(t=>t.url.startsWith(${JSON.stringify(login)})))`,
    );
  };
  const alert = (text) =>
    panel.until(
      `document.querySelector('.api-settings [role=alert]')?.textContent===${JSON.stringify(text)}`,
    );
  const tabGone = (id) =>
    panel.until(
      `chrome.tabs.query({}).then(tabs=>!tabs.some(t=>t.id===${id}))`,
    );
  const first = await signInTab();
  assert.ok(
    await panel.ev(`(() => {
      const status = document.querySelector('.api-settings [role="status"]');
      return status.textContent.includes("Sign in") &&
        status.scrollHeight <= status.clientHeight &&
        status.scrollWidth <= status.clientWidth;
    })()`),
    "The entire sign-in message fits in the narrow panel",
  );
  const asked = Object.fromEntries(new URL(first.url).searchParams);
  assert.equal(first.url.split("?")[0], login + "/authorize");
  assert.match(asked.redirect_uri, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  assert.deepEqual(
    [
      asked.response_type,
      asked.client_id,
      asked.code_challenge_method,
      asked.scope,
      asked.resource,
    ],
    ["code", "client-1", "S256", "openid", members + "/mcp"],
  );
  // Only the browser that was sent to sign in can answer the connector.
  const back = (state) =>
    fetch(`${asked.redirect_uri}?code=code-1&state=${state}`);
  assert.equal((await back("forged")).status, 404);
  assert.match(await (await back(asked.state)).text(), /Signed in/);
  await alert("The sign-in was cancelled or refused.");
  await tabGone(first.id);
  const [registered, exchanged] = fs
    .readFileSync(signIns, "utf8")
    .trim()
    .split("\n");
  assert.match(registered, /^\/register .*"token_endpoint_auth_method":"none"/);
  assert.match(
    exchanged,
    /^\/token grant_type=authorization_code&code=code-1&.*code_verifier=[\w-]{43}/,
  );
  // Closing the sign-in tab ends the wait.
  const second = await signInTab();
  await panel.ev(`chrome.tabs.remove(${second.id})`);
  await alert("The sign-in tab was closed.");
  assert.equal(
    (await panel.ev(`chrome.storage.local.get('integrations')`)).integrations
      .members,
    undefined,
  );
  await click('[title="Back to chat"]');
  await panel.until('!!document.querySelector("#msg")');

  // Settings still adds one by hand, from the address of its documentation.
  await click('#recents button[title="Settings"]');
  await click(".integrations-list > button.item");
  await panel.until(`document.querySelector("#integration-url")?.value===""`);
  // The marketing site has no documentation. Its API publishes OpenAPI and
  // OAuth, so entering just the website should take us to the same sign-in.
  await fill("#integration-url", "members.example");
  await click(".api-settings form > button");
  await panel.until(
    `document.querySelector(".api-settings form select")?.value==="oauth"`,
  );
  assert.deepEqual(
    await panel.ev(`[document.querySelectorAll(".api-settings label input")[1].value,
      document.querySelector(".api-settings .action-list li").textContent,
      !!document.querySelector(".api-settings [name=token]")]`),
    [members, "GET /v1/members", false],
  );
  await fill(".api-settings form select", "bearer", "change");
  await fill(".api-settings form select", "oauth", "change");
  const manual = await signInTab();
  assert.equal(
    new URL(manual.url).searchParams.get("resource"),
    members + "/mcp",
  );
  await panel.ev(`chrome.tabs.remove(${manual.id})`);
  await alert("The sign-in tab was closed.");
  await fill(".api-settings form select", "bearer", "change");
  await fill(".api-settings label + label input", "https://other.example");
  await panel.until(
    "!document.querySelector('.api-settings option[value=\"oauth\"]')",
  );
  await click(".api-settings .service button");
  await panel.until('!!document.querySelector("#integration-url")');
  await fill("#integration-url", "directory.example/docs");
  await click(".api-settings form > button");
  await panel.until(
    `document.querySelector('.api-settings label input')?.value==="directory"`,
  );
  await fill(".api-settings form select", "none", "change");
  await panel.until(`!document.querySelector('.api-settings [name=token]')`);
  await shot(".add");
  await click(".api-settings form > button:last-of-type");
  await panel.until(
    `document.querySelector('.api-settings [role=alert]')?.textContent.startsWith("This name is taken")`,
  );
  await click('[title="Back to settings"]');
  await click('[title="Back to chat"]');
  await panel.until('!!document.querySelector("#msg")');

  // Unit tests cover looking actions up with a model. Here the library is given.
  const entry = create.input.properties.body;
  const importEntries = {
    ...create,
    id: "post.entries.import",
    path: "/entries/import",
    input: {
      ...create.input,
      properties: {
        body: {
          type: "object",
          properties: { entries: { type: "array", items: entry } },
          required: ["entries"],
          additionalProperties: false,
        },
      },
    },
  };
  saved.integrations.directory.operations = {
    [list.id]: list,
    [create.id]: create,
    [importEntries.id]: importEntries,
  };
  await panel.ev(`chrome.storage.local.set(${JSON.stringify(saved)})`);
  const app = (capabilities) =>
    "<!-- tansy " +
    JSON.stringify({ name: "Directory demo", surface: "panel", capabilities }) +
    ` --><p>Directory</p><script>
const api = tk.integration("directory");
try { await tk.log("info", "Listed " + (await api.call("get.entries")).length); } catch (e) { await tk.log("error", e.message); }
for (let i = 0; i < 2; i++) try {
  await api.call("post.entries", { body: { name: "Example", website: "https://example.org" } });
  await tk.log("info", "Saved");
} catch (e) { await tk.log("error", e.message); }
const entries = ["Example", "Sample"].map(name => ({ name, website: "https://example.org" }));
await api.call("post.entries.import", { body: { entries } }).catch(e => tk.log("error", "Import " + e.message));
</script>`;
  const save = (capabilities) =>
    panel.ev(
      `chrome.runtime.sendMessage(${JSON.stringify({ type: "save", id: "t-directory", html: app(capabilities) })})`,
    );
  const invented = await save(["api:directory:delete.entries"]);
  assert.match(invented.error, /Unknown action "delete.entries"/);
  const stored = await save([
    "api:directory:get.entries",
    "api:directory:post.entries",
    "api:directory:post.entries.import",
  ]);
  assert.ok(stored.ok, stored.error);

  // Running the app asks once for its actions. The read then needs no prompt.
  await click('#recents button[title="Apps"]');
  await click('[data-run="t-directory"]');
  await panel.until('!!document.querySelector("#approve[open]")');
  assert.equal(
    await panel.ev('document.querySelector("#approveDescription").textContent'),
    "Read Directory data and ask before each change.",
  );
  await shot(".approve");
  await click('#approve button[value="yes"]');
  await logged("Listed 0");

  // Every write waits for the user. The first is cancelled, the second allowed.
  // A request without a list of records is shown as it is.
  const consent = (code) =>
    panel.ev(`(()=>{const d=document.querySelector(".api-consent[open]"), text=s=>d.querySelector(s)?.textContent; return ${code}})()`);
  await panel.until('!!document.querySelector(".api-consent[open]")');
  assert.deepEqual(
    await consent(`[text("h2"), text("p"), text("pre"), !!d.querySelector("ul, .view"), ...Array.from(d.querySelectorAll("button"), b => b.textContent)]`),
    [
      "Send entries",
      "Directory demo wants to change data on directory.example.",
      'POST /entries\n{\n  "body": {\n    "name": "Example",\n    "website": "https://example.org"\n  }\n}',
      false,
      "Cancel",
      "Send",
    ],
  );
  await click(".api-consent[open] button");
  await logged("declined");
  assert.equal(fs.readFileSync(log, "utf8"), "GET \n");
  await shot(".write");
  await click(".api-consent[open] button:last-child");
  await logged("Saved");
  assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n"), [
    "GET ",
    'POST {"name":"Example","website":"https://example.org"}',
  ]);
  // A list of records is shown as readable rows. The full request opens in
  // their place, with a way back.
  await panel.until('!!document.querySelector(".api-consent[open] ul")');
  const rows = `[text("h2"), text("p"), Array.from(d.querySelectorAll("li"), li => li.innerText), d.querySelector("ul").hidden, d.querySelector("pre").hidden, text(".view")]`;
  const summary = [
    "Send entries import",
    "Directory demo sends 2 records to directory.example.",
    ["Example\nhttps://example.org", "Sample\nhttps://example.org"],
  ];
  assert.deepEqual(await consent(rows), [...summary, false, true, "View request"]);
  await shot(".rows");
  await click(".api-consent[open] .view");
  assert.deepEqual((await consent(rows)).slice(3), [true, false, "Back"]);
  assert.match(await consent(`text("pre")`), /^POST \/entries\/import\n[^]*"Sample"/);
  await click(".api-consent[open] .view");
  assert.deepEqual(await consent(rows), [...summary, false, true, "View request"]);
  await click(".api-consent[open] .two-btn button");
  await logged("Import Request declined.");
  assert.equal(fs.readFileSync(log, "utf8").trim().split("\n").length, 2);
  console.log(
    "An agent proposed an integration, the user connected it, started a sign-in for another, approved its actions once, read without a prompt, declined one write, confirmed another and reviewed a list as rows and as the full request.",
  );

  // Install a packaged app that names the integration it needs. Apps leads
  // into the same setup as Settings. A public spec can omit servers, in which
  // case the pinned origin of the document is the API address.
  const setup = await chrome.open(
    "chrome-extension://" + chrome.extensionId + "/sidepanel.html",
  );
  await chrome.cdp(
    "Emulation.setDeviceMetricsOverride",
    { width, height: 780, deviceScaleFactor: 1, mobile: false },
    setup.sessionId,
  );
  const origin = "https://api.liftygtm.com";
  // Most actions accept the workspace, so the setup offers it once.
  const workspace = {
    parameters: [
      { name: "x-lifty-workspace", in: "header", schema: { type: "string" } },
    ],
  };
  const spec = {
    openapi: "3.0.0",
    security: [{ bearer: [] }],
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
    },
    paths: {
      "/v1/me/workspaces": {
        get: {
          operationId: "listMemberWorkspaces",
          parameters: [
            {
              name: "x-contract",
              in: "header",
              required: true,
              schema: { enum: ["example-v1"] },
            },
          ],
        },
      },
      "/v1/workspace/segments": { ...workspace, get: {} },
      "/v1/workspace/companies": {
        ...workspace,
        get: {
          operationId: "companies_list",
          parameters: [{ name: "segment_id", in: "query" }],
        },
      },
      "/v1/workspace/companies/import": {
        ...workspace,
        post: { operationId: "companies_import", summary: "Import companies" },
      },
    },
  };
  await setup.ev(serve);
  // Replace only this panel's outbound discovery and connector. No real
  // browser account, credential store or API is involved in this sign-in.
  await setup.ev(`(()=>{
    const real=globalThis.fetch, api=${JSON.stringify(origin)};
    globalThis.fetch=(url,init)=>url===api+"/openapi.json"
      ? Promise.resolve(Response.json(${JSON.stringify(spec)}))
      : real(String(url).replace(api,${JSON.stringify(members)}),init);
    let cancel=true;
    chrome.runtime.connectNative=()=>{
      let send;
      return {onDisconnect:{addListener(){}},onMessage:{addListener(f){send=f}},
        disconnect(){}, postMessage(m){
          if(m.action!=="connect" || m.service.auth!=="oauth") throw Error();
          send(cancel ? {type:"error",message:"ACCESS_DENIED"} : {type:"result"});
          cancel=false;
        }};
    };
  })()`);
  const press = (selector) => click(selector, setup);
  await press('#recents button[title="Apps"]');
  await press('[data-template="lifty.html"]');
  const option = '.api-settings input[placeholder="Optional"]';
  await setup.until(`!!document.querySelector(${JSON.stringify(option)})`);
  // The app refers to the integration by name, so the name is fixed.
  assert.deepEqual(
    await setup.ev(`[
      document.querySelector("h1").textContent,
      ...Array.from(document.querySelectorAll(".api-settings form > label"), l => [l.firstChild.textContent, l.querySelector("input, select").value, l.querySelector("input, select").disabled])
    ]`),
    [
      "Add integration",
      ["Name", "lifty", true],
      ["API address", origin, true],
      ["Authentication", "oauth", false],
      ["Lifty workspace", "", false],
    ],
  );
  await fill(option, "sample-team", "input", setup);
  await shot(".template-setup", setup);
  const state = () =>
    setup.ev(`chrome.storage.local.get(["integrations","appCatalog"]).then(s=>({
    headers:s.integrations?.lifty?.headers,
    apps:s.appCatalog.apps.filter(a=>a.id==="template:lifty.html").map(a=>a.version)
  }))`);
  const connect = ".api-settings form > button:not([type])";
  await press(connect);
  await setup.until('!!document.querySelector(".api-settings [role=alert]")');
  assert.deepEqual(await state(), { apps: [] });
  // Once connected, the app is saved and asks to run. One sentence covers the
  // integration, and nothing in the dialog opens or switches.
  const approval = async () => {
    await setup.until('!!document.querySelector("#approve[open]")');
    assert.deepEqual(
      await setup.ev(`[
        !!document.querySelector(".app-panel, #msg, #approve details, #approve [role=switch], #approve ul, #approve pre"),
        document.querySelectorAll("#approve .access-art > span").length,
        document.querySelector("#approve h2").textContent,
        ...Array.from(document.querySelectorAll("#approve p, #approve button"), el => el.textContent)
      ]`),
      [
        false,
        2,
        "Allow Lifty · Maps leads to run?",
        "Read the business open in Google Maps. Read Lifty data and ask before each change.",
        "Cancel",
        "Allow access",
      ],
    );
    await shot(".template-approve", setup);
    await press('#approve button[value="no"]');
    await setup.until(
      '!!document.querySelector("#library") && !document.querySelector("#approve")',
    );
  };
  await press(connect);
  await approval();
  const installed = {
    headers: { "x-contract": "example-v1", "x-lifty-workspace": "sample-team" },
    apps: [1],
  };
  assert.deepEqual(await state(), installed);
  await setup.ev("location.reload()");
  await press('#recents button[title="Apps"]');
  await press('[data-run="template:lifty.html"] b');
  await approval();
  assert.deepEqual(await state(), installed);
  console.log(
    "A template led into the integration setup. Cancelling the sign-in saved nothing. Retrying saved the connection and one app across a panel reload.",
  );
} finally {
  await chrome?.close();
  fs.rmSync(home, { recursive: true, force: true });
}
