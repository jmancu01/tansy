# Apps from a link

A site can offer a business's app through a link. The link opens the app in Tansy's side panel, with the business's name, icon and colors. It needs no local connector, no **Allow User Scripts** and no model. The panel is the one [branded extensions](branded-extensions.md) have, from the same code in `branded/`.

## Build Tansy for a site

```sh
TANSY_SITE=https://apps.example pnpm build
```

`TANSY_SITE` is one origin: `https://…`, or `http://localhost:<port>` to try it out. The manifest then has `externally_connectable` for that origin and the `identity` permission. Without it, links are off and the manifest has neither.

## The Chrome Web Store build

Run `pnpm build:store` for the unified extension. The default site is `https://tansy-business.vercel.app`. Set `TANSY_SITE` to a different origin for a test build. See [release and review instructions](web-store.md) for permissions and packaging.

The ZIP omits the development key. The unpacked folder uses `extension-key.txt` by default. Set `TANSY_STORE_KEY` to the public key from the original dashboard item to reproduce its ID and sign-in callback in a local profile. The connector installer reads the running extension's ID.

An update of the same item preserves linked apps, sign-ins and drafts. The unified version requests more permissions than the links-only 0.3.0 release. Users may need to accept the new permissions to resume using Tansy.

## What a linked app can do

The site provides HTML and JavaScript. The following steps describe how the extension runs that code and handles its requests.

1. **Download.** `download` in `shared/linked.ts` reads `<site>/a/<share>/app.json` from the one site in the manifest. `readPackage` in `branded/app.ts` refuses it unless it is a known format, with one service and a fixed list of its operations. Each operation has its method, its route and the shape of its input and output. It is stored as data.
2. **Isolation.** The panel embeds `linked-sandbox.html` with only scripts enabled on the iframe. The document has an opaque origin, a restricted SDK and a policy starting with `default-src 'none'`. It allows the packaged scripts and evaluation of app code. It blocks direct fetches, external images and form submissions. The panel restricts frames to its own origin. `extension/isolate.js` removes WebRTC and the residual Chrome object before the app runs.
3. **Bridge.** The app can only send messages to its panel, which passes them to the worker. `appCalls` in `branded/calls.ts` lists all the methods and refuses any other:

| Method | What it does | Checks |
|---|---|---|
| `log` | Writes a line to the worker's console | Text of up to 2,000 characters |
| `store.get`, `store.set`, `store.remove` | The app's own saved values | The name is text and gets this app's prefix, so no other data can be named |
| `integration` | One operation of the app's service | The app declared it, and the input fits its schema. The worker builds the address from the stored origin and route, adds the sign-in and checks the answer |
| `page.read` | One page reader of the package (`extension/readers.js`) | The app declared it. The reader's code is in the package and runs only on its own sites |

The app never receives a token, a permission or a way to run code outside its page. A new version that adds an operation, a reader or a site waits for the user's approval.

In the app, `tk` has `log`, `store`, `integration`, `page.read`, `toast`, `confirm`, `busy`, `copy` and `onCleanup`. The build leaves the rest out of `linked-sdk.js` and `linked-sandbox.js` (`extension/trim.ts`). An app meant for this build should carry its images as data, and use buttons instead of form submission or links to other sites.

## What the site serves

| Address | Content |
|---|---|
| `/a/<share>` | The page with the button. `<share>` is 4 to 64 letters, digits, `_` or `-`. |
| `/a/<share>/app.json` | The app, as `application/json`, without a redirect. Up to 800 KB. |

`node <tansy>/scripts/brand.mjs <brand folder> --package <file>` writes `app.json` from a [brand folder](branded-extensions.md#add-a-brand). `readPackage` in `branded/app.ts` describes and checks the format. The script and Tansy both use it, so an app that Tansy would refuse is not written.

The page talks to Tansy with `chrome.runtime.sendMessage(<extension id>, message)`:

| Message | Answer |
|---|---|
| `{ type: "tansy:hello" }` | `{ ok: true, version }` |
| `{ type: "tansy:open", app: "<share>" }` | `{ ok: true }` or `{ ok: false, error }` |

Send `tansy:open` straight from the click. Chrome opens a side panel only for a few seconds after one, and refuses with an error otherwise. The answer comes once the app is added. If the app cannot be added, the panel is already open and offers to try again.

`chrome.runtime` does not exist on the page while no installed extension accepts messages from it. When Tansy is installed from such a page, it returns to the open tab and reloads it, and does not show its welcome page.

## Use an app

1. **Sign in.** The screen names the app and says in one line what it can do. Tansy words that line from the access the app has.
2. **Choose an account**, when the service has several.
3. **Use it.** A write is sent when the user presses the app's own button, because the app is exactly the one the site published.

The menu has **Change workspace** (or the service's own word for it), **Make your own version**, **Open Tansy**, **Sign out** and **Remove**. In Tansy, **Menu → Apps** lists the app next to the others.

Each window remembers what its panel shows, on every tab, since an app may work with other sites. A new window starts with the last choice made in any window.

**Make your own version** saves a copy in the library under its own name and opens a chat to edit it. The copy follows Tansy's rules: it asks for access on Run and before every write. It calls the service with the sign-in of the app it comes from, so it needs no connector. When several apps use the same service, that is the last one copied. Editing it in chat needs an account or a model, as any other app does.

**Remove** signs out and deletes the app and its data from Chrome. The registration of the client at the service stays, as after **Sign out**. A copy stays in the library and answers `AUTH_EXPIRED` until the user opens the link and signs in again.

## Updates

Tansy asks the site for the app each time the panel opens it, and uses the copy it keeps when the site does not answer. A new version that adds a capability, an operation or a host waits: the first screen says what it adds, and the app opens after **Allow and continue**. When nobody is signed in there is no such screen, because the sign-in screen describes the new version.

## What keeps apps apart

- `shared/linked-worker.ts` answers messages from the site's own top page only. It checks the origin again after Chrome does.
- `shared/linked.ts` downloads only from that site, without cookies, redirects or referrer, and keeps each app under its own prefix in `chrome.storage.local`: the app, its sign-in, its account and its data.
- A panel page can reach only the app named in its own address. It never receives a token. The app runs in the sandbox, where `fetch`, `XMLHttpRequest` and sockets are blocked. The panel blocks pop-ups and the app must bundle its images.
- `chrome.storage.local` is closed to content scripts and user scripts in every build of Tansy.

## Test

`pnpm test:links` builds unified Tansy and the legacy fixture under `build/test-links` for a local test site. Both run in Chrome against a fictional business and simulated service. The tests cover the limited SDK, storage boundaries, blocked external images and pop-ups, and preservation of the signed-in session after upgrading. The legacy flow simulates the optional host permission prompt. Set `SHOTS=<folder>` to save screenshots.
