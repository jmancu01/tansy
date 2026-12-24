import './welcome-shell.js';
import { esc, ic, svg, claudeMark, gptMark } from './brand.js';
import { getSettings, saveSettings, APP } from './connect.js';
import { AGENTS, accountOf, nativeStatus, signIn } from './ai.js';
import { WELCOME } from './sites.js';
import { HOST_VERSION } from './host-version.js';
import { buildInstaller, saveInstaller, setupCommand } from './installer.js';

const $ = s => document.querySelector(s);

const button = (label, attr, variant = 'primary') => `<button type="button" data-ui="button" data-variant="${variant}" data-wide data-${attr}>${label}</button>`;
const waiting = text => `<p data-ui="status" data-live role="status">${text}</p>`;
const change = '<button type="button" data-ui="button" data-variant="ghost" data-size="small" data-change>Change model</button>';
const INSTALL = { claude: 'https://code.claude.com/docs/en/setup', codex: 'https://developers.openai.com/codex/cli' };
const modelNames = { anthropic: 'Anthropic API', openai: 'OpenAI API' };
const GRID = '<rect x="4" y="4" width="6.5" height="6.5" rx="1.8"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.8"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.8"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.8"/>';
const KEY = '<circle cx="7.5" cy="16.5" r="4.5"/><path d="M10.7 13.3 20 4M17 7l3 3M14.3 9.7l2.3 2.3"/>';
// A card heading with its mark, and one row per other way to start.
const lead = (mark, title, text) => `<div class="lead"><span class="mark">${mark}</span><div><h2>${title}</h2><p>${text}</p></div></div>`;
const way = (attr, mark, title, detail) => `<button type="button" data-ui="item" data-${attr}><span data-part="tile">${mark}</span><div><b>${title}</b><small>${detail}</small></div><span data-part="reveal">${ic('right')}</span></button>`;

function show(step, bold, rest, title, body) {
  const n = { connect: 1, allow: 2, done: 3 }[step];
  document.body.dataset.step = step;
  $('progress').value = n;
  $('h1').innerHTML = `<b>${esc(bold)}</b> ${rest}`;
  const choosing = document.activeElement?.hasAttribute('data-agent');
  $('#card').innerHTML = `<div data-ui="card">${title}${body}</div>`;
  if (choosing) $(`[data-agent="${agent}"]`)?.focus({ preventScroll: true });
  $('#error').textContent = '';
}

let settings, agent, account, controller, timer, windowId, installer, savedInstaller;
function reset() {
  controller?.abort();
  clearTimeout(timer);
  controller = new AbortController();
  return controller.signal;
}

function start() {
  reset();
  show('connect', 'Make the browser yours.', 'Build a small app or try one that’s ready to use.',
    lead(`<span class="pair">${claudeMark(14)}${gptMark(14)}</span>`, 'Connect your agent',
      'Use Claude Code or Codex with the subscription you already have. Best results for apps and website changes.'),
    button('Connect Claude Code or Codex', 'connect') +
    '<p class="label">Other ways to start</p>' +
    `<div data-ui="list" data-variant="flat" class="ways">
      ${way('apps', svg(GRID, 18, 1.7), 'Browse apps and templates', 'Ready to use, no setup needed')}
      ${way('models', svg(KEY, 18, 1.7), 'Use Tansy Cloud or an API key', 'Open Settings and choose Add account')}
    </div>`);
}

// Keep only one check or sign-in alive. The user may switch agents while a CLI is starting.
async function checkAgent(selected, { existing = false, login = false, selectedAccount = selected } = {}) {
  const signal = reset();
  agent = selected;
  account = selectedAccount;
  const app = APP[agent];
  const windows = navigator.platform.startsWith('Win');
  const terminal = windows ? 'PowerShell' : 'Terminal';
  const pills = `<div data-ui="segmented" data-wide data-value="${agent}" aria-label="Your agent">
    <button value="claude" data-agent="claude">${claudeMark(15)}${APP.claude}</button>
    <button value="codex" data-agent="codex">${gptMark(15)}${APP.codex}</button>
  </div>`;
  function card(content) {
    show('connect', 'Change any website by asking.', 'Choose the agent you use on this computer.', pills,
      content + button('Other ways to start', 'change', 'ghost'));
  }
  if (login) card(waiting(`Finish signing in to ${app} in your browser.`) + button('Cancel', 'retry', 'ghost'));
  else if (!existing) card(waiting(`Checking ${app}…`));
  else timer = setTimeout(() => card(waiting(`Checking ${app}…`)), 600);
  let status, error;
  try {
    if (login) {
      const id = await signIn(settings, agent, account, signal);
      if (signal.aborted) return;
      account = id;
    }
    if (signal.aborted) return;
    status = await nativeStatus(agent, account, signal);
  } catch (e) { error = e; }
  if (signal.aborted) return;
  clearTimeout(timer);
  const outdated = !!status && !(status.host >= HOST_VERSION);
  if (status?.provider === agent && status.signedIn && !outdated) {
    if (existing) return checkScripts(signal, true);
    card(`<p data-ui="status" data-tone="ok" role="status">Signed in to ${app}</p>
      <p>With full access, ${app} can run commands, edit files and change pages without asking for approval.</p>
      ${button(`Continue with ${app}`, 'continue')}`);
  } else if (!outdated && (status?.provider === agent || login)) {
    const command = agent === 'codex' ? 'codex login' : 'claude auth login';
    card(`<p role="status">${error ? esc(error.message) : `Sign in to ${app} to use your account in Tansy.`}</p>
      ${button(`Sign in to ${app}`, 'login')}
      <div data-ui="row" data-align="between">
        <span class="muted">Or run <code>${command}</code> in ${terminal}.</span>
        <button data-ui="button" data-size="small" data-retry>Check again</button>
      </div>`);
  } else {
    if (!windows && !navigator.platform.startsWith('Mac')) return card('<p role="status">The Tansy connector supports macOS and Windows.</p>');
    try { installer = await buildInstaller(windows); } catch (e) {
      if (!signal.aborted) card(`<p role="status">${esc(e.message)}</p>${button('Check again', 'retry')}`);
      return;
    }
    if (signal.aborted) return;
    // The connector answered but found no CLI, so there is no agent to paste into yet.
    const noAgent = !!error && !error.offline;
    const tool = `<a href="${INSTALL[agent]}" target="_blank" rel="noreferrer">${app} command line tool</a>`;
    const title = noAgent ? `Couldn’t find ${app}` : outdated ? 'Update the Tansy connector' : `Let ${app} set itself up`;
    const prerequisite = windows
      ? `Install <a href="https://nodejs.org/en/download" target="_blank" rel="noreferrer">Node.js 22 or later</a> and the ${tool} if needed. Then open a new PowerShell window.`
      : noAgent ? `Install the ${tool} first.` : '';
    card(`<div><h2>${title}</h2>${prerequisite ? `<p>${prerequisite}</p>` : ''}<p>Copy the setup, paste it in ${terminal} and press ${windows ? 'Enter' : 'Return'}. ${app} does the rest.</p></div>
      <button type="button" data-ui="button" data-variant="primary" data-icon="copy" data-wide data-setup data-copy="${esc(setupCommand(agent, installer))}">Copy agent setup</button>
      <p class="muted">The first click also downloads <code>${installer.name}</code>, the small installer ${app} will run.</p>
      ${waiting(`Waiting for ${app}…`)}
      <button type="button" data-ui="button" data-variant="ghost" data-open="#manual">Set up without an agent</button>
      <dialog data-ui="dialog" id="manual" aria-labelledby="manual-title"><div class="manual">
        <h2 id="manual-title">Manual setup</h2>
        <p>Copy this and run it in ${terminal}. It uses the same installer, downloaded on the first click.</p>
        <div data-ui="row">
          <pre data-ui="code" id="prompt" class="prompt" data-grow>${esc(installer.command)}</pre>
          <button type="button" data-ui="button" data-icon="copy" data-square aria-label="Copy install command" data-setup data-copy="#prompt"></button>
        </div>
        ${noAgent || windows ? '' : `<p>You need the ${tool} first.</p>`}
        <button type="button" data-ui="button" data-close>Done</button>
      </div></dialog>`);
    waitForConnector(signal);
  }
}

// Ask quietly until the connector answers, so the card does not flicker while the user is in Terminal.
function waitForConnector(signal) {
  timer = setTimeout(async () => {
    const status = await nativeStatus(agent, account, signal).catch(() => null);
    if (signal.aborted) return;
    if (status?.host >= HOST_VERSION) checkAgent(agent, { selectedAccount: account });
    else waitForConnector(signal);
  }, 2000);
}

async function checkScripts(signal, refresh = false) {
  let allowed = false;
  try { await chrome.userScripts.getScripts(); allowed = true; } catch { /* The switch is off. */ }
  if (signal.aborted) return;
  const step = allowed ? 'done' : 'allow';
  const source = settings.provider === 'cloud' ? 'Tansy Cloud'
    : settings.provider === 'openai' && settings.baseUrl?.includes('//ai-gateway.vercel.sh/') ? 'Vercel AI Gateway'
    : modelNames[settings.provider] || APP[agent];
  if (refresh || document.body.dataset.step !== step) {
    if (!allowed) {
      show(step, `${source} is ready.`, 'One switch lets Tansy run your changes on websites.',
        '<h2>Let Tansy change pages</h2>',
        `<ol data-ui="steps"><li>Open Tansy’s settings in Chrome, if your agent hasn’t already.</li><li>Turn on “Allow User Scripts”.</li><li>Come back here.</li></ol>
        ${button('Open settings', 'settings')}${waiting('Waiting for the switch…')}${change}`);
    } else {
      show(step, settings.name ? `You’re set, ${settings.name}.` : 'You’re set.', 'Choose an example to open the site with a prompt ready to send.',
        '<h2>Try one</h2>',
        `<div data-ui="list">${WELCOME.map((w, i) => `<button type="button" data-ui="item" data-try="${i}"><span data-part="tile">${w.icon}</span><div><b>${esc(w.ask)}</b></div>${ic('right')}</button>`).join('')}</div>
        ${button('Open Tansy', 'open')}
        <div data-ui="row" data-align="between"><span class="muted">${source}</span>${change}</div>`);
    }
  }
  if (!allowed) timer = setTimeout(() => checkScripts(signal), 1000);
}

async function load(force = false, wanted) {
  const signal = reset();
  const saved = await getSettings();
  if (signal.aborted) return;
  settings = saved;
  const selected = wanted || AGENTS[saved.provider] || 'claude';
  if (!force && saved.provider === 'cloud' && saved.cloud) return checkScripts(signal, true);
  if (!force && modelNames[saved.provider]) {
    const valid = saved.apiKey && (saved.provider === 'anthropic' || saved.apiModel || saved.model);
    if (valid) return checkScripts(signal, true);
  }
  const existing = !force && !!saved.native && !!AGENTS[saved.provider];
  if (!force && !existing) return start();
  await checkAgent(selected, { existing, selectedAccount: existing ? accountOf(saved) : selected });
}

async function useAgent() {
  const signal = reset();
  const saved = await getSettings();
  if (signal.aborted) return;
  const provider = agent === 'claude' ? 'claude-code' : 'codex';
  settings = { ...saved, native: true, provider, account, model: saved.provider === provider ? saved.model : undefined };
  await saveSettings(settings);
  // An unchanged selection does not fire storage.onChanged.
  if (!signal.aborted) await checkScripts(signal);
}

// Chrome needs the user gesture to open the panel. Hand off only after it opens,
// so a failed open cannot leave a stale prompt for a later session.
async function handleClick(button) {
  const data = button.dataset;
  if ('change' in data) return start();
  if ('connect' in data) return load(true);
  if ('continue' in data) return useAgent();
  if ('login' in data || 'retry' in data) return checkAgent(agent, { login: 'login' in data, selectedAccount: account });
  if ('settings' in data) return chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
  if (['apps', 'models', 'try', 'open'].some(key => key in data)) {
    await chrome.sidePanel.open({ windowId });
    if ('apps' in data) await chrome.storage.session.set({ openApps: true, handoffWindow: windowId });
    if ('models' in data) await chrome.storage.session.set({ openSettings: true, handoffWindow: windowId });
    if ('try' in data) {
      const { ask, url } = WELCOME[data.try];
      await chrome.storage.session.set({ firstPrompt: ask, handoffWindow: windowId, firstMode: modelNames[settings.provider] ? 'tool' : 'agent' });
      location.assign(url);
    }
  }
}

$('#card').addEventListener('change', event => {
  if (event.target.matches('[data-ui=segmented]')) checkAgent(event.target.dataset.value);
});
$('#card').addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.hasAttribute('data-copy')) {
    // The copied text runs the installer, so save it with the same click. Once is enough: a repeat would add "(1)".
    if ('setup' in button.dataset && savedInstaller !== installer.name) {
      saveInstaller(installer);
      savedInstaller = installer.name;
    }
    return;
  }
  if (button.dataset.agent) {
    // A click may arrive before the design system mounts the radio group.
    if (button.dataset.agent !== agent) checkAgent(button.dataset.agent);
    return;
  }
  button.disabled = true;
  $('#error').textContent = '';
  handleClick(button).catch(error => { $('#error').textContent = error.message; })
    .finally(() => { button.disabled = false; });
});
window.addEventListener('pagehide', reset);
chrome.windows.getCurrent().then(async window => {
  windowId = window.id;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) load();
  });
  const [connect, wanted] = location.hash.match(/^#connect(?:-(claude|codex))?$/) || [];
  await load(!!connect, wanted);
}).catch(error => { $('#error').textContent = error.message; });
