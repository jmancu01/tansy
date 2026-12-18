import test from "node:test";
import assert from "node:assert/strict";
import { parseTool } from "../extension/parse.js";
import {
  resolveCall,
  integrationGuide,
  validateDeclarations,
} from "../shared/integrations/client";
import { approveCatalog } from "../shared/integrations/catalog";
import { lifty, directory } from "./fixtures/integrations/catalogs";

const catalog = approveCatalog({ candidate: lifty, issues: [], evidence: {} });
const metadata = {
  id: catalog.id,
  revision: catalog.revision,
  operations: ["targeting.get"],
};
function panel(integrations: unknown, surface = "panel") {
  return parseTool(
    "<!-- tansy " +
      JSON.stringify({ name: "Lookup", surface, integrations }) +
      " -->",
  );
}
test("legacy tools remain valid and integrations are restricted to declared panel operations", () => {
  assert.deepEqual(panel(undefined).integrations, []);
  assert.throws(() => panel([metadata], "page"));
  assert.throws(() => panel([metadata, metadata]));
  assert.throws(() => panel([{ ...metadata, operations: [] }]));
  const entries = panel([metadata]).integrations;
  assert.equal(resolveCall(catalog, entries, "targeting.get").method, "GET");
  assert.throws(() => resolveCall(catalog, entries, "leads.create"));
  assert.throws(() =>
    resolveCall({ ...catalog, revision: "changed" }, entries, "targeting.get"),
  );
  assert.throws(() => resolveCall(directory, entries, "entries.list"));
});
test("builder sees explicitly attached operations without account references", async (t) => {
  const accounts = [
    { catalog, accountRef: "private-ref", attached: true },
    { catalog: directory, attached: false },
  ];
  t.mock.method(globalThis as any, "fetch", async () => {
    throw Error("No network");
  });
  const old = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  Object.defineProperty(globalThis, "chrome", {
    configurable: true,
    value: {
      storage: {
        local: { get: async () => ({ integrationAccounts: accounts }) },
      },
    },
  });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, "chrome", old);
    else Reflect.deleteProperty(globalThis, "chrome");
  });
  await validateDeclarations([metadata]);
  await assert.rejects(
    validateDeclarations([{ ...metadata, operations: ["leads.create"] }]),
  );
  await assert.rejects(validateDeclarations([{ ...metadata, id: "unknown" }]));
  const guide = await integrationGuide();
  assert.match(guide, /targeting.get/);
  assert.ok(guide.includes(catalog.revision));
  assert.doesNotMatch(guide, /private-ref|entries.create|leads.create/);
  accounts[0]!.attached = false;
  assert.equal(await integrationGuide(), "");
});
