# App inference

Make `await tk.ai(prompt, system)` work in ordinary Tansy apps with the user's selected Claude Code or Codex account or Tansy Gateway. Usage belongs to the calling user’s local account or authorized Gateway access. Publishers supply no credentials and receive no bill.

## Current behavior

`extension/sdk.js` forwards the call to `extension/background.js`. Its `ai` case checks `need('ai')`, rejects Cloud, and uses `complete` in `extension/ai.js` for local and direct API providers. Preserve the existing direct API paths. The Cloud chat loop in `cloud/agent.ts` includes browser tools and is unsuitable for app prompts.

## Worker scope

Own only `shared/inference/`, `host/inference/`, `cloud/inference/`, and `tests/integration-inference.test.ts`. Expose `infer(context, { prompt, system? }) -> Promise<string>`. Define the shared request and trusted context types. Only the prompt and optional system text come from the app. Take provider selection, authorization and cancellation from trusted context. Preserve the default system instruction `Answer concisely.`.

Reuse the local text completion path in `host/assistant.mjs` without connectors. Implement a single authenticated Gateway completion with the server’s configured model and server-only key. Neither path may attach to chat, invoke tools, or expose credentials. Return only the final text. Reject missing authorization and unavailable providers without switching accounts or sending local prompts to the Gateway.

The coordinator owns extension dispatch, capability enforcement, native messaging, HTTP routes and existing shared files. Hand off the exported entry points, context requirements and error behavior for wiring.

## Acceptance

Use fake providers to verify both local accounts and Gateway routing, default and explicit system instructions, plain text results, cancellation and sanitized failures. Assert that unauthorized requests never reach a model, app input cannot override routing, and provider failures never trigger a second provider.
