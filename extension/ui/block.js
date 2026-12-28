// The block a chat reply ships: the component itself, ready to look at, restyle and run.
//   log.append(toolBlock({ html, onRun, onStop, onTheme }))
// Lives in a shadow root, so the chat around it and the block can't restyle each other. Needs ui.js loaded first.
import { everywhere, parseTool, previewable } from '../parse.js';
export { previewable };
import { highlight } from './code.js';

const sheets = await Promise.all(['ui.css', 'block.css'].map(async f => new CSSStyleSheet().replace(await (await fetch(new URL(f, import.meta.url))).text())));

const HEADER = /<!--\s*(?:tansy|toolsmith)\s*(\{[\s\S]*?\})\s*-->/;
// The theme lives in the tool's own header, so it survives edits, exports and the CLI folder.
export function withTheme(html, theme) {
  return html.replace(HEADER, (_, json) => {
    const meta = JSON.parse(json), clean = __ui.cleanTheme(theme);
    Object.keys(clean).length ? meta.theme = clean : delete meta.theme;
    return `<!-- tansy ${JSON.stringify(meta)} -->`;
  });
}
export const themeOf = html => { try { return __ui.cleanTheme(JSON.parse(html.match(HEADER)[1]).theme); } catch { return {}; } };

const SWATCHES = [['', 'Black'], ['#245fd6', 'Blue'], ['#0e7a43', 'Green'], ['#c2410c', 'Orange'], ['#b4235a', 'Pink'], ['#ffd23f', 'Yellow']];
const esc = s => String(s).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
const choice = (key, label, options) => `<div data-ui="row" data-align="between"><span id="{id}-${key}">${label}</span><div data-ui="segmented" data-key="${key}" aria-labelledby="{id}-${key}">${options.map(([v, l]) => `<button value="${v}">${l}</button>`).join('')}</div></div>`;
let count = 0;

// `grow`: it takes the place of a writingBlock, so its preview eases from that size to its own.
export function toolBlock({ html, mode, previewHeight, grow = false, running = false, runLabel = 'Run', onRun = () => {}, onStop = () => {}, onTheme = () => {} }) {
  const tool = parseTool(html), id = `block-${++count}`;
  let theme = themeOf(html);
  const where = tool.surface === 'panel' ? 'Side panel' : tool.surface === 'background' ? 'Background' : everywhere(tool.matches) ? 'Every website' : tool.matches.map(m => m.replace(/^[^/]*\/\/(\*\.)?|\/.*$/g, '')).join(', ');
  const host = document.createElement('section'), el = document.createElement('div'), hasUI = previewable(html);
  host.dataset.toolBlock = '';
  el.toggleAttribute('data-grow', grow);
  host.setAttribute('aria-label', tool.name);
  host.attachShadow({ mode: 'open' }).adoptedStyleSheets = sheets;
  host.shadowRoot.append(el);
  el.className = 'tool-block';
  el.innerHTML = `<dialog data-ui="dialog" id="${id}-code">
      <h2>App code</h2><pre data-part="code" tabindex="0"></pre>
      <button data-ui="button" data-close>Done</button>
    </dialog>${hasUI ? `<div data-part="stage"><iframe title="Preview of ${esc(tool.name)}" sandbox="allow-scripts"></iframe></div>` : ''}
    <div data-part="bar"><div><b>${esc(tool.name)}</b><small>${esc(where)}</small></div>
      ${hasUI ? `<button data-ui="button" data-variant="ghost" data-icon="settings" data-act="customize" data-tip="Customize" aria-haspopup="dialog" data-open="#${id}-options"></button>` : ''}
      <button data-ui="button" data-variant="ghost" data-icon="code" data-act="code" data-tip="Code" aria-haspopup="dialog" data-open="#${id}-code"></button>
      <button data-ui="button" data-variant="primary" data-act="run"></button></div>
    ${hasUI ? `<dialog data-ui="sheet" data-part="tune" id="${id}-options">
      <h2>Customize</h2>
      <div data-ui="row" data-align="between"><span>Colour</span><div data-part="colors">${SWATCHES.map(([v, l]) => `<button data-part="color" data-color="${v}" aria-label="${l}" data-tip="${l}" style="--c:${v || 'light-dark(#161616,#fff)'}"></button>`).join('')}<input type="color" aria-label="Another colour" data-tip="Another colour" value="${theme.accent || '#7a5af8'}"></div></div>
      ${choice('radius', 'Corners', [['square', 'Square'], ['soft', 'Soft'], ['round', 'Round']])}
      ${choice('density', 'Spacing', [['compact', 'Tight'], ['regular', 'Regular'], ['roomy', 'Roomy']])}
      ${choice('mode', 'Theme', [['light', 'Light'], ['dark', 'Dark'], ['auto', 'Auto']])}
      <button data-ui="button" data-close>Done</button>
    </dialog>` : ''}`.replaceAll('{id}', id);
  const $ = s => el.querySelector(s), frame = $('iframe'), run = $('[data-act=run]');

  const paint = () => {
    el.querySelectorAll('[data-color]').forEach(b => b.setAttribute('aria-pressed', b.dataset.color === (theme.accent || '')));
    $('input[type=color]')?.toggleAttribute('data-on', !!theme.accent && !SWATCHES.some(([v]) => v === theme.accent));
    for (const s of el.querySelectorAll('[data-key]')) s.dataset.value = theme[s.dataset.key] || { radius: 'round', density: 'regular', mode: 'light' }[s.dataset.key];
  };
  let saving;
  const set = change => {
    theme = __ui.cleanTheme({ ...theme, ...change });
    html = withTheme(html, theme);
    paint();
    frame.contentWindow.postMessage({ type: 'theme', theme }, '*');
    clearTimeout(saving); saving = setTimeout(() => onTheme(theme, html), 250); // a colour being dragged is one change
  };
  const label = () => { run.textContent = running ? 'Stop' : runLabel; running ? delete run.dataset.variant : run.dataset.variant = 'primary'; };
  el.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (b?.dataset.color != null) set({ accent: b.dataset.color || undefined });
    if (b?.dataset.act === 'code') $('[data-part=code]').innerHTML = highlight(html);
    if (b === run) { const next = !running; if (await (next ? onRun(html) : onStop()) !== false) { running = next; label(); } }
  });
  el.addEventListener('input', e => { if (e.target.type === 'color') set({ accent: e.target.value }); });
  el.addEventListener('change', e => { if (e.target.dataset.key) set({ [e.target.dataset.key]: e.target.value }); });
  const listen = ({ source, data }) => {
      if (source !== frame.contentWindow) return;
      if (data.type === 'preview-ready') source.postMessage({ type: 'markup', markup: tool.markup, theme }, '*');
      if (data.type === 'height') frame.style.height = Math.min(data.height, 420) + 'px';
  };
  if (frame) {
    // A restored chat can reserve a stable stage while the sandbox measures
    // the tool. Small tools stay centered, taller previews scroll inside it.
    if (previewHeight) {
      const stage = frame.parentElement;
      stage.style.gridTemplateRows = previewHeight;
      stage.style.alignItems = 'center';
      frame.style.maxHeight = previewHeight;
    }
    addEventListener('message', listen);
    frame.src = new URL('preview.html', import.meta.url);
  }
  const ui = __ui.mount(el, { theme: { mode } });
  paint(); label();
  return Object.assign(host, {
    html: () => html, // with the theme chosen so far
    setRunning(on) { running = on; label(); },
    stop() { clearTimeout(saving); ui.stop(); removeEventListener('message', listen); host.remove(); }
  });
}

// The same block while its tool is still being written: the code arrives where the preview will be.
export function writingBlock() {
  const host = document.createElement('section');
  host.dataset.toolBlock = 'writing';
  host.attachShadow({ mode: 'open' }).adoptedStyleSheets = sheets;
  host.shadowRoot.innerHTML = `<div class="tool-block ui"><pre data-part="code"></pre>
    <div data-part="bar"><div><b></b><small></small></div></div></div>`;
  const $ = s => host.shadowRoot.querySelector(s);
  return Object.assign(host, { update(text) {
    const source = text.replace(/^```html\s*\n/i, '').replace(/\n```[\s\S]*$/, '');
    const lines = source.split('\n').length, pre = $('pre');
    $('b').textContent = source.match(/"name"\s*:\s*"((?:[^"\\]|\\.)+)"/)?.[1] || 'New tool';
    $('small').textContent = lines > 1 ? `Writing, ${lines} lines` : 'Writing';
    const follow = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 40; // until the reader scrolls up
    pre.innerHTML = highlight(source);
    if (follow) pre.scrollTop = pre.scrollHeight;
  } });
}
