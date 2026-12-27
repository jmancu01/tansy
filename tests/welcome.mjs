// A fresh profile, no connector, no provider and no user scripts.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { launch } from './chrome.mjs';

const chrome = await launch(resolve('build/chrome'));
try {
  const base = 'chrome-extension://' + chrome.extensionId + '/';
  const permissions = await chrome.open('chrome://extensions');
  await permissions.ev(`chrome.developerPrivate.updateExtensionConfiguration({extensionId:'${chrome.extensionId}',userScriptsAccess:false})`);
  const welcome = await chrome.open(base + 'welcome.html');
  const click = async selector => {
    await welcome.until(`!!document.querySelector('${selector}:enabled')`);
    await welcome.ev(`document.querySelector('${selector}').click()`);
  };
  await welcome.ev('chrome.sidePanel.open = async () => {}');
  await welcome.ev("Object.defineProperty(navigator, 'platform', {value:'Win32'})");
  await click('[data-connect]');
  await welcome.until("!!document.querySelector('[data-setup]')");
  const setup = await welcome.ev("document.querySelector('[data-setup]').dataset.copy");
  const command = await welcome.ev("document.querySelector('#prompt').textContent");
  assert.match(setup, /Get-Command claude -CommandType Application.*'Set up Tansy on Windows/);
  const file = setup.match(/tansy-connect-[a-f0-9]{8}\.mjs/)[0];
  assert.ok(command.includes(file) && command.includes('Get-FileHash') && command.includes('node.exe'));
  assert.ok(await welcome.ev("document.body.textContent.includes('PowerShell')"));
  await click('[data-agent=codex]');
  await welcome.until("document.querySelector('[data-setup]')?.dataset.copy.includes('Get-Command codex ')");
  assert.ok((await welcome.ev("document.querySelector('[data-setup]').dataset.copy")).includes(file));
  console.log('  ok   Windows setup offers the same verified installer for both agents');
  await click('[data-change]');
  await click('[data-apps]');
  const panel = await chrome.open(base + 'sidepanel.html');
  await panel.until('!!document.querySelector("[data-template]")');
  console.log('  ok   Templates without a model');
} finally {
  await chrome.close();
}
