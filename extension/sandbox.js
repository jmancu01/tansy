// Sandboxed page: may eval tool code, has no chrome.* access of its own.
const pending = new Map();
let seq = 0, emit;

const call = (method, params) => new Promise((resolve, reject) => {
  pending.set(++seq, { resolve, reject });
  parent.postMessage({ type: 'rpc', seq, method, params }, '*');
});

// <full>
// The text a person can read here, then what the controls are set to, which the
// text alone does not say. Passwords stay out.
const LOOK = 12000;
function labelOf(el) {
  const label = el.labels?.[0]?.cloneNode(true);
  label?.querySelectorAll('select, textarea').forEach(control => control.remove());
  return label?.textContent.trim() || el.ariaLabel || el.placeholder || el.name || el.type;
}
function look() {
  const controls = [...document.querySelectorAll('input, select, textarea')]
    .filter(el => !['password', 'hidden', 'file'].includes(el.type) && el.checkVisibility())
    .map(el => {
      const value = el.matches('select') ? [...el.selectedOptions].map(o => o.text).join(', ')
        : ['checkbox', 'radio'].includes(el.type) ? (el.checked ? 'on' : 'off') : el.value;
      return `${labelOf(el)}: ${value}`;
    });
  const text = document.body.innerText.trim() + (controls.length ? `\n\nControls:\n${controls.join('\n')}` : '');
  return text.length > LOOK ? text.slice(0, LOOK) + '\n… The rest is cut.' : text;
}
// </full>

addEventListener('message', async ({ source, data }) => {
  if (source !== parent) return;
  if (data.type === 'reply') {
    const p = pending.get(data.seq);
    pending.delete(data.seq);
    data.ok ? p?.resolve(data.result) : p?.reject(new Error(data.error));
  // <full> The linked runtime leaves this out: see extension/trim.ts.
  } else if (data.type === 'event') {
    emit?.(data.path, data.args);
  } else if (data.type === 'look') {
    parent.postMessage({ type: 'looked', seq: data.seq, text: look() }, '*');
  } else if (data.type === 'check') {
    let error = null;
    try { new (async () => {}).constructor('tk', 'root', 'chrome', data.code); } catch (e) { error = e.message; }
    parent.postMessage({ type: 'checked', seq: data.seq, error }, '*');
  // </full>
  } else if (data.type === 'run') {
    // Applies to everything the tool does from here on.
    if (data.policy) document.head.append(Object.assign(document.createElement('meta'), { httpEquiv: 'Content-Security-Policy', content: data.policy }));
    const root = document.getElementById('root');
    root.innerHTML = data.tool.markup;
    const ui = __ui.mount(document.body, { theme: data.tool.theme });
    const sdk = __tansySdk.api(call, () => {}, () => ui, {}, data.tool.errors);
    emit = sdk.emit;
    try {
      const AsyncFunction = (async () => {}).constructor;
      await new AsyncFunction('tk', 'root', 'chrome', data.tool.code)(sdk.tk, root, sdk.tk.chrome);
    } catch (e) {
      sdk.tk.log('error', e.message);
      root.append(__tansySdk.failed(e, data.tool.errors));
    }
  }
});
parent.postMessage({ type: 'ready' }, '*');
