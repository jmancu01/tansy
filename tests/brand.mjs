// Builds a fictional brand and uses it in a real Chrome, signed in to a made-up
// service. Nothing here reaches the network. SHOTS=dir saves screenshots.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  build,
  click,
  granted,
  registered,
  mapsListing,
  mapsResults,
  servePage,
  signedOut,
  start,
  text,
} from "./branded.mjs";

const source = resolve(import.meta.dirname, "fixtures/brands/harbor");
const harbor = build(source);
assert.deepEqual(harbor.manifest.host_permissions, [
  "https://api.harbor.example/*",
  "https://login.harbor.example/*",
  "https://www.google.com/*",
  "https://www.google.com.ar/*",
]);
// The shell carries nothing of any other brand.
assert.doesNotMatch(
  ["background.js", "sidepanel.html", "welcome.html"]
    .map((file) => readFileSync(join(harbor.folder, file), "utf8"))
    .join(),
  /api\.directory\.example/i,
);

const answers = {
  "POST /register": registered,
  "POST /token": granted,
  "GET /teams": { teams: [{ id: "t-1", title: "Docks" }] },
  "GET /notes": { team: "t-1", notes: [] },
  "POST /notes": { id: "note-1" },
};
const connected =
  "document.getElementById('connection')?.dataset.tone === 'ok'";
const note = "Acme Dental\nhttps://www.acmedental.example/\n+15125550100";
const place = "https://www.google.com/maps/place/Acme+Dental/";
const listing = {
  id: "0x1a:0x2b",
  name: "Acme Dental",
  website: "https://www.acmedental.example/",
  phone: "+15125550100",
};
const maps =
  "<!doctype html><title>Acme Dental</title>" +
  mapsResults([listing]) +
  mapsListing(listing);

const session = await start(harbor, answers);
try {
  const { chrome, worker, panel, shoot } = session;
  const frames = () => panel.ev("document.querySelectorAll('iframe').length");

  await panel.until(signedOut);
  assert.equal(await panel.ev(text("title")), "Welcome to Harbor Notes");
  assert.equal(await panel.ev(text("sign-in")), "Sign in to Harbor Notes");
  assert.equal(
    await panel.ev("document.querySelectorAll('#start button').length"),
    1,
  );
  await shoot("signed-out");

  await panel.ev(click("sign-in"));
  await panel.until(`${signedOut} && ${text("message")}.includes("cancelled")`);
  await panel.until("!document.querySelector('[data-loading]')");
  await shoot("cancelled");

  // With a single team the app opens at once, in that team.
  await worker.ev("signInWindow = 'approved'");
  await panel.ev(click("sign-in"));
  const app = await session.app(connected);
  assert.equal(await app.ev(text("connection")), "Docks · 0 sent");
  assert.deepEqual(
    await panel.ev(
      "['choose','change'].map(id=>document.getElementById(id)?.hidden ?? true)",
    ),
    [true, true],
  );
  const [asked] = await worker.ev("signIns.slice(-1)");
  assert.equal(
    asked.redirect_uri,
    `https://${chrome.extensionId}.chromiumapp.org/`,
  );
  assert.equal(asked.code_challenge_method, "S256");
  assert.equal(asked.resource, "https://api.harbor.example/notes");
  const read = await worker.ev("calls.find(c=>c.url.endsWith('/notes'))");
  assert.equal(read.headers.authorization, "Bearer access-secret");
  assert.equal(read.headers["x-harbor-version"], "3");
  assert.equal(read.headers["x-harbor-team"], "t-1");
  assert.equal(
    await app.ev("typeof chrome === 'undefined' || !chrome.storage"),
    true,
  );

  // A page that is not a Maps listing gives nothing.
  await app.ev(click("add"));
  await app.until(`${text("result")}.includes("Google Maps")`);
  assert.equal(await app.ev("document.getElementById('text').value"), "");
  await shoot("not-maps", app);

  await servePage(chrome, place, maps);

  // A script in that page cannot read the sign-in or act for the panel.
  assert.deepEqual(
    await worker.ev(`chrome.tabs.query({url:"${place}"}).then(async ([tab])=>{
      const [{result}] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:async()=>[
        await chrome.storage.local.get().then(()=>"read",()=>"refused"),
        await Promise.race([chrome.runtime.sendMessage({type:"signedIn"}).then(r=>r===undefined?"ignored":"answered",()=>"ignored"),new Promise(r=>setTimeout(r,1000,"ignored"))]),
      ]});
      return result;
    })`),
    ["refused", "ignored"],
  );

  await app.ev(click("add"));
  await app.until(
    `document.getElementById('text').value === ${JSON.stringify(note)}`,
  );
  await app.until(`${text("result")} === ""`);
  await shoot("selected", app);

  // One click on the app's own button is one request, with no question first.
  assert.deepEqual(await session.writes(), []);
  await app.ev(click("send"));
  await app.until(`${text("result")} === "Sent."`);
  const writes = await session.writes();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].url, "https://api.harbor.example/notes");
  assert.deepEqual(JSON.parse(writes[0].body), { text: note });
  assert.equal(writes[0].headers["x-harbor-team"], "t-1");
  for (const page of [panel, app])
    assert.equal(
      await page.ev("document.querySelectorAll('dialog').length"),
      0,
    );
  await shoot("saved", app);

  const box = await panel.ev(
    "(({x,y,width,height})=>({x:x+width/2,y:y+height/2}))(document.querySelector('[aria-label=Menu]').getBoundingClientRect())",
  );
  const press = async ({ x, y }) => {
    for (const type of ["mousePressed", "mouseReleased"])
      await chrome.cdp(
        "Input.dispatchMouseEvent",
        { type, x, y, button: "left", clickCount: 1 },
        panel.sessionId,
      );
  };
  const open = "!!document.querySelector('[data-part=list]:popover-open')";
  await press(box);
  await panel.until(open);
  assert.deepEqual(
    await panel.ev(
      "[...document.querySelectorAll('[data-part=list] button')].filter(b=>b.offsetHeight).map(b=>b.textContent.trim())",
    ),
    ["Create more with Tansy", "Sign out"],
  );
  await shoot("menu", app);
  await press({ x: 60, y: 500 });
  await panel.until("!" + open);

  // The service ends the session and refuses to renew it.
  await worker.ev(`{
    answers["GET /teams"] = answers["GET /notes"] = [401, {}];
    answers["POST /token"] = [400, { error: "invalid_grant" }];
  }`);
  await app.ev(click("check"));
  await panel.until(
    `${signedOut} && ${text("message")}.includes("session ended")`,
  );
  assert.equal(await frames(), 0);
  await shoot("expired");
  assert.deepEqual(
    await panel.ev(
      "chrome.runtime.sendMessage({type:'signedIn'}).then(r=>r.result)",
    ),
    [],
  );

  // What the app saved is still there after signing in again.
  await worker.ev(`Object.assign(answers, ${JSON.stringify(answers)})`);
  await panel.ev(click("sign-in"));
  const again = await session.app(connected);
  assert.equal(await again.ev("document.getElementById('text').value"), note);
  await panel.ev(click("sign-out"));
  await panel.until(`${signedOut} && ${text("message")} === ""`);
  // Only the registration stays: no sign-in, no team, no draft.
  const stored = await worker.ev("chrome.storage.local.get()");
  assert.deepEqual(Object.keys(stored), ["integration:harbor"]);
  assert.doesNotMatch(JSON.stringify(stored), /secret/);

  // Somebody with two teams chooses one before the app opens.
  await worker.ev(`{
    calls.length = 0;
    answers["GET /teams"] = { teams: [
      { id: "t-1", title: "Docks" },
      { id: "t-2", title: "Pilots" },
    ]};
  }`);
  await panel.ev(click("sign-in"));
  await panel.until("!document.getElementById('choose').hidden");
  assert.deepEqual(
    await panel.ev(
      "[document.getElementById('choose-title').textContent, ...[...document.querySelectorAll('#choices button')].map(b=>b.textContent)]",
    ),
    ["Choose a team", "Docks", "Pilots"],
  );
  assert.equal(await frames(), 0);
  await shoot("choose");
  await panel.ev("document.querySelector('#choices button').click()");
  await session.app(connected);

  // Changing it from the menu starts the app in the other one.
  const teams = () =>
    worker.ev(
      "[...new Set(calls.filter(c=>c.url.endsWith('/notes')).map(c=>c.headers['x-harbor-team']))]",
    );
  assert.deepEqual(await teams(), ["t-1"]);
  await worker.ev(`{
    calls.length = 0;
    answers["GET /notes"] = { team: "t-2", notes: [] };
  }`);
  await panel.until("!document.getElementById('change').hidden");
  assert.equal(await panel.ev(text("change")), "Change team");
  await panel.ev(click("change"));
  await panel.until("!document.getElementById('choose').hidden");
  await panel.ev("document.querySelectorAll('#choices button')[1].click()");
  const other = await session.app(
    `${connected} && ${text("connection")}.startsWith("Pilots")`,
  );
  assert.deepEqual(await teams(), ["t-2"]);

  // A write that lost its answer is reported as unknown, never as failed.
  await panel.ev(`{
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = m => m.params?.operationId === "notes.create"
      ? Promise.reject(Error("The message channel closed.")) : send(m);
  }`);
  await other.ev(click("send"));
  await other.until(`${text("result")} === "WRITE_UNKNOWN"`);
} finally {
  await session.chrome.close();
}
console.log("A branded extension signs in, reads Maps, writes and signs out.");

// A brand outside this repository, for a service without accounts to choose.
const temporary = mkdtempSync(join(tmpdir(), "brand-"));
try {
  const folder = join(temporary, "pier");
  cpSync(source, folder, { recursive: true });
  const { account, ...brand } = JSON.parse(
    readFileSync(join(source, "brand.json"), "utf8"),
  );
  writeFileSync(
    join(folder, "brand.json"),
    JSON.stringify({ ...brand, id: "pier", name: "Pier Notes" }),
  );
  // Paths start where the command runs. The build empties the folder it writes
  // to, so it refuses the brand's own.
  const refused = (...args) => {
    const script = resolve(import.meta.dirname, "../scripts/brand.mjs");
    const { status, stderr } = spawnSync(process.execPath, [script, ...args], {
      cwd: temporary,
      encoding: "utf8",
    });
    assert.equal(status, 1);
    return stderr;
  };
  assert.match(refused(), /^Usage:/);
  assert.match(
    refused("missing"),
    /no brand\.json in .*missing\. Give the path/,
  );
  assert.match(refused("pier", "--out", "."), /would delete the brand/);
  assert(existsSync(join(folder, "brand.json")));

  const pier = await start(build(folder, join(temporary, "out")), answers);
  try {
    const { worker, panel } = pier;
    await panel.until(signedOut);
    assert.equal(await panel.ev(text("title")), "Welcome to Pier Notes");
    await worker.ev("signInWindow = 'approved'");
    await panel.ev(click("sign-in"));
    const app = await pier.app(connected);
    await app.ev(click("send"));
    await app.until(`${text("result")} === "Sent."`);
    const [write, ...more] = await pier.writes();
    assert.deepEqual(more, []);
    assert.equal(write.headers[account.header], undefined);
  } finally {
    await pier.chrome.close();
  }
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
console.log("A brand works from a folder outside the repository.");
