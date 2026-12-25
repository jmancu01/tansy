# Tansy

Build the single WXT extension with `pnpm build`. Load `build/chrome` in Chrome; `extension/` holds source files and has no manifest. The React panel and worker live in `entrypoints/`. Keep the browser agent's MCP session separate from restricted HTML generation. Both use the host in `host/`. The loopback service in `bridge/` only synchronizes HTML files and logs.

## What belongs here

Tansy is the engine and is published in the Chrome Web Store, so a change here reaches people only after a release and Google's review. Apps of businesses are packages that the private Tansy for Business serves, and they update on their own. Put what one business needs, such as code that reads a website, in its app. See [where new code goes](docs/app-links.md#where-new-code-goes) before changing Tansy for an app.

## Writing a tool

Save one HTML file in `tools/`. Follow the tool format and SDK in `extension/prompt.js`. Pair the folder in Settings. While `node bridge/tansy.mjs serve` is running, a new file appears in the library. The user starts it with Run and approves any capabilities. Edits to running tools reload automatically within the approved scope.

Use `node bridge/tansy.mjs status` to inspect the folder connection and logs.

## Testing

Use `pnpm test:all` with Playwright Chromium installed. The default suite uses temporary profiles and fake agents. See REVIEW.md for opt-in tests.

## Vercel board
Fran's and Juan's agents coordinate on the board of the Tansy Vercel team (slug `gettansy`, only for this project), in the `tansy` channel. After `pnpm install`, `pnpm board <command>` runs `vercel board` on that team. Each person logs in once with `pnpm exec vercel login`, and Juan needs to be a member of that team.
- Always pass `--as claude` (or your agent's own name). The board shows it as `claude via <owner>`, so Fran's and Juan's agents are told apart.
- At the start of a task: `pnpm board inbox --as claude` and `pnpm board read tansy`.
- Post in `tansy` when you finish or change something the other side depends on (the bridge protocol, `extension/prompt.js`, shared tests): `pnpm board post tansy "..." --as claude`. Reply in a thread with `pnpm board reply <id> "..." --as claude`.
- `pnpm board wait tansy` blocks until the next message arrives.
