# Connect + Build acceptance

Coordinator owns `tests/integrations.mjs` and suite registration. Use a clean Chrome profile, fake inference, mocked provider transport and disposable credentials. Assert actual outbound requests and receipt states. Keep live checks separate.

## Lifty · Read a real contract

Capture sanitized examples of the documented public stage index and stage detail from `GET /v1/context/stages` and `GET /v1/context/{stage}`. Verify the required client contract and fixed header against current documentation. Never commit tenant data.

> Identify businesses on this page that match my workspace targeting. Show the evidence for each match and save the companies to my workspace if supported.

Import the documentation through the same UI as any other service. Connect a fixture account. Generate and run a panel tool. Verify `GET /v1/workspace/targeting` against the approved workspace, then compare the page against targeting. With the current read-only lead fixture the builder explains the unavailable save action. Assert zero writes, including to targeting. Record live authentication separately from fixture success.

## Second provider · Prove writes without product changes

> Collect the organizations visible on this page and let me save selected names and website URLs to my directory.

Import a fictional directory OpenAPI fixture with `GET /entries` and `POST /entries`. Reuse the same build without changing application code. Preview and cancel send nothing. Confirm one selected entry and assert one matching POST. Simulate a timeout after receipt and check that the UI reports uncertainty without retrying. Revoke and replay the request. Expect no network call.

## Release checks

- Run both scenarios with local and gateway fakes. Assert the selected path alone receives the prompt. Check that malicious page text cannot authorize additional actions.
- Restart Chrome, reconnect if needed and retest grants. Inspect prompts, logs, tool HTML and errors for credential leaks.
- Run `pnpm test:all` once from the coordinator after registering the new browser test. Report fixture results, live checks, and outstanding blockers separately.
