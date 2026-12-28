// Tries a panel app for the agent, in the hidden page. The app runs in a frame of
// its own, with no network, no Chrome and none of the person's data: every call it
// makes is answered with an example from the agent, or fails as it can for them.
const WIDTH = 380, FOLD = 640, LIMIT = 1560, TIMEOUT = 25_000;

const sorted = value => Array.isArray(value) ? value.map(sorted)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

// How the agent names a call: "notes:notes.read", "page.run", "chrome.tabs.query".
const nameOf = (method, params) => method === 'integration' ? `${params.integrationId}:${params.operationId}`
  : method === 'chrome' ? 'chrome.' + params.path : method;

/** @param {{ answers?: { call: string, input?: unknown, output?: unknown, error?: string }[], capabilities?: string[], notes: string[] }} trial */
export function answering({ answers = [], capabilities = [], notes }) {
  const saved = new Map(), used = new Map(), calls = [];
  const note = text => { if (!notes.includes(text)) notes.push(text); };
  // An answer for this exact input goes first. Several for one call come in order, and the last one stays.
  function example(name, input) {
    const all = answers.filter(a => a.call === name);
    const exact = all.filter(a => a.input !== undefined && same(a.input, input));
    const pool = exact.length ? exact : all.filter(a => a.input === undefined);
    if (!pool.length) return;
    const key = name + (exact.length ? JSON.stringify(sorted(input)) : ''), n = used.get(key) ?? 0;
    used.set(key, n + 1);
    return pool[Math.min(n, pool.length - 1)];
  }
  function stored(method, [keys] = []) {
    if (method === 'set') { for (const [key, value] of Object.entries(keys)) saved.set('chrome:' + key, value); return; }
    if (method === 'remove') { for (const key of [keys].flat()) saved.delete('chrome:' + key); return; }
    const fallback = keys && typeof keys === 'object' && !Array.isArray(keys) ? keys : {};
    const names = keys == null ? [...saved.keys()].filter(k => k.startsWith('chrome:')).map(k => k.slice(7))
      : typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
    return Object.fromEntries(names.map(k => [k, saved.get('chrome:' + k) ?? fallback[k]]).filter(([, v]) => v !== undefined));
  }
  /** @param {string} method @param {Record<string, any>} [params] */
  function answer(method, params = {}) {
    if (method === 'log') { if (params.level === 'error') note('The app reported: ' + params.message); return; }
    if (method === 'subscribe') return;
    if (method === 'store.get') return saved.get(params.key);
    if (method === 'store.set') return void saved.set(params.key, structuredClone(params.value));
    if (method === 'store.remove') return void saved.delete(params.key);
    const [, storage] = /^storage\.(?:local|sync)\.(get|set|remove)$/.exec(method === 'chrome' ? params.path : '') ?? [];
    if (storage) return stored(storage, params.args);
    const name = nameOf(method, params), input = method === 'integration' ? params.input : method === 'chrome' ? params.args : params;
    calls.push(method === 'integration' ? `${name} ${JSON.stringify(input)}` : name);
    if (method === 'integration' && !capabilities.includes('api:' + name)) {
      note(`The app does not declare "api:${name}", so this call is refused.`);
      throw new Error('ACCESS_DENIED');
    }
    const found = example(name, input);
    if (found?.error) throw new Error(found.error);
    if (found) return structuredClone(found.output);
    // With no page to work with, an app gets this error for the person too.
    if (method === 'page.run' || method === 'page.read') throw new Error('NO_PAGE');
    note(`No example answers ${name}, so the call failed.`);
    throw new Error('PROVIDER_FAILURE');
  }
  return { answer, calls };
}

export function tryApp({ tool, answers, steps = [] }) {
  const notes = [], { answer, calls } = answering({ answers, capabilities: tool.capabilities, notes });
  const el = document.createElement('iframe');
  el.src = 'trial.html';
  el.style.cssText = `width:${WIDTH}px;height:${FOLD}px;border:0`;
  return new Promise((resolve, reject) => {
    const finish = (settle, value) => {
      clearTimeout(timer);
      removeEventListener('message', listen);
      el.remove();
      settle(value);
    };
    const timer = setTimeout(() => finish(reject, new Error('The app did not answer. Look for a loop that never ends.')), TIMEOUT);
    async function listen({ source, data }) {
      if (source !== el.contentWindow || !data) return;
      const send = message => source.postMessage(message, '*');
      if (data.type === 'ready') {
        const css = await (await fetch(new URL('ui/ui.css', import.meta.url))).text();
        send({ type: 'run', tool });
        send({ type: 'trial', steps, css, limit: LIMIT });
      }
      if (data.type === 'rpc') {
        let reply;
        try { reply = { ok: true, result: answer(data.method, data.params) }; } catch (e) { reply = { ok: false, error: e.message }; }
        send({ type: 'reply', seq: data.seq, ...reply });
      }
      if (data.type === 'tried') finish(resolve, { picture: data.picture, text: data.text, error: data.error, fold: FOLD, notes, calls });
    }
    addEventListener('message', listen);
    document.body.append(el);
    // Nobody sees this page, so Chrome gives the frame no size until it is asked for one.
    el.getBoundingClientRect();
  });
}
