// Drives a throwaway Chrome for Testing profile over the DevTools pipe.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { install } from '../scripts/install.mjs';

export const sleep = ms => new Promise(r => setTimeout(r, ms));

// `before` runs with the browser open and the extension not yet added.
export async function launch(extensionDir, { claude, codex, env = process.env, before, userScripts = true } = {}) {
  const bin = process.env.CHROME || chromium.executablePath();
  if (!fs.existsSync(bin)) throw new Error('Install Chrome for Testing with pnpm exec playwright install chromium --no-shell, or set CHROME.');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tansy-profile-'));
  let child;
  const close = async () => {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve));
      child.kill();
      const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
      await exited;
      clearTimeout(timer);
    }
    // On Linux, Chrome's other processes can write to the profile for a moment longer.
    for (let left = 20; ; left--) {
      try {
        fs.rmSync(profile, { recursive: true, force: true });
        break;
      } catch (error) {
        if (!left) throw error;
        await sleep(100);
      }
    }
  };
  try {
    if (claude || codex) install({
      support: path.join(profile, 'Tansy'), hosts: path.join(profile, 'NativeMessagingHosts'), claude, codex,
    });
    fs.mkdirSync(path.join(profile, 'Default'));
    fs.writeFileSync(path.join(profile, 'Default/Preferences'), JSON.stringify({ download: { default_directory: path.join(profile, 'downloads'), prompt_for_download: false } }));
    // Keep the macOS keychain out of throwaway profiles, as Playwright's own launcher does;
    // without these flags every launch prompts for "Chromium Safe Storage".
    child = spawn(bin, ['--headless=new', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
      '--use-mock-keychain', '--password-store=basic',
      `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--window-size=1200,800', 'about:blank'],
      { env, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    return { ...await connect(child, extensionDir, before, userScripts), close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function connect(child, extensionDir, before, userScripts) {
  const pending = new Map();
  const listeners = [];
  let id = 0, buffer = '', failure;
  function fail(error) {
    failure = error;
    for (const wait of pending.values()) wait.reject(error);
    pending.clear();
  }
  child.once('error', fail);
  child.once('exit', (code, signal) => fail(new Error('Chrome exited with ' + (signal || code))));
  child.stdio[3].on('error', fail);
  child.stdio[4].on('error', fail).setEncoding('utf8').on('data', d => {
    buffer += d;
    const parts = buffer.split('\0');
    buffer = parts.pop();
    for (const p of parts) {
      const m = JSON.parse(p);
      const wait = pending.get(m.id);
      if (m.method) listeners.forEach(fn => fn(m));
      if (!wait) continue;
      pending.delete(m.id);
      m.error ? wait.reject(new Error(m.error.message)) : wait.resolve(m.result);
    }
  });
  const cdp = (method, params = {}, sessionId, timeout = 15000) => {
    const key = ++id;
    let timer;
    return new Promise((resolve, reject) => {
      if (failure) return reject(failure);
      pending.set(key, { resolve, reject });
      timer = setTimeout(() => reject(new Error('Timed out calling ' + method)), timeout);
      child.stdio[3].write(JSON.stringify({ id: key, method, params, sessionId }) + '\0');
    }).finally(() => { clearTimeout(timer); pending.delete(key); });
  };

  const attach = async targetId => {
    const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
    const ev = async (expression, timeout) => {
      const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId, timeout);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    const until = async (expression, ms = 8000) => {
      const end = Date.now() + ms;
      let value, lastError;
      while (Date.now() < end) {
        value = await ev(expression, end - Date.now()).catch(error => { lastError = error; });
        if (failure) throw failure;
        if (value) return value;
        await sleep(150);
      }
      throw new Error('Timed out waiting for: ' + expression, { cause: lastError });
    };
    const shot = async file => fs.writeFileSync(file, Buffer.from((await cdp('Page.captureScreenshot', {}, sessionId)).data, 'base64'));
    return { ev, until, shot, targetId, sessionId };
  };
  const open = async url => {
    const { targetId } = await cdp('Target.createTarget', { url });
    const tab = await attach(targetId);
    const expected = url === 'chrome://extensions' ? url + '/' : url;
    await tab.until(`location.href === ${JSON.stringify(expected)} && document.readyState === "complete"`);
    return tab;
  };
  await before?.({ cdp, open, attach });
  const { id: extensionId } = await cdp('Extensions.loadUnpacked', { path: extensionDir });
  if (!userScripts) return { cdp, on: fn => listeners.push(fn), open, attach, extensionId };
  // Flip "Allow User Scripts" in this temporary profile only.
  const settings = await open('chrome://extensions');
  await settings.until('!!chrome.developerPrivate');
  await settings.ev(`chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode: true})`);
  await settings.ev(`chrome.developerPrivate.updateExtensionConfiguration({extensionId: '${extensionId}', userScriptsAccess: true})`);
  await cdp('Target.closeTarget', { targetId: settings.targetId });
  return { cdp, on: fn => listeners.push(fn), open, attach, extensionId };
}

// Install model fixtures in the document that runs provider requests.
export async function modelPage(chrome, panel) {
  await panel.ev(`(async()=>{
    if(!await chrome.offscreen.hasDocument())
      await chrome.offscreen.createDocument({url:'offscreen.html',reasons:['IFRAME_SCRIPTING'],justification:'Test background tools'});
  })()`);
  const {targetInfos} = await chrome.cdp('Target.getTargets',{filter:[{}]});
  const target = targetInfos.find(t=>t.url==='chrome-extension://'+chrome.extensionId+'/offscreen.html');
  if(!target) throw new Error('Missing offscreen page');
  return chrome.attach(target.targetId);
}
