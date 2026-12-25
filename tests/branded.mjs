// Builds branded extensions and drives them in a real Chrome, signed in to a
// made-up service. Used by the tests here and by those of each brand, which can
// run from any folder.
//   SHOTS=dir  also saves screenshots at 320, 360 and 420 px
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { launch, sleep } from "./chrome.mjs";

const root = resolve(import.meta.dirname, "..");
const shots = process.env.SHOTS && resolve(process.env.SHOTS);
if (shots) mkdirSync(shots, { recursive: true });

// Kept apart from build/brands, which a person's own Chrome may have loaded.
export function build(brandFolder, out = join(root, "build/test-brands")) {
  execFileSync(
    process.execPath,
    [join(root, "scripts/brand.mjs"), brandFolder, "--out", out],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  const brand = JSON.parse(
    readFileSync(join(brandFolder, "brand.json"), "utf8"),
  );
  const folder = resolve(out, brand.id);
  const manifest = JSON.parse(
    readFileSync(join(folder, "manifest.json"), "utf8"),
  );
  assert(existsSync(`${folder}-${manifest.version}.zip`));
  // The build adds nothing Chrome would warn about, nor another product's name.
  assert.deepEqual(manifest.permissions, [
    "identity",
    "scripting",
    "sidePanel",
    "storage",
  ]);
  for (const key of [
    "optional_permissions",
    "optional_host_permissions",
    "content_scripts",
    "web_accessible_resources",
    "externally_connectable",
  ])
    assert.equal(manifest[key], undefined, key);
  assert.equal(manifest.key, brand.key);
  assert.doesNotMatch(
    manifest.name + manifest.description + manifest.action.default_title,
    /tansy/i,
  );
  return { folder, manifest };
}

// Stands in for the service and for Chrome's sign-in window, inside the worker.
// Only the extension itself and a site on this computer are reached for real.
export function fake(answers) {
  const real = globalThis.fetch;
  const calls = (globalThis.calls = []);
  globalThis.answers = answers;
  globalThis.signIns = [];
  globalThis.signInWindow = "closed";
  chrome.identity.launchWebAuthFlow = async ({ url }) => {
    const { searchParams } = new URL(url);
    signIns.push(Object.fromEntries(searchParams));
    if (signInWindow === "closed")
      throw Error("The user did not approve access.");
    const back = new URL(searchParams.get("redirect_uri"));
    back.searchParams.set("code", "one-time-code");
    back.searchParams.set("state", searchParams.get("state"));
    return back.href;
  };
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.hostname === "localhost" || url.protocol === "chrome-extension:")
      return real(input, init);
    const { method = "GET", body, headers } = init;
    calls.push({
      method,
      url: url.origin + url.pathname,
      body: body && String(body),
      headers: Object.fromEntries(new Headers(headers)),
    });
    // An answer may be for one host, when an app has several services.
    const answer =
      globalThis.answers[`${method} ${url.origin}${url.pathname}`] ??
      globalThis.answers[method + " " + url.pathname];
    if (!answer) throw Error("Unexpected request " + method + " " + url.href);
    const [status, data] = Array.isArray(answer) ? answer : [200, answer];
    return Response.json(data, { status });
  };
}

// Attaches to the target of that address once `ready` holds in it.
export async function find(
  chrome,
  type,
  url,
  // Chrome lists a worker a moment before it has the APIs.
  ready = type === "service_worker" ? "!!globalThis.chrome?.identity" : "true",
) {
  for (let i = 0; i < 60; i++) {
    const { targetInfos } = await chrome.cdp("Target.getTargets", {
      filter: [{}],
    });
    for (const info of targetInfos)
      if (info.type === type && info.url === url) {
        const target = await chrome.attach(info.targetId);
        if (await target.ev(ready).catch(() => false)) return target;
      }
    await sleep(150);
  }
  throw Error(`Found no ${type} ${url}`);
}

// Loads a built brand, checks its welcome page and opens the panel. `answers`
// holds what the service returns: { "GET /path": data } or [status, data].
// Set `signInWindow = 'approved'` in the worker to let the sign-in succeed.
export async function start({ folder, manifest }, answers) {
  const chrome = await launch(folder);
  const base = `chrome-extension://${chrome.extensionId}/`;
  const worker = await find(chrome, "service_worker", base + "background.js");
  await worker.ev(`(${fake})(${JSON.stringify(answers)})`);

  // Adding the extension shows one page, and its button opens the panel.
  const welcome = await find(chrome, "page", base + "welcome.html");
  await welcome.until("!!document.getElementById('open').onclick");
  assert.equal(
    await welcome.ev("document.querySelector('h1').textContent"),
    `${manifest.name} is ready`,
  );
  const label = manifest.name.split(" ")[0].toLowerCase();
  if (shots) await welcome.shot(join(shots, `${label}-welcome.png`));
  await welcome.ev("document.getElementById('open').click()");
  const panel = await find(chrome, "page", base + "sidepanel.html");
  assert(
    await worker.ev(
      "chrome.sidePanel.getPanelBehavior().then(b=>b.openPanelOnActionClick)",
    ),
  );

  // The frame draws in the panel, so the panel's size and colors reach it.
  async function shoot(name, app) {
    if (!shots) return;
    for (const scheme of ["light", "dark"]) {
      for (const width of [320, 360, 420]) {
        await chrome.cdp(
          "Emulation.setDeviceMetricsOverride",
          { width, height: 720, deviceScaleFactor: 1, mobile: false },
          panel.sessionId,
        );
        for (const { sessionId } of [panel, app].filter(Boolean))
          await chrome.cdp(
            "Emulation.setEmulatedMedia",
            { features: [{ name: "prefers-color-scheme", value: scheme }] },
            sessionId,
          );
        await sleep(350);
        await panel.shot(
          join(shots, `${label}-${name}-${scheme}-${width}.png`),
        );
      }
    }
  }
  return {
    chrome,
    worker,
    welcome,
    panel,
    shoot,
    app: (ready) => find(chrome, "iframe", base + "sandbox.html", ready),
    writes: () =>
      worker.ev(
        "calls.filter(c=>c.method==='POST' && !/register|token/.test(c.url))",
      ),
  };
}

export const text = (id) => `document.getElementById('${id}').textContent`;
export const click = (id) => `document.getElementById('${id}').click()`;
export const signedOut =
  "!document.getElementById('start').hidden && document.getElementById('app').hidden";
export const registered = { client_id: "client" };
export const granted = {
  access_token: "access-secret",
  refresh_token: "renewal-secret",
  expires_in: 3600,
  token_type: "bearer",
};

// The parts of a Google Maps page the readers use. A click on a result opens the
// listing beside the results, whose own heading comes first.
export const mapsListing = ({
  name,
  website,
  phone,
}) => `<div role="main" aria-label="${name}"><h1>${name}</h1>
${website ? `<a data-item-id="authority" href="${website}">Website</a>` : ""}
${phone ? `<button data-item-id="phone:tel:${phone}">Call</button>` : ""}
<button data-item-id="oloc">Plus code</button></div>`;
export const mapsResults = (places) =>
  `<div role="main"><h1>Results</h1><div role="feed">${places
    .map(
      ({ id, name }) =>
        `<div role="article"><a aria-label="${name}" href="https://www.google.com/maps/place/x/data=!4m7!3m6!1s${id}">${name}</a></div>`,
    )
    .join("")}</div></div>`;

// Opens a tab that shows `html` at `url` without using the network.
export async function servePage(chrome, url, html) {
  const { targetId } = await chrome.cdp("Target.createTarget", {
    url: "about:blank",
  });
  const tab = await chrome.attach(targetId);
  chrome.on(({ method, params, sessionId }) => {
    if (method !== "Fetch.requestPaused" || sessionId !== tab.sessionId) return;
    const found = params.resourceType === "Document";
    void chrome.cdp(
      "Fetch.fulfillRequest",
      {
        requestId: params.requestId,
        responseCode: found ? 200 : 404,
        responseHeaders: [
          { name: "content-type", value: "text/html; charset=utf-8" },
        ],
        body: Buffer.from(found ? html : "").toString("base64"),
      },
      sessionId,
    );
  });
  await chrome.cdp("Fetch.enable", {}, tab.sessionId);
  await chrome.cdp("Page.navigate", { url }, tab.sessionId);
  await tab.until(
    `location.href === ${JSON.stringify(new URL(url).href)} && document.readyState === "complete"`,
  );
  return tab;
}

// Answers every Google Maps address in the browser, also in tabs the extension opens.
// The search shows `size` places at first and the next ones when it is scrolled.
// Returns the ids of the places opened, in order.
export async function serveMaps(chrome, places, { size = 7 } = {}) {
  const opened = [];
  const search = `<!doctype html><title>Search</title>${mapsResults(places)}<script>
    const cards = [...document.querySelectorAll("[role=article]")], feed = document.querySelector("[role=feed]");
    feed.style = "height:200px;overflow:auto";
    for (const card of cards) card.style.height = "80px";
    let shown = ${size};
    const show = () => feed.replaceChildren(...cards.slice(0, shown));
    feed.onscroll = () => { if (feed.scrollTop && shown < cards.length) setTimeout(() => { shown += ${size}; show(); }, 50); };
    show();
  </script>`;
  chrome.on(({ method, params, sessionId }) => {
    if (method !== "Fetch.requestPaused" || sessionId) return;
    const id = /!1s(0x\w+:0x\w+)/.exec(
      decodeURIComponent(params.request.url),
    )?.[1];
    if (id) opened.push(id);
    const place = places.find((place) => place.id === id);
    const html = id
      ? "<!doctype html>" + (place && !place.broken ? mapsListing(place) : "")
      : search;
    void chrome.cdp("Fetch.fulfillRequest", {
      requestId: params.requestId,
      responseCode: 200,
      responseHeaders: [
        { name: "content-type", value: "text/html; charset=utf-8" },
      ],
      body: Buffer.from(html).toString("base64"),
    });
  });
  await chrome.cdp("Fetch.enable", {
    patterns: [
      { urlPattern: "https://www.google.com/maps/*", resourceType: "Document" },
    ],
  });
  return opened;
}
