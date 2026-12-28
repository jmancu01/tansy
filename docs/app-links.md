# Apps from a link

A site can offer a business's app through a link. The link opens the app in Tansy's side panel, with the business's name, icon and colors. It needs no local connector and no model. **Allow User Scripts** is needed only to [work with pages](#work-with-pages). The panel is the one [branded extensions](branded-extensions.md) have, from the same code in `branded/`.

## Tansy and Tansy for Business

- **Tansy** is this extension, and the engine. It runs apps, reaches websites and asks the person for access. Anyone can change a website or build an app with it, and keeps what they make.
- **Tansy for Business** is the service that serves the code of business apps to that engine. It holds each package, publishes its versions and can turn an app off. It can also run the server side, such as sign-in and calls to the business's API. The Tansy team manages the packages.

A change to an app is a new package on the service. The extension stays the same, so the Chrome Web Store reviews nothing. Only a change to the engine, such as a new method for apps, needs a new version of the extension.

### Where new code goes

**What one business needs goes in its app**, including the code that reads or goes through a website. The app declares [`pages`, and `tabs`](#work-with-pages) to open pages in the background. A site can change any day. A fix in the app reaches everyone in minutes, while a fix in Tansy waits for a release and Google's review.

Change Tansy only for something that no app can do with the [methods it has](#what-a-linked-app-can-do) and that any business could use. Say so before writing it, because it has a cost: Tansy is published in the Chrome Web Store, and an app that needs the new version cannot be added by anyone who has an older one.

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

1. **Download.** `download` in `shared/linked.ts` reads `<site>/a/<share>/app.json?tansy=<version>` from the one site in the manifest. Versions before 0.7.0 send no `tansy`. `readPackage` in `branded/app.ts` refuses it unless it is a known format, with a fixed list of the operations of each service. Each operation has its method, its route and the shape of its input and output. It is stored as data.
2. **Isolation.** The panel embeds `linked-sandbox.html` with only scripts enabled on the iframe. The document has an opaque origin, a restricted SDK and a policy starting with `default-src 'none'`. It allows the packaged scripts and evaluation of app code. It blocks direct fetches, external images and form submissions. The panel restricts frames to its own origin. `extension/isolate.js` removes WebRTC and the residual Chrome object before the app runs.
3. **Bridge.** The app can only send messages to its panel, which passes them to the worker. `appCalls` in `branded/calls.ts` lists all the methods and refuses any other:

| Method | What it does | Checks |
|---|---|---|
| `log` | Writes a line to the worker's console | Text of up to 2,000 characters |
| `store.get`, `store.set`, `store.remove` | The app's own saved values | The name is text and gets this app's prefix, so no other data can be named |
| `integration` | One operation of one of the app's services | The app declared it, and the input fits its schema. The worker builds the address from the stored origin and route, adds the sign-in of that service and checks the answer |
| `page.read` | One page reader of the package (`extension/readers.js`) | The app declared it. The reader's code is in the package and runs only on its own sites |
| `page.run` | The app's own code, in the page of the active tab or of the tab it names | The app declared `pages`, and `tabs` to name one. The tab shows one of the app's sites and **Allow User Scripts** is on |
| `chrome` | `tabs.query`, `tabs.get`, `tabs.create`, `tabs.update` and `tabs.remove`, and nothing else of Chrome | The app declared `tabs`. Every address is on one of its sites. See [Go through pages](#go-through-pages) |

The app never receives a token or a Chrome permission. A new version that adds a service, an operation, a reader, a site or a way to work with pages waits for the user's approval.

In the app, `tk` has `chrome`, `log`, `store`, `integration`, `page.read`, `page.run`, `toast`, `confirm`, `busy`, `copy` and `onCleanup`. The build leaves the rest out of `linked-sdk.js` and `linked-sandbox.js` (`extension/trim.ts`). An app meant for this build should carry its images as data, and use buttons instead of form submission or links to other sites.

## Work with pages

An app can read and change any website. It declares `pages`, and its sites in `matches`:

```html
<!-- tansy {"name":"Leads","surface":"panel","matches":["https://*.linkedin.com/*"],"capabilities":["pages","api:harbor:notes.create"]} -->
```

`matches` takes Chrome match patterns for `http` and `https`. Without it, the app works on every website. The sign-in screen names the sites, and a new version that adds one asks first. `access.sites` in the package holds the same list, and `readPackage` refuses a package where they differ.

`await tk.page.run(code)` runs a string of code in the active tab and returns the value of its last expression, waiting for a promise. The code runs through `chrome.userScripts`, in a world of its own: it sees the page's document, but not the page's variables, Tansy or other apps.

| Error | Meaning |
|---|---|
| `USER_SCRIPTS_OFF` | **Allow User Scripts** is off. The panel shows a notice with a button to Chrome's settings, and hides it once the switch is on. The rest of the app keeps working |
| `NO_PAGE` | The tab does not show one of the app's sites, or is gone |

Chrome reports no error of the code itself: when it throws, the answer is `null`. Catch errors inside the code and return them.

`page.read("maps")` is the only reader that ships with Tansy. It needs no switch and gives the name, website and phone of the open business, and nothing else. Do not add readers: an app that needs more from Google Maps, or from any other site, brings its own code.

### Go through pages

An app that also declares `tabs` can open pages of its sites, go from one to the next and work in tabs that are not in front:

```js
const { id } = await tk.chrome.tabs.create({ url, active: false });
while ((await tk.chrome.tabs.get(id)).status !== "complete")
  await new Promise((done) => setTimeout(done, 200));
const name = await tk.page.run("document.querySelector('h1')?.textContent", { tabId: id });
await tk.chrome.tabs.remove(id);
```

`create` and `update` take `url` and `active`. Tansy carries out each request itself and checks it:

- Every address has to be on the app's sites.
- `query` lists only tabs on those sites. A tab the app opened that ends up elsewhere shows neither its address nor its title.
- `page.run` fixes the document first and checks its site afterwards, on each call. A page that moves on to another site answers `NO_PAGE`.
- `remove` closes only tabs the app opened.

There are no events, cookies, history or downloads. The panel runs this code, so a walk stops when the panel closes, and the tabs it opened stay open. Go slowly and start it from a button: a site can limit an account that opens many pages.

### Change a site on every visit

A second file, named in `visit` of `brand.json`, runs in each page of its sites when the page loads. It has the format of a personal page tool, without a card or capabilities:

```html
<!-- tansy {"name":"Leads on profiles","surface":"page","ui":false,"matches":["https://*.linkedin.com/*"]} -->
<script>
const { notes } = await tk.integration("harbor").call("notes.list");
</script>
```

It becomes `page` in the package, and its sites `access.visits`. Tansy registers it with Chrome while the app is on and the person is signed in to at least one of its services, or agreed to an app without any. It needs **Allow User Scripts**, and **it works with the panel closed**. A new version replaces it. Signing out, turning the app off and removing it take it away, also from pages that are open.

The script can use `tk.log`, `tk.store` and the operations that read. An operation that writes is refused, because the page around the script could press its buttons. Leave writes to the panel, which shares the same `tk.store`.

## Ideas

Every connected app has a screen of **Actions**, beside the app in its bar and in the menu of **Apps**. It has up to three groups, and **Customize in chat** below them:

| Group | What it lists |
|---|---|
| **Your actions** | What the person added or built on the service. Each one can be turned on and off there |
| **Ready to add** | Ideas that bring an app |
| **Build in chat** | Ideas that bring a text for the chat |

**Customize in chat** opens an empty chat about the app, with its logo, to build anything else. It is there for every app, also for one without ideas. The chat knows the actions of the service and its [`notes`](branded-extensions.md#add-a-brand), so it can design within a limit and tell the person about it.

An app can list ideas: things the person can add to Tansy once it is connected, such as its data inside another website. They open after the first sign-in. Each one has a title and a description, and one of these or both:

| It has | What the person gets |
|---|---|
| `app` | Ready to use: an HTML app with its own markup, styles and JavaScript, of any [surface](../extension/prompt.js). No model is needed |
| `prompt` | A chat with that text written, to build it from nothing |
| Both | The ready app, and a chat with the text to adapt it |

An idea that is added is an ordinary app of the library. It asks for its access when it starts, every write asks first, and the person can pause, change or delete it. An idea without an app can name an `icon` of the [design system](../DESIGN.md).

**The package lists each idea and leaves out its code.** The listing has what the app asks for and a SHA-256 of its code. Tansy downloads `idea-<id>.json` only when somebody adds the idea or takes a newer version. It refuses code with another hash, or whose header differs from the listing in its surface, sites or capabilities.

**Updates.** An idea has its own `version`. While the person has not changed the app, a newer version replaces it on its own. When they changed it, or when the new version asks for more, the screen offers **Update** and nothing changes until they press it. Undo brings back what they had. Tansy looks for new versions when the app or its ideas open, and when Chrome starts.

**Several services.** An idea can use the services of other apps on the same site. It names each one with the `share` of the app that connects it:

```json
"services": [{ "id": "pier", "name": "Pier Boats", "share": "pier_22" }]
```

The screen offers **Connect Pier Boats** until the person has signed in there, and then comes back to the idea. Actions of the app's own services are checked when it is packaged. Those of another service are checked against its connected app when the idea is added, and Tansy names the one that is missing. Each call goes through the app of its own service, with that app's sign-in, so tokens never mix.

An idea that Tansy cannot use, such as one with a capability of a newer version, is left out and the app goes on. A Tansy from before ideas ignores the whole list.

Turning the app off removes its ideas from the screen. The ones already added are the person's own, as a copy is.

## Services

A service is an API the app signs in to. An app can use one, several or none. Harbor's package, with one, has `service`, `operations` and an optional `account` in `access`. Any other number goes in a list:

```json
"services": [
  { "service": { "id": "harbor", "…": "…" }, "operations": {}, "account": {} },
  { "service": { "id": "pier", "…": "…" }, "operations": {} }
]
```

`brand.json` has the [same list](branded-extensions.md#several-services-or-none), with a file of actions for each. Both forms are format 1. Packages with the first form stay as they are.

- **Several.** Each service has its own sign-in, tokens, account and operations. The first screen has a button for each, and the app opens after the first one. A service that is missing, or whose session ended, has a note over the app with **Connect**. Its operations answer `AUTH_EXPIRED` and the others work. The menu has **Disconnect** for each one. When a service connects, the app starts again so that it can load its data, unless it holds text that is not saved.
- **None.** With `"services": []` there is no sign-in. The first screen says what the app can do and has one button, **Open**. No code of the app runs before the person presses it.

Changing from one to the other keeps what the person has: the sign-in and account of every service that stays, and the app's data. A service that leaves is signed out.

## Versions of Tansy

A version of Tansy from before `pages`, `tabs`, `visit` or `services` refuses a package that has them. It keeps the copy it has, and cannot add the app for the first time.

Chrome installs a new version of Tansy by itself, once no part of it is in use. When one is downloaded, the panel offers **Update now**, except while a chat is running or something is written and not sent. A site can require a minimum: it knows the version from `tansy:hello` and from the address of each download, and `tansy:update` installs the new one.

## What the site serves

| Address | Content |
|---|---|
| `/a/<share>` | The page with the button. `<share>` is 4 to 64 letters, digits, `_` or `-`. |
| `/a/<share>/app.json` | The app, as `application/json`, without a redirect. Up to 800 KB. Or `{"format":1,"disabled":true}` to [turn it off](#turn-an-app-off). |
| `/a/<share>/idea-<id>.json` | The code of one [idea](#ideas), as `{"format":1,"id":"…","html":"…"}`. Up to 200,000 characters of HTML. |

`node <tansy>/scripts/brand.mjs <brand folder> --package <file>` writes `app.json`, and the file of each idea next to it, from a [brand folder](branded-extensions.md#add-a-brand). `readPackage` in `branded/app.ts` describes and checks the format. The script and Tansy both use it, so an app that Tansy would refuse is not written.

The page talks to Tansy with `chrome.runtime.sendMessage(<extension id>, message)`:

| Message | Answer |
|---|---|
| `{ type: "tansy:hello" }` | `{ ok: true, version }` |
| `{ type: "tansy:open", app: "<share>" }` | `{ ok: true }` or `{ ok: false, error }` |
| `{ type: "tansy:update" }` | `{ ok: true }` just before Tansy restarts as the newer version and loads the page again, or `{ ok: false, error }`: `NO_UPDATE` or `BUSY`. From 0.7.0 on |

Send `tansy:open` straight from the click. Chrome opens a side panel only for a few seconds after one, and refuses with an error otherwise. The answer comes once the app is added. If the app cannot be added, the panel is already open and offers to try again.

`chrome.runtime` does not exist on the page while no installed extension accepts messages from it. When Tansy is installed from such a page, it returns to the open tab and reloads it, and does not show its welcome page.

## Use an app

1. **Sign in**, or press **Open** when the app has no service. The screen names the app and lists what it can do. Tansy words that list from the access the app has.
2. **Choose an account**, when the service has several.
3. **Use it.** A write is sent when the user presses the app's own button, because the app is exactly the one the site published.

The menu has **Change workspace** (or the service's own word for it), **Open Tansy**, **Sign out** and **Remove**. In Tansy, **Menu → Apps** lists the app next to the others.

Each window remembers what its panel shows, on every tab, since an app may work with other sites. A new window starts with the last choice made in any window.

**App** and **Actions**, in the bar, switch between the app and [what the person can add to it](#ideas). The app keeps its state meanwhile.

**Edit a copy**, in the menu, starts from the app itself: it saves a copy in the library under its own name and opens a chat to edit it. The copy follows Tansy's rules: it asks for access on Run and before every write. It calls each service with the sign-in of the app it comes from, so it needs no connector. It is a copy of the panel, without the script for every visit. When several apps use the same service, that is the last one copied. Editing it in chat needs an account or a model, as any other app does.

**Remove** signs out and deletes the app and its data from Chrome. The registration of the client at the service stays, as after **Sign out**. A copy stays in the library and answers `AUTH_EXPIRED` until the user opens the link and signs in again.

## Updates

Tansy asks the site for the app each time the panel opens it, every five minutes while the panel stays open, and when the panel comes back into view. It uses the copy it keeps when the site does not answer. A site that takes longer than 2.5 seconds does not hold the app back: the new version arrives while the person uses the old one.

An open panel takes a new version by starting the app again, with nothing to press. It waits while there is:

- text the person typed that the app has not cleared, or an open dialog
- a call without an answer
- a tab the app opened
- activity in the last minute, or in the last two seconds when the person has not touched the app yet

A new version that adds a service, a capability, an operation, a site or a host waits for the next time the app opens. The first screen says what it adds, and the app opens after **Allow and continue**. When nobody is signed in there is no such screen, because the first screen describes the new version.

## Turn an app off

The site answers `{"format":1,"disabled":true}` at `/a/<share>/app.json`, with status 200 and as `application/json`. Tansy then does not open the app and deletes the code it keeps, including the script for every visit. The panel says that the app is turned off, and the rest of Tansy goes on. An open panel notices within five minutes. When it holds text that is not saved, it stays in view with a note, and Tansy already refuses its calls.

- **Any other answer changes nothing.** With a network error, a 404 or a 5xx, Tansy uses the copy it keeps.
- **The sign-in and the app's data stay** until the person chooses **Remove**. They work again when the site serves the app at the same link. Access that was already agreed to is not asked for again.
- **A person's own version goes on.** It is theirs, and calls the service while its sign-in lasts. To stop every call, the service has to refuse them.

## What keeps apps apart

- `shared/linked-worker.ts` answers messages from the site's own top page only. It checks the origin again after Chrome does.
- `shared/linked.ts` downloads only from that site, without cookies, redirects or referrer, and keeps each app under its own prefix in `chrome.storage.local`: the app, its sign-in, its account and its data.
- A panel page can reach only the app named in its own address. It never receives a token. Tokens of two services never mix: each has its own record and goes only to its own origin. The app runs in the sandbox, where `fetch`, `XMLHttpRequest` and sockets are blocked. The panel blocks pop-ups and the app must bundle its images.
- `chrome.storage.local` is closed to content scripts and user scripts in every build of Tansy.

## Test

`pnpm test:links` builds unified Tansy and the legacy fixture under `build/test-links` for a local test site. Both run in Chrome against a fictional business and simulated service. The tests cover the limited SDK, storage boundaries, blocked external images and pop-ups, and preservation of the signed-in session after upgrading. They also cover pages, tabs and the script for every visit, with **Allow User Scripts** off and on; new versions and the end of an app in an open panel; apps with two services or none, including an update from a package with one; and ideas, from the first sign-in to an update, a second service and a chat. Each journey has its own Chrome and they run at the same time. Name one to run it alone, such as `node tests/links.mjs updates`. The legacy flow simulates the optional host permission prompt. Set `SHOTS=<folder>` to save screenshots.
