import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { defineConfig } from "wxt";
import { loadBrand } from "./load";

// Builds one branded extension. scripts/brand.mjs gives both folders.
const { BRAND_FOLDER: folder, BRAND_OUT: out } = process.env;
if (!folder || !out)
  throw Error("Run node scripts/brand.mjs <brand folder> [--out <folder>].");
const brand = loadBrand(folder);
if (brand.access.sites || brand.access.visits)
  throw Error(
    "Only Tansy lets an app work with pages. Package it for a link with --package.",
  );
// The build empties its own folder first, so it must not hold the brand.
const built = join(out, brand.id);
if (
  existsSync(built) &&
  !relative(realpathSync.native(built), realpathSync.native(folder)).startsWith(
    "..",
  )
)
  throw Error(`Building into ${built} would delete the brand. Change --out.`);
const extension = resolve(import.meta.dirname, "../extension");

// The app runs in the same sandbox as in Tansy.
const files = [
  "sandbox.html",
  "sandbox.js",
  "sdk.js",
  "ui/ui.js",
  "ui/ui.css",
].map((name) => ({
  relativeDest: name,
  absoluteSrc: join(extension, name),
}));

const svg = join(folder, "icon.svg");
const drawn = resolve(import.meta.dirname, ".wxt/icons", brand.id);
mkdirSync(drawn, { recursive: true });
const icons: Record<number, string> = {};
for (const size of [16, 32, 48, 128]) {
  const name = `icons/${size}.png`;
  const absoluteSrc = join(drawn, size + ".png");
  // The Chrome Web Store asks for 96px of art inside the 128px icon.
  const image = new Resvg(
    size === 128
      ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><svg x="16" y="16" width="96" height="96" ${readFileSync(svg, "utf8").match(/viewBox="[^"]+"/)?.[0] ?? ""}>${readFileSync(svg, "utf8")}</svg></svg>`
      : readFileSync(svg, "utf8"),
    { fitTo: { mode: "width", value: size } },
  );
  writeFileSync(absoluteSrc, image.render().asPng());
  icons[size] = name;
  files.push({ relativeDest: name, absoluteSrc });
}
files.push({ relativeDest: "icon.svg", absoluteSrc: svg });

export default defineConfig({
  outDir: out,
  outDirTemplate: brand.id,
  zip: { name: brand.id, artifactTemplate: "{{name}}-{{version}}.zip" },
  hooks: {
    "build:publicAssets"(_wxt, assets) {
      assets.push(...files);
    },
  },
  vite: () => ({
    define: {
      __SHELL__: JSON.stringify(brand.shell),
      __APP__: JSON.stringify(brand.app),
      __ACCESS__: JSON.stringify(brand.access),
    },
  }),
  manifest: {
    name: brand.name,
    description: brand.description,
    version: brand.version,
    homepage_url: brand.site,
    // A key fixes the extension id, and with it the address the sign-in returns to.
    ...(brand.key ? { key: brand.key } : {}),
    minimum_chrome_version: "138",
    permissions: ["identity", "scripting", "sidePanel", "storage"],
    host_permissions: brand.hosts,
    action: { default_title: "Open " + brand.name, default_icon: icons },
    icons,
    sandbox: { pages: ["sandbox.html"] },
    content_security_policy: {
      // The app reaches the network only through the worker.
      sandbox:
        "sandbox allow-scripts allow-forms allow-modals allow-popups; script-src 'self' 'unsafe-inline' 'unsafe-eval'; object-src 'none'; connect-src 'none';",
    },
  },
});
