// Each call has a dedicated port. An approval can only return to the CLI that requested it.
const approvals = new Map();
const offline = () => Object.assign(new Error('Tansy isn’t connected to this computer. Open Setup and permissions in Settings.'), { offline: true });

const oldHost = () => Object.assign(new Error('Tansy’s setup on this computer is out of date. Open Setup and permissions in Settings.'), { old: true, offline: true });

export async function approve(id, allow) {
  const port = approvals.get(id);
  if (!port) throw new Error('This connector request has expired.');
  approvals.delete(id);
  port.postMessage({ type: 'approve', id, allow: allow === true });
}

export function native(request, { signal, onEvent } = {}) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    let port, settled = false;
    const finish = (error, value, disconnected = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      for (const [id, owner] of approvals) if (owner === port) approvals.delete(id);
      if (!disconnected) port?.disconnect();
      if (error) reject(error);
      else resolve(value);
    };
    const abort = () => {
      try { port?.postMessage({ type: 'cancel' }); } catch {}
      finish(signal.reason);
    };
    // Signing in to a service waits for the user, like a turn does.
    const long = request.type === 'complete' || request.type === 'signin' || request.service?.auth === 'oauth';
    const timer = setTimeout(() => finish(Object.assign(new Error('The local agent did not answer in time.'), { timeout: true })), long ? 660_000 : 35_000);
    signal?.addEventListener('abort', abort, { once: true });
    try {
      port = chrome.runtime.connectNative('com.tansy.bridge');
      port.onDisconnect.addListener(() => {
        // Read Chrome's transient lastError without exposing the host path.
        void chrome.runtime.lastError;
        finish(offline(), undefined, true);
      });
      port.onMessage.addListener(event => {
        if (settled) return;
        if (event.type === 'error') {
          if (event.message === 'Invalid request.' && request.type !== 'status')
            return finish(oldHost());
          return finish(new Error(event.message));
        }
        if (event.type === 'cancelled') return finish(new DOMException('Cancelled', 'AbortError'));
        if (request.type === 'status' && event.type === 'status') return finish(null, event);
        if (request.type !== 'status' && event.type === 'result') return finish(null, event.value);
        // The connector asks for a sign-in page while it waits for the user.
        if (request.type === 'integration' && event.type === 'open') {
          try { onEvent?.(event); } catch (error) { finish(error); }
          return;
        }
        if (request.type !== 'complete' || !['text', 'thinking', 'approve'].includes(event.type))
          return finish(oldHost());
        if (event.type === 'approve') approvals.set(event.id, port);
        try { onEvent?.(event); } catch (error) { finish(error); }
      });
      port.postMessage(request);
    } catch { finish(offline()); }
  });
}
