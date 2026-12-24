import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { defineConfig } from "wxt";
import { site } from "../scripts/site.mjs";
import { trim } from "./trim";

// Tansy for the Chrome Web Store: it opens the apps of businesses from links on
// one site, and has nothing else. scripts/store.mjs runs this.
if (!site) throw Error("Set TANSY_SITE to the site whose links open apps.");
const { STORE_OUT: out } = process.env;
if (!out) throw Error("Run node scripts/store.mjs [--out <folder>].");
const root = resolve(import.meta.dirname, "..");
const extension = (name: string) => join(root, "extension", name);
const { version } = JSON.parse(
  readFileSync(join(root, "package.json"), "utf8"),
);

// Made from the sources of the other builds: the page an app runs in, and the
// panel of a business's app, which has to be inside this folder.
const made = resolve(import.meta.dirname, ".wxt/made");
mkdirSync(made, { recursive: true });
const panel = join(root, "branded/entrypoints/sidepanel");
writeFileSync(
  join(made, "index.html"),
  readFileSync(join(panel, "index.html"), "utf8").replace(
    "./main.ts",
    relative(made, join(panel, "main.ts")),
  ),
);
const sdk = trim(readFileSync(extension("sdk.js"), "utf8"));
const sandbox =
  readFileSync(resolve(import.meta.dirname, "isolate.js"), "utf8") +
  trim(readFileSync(extension("sandbox.js"), "utf8"));
writeFileSync(join(made, "sdk.js"), sdk);
writeFileSync(join(made, "sandbox.js"), sandbox);

const icons = Object.fromEntries(
  [16, 32, 48, 128].map((size) => [size, `icons/${size}.png`]),
);
const files = [
  ...["sandbox.html", "ui/ui.js", "ui/ui.css"].map((name) => ({
    relativeDest: name,
    absoluteSrc: extension(name),
  })),
  ...["sdk.js", "sandbox.js"].map((name) => ({
    relativeDest: name,
    absoluteSrc: join(made, name),
  })),
  ...Object.values(icons).map((name) => ({
    relativeDest: name,
    absoluteSrc: join(root, "public", name),
  })),
];

export default defineConfig({
  outDir: out,
  outDirTemplate: "store",
  zip: { name: "store", artifactTemplate: `{{name}}-${version}.zip` },
  hooks: {
    "entrypoints:found"(_wxt, found) {
      found.push({
        name: "linked",
        type: "unlisted-page",
        inputPath: join(made, "index.html"),
      });
    },
    "build:publicAssets"(_wxt, assets) {
      assets.push(...files);
    },
  },
  vite: () => ({
    define: { __SITE__: JSON.stringify(site), __LIGHT__: "true" },
    // Whoever reviews the package can read it.
    build: { minify: false },
    plugins: [
      {
        name: "trim",
        enforce: "pre",
        transform: (code, id) =>
          id.split("?")[0] === extension("capabilities.js")
            ? { code: trim(code), map: null }
            : undefined,
      },
    ],
  }),
  manifest: {
    name: "Tansy",
    description:
      "Use the apps a business shares with you in Chrome's side panel, next to the page you are on.",
    version,
    minimum_chrome_version: "138",
    permissions: ["identity", "scripting", "sidePanel", "storage"],
    // To read app.json and to find the page of the link after an installation.
    host_permissions: [site + "/*"],
    // Chrome asks for the sites of an app when the person signs in to it.
    optional_host_permissions: ["https://*/*"],
    externally_connectable: { matches: [site + "/*"] },
    action: { default_title: "Open Tansy", default_icon: icons },
    icons,
    sandbox: { pages: ["sandbox.html"] },
    content_security_policy: {
      // `frame-src` also keeps an app from leaving its page for another site.
      extension_pages:
        "script-src 'self'; object-src 'none'; frame-src 'self'; base-uri 'none';",
      // Runs the app's own code, and reaches nothing outside the package.
      sandbox:
        "sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src data:; form-action 'none'; base-uri 'none';",
    },
  },
});
