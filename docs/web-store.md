# Tansy on the Chrome Web Store

## Package and update

Run `pnpm build:store` with the default production site. Load `build/store/` for local checks. The upload is `build/store-<version>.zip` with the manifest at its root and no development key. Use the original item `gihmahaakgnnodcmelejecbmahiaehja` to retain the ID, callback and existing data. For a custom output directory use `node scripts/store.mjs --out <folder>`.

Check the [extension privacy notice](https://tansy-privacy.vercel.app/) and the [Business privacy page](https://tansy-business.vercel.app/privacy) against the release before requesting review. Confirm that the original listing and its data disclosures cover both flows. Chrome can ask existing users to accept access to all websites, notifications and native applications.

## Store description

Turn a task you repeat in Chrome into a tool you can use again.

Open Tansy in the side panel and start with a template. Pick a color, do a quick calculation, organize tabs or hide a distracting section of a page. You can try the templates without signing into an AI account.

To create something of your own, connect Claude Code or Codex and describe what you want while looking at the page. For example, ask Tansy to highlight unread rows in a table or build a checklist for the site. Inspect the code, review access requests and refine the result in chat. With an app open, the same chat answers questions about what it shows and changes it when you ask. Your saved tools are available in Apps, where you can pause, edit or remove them.

You can also open an app shared by a business from its link. Review what it can do, and sign in to its services if it has any, to use it beside the page. With your approval, it can also open and change pages of the sites it names. You can make a personal copy and review its access separately.

Website changes require Allow User Scripts in Chrome's extension settings. Using Claude Code or Codex requires a small companion on macOS or Windows and a signed-in agent. You can also use a supported API key to generate HTML tools. Provider fees may apply.

Tansy can access websites to perform the tasks you request. A connected agent or provider can receive chat text, attachments, website content and tool results. Only connect services and run tools you trust.

## Single purpose

Tansy lets people run and customize browser tools in Chrome, including personal tools and apps shared by a business.

## Review instructions

1. Open Tansy in a clean profile and choose Browse apps and templates. No credentials are required for this path.
2. Select Calculator and enter 12 + 7 =. The panel displays 19. Return to Apps and reopen Calculator.
3. Open a regular HTTPS page. To try a website change, enable Allow User Scripts for Tansy, choose Element hider, review its access and select Hide something. Click an element and use Show all to restore it.
4. For optional agent use, connect a supported agent using the installer or add an API account under Settings. No agent or paid provider is required for the steps above.
5. Visit the [Harbor demo](https://tansy-business.vercel.app/a/notes-demo), open the demo in Tansy and sign in as a demo user. Open a business on Google Maps, choose **Add place from Maps**, then **Send note**. The demo returns a character count. Sign out from the app menu. No paid credentials are required.

## Data disclosures

- Account and authentication information includes API keys, access codes, OAuth grants and service or workspace identifiers. The extension stores local credentials and authenticates with the selected services.
- Linked apps that declare page access can read and change pages on the sites named before the user agrees, after the user enables Allow User Scripts. When the same screen says so, they can also open those pages and go through them on their own, or run on every visit to them, including while the panel is closed. They can send what they read to their services.
- While a linked app is open, Tansy asks its site for a newer version every five minutes. The request carries the app's identifier and Tansy's version, without cookies or user data.
- Website content and user activity can include page text, forms, selections, screenshots, tab URLs, actions, chats, attachments and tool outputs. These can include personal identifiers and private communications. A configured agent, cloud server or model provider can process this context.
- When a person writes in the chat of an open app, the message carries the text the app shows and what its controls are set to, never a password field. It goes to the agent or provider of that chat.
- A small model of the same account writes the title of each chat from the start of its first message, with the site it is about, unless page context is off, and the name of its app.
- Optional tools can request browsing history, cookies, downloads and other browser data. Linked services can receive user-selected information, such as a business listing or a note. The link site receives app identifiers and standard connection information such as IP addresses.
- Use and transfers are limited to user-facing features. No sale, advertising or credit decisions. Removing the extension clears local extension storage. Native files, agent history and remote records have separate controls.

## Code running in Chrome

The extension packages its worker, user interface, API bridge, templates and SDK. Its purpose includes running user scripts. Users can author tools in chat with a model or import them. Page tools use chrome.userScripts after the user enables that feature. Panel and background tools run in sandboxed frames with an API bridge. The configured site can supply [linked apps](app-links.md) containing HTML and JavaScript. They run in a separate sandbox with a limited SDK. Their code reaches a web page only through chrome.userScripts, after the user enables that feature, and only on the sites the app declares. The code in the sandbox has no access to extension APIs. It can ask the extension for five tab actions (query, get, create, update and remove), which packaged code checks and carries out on the declared sites. The site can also turn an app off. The extension checks the declared operations and mediates service requests. The optional companion runs outside Chrome and connects to a local agent.

## Permission justifications

### Required permissions

- favicon — Show the icon of the website a chat or saved customization belongs to.
- nativeMessaging — Connect to the optional Tansy companion on this computer to run the user's signed-in Claude Code or Codex CLI.
- sidePanel — Display the builder, chat, permission prompts, library and panel tools beside the active website.
- storage — Keep settings, chats, apps, revisions and permission decisions in the local Chrome profile.
- unlimitedStorage — Keep user-created tools, their revisions, conversations and image attachments locally as the library grows.
- tabs — Identify a chat's target, track its URL and title, let tools such as Tab manager switch or close selected tabs, and let linked apps open and go through pages of the sites they declare.
- scripting — Run packaged page inspection and interaction helpers on the page selected by the user.
- userScripts — Run user-created page customizations and tools, and linked apps on the sites they declare, when asked or on every visit, after the user enables Allow User Scripts.
- offscreen — Host sandboxed background apps and provider requests when the side panel is closed.
- tts — Speak text for tools that declare the speech capability.
- alarms — Schedule user-selected background tools such as Break reminder.
- contextMenus — Register right-click actions for tools that declare this capability.
- notifications — Deliver alerts requested by tools such as Break reminder.
- declarativeNetRequest — Apply rules from approved tools, including the bundled ad blocker, and remove those rules when the tool stops.
- identity — Use Chrome's web authentication flow when a user signs into the services of a linked app.
- Host access — Users choose the sites to inspect and customize. Tansy needs to reach those sites, run saved changes on subsequent visits and contact configured model and service endpoints. Linked apps can be opened only by the configured app site.

### Optional permissions

An app must declare the corresponding capability. Chrome asks for optional access when the user runs a tool that needs it.

- tabGroups — Group or rearrange tabs in a tab organization tool.
- bookmarks — Find, save or reorganize bookmarks in a user-created tool.
- history — Search or manage visited pages in a history tool.
- downloads — Start or monitor downloads requested by a tool.
- cookies — Read or modify site cookies for user-created session management tools.
- webRequest — Observe request events in tools that monitor page requests.
- webNavigation — Respond to completed page navigations.
- sessions — Find or restore recently closed tabs.
- topSites — Display shortcuts to frequently visited sites.
- readingList — Show or manage the user's reading list.
- idle — Let reminders respond to whether the computer is in use.
- power — Keep the computer awake during a user-requested task.
- search — Submit a query using the configured search provider.
- system.cpu — Display processor information in a system monitor.
- system.memory — Display memory information in a system monitor.
- system.display — Read display layout for tools that position browser windows.
