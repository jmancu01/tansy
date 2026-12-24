// Imports the actions and the sign-in a brand uses from the service's own
// public description, and saves them with the brand.
//   node --import tsx scripts/brand-actions.ts <brand folder>
// A relative path starts where you run it.
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { format } from "prettier";
import { readApp, readBrand } from "../branded/load";
import { readPage } from "../shared/integrations/discover";
import { discoverOAuth } from "../shared/integrations/oauth";
import { checkService, record } from "../shared/integrations/validate";

const path = process.argv[2];
const folder = path && resolve(path);
if (!folder || !existsSync(join(folder, "brand.json"))) {
  console.error(
    folder
      ? `Found no brand.json in ${folder}. Give the path of a brand folder.`
      : "Usage: node --import tsx scripts/brand-actions.ts <brand folder>",
  );
  process.exit(1);
}
const brand = readBrand(folder);
const { actions, service } = brand;
if (!record(service) || !Array.isArray(actions))
  throw Error('brand.json needs a "service" and a list of "actions".');
const id = String(service.id);
const origin = String(service.origin);

// The app's header says where the service documents its API.
const docs = readApp(folder, brand.app).connect[id] ?? origin + "/openapi.json";
const { openapi } = await readPage(docs);
if (!openapi) throw Error(`${docs} is not an OpenAPI description.`);
// A description that names no server describes the one that publishes it.
const described = openapi.service.origin ?? new URL(docs).origin;
if (described !== origin)
  throw Error(`${docs} describes ${described}, not ${origin}.`);
const found = actions.map((action) => {
  const operation = openapi.operations.find((op) => op.id === action);
  if (!operation) throw Error(`${docs} has no importable action "${action}".`);
  return operation;
});
const reviewed: unknown = {
  id,
  origin,
  auth: "oauth",
  headers: openapi.service.headers,
  oauth: await discoverOAuth(origin),
};
checkService(reviewed);

const save = async (file: string, value: unknown) =>
  writeFileSync(
    join(folder, file),
    await format(JSON.stringify(value), { parser: "json" }),
  );
await save("brand.json", { ...brand, service: reviewed });
await save("actions.json", found);
console.log(`Saved ${found.length} actions and the sign-in of ${origin}.`);
