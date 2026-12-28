// Hidden page for background tools, syntax checks and optional folder sync.
import { openFrame, closeFrame, hasFrame } from './frames.js';
import { complete } from './ai.js';
import { requestCloudStep } from './cloud.js';
import { tryApp } from './trial.js';

let checker, ready, seq = 0, poll;
const pending = new Map();

addEventListener('message', ({ source, data }) => {
  if (!checker || source !== checker.contentWindow || !data) return;
  if (data.type === 'ready') {
    ready = true;
    for (const request of pending.values()) request.send();
  }
  if (data.type === 'checked') pending.get(data.seq)?.finish(data.error);
});

function check(code) {
  if (!checker) {
    checker = document.createElement('iframe');
    checker.src = 'sandbox.html';
    document.body.append(checker);
  }
  const id = ++seq;
  return new Promise(resolve => {
    const send = () => checker.contentWindow.postMessage({ type: 'check', seq: id, code }, '*');
    const finish = error => {
      clearTimeout(timeout);
      pending.delete(id);
      resolve({ error });
    };
    const timeout = setTimeout(() => {
      checker.remove();
      checker = null;
      ready = false;
      for (const request of pending.values()) request.finish('The sandbox did not answer.');
    }, 5000);
    pending.set(id, { send, finish });
    if (ready) send();
  });
}

// A dedicated worker connection owns each model call. Losing that worker
// cancels generation even if a new worker is already serving another chat.
function chat(name) {
  const port = chrome.runtime.connect({ name });
  const controller = new AbortController();
  const { signal } = controller;
  const send = message => {
    if (!signal.aborted) {
      try { port.postMessage(message); } catch { controller.abort(); }
    }
  };
  port.onDisconnect.addListener(() => { void chrome.runtime.lastError; controller.abort(); });
  const run = async ({ settings, system, messages, cloud }) => {
    port.onMessage.removeListener(run);
    // Long prompts can be silent while the model loads or reasons.
    const timer = setInterval(() => send({ type: 'running' }), 15000);
    try {
      const onEvent = event => send({ type: 'event', event });
      const value = cloud
        ? await requestCloudStep(cloud, signal, onEvent)
        : await complete(settings, system, messages, { signal, onEvent });
      send({ type: 'done', value });
    } catch (error) {
      send({ type: 'error', message: error.message });
    } finally {
      clearInterval(timer);
    }
  };
  port.onMessage.addListener(run);
}

async function handle(m) {
  switch (m.op) {
    case 'chat': chat(m.name); return true;
    case 'check': return check(m.code);
    case 'try': return tryApp(m);
    case 'open': return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        closeFrame(m.id);
        reject(new Error('The background tool did not load.'));
      }, 5000);
      openFrame(document.getElementById('frames'), m.id, m.token, m.tool, () => {
        clearTimeout(timeout);
        resolve(true);
      });
    });
    case 'close': closeFrame(m.id); break;
    case 'has': return hasFrame(m.id);
    case 'poll':
      clearInterval(poll);
      if (m.enabled) poll = setInterval(() => chrome.runtime.sendMessage({ type: 'bridge-tick' }).catch(() => {}), 2000);
      break;
    default: throw new Error('Unknown offscreen operation');
  }
  return true;
}

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m?.to !== 'offscreen' || sender.id !== chrome.runtime.id) return;
  handle(m).then(reply, e => reply({ error: e.message }));
  return true;
});
