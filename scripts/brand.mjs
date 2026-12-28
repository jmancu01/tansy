// Builds a business's own extension from its folder, with a zip next to it.
//   node scripts/brand.mjs <brand folder> [--out <folder>]
// Writes <out>/<id>/ and <out>/<id>-<version>.zip. Without --out, <out> is
// build/brands in this repository.
//   node scripts/brand.mjs <brand folder> --package <file>
// Writes the app as one JSON file instead, for a link that opens it in Tansy.
// The code of each of its ideas goes next to it, as idea-<id>.json.
// Relative paths start where you run it.
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { tsImport } from "tsx/esm/api";
import { zip } from "wxt";

const root = resolve(import.meta.dirname, "..");
const usage =
  "Usage: node scripts/brand.mjs <brand folder> [--out <folder> | --package <file>]";
const stop = (message) => {
  console.error(message);
  process.exit(1);
};

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: { out: { type: "string" }, package: { type: "string" } },
  });
} catch (error) {
  stop(`${error.message}\n${usage}`);
}
const { positionals, values } = args;
if (
  positionals.length !== 1 ||
  Object.values(values).includes("") ||
  Object.keys(values).length > 1
)
  stop(usage);
const folder = resolve(positionals[0]);
if (!existsSync(join(folder, "brand.json")))
  stop(`Found no brand.json in ${folder}. Give the path of a brand folder.`);

if (values.package) {
  try {
    const { packBrand } = await tsImport("../branded/load.ts", import.meta.url);
    const { app, ideas } = packBrand(folder);
    const file = resolve(values.package);
    writeFileSync(file, app);
    for (const [name, code] of Object.entries(ideas))
      writeFileSync(join(dirname(file), name), code);
  } catch (error) {
    stop(error.message);
  }
  process.exit();
}
process.env.BRAND_FOLDER = folder;
process.env.BRAND_OUT = resolve(values.out ?? join(root, "build/brands"));
await zip({ root: join(root, "branded") }).catch((error) =>
  stop(error.message),
);
