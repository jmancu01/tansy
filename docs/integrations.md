# API integrations

An app asks for each operation with a capability such as `api:harbor:notes.list`. Use `await tk.integration("harbor").call("notes.list")` with the groups declared by the operation. See the [sample app](../tests/fixtures/brands/harbor/notes.html).

Existing local connections keep their approved actions and their original authentication method. Reconnect them in Settings. A session connection still needs a signed-in tab, and credentials held by the local connector still need the connector. The public builder can select existing actions. Provider discovery, schema generation and adding a new provider are outside this build.

Run `pnpm test:brand` for a standalone extension.
