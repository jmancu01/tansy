// A panel app tried for the agent in a real Chromium: it is drawn as the panel
// shows it, it can be used, and nothing it does leaves its frame.
import assert from "node:assert/strict";
import { once } from "node:events";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { parseTool } from "../extension/parse.js";

const directory = mkdtempSync(join(tmpdir(), "tansy-trial-"));
const extension = join(directory, "extension");
cpSync(resolve("build/chrome"), extension, { recursive: true });
const reached = [];
const server = createServer((request, response) => {
  reached.push(request.url);
  response.writeHead(200, { "access-control-allow-origin": "*" });
  response.end("ok");
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const url = "http://127.0.0.1:" + server.address().port;
const html = `<!-- tansy {"name":"Notes","surface":"panel","capabilities":["api:notes:find"],"theme":{"accent":"#0000ff","mode":"light"}} -->
<style>.block { height: 100px; background: #ff0000 }</style>
<div class="block"></div>
<input id="q" aria-label="Find"><button id="go" data-ui="button" data-variant="primary">Find</button>
<ul id="list" data-ui="list"></ul><p id="state"></p><p id="hidden" hidden>No</p>
<script>
const $ = s => root.querySelector(s);
$('#go').onclick = async () => {
  try {
    const { items } = await tk.integration('notes').call('find', { query: { q: $('#q').value } });
    $('#list').replaceChildren(...items.map(text => Object.assign(document.createElement('li'), { textContent: text })));
  } catch (e) { $('#state').textContent = 'Failed: ' + e.message; }
};
$('#q').onkeydown = e => { if (e.key === 'Enter') $('#go').click(); };
await tk.store.set('seen', 1);
for (const go of [() => fetch('${url}/fetch'), () => new WebSocket('${url.replace("http", "ws")}/socket'), () => { new Image().src = '${url}/image'; }, () => new RTCPeerConnection()])
  try { await go(); } catch {}
</script>`;
let context;
try {
  context = await chromium.launchPersistentContext(join(directory, "profile"), {
    channel: "chromium",
    headless: true,
    args: [
      "--disable-extensions-except=" + extension,
      "--load-extension=" + extension,
    ],
  });
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker"));
  const page = await context.newPage();
  await page.goto(new URL("/sidepanel.html", worker.url()).href);
  await page.evaluate(async () => {
    if (!(await chrome.offscreen.hasDocument()))
      await chrome.offscreen.createDocument({
        url: "offscreen.html",
        reasons: ["IFRAME_SCRIPTING"],
        justification: "Test",
      });
  });
  const before = await page.evaluate(() => chrome.storage.local.get());
  const attempt = (steps, answers = [], source = html) =>
    page.evaluate(
      (trial) =>
        chrome.runtime.sendMessage({ to: "offscreen", op: "try", ...trial }),
      { tool: parseTool(source), steps, answers },
    );
  const answers = [
    { call: "notes:find", input: { query: { q: "" } }, output: { items: [] } },
    { call: "notes:find", output: { items: ["Harbor", "Pier"] } },
  ];
  const fill = { fill: "#q", text: "har" };
  const [first, pressed, typed, hidden, missing] = await Promise.all([
    attempt([]),
    attempt([fill, { click: "#go" }], answers),
    attempt([fill, { key: "Enter" }], answers),
    attempt([{ click: "#hidden" }]),
    attempt([{ click: "#go" }]),
  ]);
  assert.equal(first.error, null);
  assert.deepEqual(first.calls, []);
  if (process.env.SHOTS)
    writeFileSync(
      join(process.env.SHOTS, "trial.png"),
      Buffer.from(pressed.picture.url.split(",")[1], "base64"),
    );
  // The picture has the app's own styles: its red block, on a white page.
  const colors = await page.evaluate(async (source) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [image.width, image.height];
    const draw = canvas.getContext("2d");
    draw.drawImage(image, 0, 0);
    const at = (x, y) => [...draw.getImageData(x, y, 1, 1).data].slice(0, 3);
    return [image.width, at(4, 4), at(image.width / 2, 100)];
  }, first.picture.url);
  assert.deepEqual(colors, [570, [255, 255, 255], [255, 0, 0]]);
  for (const { text, calls } of [pressed, typed]) {
    assert.match(text, /Harbor\s+Pier/);
    assert.match(text, /Find: har/);
    assert.deepEqual(calls, ['notes:find {"query":{"q":"har"}}']);
  }
  assert.match(hidden.error, /Step 1: #hidden is hidden/);
  assert(hidden.picture);
  assert.match(missing.text, /Failed: PROVIDER_FAILURE/);
  assert.match(missing.notes.join(), /No example answers notes:find/);
  // A broken app is still shown, with what it reported.
  const broken = await attempt(
    [],
    [],
    html.replace("const $ =", "nope(); const $ ="),
  );
  assert.match(broken.notes.join(), /nope is not defined/);
  await page.waitForTimeout(300);
  assert.deepEqual(reached, []);
  assert.deepEqual(
    await page.evaluate(() => chrome.storage.local.get()),
    before,
  );
  console.log(
    "A trial draws the app, uses it and keeps everything inside its frame.",
  );
} finally {
  await context?.close();
  server.close();
  rmSync(directory, { recursive: true, force: true });
}
