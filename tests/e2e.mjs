// End-to-end test.  node tests/e2e.mjs         (no AI calls)
//                   REAL=1 node tests/e2e.mjs  (the chat uses your real Claude Code instead of tests/fake-agent.mjs)
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep, modelPage } from './chrome.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = process.env.SHOTS || fs.mkdtempSync(path.join(os.tmpdir(), 'ts-shots-'));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-cli-'));
let failed = 0;
const check = async (name, fn) => {
  try { await fn(); console.log('  ok  ', name); }
  catch (e) { failed++; console.log('  FAIL', name, '—', e.message.split('\n')[0]); }
};
const expect = (value, message) => { if (!value) throw new Error(message); };

let apiRequest;
const apiStarted = Promise.withResolvers();
const apiReply = Promise.withResolvers();
const site = http.createServer((req, res) => {
  if(req.url==='/v1/chat/completions'){
    let body='';
    req.on('data', chunk=>{body+=chunk});
    req.on('end',async()=>{
      const request=JSON.parse(body);
      // The title of a chat is asked for beside its first turn.
      const title=/<message>\n([^]*)\n<\/message>/.exec(JSON.stringify(request.messages).replaceAll('\\n','\n'))?.[1];
      if(!title){
        apiRequest=request;
        apiStarted.resolve();
      }
      await apiReply.promise;
      res.setHeader('content-type','text/event-stream');
      for(const choice of [{delta:{role:'assistant',content:title??'From the local API'}},{delta:{},finish_reason:'stop'}])
        res.write('data: '+JSON.stringify({id:'test',choices:[{index:0,...choice}]})+'\n\n');
      res.end('data: [DONE]\n\n');
    });
    return;
  }
  if(req.url==='/rates'){res.setHeader('content-type','application/json');return res.end(JSON.stringify({rates:{USD:1,EUR:0.93}}))}
  res.setHeader('content-type', 'text/html');
  res.end(`<!doctype html><title>Test shop</title><body style="font:16px system-ui;padding:30px">
    <h1>Test shop</h1><p id="price">Price: 250 dollars</p><div id="ad" style="background:#fc0;padding:20px">BUY NOW ad</div>
    <img id="img" width="80" height="80" style="background:red" src="data:image/gif;base64,R0lGODlhAQABAIAAAP8AAAAAACwAAAAAAQABAAACAkQBADs=">
    <p>Some words to read on this page for counting purposes.</p><a href="/a">first link</a> <a href="/b">second link</a></body>`);
});
await new Promise(r => site.listen(0, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${site.address().port}/`;

// A free port, so two runs at once don't meet.
const PORT = await new Promise(r => { const s = http.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(String(port))); }); });
const seen = path.join(work, 'prompt.txt');
const env = { ...process.env, TANSY_PORT: PORT, TANSY_TOKEN_FILE: path.join(work, 'token'), TANSY_FAKE_LOG: seen };
if (!process.env.REAL) {
  fs.mkdirSync(path.join(work, 'bin'));
  fs.symlinkSync(path.join(root, 'tests/fake-agent.mjs'), path.join(work, 'bin/claude'));
  env.PATH = `${path.join(work, 'bin')}:${env.PATH}`;
}
const cli = (...args) => new Promise(resolve => {
  const c = spawn(process.execPath, [path.join(root, 'bridge/tansy.mjs'), ...args], { env });
  let s = ''; for (const o of [c.stdout, c.stderr]) o.on('data', d => { s += d; });
  c.on('close', code => resolve({ code, out: s }));
});
const startBridge = () => spawn(process.execPath, [path.join(root, 'bridge/tansy.mjs'), 'serve', path.join(work, 'tools')], { env, stdio: 'ignore' });
let bridge = startBridge();
await sleep(700);

// Headless Chrome cannot interact with its permission sheet. Pregrant the
// optional namespaces only in this disposable copy for the API matrix.
const extension=path.join(work,'extension');
fs.cpSync(path.join(root,'build/chrome'),extension,{recursive:true});
const manifestPath=path.join(extension,'manifest.json');
const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
manifest.permissions.push(...manifest.optional_permissions);
delete manifest.optional_permissions;
fs.writeFileSync(manifestPath,JSON.stringify(manifest));
let chrome;
try {
const claude=process.env.REAL?process.env.TANSY_TEST_CLI:path.join(root,'tests/fake-agent.mjs');
if(!claude)throw new Error("Set TANSY_TEST_CLI to the Claude binary for REAL=1.");
chrome=await launch(extension,{claude,env});
const page = await chrome.open(SITE);
const welcome = await chrome.open(`chrome-extension://${chrome.extensionId}/welcome.html`);
let panel = await chrome.open(`chrome-extension://${chrome.extensionId}/sidepanel.html`);

const send = msg => panel.ev(`chrome.runtime.sendMessage(${JSON.stringify(msg)}).then(r => { if (!r.ok) throw new Error(r.error); return r.result; })`);
const logs = id => panel.ev(`chrome.storage.session.get('logs').then(s => (s.logs || []).filter(l => l.id === ${JSON.stringify(id)}).map(l => l.level + ': ' + l.message))`);
const waitLog = async (id, text, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const all = await logs(id);
    if (all.some(l => l.includes(text))) return all;
    await sleep(150);
  }
  throw new Error(`no log "${text}" from ${id}; got ${JSON.stringify(await logs(id))}`);
};
const card = (id, expr) => `(() => { const c = document.getElementById('tansy-dock')?.shadowRoot.querySelector('[data-tool="${id}"]')?.shadowRoot; return c && (${expr}); })()`;
const tool = (meta, body, markup = '') => `<!-- tansy ${JSON.stringify(meta)} -->\n${markup}\n<script>\n${body}\n</script>`;
const install = async (id, html, approve = true) => {
  await send({ type: 'save', id, html });
  let r = await send({ type: 'run', id });
  if (r.needsApproval && approve) { await send({ type: 'approve', id, capabilities: r.needsApproval }); r = await send({ type: 'run', id }); }
  return r;
};
const template = async file => fs.readFileSync(path.join(root, 'extension/templates', file), 'utf8');
const frameTarget = async selector => {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    const { targetInfos } = await chrome.cdp('Target.getTargets', { filter: [{}] });
    for (const t of targetInfos.filter(t => t.type === 'iframe' && t.url.endsWith('/sandbox.html'))) {
      const frame = await chrome.attach(t.targetId);
      if (await frame.ev(`!!document.querySelector('${selector}')`)) return frame;
    }
    await sleep(150);
  }
  throw new Error('sandbox frame not found');
};

console.log('Setup');
await check('extension loads, user scripts available', async () => expect((await send({ type: 'status' })).userScripts, 'userScripts off'));

console.log('Connecting');
const clickIn = selector => panel.ev(`document.querySelector(${JSON.stringify(selector)}).click()`);
const button = text => panel.ev(`[...document.querySelectorAll('button')].find(b=>b.textContent.replace('★','').trim()===${JSON.stringify(text)}).click()`);
// A row of the model menu: the composer's own button can carry the same name.
const model = async name => {
  // Local accounts arrive asynchronously after reopening the panel.
  const row = `[...document.querySelectorAll('#models li button')].find(b=>b.textContent.replace('★','').trim()===${JSON.stringify(name)})`;
  await panel.until(`!!${row}`);
  await panel.ev(`${row}.click()`);
};
// A restricted draft, the way setup opens one.
const limitAccess = async () => {
  await panel.ev(`chrome.storage.session.set({ firstPrompt: 'restricted draft', firstMode: 'tool' })`);
  await panel.until(`document.querySelector('#msg')?.value === 'restricted draft'`);
};
const type = async text => {
  await panel.until('document.querySelector("#msg") && !!document.querySelector(".ready")');
  await panel.ev(`(() => {
    const el=document.querySelector('#msg');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(text)});
    el.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await panel.until('!!document.querySelector("button[type=submit]:enabled")');
  await clickIn('button[type=submit]');
  await panel.until(`[...document.querySelectorAll('.user .me')].at(-1)?.textContent===${JSON.stringify(text)}`);
};
const idle = (ms=12000)=>panel.until(`document.querySelector('[title="Send message"]') && !!document.querySelector(".assistant .acts,.assistant .err,.assistant .step")`,ms);
const inBlock = expr => `(() => { const all = document.querySelectorAll('#messages [data-tool-block]'), b = all[all.length - 1]?.shadowRoot; return b && (${expr}); })()`;
const runButton = "b.querySelector('[data-act=run]')";
await panel.until('!!document.querySelector(".ready")');
await check('welcome connects through native messaging and opens the suggested builder draft',async()=>{
  await welcome.until('!!document.querySelector("[data-connect]")');
  await welcome.ev('document.querySelector("[data-connect]").click()');
  await welcome.until('!!document.querySelector("[data-continue]:enabled")');
  await welcome.ev('document.querySelector("[data-continue]").click()');
  await welcome.until('!!document.querySelector("[data-try]")');
  await welcome.ev(`chrome.storage.session.set({firstPrompt:'Test a new tool',firstMode:'tool'})`);
  await panel.until(`document.querySelector('#msg')?.value==='Test a new tool' && !document.querySelector('.modes, [title=Tools]')`);
});
await check('the folder pairs independently and a wrong code does not pair',async()=>{
  await panel.ev(`chrome.storage.local.get("settings").then(({settings})=>chrome.storage.local.set({settings:{...settings,bridgePort:"${PORT}"}}))`);
  const r=await panel.ev(`fetch('http://127.0.0.1:${PORT}/pair',{method:'POST',body:JSON.stringify({code:'AAAA-AAAA'})}).then(r=>r.json())`);
  expect(!r.token,'got a token');
  await panel.ev(`localStorage.setItem('folder', 'on')`);
  await clickIn('[title=Settings]');
  await panel.until('!!document.querySelector("#view .plain")');
  await panel.ev(`[...document.querySelectorAll('button')].find(b=>b.querySelector('b')?.textContent==='Connect folder').click()`);
  const code=(await panel.until(`document.querySelector('.prompt')?.textContent`)).match(/connect ([A-Z0-9]{4}-[A-Z0-9]{4})/)[1];
  const result=await cli('connect',code);
  expect(result.code===0,result.out);
  await panel.until('chrome.storage.local.get("settings").then(({settings})=>settings.bridgeToken && settings.provider==="claude-code")');
  await clickIn('[title="Back to chat"]');
});
await panel.until('!!document.querySelector("#msg")');
await chrome.cdp('Target.activateTarget', { targetId: page.targetId });
await panel.until('!!document.querySelector("[data-use-page]")');
if(!process.env.REAL){
  console.log('Chat');
  await check('a question gets a safely rendered answer with current page context',async()=>{
    await type('What is this page?');
    await idle();
    expect(await panel.ev(`document.querySelector('.say strong')?.textContent === 'Test shop' && !document.querySelector('.say img')`),'bad markdown');
    const sent=fs.readFileSync(seen,'utf8');
    expect(sent.includes('#ad')&&sent.includes('Price: 250 dollars')&&sent.includes('What is this page?'),'missing page context');
  });
  await check('Stop ends a reply and keeps what was written', async()=>{
    await type('Answer slowly');
    await panel.until(`document.querySelector('.assistant:last-child .say')?.textContent.includes('three')`);
    await clickIn('[title="Stop response"]');
    await panel.until(`document.querySelector('.log').textContent.includes('You stopped this reply')`);
  });
  await check('changing the page requires Run, editing the same tool updates it, Stop restores it',async()=>{
    await clickIn('[title="New chat"]');
    await limitAccess();
    await type('Hide the ad');
    await idle();
    await panel.until(inBlock(`!!${runButton}`));
    const shown=`getComputedStyle(document.querySelector('#ad')).display!=='none'`;
    expect(await page.ev(shown),'ran before Run');
    await panel.ev(inBlock(`(${runButton}.click(),true)`));
    await page.until(`!(${shown})`);
    await type('Also hide the price');
    await idle();
    await page.until(`getComputedStyle(document.querySelector('#price')).display==='none'`);
    await panel.until(inBlock(`${runButton}.textContent==='Stop'`));
    expect(Object.keys((await send({type:'status'})).tools).length===1,'duplicate tool');
    await panel.ev(inBlock(`(${runButton}.click(),true)`));
    await page.until(shown);
  });
  await check('profile models are selectable and survive a new chat',async()=>{
    await clickIn('.model');
    await panel.until(`document.querySelector('#models').textContent.includes('Fable 5.2')`);
    await model('Opus 5.5');
    await panel.until(`chrome.storage.local.get('settings').then(({settings})=>settings.model==='claude-opus-5-5')`);
    await clickIn('[title="New chat"]');
    await limitAccess();
    await panel.until(`document.querySelector('.model span').textContent==='Opus 5.5'`);
  });
  await check('an image attaches with a preview and can be removed',async()=>{
    await panel.ev(`(async()=>{
      const canvas=new OffscreenCanvas(40,30); canvas.getContext('2d').fillRect(0,0,40,30);
      const data=new DataTransfer();
      data.items.add(new File([await canvas.convertToBlob({type:'image/png'})],'shot.png',{type:'image/png'}));
      const input=document.querySelector('[data-attach]'); input.files=data.files;
      input.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await panel.until(`document.querySelector('.composer .thumb img')?.naturalWidth===40`);
    await clickIn('.composer .thumb .view');
    await panel.until(`!!document.querySelector('dialog.preview[open]')`);
    await clickIn('dialog.preview button');
    await panel.until(`!document.querySelector('dialog.preview')`);
    await clickIn('.composer .thumb .drop');
    await panel.until(`!document.querySelector('.composer .thumb')`);
  });
  await check('page sharing can be disabled and unshared content stays out of the next request',async()=>{
    await clickIn('[data-use-page]');
    await type('What can you see?');
    await idle();
    expect(!fs.readFileSync(seen,'utf8').includes('div#ad'),'sent page with sharing off');
  });
  await check('a connector is opt-in and requires an explicit response for each call',async()=>{
    await clickIn('[title="New chat"]');
    await limitAccess();
    await clickIn('.more');
    await panel.until(`document.querySelector('#more h2 ~ ul button')&&document.querySelector('#more').textContent.includes('Needs sign-in')`);
    expect(await panel.ev(`document.querySelector('#more h2 ~ ul button').textContent === 'Add'`),'enabled by default');
    await clickIn('#more h2 ~ ul button');
    await panel.until(`document.querySelector('#more h2 ~ ul button')?.textContent === 'Remove'`);
    await panel.ev(`document.querySelector('#more').hidePopover()`);
    for(const [answer,reply] of [['Don’t allow','I did not look.'],['Allow','Your note says milk.']]){
      await type('Check my notes');
      await panel.until(`document.querySelector('.ask pre')?.textContent.includes('groceries')`);
      await button(answer);
      await panel.until(`document.querySelector('.assistant:last-child .say')?.textContent.includes('${reply}')`);
      await idle();
    }
  });
  await check('simultaneous connector approvals, grants and queued replies stay in their chats',async()=>{
    await type('Read a second note');
    await panel.until('!!document.querySelector(".ask pre")');
    await clickIn('[title="New chat"]');
    await limitAccess();
    await clickIn('.more');
    await panel.until('!!document.querySelector("#more h2 ~ ul button")');
    await clickIn('#more h2 ~ ul button');
    await panel.until(`document.querySelector('#more h2 ~ ul button')?.textContent === 'Remove'`);
    await panel.ev('document.querySelector("#more").hidePopover()');
    await type('Separate notes chat');
    await panel.until('!!document.querySelector(".ask pre")');
    await panel.ev(`(() => {
      const el=document.querySelector('#msg');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'Queued note');
      el.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await clickIn('[aria-label="Add to queue"]');
    await panel.until('!!document.querySelector(".queue li")');
    if (process.env.TANSY_TEST_IDLE) {
      // Leave two native ports waiting for consent beyond Chrome's idle window.
      await chrome.cdp('Target.closeTarget',{targetId:panel.targetId});
      await sleep(35_000);
      expect(await welcome.ev('chrome.action.getBadgeText({}).then(text=>text==="!")'),'pending badge missing');
      panel = await chrome.open(`chrome-extension://${chrome.extensionId}/sidepanel.html`);
      await chrome.cdp('Target.activateTarget',{targetId:page.targetId});
      await panel.until('!!document.querySelector(".ask pre")');
      if (!await panel.ev('!!document.querySelector(".queue li")')) {
        await clickIn('[title="Menu"]');
        await panel.ev(`[...document.querySelectorAll('#past li button span')].find(el=>el.textContent==='Separate notes chat').click()`);
      }
      await panel.until('!!document.querySelector(".queue li") && !!document.querySelector(".ask pre")');
    }
    await button('Allow for this chat');
    await panel.until(`document.querySelectorAll('.assistant .say').length===2 && !document.querySelector('.queue')`);
    await idle();
    await clickIn('[title="Menu"]');
    await panel.ev(`[...document.querySelectorAll('#past li button span')].find(el=>el.textContent==='Check my notes').click()`);
    await panel.until('!!document.querySelector(".ask pre")');
    await button('Don’t allow');
    await panel.until(`document.querySelector('.assistant:last-child .say')?.textContent.includes('I did not look.')`);
    await idle();
  });
  const before = await panel.ev(`chrome.storage.local.get('settings').then(s => s.settings)`);
  await check('an API chat finishes with no panel, then selecting a CLI starts a separate chat',async()=>{
    await clickIn('[title=Settings]');
    await panel.until('!!document.querySelector("#view .plain")');
    await panel.ev(`[...document.querySelectorAll('.item b')].find(b=>b.textContent==='Add account').click()`);
    await panel.until(`!!document.querySelector('.choices')`);
    await panel.ev(`[...document.querySelectorAll('.choices button')].find(b=>b.textContent.includes('OpenAI API')).click()`);
    await panel.until('!!document.querySelector("#api")');
    await panel.ev(`(() => {
      const form=document.querySelector('#api');
      form.elements.apiKey.value='test-only';
      form.elements.model.value='local-model';
      form.elements.baseUrl.value='${SITE}v1';
      form.requestSubmit();
    })()`);
    await panel.until(`chrome.storage.local.get("settings").then(({settings})=>settings.provider==="openai")`);
    await clickIn('[title="Back to chat"]');
    await type('Local question');
    try {
      await Promise.race([apiStarted.promise, sleep(8000).then(()=>{throw new Error('API request missing')})]);
      await chrome.cdp('Target.closeTarget',{targetId:panel.targetId});
    } finally {
      apiReply.resolve();
    }
    await welcome.until(`chrome.storage.local.get("chats").then(({chats})=>chats[0].title==="Local question" && !chats[0].interrupted)`);
    panel = await chrome.open(`chrome-extension://${chrome.extensionId}/sidepanel.html`);
    await chrome.cdp('Target.activateTarget',{targetId:page.targetId});
    await idle();
    expect(await panel.ev(`document.querySelector('.say')?.textContent.includes('From the local API')`),'API response missing');
    expect(apiRequest?.model==='local-model'&&apiRequest.messages.length===2,'another conversation was shared');
    await clickIn('.model');
    await model('Opus 5.5');
    await panel.until(`document.querySelector('.ready .model span')?.textContent==='Opus 5.5'`);
  });
  console.log('API keys');
  const modelDocument = await modelPage(chrome,panel);
  await modelDocument.ev(`window.__sent = []; window.__titles = []; window.__fetch = window.fetch; window.fetch = async (url, init) => {
    if (!/api\.(anthropic|openai)\.com|ai-gateway\.vercel\.sh/.test(url)) return __fetch(url, init);
    (init.body.includes('<message>') ? __titles : __sent).push({ url: String(url), headers: Object.fromEntries(new Headers(init.headers)), body: JSON.parse(init.body) });
    const events = list => new Response(list.map(([name, data]) => (name ? 'event: ' + name + String.fromCharCode(10) : '') + 'data: ' + (typeof data === 'string' ? data : JSON.stringify(data)) + String.fromCharCode(10, 10)).join(''), { headers: { 'content-type': 'text/event-stream' } });
    if (url.includes('openai') || url.includes('ai-gateway')) return events([['', { id: '1', choices: [{ index: 0, delta: { role: 'assistant', content: 'From the OpenAI key.' } }] }], ['', { id: '1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }], ['', '[DONE]']]);
    const stop = window.__stop || 'end_turn';
    return events([['message_start', { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'From the Anthropic key.' } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 5 } }], ['message_stop', { type: 'message_stop' }]]);
  }`);
  const useKey = async (provider, apiModel) => {
    await panel.ev(`chrome.storage.local.set({ settings: { provider: '${provider}', apiProvider: '${provider}', apiKey: 'test-key', apiModel: '${apiModel}' } })`);
    await panel.until(`document.querySelector('.model span')?.textContent===${JSON.stringify(provider==='anthropic'?'Anthropic API':'OpenAI API')}`);
    await panel.until(`!!document.querySelector('.empty #msg')`);
  };
  const lastSaid = () => panel.ev(`[...document.querySelectorAll('.say')].at(-1)?.textContent`);
  await check('an Anthropic key chats through the AI SDK', async () => {
    await useKey('anthropic', 'claude-opus-5-5');
    await type('Hello');
    await idle();
    expect(await lastSaid() === 'From the Anthropic key.', await panel.ev(`document.querySelector('.log').textContent`));
    const sent = await modelDocument.ev(`__sent.at(-1)`);
    expect(sent.headers['x-api-key'] === 'test-key' && sent.headers['anthropic-dangerous-direct-browser-access'] === 'true', 'headers: ' + JSON.stringify(sent.headers));
    expect(sent.body.model === 'claude-opus-5-5' && sent.body.fallbacks === 'default' && sent.body.max_tokens === 16000, 'body: ' + JSON.stringify({ ...sent.body, system: 0, messages: 0 }));
    const [title] = await modelDocument.until(`__titles.length && __titles`);
    expect(title.body.model === 'claude-haiku-5-5' && !('fallbacks' in title.body), 'title body: ' + JSON.stringify({ ...title.body, system: 0, messages: 0 }));
  });
  await check('a refusal is said, not shown as an empty answer', async () => {
    await modelDocument.ev(`window.__stop = 'refusal'`);
    await type('Hello again');
    await panel.until(`document.querySelector('.err')?.textContent.includes('declined')`);
    await modelDocument.ev(`window.__stop = ''`);
  });
  await check('an OpenAI key chats through the AI SDK', async () => {
    await useKey('openai', 'test-model');
    await type('Hello');
    await idle();
    expect(await lastSaid() === 'From the OpenAI key.', await panel.ev(`document.querySelector('.log').textContent`));
    const sent = await modelDocument.ev(`__sent.at(-1)`);
    expect(sent.url.endsWith('/chat/completions') && sent.body.model === 'test-model' && sent.headers.authorization === 'Bearer test-key', sent.url);
  });
  await check('the Vercel AI Gateway form saves its address and model, and chats', async () => {
    await clickIn('[title=Settings]');
    await panel.until('!!document.querySelector("#view .plain")');
    await panel.ev(`[...document.querySelectorAll('.item b')].find(b=>b.textContent==='Add account').click()`);
    await panel.until(`!!document.querySelector('.choices')`);
    await panel.ev(`[...document.querySelectorAll('.choices button')].find(b=>b.textContent.includes('Vercel AI Gateway')).click()`);
    await panel.until('!!document.querySelector("#api")');
    expect(await panel.ev(`!document.querySelector('#api [name=baseUrl]') && document.querySelector('#api [name=model]').value === 'openai/gpt-5-mini'`), 'gateway form');
    await panel.ev(`(() => { const form = document.querySelector('#api'); form.elements.apiKey.value = 'gateway-key'; form.requestSubmit(); })()`);
    await panel.until(`chrome.storage.local.get('settings').then(({ settings }) => settings.baseUrl === 'https://ai-gateway.vercel.sh/v1')`);
    await clickIn('[title="Back to chat"]');
    await panel.until(`document.querySelector('.model span')?.textContent==='Vercel AI Gateway'`);
    const before = await modelDocument.ev(`__sent.length`);
    await type('Hello');
    // The panel can still look idle right after Enter, so wait for the new Gateway request.
    await modelDocument.until(`__sent.length > ${before} && __sent.at(-1).url.includes('ai-gateway')`);
    await idle();
    const sent = await modelDocument.ev(`__sent.at(-1)`);
    expect(sent.url === 'https://ai-gateway.vercel.sh/v1/chat/completions' && sent.body.model === 'openai/gpt-5-mini' && sent.headers.authorization === 'Bearer gateway-key', sent.url + ' ' + sent.body.model);
  });
  await modelDocument.ev(`window.fetch = __fetch; true`);
  await panel.ev(`chrome.storage.local.set({ settings: ${JSON.stringify(before)} })`);
  await panel.until(`document.querySelector('.ready .model span')?.textContent==='Opus 5.5'`);
  for(const id of Object.keys((await send({type:'status'})).tools))await send({type:'remove',id});
}

console.log('Templates');
await check('color picker card appears on the page', async () => {
  await install('t-color', await template('color-picker.html'));
  await page.until(card('t-color', `c.querySelector('#hex').textContent === '#4338ca'`));
});
await check('your HTML changes state on the page', async () => {
  await page.ev(card('t-color', `(c.querySelector('#manual').value = '#ff0000', c.querySelector('#manual').dispatchEvent(new Event('input')), true)`));
  await page.until(card('t-color', `c.querySelector('#rgb').textContent === 'rgb(255, 0, 0)'`));
});
await check('currency converter fetches rates and recomputes the amount', async () => {
  const html = (await template('currency.html')).replace('https://open.er-api.com/v6/latest/USD', SITE + 'rates');
  await install('t-fx', html);
  await page.until(card('t-fx', `c.querySelector('#out').textContent === '93.00 EUR'`));
  await page.ev(card('t-fx', `(c.querySelector('#amount').value = '50', c.querySelector('#amount').dispatchEvent(new Event('input', { bubbles: true })), true)`));
  await page.until(card('t-fx', `c.querySelector('#out').textContent === '46.50 EUR'`));
});
await check('element hider hides what you click', async () => {
  await install('t-hide', await template('element-hider.html'));
  await page.until(card('t-hide', `c.querySelector('#reset').disabled`));
  await page.ev(card('t-hide', `c.querySelector('#pick').click()`));
  await sleep(200);
  await page.ev(`document.getElementById('ad').dispatchEvent(new MouseEvent('click', {bubbles: true, composed: true, cancelable: true}))`);
  await page.until(`getComputedStyle(document.getElementById('ad')).display === 'none'`);
});
await check('page tools come back after reload', async () => {
  await page.ev('location.reload()');
  await sleep(800);
  for (const id of ['t-color', 't-fx', 't-hide']) await page.until(card(id, 'true'));
  await page.until(`getComputedStyle(document.getElementById('ad')).display === 'none'`);
});
await page.shot(path.join(shots, 'dock.png'));
await check('stopping removes the card and undoes the change', async () => {
  await send({ type: 'stop', id: 't-hide' });
  await page.until(`getComputedStyle(document.getElementById('ad')).display !== 'none' && !(${card('t-hide', 'true')})`);
});
async function openApps() {
  await panel.until(`!!document.querySelector('#library, #recents button[title="Apps"]')`);
  await panel.ev(`if (!document.querySelector('#library')) document.querySelector('#recents button[title="Apps"]').click()`);
  await panel.until(`!!document.querySelector('#library')`);
}
await check('calculator runs in a sandboxed panel frame', async () => {
  await openApps();
  await panel.until(`[...document.querySelectorAll('#library li')].some(li => li.textContent.includes('Calculator'))`);
  await panel.ev(`[...document.querySelectorAll('#library li')].find(li => li.textContent.includes('Calculator')).querySelector('button').click()`);
  const frame = await frameTarget('#keys button');
  for (const k of ['7', '*', '6', '=']) await frame.ev(`[...document.querySelectorAll('#keys button')].find(b => b.textContent === '${k}').click()`);
  await frame.until(`document.querySelector('#screen').value === '42'`);
  await panel.ev(`document.querySelector('[title="Close viewer"]').click()`);
  await panel.until(`document.querySelector('#viewer').hidden && !!document.querySelector('#library [data-run="template:calculator.html"]')`);
  await frame.until(`document.querySelector('#screen').value === '42'`); // still running after Back
  await panel.ev(`document.querySelector('#library [data-run="template:calculator.html"]').click()`);
  await panel.until(`!document.querySelector('#viewer').hidden`);
  await frame.until(`document.querySelector('#screen').value === '42'`);
  await panel.ev(`document.querySelector('[title="Close viewer"]').click()`);
  await panel.ev(`document.querySelector('#library .ib[data-menu="template:calculator.html"]').click()`);
  await panel.until(`!!document.querySelector('[data-end="template:calculator.html"]')`);
  await panel.ev(`document.querySelector('[data-end="template:calculator.html"]').click()`);
  await panel.until(`!document.querySelector('#stage iframe')`);
});

await check('an app in another language gets its errors in that language outside pages too', async () => {
  await install('t-es', tool({ name: 'es', surface: 'background', errors: { OFFLINE: 'Sin conexión.', OTHER: 'Algo falló.' } }, `tk.log('info', ['OFFLINE', 'ACCESS_DENIED'].map(code => tk.why(new Error(code))).join(' '))`));
  const end = Date.now() + 5000;
  while (!(await logs('t-es')).length && Date.now() < end) await sleep(100);
  expect(JSON.stringify(await logs('t-es')).includes('Sin conexión. Algo falló.'), JSON.stringify(await logs('t-es')));
  await send({ type: 'remove', id: 't-es' });
});

console.log('Permissions');
await check('sensitive tool does not run before approval', async () => {
  const r = await install('t-deny', tool({ name: 'deny', surface: 'background', capabilities: ['history'] }, `tk.log('info', 'ran')`), false);
  expect(r.needsApproval?.[0] === 'history', 'no approval requested');
  await sleep(400);
  expect(!(await logs('t-deny')).length, 'ran anyway');
});
await check('approval dialog in the panel works', async () => {
  await send({ type: 'save', id: 't-ui', html: tool({ name: 'ui-approve', surface: 'background', capabilities: ['tabs'] }, `tk.log('info', 'tabs ' + (await chrome.tabs.query({})).length)`) });
  await openApps();
  await panel.until(`[...document.querySelectorAll('#library li')].some(li => li.textContent.includes('ui-approve'))`);
  await panel.ev(`[...document.querySelectorAll('#library li')].find(li => li.textContent.includes('ui-approve')).querySelector('[data-run]').click()`);
  await panel.until(`document.querySelector('#approve')?.open`);
  await panel.ev(`document.querySelector('#approve button[value=yes]').click()`);
  await waitLog('t-ui', 'tabs ');
});
await check('cancelling the approval runs nothing', async () => {
  await send({ type: 'save', id: 't-no', html: tool({ name: 'ui-cancel', surface: 'background', capabilities: ['history'] }, `tk.log('info', 'ran')`) });
  await panel.until(`[...document.querySelectorAll('#library li')].some(li => li.textContent.includes('ui-cancel'))`);
  await panel.ev(`[...document.querySelectorAll('#library li')].find(li => li.textContent.includes('ui-cancel')).querySelector('[data-run]').click()`);
  await panel.until(`document.querySelector('#approve')?.open`);
  await panel.ev(`document.querySelector('#approve button[value=no]').click()`);
  await sleep(400);
  expect(!(await send({ type: 'status' })).running['t-no'], 'it ran');
});
await check('undeclared API is refused, extension storage is out of reach, bridge is blocked', async () => {
  await install('t-limit', tool({ name: 'limit', surface: 'background', capabilities: ['network'] }, `
    await chrome.bookmarks.getTree().then(() => tk.log('info', 'LEAK bookmarks'), e => tk.log('info', 'refused bookmarks'));
    tk.log('info', 'storage ' + JSON.stringify(await chrome.storage.local.get(null)));
    let leak = '';
    for (const at of ['127.0.0.1:7717', '127.0.0.1:${PORT}', 'localhost:${PORT}', 'x.localhost:${PORT}', '0.0.0.0:${PORT}', '[::1]:${PORT}', '[::ffff:127.0.0.1]:${PORT}'])
      await tk.fetch('http://' + at + '/status').then(() => { leak += at + ' '; }, e => { if (!e.message.includes('bridge')) leak += at + ' '; });
    tk.log('info', leak ? 'LEAK bridge ' + leak : 'refused bridge');`));
  const all = await waitLog('t-limit', 'refused bridge');
  expect(all.some(l => l.includes('refused bookmarks')), 'bookmarks allowed');
  expect(all.includes('info: storage {}'), 'saw other storage: ' + all);
});
await check('a web page cannot reach the bridge', async () => {
  const r = await page.ev(`fetch('http://127.0.0.1:${PORT}/tools', {headers: {'x-tansy-token': 'x'}}).then(r => r.status, () => 'blocked')`);
  expect(r === 'blocked', 'got ' + r);
});

console.log('Extension APIs from a tool');
const apis = {
  tabs: `const t = await chrome.tabs.create({ url: 'about:blank', active: false }); await chrome.tabs.remove(t.id);`,
  windows: `await chrome.windows.getAll();`,
  tabGroups: `await chrome.tabGroups.query({});`,
  bookmarks: `const b = await chrome.bookmarks.create({ title: 'ts', url: 'https://example.com/' }); await chrome.bookmarks.remove(b.id);`,
  history: `await chrome.history.addUrl({ url: 'https://example.com/h' }); const h = await chrome.history.search({ text: 'example.com/h' }); if (!h.length) throw new Error('no history');`,
  downloads: `await chrome.downloads.download({ url: 'data:text/plain,hello', filename: 'tansy-test.txt' });`,
  notifications: `await chrome.notifications.create({ title: 't', message: 'm' });`,
  cookies: `await chrome.cookies.set({ url: 'https://example.com/', name: 'ts', value: '1' }); if ((await chrome.cookies.get({ url: 'https://example.com/', name: 'ts' })).value !== '1') throw new Error('no cookie');`,
  contextMenus: `await chrome.contextMenus.create({ id: 'm', title: 'Tansy test', contexts: ['all'] }); await chrome.contextMenus.update('m', { title: 'x' });`,
  declarativeNetRequest: `await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [9], addRules: [{ id: 9, priority: 1, action: { type: 'block' }, condition: { urlFilter: '||blocked.invalid', resourceTypes: ['image'] } }] });`,
  sessions: `await chrome.sessions.getRecentlyClosed();`,
  topSites: `await chrome.topSites.get();`,
  readingList: `await chrome.readingList.query({});`,
  tts: `await chrome.tts.getVoices();`,
  idle: `await chrome.idle.queryState(60);`,
  power: `await chrome.power.requestKeepAwake('system'); await chrome.power.releaseKeepAwake();`,
  system: `await chrome.system.cpu.getInfo(); await chrome.system.memory.getInfo();`,
  webNavigation: `await chrome.webNavigation.getAllFrames({ tabId: 1 }).catch(e => { if (e.message.includes('capabilities')) throw e; });`,
  network: `const r = await tk.fetch(${JSON.stringify(SITE)}); if (!(await r.text()).includes('Test shop')) throw new Error('bad body');`,
  alarms: `await chrome.alarms.create('soon', { delayInMinutes: 5 }); const a = await chrome.alarms.getAll(); if (a[0].name !== 'soon') throw new Error('name ' + a[0].name);`
};
await install('t-api', tool({ name: 'api', surface: 'background', capabilities: Object.keys(apis) },
  Object.entries(apis).map(([k, v]) => `try { ${v} tk.log('info', 'PASS ${k}'); } catch (e) { tk.log('info', 'BAD ${k} ' + e.message); }`).join('\n') + `\ntk.log('info', 'DONE');`));
const results = await waitLog('t-api', 'DONE', 20000).catch(e => [e.message]);
for (const name of Object.keys(apis)) await check(`chrome ${name}`, async () => expect(results.includes('info: PASS ' + name), results.find(l => l.includes(name)) || results.join()));

console.log('Events, persistence, other surfaces');
await check('background tool receives an alarm event', async () => {
  await install('t-alarm', tool({ name: 'alarm', surface: 'background', capabilities: ['alarms'] }, `
    chrome.alarms.onAlarm.addListener(a => tk.log('info', 'fired ' + a.name));
    await chrome.alarms.create('x', { when: Date.now() + 1500 });`));
  await waitLog('t-alarm', 'fired x', 40000);
});
await check('page tool receives a browser event', async () => {
  await install('t-ev', tool({ name: 'ev', surface: 'page', capabilities: ['bookmarks'] }, `
    chrome.bookmarks.onCreated.addListener((id, b) => { root.querySelector('p').textContent = 'saw ' + b.title; });
    await new Promise(r => setTimeout(r, 300));
    await chrome.bookmarks.create({ title: 'evt', url: 'https://example.com/e' });`, '<p>waiting</p>'));
  await page.until(card('t-ev', `c.querySelector('p').textContent === 'saw evt'`));
});
await check('background tool runs code inside an open page', async () => {
  await page.ev('window.pageSecret = 7');
  await chrome.cdp('Target.activateTarget', { targetId: page.targetId });
  await install('t-run', tool({ name: 'run', surface: 'background', capabilities: ['pages', 'tabs'] }, `
    const [t] = await chrome.tabs.query({ url: ${JSON.stringify(SITE + '*').replace(/:\d+/, '')} });
    tk.log('info', 'h1 ' + await tk.page.run('document.querySelector("h1").textContent', { tabId: t.id }));
    tk.log('info', 'main ' + await tk.page.run('window.pageSecret', { tabId: t.id, world: 'MAIN' }));`));
  const all = await waitLog('t-run', 'main ');
  expect(all.includes('info: h1 Test shop') && all.includes('info: main 7'), all.join());
});
await check('content-script style tool with no card', async () => {
  await install('t-cs', tool({ name: 'cs', surface: 'page', ui: false }, `document.documentElement.dataset.cs = 'yes'; tk.onCleanup(() => delete document.documentElement.dataset.cs);`));
  await page.until(`document.documentElement.dataset.cs === 'yes'`);
});
await check('a rejected edit leaves the previous registration and running code intact', async () => {
  const id = 't-cs';
  const before = (await send({ type: 'status' })).tools[id];
  await send({ type: 'save', id, html: tool({ name: 'broken' }, 'const = ;') })
    .then(() => { throw new Error('saved invalid code'); }, e => expect(e.message.includes('Syntax'), e.message));
  const after = await send({ type: 'status' });
  expect(after.running[id] && after.tools[id].html === before.html, 'lost working tool');
  await page.ev('location.reload()');
  await page.until(`document.documentElement.dataset.cs === 'yes' && document.readyState === 'complete'`);
});
await check('a broader capability requires a fresh approval and stops the previous tool', async () => {
  const id = 't-cs';
  await send({ type: 'save', id, html: tool({ name: 'cs', ui: false, capabilities: ['tabs'] }, 'tk.log("ran")') });
  await page.until(`!document.documentElement.dataset.cs`);
  expect(!(await send({ type: 'status' })).running[id], 'tool restarted automatically');
  expect((await send({ type: 'run', id })).needsApproval?.includes('tabs'), 'no new approval requested');
});
await check('syntax errors are reported, not silent', async () => {
  await send({ type: 'save', id: 't-bad', html: tool({ name: 'bad' }, `const = ;`) })
    .then(() => { throw new Error('saved invalid code'); }, e => expect(e.message.includes('Syntax'), e.message));
  expect(!(await send({type:'status'})).tools['t-bad'], 'stored invalid code');
});

console.log('CLI folder');
const file = path.join(work, 'tools', 'hello.html');
await check('a file in the folder appears in the extension', async () => {
  fs.writeFileSync(file, tool({ name: 'From CLI' }, '', '<b>version one</b>'));
  await panel.until(`chrome.storage.local.get('appCatalog').then(s => s.appCatalog.apps.some(a => a.kind === 'html' && a.id === 'cli:hello.html'))`);
});
await check('runs, and saving the file again updates the page live', async () => {
  await send({ type: 'run', id: 'cli:hello.html' });
  await page.until(card('cli:hello.html', `c.querySelector('b').textContent === 'version one'`));
  fs.writeFileSync(file, tool({ name: 'From CLI' }, '', '<b>version two</b>'));
  await page.until(card('cli:hello.html', `c.querySelector('b').textContent === 'version two'`));
});
await check('status command sees the extension and tool logs', async () => {
  fs.writeFileSync(file, tool({ name: 'From CLI' }, `tk.log('info', 'hello from page')`, '<b>three</b>'));
  await waitLog('cli:hello.html', 'hello from page');
  const { out } = await cli('status');
  expect(out.includes('hello from page') && out.includes('extensionLastSeen'), out.slice(0, 200));
});
if (!process.env.REAL) await check('editing a synced tool in chat keeps the file and saves an independent copy', async () => {
  const before = fs.readFileSync(file, 'utf8');
  await clickIn('#library .ib[data-menu="cli:hello.html"]');
  await clickIn('[data-edit="cli:hello.html"]');
  await type('Hide the ad');
  await idle();
  await panel.until(inBlock(`!!${runButton}`));
  const { tools } = await send({type:'status'});
  expect(tools['cli:hello.html'].html === before && fs.readFileSync(file,'utf8') === before,'overwrote the synced tool');
  expect(Object.values(tools).some(t=>t.source==='chat' && t.name==='Hide the ad'),'missing copy');
});
await check('deleting the file removes the tool', async () => {
  fs.rmSync(file);
  await page.until(`!(${card('cli:hello.html', 'true')})`);
});

if (process.env.REAL) {
  console.log('Chat → Claude Code → running tool (real model)');
  for (const id of Object.keys((await send({ type: 'status' })).running)) await send({ type: 'stop', id });
  const ask = async (prompt, fresh = true) => {
    await panel.ev(`document.querySelector('[title="Back to chat"]')?.click()`);
    await panel.until('!!document.querySelector("#msg")');
    if (fresh) await panel.ev(`document.querySelector('[title="New chat"]')?.click()`);
    if (fresh) await limitAccess();
    await chrome.cdp('Target.activateTarget', { targetId: page.targetId });
    await type(prompt);
    await sleep(500);
    await idle(240000);
    expect(!await panel.ev(`document.querySelector('.log .err')?.textContent`), await panel.ev(`document.querySelector('.log .err')?.textContent`));
    return Object.values((await send({ type: 'status' })).tools).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  };
  const runFromChat = async () => {
    await chrome.cdp('Target.activateTarget', { targetId: panel.targetId }); // a real side panel is always visible
    await panel.ev(inBlock(`(${runButton}.click(), true)`));
    await sleep(400);
    if (await panel.ev(`document.querySelector('#approve')?.open`)) await clickIn('#approve button[value=yes]');
  };
  let made;
  await check('prompt: a page tool that changes the page', async () => {
    made = await ask('Make a page tool with one button labelled "Grayscale" that toggles all images on the page to grayscale using img.style.filter.');
    await runFromChat();
    await page.until(card(made.id, `[...c.querySelectorAll('button')].some(b => /grayscale/i.test(b.textContent))`), 15000);
    await page.ev(card(made.id, `([...c.querySelectorAll('button')].find(b => /grayscale/i.test(b.textContent)).click(), true)`));
    await page.until(`document.getElementById('img').style.filter.includes('grayscale')`);
    await page.shot(path.join(shots, 'generated.png'));
  });
  await check('follow-up prompt edits the same tool live', async () => {
    const next = await ask('Also add a second button labelled "Count links" that writes the number of links on the page into the card as "Links: N".', false);
    expect(next.id === made.id, 'made a new tool');
    await page.until(card(made.id, `[...c.querySelectorAll('button')].some(b => /count links/i.test(b.textContent))`), 15000);
    await page.ev(card(made.id, `([...c.querySelectorAll('button')].find(b => /count links/i.test(b.textContent)).click(), true)`));
    await page.until(card(made.id, `c.textContent.includes('Links: 2')`));
  });
  await check('prompt: a tool using a chrome API, approved by the user', async () => {
    const t = await ask('Make a background tool that, as soon as it starts, bookmarks https://example.org/ with the title "Made by chat" and then logs "bookmarked" with tk.log.');
    expect(t.capabilities.includes('bookmarks'), 'capabilities: ' + t.capabilities);
    await runFromChat();
    await waitLog(t.id, 'bookmarked', 15000)
    expect(await panel.ev(`chrome.bookmarks.search({ title: 'Made by chat' }).then(r => r.length)`), 'no bookmark');
  });
  await panel.shot(path.join(shots, 'chat.png'));
}

} finally {
await cli('stop');
await chrome?.close();
bridge.kill();
site.close();
fs.rmSync(work, { recursive: true, force: true });
}
console.log(`\n${failed ? failed + ' FAILED' : 'All passed'}. Screenshots in ${shots}`);
process.exit(failed ? 1 : 0);
