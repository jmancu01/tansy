// Builds a business's own extension from its folder, with a zip next to it.
//   node scripts/brand.mjs <brand folder> [--out <folder>]
// Writes <out>/<id>/ and <out>/<id>-<version>.zip. Without --out, <out> is
// build/brands in this repository. Relative paths start where you run it.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { zip } from "wxt";

const root = resolve(import.meta.dirname, "..");
const usage = "Usage: node scripts/brand.mjs <brand folder> [--out <folder>]";
const stop = (message) => {
  console.error(message);
  process.exit(1);
};

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: { out: { type: "string" } },
  });
} catch (error) {
  stop(`${error.message}\n${usage}`);
}
const { positionals, values } = args;
if (positionals.length !== 1 || values.out === "") stop(usage);
const folder = resolve(positionals[0]);
if (!existsSync(join(folder, "brand.json")))
  stop(`Found no brand.json in ${folder}. Give the path of a brand folder.`);

process.env.BRAND_FOLDER = folder;
process.env.BRAND_OUT = resolve(values.out ?? join(root, "build/brands"));
await zip({ root: join(root, "branded") }).catch((error) =>
  stop(error.message),
);
