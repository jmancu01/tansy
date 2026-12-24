// Layout shift check.  pnpm build && node tests/shifts.mjs
// Loads representative screens with storage, messaging and fetch slowed down (that is what "slow" means for an extension),
// at narrow and wide widths, and reports everything that moved after it was first on screen.
//   EXT=dir     check another copy of the extension
//   VIDEO=dir   also record one mp4 per scenario, moved things outlined in red (needs ffmpeg)
//   ONLY=text   run the scenarios whose name contains it
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTool } from '../extension/parse.js';
import { launch, sleep } from './chrome.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extension = path.resolve(process.env.EXT || path.join(root, 'build/chrome'));
const video = process.env.VIDEO && path.resolve(process.env.VIDEO);
const only = process.env.ONLY || '';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-shift-'));
if (video) fs.mkdirSync(video, { recursive: true });

const site = http.createServer((req, res) => {
  res.setHeader('content-type', 'text/html');
  res.end(`<!doctype html><title>Test shop</title><body style="font:16px system-ui;padding:30px;height:2000px"><h1>Test shop</h1><p id="price">Price: 250 dollars</p><div id="ad">BUY NOW ad</div></body>`);
});
await new Promise(r => site.listen(0, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${site.address().port}/`;
const chrome = await launch(extension, {
  claude: path.join(root, 'tests/fake-agent.mjs'),
  codex: path.join(root, 'tests/fake-codex.mjs'),
  env: { ...process.env, TANSY_ACCOUNTS: path.join(work, 'accounts') }
});
const base = `chrome-extension://${chrome.extensionId}`;

// Runs in the page before its own scripts: slows the async APIs and writes down whatever moves.
function watch(delay) {
  if (location.protocol === 'chrome-extension:') {
    const slow = (object, name) => {
      const real = object?.[name];
      if (real) object[name] = async (...args) => { await new Promise(r => setTimeout(r, delay)); return real.apply(object, args); };
    };
    slow(window, 'fetch');
    if (globalThis.chrome?.storage) {
      slow(chrome.storage.local, 'get'); slow(chrome.storage.session, 'get');
      slow(chrome.runtime, 'sendMessage'); slow(chrome.tabs, 'query');
    }
  }
  const moves = window.__moves = [];
  const WATCH = 'h1,h2,p,button,textarea,select,input,form,li,pre,.turn,.box,.panel-card,.steps,.tools,.say,.step,.tool,.ask,.sig,.fine,.hint,.greet,.empty,.tool-card,[data-ui],[data-part],[data-tool-block]';
  const name = el => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + [...el.classList].slice(0, 2).map(c => '.' + c).join('') +
    [...el.attributes].filter(a => a.name.startsWith('data-')).slice(0, 2).map(a => `[${a.name}]`).join('');
  // Where layout put it: transforms (entrances, presses) don't count, scrolling and resizing do.
  const place = el => {
    let x = 0, y = 0;
    for (let n = el; n; n = n.offsetParent) { x += n.offsetLeft; y += n.offsetTop; }
    for (let n = el.parentNode; n; n = n.parentNode || n.host) if (n.nodeType === 1) { x -= n.scrollLeft; y -= n.scrollTop; }
    return { x, y, w: el.offsetWidth, h: el.offsetHeight };
  };
  const all = (node, out) => {
    for (const el of node.querySelectorAll('*')) {
      if (el.matches(WATCH)) out.push(el);
      if (el.shadowRoot) all(el.shadowRoot, out);
    }
    return out;
  };
  const seen = new WeakMap();
  const flash = (r) => {
    const box = document.createElement('div');
    box.className = '__flash';
    box.style.cssText = `position:fixed;left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px;outline:2px solid #ff2d2d;background:rgb(255 45 45/.14);pointer-events:none;z-index:2147483647`;
    document.documentElement.append(box);
    setTimeout(() => box.remove(), 600);
  };
  const tick = () => {
    if (document.body) {
      const moved = [];
      for (const el of all(document, [])) {
        if (!el.offsetWidth || !el.offsetHeight || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) { seen.delete(el); continue; }
        const now = place(el), was = seen.get(el);
        seen.set(el, now);
        // Position, or the size of something whose size should be settled.
        if (was && (Math.abs(now.x - was.x) > 1 || Math.abs(now.y - was.y) > 1 || (Math.abs(now.w - was.w) > 1 && el.tagName === 'BUTTON'))) moved.push({ el: name(el), was, now });
      }
      if (moved.length) {
        moves.push({ t: Math.round(performance.now()), count: moved.length, first: moved.slice(0, 4) });
        if (window.__outline) moved.slice(0, 12).forEach(m => flash(m.now));
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

const DELAY = 350;
async function tabAt(url, [width, height], { mobile = false } = {}) {
  const { targetId } = await chrome.cdp('Target.createTarget', { url: 'about:blank' });
  const tab = await chrome.attach(targetId);
  const s = tab.sessionId;
  await chrome.cdp('Page.enable', {}, s);
  await chrome.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }, s);
  await chrome.cdp('Emulation.setCPUThrottlingRate', { rate: 4 }, s);
  await chrome.cdp('Page.addScriptToEvaluateOnNewDocument', { source: `window.__outline = ${!!video}; (${watch})(${DELAY})` }, s);
  tab.go = async to => { await chrome.cdp('Page.navigate', { url: to }, s); await tab.until(`location.href === ${JSON.stringify(to)} && document.readyState === "complete" && !!window.__moves`); };
  tab.url = url;
  tab.close = () => chrome.cdp('Target.closeTarget', { targetId });
  return tab;
}

let failures = 0;
const results = [];
// `steps` gets the tab. Moves during the load, and during each step, are reported under its label.
async function scenario(label, url, size, steps = async () => {}, options = {}) {
  if (only && !label.includes(only)) return;
  const tab = await tabAt(url, size, options);
  const frames = [];
  let recording = true;
  const recorder = video && (async () => {
    while (recording) {
      const shot = await chrome.cdp('Page.captureScreenshot', { format: 'jpeg', quality: 80 }, tab.sessionId).catch(() => null);
      if (shot) frames.push({ t: Date.now(), data: shot.data });
      await sleep(40);
    }
  })();
  const found = [];
  const collect = async phase => {
    const moves = await tab.ev('window.__moves ? window.__moves.splice(0) : []').catch(() => []);
    for (const m of moves) found.push({ phase, ...m });
  };
  // A step the user takes. Movement in the first 300ms is the interface answering; after that it is a shift.
  const step = async (phase, expression, settle = 1500) => {
    await collect('before ' + phase);
    const at = await tab.ev('performance.now()');
    await tab.ev(expression);
    await sleep(settle);
    const moves = await tab.ev('window.__moves.splice(0)');
    for (const m of moves) if (m.t - at > 300) found.push({ phase, ...m, t: Math.round(m.t - at) });
  };
  try {
    await tab.go(url);
    await sleep(3500);
    await collect('load');
    await steps(tab, step, collect);
    await collect('after');
  } catch (e) { found.push({ phase: 'ERROR ' + e.message.split('\n')[0], t: 0, count: 0, first: [] }); }
  recording = false;
  await recorder;
  await tab.close();
  if (video && frames.length > 1) {
    const dir = fs.mkdtempSync(path.join(work, 'frames-'));
    let list = '';
    frames.forEach((f, i) => {
      const file = path.join(dir, `${i}.jpg`);
      fs.writeFileSync(file, Buffer.from(f.data, 'base64'));
      list += `file '${file}'\nduration ${(((frames[i + 1]?.t ?? f.t + 500) - f.t) / 1000).toFixed(3)}\n`;
    });
    fs.writeFileSync(path.join(dir, 'list.txt'), list);
    spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list.txt'), '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-r', '25', '-pix_fmt', 'yuv420p', path.join(video, label.replace(/[^a-z0-9]+/gi, '-') + '.mp4')], { stdio: 'inherit' });
  }
  results.push({ label, found });
  if (found.length) failures++;
  console.log(found.length ? '  MOVED' : '  still', label);
  for (const f of found.slice(0, 8)) console.log(`        ${f.phase} +${f.t}ms (${f.count}) ` + f.first.slice(0, 3).map(m => `${m.el} ${m.was.x},${m.was.y}→${m.now.x},${m.now.y}${m.was.w !== m.now.w ? ` w${m.was.w}→${m.now.w}` : ''}`).join(' | '));
}

const NARROW = [320, 640], PANEL = [420, 800];
const click = sel => `document.querySelector(${JSON.stringify(sel)}).click()`;
const panelURL = `${base}/sidepanel.html`;
const welcomeURL = `${base}/welcome.html`;
const panels = [['320', NARROW], ['420', PANEL]];
const screens = [['390', [390, 844], true], ['1440', [1440, 900], false]];
try {
  const settings = await chrome.open('chrome://extensions');
  const userScripts = on => settings.ev(`chrome.developerPrivate.updateExtensionConfiguration({ extensionId: '${chrome.extensionId}', userScriptsAccess: ${on} })`);
  const ext = await chrome.open(`${base}/ui/index.html`);
  const send = msg => ext.ev(`chrome.runtime.sendMessage(${JSON.stringify(msg)}).then(r => { if (!r.ok) throw new Error(r.error); return r.result; })`);
  const store = values => ext.ev(`chrome.storage.local.set(${JSON.stringify(values)})`);
  const visible = selector => tab => tab.until(`!!document.querySelector(${JSON.stringify(selector)})?.offsetHeight`);
  const menu = title => `${click('[aria-label="Menu"]')}; ${click('#recents [title="' + title + '"]')}`;

  console.log('Onboarding');
  for (const [w, size, mobile] of screens)
    await scenario(`welcome start ${w}`, welcomeURL, size, visible('[data-apps]'), { mobile });
  for (const [w, size, mobile] of screens)
    await scenario(`welcome connect ${w}`, welcomeURL + "#connect", size, async (tab, step) => {
      await visible('[data-continue]')(tab);
      await step('pick Codex', click('[data-agent=codex]'));
      await visible('[data-agent=codex][aria-checked=true]')(tab);
      await visible('[data-continue]')(tab);
    }, { mobile });
  await store({ settings: { native: true, provider: 'claude-code', account: 'claude' } });
  await userScripts(false);
  for (const [w, size, mobile] of screens)
    await scenario(`welcome allow ${w}`, welcomeURL, size, visible('[data-settings]'), { mobile });
  await scenario('panel with the switch off 320', panelURL, NARROW, visible('[role=note]'));
  await userScripts(true);
  for (const [w, size, mobile] of screens)
    await scenario(`welcome done ${w}`, welcomeURL, size, visible('[data-try]'), { mobile });

  console.log('Panel');
  for (const [w, size] of panels) {
    await scenario(`new chat ${w}`, panelURL, size, visible('[aria-label="Message"]'));
    await scenario(`settings ${w}`, panelURL, size, async (tab, step) => {
      await step('open Settings', menu('Settings'));
      await visible('[title="Back to chat"]')(tab);
      await step('open Add account', `[...document.querySelectorAll('button')].find(b => b.textContent.includes('Add account')).click()`);
      await visible('.choices')(tab);
    });
    await scenario(`templates ${w}`, panelURL, size, async (tab, step) => {
      await step('open Apps', menu('Apps'));
      await visible('#library [data-template]')(tab);
    });
  }

  const template = file => fs.readFileSync(path.join(extension, 'templates', file), 'utf8');
  const toolId = 'custom-colors';
  await send({ type: 'save', id: toolId, html: template('color-picker.html') });
  await store({ chats: [{
    id: 'c1', mode: 'tool', provider: 'claude', title: 'Pick colors', updatedAt: Date.now(), toolId,
    messages: [{ role: 'user', text: 'Pick a color from the page.' },
      { role: 'assistant', parts: [{ kind: 'text', text: 'Here is a color picker.' }], toolId }]
  }] });
  for (const [w, size] of panels)
    await scenario(`reopen a chat with a tool ${w}`, panelURL, size, visible('[data-tool-block]'));
  await store({ chats: [] });
  await send({ type: 'remove', id: toolId });

  // Long names, a full library and the confirmation step before deleting a tool.
  const long = 'Convert every price on this page into euros and keep the last five colours too';
  const tool = (name, surface) => `<!-- tansy ${JSON.stringify({ name, description: long + '. ' + long, surface, matches: ['https://a-very-long-subdomain.example-shopping-site.co.uk/*'] })} -->\n<b>x</b>\n<script></script>`;
  for (let i = 0; i < 25; i++) await send({ type: 'save', id: `many-${i}`, html: tool(i % 3 ? `${long} ${i}` : `Tool ${i}`, i % 4 === 1 ? 'panel' : 'page') });
  for (const [w, size] of panels) {
    await scenario(`tools many ${w}`, panelURL, size, async (tab, step) => {
      await step('open Apps', menu('Apps'));
      await step('open a row menu', click('#library .ib[data-menu]'));
      await step('delete once', click('#toolMenu [data-delete]'));
      await visible('#toolMenu [data-sure]')(tab);
    });
  }
  for (let i = 0; i < 25; i++) await send({ type: 'remove', id: `many-${i}` });

  console.log('Tools on a page');
  const cards = [];
  for (const file of JSON.parse(template('index.json'))) {
    const id = 'template:' + file;
    const html = template(file), meta = parseTool(html);
    if (meta.surface !== 'page') continue;
    if (meta.ui && meta.matches.includes('<all_urls>')) cards.push(id);
    await send({ type: 'save', id, html, source: 'template' });
    const r = await send({ type: 'run', id });
    if (r.needsApproval) { await send({ type: 'approve', id, capabilities: r.needsApproval, updatedAt: r.updatedAt }); await send({ type: 'run', id }); }
  }
  await scenario('page with all page templates running', SITE, [1200, 800], async (tab) => {
    for (const id of cards) await tab.until(`!!document.querySelector('#tansy-dock')?.shadowRoot.querySelector('[data-tool="${id}"]')`);
  });

  console.log(`\n${failures ? failures + ' scenarios moved' : 'Nothing moved'}.${video ? ' Videos in ' + video : ''}`);
  if (process.env.REPORT) fs.writeFileSync(process.env.REPORT, JSON.stringify(results, null, 1));
} finally {
  await chrome.close();
  site.close();
  fs.rmSync(work, { recursive: true, force: true });
}
process.exit(failures ? 1 : 0);
