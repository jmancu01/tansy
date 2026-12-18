# Tansy Integrations · Connect + Build

Implementation plan for a focused slice of [phase 5](../roadmap.md#phase-5--connect-accounts-and-run-automations-locally). The existing stabilization milestone stays in place. Develop against fixtures independently of the phase 4 database. Keep the pilot opt-in until the runtime, consent and regression tests pass.

**Outcome** — A user supplies API documentation once, reviews the operations, connects an account and builds an ordinary Tansy panel tool by prompting. The tool reads the active page on request and uses approved operations. The user chooses local inference or Tansy's gateway. The app author has no model credentials, billing configuration or special runtime.

Keep sharing, publishing, schedules, sync, marketplace, site adapters, prospect ingestion and changes to external products outside this work. Lifty appears only in tests and examples.

## Run with three workers and a coordinator

1. Coordinator verifies the shared types and fixtures with `pnpm exec tsc --noEmit --strict --skipLibCheck --moduleResolution bundler --module esnext tests/fixtures/integrations/catalogs.ts`. Fixture revisions are placeholders. Compute real revisions at approval. Workers use injected fakes at adjacent boundaries.
2. Dispatch [A · Catalog](catalog.md), [B · Account runtime](runtime.md) and [C · Inference](inference.md) together. While they run, the coordinator implements [D · Builder and SDK](builder.md) with fakes.
3. Each worker runs its own test file with `pnpm exec tsx --test tests/integration-<module>.test.ts` and reports files changed, evidence and unresolved dependencies. The coordinator alone edits shared entrypoints, contracts, package files and build configuration. Route contract changes through the coordinator. Preserve unrelated edits in the checkout.
4. Coordinator replaces fakes at the composition boundaries, runs [acceptance](acceptance.md) and records any skipped live checks. A and B can ship behind the pilot switch while C is in development. Both inference paths must pass before declaring the MVP complete.

### Dispatch prompt

Use once per worker, substituting the module name.

> Implement only the work in docs/integrations/<module>.md. Read docs/integrations/README.md and the frozen contracts first. Other agents are working in this checkout. Stay within the assigned files, preserve others' changes and request shared edits from the coordinator. Use fixtures and injected dependencies. Do not contact live providers. Return your changed paths, test command, results and any integration notes.

## Shared contract

[Shared TypeScript definitions](../../shared/integrations/contracts.ts) and [example catalogs](../../tests/fixtures/integrations/catalogs.ts) are the common inputs. Treat them as read-only during parallel work.


- A exports `compileCatalog(source: Source): Promise<Draft>`, `approveCatalog(draft: Draft): Catalog` and `describeCatalog(catalog: Catalog): string`. The reviewed revision binds the full normalized definition. A missing or unsupported field blocks that operation.
- B exports `execute(context: TrustedContext, request: RequestData): Promise<unknown>`. Resolve references in trusted storage. Return validated JSON. Use stable sanitized error codes for invalid input, denied access, expired authentication, unsupported operations, provider failure and unknown write outcome.
- C exports `infer(context, input: InferenceInput): Promise<string>`. Context comes from the existing trusted user selection, independent of the integration account. Keep the public `tk.ai(prompt, system?)` signature.
- D maps `tk.integration(id).call(operationId, input)` to RequestData. Resolve revision from the approved tool metadata. App code supplies neither trusted context nor transport options.

Start with pasted or attached docs, HTTPS JSON APIs and an existing bearer session or public access. Treat unsupported authentication as a visible limitation. Verify Lifty's supported session handoff before enabling live access. Never borrow CLI credentials. Native account storage may require a local helper even when inference uses the gateway. Surface this prerequisite at connection time.
