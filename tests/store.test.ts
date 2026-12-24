import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { trim } from "../store/trim";

const build = (env: Record<string, string>, ...args: string[]) =>
  spawnSync(process.execPath, [resolve("scripts/store.mjs"), ...args], {
    env: { ...process.env, TANSY_SITE: "", TANSY_STORE_KEY: "", ...env },
    encoding: "utf8",
  });

test("the light runtime leaves out only the marked parts", () => {
  assert.equal(
    trim("a\n  // <full> Why.\nb\n  // </full>\nc\n// <full>\nd\n// </full>"),
    "a\nc",
  );
  for (const broken of [
    "// <full>\na",
    "a\n// </full>",
    "// <full>\n// <full>",
  ])
    assert.throws(() => trim(broken), /<full>/);
});

test("the store build needs a site and takes the store's key", () => {
  const none = build({});
  assert.equal(none.status, 1);
  assert.match(none.stderr, /Set TANSY_SITE/);
  const site = "https://apps.example";
  const wrong = build({ TANSY_SITE: site, TANSY_STORE_KEY: "secret" });
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /TANSY_STORE_KEY must be the public key/);

  const out = mkdtempSync(join(tmpdir(), "store-"));
  try {
    const key = generateKeyPairSync("rsa", { modulusLength: 2048 })
      .publicKey.export({ type: "spki", format: "der" })
      .toString("base64");
    const { status, stderr } = build(
      { TANSY_SITE: site, TANSY_STORE_KEY: key },
      "--out",
      out,
    );
    assert.equal(status, 0, stderr);
    const manifest = JSON.parse(
      readFileSync(join(out, "store/manifest.json"), "utf8"),
    );
    assert.equal(manifest.key, key);
    assert.deepEqual(manifest.host_permissions, [site + "/*"]);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
