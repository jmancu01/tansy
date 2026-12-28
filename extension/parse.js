import { isCapability } from './capabilities.js';
import { ERRORS } from './errors.js';

// Tools saved before the rename start with <!-- toolsmith {...} -->, and still load.
const META = /<!--\s*(?:tansy|toolsmith)\s*(\{[\s\S]*?\})\s*-->/;
// A drawing the agent made for its tool. Only plain shapes: it goes into the panel's own page.
const ART = /^(\s*<(path|circle|rect)(\s+(d|cx|cy|r|x|y|width|height|rx)=(["'])[-\d\s.,a-zA-Z]*\5)+\s*\/>)+\s*$/;
const SCRIPT = /<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi;

export function parseTool(html) {
  if (typeof html !== 'string') throw new Error('Expected an HTML string.');
  const m = html.match(META);
  if (!m) throw new Error('Missing the <!-- tansy {...} --> header.');
  let meta;
  try { meta = JSON.parse(m[1]); } catch (e) { throw new Error('Header is not valid JSON: ' + e.message); }
  if (typeof meta.name !== 'string' || !meta.name.trim()) throw new Error('Header needs a "name".');
  const surface = meta.surface ?? 'page';
  if (!['page', 'panel', 'background'].includes(surface)) throw new Error(`Unknown surface "${surface}".`);
  const strings = (value, field) => {
    if (!Array.isArray(value) || value.some(v => typeof v !== 'string' || !v.trim()))
      throw new Error(`Header "${field}" must be an array of non-empty strings.`);
    return [...new Set(value)];
  };
  const matches = strings(meta.matches === undefined ? ['<all_urls>'] : meta.matches, 'matches');
  if (!matches.length) throw new Error('Header "matches" needs at least one URL pattern.');
  const capabilities = strings(meta.capabilities === undefined ? [] : meta.capabilities, 'capabilities');
  const unknown = capabilities.filter(c => !isCapability(c));
  if (unknown.length) throw new Error('Unknown capabilities: ' + unknown.join(', '));
  // Where a packaged template's integrations are documented, by integration id.
  const connect = Object.fromEntries(Object.entries(meta.connect ?? {})
    .filter(([, docs]) => typeof docs === 'string' && docs.startsWith('https://')));
  // The sentences of tk.why in the language of the app.
  const own = Object.entries(meta.errors ?? {}).filter(([key, text]) => Object.hasOwn(ERRORS, key) && typeof text === 'string' && text.trim());
  const errors = own.length ? Object.fromEntries(own.map(([key, text]) => [key, text.trim().slice(0, 200)])) : undefined;
  const code = [...html.matchAll(SCRIPT)].map(s => s[1]).join('\n;\n');
  const markup = html.replace(META, '').replace(SCRIPT, '')
    .replace(/<!doctype[^>]*>|<\/?(html|head|body)\b[^>]*>|<meta\b[^>]*>|<title>[\s\S]*?<\/title>/gi, '').trim();
  return {
    name: meta.name.trim().slice(0, 60),
    description: String(meta.description || ''),
    icon: typeof meta.icon === 'string' ? meta.icon : '',
    art: typeof meta.art === 'string' && meta.art.length <= 800 && ART.test(meta.art) ? meta.art : '',
    surface, capabilities, connect, code, markup, errors,
    matches,
    runAt: ['document_start', 'document_end', 'document_idle'].includes(meta.runAt) ? meta.runAt : 'document_idle',
    ui: meta.ui !== false,
    theme: meta.theme // checked where it is used: __ui.cleanTheme
  };
}

// Whether the patterns cover every website, however they are written.
export const everywhere = patterns => patterns.some(p => /^(<all_urls>|(\*|https?):\/\/\*\/)/.test(p));

// The same tool with some fields of its header changed.
export const withHeader = (html, fields) => html.replace(META, (_, json) => `<!-- tansy ${JSON.stringify({ ...JSON.parse(json), ...fields })} -->`);

// Is there anything to look at before it runs?
export const previewable = html => { try { const t = parseTool(html); return t.ui && t.surface !== 'background' && /<[a-z]/i.test(t.markup.replace(/<style[\s\S]*?<\/style>/gi, '')); } catch { return false; } };
