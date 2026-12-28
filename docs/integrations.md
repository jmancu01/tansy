# API integrations

An app asks for each operation with a capability such as `api:harbor:notes.list`. Use `await tk.integration("harbor").call("notes.list")` with the groups declared by the operation. See the [sample app](../tests/fixtures/brands/harbor/notes.html).

## Apps opened from a link

Each [package](app-links.md) describes one service and its operations. Chrome handles OAuth and keeps a separate session for each link. The app receives only the result of a declared operation. A service can be a provider or an intermediary acting on the user's behalf. Its server must check the user's access to every resource. A package can be downloaded without signing in, so it must never contain credentials.

The worker checks capabilities and request schemas before calling the service. It validates the reply and refuses redirects. The packaged app's own button confirms a write. Check the destination before retrying a write that returned `WRITE_UNKNOWN`.

## Personal apps

In the full extension, **Actions** opens [what the person can add to the app](app-links.md#ideas), and **Edit a copy** copies it into the library. The copy uses the linked app's session. Tansy asks before every write and again before running with additional capabilities. Signing out of the original app ends the copy's access until the next sign-in.

Existing local connections keep their approved actions and their original authentication method. Reconnect them in Settings. A session connection still needs a signed-in tab, and credentials held by the local connector still need the connector. The public builder can select existing actions. Provider discovery, schema generation and adding a new provider are outside this build.

Run `pnpm test:links` for the two clients and `pnpm test:brand` for a standalone extension.
