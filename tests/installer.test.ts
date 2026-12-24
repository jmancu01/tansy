import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { decode, encode } from "../host/framing";
import { HOST_VERSION } from "../extension/host-version.js";

// The files the build copies into the extension.
const bundled: Record<string, string> = {
  "host/main.mjs": "build/host/main.mjs",
  "host/mcp.mjs": "build/host/mcp.mjs",
  "host/install.mjs": "scripts/install.mjs",
};

test(
  "the script downloaded in onboarding installs a working connector",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const id = "abcdefghijklmnopabcdefghijklmnop";
    const chrome = {
      runtime: {
        id,
        getURL: (p: string) => p,
      },
    };
    Object.assign(globalThis, { chrome });
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (path: string) =>
      new Response(readFileSync(bundled[path]!))) as typeof fetch;
    t.after(() => (globalThis.fetch = realFetch));
    const { buildInstaller, setupCommand } = await import("../extension/installer.js");
    const { name, script, prompt } = await buildInstaller();
    assert.match(name, /^tansy-connect-[0-9a-f]{8}\.sh$/);
    assert.ok(prompt.includes(createHash("sha256").update(script).digest("hex")));
    assert.ok(prompt.includes(`~/Downloads/${name}`));
    // With the switch off, the agent also opens the page that has it.
    assert.ok(prompt.includes(`"chrome://extensions/?id=${id}"`));
    Object.assign(chrome, { userScripts: { getScripts: async () => [] } });
    assert.ok(!(await buildInstaller()).prompt.includes("chrome://"));
    // Pasted in a shell, the whole prompt reaches the agent as one argument.
    assert.equal(
      execFileSync(
        "sh",
        ["-c", setupCommand("claude", { prompt }).replace("claude", "printf %s")],
        { encoding: "utf8" },
      ),
      prompt,
    );

    const home = mkdtempSync(join(tmpdir(), "tansy-home-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const bin = join(home, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "claude"),
      '#!/bin/sh\ncase "$1" in --version) echo 1.0.0;; *) echo \'{"loggedIn":true}\';; esac\n',
    );
    chmodSync(join(bin, "claude"), 0o755);
    const file = join(home, name);
    writeFileSync(file, script);
    const env = {
      HOME: home,
      PATH: `${bin}:${join(process.execPath, "..")}:/usr/bin:/bin`,
    };
    const output = execFileSync("sh", [file], { env, encoding: "utf8" });
    assert.match(output, /Registered chrome-extension:\/\//);

    const runtime = join(
      home,
      "Library/Application Support/Tansy/runtime/node",
    );
    assert.equal(existsSync(runtime), false);

    // Exercise the fallback offline. Mask Homebrew's Node and serve an archive
    // containing a tiny launcher for the Node already running these tests.
    function executable(name: string, body: string) {
      writeFileSync(join(bin, name), "#!/bin/sh\n" + body + "\n", {
        mode: 0o755,
      });
    }
    executable("node", "exit 1");
    executable(
      "curl",
      'while [ "$1" != "-o" ]; do shift; done; cp "$HOME/archive" "$2"',
    );
    const version = script.match(/^  version=(v[0-9.]+)$/m)![1];
    const arch =
      execFileSync("uname", ["-m"], { encoding: "utf8" }).trim() === "arm64"
        ? "arm64"
        : "x64";
    const folder = `node-${version}-darwin-${arch}`;
    mkdirSync(join(home, folder, "bin"), { recursive: true });
    writeFileSync(join(home, folder, "LICENSE"), "test");
    writeFileSync(
      join(home, folder, "bin/node"),
      `#!/bin/sh\nif [ "$1" = --version ]; then echo ${version}; exit; fi\nexec "${process.execPath}" "$@"\n`,
      { mode: 0o755 },
    );
    execFileSync("tar", ["-czf", "archive", folder], { cwd: home });
    const rejected = spawnSync("sh", [file], { env, encoding: "utf8" });
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /verification failed/);
    assert.equal(existsSync(runtime), false);

    const digest = createHash("sha256")
      .update(readFileSync(join(home, "archive")))
      .digest("hex");
    writeFileSync(file, script.replace(/sha=[a-f0-9]{64}/g, "sha=" + digest));
    assert.match(
      execFileSync("sh", [file], { env, encoding: "utf8" }),
      /Downloading a private copy/,
    );
    assert.ok(existsSync(runtime));
    executable("curl", "exit 1");
    assert.doesNotMatch(
      execFileSync("sh", [file], { env, encoding: "utf8" }),
      /Downloading/,
    );

    const manifest = JSON.parse(
      readFileSync(
        join(
          home,
          "Library/Application Support/Google/Chrome/NativeMessagingHosts/com.tansy.bridge.json",
        ),
        "utf8",
      ),
    );
    // Chrome keeps the port open while it waits, so the input stays open here too.
    assert.deepEqual(manifest.allowed_origins, [`chrome-extension://${id}/`]);
    const host = spawn(manifest.path, [manifest.allowed_origins[0]], { env });
    t.after(() => host.kill());
    host.stdin.write(encode({ type: "status", provider: "claude" }));
    for await (const event of decode(host.stdout)) {
      assert.partialDeepStrictEqual(event, {
        signedIn: true,
        host: HOST_VERSION,
      });
      return;
    }
    assert.fail("The connector did not answer.");
  },
);
