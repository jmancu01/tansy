# Verifying Tansy

Run `pnpm test:all` after installing Playwright Chromium. The default suite uses isolated Chrome profiles and no paid model requests.

- `pnpm test` covers CLI transport, session isolation, app registrations, capability grants, concurrent edits, invalid updates, history and folder sync.
- `pnpm test:browser` exercises the browser agent with the real MCP server and fixture CLIs, including migration of colliding legacy IDs, a mixed library restart, permission denial, app checks and undo on both site and SDK apps.
- `node tests/large-data.mjs` deletes an app with 72 MB of saved data, more than fits in one Chrome message, and checks Undo with the worker stopped and that nothing stays on disk afterwards. It takes a few seconds and several hundred MB of memory, so run it alone.
- `pnpm test:tools` exercises the builder, connectors, a local API fixture, the SDK and folder synchronization. Its disposable manifest pregrants Chrome permissions so headless Chrome can exercise all APIs. Tansy still asks for each tool's capabilities.
- `TANSY_TEST_IDLE=1 node tests/e2e.mjs` after a build closes the panel for 35 seconds while two chats wait for connector approval, then verifies that each decision and the queued reply reach the right chat.
- `node tests/sidepanel.mjs` opens Chrome’s side panel with an outdated service worker, reloads the extension and checks that the first message succeeds exactly once. Set `TANSY_PREVIOUS_EXTENSION` to an older unpacked build to exercise an upgrade from that version.
- `pnpm test:links` opens a fictional business’s app from a local site: installation, the click, sign-in, updates that ask for more access, an own version and removal. Other apps work with pages of their own sites, open tabs, run on every visit, use two services or none, and are updated and turned off while the panel is open. It also checks the restricted sandbox and upgrades a legacy 0.3.0 fixture to unified Tansy. See [store review](docs/web-store.md) for the release archive and disclosures.
- `pnpm test:ui` checks the UI components, templates and layout stability under delayed loading.

To run installed CLIs against local API fixtures with isolated settings, use the following command.

```sh
TANSY_TEST_CLI="$(command -v claude)" TANSY_TEST_CODEX="$(command -v codex)" pnpm test
```

For an opt-in live Claude generation test that uses your subscription, build first and run `REAL=1 TANSY_TEST_CLI="$(command -v claude)" node tests/e2e.mjs`.

## Windows connector

Run `pnpm build:host` and `pnpm exec tsx --test tests/windows.test.ts` on Windows. The test downloads no dependencies and uses a temporary installation, a unique per-user Chrome registration and fixture CLIs. It exercises the batch launcher, origin check and MCP calls for both agents. On macOS and Linux the test substitutes a registry recorder and starts the launch module directly.

For a native smoke test, extract the ZIP to a folder with spaces, load it in Chrome and use **Copy agent setup** in PowerShell. Check login and a browser tool call. Close the chat, remove the connector with the downloaded installer’s `--uninstall` option, and verify setup appears again.

## Manual checks

Use the unmodified build in a clean Chrome profile. Review the native Chrome permission prompt for a tool requesting bookmarks. Deny, retry, allow and revoke access. Check that a stopped tool no longer receives events. Check real account sign-in, any external connectors, the eyedropper and operating-system shortcuts on the target machine.
