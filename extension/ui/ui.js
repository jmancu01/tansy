// Behaviour for the design system. Plain script, no dependencies: it is inlined into page tools, where
// modules and custom elements don't exist. Markup says what a part is (data-ui); this adds keyboard, focus,
// gestures and labels, also to parts a tool adds later. registry.js lists every part.
globalThis.__ui = (() => {
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
  const fire = (el, type, detail) => el.dispatchEvent(new CustomEvent(type, { bubbles: true, composed: true, cancelable: true, detail }));
  const make = (tag, attrs = {}, ...children) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
    el.append(...children);
    return el;
  };
  let ids = 0;
  const idOf = el => (el.id ||= `ui-${++ids}`);

  // ---------- icons ----------
  const ICONS = {
    side: '<rect x="3.500" y="4.500" width="17" height="15" rx="2.500"/><path d="M9 4.500v15"/>', plug: '<path d="M9 3v5M15 3v5M6.500 8h11v3a5.500 5.500 0 0 1-11 0zM12 16.500V21"/>',
    chip: '<rect x="6.500" y="6.500" width="11" height="11" rx="2.500"/><path d="M10 3v3.500M14 3v3.500M10 17.500V21M14 17.500V21M3 10h3.500M3 14h3.500M17.500 10H21M17.500 14H21"/>',
    sliders: '<path d="M5 8h14M5 16h14"/><circle cx="9" cy="8" r="2.200"/><circle cx="15" cy="16" r="2.200"/>',
    plus: '<path d="M12 5v14M5 12h14"/>', minus: '<path d="M5 12h14"/>', x: '<path d="m6 6 12 12M18 6 6 18"/>', check: '<path d="m5 12.5 4.500 4.500L19 7.500"/>',
    up: '<path d="M12 19V5M6 11l6-6 6 6"/>', down: '<path d="m6 9 6 6 6-6"/>', right: '<path d="m9 6 6 6-6 6"/>', left: '<path d="m15 6-6 6 6 6"/>',
    search: '<circle cx="11" cy="11" r="6.500"/><path d="m16 16 4.500 4.500"/>', copy: '<rect x="8.500" y="8.500" width="12" height="12" rx="2.500"/><path d="M15.500 5.500A2 2 0 0 0 13.500 3.500h-8a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2"/>',
    trash: '<path d="M4 6.500h16M9.500 6V4h5v2M6.500 6.500l1 13.500h9l1-13.500M10 10.500v6M14 10.500v6"/>', edit: '<path d="M15.500 5 19 8.500 8.500 19 4 20l1-4.500z"/>',
    more: '<circle cx="5" cy="12" r=".9" fill="currentColor"/><circle cx="12" cy="12" r=".9" fill="currentColor"/><circle cx="19" cy="12" r=".9" fill="currentColor"/>',
    settings: '<path d="M4 8h9M19 8h1M4 16h1M11 16h9"/><circle cx="16" cy="8" r="2.500"/><circle cx="8" cy="16" r="2.500"/>', refresh: '<path d="M20 11.500A8 8 0 1 0 18 17.300M20 5.500v6h-6"/>',
    eye: '<path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z"/><circle cx="12" cy="12" r="2.800"/>', 'eye-off': '<path d="m4 4 16 16M9.500 5.800A9 9 0 0 1 12 5.500c6 0 9.500 6.500 9.500 6.500a16 16 0 0 1-2.800 3.500M6.300 7.500A15 15 0 0 0 2.500 12S6 18.500 12 18.500a9 9 0 0 0 4-.9"/>',
    star: '<path d="m12 4 2.500 5.200 5.700.8-4.100 4 1 5.700L12 17l-5.100 2.700 1-5.700-4.100-4 5.700-.8z"/>', bookmark: '<path d="M6.500 4h11v16L12 16l-5.500 4z"/>', pin: '<path d="M9 4h6l-.8 6 3.300 3.500h-11L9.800 10zM12 13.500V20"/>',
    link: '<path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.700-5.700l-1 1M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.700 5.700l1-1"/>', external: '<path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>',
    download: '<path d="M12 4v11M7 10.500l5 5 5-5M5 20h14"/>', upload: '<path d="M12 16V5M7 9.500l5-5 5 5M5 20h14"/>', clock: '<circle cx="12" cy="12" r="8.500"/><path d="M12 7.500V12l3 2"/>', bell: '<path d="M6 16.500V11a6 6 0 0 1 12 0v5.500l1.500 1.500h-15zM10 21h4"/>', calendar: '<rect x="4" y="5.500" width="16" height="14.500" rx="2.500"/><path d="M4 10h16M8.500 3.500v4M15.500 3.500v4"/>',
    globe: '<circle cx="12" cy="12" r="8.500"/><path d="M3.500 12h17M12 3.500c5 5.500 5 11.500 0 17M12 3.500c-5 5.500-5 11.500 0 17"/>', page: '<rect x="3.500" y="4.500" width="17" height="15" rx="2.500"/><path d="M3.500 9h17"/>', text: '<path d="M5 6.500V5h14v1.500M12 5v14M9.500 19h5"/>', image: '<rect x="3.500" y="4.500" width="17" height="15" rx="2.500"/><circle cx="8.500" cy="9.500" r="1.500"/><path d="m4 17 5-4 3.500 3 3-2.500 5 4"/>',
    folder: '<path d="M3.500 18V6.500h6l2 2.500h9v9a1.500 1.500 0 0 1-1.500 1.500H5A1.500 1.500 0 0 1 3.500 18z"/>', code: '<path d="m8 7.500-5 4.500 5 4.500M16 7.500l5 4.500-5 4.500M13.500 5l-3 14"/>', swap: '<path d="M4 8.5h15M15.500 5l3.500 3.500-3.500 3.500M20 15.500H5M8.500 12 5 15.500 8.500 19"/>', mail: '<rect x="3.500" y="5.500" width="17" height="13" rx="2.500"/><path d="m4.500 7.500 7.500 6 7.500-6"/>', user: '<circle cx="12" cy="8.500" r="4"/><path d="M4.500 20c1-4 4-5.500 7.500-5.500s6.500 1.500 7.500 5.500"/>', tag: '<path d="M4 4h8l8.500 8.500-8 8L4 12z"/><circle cx="8.500" cy="8.500" r="1"/>',
    info: '<circle cx="12" cy="12" r="8.500"/><path d="M12 11v5M12 8v.01"/>', alert: '<path d="M12 4 2.800 19.500h18.400zM12 10v4.500M12 17v.01"/>', spark: '<path d="M12 3.500c.8 5 3.500 7.700 8.500 8.500-5 .8-7.700 3.500-8.500 8.500-.8-5-3.500-7.700-8.500-8.500 5-.8 7.700-3.500 8.500-8.500z"/>', grip: '<circle cx="9" cy="6" r="1" fill="currentColor"/><circle cx="15" cy="6" r="1" fill="currentColor"/><circle cx="9" cy="12" r="1" fill="currentColor"/><circle cx="15" cy="12" r="1" fill="currentColor"/><circle cx="9" cy="18" r="1" fill="currentColor"/><circle cx="15" cy="18" r="1" fill="currentColor"/>',
    play: '<path d="M7 4.500v15l12.500-7.500z" fill="currentColor"/>', pause: '<path d="M8 5v14M16 5v14" stroke-width="3.500"/>', stop: '<rect x="6" y="6" width="12" height="12" rx="2.500" fill="currentColor"/>', filter: '<path d="M4 6h16M7 12h10M10 18h4"/>', color: '<path d="M12 3.500s6.500 6.500 6.500 11a6.500 6.500 0 0 1-13 0c0-4.500 6.500-11 6.500-11z"/>', moon: '<path d="M20 14.500A8.500 8.500 0 0 1 9.500 4 8.500 8.500 0 1 0 20 14.500z"/>'
  };
  const iconSvg = name => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.700" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ''}</svg>`;
  const icon = name => { const i = make('i', { 'data-ui': 'icon', 'data-name': name, 'aria-hidden': 'true' }); i.innerHTML = iconSvg(name); done.add(i); return i; };

  // ---------- theme: the only knobs. Contrast is worked out here, so any accent stays readable. ----------
  const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const hexOf = c => '#' + c.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  const lum = hex => rgb(hex).map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
  const readable = (hex, surface, toward = 0) => {
    for (let i = 0, c = hex; ; i++, c = hexOf(rgb(hex).map(v => v + (toward - v) * i * .04))) {
      const on = contrast(c, '#ffffff') >= 4.5 ? '#ffffff' : '#111111';
      if (i >= 25 || ((!surface || contrast(c, surface) >= 3) && contrast(c, on) >= 4.5)) return [c, on];
    }
  };
  const colourful = hex => Math.max(...rgb(hex)) - Math.min(...rgb(hex)) > 16;
  const RADIUS = { square: [4, 6, 8, 6], soft: [6, 10, 14, 10], round: [8, 12, 18, 99] };
  const DENSITY = { compact: ['32px', '26px', '12px'], regular: ['36px', '30px', '13px'], roomy: ['42px', '34px', '14px'] };
  const MODES = ['light', 'dark', 'auto'];
  function cleanTheme(t) {
    const out = {};
    if (/^#[\da-f]{6}$/i.test(t?.accent)) out.accent = t.accent.toLowerCase();
    if (Object.hasOwn(RADIUS, t?.radius ?? '')) out.radius = t.radius;
    if (Object.hasOwn(DENSITY, t?.density ?? '')) out.density = t.density;
    if (MODES.includes(t?.mode)) out.mode = t.mode;
    return out;
  }
  function theme(el, value) {
    const t = cleanTheme(value), set = (k, v) => v ? el.style.setProperty(k, v) : el.style.removeProperty(k);
    el.classList.add('ui');
    el.dataset.mode = t.mode || 'light';
    const [l, d] = t.accent ? [readable(t.accent, '#ffffff', 0), readable(t.accent, '#171717', 255)] : [];
    // A brand in black or white has no colour that shows on both surfaces: it gets the system's own ink, which turns with the mode.
    const plain = t.accent && !colourful(t.accent) && Math.min(contrast(t.accent, '#ffffff'), contrast(t.accent, '#171717')) < 1.5;
    set('--accent', plain ? 'light-dark(#161616, #fff)' : l && `light-dark(${l[0]}, ${d[0]})`); set('--on-accent', plain ? 'light-dark(#fff, #111)' : l && `light-dark(${l[1]}, ${d[1]})`);
    // A filled button only needs a readable label, so it keeps the exact accent.
    const fill = t.accent && !plain && readable(t.accent);
    set('--solid', fill && fill[0]); set('--on-solid', fill && fill[1]);
    ['--r-s', '--r-m', '--r-l', '--r-control'].forEach((k, i) => set(k, t.radius && RADIUS[t.radius][i] + 'px'));
    ['--h', '--h-s', '--t-m'].forEach((k, i) => set(k, t.density && DENSITY[t.density][i]));
    return t;
  }

  // ---------- motion ----------
  // Critically damped: leaves at the speed it is given, never overshoots, and can be stopped at any frame.
  function spring(from, to, velocity, step, finish = () => {}, time = .3) {
    if (reduced()) { step(to); finish(); return () => {}; }
    const w = 2 * Math.PI / time, a = from - to, b = velocity * 1000 + w * a;
    let start, frame;
    const tick = now => {
      const t = (now - (start ??= now)) / 1000, x = (a + b * t) * Math.exp(-w * t);
      if (t > .05 && Math.abs(x) < .3) { step(to); finish(); return; }
      step(to + x);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }
  const capped = d => d / (1.5 + Math.abs(d) / 20);

  // One drag, start to finish. While the pointer is down the part follows it 1:1; `end` gets the release speed
  // (px/ms over the last 100ms, 0 if it was held still) and whether the drag was called off.
  function drag(el, { axis = 'x', slop = 2, filter, start, move, end }, signal) {
    let busy = false;
    const at = e => axis === 'x' ? e.clientX : e.clientY, off = e => axis === 'x' ? e.clientY : e.clientX;
    el.addEventListener('pointerdown', e => {
      if (busy || e.button || e.ctrlKey || !e.isPrimary || filter && !filter(e)) return;
      busy = true;
      const from = at(e), side = off(e), need = e.pointerType === 'mouse' ? slop : 10, stopper = new AbortController(), o = { capture: true, signal: stopper.signal };
      let on = false, origin = from, log = [], far = 0, last = 0;
      const finish = cancelled => {
        if (!busy) return;
        busy = false;
        stopper.abort();
        if (!on) return;
        const now = performance.now(), recent = log.filter(p => now - p.t < 100);
        const speed = recent.length > 1 && now - log.at(-1).t < 90 ? (recent.at(-1).p - recent[0].p) / Math.max(1, recent.at(-1).t - recent[0].t) : 0;
        // The click that ends a drag is not a press.
        const swallow = ev => { ev.stopImmediatePropagation(); ev.preventDefault(); };
        window.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', swallow, true), 60);
        end({ delta: last, speed, cancelled, back: Math.abs(far) - Math.abs(last) >= 10 });
      };
      window.addEventListener('pointermove', ev => {
        if (ev.pointerId !== e.pointerId) return;
        if (!on) {
          const d = Math.abs(at(ev) - from), s = Math.abs(off(ev) - side);
          if (s > need && s > d) return finish();
          if (d < need) return;
          on = true; origin = at(ev);
          getSelection()?.removeAllRanges();
          try { el.setPointerCapture(e.pointerId); } catch {}
          start?.(ev);
        }
        last = at(ev) - origin;
        if (Math.abs(last) > Math.abs(far)) far = last;
        log.push({ t: performance.now(), p: at(ev) }); if (log.length > 40) log.shift();
        move?.(last, ev);
      }, o);
      window.addEventListener('pointerup', ev => { if (ev.pointerId === e.pointerId) finish(false); }, o);
      for (const type of ['pointercancel', 'contextmenu', 'blur']) window.addEventListener(type, ev => { if (type !== 'blur' || ev.target === window) finish(true); }, o); // not a field losing focus
      window.addEventListener('keydown', ev => { if (ev.key === 'Escape' && on) { ev.preventDefault(); ev.stopImmediatePropagation(); finish(true); } }, o);
      for (const type of ['dragstart', 'selectstart']) window.addEventListener(type, ev => { if (on || type === 'dragstart') ev.preventDefault(); }, o);
    }, { signal });
  }

  // ---------- floating layers ----------
  const layers = [];
  const path = e => e.composedPath();
  function place(el, anchor, { side = 'bottom', align = 'start', gap = 6 } = {}) {
    el.style.maxHeight = '';
    const a = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : anchor, w = el.offsetWidth, h = el.offsetHeight, W = document.documentElement.clientWidth, H = innerHeight, pad = 8;
    const below = H - a.bottom - gap - pad, above = a.top - gap - pad;
    const flip = side === 'bottom' ? h > below && above > below : !(h > above && below > above);
    const room = Math.max(80, flip ? above : below), height = Math.min(h, room), left = clamp(align === 'center' ? a.left + a.width / 2 - w / 2 : align === 'end' ? a.right - w : a.left, pad, Math.max(pad, W - w - pad));
    Object.assign(el.style, { left: left + 'px', top: (flip ? a.top - gap - height : a.bottom + gap) + 'px', maxHeight: room + 'px', transformOrigin: `${clamp(a.left + a.width / 2 - left, 12, w - 12)}px ${flip ? '100%' : '0'}` });
  }
  function openLayer(el, anchor, { options, instant, onclose, scroll = 'close' } = {}) {
    if (el.matches(':popover-open')) return;
    el.toggleAttribute('data-instant', !!instant);
    el.showPopover();
    place(el, anchor, options);
    anchor.setAttribute?.('aria-expanded', 'true');
    const layer = { el, anchor, scroll, options, close(refocus) {
      const i = layers.indexOf(layer);
      if (i < 0) return;
      layers.splice(i);
      if (el.isConnected) el.hidePopover();
      anchor.setAttribute?.('aria-expanded', 'false');
      onclose?.();
      if (refocus) anchor.focus?.({ preventScroll: true });
    } };
    layers.push(layer);
    return layer;
  }
  function watchLayers(signal) {
    const outside = e => {
      const p = path(e);
      for (const l of layers.slice().reverse()) {
        if (p.includes(l.el) || p.includes(l.anchor)) return;
        if (!l.el.isConnected || e.type === (e.pointerType === 'mouse' ? 'pointerdown' : 'click')) l.close();
      }
    };
    const o = { capture: true, signal };
    window.addEventListener('pointerdown', outside, o);
    window.addEventListener('click', e => { if (e.pointerType !== 'mouse' && e.detail) outside(e); }, o);
    window.addEventListener('keydown', e => {
      const top = layers.at(-1);
      if (e.key !== 'Escape' || e.isComposing || !top) return;
      e.preventDefault(); e.stopImmediatePropagation();
      top.close(true);
    }, o);
    window.addEventListener('scroll', e => {
      for (const l of layers.slice()) if (!l.el.contains(e.target) && e.target !== l.el) l.scroll === 'close' ? l.close() : place(l.el, l.anchor, l.options);
    }, { ...o, passive: true });
    window.addEventListener('resize', () => layers.slice().forEach(l => place(l.el, l.anchor, l.options)), { signal });
  }
  // Mouse opens on press (so press, drag, release picks in one motion), touch on tap, keys with a highlight.
  function trigger(button, isOpen, open, close, signal) {
    let kind = 'touch';
    button.addEventListener('pointerdown', e => {
      kind = e.pointerType;
      if (kind !== 'mouse' || e.button || e.ctrlKey || button.disabled) return;
      e.preventDefault();
      isOpen() ? close() : open('pointer', e);
    }, { signal });
    button.addEventListener('click', e => {
      if (e.detail === 0) isOpen() ? close() : open('key');
      else if (kind !== 'mouse') isOpen() ? close() : open('pointer', e);
    }, { signal });
    button.addEventListener('keydown', e => { if (/^Arrow(Up|Down)$/.test(e.key) && !isOpen()) { e.preventDefault(); open(e.key === 'ArrowUp' ? 'last' : 'key'); } }, { signal });
  }
  function typeahead() {
    let text = '', timer;
    return (e, labels, current) => {
      if (e.key.length !== 1 || e.metaKey || e.ctrlKey || e.altKey || (e.key === ' ' && !text)) return null;
      text += e.key.toLowerCase();
      clearTimeout(timer); timer = setTimeout(() => { text = ''; }, 1000);
      const query = [...text].every(c => c === text[0]) ? text[0] : text, from = query.length === 1 ? current + 1 : Math.max(current, 0);
      for (let i = 0; i < labels.length; i++) { const n = (from + i) % labels.length; if (labels[n].trim().toLowerCase().startsWith(query)) return n; }
      return current;
    };
  }

  // ---------- parts ----------
  const done = new WeakSet();
  const part = (el, name) => [...el.children].find(c => c.dataset.part === name);
  const only = (el, sel) => [...el.children].filter(c => c.matches(sel));
  const value = (el, get, set) => Object.defineProperty(el, 'value', { configurable: true, get, set });

  // A row of choices with one highlighted. Arrow keys move, and a press can slide across it.
  function strip(list, role, pick, signal) {
    const thumb = make('i', { 'data-part': 'thumb', 'aria-hidden': 'true', 'data-instant': true });
    const items = () => only(list, 'button');
    const state = role === 'tab' ? 'aria-selected' : 'aria-checked';
    part(list, 'thumb')?.remove();
    list.prepend(thumb);
    let current;
    const move = instant => {
      if (!current?.offsetWidth) return;
      thumb.toggleAttribute('data-instant', !!instant);
      thumb.style.width = current.offsetWidth + 'px';
      thumb.style.transform = `translateX(${current.offsetLeft}px)`;
    };
    const select = (item, instant) => {
      current = item;
      for (const b of items()) { b.type = 'button'; b.setAttribute('role', role); b.setAttribute(state, b === item); b.tabIndex = b === item || (!item && b === items()[0]) ? 0 : -1; }
      move(instant);
    };
    const choose = (item, how) => { if (item && item !== current && !item.disabled) { select(item, how === 'key'); if (how === 'key') item.focus(); item.scrollIntoView({ block: 'nearest', inline: 'nearest' }); pick(item); } };
    list.addEventListener('click', e => choose(e.target.closest('button')), { signal });
    list.addEventListener('keydown', e => {
      const all = items().filter(b => !b.disabled), i = all.indexOf(current), n = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: all.length - 1 }[e.key];
      if (n == null) return;
      e.preventDefault();
      choose(all[(n + all.length) % all.length], 'key');
    }, { signal });
    drag(list, { slop: 6, filter: e => current?.contains(e.target), move: (_, e) => choose(items().find(b => { const r = b.getBoundingClientRect(); return e.clientX >= r.left && e.clientX <= r.right; })), end() {} }, signal);
    const seen = new ResizeObserver(() => move(true));
    seen.observe(list);
    signal.addEventListener('abort', () => seen.disconnect());
    return { select, items };
  }

  const PARTS = {
    icon(el) { el.innerHTML = iconSvg(el.dataset.name); el.setAttribute('aria-hidden', 'true'); },

    segmented(el, { signal }) {
      el.setAttribute('role', 'radiogroup');
      const key = b => b.value || b.textContent.trim();
      const s = strip(el, 'radio', b => { el.dataset.value = key(b); fire(el, 'input'); fire(el, 'change'); }, signal);
      const sync = instant => s.select(s.items().find(b => key(b) === el.dataset.value), instant);
      if (!el.dataset.value) { const first = s.items().find(b => b.matches('[aria-pressed=true], [aria-checked=true], [data-selected]')) || s.items()[0]; if (first) el.dataset.value = key(first); }
      value(el, () => el.dataset.value, v => { el.dataset.value = v; sync(); });
      el.uiSync = () => sync();
      sync(true);
    },

    tabs(el, { signal }) {
      const list = part(el, 'list');
      if (!list) return;
      const panels = () => only(el, '[data-part=panel]');
      list.setAttribute('role', 'tablist');
      const show = i => { const tabs = s.items(); panels().forEach((p, n) => { p.hidden = n !== i; p.setAttribute('role', 'tabpanel'); if (tabs[n]) { p.setAttribute('aria-labelledby', idOf(tabs[n])); tabs[n].setAttribute('aria-controls', idOf(p)); } }); el.dataset.value = i; };
      const s = strip(list, 'tab', b => { show(s.items().indexOf(b)); fire(el, 'change'); }, signal);
      const set = (i, instant) => { s.select(s.items()[i], instant); show(i); };
      value(el, () => Number(el.dataset.value), v => set(Number(v)));
      set(Number(el.dataset.value) || 0, true);
    },

    switch(el, { signal }) {
      el.setAttribute('role', 'switch');
      let from;
      drag(el, {
        filter: () => !el.disabled,
        start() { from = el.checked ? 1 : 0; el.dataset.dragging = ''; },
        move(d) { el.style.setProperty('--x', clamp(from + d / 14, 0, 1)); },
        end({ delta, speed, cancelled }) {
          delete el.dataset.dragging;
          const on = cancelled ? !!from : Math.abs(speed) > .3 ? speed > 0 : from + delta / 14 > .5;
          el.style.removeProperty('--x');
          if (on !== el.checked) { el.checked = on; fire(el, 'input'); fire(el, 'change'); }
        }
      }, signal);
    },

    stepper(el, { signal }) {
      if (el.parentElement?.dataset.part === 'stepper') el.parentElement.replaceWith(el);
      const step = (text, name, dir) => { const b = make('button', { type: 'button', 'data-part': 'step', 'aria-label': text, tabindex: -1 }, icon(name)); b.dir_ = dir; return b; };
      const less = step('Decrease', 'minus', -1), moreB = step('Increase', 'plus', 1);
      const wrap = make('span', { 'data-part': 'stepper' });
      el.replaceWith(wrap); wrap.append(less, el, moreB);
      const limits = () => { for (const b of [less, moreB]) b.setAttribute('aria-disabled', el.disabled || el.value !== '' && (b.dir_ < 0 ? el.min !== '' && +el.value <= +el.min : el.max !== '' && +el.value >= +el.max)); };
      const bump = (dir, times = 1) => {
        const before = el.value;
        dir > 0 ? el.stepUp(times) : el.stepDown(times);
        limits();
        if (el.value === before) return false;
        fire(el, 'input'); return true;
      };
      for (const b of [less, moreB]) {
        let timer, x, y, changed;
        const stop = () => { clearTimeout(timer); timer = null; if (changed) { changed = false; fire(el, 'change'); } };
        b.addEventListener('pointerdown', e => {
          if (e.button || e.ctrlKey || el.disabled) return;
          e.preventDefault();
          x = e.clientX; y = e.clientY; changed = bump(b.dir_);
          const again = () => { if (bump(b.dir_)) { changed = true; timer = setTimeout(again, 60); } };
          timer = setTimeout(again, 400);
          try { b.setPointerCapture(e.pointerId); } catch {}
        }, { signal });
        b.addEventListener('pointermove', e => { if (timer && e.pointerType !== 'mouse' && Math.hypot(e.clientX - x, e.clientY - y) > 8) stop(); }, { signal });
        for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(t, stop, { signal });
        b.addEventListener('click', e => { if (e.detail === 0 && bump(b.dir_)) fire(el, 'change'); }, { signal });
      }
      el.addEventListener('keydown', e => {
        const big = e.shiftKey || /^Page/.test(e.key), dir = { ArrowUp: 1, PageUp: 1, ArrowDown: -1, PageDown: -1 }[e.key];
        if (!dir || !big) return;
        e.preventDefault();
        if (bump(dir, 10)) fire(el, 'change');
      }, { signal });
      el.addEventListener('input', limits, { signal });
      limits();
    },

    search(el, { signal }) {
      const input = el.querySelector('input');
      if (!input) return;
      only(el, '[data-ui=icon], [data-part=clear]').forEach(n => n.remove());
      if (!input.placeholder) input.placeholder = ' ';
      if (!input.labels?.length && !input.getAttribute('aria-label')) input.setAttribute('aria-label', input.placeholder.trim() || 'Search');
      const clear = make('button', { type: 'button', 'data-part': 'clear', 'aria-label': 'Clear' }, icon('x'));
      const wipe = () => { if (!input.value) return; input.value = ''; fire(input, 'input'); fire(input, 'change'); };
      el.prepend(icon('search')); el.append(clear);
      clear.addEventListener('mousedown', e => e.preventDefault(), { signal });
      clear.addEventListener('click', () => { wipe(); input.focus(); }, { signal });
      input.addEventListener('keydown', e => { if (e.key === 'Escape' && input.value && !e.isComposing) { e.preventDefault(); e.stopPropagation(); wipe(); } }, { signal });
    },

    // A real <select> stays the source of truth: set .value, listen for change, add options whenever.
    combobox(el, { signal }) {
      if (el.nextElementSibling?.dataset.part === 'combo') { el.nextElementSibling.remove(); if (el.nextElementSibling?.dataset.part === 'choices') el.nextElementSibling.remove(); }
      const text = make('span'), button = make('button', { type: 'button', 'data-part': 'combo', 'aria-haspopup': 'listbox', 'aria-expanded': 'false' }, text);
      const input = make('input', { type: 'text', placeholder: el.dataset.placeholder || 'Search', role: 'combobox', 'aria-expanded': 'true', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Search options' });
      const options = make('div', { 'data-part': 'options', role: 'listbox' }), box = make('div', { 'data-float': true, 'data-part': 'choices', popover: 'manual' }, input, options);
      input.setAttribute('aria-controls', idOf(options));
      if (el.hasAttribute('data-grow')) button.dataset.grow = '';
      el.after(button, box);
      const own = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
      const sync = () => { text.textContent = el.selectedOptions[0]?.textContent || 'Choose'; button.disabled = el.disabled; const l = el.labels?.[0]; button.setAttribute('aria-label', [l?.textContent.trim() || el.getAttribute('aria-label'), text.textContent].filter(Boolean).join(': ')); };
      value(el, () => own.get.call(el), v => { own.set.call(el, v); sync(); });
      let layer, rows = [], active = -1;
      const mark = (i, scroll) => { rows[active]?.removeAttribute('data-active'); active = i; const r = rows[i]; if (!r) return input.removeAttribute('aria-activedescendant'); r.dataset.active = ''; input.setAttribute('aria-activedescendant', idOf(r)); if (scroll) r.scrollIntoView({ block: 'nearest' }); };
      const render = () => {
        const q = input.value.trim().toLowerCase(), all = [...el.options].filter(o => !o.disabled && (!q || (o.textContent + ' ' + o.value).toLowerCase().includes(q)));
        // Names that start with what was typed come first.
        if (q) all.sort((a, b) => b.textContent.toLowerCase().startsWith(q) - a.textContent.toLowerCase().startsWith(q));
        rows = all.slice(0, 300).map(o => { const r = make('div', { 'data-part': 'option', role: 'option', 'aria-selected': o.selected }, o.textContent); r.option = o; return r; });
        options.replaceChildren(...rows.length ? rows : [make('div', { 'data-part': 'none' }, 'No matches')]);
        mark(q ? 0 : Math.max(0, rows.findIndex(r => r.option.selected)), true);
      };
      const choose = r => { if (!r) return; const changed = !r.option.selected; r.option.selected = true; sync(); layer?.close(true); if (changed) { fire(el, 'input'); fire(el, 'change'); } };
      const open = how => { input.value = ''; render(); box.style.minWidth = button.offsetWidth + 'px'; layer = openLayer(box, button, { instant: how !== 'pointer', onclose: () => { layer = null; } }); input.focus({ preventScroll: true }); mark(active, true); };
      trigger(button, () => !!layer, open, () => layer?.close(true), signal);
      button.addEventListener('keydown', e => { if (e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); open('key'); input.value = e.key; render(); } }, { signal });
      input.addEventListener('input', e => { e.stopPropagation(); render(); place(box, button); }, { signal });
      input.addEventListener('change', e => e.stopPropagation(), { signal });
      input.addEventListener('keydown', e => {
        if (e.isComposing) return;
        const n = { ArrowDown: active + 1, ArrowUp: active - 1, PageDown: active + 8, PageUp: active - 8 }[e.key];
        if (n != null && rows.length) { e.preventDefault(); mark(/^Page/.test(e.key) ? clamp(n, 0, rows.length - 1) : (n + rows.length) % rows.length, true); }
        else if (e.key === 'Enter') { e.preventDefault(); choose(rows[active]); }
        else if (e.key === 'Tab') layer?.close(true);
      }, { signal });
      options.addEventListener('pointermove', e => { const i = rows.indexOf(e.target.closest('[data-part=option]')); if (e.pointerType === 'mouse' && i >= 0 && i !== active) mark(i); }, { signal });
      options.addEventListener('mousedown', e => e.preventDefault(), { signal });
      options.addEventListener('click', e => choose(e.target.closest('[data-part=option]')), { signal });
      for (const l of el.labels || []) l.addEventListener('click', e => { e.preventDefault(); button.focus(); }, { signal });
      el.addEventListener('change', sync, { signal });
      const seen = new MutationObserver(sync); seen.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'selected'] });
      signal.addEventListener('abort', () => seen.disconnect());
      sync();
    },

    menu(el, { signal }) {
      const button = only(el, 'button')[0], list = part(el, 'list');
      if (!button || !list) return;
      button.type = 'button'; button.setAttribute('aria-haspopup', 'menu'); button.setAttribute('aria-expanded', 'false');
      list.dataset.float = ''; list.popover = 'manual'; list.setAttribute('role', 'menu'); list.setAttribute('aria-labelledby', idOf(button));
      const items = () => only(list, 'button').filter(b => !b.disabled), type = typeahead();
      const dress = () => only(list, 'button').forEach(b => { b.type = 'button'; b.tabIndex = -1; b.setAttribute('role', 'menuitem'); });
      let layer, press;
      const open = (how, e) => {
        dress();
        layer = openLayer(list, button, { instant: how !== 'pointer', options: { align: el.dataset.align || 'start' }, onclose: () => { layer = null; } });
        press = e && { x: e.clientX, y: e.clientY };
        if (how === 'pointer') { list.tabIndex = -1; list.style.outline = '0'; list.focus({ preventScroll: true }); } else items().at(how === 'last' ? -1 : 0)?.focus();
      };
      trigger(button, () => !!layer, open, () => layer?.close(true), signal);
      const root = list.getRootNode(), focused = () => items().indexOf(root.activeElement);
      list.addEventListener('keydown', e => {
        const all = items(), i = focused(), n = { ArrowDown: i + 1, ArrowUp: i < 0 ? all.length - 1 : i - 1, Home: 0, End: all.length - 1 }[e.key];
        if (n != null) { e.preventDefault(); all[(n + all.length) % all.length]?.focus(); return; }
        if (e.key === 'Tab') { e.preventDefault(); layer?.close(true); return; }
        const hit = type(e, all.map(b => b.textContent), i);
        if (hit != null) { e.preventDefault(); all[hit]?.focus(); }
      }, { signal });
      list.addEventListener('pointermove', e => { if (e.pointerType !== 'mouse') return; const b = e.target.closest('button'); if (b && b !== root.activeElement && !b.disabled) b.focus({ preventScroll: true }); else if (!b) list.focus({ preventScroll: true }); }, { signal });
      list.addEventListener('pointerleave', () => { if (layer) list.focus({ preventScroll: true }); }, { signal });
      list.addEventListener('click', e => { if (e.target.closest('button')) layer?.close(true); }, { signal });
      window.addEventListener('pointerup', e => {
        if (!press) return;
        const far = Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10, over = path(e).find(n => n.parentElement === list && n.localName === 'button');
        press = null;
        if (far && over && !over.disabled) over.click(); else if (far && !path(e).includes(list)) layer?.close(true);
      }, { capture: true, signal });
    },

    popover(el, { signal }) {
      const button = only(el, 'button')[0], box = part(el, 'content');
      if (!button || !box) return;
      button.type = 'button'; button.setAttribute('aria-expanded', 'false'); button.setAttribute('aria-controls', idOf(box));
      box.dataset.float = ''; box.popover = 'manual'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-labelledby', idOf(button));
      let layer;
      const toggle = e => {
        if (layer) return layer.close(true);
        layer = openLayer(box, button, { instant: e.detail === 0, scroll: 'follow', options: { align: el.dataset.align || 'start', gap: 8 }, onclose: () => { layer = null; } });
        const first = box.querySelector('[autofocus], input, select, textarea, button, a[href]');
        (first || Object.assign(box, { tabIndex: -1 })).focus({ preventScroll: true });
      };
      const resized = new ResizeObserver(() => { if (layer) place(box, button, layer.options); });
      resized.observe(box);
      signal.addEventListener('abort', () => resized.disconnect());
      button.addEventListener('click', toggle, { signal });
      box.addEventListener('click', e => { if (e.target.closest('[data-close]')) layer?.close(true); }, { signal });
      box.addEventListener('focusout', e => { if (layer && e.relatedTarget && !box.contains(e.relatedTarget) && !layers.some(l => l !== layer && l.el.contains(e.relatedTarget)) && e.relatedTarget !== button) layer.close(); }, { signal });
    },

    dialog(el, { signal }) {
      el.setAttribute('closedby', el.dataset.required != null ? 'closerequest' : 'any');
      const title = el.querySelector('h1, h2, h3');
      if (title && !el.getAttribute('aria-label')) el.setAttribute('aria-labelledby', idOf(title));
      el.addEventListener('click', e => { const b = e.target.closest('[data-close]'); if (b) el.close(b.value || b.dataset.close); }, { signal });
    },

    // Pulls down to close, with the backdrop tied to the same movement. Can be caught again on its way out.
    sheet(el, ctx) {
      PARTS.dialog(el, ctx);
      if (!part(el, 'grabber')) el.prepend(make('div', { 'data-part': 'grabber', 'aria-hidden': 'true' }));
      let base = 0, y = 0, stop, shade;
      const set = v => { y = v; el.style.transform = `translateY(${v}px)`; if (shade) shade.currentTime = clamp(v / el.offsetHeight, 0, 1) * 1000; };
      const reset = () => { el.style.transform = el.style.transition = ''; shade?.cancel(); shade = null; y = 0; };
      drag(el, {
        axis: 'y', slop: 4,
        filter(e) {
          if (!el.open || e.target.closest('input, textarea, select, [data-ui=segmented], [data-part=grip], [contenteditable]')) return false;
          for (let n = e.target; n && n !== el; n = n.parentElement) if (n.scrollHeight > n.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(n).overflowY)) return false;
          return true;
        },
        start() {
          stop?.();
          base = new DOMMatrixReadOnly(getComputedStyle(el).transform).m42;
          el.style.transition = 'none'; el.dataset.dragging = '';
          shade ||= el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 1000, fill: 'both', pseudoElement: '::backdrop' }); shade.pause();
          set(base);
        },
        move(d) { const v = base + d; set(v < 0 ? capped(v) : v); },
        end({ speed, cancelled, back }) {
          delete el.dataset.dragging;
          const h = el.offsetHeight, away = !cancelled && y > 0 && speed >= 0 && !back && (speed > .5 || y > h * .25);
          if (away && el.dataset.required == null) stop = spring(y, h + 20, speed, set, () => { el.close(); setTimeout(reset, 450); });
          else stop = spring(y, 0, cancelled ? 0 : speed, set, reset);
        }
      }, ctx.signal);
    },

    hold(el, { signal }) {
      const ms = Number(el.dataset.ms) || 900;
      el.type = 'button'; el.style.setProperty('--hold', ms + 'ms');
      let timer, at;
      const begin = () => { if (el.disabled || timer) return; at = Date.now(); el.dataset.holding = ''; timer = setTimeout(() => { stop(); fire(el, 'confirm'); }, ms); };
      const stop = () => { if (!timer) return; clearTimeout(timer); timer = null; delete el.dataset.holding; };
      const letGo = () => { const quick = timer && Date.now() - at < 250; stop(); if (quick) el.uiTip?.('Keep holding'); };
      el.addEventListener('pointerdown', e => { if (!e.button && !e.ctrlKey) begin(); }, { signal });
      for (const t of ['pointerup', 'pointerleave']) el.addEventListener(t, letGo, { signal });
      for (const t of ['pointercancel', 'blur', 'contextmenu']) el.addEventListener(t, stop, { signal });
      el.addEventListener('keydown', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (!e.repeat) begin(); } }, { signal });
      el.addEventListener('keyup', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); letGo(); } }, { signal });
      // A screen reader sends a click with no press before it: that is already deliberate.
      el.addEventListener('click', e => { if (e.detail === 0 && e.isTrusted && !at) fire(el, 'confirm'); at = 0; }, { signal });
      el.setAttribute('aria-description', 'Press and hold to confirm');
    },

    field(el) {
      const input = el.querySelector('input, select, textarea, [data-ui=segmented]'), label = el.querySelector('label'), hint = [...el.children].find(c => c.localName === 'small' && c.dataset.part !== 'error');
      if (!input) return;
      if (label && !label.contains(input)) input.matches('[data-ui=segmented]') ? input.setAttribute('aria-labelledby', idOf(label)) : label.htmlFor = idOf(input);
      el.uiSync = () => {
        const message = el.dataset.error;
        let error = part(el, 'error');
        if (message && !error) { error = make('small', { 'data-part': 'error' }); el.append(error); }
        if (error) { error.textContent = message || ''; error.hidden = !message; }
        message ? input.setAttribute('aria-invalid', 'true') : input.removeAttribute('aria-invalid');
        const about = message ? error : hint;
        about ? input.setAttribute('aria-describedby', idOf(about)) : input.removeAttribute('aria-describedby');
      };
      el.uiSync();
    },

    ask(el, { signal }) {
      const text = el.querySelector('textarea'), button = el.querySelector('[data-part=send]') || only(el, 'button')[0];
      if (!text || !button) return;
      button.type = 'submit'; button.dataset.part = 'send'; if (!button.textContent.trim()) button.replaceChildren(icon('up'));
      if (!button.getAttribute('aria-label')) button.setAttribute('aria-label', 'Send');
      if (!text.getAttribute('aria-label') && !text.labels?.length) text.setAttribute('aria-label', text.placeholder || 'Message');
      text.rows = 1;
      const sync = () => { button.disabled = !text.value.trim(); };
      text.addEventListener('input', sync, { signal });
      text.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); if (text.value.trim()) el.requestSubmit(); } }, { signal });
      el.addEventListener('submit', e => { if (!text.value.trim()) e.stopImmediatePropagation(); setTimeout(sync); }, { signal, capture: true });
      sync();
    },

    // A conversation that follows its end until the reader scrolls up. el.follow() goes back to it.
    thread(el, { signal }) {
      let stick = true;
      const end = () => { if (stick) el.scrollTop = el.scrollHeight; };
      el.addEventListener('scroll', () => { stick = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }, { signal, passive: true });
      const size = new ResizeObserver(end), watch = () => [...el.children].forEach(c => size.observe(c));
      const added = new MutationObserver(() => { watch(); end(); });
      added.observe(el, { childList: true });
      size.observe(el); watch();
      signal.addEventListener('abort', () => { size.disconnect(); added.disconnect(); });
      el.follow = () => { stick = true; end(); };
      end();
    },

    list(el, ctx) {
      if (el.dataset.sortable != null) sortable(el, ctx);
      if (el.dataset.removable != null) removable(el, ctx);
    },
    item(el, ctx) {
      const list = el.parentElement;
      if (list?.dataset.ui !== 'list') return;
      const name = el.querySelector('b')?.textContent || el.textContent.trim().slice(0, 40);
      if (list.dataset.sortable != null && !part(el, 'grip')) el.prepend(make('button', { type: 'button', 'data-part': 'grip', 'aria-label': `Move ${name}`, 'aria-description': 'Drag, or use the arrow keys' }, icon('grip')));
      if (list.dataset.removable != null && !part(el, 'remove')) el.append(make('button', { type: 'button', 'data-part': 'remove', 'aria-label': `Remove ${name}` }, icon('x')));
    }
  };

  const rowsOf = list => only(list, '[data-ui=item]');
  function sortable(list, { signal, say }) {
    const report = (item, from) => { const to = rowsOf(list).indexOf(item); if (to !== from) fire(list, 'reorder', { item, from, to }); };
    let state;
    drag(list, {
      axis: 'y', filter: e => !!e.target.closest('[data-part=grip]'),
      start(e) {
        const item = e.target.closest('[data-ui=item]') || state?.item, rows = rowsOf(list), i = rows.indexOf(item);
        state.item = item; Object.assign(state, { rows, from: i, to: i, boxes: rows.map(r => ({ top: r.offsetTop, h: r.offsetHeight })), scroller: scrollerOf(list) });
        state.scrolled = state.scroller?.scrollTop || 0;
        list.dataset.sorting = ''; item.dataset.lifted = '';
        const edge = () => {
          if (!state?.scroller) return;
          const r = state.scroller.getBoundingClientRect(), zone = Math.min(60, r.height * .2), y = state.y;
          const push = y < r.top + zone ? (y - r.top - zone) / zone : y > r.bottom - zone ? (y - r.bottom + zone) / zone : 0;
          if (push) { state.scroller.scrollTop += clamp(push, -1, 1) * 10; state.follow(); }
          state.frame = requestAnimationFrame(edge);
        };
        state.frame = requestAnimationFrame(edge);
        state.follow = () => {
          const { rows, boxes, from } = state, first = boxes[0].top - boxes[from].top, last = boxes.at(-1).top + boxes.at(-1).h - boxes[from].top - boxes[from].h;
          const d = state.d + (state.scroller?.scrollTop || 0) - state.scrolled, v = d < first ? first + capped(d - first) : d > last ? last + capped(d - last) : d;
          state.v = v; rows[from].style.transform = `translateY(${v}px)`;
          const middle = boxes[from].top + v + boxes[from].h / 2;
          let to = from;
          boxes.forEach((b, n) => { if (n < from && middle < b.top + b.h / 2) to = Math.min(to, n); if (n > from && middle > b.top + b.h / 2) to = Math.max(to, n); });
          if (to === state.to) return;
          state.to = to;
          rows.forEach((r, n) => { if (n !== from) r.style.transform = n > from && n <= to ? `translateY(${-boxes[from].h}px)` : n < from && n >= to ? `translateY(${boxes[from].h}px)` : ''; });
        };
      },
      move(d, e) { state.d = d; state.y = e.clientY; state.follow(); },
      end({ speed, cancelled }) {
        const s = state; state = null; cancelAnimationFrame(s.frame);
        const to = cancelled ? s.from : s.to, { rows, boxes, from, item } = s;
        if (cancelled) rows.forEach((r, n) => { if (n !== from) r.style.transform = ''; });
        const rest = to > from ? boxes[to].top + boxes[to].h - boxes[from].top - boxes[from].h : boxes[to].top - boxes[from].top;
        spring(s.v || 0, rest, speed, v => { item.style.transform = `translateY(${v}px)`; }, () => {
          delete list.dataset.sorting; delete item.dataset.lifted;
          rows.forEach(r => { r.style.transform = ''; });
          if (to !== from && item.isConnected) { to > from ? rows[to].after(item) : rows[to].before(item); report(item, from); }
        });
      }
    }, signal);
    list.addEventListener('pointerdown', e => { const item = e.target.closest('[data-part=grip]')?.closest('[data-ui=item]'); if (item && !state) state = { item, d: 0 }; }, { signal, capture: true });
    list.addEventListener('keydown', e => {
      const grip = e.target.closest('[data-part=grip]'), dir = { ArrowUp: -1, ArrowDown: 1 }[e.key];
      if (!grip || !dir) return;
      e.preventDefault();
      const item = grip.closest('[data-ui=item]'), rows = rowsOf(list), from = rows.indexOf(item), next = rows[from + dir];
      if (!next) return;
      dir > 0 ? next.after(item) : next.before(item);
      grip.focus();
      say(`Moved to position ${from + dir + 1} of ${rows.length}`);
      report(item, from);
    }, { signal });
  }
  function removable(list, { signal }) {
    const leave = (item, x = 0, speed = 0) => {
      const index = rowsOf(list).indexOf(item), back = () => spring(x, 0, 0, v => { item.style.transform = v ? `translateX(${v}px)` : ''; });
      if (!fire(item, 'remove', { item, index })) return void back();
      if (!item.isConnected) return; // the tool drew the list again itself
      const focusNext = item.contains(item.getRootNode().activeElement) && rowsOf(list)[index + 1 < rowsOf(list).length ? index + 1 : index - 1];
      const shut = () => { if (focusNext) part(focusNext, 'remove')?.focus(); if (reduced()) return item.remove(); item.style.overflow = 'clip'; const h = item.offsetHeight; item.animate([{ height: h + 'px', minHeight: 0, opacity: x ? 0 : 1 }, { height: 0, minHeight: 0, paddingBlock: 0, opacity: 0 }], { duration: 200, easing: 'cubic-bezier(.19,1,.22,1)', fill: 'forwards' }).finished.then(() => item.remove()); };
      x ? spring(x, -item.offsetWidth, speed, v => { item.style.transform = `translateX(${v}px)`; }, shut, .24) : shut();
    };
    list.addEventListener('click', e => { const item = e.target.closest('[data-part=remove]')?.closest('[data-ui=item]'); if (item?.parentElement === list) leave(item); }, { signal });
    let item, x;
    list.addEventListener('pointerdown', e => { const hit = e.target.closest('[data-ui=item]'); if (hit) item = hit; }, { signal, capture: true });
    drag(list, {
      slop: 6, filter: e => e.target.closest('[data-ui=item]')?.parentElement === list && !e.target.closest('input, textarea, select, [data-part=grip], [data-part=combo]'),
      start() { x = 0; },
      move(d) { x = d > 0 ? capped(d) : d; item.style.transform = `translateX(${x}px)`; },
      end({ speed, cancelled, back }) {
        const el = item, at = x;
        if (!cancelled && at < 0 && !back && (speed < -.5 || -at > el.offsetWidth * .4)) leave(el, at, speed);
        else spring(at, 0, cancelled ? 0 : speed, v => { el.style.transform = v ? `translateX(${v}px)` : ''; });
      }
    }, signal);
  }
  const scrollerOf = el => { for (let n = el; n; n = n.parentElement || n.getRootNode().host) if (n.scrollHeight > n.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(n).overflowY)) return n; return null; };

  // ---------- tooltips ----------
  function tips(root, signal) {
    const tip = make('div', { 'data-float': true, 'data-part': 'tip', popover: 'manual', role: 'tooltip' });
    let owner, timer, warm = 0, muted, moved = 0;
    const show = (el, text, instant) => {
      clearTimeout(timer);
      if (!el.isConnected) return;
      owner = el; tip.textContent = text; root.append(tip);
      tip.toggleAttribute('data-instant', instant);
      if (!tip.matches(':popover-open')) tip.showPopover();
      place(tip, el, { side: 'top', align: 'center' });
    };
    const hide = () => { clearTimeout(timer); if (!owner) return; owner = null; warm = Date.now(); if (tip.isConnected) tip.hidePopover(); };
    const find = e => e.target.closest?.('[data-tip]');
    root.addEventListener('pointermove', e => {
      if (e.pointerType !== 'mouse' || e.buttons) return;
      const el = find(e);
      if (el === moved) return;
      moved = el; muted = null; clearTimeout(timer);
      if (!el) return hide();
      const now = !!owner || Date.now() - warm < 300;
      if (now) show(el, el.dataset.tip, true); else timer = setTimeout(() => { if (muted !== el) show(el, el.dataset.tip, false); }, 500);
    }, { signal });
    root.addEventListener('pointerleave', () => { moved = null; hide(); }, { signal });
    root.addEventListener('pointerdown', e => { muted = find(e); hide(); }, { signal, capture: true });
    root.addEventListener('focusin', e => { const el = find(e); if (el?.matches(':focus-visible')) show(el, el.dataset.tip, true); }, { signal });
    root.addEventListener('focusout', hide, { signal });
    window.addEventListener('scroll', () => { moved = null; hide(); }, { signal, capture: true, passive: true });
    signal.addEventListener('abort', () => { clearTimeout(timer); tip.remove(); });
    return (el, text) => { show(el, text, false); timer = setTimeout(hide, 1200); };
  }

  // ---------- toasts ----------
  function toaster(home, themed) {
    const box = make('section', { 'data-part': 'toaster', class: 'ui', popover: 'manual', 'aria-label': 'Notifications', 'aria-live': 'polite' });
    if (themed) box.style.cssText = themed.style.cssText;
    let list = [], open = false;
    const holds = new Set();
    const layout = () => {
      let y = 0;
      [...list].reverse().forEach((t, i) => {
        t.el.style.setProperty('--y', open ? `${-y}px` : `${-i * 9}px`); t.el.style.setProperty('--z', open ? 1 : 1 - i * .05);
        t.el.style.zIndex = 9 - i; t.el.toggleAttribute('data-behind', !open && i > 2); t.el.toggleAttribute('data-under', !open && i > 0);
        y += t.el.offsetHeight + 8;
      });
    };
    const run = t => { if (t.left === Infinity || holds.size || t.timer) return; t.from = Date.now(); t.timer = setTimeout(() => t.close(), t.left); };
    const pause = t => { if (!t.timer) return; clearTimeout(t.timer); t.timer = null; t.left -= Date.now() - t.from; };
    const hold = (why, on) => { on ? holds.add(why) : holds.delete(why); list.forEach(holds.size ? pause : run); };
    const spread = on => { open = on; hold('hover', on); layout(); };
    const stopper = new AbortController(), o = { signal: stopper.signal };
    box.addEventListener('pointerover', e => { if (e.pointerType === 'mouse') spread(true); }, o);
    box.addEventListener('pointerleave', e => { if (!e.buttons) spread(false); }, o);
    box.addEventListener('focusin', () => hold('focus', true), o); box.addEventListener('focusout', () => hold('focus', false), o);
    document.addEventListener('visibilitychange', () => hold('hidden', document.hidden), o);
    if (document.hidden) holds.add('hidden');

    function toast(text, { tone, action, onAction, duration = action ? 6000 : 4000, id } = {}) {
      const same = list.find(t => id ? t.id === id : !action && t.text === String(text) && t.tone === tone);
      const body = make('span', {}, String(text)), el = same?.el || make('div', { 'data-part': 'toast', 'data-enter': true });
      tone ? el.dataset.tone = tone : delete el.dataset.tone;
      el.replaceChildren(...tone === 'loading' ? [] : [icon(tone === 'danger' ? 'alert' : tone === 'info' ? 'info' : 'check')], body);
      if (tone === 'loading') { const s = make('i', { 'data-ui': 'spinner' }); s.style.borderColor = '#fff transparent #fff #fff'; el.prepend(s); duration = Infinity; }
      if (action) { const b = make('button', { type: 'button', 'data-part': 'action' }, action); b.onclick = () => { onAction?.(); t.close(); }; el.append(b); }
      const t = same || { el, close(speed) {
        if (!list.includes(t)) return;
        pause(t); list = list.filter(x => x !== t);
        if (speed) { el.style.transition = 'none'; spring(t.y, el.offsetHeight + 40, speed, v => { el.style.transform = `translate(-50%, ${v}px)`; }, () => el.remove(), .25); }
        else { el.dataset.leave = ''; setTimeout(() => el.remove(), 300); }
        if (!list.length) { open = false; holds.delete('hover'); setTimeout(() => { if (!list.length && box.isConnected) { box.hidePopover(); box.remove(); } }, 400); }
        holds.delete('focus'); layout(); list.forEach(run);
      } };
      pause(t); Object.assign(t, { id, text: String(text), tone, left: duration });
      if (!same) {
        if (!box.isConnected) (typeof home === 'function' ? home() : home).append(box);
        if (box.matches(':popover-open')) box.hidePopover(); // comes back above any dialog opened since
        box.showPopover();
        box.append(el); list.push(t);
        let base = 0;
        drag(el, {
          axis: 'y', filter: e => !e.target.closest('button'),
          start() { const m = new DOMMatrixReadOnly(getComputedStyle(el).transform); base = m.m42; t.y = base; el.dataset.dragging = ''; hold('press', true); },
          move(d) { t.y = base + (d < 0 ? capped(d) : d); el.style.transform = `translate(-50%, ${t.y}px)`; },
          end({ delta, speed, cancelled, back }) {
            delete el.dataset.dragging; hold('press', false);
            if (!cancelled && delta > 0 && !back && (delta > 45 || speed > .35)) t.close(Math.max(speed, .4)); else el.style.transform = '';
          }
        }, stopper.signal);
        el.offsetHeight; delete el.dataset.enter;
      }
      layout(); run(t);
      return { close: () => t.close(), update: (text, options) => toast(text, { ...options, id: t.id ||= `t${++ids}` }) };
    }
    toast.stop = () => { stopper.abort(); list.forEach(pause); list = []; box.remove(); };
    toast.theme = el => { box.style.cssText = el.style.cssText; };
    return toast;
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(String(text)); return true; } catch {}
    const t = make('textarea', { style: 'position:fixed;opacity:0' }), was = document.activeElement;
    t.value = text; document.documentElement.append(t); t.select();
    const ok = document.execCommand('copy');
    t.remove(); was?.focus?.({ preventScroll: true });
    return ok;
  }

  // ---------- mount ----------
  // Brings every part inside `root` to life and keeps watching, so parts added later work too.
  function mount(root, { theme: t, home } = {}) {
    const stopper = new AbortController(), { signal } = stopper;
    let current = theme(root, t);
    const live = make('div', { 'aria-live': 'polite', style: 'position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)' });
    const say = text => { if (!live.isConnected) root.append(live); live.textContent = ''; setTimeout(() => { live.textContent = text; }, 30); };
    const hint = tips(root, signal), ctx = { signal, say };
    watchLayers(signal);

    const upgrade = el => {
      if (done.has(el)) return;
      const name = el.localName === 'button' && el.dataset.ui === 'switch' ? '' : el.dataset.ui;
      if (el.dataset.tip && !el.getAttribute('aria-label') && !el.textContent.trim()) el.setAttribute('aria-label', el.dataset.tip);
      if (el.localName === 'button') {
        if (!el.hasAttribute('type') && !el.closest('form')) el.type = 'button';
        if (el.dataset.icon && !el.querySelector('[data-ui=icon]')) { const bare = !el.textContent.trim(); el.prepend(icon(el.dataset.icon)); if (bare) { el.dataset.square = ''; if (!el.getAttribute('aria-label')) el.setAttribute('aria-label', el.title || el.dataset.icon); } }
      }
      if (el.matches('input[type=range]')) range(el);
      if (Object.hasOwn(PARTS, name || '')) { done.add(el); el.uiTip = text => hint(el, text); try { PARTS[name](el, ctx); } catch (e) { console.warn(`[ui] ${name}:`, e); } }
      else if (name || el.dataset.icon || el.dataset.tip) done.add(el);
    };
    const PICK = '[data-ui], [data-icon], [data-tip], button, input[type=range]';
    const scan = node => { if (node.nodeType !== 1) return; if (node.matches(PICK)) upgrade(node); node.querySelectorAll(PICK).forEach(upgrade); };

    function range(el) {
      if (done.has(el)) return;
      done.add(el);
      const own = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
      const out = () => el.dataset.output && root.querySelector(el.dataset.output);
      const sync = () => { const min = +(el.min || 0), max = +(el.max || 100); el.style.setProperty('--v', (own.get.call(el) - min) / (max - min || 1)); const o = out(); if (o) o.textContent = own.get.call(el) + (el.dataset.unit || ''); };
      value(el, () => own.get.call(el), v => { own.set.call(el, v); sync(); });
      el.addEventListener('input', sync, { signal });
      // Pulled past its end, the track gives a little instead of hitting a wall.
      let stretch = 0, stop;
      const set = v => { stretch = v; const w = el.offsetWidth || 1; el.style.transformOrigin = v > 0 ? 'left' : 'right'; el.style.transform = v ? `scaleX(${1 + Math.abs(v) / w})` : ''; };
      let box;
      el.addEventListener('pointerdown', () => { stop?.(); set(0); box = el.getBoundingClientRect(); }, { signal });
      el.addEventListener('pointermove', e => { if (!box || !e.buttons || el.disabled || reduced()) return; const over = e.clientX > box.right ? e.clientX - box.right : e.clientX < box.left ? e.clientX - box.left : 0; set(capped(over) * .5); }, { signal });
      const release = () => { box = null; if (stretch) stop = spring(stretch, 0, 0, set, () => {}, .45); };
      for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, release, { signal, capture: true });
      sync();
    }

    const seen = new MutationObserver(list => {
      for (const m of list) {
        if (m.type === 'childList') m.addedNodes.forEach(n => n.isConnected && scan(n));
        else if (m.attributeName === 'data-loading') { const on = m.target.hasAttribute('data-loading'); m.target.toggleAttribute('aria-busy', on); if (on) m.target.setAttribute('aria-busy', 'true'); }
        else if (m.attributeName === 'data-name') { if (m.target.dataset.ui === 'icon') m.target.innerHTML = iconSvg(m.target.dataset.name); }
        else m.target.uiSync?.();
      }
    });
    scan(root);
    seen.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-value', 'data-error', 'data-loading', 'data-name'] });

    const find = sel => { try { return root.querySelector(sel); } catch { return null; } };
    root.addEventListener('click', async e => {
      const button = e.target.closest('[data-copy], [data-open]');
      if (!button) return;
      if (button.dataset.open) { const d = find(button.dataset.open); if (d?.showModal && !d.open) d.showModal(); }
      if (button.dataset.copy != null && !button.hasAttribute('data-copied')) {
        const from = /^[#.]\S+$/.test(button.dataset.copy) && find(button.dataset.copy);
        if (await copyText(from ? from.value ?? from.textContent : button.dataset.copy)) copied(button); else toast('Couldn’t copy', { tone: 'danger' });
      }
    }, { signal });
    function copied(button) {
      const was = [...button.childNodes], bare = button.hasAttribute('data-square'), soften = () => { if (!reduced()) button.childNodes.forEach(n => n.animate?.([{ opacity: 0, filter: 'blur(2px)' }, { opacity: 1, filter: 'none' }], 160)); };
      button.style.minWidth = button.offsetWidth + 'px'; button.dataset.copied = '';
      button.replaceChildren(icon('check'), ...bare ? [] : [make('span', {}, 'Copied')]); soften(); say('Copied');
      setTimeout(() => { button.replaceChildren(...was); button.style.minWidth = ''; delete button.dataset.copied; soften(); }, 1500);
    }

    // Forms never navigate the page they sit on, and say what is wrong next to the field.
    const check = el => { const field = el.closest('[data-ui=field]'); if (!field) return; el.checkValidity() ? delete field.dataset.error : field.dataset.error = el.dataset.message || el.validationMessage; };
    root.addEventListener('submit', e => {
      e.preventDefault();
      const bad = [...e.target.elements].filter(el => el.willValidate && !el.checkValidity());
      [...e.target.elements].forEach(el => el.willValidate && check(el));
      if (bad.length) { e.stopImmediatePropagation(); bad[0].focus(); if (!bad[0].closest('[data-ui=field]')) bad[0].reportValidity(); }
    }, { signal, capture: true });
    const quiet = f => { if (f.matches?.('form')) f.noValidate = true; f.querySelectorAll?.('form').forEach(x => { x.noValidate = true; }); };
    quiet(root);
    root.addEventListener('focusin', e => { const f = e.target.closest?.('form'); if (f) f.noValidate = true; }, { signal });
    root.addEventListener('input', e => { if (e.target.closest?.('[data-ui=field]')?.dataset.error && e.target.willValidate) check(e.target); }, { signal });

    const toast = toaster(home || root, root);
    return {
      toast,
      theme(next) { current = theme(root, next); toast.theme(root); return current; },
      // await busy(button, promise): no double press, no flash, and the button keeps its size.
      async busy(button, work) {
        if (button.hasAttribute('data-loading')) return;
        const from = Date.now();
        button.dataset.loading = '';
        try { return await (typeof work === 'function' ? work() : work); }
        finally { const ms = Date.now() - from; if (ms > 150 && ms < 450) await new Promise(r => setTimeout(r, 450 - ms)); delete button.dataset.loading; }
      },
      confirm({ title = 'Are you sure?', body = '', action = 'Continue', cancel = 'Cancel', tone } = {}) {
        const yes = make('button', { 'data-ui': 'button', 'data-variant': tone === 'danger' ? 'danger' : 'primary', 'data-close': 'yes' }, action), no = make('button', { 'data-ui': 'button', 'data-close': 'no' }, cancel);
        const d = make('dialog', { 'data-ui': 'dialog', role: 'alertdialog' }, make('h2', {}, title), ...body ? [make('p', {}, body)] : [], make('div', { 'data-part': 'footer' }, no, yes));
        root.append(d); scan(d); d.showModal(); (tone === 'danger' ? no : yes).focus({ focusVisible: false });
        return new Promise(resolve => d.addEventListener('close', () => { resolve(d.returnValue === 'yes'); setTimeout(() => d.remove(), 300); }, { once: true }));
      },
      stop() { layers.slice().forEach(l => root.contains(l.el) && l.close()); stopper.abort(); seen.disconnect(); toast.stop(); live.remove(); }
    };
  }

  return { mount, theme, cleanTheme, toaster, icon, copyText, contrast, readable, icons: Object.keys(ICONS), themes: { radius: Object.keys(RADIUS), density: Object.keys(DENSITY), mode: MODES } };
})();
