import { launch } from "./chrome.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { directory } from "./fixtures/integrations/catalogs.ts";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tansy-integration-"));
const preload = path.join(home, "transport.mjs");
const log = path.join(home, "calls");
fs.writeFileSync(
  preload,
  `
import fs from 'node:fs';
globalThis.fetch=async(url,init)=>{
 if(String(url)!=="https://directory.example/entries")throw Error("Unexpected request");
 fs.appendFileSync(${JSON.stringify(log)},init.method+' '+init.body+'\\n');
 return Response.json(JSON.parse(init.body));
};`,
);
let chrome;
try {
  chrome = await launch(path.resolve("build/chrome"), {
    claude: path.resolve("tests/fake-agent.mjs"),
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
  const click = async (selector) => {
    const node = "document.querySelector(" + JSON.stringify(selector) + ")";
    await panel.until("!!" + node);
    await panel.ev(node + ".click()");
  };
  await panel.until(
    'document.querySelector("#msg") && !!document.querySelector(".ready")',
  );
  const typeCommand = async (text) =>
    panel.ev(`(()=>{
    const el=document.querySelector("#msg");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,${JSON.stringify(text)});
    el.dispatchEvent(new Event("input",{bubbles:true}));
  })()`);
  const key = async (key) =>
    panel.ev(
      `document.querySelector("#msg").dispatchEvent(new KeyboardEvent("keydown",{key:${JSON.stringify(key)},bubbles:true,cancelable:true}))`,
    );
  for (const text of ["/", "/c", "/connec"]) {
    await typeCommand(text);
    await panel.until(
      `document.querySelector("#connect-help")?.offsetHeight>0`,
    );
  }
  if (process.env.INTEGRATION_SHOT)
    await panel.shot(process.env.INTEGRATION_SHOT + ".command.png");
  await key("Escape");
  await panel.until('!document.querySelector("#connect-help")');
  await typeCommand("/conn");
  await key("Tab");
  await panel.until('document.querySelector("#msg").value==="/connect "');
  await typeCommand("/connec");
  await key("Enter");
  await panel.until(
    `document.querySelector('.api-settings .discovery input')?.value===""`,
  );
  await click('[title="Back to chat"]');
  await panel.until('!!document.querySelector("#msg")');
  if (process.env.LIVE_DISCOVERY === "1") {
    await typeCommand("/connect liftygtm.com");
    await click('button[type="submit"]:enabled');
    const action = async (label) => {
      const expr = `[...document.querySelectorAll('.discovery button')].find(b=>b.textContent===${JSON.stringify(label)}&&!b.disabled)`;
      await panel.until("!!" + expr, 18000);
      await panel.ev(expr + ".click()");
    };
    await action("Set up connection");
    await panel.until(
      "!!document.querySelector('.api-settings form input[name=token]')",
    );
    await click(".review-actions button:last-child");
    const draft = await panel.ev(
      "document.querySelector('.api-settings textarea').value",
    );
    assert.deepEqual(JSON.parse(draft).operations, []);
    assert.equal(JSON.parse(draft).origin, "https://api.liftygtm.com");
    assert.ok(JSON.parse(draft).headers["x-lifty-client-contract"]);
    await click(".review-actions button:first-child");
    await click('[title="Back to chat"]');
    await typeCommand("/connect");
    await click("#connect-help");
    console.log("Public Lifty discovery passed without model calls.");
  } else {
    await typeCommand("/connect");
    await click("#connect-help");
  }
  await click(".import-options button:first-child");
  const source = JSON.stringify({ ...directory, auth: "none" });
  await panel.ev(
    `(()=>{const el=document.querySelector('.api-settings textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(source)});el.dispatchEvent(new Event('input',{bubbles:true}))})()`,
  );
  await click(".manual-api > button:enabled");
  await click(".api-settings > button:enabled");
  await click(".api-settings form button");
  const result = await panel.until(
    `chrome.storage.local.get('integrationAccounts').then(s=>s.integrationAccounts?.[0] || document.querySelector('.api-settings [role=alert]')?.textContent)`,
  );
  assert.ok(result.catalog, String(result));
  await panel.until("!!document.querySelector('.integrations-list .keyed')");
  assert.deepEqual(
    await panel.ev(
      `Array.from(document.querySelectorAll('.settings > h2'),n=>n.textContent).slice(0,2)`,
    ),
    ["Accounts", "Integrations"],
  );
  await click(".integrations-list .keyed .item");
  await panel.until(
    `document.querySelector('.integrations-list .keyed .item')?.getAttribute('aria-pressed')==='true'`,
  );
  if (process.env.INTEGRATION_SHOT)
    await panel.shot(process.env.INTEGRATION_SHOT);
  await click(".integrations-list > button.item");
  await panel.until("!!document.querySelector('.api-settings .discovery')");
  if (process.env.INTEGRATION_SHOT)
    await panel.shot(process.env.INTEGRATION_SHOT + ".add.png");
  await click('[title="Back to settings"]');
  await click('[title="Back to chat"]');
  const header = {
    name: "Directory demo",
    surface: "panel",
    integrations: [
      {
        id: "directory",
        revision: result.catalog.revision,
        operations: ["entries.create"],
      },
    ],
  };
  const html =
    "<!-- tansy " +
    JSON.stringify(header) +
    ' --><p>Directory</p><script>for(let i=0;i<2;i++)try{await tk.integration("directory").call("entries.create",{body:{name:"Example",website:"https://example.org"}});await tk.log("info","Saved")}catch(e){await tk.log("error",e.message)}</script>';
  const saved = await panel.ev(
    `chrome.runtime.sendMessage(${JSON.stringify({ type: "save", id: "t-directory", html })})`,
  );
  assert.ok(saved.ok, saved.error);
  await click('#recents button[title="Apps"]');
  await click('[data-run="t-directory"]');
  await click(".api-consent[open] button");
  await panel.until(`document.querySelector(".api-consent[open]") !== null`);
  const logs = await panel.ev("chrome.storage.session.get('logs')");
  assert.match(logs.logs.at(-1).message, /declined/);
  assert.equal(fs.existsSync(log), false);
  await click(".api-consent[open] button:last-child");
  await panel.until(
    `chrome.storage.session.get('logs').then(s=>s.logs?.some(l=>l.message==="Saved"))`,
  );
  assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n"), [
    'POST {"name":"Example","website":"https://example.org"}',
  ]);
  console.log(
    "Integration import, denial, one approved sandbox write and receipt passed.",
  );
} finally {
  await chrome?.close();
  fs.rmSync(home, { recursive: true, force: true });
}
