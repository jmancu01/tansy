import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve, dirname, isAbsolute, delimiter } from "node:path";
import { fileURLToPath } from "node:url";

export function extensionId(key) {
  return createHash("sha256")
    .update(Buffer.from(key, "base64"))
    .digest("hex")
    .slice(0, 32)
    .replace(/./g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
}

function quote(value) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}
const name = "com.tansy.bridge";
// The downloaded installer carries Chrome's ID. Source builds use the local public key.
const idFile = new URL("../extension-id.txt", import.meta.url);
const id = existsSync(idFile)
  ? readFileSync(idFile, "utf8").trim()
  : extensionId(readFileSync(new URL("../extension-key.txt", import.meta.url), "utf8"));
if (!/^[a-p]{32}$/.test(id)) throw new Error("Invalid Chrome extension ID.");
const origin = "chrome-extension://" + id + "/";

// Never run an npm .cmd shim with agent arguments via cmd.exe. Locate its
// actual entry point so launch() can pass JSON and prompts as literal argv.
export function findCLI(tool, dirs, windows = process.platform === "win32") {
  for (const dir of dirs) {
    if (!dir || !isAbsolute(dir)) continue;
    const binary = join(dir, windows ? tool + ".exe" : tool);
    try {
      accessSync(binary, constants.X_OK);
      if (statSync(binary).isFile()) return binary;
    } catch {
      /* Try the npm entry point or the next directory. */
    }
    if (!windows || !existsSync(join(dir, tool + ".cmd"))) continue;
    const pkg =
      tool === "codex" ? "@openai/codex" : "@anthropic-ai/claude-code";
    for (const root of [join(dir, "node_modules", pkg), join(dir, "..", pkg)]) {
      try {
        const { bin } = JSON.parse(
          readFileSync(join(root, "package.json"), "utf8"),
        );
        const file = resolve(root, typeof bin === "string" ? bin : bin[tool]);
        if (/\.(?:[cm]?js|exe)$/i.test(file) && statSync(file).isFile())
          return file;
      } catch {
        /* Missing or incomplete npm package. */
      }
    }
  }
}

// Keep paths out of PowerShell source. The registry API preserves Unicode
// and distinguishes a missing registration from an access error.
function windowsRegistry(action, manifest) {
  const shell = join(
    process.env.SystemRoot,
    "System32/WindowsPowerShell/v1.0/powershell.exe",
  );
  execFileSync(
    shell,
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `
    $ErrorActionPreference = 'Stop'
    $root = [Microsoft.Win32.Registry]::CurrentUser
    $key = 'Software\\Google\\Chrome\\NativeMessagingHosts\\${name}'
    $entry = $root.OpenSubKey($key)
    if ($entry) {
      try {
        if ($entry.GetValue('') -ne $env:TANSY_MANIFEST) { throw 'Another connector owns this registration.' }
      } finally { $entry.Close() }
    }
    if ($env:TANSY_ACTION -eq 'install') {
      $entry = $root.CreateSubKey($key)
      try { $entry.SetValue('', $env:TANSY_MANIFEST) } finally { $entry.Close() }
    } elseif ($env:TANSY_ACTION -eq 'uninstall' -and $entry) {
      $root.DeleteSubKey($key)
    }
  `,
    ],
    {
      windowsHide: true,
      env: { ...process.env, TANSY_MANIFEST: manifest, TANSY_ACTION: action },
    },
  );
}

export function install({
  support,
  hosts,
  claude,
  codex,
  uninstall = false,
  windows = false,
}) {
  const launcher = join(support, windows ? "launch.cmd" : "launch");
  const script = join(support, "host.mjs");
  const server = join(support, "mcp.mjs");
  const manifest = join(hosts, name + ".json");
  if (
    existsSync(manifest) &&
    JSON.parse(readFileSync(manifest, "utf8")).path !== launcher
  ) {
    throw new Error("An unrelated host is already registered at " + manifest);
  }
  if (windows) windowsRegistry(uninstall ? "uninstall" : "check", manifest);
  if (uninstall) {
    for (const path of [
      manifest,
      launcher,
      script,
      server,
      ...(windows
        ? [join(support, "launch.mjs"), join(support, "node.exe")]
        : []),
      join(support, "runtime/node"),
      join(support, "runtime/LICENSE"),
    ])
      rmSync(path, { force: true });
    return;
  }
  if (!claude && !codex)
    throw new Error(
      "Install Claude Code or Codex and make its CLI available on PATH first.",
    );
  for (const binary of [claude, codex])
    if (binary) accessSync(binary, windows ? constants.R_OK : constants.X_OK);
  mkdirSync(hosts, { recursive: true });
  const workspace = join(support, "workspace");
  mkdirSync(workspace, { recursive: true, mode: 0o700 });
  copyFileSync(new URL("../build/host/main.mjs", import.meta.url), script);
  copyFileSync(new URL("../build/host/mcp.mjs", import.meta.url), server);
  if (windows) {
    // Chrome passes the extension origin first and a window handle second.
    // Keep the batch file ASCII even for profiles with non-ASCII names.
    const runtime = join(support, "node.exe");
    if (process.execPath !== runtime) copyFileSync(process.execPath, runtime);
    writeFileSync(
      join(support, "launch.mjs"),
      `
import { dirname, delimiter } from "node:path";
process.env.PATH = dirname(process.execPath) + delimiter + process.env.PATH;
process.chdir(${JSON.stringify(workspace)});
process.argv.splice(2, 0, ...${JSON.stringify([claude ?? "", codex ?? "", origin])});
await import("./host.mjs");
`,
    );
    writeFileSync(
      launcher,
      '@echo off\r\nsetlocal DisableDelayedExpansion\r\n"%~dp0node.exe" "%~dp0launch.mjs" "%~1"\r\n',
    );
  } else {
    const command = [
      process.execPath,
      script,
      claude ?? "",
      codex ?? "",
      origin,
    ]
      .map(quote)
      .join(" ");
    writeFileSync(
      launcher,
      "#!/bin/sh\nexport PATH=" +
        quote(dirname(process.execPath)) +
        ':"$PATH"\ncd ' +
        quote(workspace) +
        " || exit 1\nexec " +
        command +
        ' "$@"\n',
      { mode: 0o700 },
    );
  }
  writeFileSync(
    manifest,
    JSON.stringify(
      {
        name,
        description: "Tansy local CLI bridge",
        path: launcher,
        type: "stdio",
        allowed_origins: [origin],
      },
      null,
      2,
    ) + "\n",
    { mode: 0o600 },
  );
  if (windows) windowsRegistry("install", manifest);
}

export function setup() {
  const windows = process.platform === "win32";
  if (!windows && process.platform !== "darwin")
    throw new Error("The installer supports macOS and Windows.");
  const support = windows
    ? join(process.env.LOCALAPPDATA, "Tansy")
    : join(homedir(), "Library/Application Support/Tansy");
  const uninstall = process.argv.includes("--uninstall");
  const dirs = (process.env.PATH ?? "")
    .split(delimiter)
    .map((dir) => dir.replace(/^"|"$/g, ""));
  if (windows) {
    dirs.push(join(homedir(), ".local/bin"));
    if (process.env.APPDATA) dirs.push(join(process.env.APPDATA, "npm"));
  }
  install({
    windows,
    support,
    hosts: windows
      ? support
      : join(
          homedir(),
          "Library/Application Support/Google/Chrome/NativeMessagingHosts",
        ),
    claude: !uninstall && findCLI("claude", dirs),
    codex: !uninstall && findCLI("codex", dirs),
    uninstall,
  });
  // Claude Code refuses MCP servers that an allowlist leaves out.
  try {
    const settings = JSON.parse(
      readFileSync(join(homedir(), ".claude/settings.json"), "utf8"),
    );
    const allowed = settings.allowedMcpServers;
    if (
      !uninstall &&
      Array.isArray(allowed) &&
      !allowed.some((entry) => entry?.serverName === "tansy")
    )
      console.warn(
        'Warning: ~/.claude/settings.json has an allowedMcpServers list without Tansy. Add {"serverName": "tansy"} so Claude Code can use the browser tools.',
      );
  } catch {
    /* No Claude Code settings. */
  }
  console.log(
    uninstall
      ? "Tansy host removed."
      : "Registered " +
          origin +
          (existsSync("build/chrome")
            ? "\nLoad unpacked from " + resolve("build/chrome")
            : ""),
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  setup();
