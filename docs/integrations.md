# API integrations

A user connects a service once. Every app can then use it, each with its own approved actions.

## Model

- **Integration.** A service: `id`, HTTPS API origin, authentication (`oauth`, `bearer`, `session` or `none`), fixed non-secret headers and an optional public documentation URL. Chrome stores it under `integrations`.
- **Credential.** How the integration signs in. A bearer token is kept by the local connector in the machine's secure store under the integration's id, next to the origin and headers it may be sent with (`~/.tansy/integrations/<id>.json`). An OAuth sign-in is kept the same way: the access, its renewal and the registered client, next to the sign-in addresses the user reviewed. A session has no stored credential: the integration records the web app's origin and which request headers that page signs in with, and each call takes their current values inside the page.
- **Action library.** The operations known for an integration, shared by all apps. An OpenAPI import fills it at once. Otherwise the agent or the builder adds operations as apps need them. An action's id comes from its route, so approved apps keep working when its schemas are corrected. An action also has a title: the `summary` its OpenAPI description gives it, or else a name built from its operation id or from its method and route.
- **App.** Declares each action it uses as a capability, `api:<integration>:<operation>`, next to its other capabilities. Running the app asks for them once. Editing an app to use another action asks again.

Reads run without a prompt once the app is approved. The panel confirms every write, so a write from a page or background app needs an open Tansy panel.

## What the user is asked

Both questions are worded in `shared/integrations/describe.ts`, from the stored integration and from the request itself. An app supplies only its name, so editing an app never changes how its access is described.

- **Running an app.** One sentence for each browser capability and one for each integration: whether the app reads its data, and that it asks before each change. An action the library does not know counts as a change.
- **Before a write.** The title is the action's title and the confirm button names the method (**Send**, **Update**, **Replace** or **Delete**). A list of records in the request body is shown as rows of their readable values, without identifier fields. **View request** opens the whole request in their place. Any other request is shown whole.

## Flow

1. **Find out how the service works** (`shared/agent-prompt.ts`). `/connect <service>` is a chat message. The agent gathers evidence in two ways. `read_docs` reads public pages without the user's session: documentation, an OpenAPI file, `llms.txt`, a published SDK or CLI, and the sign-in metadata a service publishes under `/.well-known/`. `scan_api` watches the web app in the target tab, following the method of [REA's browser guide](https://rea.tools/guides/browser/): for each origin the page calls it reports the methods and paths, the query names, the shapes of the JSON sent and received, the constant headers and how the page signs in. Values never leave the page (`page/watch.ts`).
2. **Propose** (`shared/integrations/actions.ts`). The agent calls `propose_integration` with the API address, the authentication the service itself uses, the fixed headers and the calls it confirmed. Tansy checks the proposal like a manual setup, derives each action id from its route and treats every non-GET call as a write. For `session` the agent names only the origin. Where the sign-in comes from is what Tansy's own scan recorded for that origin, and a proposal for an origin no scan saw is refused. For `oauth` the agent also names only the origin: Tansy reads the sign-in the API publishes (`shared/integrations/oauth.ts`) and refuses the proposal when there is none it can use.
3. **Review and connect** (`entrypoints/sidepanel/integrations/`). The proposal appears in the chat as a card. The review screen shows the address and the sign-in method. **Review headers and actions** opens the fixed headers and available operations. A bearer integration asks for the token. An OAuth integration names the site where the user signs in and opens it in a tab on **Sign in and connect**. A session integration names the site and the headers it reuses. Tansy lists the actions so the user can check routes from sources the agent read with its own tools. In Build tool chats, `/connect <address>` opens the same manual setup as Settings.
4. **Maintain** (`entrypoints/sidepanel/tools.ts`). Once connected, the action library is the agent's to work on. `call_action` runs one action and returns the answer, and says when it does not fit the action's output schema. `propose_integration` for the same id, address and authentication saves at once: new actions are added, and an action described again takes the new schemas while it keeps its route and whether it asks first. A change to the address, the authentication, the fixed headers or the sign-in goes back to the review screen.
5. **Build** (`shared/integrations/actions.ts`). `findActions` asks the model which integration and known actions a request needs. Only for what the library lacks does it rank the index's pages, read up to six and extract operations. A proposed operation is kept only if its method and path appear in those pages, and here the model never supplies a URL to fetch.
6. **Call** (`shared/integrations/dispatch.ts`). `tk.integration(id).call(operation, input)` reaches the background worker, which checks the app's capability and asks the panel before a write. A bearer or OAuth call goes to the connector (`host/integrations/`), which validates the operation and input, builds the URL from the pinned origin, adds the token and returns validated JSON or a sanitized error code. It renews an OAuth access that ran out, or that the service refused, before it gives up with `AUTH_EXPIRED`. A session call runs in the user's open tab of the site (`shared/integrations/session.ts`): the page script builds the sign-in headers, sends the request as the page would and returns only the answer.

## Installing a template that needs an integration

A packaged template names where each integration it uses is documented, in the `connect` field of its header: `"connect":{"<integration>":"<documentation URL>"}`. Choosing the template in **Menu → Apps** opens the same setup as **Settings → Add integration** for the first of them that is not connected, with the integration's name fixed to the one the app refers to. After the connection is saved, Tansy saves the app and opens it. Opening the app later repeats the check, so a removed connection leads back to its setup. Tansy reads `connect` only from the packaged file, never from a saved or edited app.

A setup link, `sidepanel.html#install=<template file>`, opens Apps on that template. It reuses an existing connection and never overwrites an app the user already saved.

**Lifty · Maps leads** is such a template. **Test connection** reads workspace membership and segments. Open a place in Google Maps with Tansy in the side panel. **Add place from Maps** reads the listing through a packaged reader (`tk.page.read("maps")` in `extension/readers.js`), so the app runs no code in web pages and asks only to read the business open in Google Maps. It keeps the name, website and phone locally. Choose a destination segment. Only segments with a search of their own are available, because Lifty screens each company against the segment's criteria and looks for its personas there. **Save in Lifty** imports the selection after one approval, titled **Import companies**. Lifty answers what it did with each company, and the app shows that, the segment's recent companies and why a list is waiting when weekly research is off or the segment has no search. People Lifty finds follow the segment's outreach. The app itself has no research or outreach actions.

## Connecting a website manually

**Settings → Add integration** reads the supplied address without cookies or redirects. For a website like `example.com` it also checks `/openapi.json` and `/llms.txt`. If the website has no API reference, Tansy tries `https://api.example.com/openapi.json` and accepts a specification with importable operations for that API. Direct documentation links stay on the supplied address. OpenAPI imports without a model. Pages with documented routes or same-site reference links become the documentation index.

An OpenAPI description can declare an optional header on most of its actions, such as an account or a workspace. The setup offers one optional field for each and saves the value with the fixed headers. A header that only a few actions accept belongs to those requests and is not offered.

When the API shares the documentation origin and needs a token, Tansy checks that origin for an OAuth sign-in. The user reviews the API and sign-in addresses before any client registration. Editing the API address clears that sign-in.

## OAuth sign-in

A service that publishes an OAuth sign-in connects without a token to paste. Tansy follows the same standards an MCP client does. The API names its authorization server at `/.well-known/oauth-protected-resource` (RFC 9728), and that server describes its endpoints (RFC 8414, or OpenID Connect discovery). Tansy uses a sign-in only when it supports PKCE and dynamic client registration. Those addresses come from the service's own metadata and never from the agent, and the review screen names the site of the sign-in.

On connect, the local connector registers a public client, listens on a loopback port (RFC 8252) and asks the extension to open the sign-in page. The extension opens that page only when it is the address the user reviewed, and closes the tab when the connector is done. The service sends the browser back to the loopback port with a one-time code, which the connector exchanges for the access. PKCE and a random state tie the code to this request. The extension, the agent and the apps never see the code or the tokens. Closing the tab ends the wait, and so do five minutes without an answer.

An app opened [from a link](app-links.md) signs in without the connector: the extension registers the client, opens the sign-in with `chrome.identity` and keeps the access in its own storage (`shared/integrations/browser.ts`). When the user makes their own version of such an app, its integration has an `app` field that names the app it came from, and `dispatch.ts` sends the calls through that sign-in. An integration the user already had for the same service and address is used as it is.

## Browser sessions

A session integration signs in the way the web app does. For each sign-in header the scan looks for its value in the page's `localStorage`, `sessionStorage`, readable cookies and meta tags, and records that place. A call reads the place again, so a renewed token is picked up. A value the page keeps only in memory has no such place. For those sites Tansy registers the page script on the site, where it remembers the headers the page sent last. Cookies travel with the request when the page's own requests carried them.

The request is made in the page's own world, so it can do only what the site's page could do: the browser applies the same origin, cookie and CORS rules. The agent and the apps never receive a sign-in value, and an answer that repeats one is dropped. Through a session an app acts as the user on that site, within the actions the integration lists and the capabilities the user approved.

## Limits

Bearer tokens and OAuth sign-ins kept by the connector need macOS. OAuth needs a service that registers clients dynamically; one that wants an app registered by hand is not supported. Each connect registers a new client. A service may issue an OAuth access for its MCP endpoint only, and then its REST API refuses it with `AUTH_EXPIRED` or `ACCESS_DENIED`. A session integration needs an open, signed-in tab of the site, and answers `SITE_CLOSED` or `AUTH_EXPIRED` otherwise. It does not see calls made from frames or workers, and a sign-in kept in IndexedDB is reused only as the page sent it last. A web app's own API is not a published contract: it can change without notice, and the service's terms may restrict automated use. Public pages are read up to 1 MB, JSON files up to 8 MB. OpenAPI import reads JSON and skips operations it cannot express in the supported schema subset. A required header with a single allowed value becomes a fixed header of the integration; an operation with any other required header is skipped.

## Checks

```sh
pnpm exec tsx --test tests/integration-*.test.ts
pnpm build && node --import tsx tests/integrations.mjs && node tests/session.mjs
```

The unit tests use an in-memory Chrome, connector and transport. The first Chrome test runs the real connector with a throwaway home and replaces only its outbound requests. Its OAuth sign-in runs up to the code exchange, which the fictional service refuses, so the test never writes to the Keychain of whoever runs it. The unit tests cover storing and renewing the access. The second serves a fictional web app and its API, and lets a scripted agent scan, propose, call and correct.
