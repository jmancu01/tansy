// Builds Tansy for the Chrome Web Store, which only opens apps from links.
//   TANSY_SITE=<origin> node scripts/store.mjs [--out <folder>]
// Writes <out>/store/, to load unpacked, and <out>/store-<version>.zip, to
// upload. Without --out, <out> is build in this repository.
//
// The store gives the extension its id, so the ZIP has no key. The folder has
// one, which keeps the id the same on every computer: the key in
// extension-key.txt, or the public key in TANSY_STORE_KEY. Set that to the one
// in the store's dashboard to get the id of the published extension.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { zip } from "wxt";

const root = resolve(import.meta.dirname, "..");
const stop = (message) => {
  console.error(message);
  process.exit(1);
};
let out;
try {
  const { values } = parseArgs({ options: { out: { type: "string" } } });
  out = resolve(values.out || join(root, "build"));
} catch (error) {
  stop(`${error.message}\nUsage: node scripts/store.mjs [--out <folder>]`);
}
const key = (
  process.env.TANSY_STORE_KEY ||
  readFileSync(join(root, "extension-key.txt"), "utf8")
).replace(/\s/g, "");
if (!/^MII[\w+/]+=*$/.test(key))
  stop(
    "TANSY_STORE_KEY must be the public key, without its first and last line.",
  );

process.env.STORE_OUT = out;
await zip({ root: join(root, "store") }).catch((error) => stop(error.message));
const file = join(out, "store/manifest.json");
const manifest = JSON.parse(readFileSync(file, "utf8"));
writeFileSync(file, JSON.stringify({ ...manifest, key }, null, 2) + "\n");
