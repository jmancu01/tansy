# Implement local accounts, grants and operation execution

Own `host/integrations/` and `tests/integration-runtime.test.ts` for [Phase 5](../roadmap.md#phase-5--connect-accounts-and-run-automations-locally). Follow the [integration contract](README.md). Expose a host module independent of browser state so the future local service can reuse it. Leave provider definitions, product workflows, UI, scheduling and queue storage to their owners.

## Account and grant lifecycle

Connect an account once. Store credentials in the machine’s secure store and persist only opaque references and nonsecret metadata locally. Fail closed if the store is unavailable. Disconnecting must invalidate grants and remove credentials. Reconnecting requires fresh approval.

Bind each grant to the app, account, integration, catalog revision, operation, permitted resources and fields. Support explicit revocation. Keep secrets out of plans, scripts, queue entries, results, errors and logs.

## Execution

Implement `execute(context, request)`. Resolve app identity, account and grants from trusted context. Accept only `{integrationId, revision, operationId, input}`. Resolve the exact operation from the approved catalog. Validate input and enforce resource and field restrictions. Recheck current authorization immediately before every dispatch.

Build requests from the catalog’s HTTPS origin, authentication scheme, method and path. Encode parameters, enforce the destination and disable redirects. Inject credentials only inside the host. Validate output and expose only approved fields.

Distinguish offline failures before dispatch from uncertain writes after dispatch. Return offline status without queueing. Require review before retrying an uncertain write.

## Acceptance

Run `pnpm exec tsx --test tests/integration-runtime.test.ts` with fake secure storage and transport. Verify an authorized read and write across a service restart. Assert zero sends for forged identity, cross-app or cross-account access, stale revisions, unknown operations, extra fields, unapproved resources, destination overrides, unavailable credentials and revocation while offline. Verify redirects receive no follow-up, malformed responses fail safely, secrets never escape and an ambiguous write timeout produces exactly one attempt.
