// Design system test.  pnpm build && node tests/ui.mjs
// Checks the registry, templates and stylesheet as text, then uses every gesture with a real pointer in Chrome.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './chrome.mjs';
import { PARTS, uiGuide } from '../extension/ui/registry.js';
import { checkUI } from '../extension/ui/check.js';
import { ERRORS } from '../extension/errors.js';
import { parseTool } from '../extension/parse.js';
import { firstAsk, WELCOME } from '../extension/sites.js';
import { HOST_VERSION } from '../extension/host-version.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), ui = path.join(root, 'extension/ui');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const shots = process.env.SHOTS || fs.mkdtempSync(path.join(os.tmpdir(), 'ui-shots-'));
let failed = 0;
const check = async (name, fn) => { try { await fn(); console.log('  ok  ', name); } catch (e) { failed++; console.log('  FAIL', name, '—', e.message.split('\n')[0]); } };
const expect = (value, message) => { if (!value) throw new Error(message); };
const same = (a, b, what = '') => expect(JSON.stringify(a) === JSON.stringify(b), `${what} got ${JSON.stringify(a)}, wanted ${JSON.stringify(b)}`);

console.log('Source');
vm.runInThisContext(read('extension/ui/ui.js'));
const css = read('extension/ui/ui.css'), icons = __ui.icons;
await check('every example follows the rules', () => { for (const p of PARTS) same(checkUI(p.example, icons), [], p.name); });
await check('every template follows the rules', () => { for (const f of JSON.parse(read('extension/templates/index.json'))) { const html = read('extension/templates/' + f); parseTool(html); same(checkUI(html, icons), [], f); } });
await check('every part in the list has styles, and every styled part is in the list', () => {
  const styled = new Set([...css.matchAll(/data-ui=([\w-]+)/g)].map(m => m[1])), listed = new Set(PARTS.filter(p => !p.tag && !p.attr && !p.js).map(p => p.name));
  same([...listed].filter(n => !styled.has(n) && !css.includes(`[data-part=${n}]`)), [], 'no styles:');
  same([...styled].filter(n => !listed.has(n)), [], 'not listed:');
});
await check('tokens in ui.css and DESIGN.md match', () => {
  const block = css.slice(css.indexOf(':where(.ui) {'), css.indexOf('.ui[data-mode=dark]'));
  const defined = [...new Set([...block.matchAll(/(--[a-z][\w-]*):/g)].map(m => m[1]))].sort(), written = [...new Set([...read('DESIGN.md').matchAll(/^- `(--[\w-]+)`/gm)].map(m => m[1]))].sort();
  same(written.filter(t => !defined.includes(t)), [], 'only in DESIGN.md:'); same(defined.filter(t => !written.includes(t)), [], 'only in ui.css:');
});
await check('parts use tokens, not fixed colours', () => {
  const parts = css.slice(css.indexOf('@layer ui.parts {')).replace(/url\([^)]*\)/g, '');
  const raw = parts.split('\n').filter(l => /#[\da-f]{3,6}\b/i.test(l) && !/toast|tip\]|thumb|switch|color-mix|::-webkit-slider/.test(l));
  same(raw.map(l => l.trim().slice(0, 80)), []);
});
await check('mistakes are caught', () => same(checkUI('<style>.a{color:#333;--r-l:4px}.b:is(#add){color:var(--ink)}</style><div data-ui="buton"><button data-icon="nope"></button><input onclick="x()"></div>', icons).map(f => f.rule), ['unknown-part', 'unknown-icon', 'no-label', 'inline-handler', 'no-label', 'raw-color', 'own-look']));
await check('the runtime and the instructions share one list of errors', () => { const list = /const ERRORS = (\{[\s\S]*?\n  \});/.exec(read('extension/sdk.js'))[1]; same(vm.runInNewContext(`(${list})`), ERRORS); });
await check('what an app says to a person is checked too', () => {
  const rules = (script, { css = '', ...meta } = {}) => checkUI(`<!-- tansy ${JSON.stringify({ name: 'A', surface: 'page', ...meta })} -->\n<style>${css}</style><p>Hi</p><script>${script}</script>`, icons).map(f => f.rule);
  const call = `tk.integration('notes').call('list')`;
  same(rules(`try { await ${call} } catch (e) { p.textContent = 'Failed: ' + e.message }`), ['raw-error'], 'shown:');
  same(rules(`const text = e => String(e?.message || e); await ${call}`), ['raw-error'], 'through a helper:');
  same(rules(`try { await ${call} } catch (e) { p.textContent = tk.why(e) }`), [], 'in words:');
  same(rules(`try { await ${call} } catch (e) { p.textContent = errors[e.message] || errors.OTHER }`), [], 'own sentences:');
  same(rules(`try { await ${call} } catch (e) { if (e.message === 'OFFLINE') wait(); tk.log('error', e.message); }`), [], 'compared or logged:');
  same(rules(`p.textContent = new Date().toLocaleDateString(undefined, { dateStyle: 'medium' })`), ['no-language'], 'date:');
  same(rules(`p.textContent = new Date().toLocaleDateString('en', { dateStyle: 'medium' })`), [], 'date in a language:');
  const spanish = `try { d.toLocaleDateString('es'); await ${call} } catch (e) { p.textContent = tk.why(e) }`;
  same(rules(spanish), ['error-language'], 'English errors in Spanish:'); same(rules(spanish, { errors: { OTHER: 'Algo falló.' } }), ['error-language'], 'some missing:'); same(rules(spanish, { errors: ERRORS }), [], 'all there:');
  const css = '.out{max-height:50vh;overflow-y:auto}';
  same(rules('', { css }), ['own-scroll'], 'card:'); same(rules('', { css, surface: 'panel' }), [], 'panel:');
});
await check('any accent stays readable', () => {
  for (const c of ['#ffe14d', '#ffffff', '#000000', '#808080', '#ff0000', '#00ff88', '#1a1aff']) {
    for (const [surface, toward] of [['#ffffff', 0], ['#171717', 255]]) { const [fill, on] = __ui.readable(c, surface, toward); expect(__ui.contrast(fill, surface) >= 3 && __ui.contrast(fill, on) >= 4.5, `${c} on ${surface}`); }
    const [fill, on] = __ui.readable(c); expect(__ui.contrast(fill, on) >= 4.5, `${c} button`);
  }
});
await check('the chat guide stays short', () => expect(uiGuide(icons).length < 9000, `${uiGuide(icons).length} characters`));

await check('known sites get their own first prompt, and onboarding starts with YouTube', () => {
  same([firstAsk('www.youtube.com'), firstAsk('notyoutube.com'), firstAsk(undefined)], ['Hide YouTube Shorts', 'Hide the ads and sponsored items on this page', 'Hide the ads and sponsored items on this page']);
  same([WELCOME[0].ask, WELCOME[0].url], ['Hide YouTube Shorts', 'https://www.youtube.com/']);
  expect(WELCOME.every(w => !('mode' in w)), 'A suggestion overrides chat access');
});

const chrome = await launch(path.join(root, 'build/chrome'));
console.log('Welcome');
const welcome = await chrome.open(`chrome-extension://${chrome.extensionId}/welcome.html`);
await check('a missing connector offers one setup command to paste, which also saves the installer', async () => {
  await welcome.until(`!!document.querySelector('[data-connect]')`);
  expect(await welcome.ev(`!!document.querySelector('[data-models]')`), 'missing model settings');
  await welcome.ev(`Object.defineProperty(navigator, 'platform', {value:'MacIntel'}); document.querySelector('[data-connect]').click()`);
  await welcome.until(`!!document.querySelector('[data-setup]')`);
  expect(await welcome.ev(`/^sh ~\\/Downloads\\/tansy-connect-[0-9a-f]{8}\\.sh$/.test(document.querySelector('.prompt').textContent)`), 'missing install command');
  const command = agent => welcome.ev(`document.querySelector('#card [data-variant=primary]').dataset.copy`).then(text => {
    const [, prompt] = text.match(new RegExp(`^${agent} '([^']+)'$`)) || [];
    expect(prompt, `not a ${agent} command: ${text.slice(0, 40)}`);
    return prompt;
  });
  const file = await welcome.ev(`document.querySelector('#prompt').textContent.split('/').pop()`);
  expect((await command('claude')).includes(file), 'the setup names another file');
  expect(await welcome.ev(`[...document.querySelectorAll('#card > [data-ui=card] > p')].some(p => p.checkVisibility() && p.textContent.includes('downloads ${file}'))`), 'the download is not announced');
  await welcome.ev(`
    window.saved = [];
    HTMLAnchorElement.prototype.click = function () { saved.push(this.download); };
    document.querySelector('#card [data-variant=primary]').click();
    document.querySelector('[data-copy="#prompt"]').click();
  `);
  same(await welcome.ev('saved'), [file], 'saved installers:');
  await welcome.shot(path.join(shots, 'setup.png'));
  await welcome.ev(`document.querySelector('[data-agent=codex]').click()`);
  await welcome.until(`document.querySelector('#card [data-variant=primary]')?.dataset.copy.startsWith('codex ')`);
  await command('codex');
  await welcome.ev(`document.querySelector('[data-agent=claude]').click()`);
  await welcome.until(`document.querySelector('#card [data-variant=primary]')?.dataset.copy.startsWith('claude ')`);
});
await check('switching agents ignores stale status and handles a signed-out CLI', async () => {
  // Hold a status response until the other CLI has already answered.
  await welcome.ev(`
    window.replies = {};
    chrome.runtime.connectNative = () => {
      let reply;
      return {
        onMessage: { addListener(fn) { reply = fn; } }, onDisconnect: { addListener() {} }, disconnect() {},
        postMessage({ type, provider }) {
          if (type === 'status') replies[provider] = signedIn => reply({ type, provider, signedIn, version: 'test', host: ${HOST_VERSION} });
        }
      };
    };
    document.querySelector('[data-change]').click();
    document.querySelector('[data-connect]').click();
  `);
  await welcome.until('!!replies.claude');
  await welcome.ev(`
    document.querySelector('[data-agent=codex]').click();
    replies.codex(false);
  `);
  await welcome.until(`!!document.querySelector('[data-login]')`);
  await welcome.ev('replies.claude(true)');
  same(await welcome.ev(`document.querySelector('[data-login]')?.textContent`), 'Sign in to Codex');
  await welcome.ev(`document.querySelector('[data-retry]').click(); replies.codex(true);`);
  await welcome.until(`document.querySelector('[data-continue]')?.textContent.includes('Codex')`);
});
await check('a configured API opens the selected example with restricted access only after the panel opens', async () => {
  await welcome.ev(`chrome.storage.local.set({ settings: { provider: 'anthropic', apiProvider: 'anthropic', apiKey: 'test' } })`);
  await welcome.until(`!!document.querySelector('[data-try]')`);
  // Keep the test offline and leave the handoff unconsumed for inspection.
  await welcome.ev(`import(chrome.runtime.getURL('sites.js')).then(({ WELCOME }) => {
    WELCOME[0].url = chrome.runtime.getURL('ui/index.html?handoff');
    chrome.sidePanel.open = async () => { throw new Error('Panel unavailable'); };
    document.querySelector('[data-try]').click();
  })`);
  await welcome.until(`document.querySelector('#error').textContent === 'Panel unavailable'`);
  const pending = () => welcome.ev(`chrome.storage.session.get(['firstPrompt', 'firstMode'])`);
  same(await pending(), {});
  await welcome.ev(`chrome.sidePanel.open = async () => {}; document.querySelector('[data-try]').click()`);
  await welcome.until(`location.search === '?handoff' && document.readyState === 'complete'`);
  same(await pending(), { firstMode: 'tool', firstPrompt: WELCOME[0].ask });
  await welcome.ev(`Promise.all([chrome.storage.local.remove('settings'), chrome.storage.session.remove(['firstPrompt', 'firstMode'])])`);
});
await chrome.cdp('Target.closeTarget', { targetId: welcome.targetId });

const page = await chrome.open(`chrome-extension://${chrome.extensionId}/ui/index.html`);
await page.until(`document.documentElement.dataset.ready === ''`);
const { sessionId } = await chrome.cdp('Target.attachToTarget', { targetId: page.targetId, flatten: true });
const cdp = (m, p) => chrome.cdp(m, p, sessionId);
await cdp('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
await cdp('Page.bringToFront');
const mouse = (type, x, y, more = {}) => cdp('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !more.buttons ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1, ...more });
const box = async (sel, scroll = true) => JSON.parse(await page.ev(`(() => { const e = ${sel.startsWith('(') ? sel : `document.querySelector(${JSON.stringify(sel)})`}; ${scroll ? "e.scrollIntoView({block:'center',behavior:'instant'});" : ''} const r = e.getBoundingClientRect(); return JSON.stringify({ x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 }); })()`));
const press = async sel => { const b = await box(sel); await sleep(50); await mouse('mouseMoved', b.cx, b.cy); await mouse('mousePressed', b.cx, b.cy); await mouse('mouseReleased', b.cx, b.cy); };
// steps: how many moves; pause: hold still before letting go, so only distance counts.
const pull = async (from, dx, dy, { steps = 12, gap = 12, pause = 0, release = true } = {}) => {
  await sleep(50); // let a scroll reach the compositor first
  await mouse('mouseMoved', from.cx, from.cy); await mouse('mousePressed', from.cx, from.cy);
  for (let i = 1; i <= steps; i++) { await mouse('mouseMoved', from.cx + dx * i / steps, from.cy + dy * i / steps, { buttons: 1 }); await sleep(gap); }
  if (pause) await sleep(pause);
  if (release) await mouse('mouseReleased', from.cx + dx, from.cy + dy);
};
const key = async (k, more = {}) => { const code = { Enter: 13, Escape: 27, Tab: 9, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, ' ': 32 }[k] || k.toUpperCase().charCodeAt(0); const p = { key: k, code: k.length === 1 ? (k === ' ' ? 'Space' : 'Key' + k.toUpperCase()) : k, windowsVirtualKeyCode: code, ...more }; await cdp('Input.dispatchKeyEvent', { type: 'keyDown', text: k === 'Enter' ? '\r' : k.length === 1 ? k : undefined, ...p }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...p }); };
const ev = page.ev, until = page.until;
await ev(`window.seen = []; for (const t of ['change', 'reorder', 'remove', 'confirm', 'submit']) document.addEventListener(t, e => seen.push(t)); true`);

console.log('Gestures');
await check('switch: a click toggles it', async () => { await press('#switch input'); same(await ev(`document.querySelector('#switch input').checked`), false); });
await check('switch: can be dragged, and a short drag comes back', async () => {
  const b = await box('#switch input'); await pull(b, 14, 0, { steps: 6, pause: 120 }); same(await ev(`document.querySelector('#switch input').checked`), true, 'drag on:');
  await pull(b, -4, 0, { steps: 4, pause: 120 }); same(await ev(`document.querySelector('#switch input').checked`), true, 'short drag:');
});
await check('segmented: click, arrow keys and sliding the thumb', async () => {
  const value = () => ev(`document.querySelector('#segmented [data-ui=segmented]').value`);
  await press('#segmented button[value=all]'); same(await value(), 'all', 'click:');
  await key('ArrowLeft'); same(await value(), 'site', 'key:');
  const from = await box('#segmented button[value=site]'), to = await box('#segmented button[value=page]'); await pull(from, to.cx - from.cx, 0); same(await value(), 'page', 'slide:');
  await sleep(350); const thumb = await box('#segmented [data-part=thumb]', false), on = await box('#segmented button[value=page]', false); expect(Math.abs(thumb.x - on.x) < 1 && Math.abs(thumb.w - on.w) < 1, 'thumb is not on the choice');
});
await check('stepper: one step per press, repeats while held, stops at the limit', async () => {
  const value = () => ev(`document.querySelector('#stepper input').value`), b = await box('(document.querySelectorAll("#stepper [data-part=step]")[1])');
  await mouse('mousePressed', b.cx, b.cy); await mouse('mouseReleased', b.cx, b.cy); same(await value(), '35');
  await mouse('mousePressed', b.cx, b.cy); await sleep(2200); await mouse('mouseReleased', b.cx, b.cy); same(await value(), '120');
});
await check('slider: follows the pointer, stretches past the end, springs back', async () => {
  const b = await box('#dim'); await pull({ cx: b.x + 10, cy: b.cy }, b.w + 80, 0, { release: false });
  same(await ev(`[document.querySelector('#dim').value, document.querySelector('#dim-value').textContent]`), ['90', '90%']);
  expect(await ev(`/scaleX\\(1\\.0/.test(document.querySelector('#dim').style.transform)`), 'no stretch'); await mouse('mouseReleased', b.x + b.w + 80, b.cy); await until(`document.querySelector('#dim').style.transform === ''`, 1500);
});
const order = `[...document.querySelectorAll('#list [data-ui=item] b')].map(b => b.textContent.split(' ')[0])`;
await check('list: drag a row by its handle', async () => {
  const b = await box('#list [data-part=grip]'); await pull(b, 0, 60, { steps: 15, release: false }); await page.shot(path.join(shots, 'reorder.png')); await sleep(120); await mouse('mouseReleased', b.cx, b.cy + 60);
  await until(`!document.querySelector('#list [data-sorting]')`, 2000); same(await ev(order), ['Show', 'Hide', 'Remind']);
});
await check('list: arrow keys move a row and keep focus', async () => { await ev(`document.querySelectorAll('#list [data-part=grip]')[1].focus()`); await key('ArrowUp'); same(await ev(order), ['Hide', 'Show', 'Remind']); expect(await ev(`document.activeElement.dataset.part === 'grip'`), 'focus lost'); });
await check('list: Escape calls off a drag', async () => { const b = await box('#list [data-part=grip]'); await pull(b, 0, 110, { release: false }); await key('Escape'); await mouse('mouseReleased', b.cx, b.cy + 110); await sleep(500); same(await ev(order), ['Hide', 'Show', 'Remind']); });
await check('list: a small swipe comes back, a flick removes', async () => {
  const b = await box('#list li:last-child b'); await pull(b, -60, 0, { pause: 150 }); await sleep(500); same((await ev(order)).length, 3, 'small:');
  await pull(b, -120, 0, { steps: 5, gap: 8 }); await until(`document.querySelectorAll('#list [data-ui=item]').length === 2`, 2000);
});
await check('hold: a tap does nothing, holding confirms', async () => {
  const b = await box('#hold [data-ui=hold]'), count = () => ev(`seen.filter(t => t === 'confirm').length`);
  await mouse('mousePressed', b.cx, b.cy); await sleep(80); await mouse('mouseReleased', b.cx, b.cy); same(await count(), 0, 'tap:');
  await mouse('mousePressed', b.cx, b.cy); await sleep(1000); await mouse('mouseReleased', b.cx, b.cy); same(await count(), 1, 'hold:');
});

console.log('Overlays');
const shown = sel => `document.querySelector(${JSON.stringify(sel)})?.matches(':popover-open')`;
await check('menu: opens on press, closes outside, and press-drag-release picks', async () => {
  await ev(`document.querySelector('#menu [data-part=list]').addEventListener('click', e => { window.picked = e.target.textContent.trim(); })`);
  await press('#menu [aria-haspopup]'); expect(await ev(shown('#menu [data-part=list]')), 'did not open'); await page.shot(path.join(shots, 'menu.png'));
  const b = await box('#menu [aria-haspopup]', false); await mouse('mousePressed', b.cx - 160, b.cy); await mouse('mouseReleased', b.cx - 160, b.cy); expect(!await ev(shown('#menu [data-part=list]')), 'stayed open');
  await sleep(250); await mouse('mousePressed', b.cx, b.cy); await sleep(150); const item = await box('(document.querySelectorAll("#menu [data-part=list] > button")[1])', false);
  await mouse('mouseMoved', item.cx, item.cy, { buttons: 1 }); await mouse('mouseReleased', item.cx, item.cy); same(await ev('window.picked'), 'Duplicate'); expect(!await ev(shown('#menu [data-part=list]')), 'stayed open after picking');
});
await check('menu: keyboard opens, types ahead, and Escape gives focus back', async () => {
  await ev(`document.querySelector('#menu [aria-haspopup]').focus()`); await key('Enter'); same(await ev('document.activeElement.textContent.trim()'), 'Rename');
  await key('d'); same(await ev('document.activeElement.textContent.trim()'), 'Duplicate'); await key('Escape'); expect(await ev(`document.activeElement.matches('#menu [aria-haspopup]')`) && !await ev(shown('#menu [data-part=list]')), 'focus or close');
});
await check('combobox: search, Enter picks, the real select changes', async () => {
  await press('#combobox [data-part=combo]'); await cdp('Input.insertText', { text: 'peso' }); same(await ev(`document.querySelectorAll('#combobox [role=option]').length`), 4); await page.shot(path.join(shots, 'combobox.png'));
  await key('ArrowDown'); await key('Enter'); same(await ev(`[document.querySelector('#combobox select').value, document.querySelector('#combobox [data-part=combo]').textContent, document.activeElement.dataset.part]`), ['CLP Chilean peso', 'CLP Chilean peso', 'combo']);
  await ev(`document.querySelector('#combobox select').value = 'EUR Euro'`); same(await ev(`document.querySelector('#combobox [data-part=combo]').textContent`), 'EUR Euro', 'set from a script:');
});
await check('popover: opens, focuses inside, Escape closes', async () => { await press('#popover .live button'); expect(await ev(`document.activeElement.id === 'size'`), 'focus'); await key('Escape'); expect(!await ev(shown('#popover [data-part=content]')), 'still open'); });
await check('dialog: opens, Escape closes, focus returns', async () => { await press('#dialog [data-open]'); expect(await ev(`document.querySelector('#rename').open`), 'closed'); await sleep(300); await page.shot(path.join(shots, 'dialog.png')); await key('Escape'); await until(`!document.querySelector('#rename').open`, 1000); expect(await ev(`document.activeElement.matches('#dialog [data-open]')`), 'focus'); });
await check('sheet: a small pull comes back, a long one closes', async () => {
  const open = `document.querySelector('#filters').open`; await press('#sheet [data-open]'); await sleep(550); const b = await box('#filters h2', false);
  await pull(b, 0, 30, { pause: 150 }); await sleep(500); expect(await ev(open), 'closed on a small pull'); await pull(b, 0, -80, { release: false }); const up = await ev(`new DOMMatrix(getComputedStyle(document.querySelector('#filters')).transform).m42`); await page.shot(path.join(shots, 'sheet.png')); await mouse('mouseReleased', b.cx, b.cy - 80); expect(up < 0 && up > -20, `stretch ${up}`);
  await sleep(500); await pull(b, 0, 140, { pause: 150 }); await until(`!${open}`, 1500);
});
await check('sheet: a quick flick closes it', async () => { await sleep(900); await press('#sheet [data-open]'); await sleep(550); await pull(await box('#filters h2', false), 0, 45, { steps: 4, gap: 6 }); await until(`!document.querySelector('#filters').open`, 1500); });
await check('tooltip: waits first, then is instant', async () => {
  await sleep(700); const a = await box('#tip .live button'), b = await box('(document.querySelectorAll("#tip .live button")[1])', false); await sleep(60); await mouse('mouseMoved', a.cx, a.cy); await sleep(200); const tip = `[...document.querySelectorAll('[data-part=tip]')].find(t => t.matches(':popover-open'))?.textContent`;
  expect(!await ev(tip), 'too early'); await sleep(450); same(await ev(tip), 'Save'); await mouse('mouseMoved', b.cx, b.cy); same(await ev(tip), 'Download');
});
const toasts = `document.querySelectorAll('[data-part=toast]:not([data-leave])').length`;
await check('toast: the same message updates, stacks with others, and swipes away', async () => {
  await until(`${toasts} === 0`, 9000); await press('[data-demo=toast]'); await press('[data-demo=toast]'); same(await ev(toasts), 1, 'repeat:'); await press('[data-demo=undo]'); same(await ev(toasts), 2, 'stack:'); await sleep(400); await page.shot(path.join(shots, 'toasts.png'));
  await pull(await box('[data-part=toast]:last-child span', false), 0, 70, { steps: 6 }); await until(`${toasts} === 1`, 1500);
});
await check('confirm() answers true or false', async () => { await ev(`window.answer = null; ui.confirm({ title: 'Sure?' }).then(a => { window.answer = a; }); true`); await key('Escape'); await until('window.answer === false', 1500); await ev(`ui.confirm({ title: 'Sure?' }).then(a => { window.answer = a; }); true`); await key('Enter'); await until('window.answer === true', 1500); });

console.log('Forms and chat');
await check('form: says what is wrong, next to the field, and clears it', async () => {
  await press('#field button[data-variant=primary]'); same(await ev(`[document.querySelector('#field [data-part=error]').textContent, document.activeElement.type]`), ['Enter a full address, starting with https://', 'url']); await page.shot(path.join(shots, 'error.png'));
  await cdp('Input.insertText', { text: 'https://a.com' }); expect(await ev(`document.querySelector('#field [data-part=error]').hidden`), 'error stayed');
});
await check('busy: one press, same width', async () => { const w = (await box('[data-demo=busy]')).w; await press('[data-demo=busy]'); await press('[data-demo=busy]'); same((await box('[data-demo=busy]')).w, w); await until(`!document.querySelector('[data-demo=busy]').hasAttribute('data-loading')`, 3000); });
await check('ask: empty cannot send, Enter sends, Shift+Enter does not', async () => { await press('#ask textarea'); expect(await ev(`document.querySelector('#ask form button').disabled`), 'enabled while empty'); await cdp('Input.insertText', { text: 'hi' }); const n = await ev(`seen.filter(t => t === 'submit').length`); await key('Enter', { modifiers: 8 }); same(await ev(`seen.filter(t => t === 'submit').length`), n); await key('Enter'); same(await ev(`seen.filter(t => t === 'submit').length`), n + 1); });
await check('parts added later by a tool work', async () => { await ev(`(() => { const d = document.createElement('div'); d.id = 'late'; d.innerHTML = '<button data-icon="x" aria-label="Close"></button><div data-ui="segmented"><button value="a">A</button><button value="b">B</button></div>'; document.querySelector('#together').append(d); })()`); await sleep(50); await press('#late button[value=b]'); same(await ev(`[document.querySelector('#late [data-ui=segmented]').value, !!document.querySelector('#late svg')]`), ['b', true]); });
await check('chat block: preview shows, Customize changes the theme in the tool file', async () => {
  const inner = s => `(document.querySelector('.chats > .chat:last-child [data-tool-block]').shadowRoot.querySelector('${s}'))`;
  await until(`[...document.querySelectorAll('[data-tool-block]')].length === 2 && [...document.querySelectorAll('[data-tool-block]')].every(b => b.shadowRoot.querySelector('iframe').offsetHeight > 150)`, 4000); await press(inner('[data-act=customize]')); await sleep(350); await press(inner('[data-color="#b4235a"]')); await press(inner('button[value=square]')); same(JSON.parse(await ev(`JSON.stringify(/"theme":({.*?})/.exec(document.querySelector('.chats > .chat:last-child [data-tool-block]').html())?.[1] || null)`)), '{"accent":"#b4235a","radius":"square"}'); await sleep(400); await page.shot(path.join(shots, 'block.png'));
  const r = JSON.parse(await ev(`(async () => { const { withTheme, themeOf } = await import('./block.js'); const a = await fetch('../templates/currency.html').then(r => r.text()); const b = withTheme(a, { accent: '#B4235A', radius: 'square', evil: 'x' }); return JSON.stringify([themeOf(b), b.split('-->')[1] === a.split('-->')[1], withTheme(b, {}).length === a.length]); })()`)); same(r, [{ accent: '#b4235a', radius: 'square' }, true, true]);
});
await check('every control has a name', async () => same(await ev(`[...document.querySelectorAll('button, input, select:not([data-ui=combobox]), textarea')].filter(e => !e.textContent.trim() && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby') && !e.labels?.length && !e.placeholder).map(e => e.outerHTML.slice(0, 90))`), []));

console.log('Inside real tools');
const site = http.createServer((_, res) => { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>Shop</title><style>button { background: red !important; font-size: 40px }</style><body style="height:3000px"><h1>Shop</h1><button>Buy</button>'); });
await new Promise(r => site.listen(0, '127.0.0.1', r));
const shop = await chrome.open(`http://127.0.0.1:${site.address().port}/`);
const send = m => page.ev(`chrome.runtime.sendMessage(${JSON.stringify(m)}).then(r => { if (!r.ok) throw new Error(r.error); return r.result; })`);
const install = async (id, meta, markup, code = '') => { await send({ type: 'save', id, html: `<!-- tansy ${JSON.stringify({ surface: 'page', ...meta })} -->\n${markup}\n<script>${code}</script>` }); return send({ type: 'run', id }); };
const inCard = (id, expr) => `(() => { const c = document.getElementById('tansy-dock')?.shadowRoot.querySelector('[data-tool="${id}"]')?.shadowRoot; return c && (${expr}); })()`;
await check('a tool on a web page gets the parts, its theme, and none of the page\'s styles', async () => {
  await install('u-page', { name: 'Parts', theme: { accent: '#0e7a43', radius: 'square' } }, '<div data-ui="stack"><div data-ui="segmented"><button value="a">A</button><button value="b">B</button></div><select data-ui="combobox" aria-label="City"><option>Rome</option><option>Oslo</option></select><button data-ui="button" data-variant="primary" id="go">Go</button></div>',
    `root.querySelector('[data-ui=segmented]').addEventListener('change', e => { root.querySelector('#go').textContent = e.target.value; }); root.querySelector('#go').addEventListener('click', async () => { tk.toast(await tk.confirm({ title: 'Sure?' }) ? 'Yes' : 'No'); });`);
  await shop.until(inCard('u-page', `getComputedStyle(c.querySelector('#go')).backgroundColor === 'rgb(14, 122, 67)' && getComputedStyle(c.querySelector('#go')).borderRadius === '6px'`));
});
const dock = expr => `(() => { const d = document.getElementById('tansy-dock')?.shadowRoot, open = d?.querySelector('.open'), menu = d?.querySelector('.menu'); return !!d && (${expr}); })()`;
const cardOpen = id => inCard(id, `!c.querySelector('.tool-card').hidden`), cardClosed = id => inCard(id, `c.querySelector('.tool-card').hidden`);
await check('a card waits closed behind one button, and opens where the person left it open', async () => {
  // It was started with this page in front, so it opened here. Anywhere else it waits.
  await shop.until(cardOpen('u-page')); await shop.ev(inCard('u-page', `(c.querySelector('[data-a=close]').click(), true)`)); await shop.until(cardClosed('u-page')); await shop.until(dock(`!open.hidden && open.getAttribute('aria-label') === 'Open Parts'`)); await shop.shot(path.join(shots, 'dock-closed.png'));
  await shop.ev(dock(`(open.click(), true)`)); await shop.until(cardOpen('u-page')); expect(await shop.ev(dock(`open.hidden`)), 'the button stays with nothing to open');
  await shop.ev("location.reload(), true"); await sleep(300); await shop.until(cardOpen('u-page'));
  await shop.ev(inCard('u-page', `(c.querySelector('[data-a=close]').click(), true)`)); await shop.until(cardClosed('u-page'));
  expect((await send({ type: 'status' })).running['u-page'], 'closing the card stopped the app');
  await shop.ev("location.reload(), true"); await sleep(300); await shop.until(cardClosed('u-page'));
});
await check('several apps share the button, and one with nothing to offer here is not in it', async () => {
  await install('u-two', { name: 'Second' }, '<p>Two</p>'); await install('u-none', { name: 'Elsewhere' }, '<p>None</p>', 'tk.available(false)');
  await shop.until(cardOpen('u-two')); expect(await shop.ev(cardClosed('u-none')), 'an app with nothing to offer opened'); await shop.ev(inCard('u-two', `(c.querySelector('[data-a=close]').click(), true)`));
  await shop.until(dock(`menu.children.length === 3 && [...menu.children].filter(b => !b.hidden).length === 2`));
  await shop.ev(dock(`(open.click(), true)`)); await shop.until(dock(`!menu.hidden && open.getAttribute('aria-expanded') === 'true'`)); await sleep(100); await shop.shot(path.join(shots, 'dock-menu.png'));
  await shop.ev(dock(`(menu.querySelector('[data-item=u-two]').click(), true)`)); await shop.until(cardOpen('u-two')); expect(await shop.ev(dock(`menu.hidden && !open.hidden`)), 'the menu stays open'); await shop.shot(path.join(shots, 'dock-open.png'));
  for (const id of ['u-two', 'u-none']) await send({ type: 'stop', id }); await shop.until(dock(`menu.children.length === 1`));
  await shop.ev(dock(`(open.click(), true)`)); await shop.until(cardOpen('u-page'));
});
await check('a failed call is told in words, and an answer that found nothing is asked again', async () => {
  await install('u-say', { name: 'Say', capabilities: [] }, '<p></p>', `
    const out = [tk.why(new Error('ACCESS_DENIED')), tk.why(new Error('SOME_CODE')), tk.why(new TypeError("Cannot read properties of null (reading 'x')")), tk.why(new Error('Request declined.'))];
    let asked = 0; const ask = (key, answer, options) => tk.cached(key, async () => { asked++; return answer; }, options);
    const found = { keep: r => r.status === 'found' }; let named = 0;
    // How often each answer is asked for when it comes twice: 1 is kept, 2 is not.
    const times = async (answer, options) => { asked = 0; const key = named++; await ask(key, answer, options); await ask(key, answer, options); return asked; };
    for (const answer of [null, '', [], { status: 'denied' }, { status: 'limited' }, { status: 'none' }, { error: 'x' }, { status: 'unfinished', meetings: [1] }, { status: 'found', meetings: [1] }, [1], 'text', 7]) out.push([await times(answer), await times(answer, typeof answer === 'object' && !Array.isArray(answer) ? found : undefined)].join());
    out.push(await times({ status: 'found', meetings: [] }, found), await times([1], { keep: () => false }), await times({ status: 'found' }, { keep: async () => false }));
    await tk.cached('c', async () => { throw new Error('OFFLINE'); }).catch(e => out.push(e.message)); out.push(await tk.cached('c', async () => 'back'));
    root.querySelector('p').textContent = JSON.stringify(out);`);
  await shop.until(inCard('u-say', `c.querySelector('p').textContent.startsWith('[')`));
  same(JSON.parse(await shop.ev(inCard('u-say', `c.querySelector('p').textContent`))), ['Your account does not have access to this.', 'Something went wrong. Try again.', 'Something went wrong. Try again.', 'You declined this request.',
    ...Array(8).fill('2,2'), '2,1', '1,1', '1,1', '1,1', 2, 2, 2, 'OFFLINE', 'back']);
  await send({ type: 'remove', id: 'u-say' });
});
await check('an app in another language gets its errors in that language, also when it cannot start', async () => {
  const errors = Object.fromEntries(Object.keys(ERRORS).map(code => [code, `Frase ${code}`]));
  await install('u-es', { name: 'Hola', errors }, '<p></p>', `
    const said = [new Error('ACCESS_DENIED'), new Error('SOME_CODE'), new Error('Request declined.'), new Error('No hay datos')].map(tk.why);
    await tk.ai('x').catch(e => said.push(tk.why(e))); root.querySelector('p').textContent = JSON.stringify(said); throw new Error('OFFLINE');`);
  await shop.until(inCard('u-es', `!!c.querySelector('[data-ui=note]')`));
  same(JSON.parse(await shop.ev(inCard('u-es', `c.querySelector('p').textContent`))), ['Frase ACCESS_DENIED', 'Frase OTHER', 'Frase DECLINED', 'No hay datos.', 'Frase OTHER']);
  same(await shop.ev(inCard('u-es', `c.querySelector('[data-ui=note]').textContent.trim()`)), 'Frase START Frase OFFLINE');
  await send({ type: 'remove', id: 'u-es' });
});
const s2 = (await chrome.cdp('Target.attachToTarget', { targetId: shop.targetId, flatten: true })).sessionId;
const tap = async (id, sel) => { await chrome.cdp('Page.bringToFront', {}, s2); const r = JSON.parse(await shop.ev(inCard(id, `JSON.stringify((({ x, y, width, height }) => ({ x: x + width / 2, y: y + height / 2 }))(c.querySelector('${sel}').getBoundingClientRect()))`))); for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await chrome.cdp('Input.dispatchMouseEvent', { type, ...r, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 }, s2); };
await check('its script can read a part, and menus open above the page', async () => {
  await tap('u-page', 'button[value=b]'); await shop.until(inCard('u-page', `c.querySelector('#go').textContent === 'b'`), 2000);
  await tap('u-page', '[data-part=combo]'); await shop.until(inCard('u-page', `c.querySelector('[data-part=choices]').matches(':popover-open')`), 2000); await sleep(250); await shop.shot(path.join(shots, 'tool-on-page.png')); await tap('u-page', '[role=option]:last-child'); await shop.until(inCard('u-page', `c.querySelector('[data-part=combo]').textContent === 'Oslo'`), 2000);
});
await check('tk.confirm and tk.toast work in a tool', async () => { await tap('u-page', '#go'); await shop.until(inCard('u-page', `c.querySelector('dialog')?.open`), 2000); await sleep(250); await tap('u-page', 'dialog [data-close=yes]'); await shop.until(inCard('u-page', `c.querySelector('[data-part=toast] span')?.textContent === 'Yes'`), 3000); });
await check('a tool with no card can still show a toast, and leaves nothing behind', async () => {
  await install('u-bare', { name: 'Bare', ui: false }, '', `tk.toast('Hello');`); const found = `[...document.documentElement.children].some(e => e.shadowRoot?.querySelector('[data-part=toast]'))`; await shop.until(found, 3000); await send({ type: 'stop', id: 'u-bare' }); await shop.until(`!(${found})`, 3000);
});
await check('chat: a tool shows as a block, and restyling it saves into the tool', async () => {
  const html = read('extension/templates/color-picker.html'); await send({ type: 'save', id: 'u-chat', html });
  const chat = {
    id: 'c1', title: 'Colours', mode: 'tool', provider: 'claude', toolId: 'u-chat', updatedAt: Date.now(),
    messages: [{ role: 'user', text: 'Grab colours from this page' },
      { role: 'assistant', parts: [{ kind: 'text', text: 'Here is a colour picker.' }], toolId: 'u-chat' }]
  };
  await page.ev(`chrome.storage.local.set({ chats: [${JSON.stringify(chat)}] })`);
  const host = await chrome.open(`chrome-extension://${chrome.extensionId}/sidepanel.html`);
  await host.until(`!!document.querySelector('[data-tool-block]')`);
  const b = `document.querySelector('[data-tool-block]').shadowRoot`; const id = (await chrome.cdp('Target.attachToTarget', { targetId: host.targetId, flatten: true })).sessionId; await chrome.cdp('Emulation.setDeviceMetricsOverride', { width: 400, height: 860, deviceScaleFactor: 2, mobile: false }, id); await chrome.cdp('Page.bringToFront', {}, id); await host.until(`${b}.querySelector('iframe').offsetHeight > 150`, 6000);
  await host.ev(`${b}.querySelector('[data-act=customize]').click(); ${b}.querySelector('[data-color="#c2410c"]').click(); true`);
  await host.until(`chrome.storage.local.get('appCatalog').then(s => s.appCatalog.apps.find(a => a.kind === 'html' && a.id === 'u-chat')?.html.includes('"theme":{"accent":"#c2410c"}'))`, 3000); await sleep(500); expect(await host.ev(`${b}.querySelector('[data-part=tune]').open`), 'Customize closed when it saved'); await host.ev(`document.querySelector('.log').scrollTop = 1e9`); await sleep(300); await host.shot(path.join(shots, 'chat.png'));
  await host.ev(`${b}.querySelector('[data-part=tune] [data-close]').click(); ${b}.querySelector('[data-act=code]').click(); true`);
  expect(await host.ev(`${b}.querySelector('dialog[open] pre').textContent.includes('#c2410c')`), 'code did not reflect the chosen theme');
  await host.ev(`${b}.querySelector('dialog[open] [data-close]').click(); ${b}.querySelector('[data-act=customize]').click(); true`);
  // A debounced color change cannot resurrect a tool deleted in another view.
  await host.ev(`${b}.querySelector('[data-color="#b4235a"]').click()`);
  await send({ type: 'remove', id: 'u-chat' });
  await host.until(`!document.querySelector('[data-tool-block]')`);
  await sleep(350);
  expect(await host.ev(`chrome.storage.local.get('appCatalog').then(s => !s.appCatalog.apps.some(a => a.kind === 'html' && a.id === 'u-chat'))`), 'a stale theme save restored a deleted tool');
});
site.close();

await chrome.close();
console.log(`\n${failed ? failed + ' FAILED' : 'All passed'}. Screenshots in ${shots}`);
process.exit(failed ? 1 : 0);
