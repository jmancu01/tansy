import { checkActions } from '../shared/integrations/store.ts';
import { CAPABILITIES, EVENTS, actionCapability, checkRetired, readerCapability } from './capabilities.js';
import { readPage } from './readers.js';
import { parseTool } from './parse.js';
import { sp } from './brand.js';
import { toolIcon } from './tool-icons.js';
import { callIntegration } from '../shared/integrations/dispatch.ts';
import { infer, getSettings } from './ai.js';
import { nextHtmlApp, readHtmlApps, writeHtmlApps } from '../shared/catalog.ts';
import { pageOn } from '../branded/pages.ts';

let local, session;
const get = async (key, fallback) => (await local.get(key))[key] ?? fallback;

// Serialize lifecycle changes separately from storage writes. A failed save
// must not block the next command, and tools may log while starting.
function serialQueue() {
  let tail = Promise.resolve();
  return fn => {
    const result = tail.then(fn);
    tail = result.catch(() => {});
    return result;
  };
}
const lifecycle = serialQueue(), write = serialQueue();
const update = (area, key, fn, fallback = {}) => write(async () => {
  const value = (await area.get(key))[key] ?? fallback;
  const next = fn(value) ?? value;
  await area.set({ [key]: next });
  return next;
});

const userScriptsReady = async () => { try { await chrome.userScripts.getScripts(); return true; } catch { return false; } };
const notify = data => chrome.runtime.sendMessage({ to: 'panel', ...data }).catch(() => {});

// ---------- offscreen ----------
let creating;
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html', reasons: ['IFRAME_SCRIPTING'], justification: 'Runs background tools in a sandbox'
  });
}
export async function offscreen(message) {
  creating ??= ensureOffscreen().finally(() => { creating = null; });
  await creating;
  for (let i = 0; i < 20; i++) {
    const r = await chrome.runtime.sendMessage({ to: 'offscreen', ...message }).catch(() => undefined);
    if (r !== undefined) return r;
    await new Promise(res => setTimeout(res, 50));
  }
  throw new Error('Offscreen page did not answer');
}

// ---------- logs ----------
async function log(id, level, message) {
  const entry = { id, level, message, time: Date.now() };
  await update(session, 'logs', l => [...l, entry].slice(-200), []);
  notify({ type: 'log', entry });
  bridge('/report', { entries: [entry] }).catch(() => {});
}

// ---------- tool lifecycle ----------
function validateId(id) {
  // IDs are also dictionary keys, menu/alarm prefixes and storage namespaces.
  if (typeof id !== 'string' || !id.trim() || Object.hasOwn(Object.prototype, id) ||
      id.includes('::') || id.endsWith(':') || /[\u0000-\u001f]/.test(id)) throw new Error('Invalid tool ID');
}
const getTool = async id => {
  validateId(id);
  const tool = (await readHtmlApps())[id];
  if (!tool) throw new Error('No such tool');
  return { ...tool, ...parseTool(tool.html) };
};
const permissionsFor = cap => (chrome.runtime.getManifest().optional_permissions || [])
  .filter(name => name.split('.')[0] === cap);

async function missingCaps(t) {
  const ok = (await get('approved', {}))[t.id] || [];
  const { permissions } = await chrome.permissions.getAll();
  return t.capabilities.filter(c => !ok.includes(c) || permissionsFor(c).some(p => !permissions.includes(p)));
}
async function approve({ id, capabilities, updatedAt }) {
  const t = await getTool(id);
  if ((updatedAt != null && t.updatedAt !== updatedAt) || !Array.isArray(capabilities) ||
      capabilities.some(c => !t.capabilities.includes(c))) throw new Error('Tool changed. Review its permissions again.');
  const permissions = capabilities.flatMap(permissionsFor);
  if (permissions.length && !await chrome.permissions.contains({ permissions }))
    throw new Error('Chrome permissions were not granted.');
  return update(local, 'approved', a => { a[id] = [...new Set([...(a[id] || []), ...capabilities])]; });
}

let sources; // Chrome injects a shared file only once per page, even across worlds.
export async function pageScripts(t, token) {
  sources ??= Promise.all(['ui/ui.js', 'ui/ui.css', 'sdk.js'].map(async file => {
    const response = await fetch(chrome.runtime.getURL(file));
    if (!response.ok) throw new Error('Could not load ' + file);
    return response.text();
  })).catch(error => { sources = null; throw error; });
  const [uiSource, uiStyles, sdkSource] = await sources;
  const hasUI = t.ui || /\b(toast|confirm|busy|copy)\b/.test(t.code);
  const meta = { id: t.id, token, name: t.name, ui: t.ui, markup: t.markup, theme: t.theme, errors: t.errors, css: hasUI ? uiStyles : '', ...(t.ui && { icon: toolIcon(t.icon, 'page', 18, t.art), mark: sp.mark(20) }) };
  return [{ code: `${hasUI ? uiSource : ''}\n${sdkSource}\n__tansySdk.startPage(${JSON.stringify(meta)}, async function (tk, root, chrome) {\n${t.code}\n});` }];
}
const scriptId = id => 'tool:' + id;
const worldId = id => 'ts-tool-' + encodeURIComponent(id);
// Retain the original keys for generated IDs (UUIDs, cli:file and
// template:file). A custom ID must not be able to name a parent namespace.
const dataPrefix = id => {
  if (/^(cli|template):[^:]+$/.test(id) || (!id.includes(':') && !['cli', 'template'].includes(id)))
    return 'data:' + id + ':';
  return 'tool-data:' + encodeURIComponent(id) + ':';
};

async function registerPage(t, token) {
  if (!await userScriptsReady()) throw new Error('Turn on "Allow User Scripts" for Tansy in chrome://extensions.');
  const id = scriptId(t.id), world = 'USER_SCRIPT';
  await chrome.userScripts.configureWorld({ worldId: worldId(t.id), messaging: true });
  const js = await pageScripts(t, token);
  const script = { id, matches: t.matches, js, runAt: t.runAt, world, worldId: worldId(t.id) };
  const [prior] = await chrome.userScripts.getScripts({ ids: [id] });
  if (prior) await chrome.userScripts.update([script]);
  else await chrome.userScripts.register([script]);
  return { script, prior };
}

async function injectPage(t, script) {
  const tabs = await chrome.tabs.query({ url: t.matches });
  let count = 0;
  await Promise.all(tabs.map(async tab => {
    const [r] = await chrome.userScripts.execute({
      target: { tabId: tab.id }, js: script.js, world: script.world, worldId: script.worldId
    }).catch(() => []);
    if (r?.error) await log(t.id, 'error', r.error);
    else if (r) count++;
  }));
  return count;
}

async function cleanup(id, surface, keepScript = false) {
  if (surface === 'page' && await userScriptsReady()) {
    const ids = [scriptId(id)];
    if (!keepScript && (await chrome.userScripts.getScripts({ ids })).length)
      await chrome.userScripts.unregister({ ids });
    const code = `document.dispatchEvent(new CustomEvent(${JSON.stringify('tansy-stop-' + id)}))`;
    const tabs = await chrome.tabs.query({});
    await Promise.allSettled(tabs.map(tab => chrome.userScripts.execute({
      target: { tabId: tab.id }, js: [{ code }], world: 'USER_SCRIPT', worldId: worldId(id)
    })));
    if (!keepScript) await chrome.userScripts.resetWorldConfiguration(worldId(id));
  }
  if (surface === 'background' && await chrome.offscreen.hasDocument()) await offscreen({ op: 'close', id });
  for (const a of await chrome.alarms.getAll()) if (a.name.startsWith(id + '::')) await chrome.alarms.clear(a.name);
  for (const menuId of (await get('menus', {}))[id] || []) await chrome.contextMenus.remove(menuId).catch(() => {});
  const ruleIds = (await get('rules', {}))[id] || [];
  if (ruleIds.length) await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: ruleIds });
  await update(local, 'menus', m => { delete m[id]; });
  await update(local, 'rules', m => { delete m[id]; });
  await update(session, 'subs', s => { for (const path in s) delete s[path][id]; });
}

async function checkCode(t) {
  const { error } = await offscreen({ op: 'check', code: t.code });
  if (error) {
    await log(t.id, 'error', 'Syntax error: ' + error);
    throw new Error('Syntax error: ' + error);
  }
}

// The token changes on every activation. Cache only the metadata needed by RPC,
// never grants or code, so each call can check live permissions without loading
// every app and its previous revision.
const instances = new Map();
function remember({ id, name, capabilities, matches }, token) {
  const entry = { id, name, capabilities, matches, token };
  instances.set(id, entry);
  return entry;
}

// Commit a revision and its permission/running state together. If saving
// fails, the existing instance and its token must still work.
function commitRuntime(state, changes) {
  if (!changes) return local.set(state);
  const { tools, ...rest } = changes;
  return writeHtmlApps(tools, { ...state, ...rest });
}

async function activate(t, changes) {
  checkRetired(t.capabilities);
  const { id, surface, markup, code, theme, errors } = t;
  const tool = { markup, code, theme, errors };
  const token = crypto.randomUUID();
  const { running = {}, tokens = {}, deferredPages = {} } = await local.get(['running', 'tokens', 'deferredPages']);
  // Let Chrome validate a replacement before disturbing the live copy.
  const page = surface === 'page' && await registerPage(t, token);
  try {
    delete deferredPages[id];
    const state = { running: { ...running, [id]: true }, tokens: { ...tokens, [id]: token }, deferredPages };
    await commitRuntime(state, changes);
    remember(t, token);
  } catch (error) {
    if (page?.prior) await chrome.userScripts.update([page.prior]);
    else if (page) await chrome.userScripts.unregister({ ids: [scriptId(id)] });
    throw error;
  }
  try {
    if (running[id]) await cleanup(id, surface, !!page);
    const tabs = page ? await injectPage(t, page.script) : undefined;
    if (surface === 'background') {
      const r = await offscreen({ op: 'open', id, token, tool });
      if (r.error) throw new Error(r.error);
    }
    return { tabs, surface, token, tool };
  } catch (error) {
    await stop(id);
    throw error;
  }
}

// Kept in memory only: it says where the person has been.
const showCard = (id, site, open) => update(session, 'cards', cards => {
  const sites = (cards[id] ||= {});
  if (open) sites[site] = true; else delete sites[site];
});
// Whoever starts an app wants to see it, on the page in front of them.
async function showHere({ id, surface, ui }) {
  if (surface !== 'page' || !ui) return;
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (URL.canParse(tab?.url ?? '')) await showCard(id, new URL(tab.url).host, true);
}

async function run(id, updatedAt, owner) {
  const t = await getTool(id);
  if (updatedAt != null && updatedAt !== t.updatedAt) throw new Error('Tool changed. Review its permissions again.');
  checkRetired(t.capabilities); // Before asking for the rest of its access.
  const missing = await missingCaps(t);
  if (missing.length) return { needsApproval: missing, name: t.name, sites: t.matches, updatedAt: t.updatedAt };
  await checkCode(t);
  await showHere(t);
  const result = await activate(t);
  if (t.surface === 'panel' && owner) {
    await update(session, 'panelOwners', owners => { owners[id] = owner; });
  }
  // Keep every open library in sync, including runs started in other windows.
  notify({ type: 'changed' });
  return result;
}

async function stop(id, changes, deferRevision, updated) {
  validateId(id);
  const tools = await readHtmlApps();
  const { running = {}, tokens = {}, deferredPages = {} } = await local.get(['running', 'tokens', 'deferredPages']);
  delete running[id];
  delete tokens[id];
  if (deferRevision === undefined) delete deferredPages[id];
  else deferredPages[id] = deferRevision;
  await commitRuntime({ running, tokens, deferredPages }, changes);
  instances.delete(id);
  if (!tools[id] || tools[id].surface === 'panel') await update(session, 'panelOwners', owners => { delete owners[id]; });
  await cleanup(id, tools[id]?.surface);
  // An update that needs new access: the panel asks again if the app is open.
  notify({ type: 'stopped', id, updated });
}

function checkRevision(before, expected) {
  if (expected != null && before?.updatedAt !== expected)
    throw new Error('Tool changed or was removed. Reopen the current version and try again.');
}

async function save({ id, html, source, from, updatedAt: expected }, operation = 'edit') {
  const restoring = operation === 'restore';
  if (restoring && !Number.isFinite(expected)) throw new Error('A revision is required to restore an app.');
  id ??= crypto.randomUUID();
  validateId(id);
  const tools = await readHtmlApps();
  const before = tools[id];
  checkRevision(before, expected);
  if (operation !== 'sync' && (before?.source === 'cli' || source === 'cli'))
    throw new Error('Edit a copy of this synced app instead.');
  if (restoring) {
    if (!before.previous) throw new Error('No previous version.');
    html = before.previous.html;
  }
  if (!restoring && !from && before && before.html === html) return { id, updatedAt: before.updatedAt };
  const parsed = parseTool(html);
  checkRetired(parsed.capabilities);
  await checkActions(parsed.capabilities);
  await checkCode({ id, code: parsed.code });
  const { name, description, surface, capabilities } = parsed;
  const app = nextHtmlApp(before, {
    id, html, source: source || before?.source || 'chat', from, name, description, surface, capabilities
  }, restoring);
  const { updatedAt } = app;
  if (!before) await erase(id); // A new app never inherits what a deleted one saved.
  tools[id] = app;
  const { approved = {}, running = {} } = await local.get(['approved', 'running']);
  const previousGrants = approved[id] || [];
  // "pages" was allowed for the sites of that version. A new site asks again.
  let previous;
  try { previous = before && parseTool(before.html); } catch { /* Saved by an older Tansy. */ }
  const moreSites = !!before && parsed.matches.some(pattern => !previous?.matches.includes(pattern));
  approved[id] = previousGrants.filter(c => capabilities.includes(c) && !(c === 'pages' && moreSites));

  if (before && running[id]) {
    const next = { ...app, ...parsed };
    const expanded = surface !== previous?.surface ||
      (moreSites && (surface === 'page' || capabilities.includes('pages')));
    if (expanded || (await missingCaps(next)).length) {
      await stop(id, { tools, approved }, undefined, true);
    } else {
      try {
        await activate(next, { tools, approved });
      } catch (error) {
        // A sandbox may fail after Chrome accepted the registration and the
        // replacement was persisted. Restore the last working definition.
        if ((await readHtmlApps())[id]?.updatedAt === updatedAt) {
          tools[id] = before;
          approved[id] = previousGrants;
          await writeHtmlApps(tools, { approved });
          await activate({ ...before, ...previous }).catch(e => log(id, 'error', e.message));
        }
        throw error;
      }
      notify({ type: 'reloaded', id });
    }
  } else {
    await writeHtmlApps(tools, { approved });
  }
  notify({ type: 'changed' });
  return { id, updatedAt };
}

// With `undo`, a lock the panel holds while it offers to take this back, the
// saved data stays on disk until then. It can be too large for a message.
async function remove(id, expected, undo, fromSync = false) {
  validateId(id);
  const tools = await readHtmlApps();
  checkRevision(tools[id], expected);
  if (!fromSync && tools[id]?.source === 'cli') throw new Error('Remove this app from your synced folder.');
  if (!tools[id]) return;
  const { approved = {}, running = {}, deferredPages = {}, deletedApps = {} } =
    await local.get(['approved', 'running', 'deferredPages', 'deletedApps']);
  if (undo) {
    deletedApps[id] = {
      undo, app: tools[id], approved: approved[id],
      running: !!running[id] || Object.hasOwn(deferredPages, id)
    };
    eraseAfter(id, undo);
  }
  delete tools[id];
  delete approved[id];
  await stop(id, { tools, approved, deletedApps });
  if (!undo) await storageShim(id, 'clear');
  notify({ type: 'changed' });
}

async function erase(id, undo) {
  const deletedApps = await get('deletedApps', {});
  if (!deletedApps[id] || (undo && deletedApps[id].undo !== undo)) return;
  await storageShim(id, 'clear');
  delete deletedApps[id];
  await local.set({ deletedApps });
}
// The lock is free once the offer is gone or the panel that made it closed.
function eraseAfter(id, undo) {
  void navigator.locks.request('undo:' + undo, () => lifecycle(() => erase(id, undo))).catch(console.warn);
}
// The request ends with the worker, so each start asks again.
async function resumeErasing() {
  for (const [id, { undo }] of Object.entries(await get('deletedApps', {}))) eraseAfter(id, undo);
}

// Undo of a removal: the same revision and grants, over the data it left. A
// page or background app that was on starts again; the panel reopens its own.
async function putBack(id, undo) {
  validateId(id);
  const tools = await readHtmlApps();
  if (tools[id]) throw new Error('This app is already in your library.');
  const { approved = {}, deferredPages = {}, deletedApps = {} } =
    await local.get(['approved', 'deferredPages', 'deletedApps']);
  if (!undo || deletedApps[id]?.undo !== undo) throw new Error('This app can no longer be restored.');
  const { app, approved: grants, running } = deletedApps[id];
  const { surface, updatedAt } = app;
  delete deletedApps[id];
  tools[id] = app;
  if (grants) approved[id] = grants;
  const start = running && surface !== 'panel';
  const wait = start && surface === 'page' && !await userScriptsReady();
  if (wait) deferredPages[id] = updatedAt;
  await writeHtmlApps(tools, { approved, deferredPages, deletedApps });
  if (start && !wait) {
    try {
      const tool = await getTool(id);
      if (!(await missingCaps(tool)).length) await activate(tool);
    } catch (error) { await log(id, 'error', error.message); }
  }
  notify({ type: 'changed' });
}

// ---------- tool RPC ----------
const BLOCKED = new Set(['tabs.sendMessage', 'tabs.connect']);

async function callChrome(t, path, args) {
  const parts = path.split('.');
  const method = parts.pop();
  const ns = parts.join('.');
  if (ns === 'storage.local' || ns === 'storage.sync') return storageShim(t.id, method, args[0]);
  const cap = parts[0];
  if (!t.approved.includes(cap) || !Object.hasOwn(CAPABILITIES, cap)) throw new Error(`Add "${cap}" to the tool's capabilities to use chrome.${path}`);
  if (!(ns === cap || /^system\.(cpu|memory|display)$/.test(ns)) || BLOCKED.has(path) || !/^[a-zA-Z]+$/.test(method) || ['constructor', 'valueOf', 'toString'].includes(method)) throw new Error(`chrome.${path} is not allowed`);
  const target = parts.reduce((o, k) => o?.[k], chrome);
  if (typeof target?.[method] !== 'function') throw new Error(`chrome.${path} does not exist`);
  const prefix = t.id + '::';

  if (path === 'tabs.create' || path === 'tabs.update' || path === 'windows.create') {
    for (const url of [args.at(-1)?.url].flat().filter(Boolean)) {
      if (/^\s*(javascript|chrome-extension|data):/i.test(url)) throw new Error('That kind of URL is not allowed');
    }
  }
  if (path === 'alarms.create') {
    const [name, info] = typeof args[0] === 'string' ? args : ['', args[0]];
    return chrome.alarms.create(prefix + name, info);
  }
  if (path === 'alarms.clear' || path === 'alarms.get') {
    const a = await target[method](prefix + (args[0] || ''));
    return a?.name ? { ...a, name: a.name.slice(prefix.length) } : a;
  }
  if (path === 'alarms.getAll' || path === 'alarms.clearAll') {
    const mine = (await chrome.alarms.getAll()).filter(a => a.name.startsWith(prefix));
    if (method === 'clearAll') { for (const a of mine) await chrome.alarms.clear(a.name); return true; }
    return mine.map(a => ({ ...a, name: a.name.slice(prefix.length) }));
  }
  if (path === 'contextMenus.create') {
    const props = { ...args[0], id: prefix + (args[0].id || crypto.randomUUID()) };
    if (props.parentId != null) props.parentId = prefix + props.parentId;
    await chrome.contextMenus.remove(props.id).catch(() => {});
    await new Promise((res, rej) => chrome.contextMenus.create(props, () => chrome.runtime.lastError ? rej(new Error(chrome.runtime.lastError.message)) : res()));
    await update(local, 'menus', m => { m[t.id] = [...new Set([...(m[t.id] || []), props.id])]; });
    return props.id.slice(prefix.length);
  }
  if (path === 'contextMenus.update') {
    const changes = { ...args[1] };
    if (changes.parentId != null) changes.parentId = prefix + changes.parentId;
    return target.update(prefix + args[0], changes);
  }
  if (path === 'contextMenus.remove') return target.remove(prefix + args[0]);
  if (path === 'contextMenus.removeAll') {
    for (const id of (await get('menus', {}))[t.id] || []) await chrome.contextMenus.remove(id).catch(() => {});
    return;
  }
  if (path === 'notifications.create') {
    const [name, options] = typeof args[0] === 'string' ? args : [crypto.randomUUID(), args[0]];
    const id = await chrome.notifications.create(prefix + name, { type: 'basic', title: t.name, message: '', ...options, iconUrl: chrome.runtime.getURL('icons/128.png') });
    return id.slice(prefix.length);
  }
  if (path === 'notifications.clear' || path === 'notifications.update') return target[method](prefix + args[0], ...args.slice(1));
  if (path === 'notifications.getAll') {
    const all = await target[method]();
    return Object.fromEntries(Object.entries(all).filter(([id]) => id.startsWith(prefix)).map(([id, v]) => [id.slice(prefix.length), v]));
  }
  if (cap === 'declarativeNetRequest') {
    const rules = await get('rules', {});
    const mine = rules[t.id] || [];
    if (method === 'getDynamicRules') return (await target[method](...args)).filter(r => mine.includes(r.id));
    if (method !== 'updateDynamicRules') throw new Error('Only dynamic rules are supported');
    const { addRules = [], removeRuleIds = [] } = args[0];
    const next = new Set(mine.filter(id => !removeRuleIds.includes(id)));
    const other = new Set((await target.getDynamicRules()).map(r => r.id).filter(id => !mine.includes(id)));
    for (const id of [...removeRuleIds, ...addRules.map(r => r.id)]) {
      if (other.has(id)) throw new Error('This rule belongs to another tool');
    }
    for (const r of addRules) next.add(r.id);
    await target[method](args[0]);
    await update(local, 'rules', m => { m[t.id] = [...next]; });
    return;
  }
  return target[method](...args);
}

async function storageShim(id, method, arg) {
  const prefix = dataPrefix(id);
  if (method === 'set') return local.set(Object.fromEntries(Object.entries(arg).map(([k, v]) => [prefix + k, v])));
  if (method === 'remove') return local.remove([arg].flat().map(k => prefix + k));
  const keys = async () => (await local.getKeys()).filter(k => k.startsWith(prefix));
  if (method === 'get') {
    const defaults = arg != null && typeof arg === 'object' && !Array.isArray(arg) ? arg : {};
    const query = arg == null ? await keys() :
      (defaults === arg ? Object.keys(arg) : [arg].flat()).map(k => prefix + k);
    const values = await local.get(query);
    const mine = Object.fromEntries(Object.entries(values).map(([k, v]) => [k.slice(prefix.length), v]));
    return { ...defaults, ...mine };
  }
  if (method === 'clear') return local.remove(await keys());
  throw new Error('Unsupported storage method');
}

function rpc(token, method, params) {
  // Serialize writes that own Chrome resources with stop, remove and update.
  // Streaming and network calls must never hold the lifecycle queue.
  const call = () => authenticatedCall(token, method, params);
  if (['stop', 'subscribe', 'store.set', 'store.remove'].includes(method) ||
      (method === 'chrome' && /^(storage|contextMenus|alarms|declarativeNetRequest)\./.test(params?.path))) return lifecycle(call);
  return call();
}

async function authenticatedCall(token, method, params = {}) {
  if (!token || typeof token !== 'string') throw new Error('This tool is not running');
  // Read one revision. An old instance must never inherit a replacement's grants.
  const { tokens = {}, running, approved } = await local.get(['tokens', 'running', 'approved']);
  const id = Object.keys(tokens).find(k => tokens[k] === token);
  if (!id || !running?.[id]) throw new Error('This tool is not running');
  let instance = instances.get(id);
  if (instance?.token !== token) {
    // A restarted service worker has an empty cache. Recheck the token after
    // reading the catalog in case another instance started during that read.
    const app = (await readHtmlApps())[id];
    if (!app || (await get('tokens', {}))[id] !== token) throw new Error('This tool is not running');
    instance = remember({ ...app, ...parseTool(app.html) }, token);
  }
  const t = { ...instance, approved: (approved?.[id] || []).filter(c => instance.capabilities.includes(c)) };
  const need = cap => { if (!t.approved.includes(cap)) throw new Error(`This tool needs the "${cap}" capability`); };
  const key = dataPrefix(id) + params.key;

  switch (method) {
    case 'chrome': return callChrome(t, params.path, params.args || []);
    case 'subscribe': {
      const cap = params.path.split('.')[0];
      need(cap);
      if (!eventPaths.has(params.path)) throw new Error('Unsupported event');
      await update(session, 'subs', s => { (s[params.path] ||= {})[id] = true; });
      return;
    }
    case 'store.get': return (await local.get(key))[key];
    case 'store.set': return local.set({ [key]: params.value });
    case 'store.remove': return local.remove(key);
    // Whether the card of this app is open on a site. Closed until the person opens it.
    case 'card': {
      const site = String(params.host).slice(0, 255);
      if (params.open === undefined) return !!(await session.get('cards')).cards?.[id]?.[site];
      await showCard(id, site, params.open === true);
      return;
    }
    case 'log': return log(id, params.level, params.message);
    case 'stop': return stop(id);
    case 'fetch': {
      need('network');
      const url = new URL(params.url);
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only http and https URLs can be fetched');
      const { bridgePort = 7717 } = await get('settings', {});
      if (/^(127\.|0\.0\.0\.0$|\[::|(.+\.)?localhost\.?$)/.test(url.hostname) && ['7717', String(bridgePort)].includes(url.port)) throw new Error('Tools cannot call the CLI bridge');
      const r = await fetch(url, { ...params.options, credentials: 'omit' });
      return { ok: r.ok, status: r.status, body: await r.text(), headers: Object.fromEntries(r.headers) };
    }
    case 'ai': {
      need('ai');
      const { provider } = await local.get('provider');
      const settings = await getSettings();
      if (!settings.provider && provider) settings.provider = provider === 'claude' ? 'claude-code' : provider;
      return infer({ settings }, { prompt: String(params.prompt), system: params.system });
    }
    case 'integration': {
      need(actionCapability(params.integrationId, params.operationId));
      const live = async () => {
        const now = await local.get(['tokens', 'running']);
        return now.tokens?.[id] === token && !!now.running?.[id];
      };
      return callIntegration(t, live, params);
    }
    case 'page.run': {
      need('pages');
      const target = t.matches.includes('<all_urls>')
        ? { tabId: params.tabId ?? (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id }
        : await pageOn(t.matches, params.tabId ?? undefined);
      const world = params.world === 'MAIN' ? { world: 'MAIN' } : { world: 'USER_SCRIPT', worldId: 'ts-run-' + encodeURIComponent(id) };
      const [r] = await chrome.userScripts.execute({ target, js: [{ code: params.code }], ...world });
      if (r.error) throw new Error(r.error);
      return r.result;
    }
    case 'page.read': {
      need(readerCapability(params.name));
      return readPage(params.name, params.tabId);
    }
    default: throw new Error('Unknown method ' + method);
  }
}

// ---------- events ----------
const eventPaths = new Set([...EVENTS, 'alarms.onAlarm', 'contextMenus.onClicked',
  'notifications.onClicked', 'commands.onCommand', 'omnibox.onInputEntered']);
const ports = new Map();
function connect(port) {
  if (!ports.has(port.name)) ports.set(port.name, new Set());
  const connections = ports.get(port.name);
  connections.add(port);
  port.onDisconnect.addListener(() => {
    connections.delete(port);
    if (!connections.size) ports.delete(port.name);
  });
}

async function deliver(id, path, args) {
  const { tokens, approved, running } = await local.get(['tokens', 'approved', 'running']);
  const token = tokens?.[id];
  if (!token || !running?.[id] || !approved?.[id]?.includes(path.split('.')[0])) return;
  for (const p of ports.get(token) || []) {
    try { p.postMessage({ path, args }); } catch { /* Tab closed during delivery. */ }
  }
  chrome.runtime.sendMessage({ to: 'frames', id, token, path, args }).catch(() => {});
}
async function broadcast(path, args) {
  const subs = (await session.get('subs')).subs?.[path] || {};
  for (const id in subs) await deliver(id, path, args);
}
const owned = (path, full, args) => {
  const [id, ...rest] = String(full).split('::');
  return deliver(id, path, args(rest.join('::')));
};

// Keep listener identities stable across optional permission changes.
const listeners = new Map(EVENTS.map(path => [path, (...args) => {
  if (path !== 'webRequest.onCompleted' || args[0].tabId >= 0) void broadcast(path, args);
}]));
function registerEvents() {
  for (const [path, listener] of listeners) {
    const [ns, name] = path.split('.');
    const event = chrome[ns]?.[name];
    if (!event || event.hasListener(listener)) continue;
    if (path === 'webRequest.onCompleted') event.addListener(listener, { urls: ['<all_urls>'] });
    else event.addListener(listener);
  }
}

async function revoked({ permissions = [] }) {
  const tools = await readHtmlApps();
  const { running = {}, approved = {} } = await local.get(['running', 'approved']);
  const removed = new Set(permissions.map(p => p.split('.')[0]));
  for (const id of Object.keys(approved)) approved[id] = approved[id].filter(c => !removed.has(c));
  await local.set({ approved });
  for (const id of Object.keys(running)) {
    if (tools[id]?.capabilities.some(c => removed.has(c))) await stop(id);
  }
}

// ---------- CLI bridge ----------
async function bridge(path, body) {
  const { bridgeToken, bridgePort = 7717 } = await get('settings', {});
  if (!bridgeToken) return null;
  if (!/^\d{1,5}$/.test(bridgePort)) throw new Error('Invalid folder sync port');
  const r = await fetch(`http://127.0.0.1:${bridgePort}${path}`, {
    signal: AbortSignal.timeout(5000), redirect: 'error',
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', 'x-tansy-token': bridgeToken },
    body: body && JSON.stringify(body)
  });
  if (!r.ok) throw new Error(r.status === 401 ? 'Wrong pairing code' : `Bridge error ${r.status}`);
  return r.json();
}

let syncing = false;
async function sync() {
  if (syncing) return;
  syncing = true;
  try {
    const { bridgeToken } = await get('settings', {});
    if (!bridgeToken) return;
    const data = await bridge('/tools');
    if (!Array.isArray(data?.tools) || data.tools.some(item => !item?.file || typeof item.html !== 'string'))
      throw new Error('Invalid tool list from folder sync');
    await lifecycle(async () => {
      if ((await get('settings', {})).bridgeToken !== bridgeToken) return;
      const tools = await readHtmlApps();
      const seen = new Set();
      for (const { file, html } of data.tools) {
        const id = 'cli:' + file;
        seen.add(id);
        if (tools[id]?.html === html) continue;
        await save({ id, html, source: 'cli' }, 'sync').catch(e => log(id, 'error', e.message));
      }
      for (const id in tools) if (tools[id].source === 'cli' && !seen.has(id)) await remove(id, undefined, undefined, true);
    });
  } finally { syncing = false; }
}

// ---------- restore ----------
// Reloading an unpacked extension can temporarily disable user scripts.
// Keep the intended revision, revoke the old token and only reactivate an
// unchanged page app once Chrome grants access and all capabilities match.
async function resumePages() {
  if (!await userScriptsReady()) return false;
  const { deferredPages: deferred = {}, running = {} } = await local.get(['deferredPages', 'running']);
  const apps = await readHtmlApps();
  const scripts = await chrome.userScripts.getScripts();
  // Migrate old HTML registrations and sweep orphaned ones without touching apps.
  const ids = scripts.filter(s =>
    (s.worldId?.startsWith('ts-') && Object.hasOwn(apps, s.id)) ||
    (s.id.startsWith('tool:') && (!running[s.id.slice(5)] || apps[s.id.slice(5)]?.surface !== 'page'))
  ).map(s => s.id);
  if (ids.length) await chrome.userScripts.unregister({ ids });
  if (!Object.keys(deferred).length) return true;
  for (const [id, revision] of Object.entries(deferred)) {
    const app = apps[id];
    try {
      if (app?.surface === 'page' && app.updatedAt === revision) {
        const tool = await getTool(id);
        if (!(await missingCaps(tool)).length) {
          await activate(tool);
          continue;
        }
      }
      await stop(id);
    } catch (error) {
      await stop(id).catch(console.warn);
      await log(id, 'error', error.message);
    }
  }
  notify({ type: 'changed' });
  return true;
}

async function restore() {
  const { running = {}, settings = {} } = await local.get(['running', 'settings']);
  const scriptsReady = await resumePages();
  for (const id of Object.keys(running)) {
    try {
      const t = await getTool(id);
      if (t.surface === 'panel' || (await missingCaps(t)).length) await stop(id);
      else if (t.surface === 'page' && !scriptsReady) await stop(id, undefined, t.updatedAt);
      else await activate(t);
    } catch (error) {
      await stop(id).catch(console.warn);
      await log(id, 'error', error.message);
    }
  }
  if (settings.bridgeToken) await offscreen({ op: 'poll', enabled: true });
}

// ---------- messages ----------
const answer = (promise, reply) => promise.then(result => reply({ ok: true, result }), e => reply({ ok: false, error: e.message }));

// Chrome may discard a panel document before its final pagehide message
// reaches the worker. Match document IDs so another window keeps its tools.
// Chrome gives none for a side panel: its address then stands for all of them.
async function status() {
  const tools = await readHtmlApps();
  const { running = {}, tokens = {} } = await local.get(['running', 'tokens']);
  const { panelOwners = {} } = await session.get('panelOwners');
  const owners = Object.keys(panelOwners);
  const live = new Set(owners.length ? (await chrome.runtime.getContexts({})).flatMap(c => [c.documentId, c.documentUrl]) : []);
  for (const id of Object.keys(running)) {
    const missingOwner = tools[id]?.surface === 'panel' && (!panelOwners[id] || !live.has(panelOwners[id]));
    if (!tools[id] || !tokens[id] || missingOwner) {
      await stop(id);
      delete running[id];
    }
  }
  const stale = owners.filter(id => !running[id] || tools[id]?.surface !== 'panel');
  if (stale.length) await update(session, 'panelOwners', map => { for (const id of stale) delete map[id]; });
  return { userScripts: await userScriptsReady(), running, tools };
}

// A check must never start an app or grant it access. Check syntax in the
// sandbox and distinguish a live registration from verified user behavior.
async function checkApp(id, updatedAt) {
  const app = await getTool(id);
  checkRevision(app, updatedAt);
  await checkCode(app);
  const missing = await missingCaps(app);
  const { running } = await status();
  if (!running[id]) return { state: 'stopped', missing };
  if (missing.length) throw new Error('This running app needs permission review.');
  if (app.surface === 'page') {
    if (!await userScriptsReady()) throw new Error('Allow User Scripts to check this app.');
    const [script] = await chrome.userScripts.getScripts({ ids: [scriptId(id)] });
    if (script?.worldId !== worldId(id)) throw new Error('The page script is not registered.');
    return { state: 'registered', missing };
  }
  if (app.surface === 'background' && await offscreen({ op: 'has', id }) !== true)
    throw new Error('The background app is not loaded.');
  return { state: app.surface === 'panel' ? 'panel' : 'background', missing };
}

// Calls from chat tools use the same lifecycle queue as panel commands.
export function chatToolCommand(type, m) {
  switch (type) {
    case 'checkApp': return lifecycle(() => checkApp(m.id, m.updatedAt));
    case 'save': return lifecycle(() => save(m));
    case 'remove': return lifecycle(() => remove(m.id, m.updatedAt, m.undo));
    default: throw new Error('Unknown chat tool command');
  }
}

function onMessage(m, sender, reply) {
  if (!m || m.to || sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) return;
  const ops = {
    rpc: () => rpc(m.token, m.method, m.params),
    'bridge-tick': sync,
    resumePages: () => lifecycle(resumePages),
    status: () => lifecycle(async () => {
      const result = await status();
      return m.summary ? { running: result.running } : result;
    }),
    checkApp: () => chatToolCommand(m.type, m),
    save: () => chatToolCommand(m.type, m),
    restoreApp: () => lifecycle(() => save({ id: m.id, updatedAt: m.updatedAt }, 'restore')),
    run: () => lifecycle(() => run(m.id, m.updatedAt, sender.documentId ?? sender.url)),
    stop: () => lifecycle(() => stop(m.id)),
    remove: () => chatToolCommand(m.type, m),
    putBack: () => lifecycle(() => putBack(m.id, m.undo)),
    approve: () => lifecycle(() => approve(m)),
    pair: async () => {
      if (!(await get('settings', {})).bridgeToken) throw new Error('Missing pairing code');
      await offscreen({ op: 'poll', enabled: true });
      await sync();
    },
    unpair: async () => {
      if (await chrome.offscreen.hasDocument()) await offscreen({ op: 'poll', enabled: false });
      return bridge('/quit', {});
    }
  };
  if (!Object.hasOwn(ops, m.type)) return;
  answer(Promise.resolve().then(ops[m.type]), reply);
  return true;
}

// Called synchronously by the WXT worker so events can wake it.
export function registerToolRuntime() {
  ({ local, session } = chrome.storage);
  instances.clear();
  chrome.runtime.onUserScriptConnect?.addListener(connect);
  chrome.runtime.onUserScriptMessage?.addListener((m, sender, reply) => {
    if (String(m?.token).startsWith('linked:')) return; // shared/linked-visits.ts answers
    answer(rpc(m?.token, m?.method, m?.params), reply);
    return true;
  });
  chrome.runtime.onMessage.addListener(onMessage);
  registerEvents();
  void resumeErasing().catch(console.warn);
  chrome.permissions.onAdded.addListener(registerEvents);
  chrome.permissions.onRemoved.addListener(changes => {
    void lifecycle(() => revoked(changes)).catch(console.warn);
  });
  chrome.alarms.onAlarm.addListener(a => owned('alarms.onAlarm', a.name, name => [{ ...a, name }]));
  chrome.contextMenus.onClicked.addListener((info, tab) => owned('contextMenus.onClicked', info.menuItemId, menuItemId => [{ ...info, menuItemId }, tab]));
  chrome.notifications.onClicked.addListener(full => owned('notifications.onClicked', full, name => [name]));
  chrome.commands.onCommand.addListener((name, tab) => broadcast('commands.onCommand', [name, tab]));
  chrome.omnibox.onInputEntered.addListener(text => broadcast('omnibox.onInputEntered', [text]));
  let restoring;
  return () => restoring ??= lifecycle(restore).finally(() => { restoring = null; });
}
