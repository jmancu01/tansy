import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { join } from "node:path";
import test from "node:test";
import { buildInstaller } from "../extension/installer.js";
import { findCLI } from "../scripts/install.mjs";
import { decode, encode } from "../host/framing";

test("Windows CLI discovery picks executables or npm entry points, never arbitrary cmd files", (t) => {
  const bin = mkdtempSync(join(tmpdir(), "tansy cli-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(join(bin, "claude.cmd"), "exit 1");
  assert.equal(findCLI("claude", [bin], true), undefined);
  const exe = join(bin, "claude.exe");
  writeFileSync(exe, "", { mode: 0o755 });
  assert.equal(findCLI("claude", [bin], true), exe);
  assert.equal(findCLI("claude", ["", "."], true), undefined);
});

test("Windows download installs and removes a per-user host and accepts only the extension origin", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "Tansy & José-"));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
  const storeId = "abcdefghijklmnopabcdefghijklmnop";
  const origin = "chrome-extension://" + storeId + "/";
  const files: Record<string, string> = {
    "host/main.mjs": "build/host/main.mjs",
    "host/mcp.mjs": "build/host/mcp.mjs",
    "host/install.mjs": "scripts/install.mjs",
  };
  // Give a native Windows test its own disposable registration.
  const id = "com.tansy.test_" + randomUUID().replaceAll("-", "");
  Object.assign(globalThis, {
    chrome: {
      runtime: { id: storeId, getURL: (p: string) => p },
    },
  });
  const previous = globalThis.fetch;
  globalThis.fetch = (async (p: string) =>
    new Response(
      readFileSync(files[p]!, "utf8").replace(
        'const name = "com.tansy.bridge"',
        'const name = "' + id + '"',
      ),
    )) as typeof fetch;
  t.after(() => {
    globalThis.fetch = previous;
    Reflect.deleteProperty(globalThis, "chrome");
  });
  const { name, script, prompt, command } = await buildInstaller(true);
  const digest = createHash("sha256").update(script).digest("hex");
  assert.equal(name, "tansy-connect-" + digest.slice(0, 8) + ".mjs");
  assert.ok(prompt.includes(digest) && command.includes(digest));
  assert.ok(!prompt.includes("'") && command.includes(name));
  assert.ok(script.includes(id));
  const file = join(home, name);
  writeFileSync(file, script);
  const npm = join(home, "npm");
  const agents = [
    ["codex", "@openai/codex", "Codex tools"],
    ["claude", "@anthropic-ai/claude-code", "Use the browser"],
  ] as const;
  for (const [tool, pkg] of agents) {
    const root = join(npm, "node_modules", pkg);
    mkdirSync(root, { recursive: true });
    writeFileSync(join(npm, tool + ".cmd"), "exit 1");
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ bin: { [tool]: "cli.mjs" } }),
    );
    writeFileSync(
      join(root, "cli.mjs"),
      "import " +
        JSON.stringify(
          new URL("./fake-" + tool + ".mjs", import.meta.url).href,
        ),
    );
    assert.equal(findCLI(tool, [npm], true), join(root, "cli.mjs"));
  }
  const env = {
    ...process.env,
    TEMP: home,
    TMP: home,
    LOCALAPPDATA: home,
    APPDATA: home,
    PATH: npm,
    USERPROFILE: home,
    HOME: home,
  };
  const support = join(home, "Tansy");
  const manifest = join(support, id + ".json");
  const args = [file];
  const preload = join(home, "win.cjs");
  if (process.platform !== "win32") {
    // Run the downloaded module unchanged. Stand in for PowerShell and record
    // its actions, leaving Windows to exercise the real registry and batch file.
    writeFileSync(
      preload,
      `
      Object.defineProperty(process, "platform", { value: "win32" });
      process.env.SystemRoot = process.env.HOME;
      require("node:child_process").execFileSync = (shell, args, {env}) => {
        require("node:assert").ok(args.at(-1).includes("NativeMessagingHosts\\\\${id}"));
        require("node:assert").equal(env.TANSY_MANIFEST, ${JSON.stringify(manifest)});
        require("node:fs").appendFileSync(${JSON.stringify(join(home, "actions"))},env.TANSY_ACTION+" ");
      };
      require("node:module").syncBuiltinESMExports();
    `,
    );
    args.unshift("--require", preload);
  }
  const run = (...extra: string[]) =>
    execFileSync(process.execPath, [...args, ...extra], {
      env,
      encoding: "utf8",
    });
  assert.ok(run().includes(origin));
  const config = JSON.parse(readFileSync(manifest, "utf8"));
  assert.deepEqual(config.allowed_origins, [origin]);
  assert.equal(config.path, join(support, "launch.cmd"));
  assert.ok(readFileSync(config.path, "utf8").includes('"%~1"'));
  const start = (source: string) => {
    const native = process.platform === "win32";
    return spawn(
      native ? process.env.ComSpec! : process.execPath,
      native
        ? ["/d", "/c", "launch.cmd", source, "--parent-window=0"]
        : ["--require", preload, "launch.mjs", source, "--parent-window=0"],
      {
        cwd: support,
        env,
        timeout: 8000,
      },
    );
  };
  try {
    assert.equal(
      (await once(start("chrome-extension://wrong/"), "close"))[0],
      1,
    );
    for (const [provider, , prompt] of agents) {
      const child = start(origin);
      const closed = once(child, "close");
      try {
        const events = decode(child.stdout);
        child.stdin.write(encode({ type: "status", provider }));
        assert.partialDeepStrictEqual((await events.next()).value, {
          type: "status",
          provider,
          signedIn: true,
        });
        child.stdin.write(encode({ type: "send", provider, prompt }));
        let called = false;
        let done = false;
        for await (const message of events) {
          const event = message as { type: string; id: string; name: string };
          if (event.type === "tool") {
            assert.equal(event.name, "screenshot");
            called = true;
            child.stdin.write(
              encode({
                type: "toolResult",
                id: event.id,
                content: [{ type: "text", text: "Page title" }],
              }),
            );
          }
          if (event.type === "error") assert.fail(JSON.stringify(event));
          if (event.type === "done") {
            done = true;
            break;
          }
        }
        assert.ok(called && done);
      } finally {
        child.stdin.end();
        assert.equal((await closed)[0], 0);
      }
    }
  } finally {
    run("--uninstall");
  }
  assert.ok(!existsSync(manifest) && !existsSync(config.path));
  if (process.platform !== "win32")
    assert.equal(
      readFileSync(join(home, "actions"), "utf8"),
      "check install uninstall ",
    );
});
