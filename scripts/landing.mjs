import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { zip } from "wxt";

const site = "build/landing";
await rm(site, { recursive: true, force: true });
await mkdir(site, { recursive: true });
await zip({ zip: { artifactTemplate: "landing/Tansy.zip" } });

// Publish only the welcome assets outside the installable extension.
for (const file of [
  "assets/instrument-sans.woff2",
  "assets/instrument-sans-OFL.txt",
  "assets/tansy-mark.svg",
  "icons/32.png",
  "brand.js",
  "logo.js",
  "ui/ui.css",
  "ui/ui.js",
  "welcome.css",
  "welcome-shell.js",
]) {
  await cp(`build/chrome/${file}`, `${site}/${file}`);
}

const manifest = JSON.parse(await readFile("build/chrome/manifest.json", "utf8"));
const html = await readFile("landing/index.html", "utf8");
await writeFile(
  `${site}/index.html`,
  html.replace("{{chromeVersion}}", manifest.minimum_chrome_version),
);
await cp("landing/landing.css", `${site}/landing.css`);
