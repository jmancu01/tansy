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
    { width: 360, height: 780, deviceScaleFactor: 1, mobile: false },
    panel.sessionId,
  );
  const shot = (name) =>
    process.env.INTEGRATION_SHOT &&
    panel.shot(process.env.INTEGRATION_SHOT + name + ".png");
  const click = async (selector) => {
    const node = "document.querySelector(" + JSON.stringify(selector) + ")";
    await panel.until("!!" + node);
    await panel.ev(node + ".click()");
  };
  const fill = (selector, value, event = "input") =>
    panel.ev(`(()=>{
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
  await shot(".review");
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
  saved.integrations.directory.operations = {
    [list.id]: list,
    [create.id]: create,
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
  ]);
  assert.ok(stored.ok, stored.error);

  // Running the app asks once for its actions. The read then needs no prompt.
  await click('#recents button[title="Apps"]');
  await click('[data-run="t-directory"]');
  await panel.until(`document.querySelectorAll("#approveList li").length===2`);
  assert.deepEqual(
    await panel.ev(
      `Array.from(document.querySelectorAll("#approveList li"),n=>n.textContent)`,
    ),
    ["Use directory: get entries", "Use directory: post entries"],
  );
  await shot(".approve");
  await click('#approve button[value="yes"]');
  await logged("Listed 0");

  // Every write waits for the user. The first is cancelled, the second allowed.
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
  console.log(
    "An agent proposed an integration, the user connected it, started a sign-in for another, approved its actions once, read without a prompt, declined one write and confirmed another.",
  );
} finally {
  await chrome?.close();
  fs.rmSync(home, { recursive: true, force: true });
}
