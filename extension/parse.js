import { CAPABILITIES } from './capabilities.js';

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
  const unknown = capabilities.filter(c => !Object.hasOwn(CAPABILITIES, c));
  if (unknown.length) throw new Error('Unknown capabilities: ' + unknown.join(', '));
  const integrations = meta.integrations === undefined ? [] : meta.integrations;
  const seen = new Set();
  if (!Array.isArray(integrations)) throw new Error('Invalid integrations.');
  for (const entry of integrations) {
    if (surface !== 'panel' || typeof entry?.id !== 'string' || !entry.id.trim() ||
        typeof entry.revision !== 'string' || !entry.revision.trim() || seen.has(entry.id) ||
        !strings(entry.operations, 'operations').length) throw new Error('Invalid panel integration.');
    seen.add(entry.id);
  }
  const code = [...html.matchAll(SCRIPT)].map(s => s[1]).join('\n;\n');
  const markup = html.replace(META, '').replace(SCRIPT, '')
    .replace(/<!doctype[^>]*>|<\/?(html|head|body)\b[^>]*>|<meta\b[^>]*>|<title>[\s\S]*?<\/title>/gi, '').trim();
  return {
    name: meta.name.trim().slice(0, 60),
    description: String(meta.description || ''),
    icon: typeof meta.icon === 'string' ? meta.icon : '',
    art: typeof meta.art === 'string' && meta.art.length <= 800 && ART.test(meta.art) ? meta.art : '',
    surface, capabilities, integrations, code, markup,
    matches,
    runAt: ['document_start', 'document_end', 'document_idle'].includes(meta.runAt) ? meta.runAt : 'document_idle',
    ui: meta.ui !== false,
    theme: meta.theme // checked where it is used: __ui.cleanTheme
  };
}

// Is there anything to look at before it runs?
export const previewable = html => { try { const t = parseTool(html); return t.ui && t.surface !== 'background' && /<[a-z]/i.test(t.markup.replace(/<style[\s\S]*?<\/style>/gi, '')); } catch { return false; } };
