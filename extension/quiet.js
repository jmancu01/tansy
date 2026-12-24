// Runs in the page of an app opened from a link, before the app. Tansy asks here
// whether the app can start again in a newer version without losing anything.
{
  const first = new Map(); // each field the person used, and what it held before
  let touched = -Infinity;
  const valueOf = el => el.type === 'checkbox' || el.type === 'radio' ? (el.checked ? 'on' : '') : el.value ?? el.textContent;
  const unsent = el => el.isConnected && !!valueOf(el) && valueOf(el) !== first.get(el);
  const fieldOf = e => e.composedPath()[0].closest?.('input, textarea, select, [contenteditable]');
  const before = e => { const el = fieldOf(e); if (el && !(first.has(el) && unsent(el))) first.set(el, valueOf(el)); };
  for (const type of ['focusin', 'pointerdown']) addEventListener(type, before, true);
  for (const type of ['pointerdown', 'keydown', 'wheel', 'input'])
    addEventListener(type, () => { touched = Date.now(); }, { capture: true, passive: true });
  // Changed before it was seen: whatever it holds counts.
  addEventListener('input', e => { const el = fieldOf(e); if (el && !first.has(el)) first.set(el, null); }, true);
  addEventListener('message', ({ source, data }) => {
    if (source !== parent || data?.type !== 'quiet') return;
    for (const el of first.keys()) if (!el.isConnected) first.delete(el);
    parent.postMessage({
      type: 'quiet',
      unsent: [...first.keys()].some(unsent),
      busy: !!document.querySelector('[data-loading], dialog[open]'),
      idle: Date.now() - touched
    }, '*');
  });
}
