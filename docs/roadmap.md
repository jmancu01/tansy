# Tansy roadmap

**Current priority — Stabilize phases 1 through 3, including 2.5.** Check the unified extension in daily use before starting phases 4–6. Track work on the Tansy team's Vercel Board in `tansy`, with the label `roadmap=tansy`. The GitHub repository is still named `cotools`.

## What we are stabilizing

[One WXT extension](../README.md) has a React side panel, one worker and two modes. The modes share settings, accounts and chat history. Reopening a chat restores its mode and account.

- **Browser** uses the local Claude Code or Codex CLI and the `tansy` MCP server. Each request targets the tab selected at send time. The agent inspects the page, tests changes and saves persistent CSS and JavaScript in **Menu → Apps**. Ask for a temporary preview to try a change without saving it.
- **Build tool** uses restricted generation with Vercel AI SDK streaming. Review the HTML and preview, then choose **Run** and approve the required capabilities. **Menu → Tools** holds page, side panel and background tools and templates. Builder conversations stay separate from Browser CLI sessions.

The [native host](../host/main.ts) connects Chrome to the local CLIs. The optional [folder bridge](../bridge/tansy.mjs) syncs HTML and logs. Chrome can run saved apps and approved page tools without either process. Keep the WXT panel and native host in the unified build.

## Stabilization checks

Run `pnpm test:all` for the automated baseline. Follow the [verification notes](../REVIEW.md) for real accounts, optional Chrome permissions and external connectors. Record the build and distinguish fixture results from signed-in checks on the relevant Board task.

### Phase 1 — Connect and resume

- **`upgrade`** — Run `pnpm run setup`, reload the original Chrome entry and check that its ID, apps and chats survive. Verify `com.tansy.bridge` with both CLIs. Stream, stop, retry and resume a Browser chat. Reopen a Build tool chat and check session isolation. For a separate standalone install, copy HTML and reconnect its folder. Its chats, keys and approvals do not migrate automatically.
- **`target`** — Switch tabs during a request. Keep changes on the original tab and use inspection if screenshots are unavailable. Verify that selecting similar elements or removing a chip never sends a draft. Check multiline input, clearing drafts and selections between chats, narrow panels and delayed previews.

### Phase 2 — Save a change on one site

**`dismiss`** — Pick similar marketplace listings and request a dismiss button on each. Dismiss three, reload and restore them. Newly loaded listings should each have one button. Restart without the host and verify that the app runs only on matching pages without calling a model.

### Phase 2.5 — Customize an entire site

**`theme`** — Use Twitter Retro as an acceptance scenario. Generate the theme in Browser from one request.

> Preview a 2012 look for Twitter without saving it. Use a light blue header, classic typography, rounded buttons and a bird icon. Hide Grok and Premium promotions.

1. Check the header, navigation and timeline together. Save the result as **Twitter Retro** for `x.com`.
2. Restart Chrome without the host. Verify the saved theme loads without a model call and an unrelated site stays unchanged.
3. Scroll, open a profile and return to the timeline. Check for duplicate icons and controls.
4. Reconnect the CLI. Request a temporary darker header, discard it and check that the original returns. Save the edit to the same app and reload.
5. Disable and re-enable the app. Check CSS immediately and script effects after reload.

### Phase 3 — Manage apps and tools

- **`library`** — Run an app and an approved page tool on the same site. Restart without the host or folder service. Stop each independently, reopen the right chats and check for lost edits across windows.
- **`undo`** — On a build with app versioning, verify automatic saves and explicit temporary previews. Remove a single feature while keeping the others, the app ID, site scope and enabled state. Reject stale edits and failed verification. Check one-step undo and redo without a model call.
- **`grants`** — Test Chrome permission denial, retry, approval and revocation in a clean profile. Check per-tool consent, wider access on edit, stopped tools, connector approvals, interrupted streaming and folder reconnection. Keep Chrome site access distinct from each tool's capabilities.

## On hold — Local-first apps (phases 4–6)

The first phase 4 task stays blocked until the team confirms the stabilization checks hold in everyday use. The remaining tasks wait on their prerequisites.

Every app must work on the user's computer without a Tansy account or hosted service. Use one app definition, SDK, database engine and runtime everywhere. A user can optionally sync an app to another computer or a server. App authors never choose a deployment target or write different logic for it.

Use this request to test each milestone end to end.

> Add a Save button to each profile. Let me search saved profiles, add notes and change their status. Every Friday, send a summary of new profiles to a Slack channel I choose.

### Phase 4 — Save and query records locally

Board steps — `plan`, `service`, `records`.

- Extend the validated plan with collections, events, actions and controls for forms, tables and filters. The builder infers the fields from the request. Preview uses disposable data and simulates external actions.
- Run a local service independently of Chrome. The current [Native Messaging bridge](../host/main.ts) shuts down when its input closes. Keep it as the browser adapter. On macOS, start the service at login. Existing themes and simple page tools should still run without the service.
- Use SQLite for app records on every machine. The runtime scopes operations to the approved app and validates fields and actions. Keep record IDs stable across edits and sync. Restoring an app version must preserve user records.
- Verify that saving the same profile twice keeps one record, notes survive a restart, and search works offline. A second app on the same site must not see those records.

### Phase 5 — Connect accounts and run automations locally

Board steps — `accounts`, `schedule`, `delivery`.

- Connect a provider once in Tansy and grant each app specific operations and resources. For the example, approve the summary fields and the destination channel. Keep credentials in the machine's secure store, outside generated plans and page scripts.
- Run schedules, integration calls and file operations in the same local service. A job can use saved data with Chrome closed. Reading a live page still requires a browser. Remote APIs require connectivity. Incoming webhooks require a reachable endpoint, which can be on the user's machine.
- Verify that Friday's job runs with Chrome closed. If offline, keep the delivery pending and recheck permissions before sending. Revoking the grant must prevent a queued delivery. Show uncertain delivery results for review before retrying.

### Phase 6 — Sync to another machine or a self-hosted server

Board steps — `sync`, `runner`.

- Pair a second instance of the same runtime. Sync app definitions, records, deletions, files and job history incrementally. Keep local edits available while disconnected and surface conflicting edits. Exclude raw credentials from sync.
- Give each automation one designated runner, initially the user's computer. Syncing a copy must never start a second schedule. To transfer execution, pause the old runner, sync pending work and delivery history, verify the destination's connection grants, then activate the new runner.
- Verify that the same app runs unchanged on a server, the next summary is sent once with both machines online, and the user can move execution back. Disconnecting sync must leave local records and editing available.
