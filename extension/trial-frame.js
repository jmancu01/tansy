// Runs in the page of a trial, before sandbox.js: it presses the controls the
// agent names, waits for the app to settle and draws what the app looks like.
{
  const SETTLE = 200, PATIENCE = 4000;
  let changed = performance.now();
  new MutationObserver(() => { changed = performance.now(); })
    .observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  const sleep = ms => new Promise(done => setTimeout(done, ms));
  // `pending` is what the app has asked Tansy and still waits for: see sandbox.js.
  async function settle() {
    const start = changed = performance.now();
    while (performance.now() - start < PATIENCE) {
      await sleep(50);
      if (!pending.size && performance.now() - changed > SETTLE) return;
    }
  }

  // The hidden page never has the focus, so a key goes to what was used last.
  let last;
  function press({ click, fill, text = '', key }) {
    if (key) {
      const on = last?.isConnected ? last : document.activeElement ?? document.body;
      const event = type => on.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }));
      // Made-up keys do nothing by themselves, so Enter is finished here.
      if (event('keydown') && key === 'Enter') on.matches('button, a') ? on.click() : on.matches('input') && on.form?.requestSubmit();
      event('keyup');
      return;
    }
    const el = document.querySelector(click ?? fill);
    if (!el) throw new Error(`Nothing matches ${click ?? fill}.`);
    if (!el.checkVisibility()) throw new Error(`${click ?? fill} is hidden, so a person could not use it.`);
    if (el.disabled) throw new Error(`${click ?? fill} is disabled.`);
    last = el;
    if (click) return el.click();
    el.focus();
    el.value = text;
    for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true }));
  }

  // The page draws itself: an SVG holds a copy of it, with the same styles.
  // Only data URLs load in there, so the picture never reaches the network.
  async function draw(css, limit) {
    const width = innerWidth, whole = document.documentElement.scrollHeight, height = Math.min(whole, limit);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', width);
    svg.setAttribute('height', height);
    const holder = document.createElementNS(svg.namespaceURI, 'foreignObject');
    holder.setAttribute('width', '100%');
    holder.setAttribute('height', '100%');
    const style = document.createElement('style');
    // Things that ease in would be drawn before they arrive.
    style.textContent = css + [...document.head.querySelectorAll('style')].map(s => s.textContent).join('\n')
      + '\n*, ::before, ::after { transition: none !important; animation: none !important }';
    const body = document.body.cloneNode(true);
    body.querySelectorAll('script').forEach(s => s.remove());
    body.style.minHeight = height + 'px';
    body.style.boxSizing = 'border-box';
    body.style.colorScheme = getComputedStyle(document.documentElement).colorScheme;
    // A copy keeps what the markup says, not what was typed, chosen or drawn.
    const live = 'input, textarea, option, canvas', copies = body.querySelectorAll(live);
    document.body.querySelectorAll(live).forEach((el, i) => {
      const copy = copies[i];
      if (el.matches('canvas')) {
        const image = new Image(el.clientWidth, el.clientHeight);
        try { image.src = el.toDataURL(); } catch { return; }
        copy.replaceWith(image);
      } else if (el.matches('option')) copy.toggleAttribute('selected', el.selected);
      else if (el.matches('textarea')) copy.textContent = el.value;
      else if (['checkbox', 'radio'].includes(el.type)) copy.toggleAttribute('checked', el.checked);
      else if (el.type !== 'file') copy.setAttribute('value', el.value);
    });
    holder.append(style, body);
    svg.append(holder);
    // XML allows no control characters, and an app's text can hold them.
    const source = new XMLSerializer().serializeToString(svg).replace(/[\0-\x08\x0b\x0c\x0e-\x1f]/g, '');
    const image = new Image();
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source);
    await image.decode();
    const scale = Math.min(1.5, 1560 / height), canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    return { url: canvas.toDataURL('image/png'), width, height: whole, drawn: height };
  }

  addEventListener('message', async ({ source, data }) => {
    if (source !== parent || data?.type !== 'trial') return;
    const done = [];
    let error = null, picture = null;
    await settle();
    try {
      for (const step of data.steps) {
        press(step);
        await settle();
        done.push(step);
      }
    } catch (e) { error = `Step ${done.length + 1}: ${e.message}`; }
    try { picture = await draw(data.css, data.limit); } catch (e) { error ??= 'The app could not be drawn: ' + e.message; }
    parent.postMessage({ type: 'tried', error, picture, text: look() }, '*');
  });
}
