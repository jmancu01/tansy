#!/usr/bin/env node
// Stands in for `claude -p` in the tests: same output format, fixed answers.
import fs from 'node:fs';
if (process.argv.includes('--version')) { console.log('0.0.0 (fake)'); process.exit(0); }
const out = o => console.log(JSON.stringify(o));
if (process.argv[2] === 'auth') { out({loggedIn:true}); process.exit(0); }
let input = '';
// With connectors the bridge talks the control protocol: list one connector, then ask before calling it.
if (process.argv.includes('--input-format')) {
  const { createInterface } = await import('node:readline');
  const answer = (request_id, response) => out({ type: 'control_response', response: { subtype: 'success', request_id, response } });
  for await (const line of createInterface({ input: process.stdin })) {
    const m = JSON.parse(line);
    if (m.request?.subtype === 'initialize') answer(m.request_id, { account: { email: 'test@example.com', subscriptionType: 'Claude Pro' }, models: [
      { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)' }, { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5' },
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5' }, { value: 'fable', resolvedModel: 'claude-fable-5-2', displayName: 'Fable 5.2' }] });
    if (m.request?.subtype === 'mcp_status') answer(m.request_id, { mcpServers: [{ name: 'claude.ai Notes', status: 'connected', tools: [{ name: 'search', annotations: { readOnly: true } }] }, { name: 'claude.ai Mail', status: 'needs-auth' }] });
    if (m.type === 'user') out({ type: 'control_request', request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'mcp__claude_ai_Notes__search', input: { query: 'groceries' } } });
    if (m.type === 'control_response') {
      const text = m.response.response.behavior === 'allow' ? 'Your note says milk.' : 'I did not look.';
      out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
      out({ type: 'result', is_error: false, result: text });
    }
  }
  process.exit(0);
}
for await (const c of process.stdin) input += c;
// The title of a chat runs beside its first turn, so it stays out of the log.
if (process.argv[process.argv.indexOf('--model') + 1] === 'haiku') {
  const title = input.match(/<message>\n([\s\S]*)\n<\/message>/)[1];
  out({ type: 'result', subtype: 'success', is_error: false, result: title });
  process.exit(0);
}
if (process.env.TANSY_FAKE_LOG) fs.writeFileSync(process.env.TANSY_FAKE_LOG, input);
const ask = input.split('\n').filter(Boolean).at(-1) === 'Reply to the last user message only.' ? input.split('### user').at(-1) : input;
const tool = (name, css) => `Here is a tool that does it.\n\n\`\`\`html\n<!-- tansy {"name":"${name}","description":"d","surface":"page","ui":false,"matches":["http://127.0.0.1/*"]} -->\n<script>\nconst s = document.createElement('style'); s.textContent = ${JSON.stringify(css)}; document.documentElement.append(s); tk.onCleanup(() => s.remove());\n</script>\n\`\`\``;
const text = /slowly/.test(ask) ? 'One two three four five six seven eight nine ten. '.repeat(40)
  : /also/i.test(ask) ? tool('Hide the ad and the price', '#ad,#price{display:none}')
  : /hide/i.test(ask) ? tool('Hide the ad', '#ad{display:none}') : 'This is **Test shop** <img src=x onerror=alert(1)>.';
out({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'thinking' } } });
out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Looking at what is on the page.' } } });
for (let i = 0; i < text.length; i += 12) {
  out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: text.slice(i, i + 12) } } });
  await new Promise(r => setTimeout(r, 15));
}
out({ type: 'result', is_error: false, result: text });
