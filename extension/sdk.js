// Runtime given to every tool, in the sandbox page, after ui/ui.js.
// <full> The linked runtime leaves out these parts: see extension/trim.ts.
// Also loaded into user-script worlds.
// </full>
globalThis.__tansySdk = (() => {
  // `ui` gives back the mounted design system, or makes one the first time a tool without a card needs it.
  function api(call, listen, ui, extra) {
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
    const proxy = path => new Proxy(function () {}, {
      get(_, p) {
        if (typeof p === 'symbol' || p === 'then') return undefined;
        if (/\.on[A-Z]\w*$/.test(path)) {
          if (p === 'addListener') return fn => subscribe(path, fn);
          if (p === 'removeListener') return fn => { listeners[path] = (listeners[path] || []).filter(f => f !== fn); };
        }
        return proxy(path ? `${path}.${p}` : p);
      },
      apply(_, __, args) {
        const cb = typeof args.at(-1) === 'function' ? args.pop() : null;
        const result = call('chrome', { path, args });
        if (cb) result.then(cb, e => tk.log('error', e.message));
        return result;
      }
    });
    // </full>
    const show = a => a instanceof Error ? a.message : typeof a === 'string' ? a : JSON.stringify(a);
    const tk = {
      // <full>
      chrome: proxy(''),
      // </full>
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
      page: {
        // <full>
        run: (code, opts = {}) => call('page.run', { code: String(code), ...opts }),
        // </full>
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

    let card, root = null, ui, bare;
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
    const dock = () => {
      let host = document.getElementById('tansy-dock');
      if (!host) {
        host = document.createElement('div');
        host.id = 'tansy-dock';
        host.style.cssText = 'all:initial;position:fixed;right:0;bottom:0;z-index:2147483647;pointer-events:none';
        const sr = host.attachShadow({ mode: 'open' });
        const box = document.createElement('div');
        box.style.cssText = 'display:flex;flex-direction:column;gap:12px;box-sizing:border-box;max-height:100vh;overflow:auto;padding:24px 16px 24px 32px;scrollbar-width:none' /* room for the shadows */;
        sr.append(box);
        (document.body || document.documentElement).append(host);
      }
      return host.shadowRoot.firstElementChild;
    };
    const { tk, emit, cleanup } = api(send, listen, getUI, {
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
    });
    if (meta.ui) {
      card = document.createElement('div');
      card.dataset.tool = meta.id;
      card.style.pointerEvents = 'auto';
      const sr = shadow(card), box = document.createElement('div');
      box.innerHTML = `<style>
        .tool-card { width: 280px; background: var(--surface); border-radius: var(--r-l); box-shadow: var(--float); overflow: hidden; }
        .tool-card > header { display: flex; align-items: center; padding: 8px 8px 8px 16px; } .tool-card > header > span { flex: 1; font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .tool-card > header > button { color: var(--ink-2); }
        .tool-body { padding: 4px 16px 16px; max-height: 60vh; overflow: auto; overscroll-behavior: contain; }</style>
        <header><span></span><button data-ui="button" data-variant="ghost" data-size="small" data-icon="minus" data-a="min" aria-label="Minimise" aria-expanded="true"></button><button data-ui="button" data-variant="ghost" data-size="small" data-icon="x" data-a="close" aria-label="Stop tool"></button></header><div class="tool-body"></div>`;
      box.className = 'tool-card';
      sr.append(box);
      sr.querySelector('header > span').textContent = meta.name;
      root = sr.querySelector('.tool-body');
      root.innerHTML = meta.markup;
      // Keep typing inside the card from triggering the page's own shortcuts.
      for (const type of ['keydown', 'keyup', 'keypress']) card.addEventListener(type, e => e.stopPropagation());
      sr.querySelector('[data-a=min]').onclick = e => { root.hidden = !root.hidden; e.currentTarget.setAttribute('aria-expanded', !root.hidden); };
      sr.querySelector('[data-a=close]').onclick = () => send('stop', {});
      // querySelector/getElementById on `root` should work like on a document.
      root.getElementById = id => root.querySelector('#' + CSS.escape(id));
      dock().append(card);
      ui = __ui.mount(box, { theme: meta.theme, home: sr });
    }
    document.addEventListener(stopEvent, () => { stopped = true; cleanup(); ui?.stop(); card?.remove(); bare?.remove(); port?.disconnect(); }, { once: true });
    run(tk, root, tk.chrome).catch(e => {
      if (stopped) return;
      tk.log('error', e.message);
      if (root) root.append(failed(e));
    });
  }

  // The details are in the log and the chat offers to fix it.
  // </full>
  // Shown in the tool itself, in words.
  function failed(e) {
    const note = document.createElement('div');
    note.dataset.ui = 'note'; note.dataset.tone = 'danger';
    note.textContent = 'This tool ran into a problem: ' + e.message;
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
