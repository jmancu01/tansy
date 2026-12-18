# Import API documentation into Tansy

Implement the [shared contract](README.md) in `shared/integrations/catalog/` and test it in `tests/integration-catalog.test.ts`. Keep review UI, persistence, credential handling, prompt wiring and request execution with their respective owners.

## Build and review a draft

Implement `compileCatalog(source)` for OpenAPI and pasted API documentation. Accept supplied content so tests and callers can work offline. Treat documentation as untrusted data. Never follow external references, execute examples or obey embedded instructions.

Produce an editable draft with source evidence for each operation. Show unresolved fields and conflicts so a reviewer can correct or exclude entries. Preserve path parameters, required inputs and response schemas. Flag uncertain effects for review. Never infer permission from a method or example.

Implement `approveCatalog(draft)` for explicit reviewer approval. Validate the selected operations and reject duplicate IDs, unresolved fields, embedded credentials and routes that could override the approved origin. Return a Catalog with `id`, `revision`, `origin`, `auth` and `operations`. Each operation has `id`, `method`, `path`, `input`, `output` and an explicit `read` or `write` effect. Keep IDs stable across equivalent imports. Changes require fresh review and a new revision.

## Supply builder context

Implement `describeCatalog(catalog)` to render a compact, deterministic string from approved fields. Include operation IDs, effects, input constraints and output shapes so the builder can select and call operations. Exclude raw documentation, credentials and unapproved entries.

## Verify

Use offline fixtures for two unrelated APIs. For Lifty, model the public stage index at `GET /v1/context/stages` and stage guidance at `GET /v1/context/{stage}`. Verify that these reads alone grant no writes. Use a separate synthetic API to test explicit write approval. Cover malicious documentation, invalid routes, ambiguous effects, stable revisions and builder output after reapproval.

Run `pnpm exec tsx --test tests/integration-catalog.test.ts` and `pnpm typecheck`.
