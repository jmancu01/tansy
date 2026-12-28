import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { trim } from "../extension/trim";

const build = (env: Record<string, string | undefined>, ...args: string[]) =>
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
    assert.deepEqual(manifest.host_permissions, ["<all_urls>"]);
    assert.deepEqual(manifest.externally_connectable, {
      matches: [site + "/*"],
    });
    for (const name of ["identity", "nativeMessaging", "userScripts"])
      assert(manifest.permissions.includes(name));
    const archive = join(out, "store-" + manifest.version + ".zip");
    const { key: _, ...unsigned } = manifest;
    assert.deepEqual(
      JSON.parse(
        execFileSync("unzip", ["-p", archive, "manifest.json"], {
          encoding: "utf8",
        }),
      ),
      unsigned,
    );
    const files = execFileSync("unzip", ["-Z1", archive], {
      encoding: "utf8",
    }).split("\n");
    for (const path of [
      "host/install.mjs",
      "host/main.mjs",
      "host/mcp.mjs",
      "chat.js",
      "templates/index.json",
      "linked.html",
      "linked-sandbox.html",
      "linked-sdk.js",
      "linked-sandbox.js",
      "sandbox.html",
    ])
      assert(files.includes(path), path);
    assert(
      !files.some((path) => /watch-scan|extension-key|\.map$/.test(path)),
    );
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("the default store ZIP accepts only the Business site and documents all permissions", () => {
  const out = mkdtempSync(join(tmpdir(), "store-default-"));
  try {
    const { status, stderr } = build({ TANSY_SITE: undefined }, "--out", out);
    assert.equal(status, 0, stderr);
    const { version } = JSON.parse(readFileSync("package.json", "utf8"));
    const manifest = JSON.parse(
      execFileSync(
        "unzip",
        ["-p", join(out, "store-" + version + ".zip"), "manifest.json"],
        { encoding: "utf8" },
      ),
    );
    assert.equal(manifest.version, version);
    assert.equal(manifest.key, undefined);
    assert.deepEqual(manifest.externally_connectable, {
      matches: ["https://tansy-business.vercel.app/*"],
    });
    assert.deepEqual(manifest.sandbox.pages, [
      "sandbox.html",
      "trial.html",
      "linked-sandbox.html",
    ]);
    const guide = readFileSync("docs/web-store.md", "utf8");
    for (const permission of [
      ...manifest.permissions,
      ...manifest.optional_permissions,
    ])
      assert(guide.includes("- " + permission + " — "), permission);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
