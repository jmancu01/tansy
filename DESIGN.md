# Design system
Plain HTML, CSS and JavaScript. The design system itself has no framework, build step or dependencies.

The extension's own screens (side panel, welcome page, chat) are built from the same parts, with one look whichever model is connected.
`panel.css` and `welcome.css` only lay things out. Parts marked `app: true` in `registry.js` are for those screens and are left out of the chat's instructions.

A tool uses standard elements such as `<button data-ui="button">Open</button>`. The stylesheet makes it
look right and the script adds keyboard, focus, labels, gestures and motion. `data-ui` belongs to the system. Classes
belong to the tool, and any CSS a tool writes wins over the system without `!important`.

## Files (`extension/ui/`)
| File | Job |
|---|---|
| `ui.css` | Tokens, then every part. The only place a colour or size is defined. |
| `ui.js` | Behaviour. `__ui.mount(root, { theme })` wakes up everything inside, including parts added later. |
| `registry.js` | Every part: how to write it, its options, what it is not for, an example. Feeds the docs, the chat and the tests. |
| `code.js` | Colours the code in a block. |
| `check.js` | `checkUI(html, icons)` lists mistakes in a tool and how to fix each one. The chat gets that list when it saves an app. |
| `block.js`, `block.css` | The component block in a chat reply: preview, Customize, Code, Run. Claude and ChatGPT skins. `writingBlock` is the same block while the tool is being written: the code streams into a window the height of the preview that replaces it. |
| `preview.html`, `preview.js` | Locked-down frame the block previews in. Gets markup, never the tool's script. |
| `index.html` | All of it on one page. |

Every tool gets `ui.js` and `ui.css`: `background.js` puts them in page tools, `sandbox.html` loads them for panel tools. A page tool that shows nothing is sent without them.

Open `chrome-extension://<id>/ui/index.html`, or run `python3 -m http.server` in `extension/` and open `/ui/`.

## Add or change a part
1. Style it in `ui.css` under `@layer ui.parts`, with tokens only.
2. If it needs behaviour, add a function with the same name to `PARTS` in `ui.js`.
3. Add it to `registry.js`. The docs page and the chat pick it up from there.
4. Run `node tests/ui.mjs`.

Why not custom elements: page tools run in Chrome's isolated world, where `customElements` is null.

## Theme
The only knobs. They live in the tool's header, so a look survives edits, exports and the CLI folder:
`"theme": {"accent":"#0e7a43","radius":"square|soft|round","density":"compact|regular|roomy","mode":"light|dark|auto"}`

Any accent works: `ui.js` moves it until text on it reaches 4.5:1 and the shape reaches 3:1 against the surface. A black or white accent becomes the system's own ink, which turns with the mode.

A tool never sets a token or a font in its CSS: every app has the same type, shapes and spacing, and only the accent tells one service from another. `checkUI` reports it as `own-look`.

## On a web page
Every app with a card shares one Tansy button near the corner of the page (`startPage` in `sdk.js`). A card is closed until the person opens it, and stays open on that site until they close it or Chrome closes. Starting an app opens it on the page in front. Closing a card never stops the app: **Pause** in the library does.
An app with nothing to offer on a page calls `tk.available(false)` and leaves the button. The card scrolls by itself, so its content has no scroll of its own.

## What an app says
`answerRules` in `prompt.js` tells every agent how a result is judged: the answer first, limits in one line at the end, "none" only after a complete search. What can be made safe is not left to the instructions:
- `tk.why(error)` turns the code of a failed call into a sentence. `error.message` stays the code, for apps that compare it. The sentences are in English (`errors.js`); an app in another language has its own in `"errors"` of its header, which also word a failed start. What Tansy words in English beyond those becomes `OTHER` there.
- `tk.cached(key, load, { keep })` never keeps a failed call, nothing, an empty text or an empty list, nor an object with only empty lists. It keeps an object only when `keep` says that it is final, because `{status: "denied"}` and a search that was cut short are answers too. Without `keep` an object is asked for again every time.
- `checkUI` reports an error shown as it comes (`raw-error`), a date with no language (`no-language`), an app in another language whose errors are in English (`error-language`) and a second scroll in a card (`own-scroll`).

When generated apps repeat a mistake, fix it here in this order: make it impossible in `sdk.js`, catch it in `check.js`, and only then add a line to the instructions.

## Colour
Named by job. `light-dark()` holds both modes, so no part mentions dark mode.
- `--bg`: The page behind everything.
- `--surface`: Cards, lists, fields, anything that holds content.
- `--inset`: A quiet area inside a surface, like code or an icon's tile.
- `--fill`: Hover, badges, tracks. Transparent, so it works on any surface.
- `--fill-press`: The same, one step darker, while something is pressed.
- `--ink`: Text and icons.
- `--ink-2`: Secondary text. Readable on every surface, so it is fine for a full sentence.
- `--line`: Dividers and the edge of a card.
- `--edge`: The edge of something you can use, like a field or a button.
- `--mark`: An empty checkbox, a switch that is off. 3:1 on surfaces.
- `--solid`: The primary button. Black until a tool sets an accent.
- `--on-solid`: Text on `--solid`.
- `--accent`: Something is on or chosen: switch, checkbox, slider, progress.
- `--on-accent`: Text and ticks on `--accent`.
- `--ok`: It worked. Always with words.
- `--warn`: It needs attention. Always with words.
- `--danger`: It failed, or it deletes something. Always with words.

## Shape
Inside a rounded part, the inner radius is the outer one minus the gap.
- `--r-s`: Swatches, icon tiles, tooltips.
- `--r-m`: Menus, notes, text areas, code.
- `--r-l`: Cards, lists, dialogs.
- `--r-control`: Buttons, single-line fields, segments. Pills by default.
- `--ring`: The edge of a flat card.
- `--raised`: One thing that sits above the page, like the ask bar.
- `--float`: Anything that opens over content.

## Size
- `--h`: Height of every control, so a button and a field line up.
- `--h-s`: Small controls. Their press area stays larger than they look.
- `--s1`: 4px, inside a part.
- `--s2`: 8px, between related things.
- `--s3`: 12px, inside a list row.
- `--s4`: 16px, between groups and inside cards.
- `--s5`: 24px, between sections.
- `--t-s`: Hints, labels, badges.
- `--t-m`: Everything else.
- `--t-l`: Titles.
- `--t-xl`: One number or result per tool.
- `--sans`: The system font, so tools feel native and nothing loads.
- `--mono`: Text to copy exactly.

## Motion
Nothing a pointer can touch uses keyframes, so everything can be caught and reversed midway.
- `--out`: Things that arrive or settle.
- `--glide`: The sheet.
- `--fast`: 140ms. Press, hover, menus.
- `--mid`: 220ms. Switches, segments, accordion.
- `--slow`: 420ms. The sheet only.

| While | What happens |
|---|---|
| The pointer is down | The part is the pointer: no easing, no delay. |
| It passes its limit | It gives a little and slows down. It never hits a wall. |
| It is let go | A spring takes over at the speed it was moving. Far enough or fast enough counts; pulled back or held still means no. |
| Escape is pressed | The drag is called off and everything returns. |
| The keyboard did it | No animation. |
| Reduced motion is on | Fades only. |

Timings: tooltip 500ms, then instant for 300ms. Stepper repeats after 400ms, every 60ms. Hold to confirm 900ms. Toast 4s,
or 6s with an action, paused while hovered, focused or in a hidden tab. Loading shows after 150ms and stays at least 300ms.

## Rules
- Give each view a short title and one obvious primary action.
- The interface explains itself through layout, labels and button names. Add no subtitle, caption or footnote about how the tool, Tansy or its servers work, or what a control does. If something needs explaining, rename or simplify it. A tooltip is a last resort.
- Keep only text a person needs to act: an empty state's next step, a field's required format, an error and its fix, and one short line beside an action that sends data, contacts people or can't be undone.
- Name actions with verbs. Avoid switches, toggles and expandable sections. Open secondary tasks separately, with a clear way back.
- Keep the scope of a permission visible before approval. Describe the effect in plain language.
- Everything that can be dragged can also be done with the keyboard or a button.
- Undo in a toast beats asking first. Ask only when it can't be undone.
- Errors go next to the field and say how to fix it.
- Sentence case, short labels, no emoji.
