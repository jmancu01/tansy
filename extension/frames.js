// Host side of sandboxed tool frames (used by the side panel and the offscreen page).

const frames = new Map(); // toolId -> {el, token}

export function openFrame(container, id, token, tool, onReady = undefined) {
  closeFrame(id);
  const el = document.createElement('iframe');
  el.src = 'sandbox.html';
  el.allow = 'clipboard-write';
  frames.set(id, { el, token, tool, onReady });
  container.append(el);
  return el;
}

export function closeFrame(id) {
  frames.get(id)?.el.remove();
  frames.delete(id);
}

export const hasFrame = id => frames.has(id);

addEventListener('message', async ({ source, data }) => {
  const entry = [...frames.values()].find(f => f.el.contentWindow === source);
  if (!entry || !data) return;
  if (data.type === 'ready' && !entry.started) {
    entry.started = true;
    source.postMessage({ type: 'run', tool: entry.tool }, '*');
    entry.onReady?.();
  }
  if (data.type === 'rpc' && entry.started) {
    const r = await chrome.runtime.sendMessage({ type: 'rpc', token: entry.token, method: data.method, params: data.params })
      .catch(error => ({ ok: false, error: error.message }));
    if (entry.el.contentWindow !== source) return;
    source.postMessage({ type: 'reply', seq: data.seq, ...r }, '*');
  }
});

chrome.runtime.onMessage.addListener(m => {
  if (m?.to !== 'frames') return;
  const frame = frames.get(m.id);
  if (frame && frame.token === m.token) frame.el.contentWindow.postMessage({ type: 'event', path: m.path, args: m.args }, '*');
});

// A panel can close while other windows stay open. Stop only its own instances.
if (location.pathname !== '/offscreen.html') addEventListener('pagehide', () => {
  for (const { token } of frames.values())
    chrome.runtime.sendMessage({ type: 'rpc', token, method: 'stop' }).catch(() => {});
});

// A panel asks the user before an app writes through an integration. An app
// cannot answer for itself: its frame has no access to extension messages.
// The worker words the question from the integration and the request.
const asking = new Map();
if (location.pathname !== '/offscreen.html') chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m?.to !== 'integrationApproval' || sender.id !== chrome.runtime.id) return;
  if (m.close) return void asking.get(m.close)?.(false);
  const el = (tag, text = '', className = '') => Object.assign(document.createElement(tag), { textContent: text, className });
  const dialog = el('dialog', '', 'api-consent');
  const cancel = el('button', 'Cancel', 'btn quiet');
  cancel.autofocus = true;
  const allow = el('button', m.allow, 'btn');
  cancel.onclick = () => finish(false);
  allow.onclick = () => finish(true);
  const buttons = el('div', '', 'two-btn');
  buttons.append(cancel, allow);
  const request = el('pre', m.raw);
  dialog.append(el('h2', m.title), el('p', m.count
    ? `${m.name} sends ${m.count} ${m.count === 1 ? 'record' : 'records'} to ${m.host}.`
    : `${m.name} wants to change data on ${m.host}.`));
  if (m.count) {
    const rows = el('ul');
    for (const [name, ...rest] of m.rows) {
      const row = el('li');
      row.append(el('strong', name), ...rest.map(text => el('span', text)));
      rows.append(row);
    }
    if (m.count > m.rows.length) rows.append(el('li', `and ${m.count - m.rows.length} more`));
    // The full request opens in place of the rows, with a way back.
    const view = el('button', 'View request', 'view');
    request.hidden = true;
    view.onclick = () => {
      request.hidden = rows.hidden;
      rows.hidden = !rows.hidden;
      view.textContent = rows.hidden ? 'Back' : 'View request';
    };
    dialog.append(rows, request, view);
  } else dialog.append(request);
  dialog.append(buttons);
  const timer = setTimeout(() => finish(false), 60000);
  // The close event may wait for a rendering frame in a background panel.
  function finish(allowed) {
    if (!asking.delete(m.request)) return;
    clearTimeout(timer);
    dialog.onclose = null;
    dialog.close();
    dialog.remove();
    reply(allowed);
  }
  asking.set(m.request, finish);
  dialog.onclose = () => finish(false);
  document.body.append(dialog);
  dialog.showModal();
  return true;
});
