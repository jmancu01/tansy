import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "wxt";
import { trim } from "./extension/trim";
// Unset turns links off.
import { site } from "./scripts/site.mjs";

const store = process.env.TANSY_STORE_OUT;

// The sandbox, onboarding page and SDK run in separate documents or script
// worlds. Preserve their relative URLs and keep build-only sources private.
const runtimeFiles = [
  "offscreen.html",
  "offscreen.js",
  "frames.js",
  "sandbox.html",
  "sandbox.js",
  "trial.html",
  "trial.js",
  "trial-frame.js",
  "isolate.js",
  "sdk.js",
  "welcome.html",
  "welcome.css",
  "welcome-shell.js",
  "welcome.js",
  "logo.js",
  "sites.js",
  "connect.js",
  "connect.css",
  "kit.js",
  "kit.css",
  "ai.js",
  "cloud.js",
  "parse.js",
  "capabilities.js",
  "errors.js",
  "readers.js",
  "native.js",
  "brand.js",
  "host-version.js",
  "installer.js",
  "chat.js",
  "vendor/ai-sdk.js",
  ...["assets", "templates", "ui"].flatMap((dir) =>
    readdirSync("extension/" + dir)
      .filter((name) => !name.startsWith("."))
      .map((name) => dir + "/" + name),
  ),
];

const icons = Object.fromEntries(
  [16, 32, 48, 128].map((size) => [size, `icons/${size}.png`]),
);

export default defineConfig({
  // The extension to load in Chrome: build/chrome. The connector bundles sit next to it in build/host.
  outDir: store || "build",
  outDirTemplate: store ? "store" : (process.env.TANSY_OUT ?? "chrome"),
  ...(store ? { zip: { artifactTemplate: "store-{{version}}.zip" } } : {}),
  vite: () => ({ define: { __SITE__: JSON.stringify(site) } }),
  modules: ["@wxt-dev/module-react"],
  hooks: {
    // The panel of a business's app is the one its own extension has.
    "entrypoints:found"(_wxt, found) {
      if (store) {
        const scan = found.findIndex(({ name }) => name === "watch-scan");
        if (scan !== -1) found.splice(scan, 1);
      }
      found.push({
        name: "linked",
        type: "unlisted-page",
        inputPath: resolve("branded/entrypoints/sidepanel/index.html"),
      });
    },
    "build:publicAssets"(_wxt, files) {
      if (site) {
        // Linked apps get a smaller SDK and a stricter document policy than personal tools.
        const dir = resolve(".wxt/linked");
        mkdirSync(dir, { recursive: true });
        const read = (name: string) =>
          readFileSync(resolve("extension", name), "utf8");
        for (const [relativeDest, source] of Object.entries({
          "linked-sdk.js": trim(read("sdk.js")),
          "linked-sandbox.js":
            read("isolate.js") + read("quiet.js") + trim(read("sandbox.js")),
        })) {
          const absoluteSrc = resolve(dir, relativeDest);
          writeFileSync(absoluteSrc, source);
          files.push({ relativeDest, absoluteSrc });
        }
        files.push({
          relativeDest: "linked-sandbox.html",
          absoluteSrc: resolve("extension/linked-sandbox.html"),
        });
      }
      // The connector that onboarding hands to the user. See extension/installer.js.
      for (const [relativeDest, source] of Object.entries({
        "host/main.mjs": "build/host/main.mjs",
        "host/mcp.mjs": "build/host/mcp.mjs",
        "host/install.mjs": "scripts/install.mjs",
      })) {
        files.push({ relativeDest, absoluteSrc: resolve(source) });
      }
      for (const relativeDest of runtimeFiles) {
        files.push({
          relativeDest,
          absoluteSrc: resolve("extension", relativeDest),
        });
      }
    },
  },
  manifest: {
    name: "Tansy",
    description:
      "Change any website and build your own tools by chatting with Claude or Codex.",
    ...(store ? {} : { key: readFileSync("extension-key.txt", "utf8").trim() }),
    minimum_chrome_version: "138",
    permissions: [
      "favicon",
      "nativeMessaging",
      "sidePanel",
      "storage",
      "unlimitedStorage",
      "tabs",
      "scripting",
      "userScripts",
      "offscreen",
      "tts",
      "alarms",
      "contextMenus",
      "notifications",
      "declarativeNetRequest",
      ...(site ? ["identity"] : []),
    ],
    ...(site ? { externally_connectable: { matches: [site + "/*"] } } : {}),
    optional_permissions: [
      "tabGroups",
      "bookmarks",
      "history",
      "downloads",
      "cookies",
      "webRequest",
      "webNavigation",
      "sessions",
      "topSites",
      "readingList",
      "idle",
      "power",
      "search",
      "system.cpu",
      "system.memory",
      "system.display",
    ],
    host_permissions: ["<all_urls>"],
    action: { default_title: "Open Tansy", default_icon: icons },
    icons,
    omnibox: { keyword: "tansy" },
    commands: {
      // No suggested key: Chrome allows four, and tools use them.
      _execute_action: { description: "Open Tansy" },
      ...Object.fromEntries(
        [1, 2, 3, 4].map((i) => [
          "tool-" + i,
          {
            suggested_key: { default: "Alt+Shift+" + i },
            description: "Run tool shortcut " + i,
          },
        ]),
      ),
    },
    sandbox: {
      pages: [
        "sandbox.html",
        "trial.html",
        ...(site ? ["linked-sandbox.html"] : []),
      ],
    },
    content_security_policy: {
      sandbox:
        "sandbox allow-scripts allow-forms allow-modals allow-popups; script-src 'self' 'unsafe-inline' 'unsafe-eval'; object-src 'none';",
    },
  },
});
