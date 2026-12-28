# Tansy browser agent

Choose Claude Code or Codex in the [Tansy side panel](../README.md) to use the full local agent.

Chat with Claude Code or Codex from Chrome's side panel to look at, understand and change any site. The agent sees the active tab, inspects and runs JavaScript in it, checks its work with screenshots and observed changes and saves site customizations automatically as an app that Chrome runs on every visit.

<img src="panel.png" width="300" alt="The agent looks at the page, runs JavaScript, saves an app and verifies it"> <img src="apps.png" width="300" alt="An app with its chats">

## Install on macOS or Windows

Use Google Chrome 138 or later, Node.js 22.12 or later, pnpm and at least one local CLI. Tansy was tested with Claude Code 2.1.346 and Codex CLI 0.177.4. On Windows, use the Windows CLI in PowerShell. Check the account in your shell with `claude auth status` or `codex login status`. If needed, run `claude auth login` or `codex login`.

```sh
pnpm install
pnpm run setup
```

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked**. Select the folder ending in `build/chrome` printed by setup. On macOS, press **Cmd+Shift+G** to paste its path.
3. Open the Tansy **Details** page and turn on **Allow User Scripts**. Tansy uses it to run code on pages and to keep your apps.
4. Pin Tansy and click its toolbar icon to open the side panel. Choose Claude Code or Codex in the model menu under the message box. It says Offline when the CLI reports no signed-in account.

If `~/.claude/settings.json` has an `allowedMcpServers` list, add `{"serverName": "tansy"}` to it. Otherwise Claude Code blocks the browser tools. Setup prints a warning when the entry is missing.

After code changes, run `pnpm run setup` again and reload Tansy on the extensions page. To remove the bridge, run `pnpm uninstall:host`.

## Use it

- **Chat.** Ask anything about the page or describe a change, for example “Hide YouTube Shorts on every visit.” The agent takes a screenshot, inspects the page, applies the change and takes another screenshot to verify it. Ask for a preview to try a customization temporarily.
- **Select.** Click **+** under the message box, then **Pick something on the page**, and point at something on the page. Hover shows the element, its size and how many similar elements exist; ↑ and ↓ pick the parent or child, Esc cancels, and the selecting click never reaches the page. Each selection becomes a chip. **+N** applies your message to every similar element, hovering a chip outlines the element again, and the agent receives the selectors with your message.
- **Investigate a site.** Ask how something works or how to rebuild it. The agent clicks through it while recording exactly what changes, reports observed behavior, hypotheses and unknowns, and can check a rebuilt version against the original. See [Inspect and replicate a site's behavior](inspection.md).
- **Undo an edit.** Use Undo in the app or its chat to restore the previous code and features without a model call. Redo swaps them back. Each edit replaces the previous backup. Pausing the app leaves both versions intact.
- **Check a feature.** Open a matching page and choose **Check now** in the app’s settings, which also say how many of its features could be checked there. Local checks also run on page loads and throttled DOM changes without contacting a model. A missing target is unverified. A missing view is outside the scope of the check. Existing apps can gain checks through a chat edit.
- **Repair a site app.** After three consistent failures the app needs attention: its settings and its chats name what is not working. **Fix with AI** tries once and Dismiss hides that problem for this edit. In the app’s settings, **If it stops working** chooses between Ask me, Fix with AI, which remembers consent, and Do nothing. While the agent is replying, the chat waits to ask until the reply finishes. With Ask me, Fix with AI in a chat about the app hands the failure to that chat's agent instead: it keeps the check and fixes the code, or updates or removes the check when your request changed that behavior. With the panel open on the matching tab and a connected, idle native agent, a repair shares the current app code, feature descriptions and check results with the selected model. It runs without connectors or command tools and reloads the tab. The previous version remains available through Undo. Automatic attempts are limited to one per hour per app. A failed attempt requires a manual retry.
- **Remove a feature.** Open a matching page with the app enabled. Choose **Remove a feature** in the app’s settings or describe the change in chat. The agent edits the current code, preserves the other features and supplies a check for the reloaded page. A failed check leaves both saved versions intact. Existing apps gain feature labels on their next code edit.
- **Apps.** Find saved apps and templates in the menu at the top left. Choose **Start** or **Pause** for page and background apps. Select a panel app to open it. Styles change immediately in open tabs. Script changes apply when the page reloads.
- **Ask about an open app, or change it.** A panel app opens above its chat, and one message box takes both. Each message carries the text the app shows and what its controls are set to, never a password field, so "this" means what you see. A question leaves the app as it is. The agent can read more through a service the app is already connected to. A change appears in place, with **Undo** beside the app's name, and new access is asked for first. The conversation folds under the app, which stays open while you change tabs. With an API provider or Tansy Cloud, the chip under the message box leaves the screen out.
- **An app's chats.** Choose **… → Edit in chat** to change an app. Select the gear by the app name to revisit previous chats. **View code** shows the saved CSS and JavaScript or the complete HTML file.
- **Chat history**, in the same menu, finds a chat by its title, its site or what you wrote, and reopens it with the CLI that created it. A small model of the same account names each chat. Switching CLIs starts a new chat.

## How it works

- Setup installs a Node host in `~/Library/Application Support/Tansy` on macOS or `%LOCALAPPDATA%\Tansy` on Windows and registers it with Chrome through [Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging). The host only accepts the Tansy extension origin.
- For each full-access message the host starts the selected CLI without permission prompts: Claude Code with `--dangerously-skip-permissions`, Codex with `--dangerously-bypass-approvals-and-sandbox`. Both keep their normal tools, configuration and MCP servers, and also get the `tansy` MCP server.
- The `tansy` MCP server relays tool calls through a private Unix socket on macOS or an authenticated named pipe on Windows to the host and over Native Messaging to the extension service worker. Each turn has its own connection and targets the tab selected at send time. Closing the panel detaches the view and leaves active connections running.
  - `tool_guide` returns the SDK guide and, when available, the current HTML for a specific app. It names the services chats can use, and those the person signed in to in an app they opened but chats cannot use yet.
  - `screenshot` captures the target only while it is visible.
  - `list_controls` lists visible buttons, links, tabs, disclosures and inputs with their state and selectors.
  - `inspect` describes one element: selector, box, visibility, attributes, state, styles, text, similar elements and subtree.
  - `observe` clicks or runs JavaScript, waits for the page to settle and reports what changed: visibility, attributes, added and removed elements, text, request counts and URL. `compare_to` checks that another implementation changes the same things.
  - `run_js` runs JavaScript in the page with [`chrome.userScripts.execute`](https://developer.chrome.com/docs/extensions/reference/api/userScripts), either isolated from or alongside the page's own scripts.
  - `navigate` opens a URL, goes back or forward, or reloads.
  - `list_apps` lists all three surfaces. Pass an exact app ID to read one current revision. `save_app` accepts a site change, a complete SDK document, or `edits` that replace parts of a saved one, each found exactly once. It checks the revision on edits. `delete_app` requires confirmation. Synced files are removed through their folder.
  - `try_app` shows the agent a saved panel app before the person opens it: a picture, its text and the calls it made. The app runs in `trial.html`, a sandboxed frame of the offscreen document whose policy blocks the network. It has no approval, no Chrome and no data of the person. The agent supplies example answers, checked against the output schema of each action, and the presses to make. Its saved values last for that one trial. It proves the screen, not the data.
  - `check_app` checks SDK syntax, permissions and runtime state without starting an app. For a site customization it returns independent feature check results on the target tab without a reload. A persistent check uses a CSS target selector, an optional view selector (`scope`) and an expectation (`hidden`, `visible` or `matches` with a second CSS selector). For example, a shelf hidden by its container class can be checked with `{"selector":"a[href^='/shorts/']","expect":"hidden","scope":"main"}`. Check results also appear in the chat activity for an edit. For behavior that requires an interaction, supply a one-time `verify` script and test the interaction with `observe`.
- The inspection tools and the picker live in `inspector.js`, which the extension injects into the same user script world as `run_js`. The picker's overlay sits in a closed shadow root so page styles cannot reach it.
- The [app catalog](../shared/catalog.ts) owns identity, migration and one-step revision history. A chat references saved apps by catalog key, most recently edited first. The access level belongs to the chat. The execution surface belongs to the app.
- A direct site change uses registered CSS and JavaScript. A page app using the SDK runs in a separate user script world. Panel and background apps use sandboxed frames hosted by the side panel and the offscreen document respectively. These execution adapters preserve the existing Chrome registration and storage namespaces.
- A revision contains code and declared requirements. Runtime tokens, approvals, installation state and private data stay outside the undo slot. The worker checks access again on restore.
- Chrome local storage keeps apps and chats with their CLI session IDs. Each CLI keeps its own session files.

## Development

```sh
pnpm typecheck
pnpm test
pnpm exec playwright install chromium --no-shell
pnpm test:browser
# or, with the installed Google Chrome and no download
TANSY_CHROME=1 pnpm test:browser
```

The browser test loads the extension in a temporary Chromium profile, turns on user scripts, and uses test CLIs that call the real MCP server. It covers screenshots, JavaScript in both worlds, syntax errors, saving and verifying an app, listing controls, inspecting, observing a flow and verifying a replica, the picker, starting and pausing apps, chats, a restart without the bridge, and Codex.

To check the installed CLIs against loopback API fixtures with isolated configuration, set the corresponding environment variables.

```sh
TANSY_TEST_CLI="$(command -v claude)" TANSY_TEST_CODEX="$(command -v codex)" pnpm test
```

Run `pnpm build` to rebuild without installing the bridge. Run `pnpm icons` to regenerate the PNG icons after editing `extension/assets/tansy-mark.svg`.
