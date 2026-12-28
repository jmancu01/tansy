# Branded extensions

A branded extension is a separate Chrome extension for one business: its name, icon, colors, API and one app, in a side panel. It has no chat, agent or local connector, and does not need **Allow User Scripts**.

## Build one

```sh
pnpm build:brand ../my-brands/harbor --out ../my-brands/build
```

The first argument is the brand's folder. This writes `<out>/<id>/`, to load with **Load unpacked**, and `<out>/<id>-<version>.zip`. Without `--out` they go to `build/brands/` in this repository. It needs no network.

With `pnpm`, a relative path starts at the root of this repository. To start at the folder you are in, run the script itself: `node <tansy>/scripts/brand.mjs <brand folder>`.

To open the app inside Tansy from a link instead, write it as one file with `node <tansy>/scripts/brand.mjs <brand folder> --package <file>`. See [apps from a link](app-links.md).

## Add a brand

This repository is public and holds only what every brand shares: the shell in `branded/` and the app templates. Keep each brand in a folder outside it. `tests/fixtures/brands/harbor` is a complete fictional example.

| File | What it holds |
|---|---|
| `brand.json` | The fields below. |
| `icon.svg` | A square icon. The build draws the PNG sizes from it. |
| `actions.json` | The API operations the app uses. Each operation has an id, method, path, effect and input/output schemas. |
| An HTML app | Optional. `app` can also name a file in `extension/templates/`. |

| Field | Use |
|---|---|
| `id` | Lowercase name of the build folder. |
| `name`, `description` | Shown by Chrome and on the sign-in screen. Up to 45 and 132 characters. |
| `version` | Chrome's version format, such as `1.0.0`. Raise it for each upload to the Chrome Web Store. |
| `site` | The business's website. |
| `createMore` | Where **Create more with Tansy** leads. Not part of the packaged file. |
| `theme` | `accent` as `#rrggbb` and an optional `mode`: `light`, `dark` or `auto`. It applies to the panel and to the app. Inside Tansy, whose panel is light, the app is light too. |
| `app` | File name of the app. |
| `visit` | Optional file name of a script for [every visit to a site](app-links.md#change-a-site-on-every-visit). Only for a link: the build of an extension refuses it. |
| `actions` | Ids of the operations the app uses. |
| `service` | `id`, `origin` and `"auth": "oauth"`. Include any fixed public headers and the OAuth endpoints. |
| `account` | Optional. For a service where one person can have several workspaces and each call names one: `label` for the text, the `action` that lists them, the `list` field in its answer, the `value` and `name` fields of each, and the `header` that carries the value. An optional `detail` field is shown next to names that repeat. With more than one, the panel asks which and offers **Change workspace** in the menu. |
| `notes` | Optional facts about the service for whoever builds with it in the chat, up to 2,000 characters: limits a team shares, what it cannot search, what must wait for a press. Only Tansy reads them. |
| `services` | Instead of `service`, `account` and `notes`: see [Several services, or none](#several-services-or-none). |
| `ideas` | Optional list of [what the person can add](app-links.md#ideas) once the app is connected. Only for a link. Each has an `id`, `version`, `title` and `description`, up to 45 and 132 characters, the file name of an `app`, a `prompt` or both, an optional `icon` when it has no app, and the optional `services` of other apps. |
| `key` | Optional public key of the extension. See [The extension id](#the-extension-id). |

### Several services, or none

`services` is a list of up to 10. Each one has a `service`, an optional `account`, optional `notes` and the name of its own file of `actions` in the brand's folder. An empty list makes an app without a sign-in, and `actions.json` is not needed.

```json
"services": [
  { "service": { "id": "harbor", "…": "…" }, "account": { "…": "…" }, "actions": "actions.json" },
  { "service": { "id": "pier", "…": "…" }, "actions": "pier.json" }
]
```

The app names the service in each capability and call: `api:pier:boats.list` and `tk.integration("pier")`. See [how the panel shows them](app-links.md#services).

Review the operation list and sign-in endpoints before building. The service must support OAuth with PKCE and dynamic client registration. The [sample brand](../tests/fixtures/brands/harbor/brand.json) shows the required fields.

The build stops when a field is invalid, or when the app asks for something a branded extension does not give.

## What the app can use

`tk.store`, `tk.log`, `tk.integration` with its declared actions, and `tk.page.read` with its declared readers. Anything else is refused. An app that declares `pages` or `tabs`, or has a `visit` script, works only [inside Tansy, from a link](app-links.md#work-with-pages). The same HTML file can run in Tansy.

The app is reviewed before it ships, so its own button is the confirmation and a write is sent at once. In Tansy the same app asks before each write.

## Permissions

The manifest asks for `sidePanel`, `storage`, `scripting` and `identity`, and for these sites:

- the API of each service
- the addresses that register the client and exchange the sign-in
- the sites of each page reader the app declares. `read:maps` adds `www.google.com` and `www.google.com.ar`

## Sign-in

The panel opens the service's sign-in in a Chrome window. The worker registers the extension with the service, exchanges the one-time code and makes every API call. The panel receives only answers. The app runs in a sandbox with no access to the extension and cannot call an API itself. The worker answers only messages from the panel's own page, and scripts in web pages cannot read the extension's storage.

When the service refuses to renew the access, the panel returns to the sign-in screen and says why. The app's saved data stays. **Sign out** removes the sign-in, the chosen account and that data from Chrome. It does not revoke the access at the service.

## The extension id

The service sends the user back to `https://<extension id>.chromiumapp.org/`, so that address changes with the id. An unpacked extension gets its id from its folder, and the Chrome Web Store assigns its own. The extension registers again when the address changes, and the user signs in again.

To give an unpacked build the id of the published extension, copy the public key from the Chrome Web Store's developer dashboard into `key`. Without that field the manifest has no key.

## Tests

`pnpm test:brand` builds the fictional brand and uses it in a real Chrome. The service, the sign-in window and the Google Maps page are fakes. Set `SHOTS=<folder>` to save screenshots.

A brand's own tests can import the same helpers from `tests/branded.mjs`, from any folder. They build into `build/test-brands/` unless told otherwise.
