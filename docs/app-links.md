# Apps from a link

A site can offer a business's app through a link. The link opens the app in Tansy's side panel, with the business's name, icon and colors. It needs no local connector, no **Allow User Scripts** and no model. The panel is the one [branded extensions](branded-extensions.md) have, from the same code in `branded/`.

## Build Tansy for a site

```sh
TANSY_SITE=https://apps.example pnpm build
```

`TANSY_SITE` is one origin: `https://…`, or `http://localhost:<port>` to try it out. The manifest then has `externally_connectable` for that origin and the `identity` permission. Without it, links are off and the manifest has neither.

## The build for the Chrome Web Store

```sh
TANSY_SITE=https://apps.example pnpm build:store
```

This builds a smaller Tansy that only opens apps from links. It has no chat, agent, connector, library or templates. It writes `build/store/`, to load unpacked, and `build/store-<version>.zip`, to upload. With `node scripts/store.mjs --out <folder>` they go to that folder.

The code is in `store/`: a manifest, a worker of a few lines and the screen for no apps or several. Everything else is shared with the full Tansy and with branded extensions.

The toolbar button opens the only app. With several it lists them, and with none it says how to add one. From Chrome 142 it does so each time the panel opens. In earlier versions a window goes back to the app it had open until Chrome restarts. The menu has **Your apps** when there are several, and no **Make your own version**.

### Permissions

| Permission | Why |
|---|---|
| `sidePanel` | The app opens in the side panel. |
| `storage` | Keeps the installed apps, their sign-ins and their data. |
| `identity` | Opens the sign-in page of the business's service. |
| `scripting` | Runs the packaged page readers, such as the one for Google Maps, when the user asks an app for it. |
| The site (`host_permissions`) | Reads `app.json`, and finds the open page of the link after an installation. |
| `https://*/*` (`optional_host_permissions`) | Nothing until the user signs in to an app. Then Chrome asks for the exact sites of that app: its API, the addresses that register the client and exchange the sign-in, and the sites of its page readers. |

Before the installation Chrome shows one warning: “Read and change your data on” the site.

**Sign in to …** asks Chrome for the sites of that app in one prompt, before anything is sent. If the user denies it, the screen says so and the button asks again. An update that needs another site asks from its **Allow and continue** screen. If the user takes a site back in Chrome's settings, the app asks for it before it opens. **Remove** gives back the sites no other app uses. Chrome does not ask again for a site the user allowed before.

### The extension id

The store gives the extension its id, so the ZIP has no `key`. The unpacked folder has one, which keeps the id, and with it the address the sign-in returns to, the same on every computer. It is the key in `extension-key.txt`. Set `TANSY_STORE_KEY` to the public key from the store's dashboard to use the id of the published extension.

### Moving to the full Tansy

Both builds keep the same data under the same names, so a full Tansy with the same id and `TANSY_SITE` opens the installed apps with their sign-ins. Its manifest asks for more, so Chrome disables an extension updated from the store until the user accepts that.

## For reviewers: what an app can do

An app is HTML and JavaScript that the site publishes. Google allows code from outside the package in contexts [isolated from extension APIs](https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements), as long as the full functionality of the extension can still be determined. This is the whole path in the store build, which is not minified:

1. **Download.** `download` in `shared/linked.ts` reads `<site>/a/<share>/app.json` from the one site in the manifest. `readPackage` in `branded/app.ts` refuses it unless it is a known format, with one service and a fixed list of its operations. Each operation has its method, its route and the shape of its input and output. It is stored as data.
2. **Isolation.** The code runs only in `sandbox.html`, a sandboxed page with an opaque origin and no extension APIs. Its policy starts at `default-src 'none'`. It allows scripts of the package and `eval`, which is what runs the app, and no requests, frames, forms, pop-ups, or images from other sites. `store/isolate.js` first removes `chrome` and WebRTC, which that policy does not cover. The policy of the extension's own pages (`frame-src 'self'`) keeps the app from moving its frame to another site.
3. **Bridge.** The app can only send messages to its panel, which passes them to the worker. `appCalls` in `branded/calls.ts` lists all the methods and refuses any other:

| Method | What it does | Checks |
|---|---|---|
| `log` | Writes a line to the worker's console | Text of up to 2,000 characters |
| `store.get`, `store.set`, `store.remove` | The app's own saved values | The name is text and gets this app's prefix, so no other data can be named |
| `integration` | One operation of the app's service | The app declared it, and the input fits its schema. The worker builds the address from the stored origin and route, adds the sign-in and checks the answer |
| `page.read` | One page reader of the package (`extension/readers.js`) | The app declared it. The reader's code is in the package and runs only on its own sites |

The app never receives a token, a permission or a way to run code outside its page. A new version that adds an operation, a reader or a site waits for the user's approval.

In the app, `tk` has `log`, `store`, `integration`, `page.read`, `toast`, `confirm`, `busy`, `copy` and `onCleanup`. The build leaves the rest out of `sdk.js` and `sandbox.js` (`store/trim.ts`). An app meant for this build should carry its images as data, and use buttons instead of form submission or links to other sites.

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
- A panel page can reach only the app named in its own address. It never receives a token. The app runs in the sandbox, where `fetch`, `XMLHttpRequest` and sockets are blocked. Images and links to other sites still work, as in a branded extension.
- `chrome.storage.local` is closed to content scripts and user scripts in every build of Tansy.

## Test

`pnpm test:links` builds the full Tansy and the store build into `build/test-links`, for a local site with the fictional brand, and takes both through the same steps in a real Chrome. `node tests/links.mjs store` or `full` runs one. The service and its sign-in window are fakes. Set `SHOTS=<folder>` to save screenshots.

The test cannot press Chrome's permission prompt. It checks that the prompt is asked for, stands in for a denial, and allows the sites through Chrome's settings page. From there on the permissions are Chrome's own.
