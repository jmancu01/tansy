// Runtime given to every tool, in the sandbox page, after ui/ui.js.
// <full> The linked runtime leaves out these parts: see extension/trim.ts.
// Also loaded into user-script worlds.
// </full>
globalThis.__tansySdk = (() => {
  // A failed call carries a short code, which apps compare. A person reads this instead: see errors.js.
  const ERRORS = {
    ACCESS_DENIED: 'Your account does not have access to this.',
    AUTH_EXPIRED: 'Your sign-in ended. Sign in to the service again, then try once more.',
    SITE_CLOSED: 'Open the site in a tab, sign in there, then try again.',
    NO_PAGE: 'Open a page this app works on, then try again.',
    OFFLINE: 'You are offline. Check your connection, then try again.',
    PROVIDER_FAILURE: 'The service did not answer. Wait a moment, then try again.',
    WRITE_UNKNOWN: 'It is not clear whether this was saved. Check before you try again.',
    DECLINED: 'You declined this request.',
    PANEL_CLOSED: 'Open the Tansy panel to approve this, then try again.',
    START: 'This app could not start.',
    OTHER: 'Something went wrong. Try again.',
  };
  const NAMED = { 'Request declined.': 'DECLINED', 'Open the Tansy panel to approve this write.': 'PANEL_CLOSED' };
  const ours = new WeakSet(); // errors worded by Tansy, in English
  // `own` has the sentences of an app in another language, which never get an English one among them.
  function why(e, own) {
    const say = code => own ? own[code] ?? own.OTHER ?? ERRORS[code] : ERRORS[code];
    const text = String(e?.message ?? e ?? '').trim(), code = NAMED[text] ?? text;
    if (Object.hasOwn(ERRORS, code)) return say(code);
    // Text without a space is a code, and one that names a JavaScript value is a bug: neither helps a person.
    if (!/\s/.test(text) || (e instanceof Error && e.name !== 'Error') || (own && ours.has(e))) return say('OTHER');
    return /[.!?…]$/.test(text) ? text : text + '.';
  }

  // <full>
  // Whether a later call could do better. A list or a text shows what it holds. An object can just as well
  // say that it was refused or cut short, so only the app knows, and one with nothing but empty lists found nothing.
  async function final(value, keep) {
    if (value == null || value === '' || (Array.isArray(value) && !value.length)) return false;
    if (typeof value !== 'object' || Array.isArray(value)) return !keep || !!await keep(value);
    const lists = Object.values(value).filter(Array.isArray);
    return !!keep && !(lists.length && lists.every(list => !list.length)) && !!await keep(value);
  }
  const CACHED = 'tansy:cached', MOST = 60;
  // </full>
  // `ui` gives back the mounted design system, or makes one the first time a tool without a card needs it.
  function api(send, listen, ui, extra, errors) {
    const call = (method, params) => send(method, params).catch(e => { if (e instanceof Error) ours.add(e); throw e; });
    const cleanups = [];
    let emit;
    // <full>
    const listeners = Object.create(null);
    const subscribe = (path, fn) => {
      (listeners[path] ||= []).push(fn);
      listen();
      call('subscribe', { path }).catch(e => tk.log('error', e.message));
    };
    emit = (path, args) => (listeners[path] || []).forEach(fn => {
      try { fn(...args); } catch (e) { tk.log('error', e.message); }
    });
    // </full>
    const proxy = path => new Proxy(function () {}, {
      get(_, p) {
        if (typeof p === 'symbol' || p === 'then') return undefined;
        // <full>
        if (/\.on[A-Z]\w*$/.test(path)) {
          if (p === 'addListener') return fn => subscribe(path, fn);
          if (p === 'removeListener') return fn => { listeners[path] = (listeners[path] || []).filter(f => f !== fn); };
        }
        // </full>
        return proxy(path ? `${path}.${p}` : p);
      },
      apply(_, __, args) {
        const cb = typeof args.at(-1) === 'function' ? args.pop() : null;
        const result = call('chrome', { path, args });
        if (cb) result.then(cb, e => tk.log('error', e.message));
        return result;
      }
    });
    const show = a => a instanceof Error ? a.message : typeof a === 'string' ? a : JSON.stringify(a);
    const tk = {
      chrome: proxy(''),
      log: (...a) => {
        const level = a.length > 1 && ['info', 'warn', 'error'].includes(a[0]) ? a.shift() : 'info';
        return call('log', { level, message: a.map(show).join(' ').slice(0, 2000) }).catch(() => {});
      },
      store: {
        get: async (key, fallback) => (await call('store.get', { key })) ?? fallback,
        set: (key, value) => call('store.set', { key, value }),
        remove: key => call('store.remove', { key })
      },
      // <full>
      fetch: async (url, options) => {
        const r = await call('fetch', { url: String(url), options });
        return { ...r, text: async () => r.body, json: async () => JSON.parse(r.body) };
      },
      // </full>
      integration: integrationId => ({
        call: (operationId, input = {}) => call('integration', { integrationId, operationId, input })
      }),
      // <full>
      ai: (prompt, system) => call('ai', { prompt, system }),
      // </full>
      // <full>
      why: e => why(e, errors),
      // Keeps an answer that is final: see above. Anything else is asked again.
      async cached(key, load, { minutes = 60, keep } = {}) {
        const fresh = async () => Object.entries(await tk.store.get(CACHED, {})).filter(([, one]) => one.until > Date.now());
        const saved = (await fresh()).find(([name]) => name === String(key));
        if (saved) return saved[1].value;
        const value = await load();
        if (await final(value, keep)) {
          const kept = [...(await fresh()).filter(([name]) => name !== String(key)), [String(key), { value, until: Date.now() + minutes * 60000 }]];
          await tk.store.set(CACHED, Object.fromEntries(kept.slice(-MOST)));
        }
        return value;
      },
      available: () => {}, // Only a card on a page can be out of place.
      // </full>
      page: {
        run: (code, opts = {}) => call('page.run', { code: String(code), ...opts }),
        read: (name, opts = {}) => call('page.read', { ...opts, name })
      },
      // <full>
      stop: () => call('stop', {}),
      // </full>
      onCleanup: fn => cleanups.push(fn),
      toast: (text, options) => ui().toast(text, options),
      confirm: options => ui().confirm(options),
      busy: (button, work) => ui().busy(button, work),
      async copy(text) { await __ui.copyText(text) ? tk.toast('Copied') : tk.toast('Couldn’t copy', { tone: 'danger' }); },
      // <full>
      async pickColor() {
        if (!window.EyeDropper) throw new Error('EyeDropper is not available here.');
        return (await new EyeDropper().open()).sRGBHex;
      },
      // </full>
      ...extra
    };
    const cleanup = () => cleanups.splice(0).forEach(fn => { try { fn(); } catch {} });
    return { tk, emit, cleanup };
  }

  // <full>
  // ---- page surface (user script world) ----
  function startPage(meta, run) {
    const send = async (method, params) => {
      if (stopped) throw new Error('This tool is not running');
      const r = await chrome.runtime.sendMessage({ token: meta.token, method, params });
      if (!r?.ok) throw new Error(r?.error || 'Tansy did not answer');
      return r.result;
    };
    let port, stopped = false;
    const listen = () => {
      if (port || stopped) return;
      port = chrome.runtime.connect({ name: meta.token });
      port.onMessage.addListener(m => emit(m.path, m.args));
      port.onDisconnect.addListener(() => { port = null; if (!stopped) setTimeout(listen, 500); });
    };
    const stopEvent = `tansy-stop-${meta.id}`;
    document.dispatchEvent(new CustomEvent(stopEvent)); // replace an older copy

    let card, item, shelf, place = () => {}, root = null, ui, bare;
    let useful = true, opened = false;
    // Same styles in every tool; a shadow root keeps the page's own out.
    const shadow = host => { const sr = host.attachShadow({ mode: 'open' }), style = document.createElement('style'); style.textContent = meta.css; sr.append(style); return sr; };
    const getUI = () => {
      if (ui) return ui;
      bare = document.createElement('div');
      bare.style.cssText = 'all:initial;position:fixed;z-index:2147483647';
      const inner = document.createElement('div');
      shadow(bare).append(inner);
      document.documentElement.append(bare);
      return ui = __ui.mount(inner, { theme: meta.theme });
    };
    // One Tansy button per page for every app with a card. Each app runs in a world of its own and they
    // share only this element, so its attributes are the state and anyone can arrange it.
    const dock = () => {
      let host = document.getElementById('tansy-dock');
      if (!host) {
        host = document.createElement('div');
        host.id = 'tansy-dock';
        // Above the corner, where sites keep their own chat button and mail its reply bar.
        host.style.cssText = 'all:initial;position:fixed;right:0;bottom:0;z-index:2147483647;pointer-events:none';
        const sr = shadow(host), box = document.createElement('div');
        sr.append(Object.assign(document.createElement('style'), { textContent: `
          .dock { display: flex; flex-direction: column; align-items: flex-end; max-height: 100vh; overflow: auto; padding: 24px 16px 84px 32px; scrollbar-width: none; }
          .dock > * { flex: none; }
          .menu, .open { pointer-events: auto; background: var(--surface); box-shadow: var(--float); }
          .menu { display: flex; flex-direction: column; width: 240px; margin-bottom: 12px; padding: 6px; border-radius: var(--r-l); }
          .menu button { display: flex; align-items: center; gap: 10px; min-height: var(--h); padding: 0 10px; border: 0; border-radius: var(--r-m); background: none; box-shadow: none; justify-content: flex-start; font-weight: 400; text-align: start; }
          .menu button:hover { background: var(--fill); }
          .menu span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          .menu svg { flex: none; color: var(--ink-2); }
          .open { display: grid; place-items: center; width: 40px; height: 40px; min-height: 0; padding: 0; border: 0; border-radius: 50%; }
          .open[hidden] { display: none; }
          .dock :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }` }), box);
        box.className = 'dock';
        box.innerHTML = `<div class="menu" id="menu" hidden></div><button class="open" type="button" aria-expanded="false" hidden>${meta.mark}</button>`;
        __ui.theme(box, {});
        const menu = box.querySelector('.menu'), open = box.querySelector('.open');
        const show = on => { menu.hidden = !on; open.setAttribute('aria-expanded', on); };
        open.onclick = () => {
          const items = [...menu.children].filter(item => !item.hidden);
          if (items.length === 1) return items[0].click();
          show(menu.hidden);
          if (!menu.hidden) items[0]?.focus();
        };
        menu.onclick = () => show(false);
        box.onkeydown = e => { if (e.key === 'Escape' && !menu.hidden) { e.stopPropagation(); show(false); open.focus(); } };
        document.addEventListener('pointerdown', e => { if (!e.composedPath().includes(host)) show(false); }, true);
        (document.body || document.documentElement).append(host);
      }
      return host.shadowRoot.querySelector('.dock');
    };
    // The button is there while it has something to open, and says what.
    const arrange = box => {
      const items = [...box.querySelectorAll('.menu > button')].filter(item => !item.hidden), open = box.querySelector('.open');
      open.hidden = !items.length;
      const label = items.length === 1 ? `Open ${items[0].textContent}` : 'Open your Tansy apps';
      open.setAttribute('aria-label', label);
      open.title = label;
      if (items.length === 1) open.removeAttribute('aria-controls'); else open.setAttribute('aria-controls', 'menu');
      if (!items.length) box.querySelector('.menu').hidden = true;
    };
    const { tk, emit, cleanup } = api(send, listen, getUI, {
      available: on => { useful = !!on; place(); },
      pickElement: () => new Promise(resolve => {
        const box = document.createElement('div');
        box.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #111;box-shadow:0 0 0 1.5px #fff;border-radius:6px';
        document.documentElement.append(box);
        const inDock = e => e.composedPath().some(n => n.id === 'tansy-dock');
        const move = e => { if (inDock(e)) return; const r = e.target.getBoundingClientRect(); Object.assign(box.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' }); };
        const done = el => { box.remove(); removeEventListener('mousemove', move, true); removeEventListener('click', click, true); removeEventListener('keydown', key, true); resolve(el); };
        const click = e => { if (inDock(e)) return; e.preventDefault(); e.stopImmediatePropagation(); done(e.target); };
        const key = e => { if (e.key === 'Escape') done(null); };
        tk.onCleanup(() => done(null));
        addEventListener('mousemove', move, true); addEventListener('click', click, true); addEventListener('keydown', key, true);
      })
    }, meta.errors);
    if (meta.ui) {
      card = document.createElement('div');
      card.dataset.tool = meta.id;
      card.style.pointerEvents = 'auto';
      const sr = shadow(card), box = document.createElement('div');
      box.innerHTML = `<style>
        .tool-card { width: 280px; margin-bottom: 12px; background: var(--surface); border-radius: var(--r-l); box-shadow: var(--float); overflow: hidden; }
        .tool-card > header { display: flex; align-items: center; padding: 8px 8px 8px 16px; } .tool-card > header > span { flex: 1; font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .tool-card > header > button { color: var(--ink-2); }
        .tool-body { padding: 4px 16px 16px; max-height: min(60vh, calc(100vh - 180px)); overflow: auto; overscroll-behavior: contain; }</style>
        <header><span></span><button data-ui="button" data-variant="ghost" data-size="small" data-icon="x" data-a="close" aria-label="Close"></button></header><div class="tool-body"></div>`;
      box.className = 'tool-card';
      sr.append(box);
      sr.querySelector('header > span').textContent = meta.name;
      root = sr.querySelector('.tool-body');
      root.innerHTML = meta.markup;
      // Keep typing inside the card from triggering the page's own shortcuts.
      for (const type of ['keydown', 'keyup', 'keypress']) card.addEventListener(type, e => e.stopPropagation());
      item = document.createElement('button');
      item.type = 'button';
      item.dataset.item = meta.id;
      item.innerHTML = meta.icon;
      item.append(Object.assign(document.createElement('span'), { textContent: meta.name }));
      shelf = dock();
      place = () => { box.hidden = !(opened && useful); item.hidden = opened || !useful; arrange(shelf); };
      // The worker remembers it for this site until Chrome closes.
      const open = on => { opened = on; place(); send('card', { host: location.host, open: on }).catch(() => {}); };
      item.onclick = () => { open(true); (root.querySelector('button, input, select, textarea, a[href]') ?? sr.querySelector('[data-a=close]')).focus({ preventScroll: true }); };
      sr.querySelector('[data-a=close]').onclick = () => { open(false); shelf.querySelector('.open').focus({ preventScroll: true }); };
      send('card', { host: location.host }).then(on => { opened = !!on; place(); }, () => {});
      // querySelector/getElementById on `root` should work like on a document.
      root.getElementById = id => root.querySelector('#' + CSS.escape(id));
      shelf.querySelector('.menu').before(card);
      shelf.querySelector('.menu').append(item);
      place();
      ui = __ui.mount(box, { theme: meta.theme, home: sr });
    }
    document.addEventListener(stopEvent, () => { stopped = true; cleanup(); ui?.stop(); card?.remove(); item?.remove(); if (shelf) arrange(shelf); bare?.remove(); port?.disconnect(); }, { once: true });
    run(tk, root, tk.chrome).catch(e => {
      if (stopped) return;
      tk.log('error', e.message);
      if (root) root.append(failed(e, meta.errors));
    });
  }

  // The details are in the log and the chat offers to fix it.
  // </full>
  // Shown in the tool itself, in words.
  function failed(e, errors) {
    const note = document.createElement('div');
    note.dataset.ui = 'note'; note.dataset.tone = 'danger';
    note.textContent = `${errors?.START ?? ERRORS.START} ${why(e, errors)}`;
    return note;
  }

  return {
    api,
    failed,
    // <full>
    startPage,
    // </full>
  };
})();
