import { ERRORS } from '../errors.js';
import { PARTS } from './registry.js';

// Finds interface mistakes in a tool's markup and says how to fix each one. Works on text, so it runs in
// the extension, in the CLI and in tests. It never blocks a tool: ui.js already makes most of these safe.
const NAMES = new Map(PARTS.filter(p => !p.tag && !p.attr && !p.js).map(p => [p.name, p]));
const TOKEN = /^--(bg|surface|inset|fill|fill-press|ink|ink-2|line|edge|mark|solid|on-solid|accent|on-accent|ok|warn|danger|ring|raised|float|r-(s|m|l|control)|h|h-s|s[1-5]|t-(s|m|l|xl)|sans|mono)$/;
const VARIANT_HOME = { variant: 1, size: 1, tone: 1, gap: 1, align: 1, side: 1, cols: 1, from: 1 };

export function checkUI(html, icons) {
  const found = [], add = (rule, message) => { if (!found.some(f => f.message === message)) found.push({ rule, message }); };
  const markup = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<script\b[\s\S]*?<\/script\s*>/gi, '');
  const css = [...markup.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)].map(m => m[1]).join('\n');
  const body = markup.replace(/<style\b[\s\S]*?<\/style\s*>/gi, '');
  const tags = [...body.matchAll(/<([a-z][\w-]*)((?:\s+[^\s=>"']+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>"']+))?)*)\s*\/?>/gi)].map(m => ({
    tag: m[1].toLowerCase(), at: m.index, end: m.index + m[0].length,
    a: Object.fromEntries([...m[2].matchAll(/([^\s=>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g)].map(x => [x[1].toLowerCase(), x[2] ?? x[3] ?? x[4] ?? '']))
  }));
  const textAfter = t => body.slice(t.end, body.indexOf(`</${t.tag}`, t.end)).replace(/<[^>]*>/g, '').trim();
  const labelled = t => { if (t.a['aria-label'] || t.a['aria-labelledby'] || t.a.title || t.a['data-tip']) return true; if (t.a.id && tags.some(l => l.tag === 'label' && l.a.for === t.a.id)) return true; const before = body.slice(0, t.at); return before.lastIndexOf('<label') > before.lastIndexOf('</label') || before.lastIndexOf('data-ui="field"') > Math.max(before.lastIndexOf('</div'), before.lastIndexOf('</section')); };

  for (const t of tags) {
    const name = t.a['data-ui'];
    if (name != null && !NAMES.has(name)) add('unknown-part', `data-ui="${name}" does not exist. Use one of: ${[...NAMES.keys()].join(', ')}.`);
    const part = NAMES.get(name);
    for (const [k, v] of Object.entries(t.a)) {
      const key = k.startsWith('data-') && k.slice(5);
      if (part && VARIANT_HOME[key] && part.variants?.[key] && !part.variants[key].includes(v)) add('unknown-variant', `${name} has no data-${key}="${v}". Use: ${part.variants[key].join(', ')}.`);
      if (/^on[a-z]+$/.test(k)) add('inline-handler', `${k} on <${t.tag}> will not run. Use addEventListener in the script.`);
    }
    const iconName = t.a['data-icon'] ?? (name === 'icon' ? t.a['data-name'] : null);
    if (icons && iconName != null && !icons.includes(iconName)) add('unknown-icon', `There is no icon "${iconName}". Use one of: ${icons.join(', ')}.`);
    if (t.tag === 'button' && !textAfter(t) && !labelled(t) && !/data-ui="(ask)"/.test(body.slice(Math.max(0, t.at - 400), t.at))) add('no-label', `A button${t.a.id ? ` (#${t.a.id})` : ''} has no text. Add aria-label.`);
    if (/^(input|select|textarea)$/.test(t.tag) && !/^(hidden|submit|button)$/.test(t.a.type || '') && !t.a.placeholder && !labelled(t)) add('no-label', `<${t.tag}${t.a.id ? ` id="${t.a.id}"` : ''}> has no label. Wrap it in a field or add aria-label.`);
    if (name === 'switch' && t.tag !== 'input') add('wrong-element', 'switch goes on <input type="checkbox">.');
    if ((name === 'dialog' || name === 'sheet') && t.tag !== 'dialog') add('wrong-element', `${name} goes on <dialog>.`);
  }
  // A dialog is its own view, so its primary button is counted separately.
  const view = body.replace(/<dialog\b[\s\S]*?<\/dialog\s*>/gi, '');
  const primaries = (view.match(/<(?:button|a)\b[^>]*(?:data-variant="primary"|class="[^"]*\bprimary\b)/gi) || []).length;
  if (primaries > 1 && !/data-part="panel"/.test(view)) add('one-primary', `${primaries} primary buttons in one view. Keep the most important one and remove data-variant from the rest.`);
  // Declarations only: a selector such as :is(#add) is no colour.
  const rules = [...css.replace(/\/\*[\s\S]*?\*\/|url\([^)]*\)/g, '').matchAll(/[{;]\s*([\w-]+)\s*:([^;{}]*)(?=[;}])/g)].map(([, name, value]) => ({ name, value }));
  const raw = rules.map(r => /#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(/i.exec(r.value)?.[0]).find(Boolean);
  if (raw) add('raw-color', `The CSS uses a fixed colour (${raw}), which breaks dark mode and themes. Use a variable such as --ink, --surface, --line or --accent.`);
  const own = rules.find(r => TOKEN.test(r.name) || (/^font(-family)?$/.test(r.name) && !/var\(--(sans|mono)\)|inherit/.test(r.value)));
  if (own) add('own-look', `The CSS sets ${own.name}, so this app looks unlike the others. Remove it: the parts bring their shape, type and colour, and "theme" in the header is the only place to change them.`);
  // What the script shows. It is read as text, so only patterns that are always wrong count.
  const code = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)].map(m => m[1]).join('\n').replace(/(^|[^:])\/\/.*$/gm, '$1').replace(/\btk\s*\.\s*log\([^;\n]*/g, '');
  const calls = /\btk\s*\.\s*(integration|ai|fetch|page)\b/.test(code);
  const looksUp = /\[\s*\w+\??\.message\s*\]/.test(code); // a table of its own sentences
  if (calls && !/\btk\s*\.\s*why\b/.test(code) && !looksUp && /\.message\b(?!\s*[!=]==?)/.test(code))
    add('raw-error', 'The script shows the message of an error, which is a code such as ACCESS_DENIED. Show tk.why(error) instead.');
  if (/(\.toLocale(?:Date|Time)String|\bDateTimeFormat|\bRelativeTimeFormat)\(\s*(undefined|\[\s*\]|\))/.test(code))
    add('no-language', 'A date is written in the language of the browser, which can differ from the rest of the app. Pass the language the app is written in, such as "en".');
  // A date in another language tells that the app is in it, and tk.why has to follow.
  const language = /(?:\.toLocale\w*String|\b(?:DateTime|Number|RelativeTime|List)Format)\(\s*['"`](?!en\b)([a-z]{2,3})\b/.exec(code)?.[1];
  let errors = {}; try { errors = JSON.parse(/<!--\s*(?:tansy|toolsmith)\s*(\{[\s\S]*?\})\s*-->/.exec(html)[1]).errors ?? {}; } catch { /* parseTool says what is wrong with a header. */ }
  const missing = Object.keys(ERRORS).filter(key => !errors[key]);
  if (missing.length && (language || Object.keys(errors).length) && /\btk\s*\.\s*why\b/.test(code))
    add('error-language', `tk.why speaks English in this app. Add "errors" to the header with these sentences in the language of the app: ${missing.join(', ')}.`);
  const surface = /"surface"\s*:\s*"(\w+)"/.exec(/<!--\s*(?:tansy|toolsmith)\s*\{[\s\S]*?-->/.exec(html)?.[0] ?? '')?.[1];
  if (/<!--\s*(?:tansy|toolsmith)/.test(html) && (surface ?? 'page') === 'page' && !/"ui"\s*:\s*false/.test(html) && rules.some(r => /^overflow(-y)?$/.test(r.name) && /auto|scroll/.test(r.value)))
    add('own-scroll', 'The CSS gives part of the card its own scroll. The card already scrolls, and a second one cuts the edges of lists. Remove the overflow and the height that goes with it.');
  return found;
}
