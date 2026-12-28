// Every part, once. The docs page, the chat's instructions, the checker and the tests all read this list.
// `use` is the line the chat sees. `not` names the mistake, why, and what to use instead.
const row = (label, part) => `<label data-ui="check" data-side="end">${label}${part}</label>`;

export const PARTS = [
  // ---- Actions
  { name: 'button', group: 'Actions', use: 'data-variant="primary|ghost|danger", data-size="small|large", data-icon="NAME", data-wide. Icon only: no text, add aria-label. data-loading shows a spinner.',
    variants: { variant: ['primary', 'ghost', 'danger'], size: ['small', 'large'] },
    not: ['Two primary buttons in one view', 'nobody can tell which one is the point', 'one primary, the rest plain'],
    example: `<div data-ui="row">
  <button data-ui="button" data-variant="primary">Convert page</button>
  <button data-ui="button">Reset</button>
  <button data-ui="button" data-variant="ghost" data-icon="settings" aria-label="Settings"></button>
</div>` },
  { name: 'copy', attr: 'data-copy', group: 'Actions', use: 'on any button: data-copy="text" or data-copy="#id" copies and shows "Copied" by itself.',
    example: `<button data-ui="button" data-icon="copy" data-copy="#f6f6f6">Copy colour</button>` },
  { name: 'hold', group: 'Actions', use: '<button data-ui="hold">: fires "confirm" after being held. For deleting many things at once.',
    not: ['Anything that can be undone', 'holding is slow', 'a normal button and a toast with Undo'],
    example: `<button data-ui="hold" data-icon="trash">Hold to clear history</button>` },
  { name: 'menu', group: 'Actions', use: 'first child is the trigger button, then <div data-part="list"> of buttons and <hr>. data-align="end", item data-tone="danger".',
    variants: { align: ['start', 'end'] },
    not: ['Choosing a value that stays visible', 'a menu hides the current choice', 'select or segmented'],
    example: `<div data-ui="menu">
  <button data-ui="button" data-icon="more" aria-label="More actions"></button>
  <div data-part="list">
    <button data-icon="edit">Rename</button>
    <button data-icon="copy">Duplicate</button>
    <hr>
    <button data-icon="trash" data-tone="danger">Delete</button>
  </div>
</div>` },

  // ---- Fields
  { name: 'field', group: 'Fields', use: 'wraps <label>, one control and an optional <small> hint. Set field.dataset.error = "message" to show a problem, delete it to clear.',
    example: `<form data-ui="stack" data-gap="large">
  <div data-ui="field"><label>Site</label><input type="url" placeholder="https://example.com" required data-message="Enter a full address, starting with https://"><small>The tool only runs here.</small></div>
  <div data-ui="field"><label>Note</label><textarea placeholder="What is it for?"></textarea></div>
  <button data-ui="button" data-variant="primary">Save</button>
</form>` },
  { name: 'search', group: 'Fields', use: 'wraps <input type="search">; adds the icon and a clear button.',
    example: `<div data-ui="search"><input type="search" placeholder="Search tabs"></div>` },
  { name: 'stepper', group: 'Fields', use: '<input type="number" data-ui="stepper" min max step>: minus and plus buttons that repeat while held.',
    not: ['Numbers people type, like a price', 'stepping to 1,250 is hopeless', 'input type=number'],
    example: `<input type="number" data-ui="stepper" value="30" min="5" max="120" step="5" aria-label="Minutes">` },
  { name: 'select', tag: true, group: 'Fields', use: 'plain <select>: 4 to 12 options. Already styled.',
    example: `<select aria-label="Where it runs"><option>This page</option><option selected>This site</option><option>Every site</option><option>Only when I ask</option></select>` },
  { name: 'combobox', group: 'Fields', use: '<select data-ui="combobox">: searchable, for more than 12 options. Use it like a normal select; options can be added later.',
    example: `<select data-ui="combobox" aria-label="Currency" data-placeholder="Search currencies"><option>EUR Euro</option><option selected>USD US dollar</option><option>GBP British pound</option><option>ARS Argentine peso</option><option>BRL Brazilian real</option><option>CAD Canadian dollar</option><option>CHF Swiss franc</option><option>CLP Chilean peso</option><option>JPY Japanese yen</option><option>MXN Mexican peso</option><option>SEK Swedish krona</option><option>UYU Uruguayan peso</option></select>` },
  { name: 'slider', tag: true, group: 'Fields', use: 'plain <input type="range">. data-output="#id" data-unit="%" writes the value into another element.',
    example: `<div data-ui="stack" data-gap="small">
  <div data-ui="row" data-align="between"><label for="dim">Dim the page</label><span class="muted" id="dim-value"></span></div>
  <input type="range" id="dim" min="0" max="90" value="35" data-output="#dim-value" data-unit="%">
</div>` },

  // ---- Choices
  { name: 'switch', group: 'Choices', use: '<input type="checkbox" data-ui="switch">: on or off, applies at once. Put it in <label data-ui="check" data-side="end">Label …</label>.',
    not: ['A form with a Save button', 'a switch promises it already happened', 'checkbox'],
    example: `<div data-ui="stack">
  ${row('Hide sponsored results', '<input type="checkbox" data-ui="switch" checked>')}
  ${row('Keep it on for every site', '<input type="checkbox" data-ui="switch">')}
</div>` },
  { name: 'check', group: 'Choices', use: '<label data-ui="check"><input type="checkbox"> Label</label>, or type="radio" with one name. data-side="end" puts the control on the right.',
    variants: { side: ['end'] },
    example: `<div data-ui="row" data-gap="large">
  <label data-ui="check"><input type="checkbox" checked> Images</label>
  <label data-ui="check"><input type="checkbox"> Video</label>
  <label data-ui="check"><input type="radio" name="when" checked> Now</label>
  <label data-ui="check"><input type="radio" name="when"> Later</label>
</div>` },
  { name: 'segmented', group: 'Choices', use: 'buttons with value="…", data-value="…" on the wrapper. Read el.value, listen for "change". 2 to 4 short options. data-wide fills the row.',
    not: ['More than 4 options', 'labels get cut off', 'select'],
    example: `<div data-ui="segmented" data-value="site" aria-label="Where it runs">
  <button value="page">This page</button>
  <button value="site">This site</button>
  <button value="all">Everywhere</button>
</div>` },

  // ---- Layout
  { name: 'stack', group: 'Layout', use: 'children in a column. data-gap="small|large".', variants: { gap: ['small', 'large'] },
    example: `<div data-ui="stack"><b>Currency</b><p class="muted">Prices on this page are in dollars.</p></div>` },
  { name: 'row', group: 'Layout', use: 'children side by side, wrapping. data-align="between|end", data-grow on a child that should fill.', variants: { gap: ['small', 'large'], align: ['between', 'end'] },
    example: `<div data-ui="row"><input data-grow placeholder="Word to highlight" aria-label="Word"><button data-ui="button">Add</button></div>` },
  { name: 'grid', group: 'Layout', use: 'equal columns: data-cols="2|3|4|5".', variants: { cols: ['2', '3', '4', '5'] },
    example: `<div data-ui="grid" data-cols="3"><button data-ui="button">1×</button><button data-ui="button">1.5×</button><button data-ui="button">2×</button></div>` },
  { name: 'card', group: 'Layout', use: 'groups things. data-variant="inset|raised". Page tools already sit in a card, so use inset there.', variants: { variant: ['inset', 'raised'] },
    not: ['A card inside a card inside a card', 'every edge is noise', 'one card, and space between groups'],
    example: `<div data-ui="card"><h3>Reading mode</h3><p class="muted">Hides everything except the article.</p><div data-ui="card" data-variant="inset"><div data-ui="row" data-align="between"><small>Last used</small>Today, 09:40</div></div></div>` },
  { name: 'tabs', group: 'Layout', use: '<div data-part="list"> of buttons, then one <div data-part="panel"> per button, in order.',
    example: `<div data-ui="tabs">
  <div data-part="list"><button>Saved</button><button>Recent</button></div>
  <div data-part="panel"><p class="muted">12 colours from 4 sites.</p></div>
  <div data-part="panel"><p class="muted">Nothing picked today.</p></div>
</div>` },
  { name: 'accordion', group: 'Layout', use: '<details data-ui="accordion"><summary>Title</summary><p>…</p></details>. Same name="…" keeps one open at a time.',
    example: `<div>
  <details data-ui="accordion" name="faq" open><summary>Which pages can it read?</summary><p>Only the sites listed in the tool.</p></details>
  <details data-ui="accordion" name="faq"><summary>Does it stay on?</summary><p>Yes, until you press Stop.</p></details>
</div>` },

  // ---- Over the page
  { name: 'dialog', group: 'Overlays', use: '<dialog data-ui="dialog" id="x"> with <h2>, <p>, <div data-part="footer">. Open with data-open="#x" on a button or el.showModal(); data-close on a button closes it. For yes/no use await tk.confirm().',
    not: ['Telling people something worked', 'it stops them for nothing', 'toast'],
    example: `<button data-ui="button" data-open="#rename">Rename tool</button>
<dialog data-ui="dialog" id="rename">
  <h2>Rename tool</h2>
  <div data-ui="field"><label>Name</label><input value="Hide sponsored flights"></div>
  <div data-part="footer"><button data-ui="button" data-close>Cancel</button><button data-ui="button" data-variant="primary" data-close="save">Save</button></div>
</dialog>` },
  { name: 'sheet', group: 'Overlays', use: '<dialog data-ui="sheet">: same as dialog, but slides up and can be pulled down to close. For longer content in the side panel.',
    example: `<button data-ui="button" data-open="#filters">Filters</button>
<dialog data-ui="sheet" id="filters">
  <h2>Filters</h2>
  <label data-ui="check" data-side="end">Direct flights only<input type="checkbox" data-ui="switch" checked></label>
  <label data-ui="check" data-side="end">Cabin bag included<input type="checkbox" data-ui="switch"></label>
  <button data-ui="button" data-variant="primary" data-wide data-close>Show 14 flights</button>
</dialog>` },
  { name: 'popover', group: 'Overlays', use: 'first child is the trigger button, then <div data-part="content">. For a few settings next to what they change.', variants: { align: ['start', 'end'] },
    example: `<div data-ui="popover">
  <button data-ui="button" data-icon="text">Text size</button>
  <div data-part="content" data-ui="stack"><label for="size">Text size</label><input type="range" id="size" min="12" max="28" value="18"></div>
</div>` },
  { name: 'tip', attr: 'data-tip', group: 'Overlays', use: 'data-tip="Short label" on any control. Only names things; never the only place something is said.',
    example: `<div data-ui="row" data-gap="small">
  <button data-ui="button" data-variant="ghost" data-icon="bookmark" data-tip="Save"></button>
  <button data-ui="button" data-variant="ghost" data-icon="download" data-tip="Download"></button>
  <button data-ui="button" data-variant="ghost" data-icon="external" data-tip="Open in a tab"></button>
</div>` },
  { name: 'toast', js: true, group: 'Overlays', use: 'tk.toast("Saved"), or tk.toast("Tab closed", {action: "Undo", onAction: fn, tone: "danger|info|loading"}).',
    not: ['Errors about a field', 'it leaves before they can fix it', 'field with data-error'],
    example: `<div data-ui="row"><button data-ui="button" data-demo="toast">Save</button><button data-ui="button" data-demo="undo">Close tab</button><button data-ui="button" data-demo="confirm">Delete tool</button><button data-ui="button" data-demo="busy">Load rates</button></div>` },

  // ---- Data
  { name: 'list', group: 'Data', use: '<ul data-ui="list"> of items. data-sortable: drag or arrow keys, fires "reorder" {from, to}. data-removable: swipe or ×, fires "remove" on the item (preventDefault keeps it).',
    example: `<ul data-ui="list" data-sortable data-removable>
  <li data-ui="item"><div><b>Hide sponsored flights</b><small>skylark.example</small></div></li>
  <li data-ui="item"><div><b>Show prices in euros</b><small>All websites</small></div></li>
  <li data-ui="item"><div><b>Remind me to stretch</b><small>Every 30 minutes</small></div></li>
</ul>` },
  { name: 'item', group: 'Data', use: '<li data-ui="item"> or <button data-ui="item"> inside a list: optional icon, <div><b>Title</b><small>Detail</small></div>, then a control.',
    example: `<ul data-ui="list">
  <li data-ui="item"><i data-ui="icon" data-name="eye-off"></i><div><b>Keep my last five copied colours and show them</b><small>On · All websites</small></div><input type="checkbox" data-ui="switch" checked aria-label="Keep colours"></li>
  <li data-ui="item"><i data-ui="icon" data-name="clock"></i><div><b>Break reminder</b><small>Off</small></div><input type="checkbox" data-ui="switch" aria-label="Break reminder"></li>
</ul>` },
  { name: 'stat', group: 'Data', use: '<b>Value</b><small>Label</small>. data-tone="ok|danger" on the small for a change.',
    example: `<div data-ui="grid"><div data-ui="stat"><b>€1,284.50</b><small>Cart total</small></div><div data-ui="stat"><b>38</b><small data-tone="ok">12 fewer than last week</small></div></div>` },
  { name: 'table', tag: true, group: 'Data', use: 'plain <table>. data-num on number cells and their headers.',
    example: `<table><thead><tr><th>Site</th><th data-num>Time</th></tr></thead><tbody><tr><td>github.com</td><td data-num>1:42</td></tr><tr><td>news.ycombinator.com</td><td data-num>0:18</td></tr></tbody></table>` },
  { name: 'code', group: 'Data', use: '<pre data-ui="code">: text to copy or read exactly.',
    example: `<pre data-ui="code" id="snippet">rgb(36 95 214)</pre>` },
  { name: 'swatch', group: 'Data', use: '<i data-ui="swatch" style="background:#hex">: shows a colour.',
    example: `<div data-ui="row"><i data-ui="swatch" style="background:#245fd6"></i><i data-ui="swatch" style="background:#0e7a43"></i><i data-ui="swatch" style="background:#f0c05a"></i></div>` },

  // ---- Status
  { name: 'badge', group: 'Status', use: 'a short label. data-tone="ok|warn|danger".', variants: { tone: ['ok', 'warn', 'danger'] },
    example: `<div data-ui="row"><span data-ui="badge">Draft</span><span data-ui="badge" data-tone="ok">Running</span><span data-ui="badge" data-tone="warn">Needs permission</span><span data-ui="badge" data-tone="danger">Failed</span></div>` },
  { name: 'note', group: 'Status', use: 'a message that stays: icon, then text. data-tone="ok|warn|danger".', variants: { tone: ['ok', 'warn', 'danger'] },
    example: `<div data-ui="note" data-tone="danger"><i data-ui="icon" data-name="alert"></i><div>Could not load the rates. Check your connection and try again.</div></div>` },
  { name: 'status', group: 'Status', use: '<p data-ui="status" data-live>: a dot and a line; data-live pulses while waiting.', variants: { tone: ['ok', 'warn', 'danger'] },
    example: `<div data-ui="stack" data-gap="small"><p data-ui="status" data-live>Waiting for your agent…</p><p data-ui="status" data-tone="ok">Connected</p></div>` },
  { name: 'progress', tag: true, group: 'Status', use: 'plain <progress value max>; without value it shows ongoing work.',
    example: `<div data-ui="stack"><progress value="66" max="100" aria-label="Setup"></progress><progress aria-label="Loading"></progress></div>` },
  { name: 'spinner', group: 'Status', use: '<i data-ui="spinner">. For a button use data-loading instead.', example: `<i data-ui="spinner" role="img" aria-label="Loading"></i>` },
  { name: 'skeleton', group: 'Status', use: '<i data-ui="skeleton" style="width:60%">: holds the place of text that is loading.', example: `<div data-ui="stack"><i data-ui="skeleton" style="width:70%"></i><i data-ui="skeleton" style="width:45%"></i></div>` },
  { name: 'empty', group: 'Status', use: 'icon, <b>What is missing</b>, <span>how to fill it</span>, optional button.',
    example: `<div data-ui="empty"><i data-ui="icon" data-name="color"></i><b>No colours yet</b><span>Pick one from the page and it stays here.</span><button data-ui="button">Pick a colour</button></div>` },
  { name: 'steps', group: 'Status', use: '<ol data-ui="steps"><li>…</li></ol>: things to do in order.', example: `<ol data-ui="steps"><li>Copy the prompt</li><li>Paste it into Claude Code</li><li>Come back here, it connects by itself</li></ol>` },
  { name: 'kbd', tag: true, group: 'Status', use: 'plain <kbd>: a key.', example: `<div data-ui="row" data-gap="small"><kbd>⌥</kbd><kbd>⇧</kbd><kbd>1</kbd></div>` },
  { name: 'icon', group: 'Status', use: '<i data-ui="icon" data-name="NAME"></i>', example: `<div data-ui="row"><i data-ui="icon" data-name="bookmark"></i><i data-ui="icon" data-name="clock"></i><i data-ui="icon" data-name="globe"></i></div>` },

  // ---- Conversation
  { name: 'ask', group: 'Conversation', use: '<form data-ui="ask"><textarea placeholder="…"></textarea><button></button></form>: grows, sends on Enter. Listen for "submit".',
    example: `<form data-ui="ask"><textarea placeholder="What should change?"></textarea><button></button></form>` },
  { name: 'message', group: 'Conversation', use: 'one chat message. data-from="user" for the person.', variants: { from: ['user'] },
    example: `<div data-ui="stack" data-gap="large"><div data-ui="message" data-from="user">Hide the sponsored flights</div><div data-ui="message">Done. Three sponsored flights are hidden on this page.</div></div>` },

  // ---- App (the extension's own screens; left out of the chat's instructions)
  { name: 'header', app: true, group: 'App', use: '<header data-ui="header">: icon buttons, one <h1>, then <div data-part="actions">.',
    example: `<header data-ui="header"><button data-ui="button" data-variant="ghost" data-icon="side" aria-label="Menu"></button><h1>Tools</h1><div data-part="actions"><button data-ui="button" data-size="small">New tool</button></div></header>` },
  { name: 'group', app: true, group: 'App', use: 'a titled set of rows inside a popover: <h3>, then buttons or labels with a switch.',
    example: `<div data-ui="group"><h3>Models</h3><button aria-pressed="true"><span>Opus 5.5</span><i data-ui="icon" data-name="check"></i></button><button aria-pressed="false"><span>Sonnet 5.5</span></button></div>` },
  { name: 'chip', app: true, group: 'App', use: 'something attached to a message. A button with aria-pressed to include or leave out, or a span with a remove button.',
    example: `<div data-ui="row"><button data-ui="chip" aria-pressed="true"><i data-ui="icon" data-name="page"></i><span>skylark.example</span></button><span data-ui="chip"><span>Price: 250 dollars</span><button data-icon="x" aria-label="Remove"></button></span></div>` },
  { name: 'logo', app: true, group: 'App', use: '<i data-ui="logo" data-letter="N"> with an <img> when there is one.',
    example: `<div data-ui="row"><i data-ui="logo" data-letter="N" aria-hidden="true"></i><span>Notes</span></div>` },
  { name: 'fold', app: true, group: 'App', use: 'data-open shows its one child, and the height moves with it.',
    example: `<div data-ui="fold" data-open><div><p>Shown while open.</p></div></div>` },
  { name: 'fan', app: true, group: 'App', use: 'three <i> tiles above an empty state; the last one sits in front.',
    example: `<div data-ui="empty"><div data-ui="fan" aria-hidden="true"><i><i data-ui="icon" data-name="color"></i></i><i><i data-ui="icon" data-name="eye-off"></i></i><i><i data-ui="icon" data-name="sliders"></i></i></div><b>Make your first tool</b></div>` },
  { name: 'thread', app: true, group: 'Conversation', use: 'the scrolling list of messages; follows its end until the reader scrolls up.',
    example: `<div data-ui="thread" style="max-height:120px"><div data-ui="message" data-from="user">Hide the sponsored flights</div><div data-ui="response"><p>Done.</p></div></div>` },
  { name: 'response', app: true, group: 'Conversation', use: 'a reply as prose: paragraphs, lists, code.',
    example: `<div data-ui="response"><p>Three flights are <strong>hidden</strong>:</p><ul><li>Lisbon</li><li>Porto</li></ul></div>` },
  { name: 'reasoning', app: true, group: 'Conversation', use: '<details data-ui="reasoning"><summary><span>Thought for 4s</span></summary><ol> of steps. data-live while it works.',
    example: `<details data-ui="reasoning" open><summary><span>Thought for 4s</span></summary><ol><li><i data-ui="icon" data-name="page"></i><div>Read skylark.example</div></li><li><i data-ui="icon" data-name="check"></i><div>Done</div></li></ol></details>` },
  { name: 'shimmer', app: true, group: 'Conversation', use: 'text for something in progress.', example: `<span data-ui="shimmer">Asking your agent</span>` },
  { name: 'approval', app: true, group: 'Conversation', use: 'a call that waits for a yes: what it is, its input, then buttons.',
    example: `<div data-ui="approval"><p><b>Notes</b>: search</p><pre tabindex="0">{ "query": "groceries" }</pre><div data-part="footer"><button data-ui="button" data-variant="primary" data-size="small">Allow</button><button data-ui="button" data-size="small">Don’t allow</button></div></div>` },
];

// How a whole screen is judged. Every agent that makes or changes an app is told this.
export const screenRules = `Design the whole screen, never only the part you add. First settle what the person comes to do, what they see first and what each press leads to. When a new part changes what a screen is for, rearrange, merge or remove what was there: one starting point, and no empty state, second heading or hint left beside real content.
A search field goes above what it searches. Before a search, recent or suggested items fill the place of its results; a search replaces them there with every match, named so the person can tell them apart. Open one item only when the person picks it, never the first match by itself.
Order words such as "first" or "on top" are about what the person needs to see, not a place in the code. When a request allows layouts that differ, build the one that suits the task and say in one sentence which you chose.`;

// What the chat is told. Built from the list above, so the two can't drift apart.
export const uiGuide = icons => `Design system. Already loaded; build every interface from it. Use plain HTML elements plus data-ui. Keyboard, focus, dragging, animation, dark mode and labels are built in, so never write those yourself.
Button, input, textarea, select, checkbox, radio, range, progress, table and kbd look right with no attributes at all.
${PARTS.filter(p => !p.app && !['kbd', 'switch', 'accordion'].includes(p.name)).map(p => `- ${p.attr || p.name}: ${p.use}${p.not ? ` Not for: ${p.not[0][0].toLowerCase() + p.not[0].slice(1)} (use ${p.not[2]}).` : ''}`).join('\n')}
Icon names: ${icons.join(', ')}.
Text helpers: class "muted" (secondary), class "big" (one large number).
Also: await tk.confirm({title, body, action, tone:"danger"}) -> true or false. await tk.busy(button, promise) shows loading on a button while the promise runs. Parts you add later from the script work too.
${screenRules}
Give each view a short title and one obvious primary action. The interface explains itself through its layout, labels and button names: add no subtitle, caption or footnote that says how the tool, Tansy or its servers work, or what a control does. If something needs explaining, rename or simplify it; a data-tip is a last resort. Keep only text the user needs to act: an empty state's next step, a field's required format, an error and its fix, and one short line beside an action that sends data, contacts people or can't be undone. Use buttons named for their actions. Never use switches, toggles or collapsible sections. Sentence case, short labels, no emoji. Every control has a label or aria-label. Write real content into the markup so it looks right before the script runs. Put your own CSS on your own classes, only for layout or something the system has no part for, and use its variables, never raw colours: --ink, --ink-2, --surface, --inset, --fill, --line, --accent, --ok, --warn, --danger, --r-s, --r-m, --r-l.
Optional "theme" in the header, only when the user asks for a look: {"accent":"#rrggbb","radius":"square|soft|round","density":"compact|regular|roomy","mode":"light|dark|auto"}. Keep the theme already in the current tool.`;
