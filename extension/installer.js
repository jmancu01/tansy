// The connector ships inside the extension, so setup needs no repository or package manager.
// Chrome cannot run it: the page saves one script and the user runs it in Terminal or PowerShell.
const files = { 'build/host/main.mjs': 'host/main.mjs', 'build/host/mcp.mjs': 'host/mcp.mjs', 'scripts/install.mjs': 'host/install.mjs' };
const END = 'TANSY_FILE_END';

const write = (path, text) => `cat > "$dir/${path}" <<'${END}'\n${text.replace(/\n?$/, '\n')}${END}\n`;

// Keep Windows setup usable under the default PowerShell script policy.
// Node executes the downloaded module and unpacks only the bundled files.
function windowsInstaller(entries) {
  return `import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
if (process.platform !== "win32") throw new Error("Use this installer on Windows.");
if (Number(process.versions.node.split(".")[0]) < 22) throw new Error("Install Node.js 22 or later.");
const dir = mkdtempSync(join(tmpdir(), "tansy-"));
try {
  mkdirSync(join(dir, "build/host"), { recursive: true });
  mkdirSync(join(dir, "scripts"));
  for (const [path, contents] of ${JSON.stringify(entries)}) writeFileSync(join(dir, path), contents);
  const { setup } = await import(pathToFileURL(join(dir, "scripts/install.mjs")).href);
  setup();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
`;
}

export async function buildInstaller(windows = false) {
  const parts = await Promise.all(Object.entries(files).map(async ([path, source]) => {
    const response = await fetch(chrome.runtime.getURL(source));
    if (!response.ok) throw new Error('This build of Tansy is missing its connector.');
    return [path, await response.text()];
  }));
  // A Web Store upload has no development key. Register only the running extension.
  const id = chrome.runtime.id;
  if (!/^[a-p]{32}$/.test(id)) throw new Error('Invalid Chrome extension ID.');
  parts.unshift(['extension-id.txt', id]);
  const script = windows ? windowsInstaller(parts) : `#!/bin/sh
# Installs the Tansy connector for this copy of the extension.
set -eu
umask 077
PATH="$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin"
if [ "$(uname -s)" != Darwin ]; then
  echo "The Tansy connector requires macOS." >&2
  exit 1
fi
if ! command -v claude >/dev/null && ! command -v codex >/dev/null; then
  echo "Install the Claude Code or Codex CLI first, then run this command again." >&2
  exit 1
fi
# The real path: the installer compares it with its own module URL.
dir=$(cd "$(mktemp -d)" && pwd -P)
trap 'rm -rf "$dir"' EXIT
runtime=node
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' 2>/dev/null; then
  # Pin both archives from https://nodejs.org/dist/v24.24.0/SHASUMS256.txt.
  version=v24.24.0
  case "$(uname -m)" in
    arm64) arch=arm64; sha=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14 ;;
    x86_64) arch=x64; sha=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272 ;;
    *) echo "Unsupported Mac processor." >&2; exit 1 ;;
  esac
  support="$HOME/Library/Application Support/Tansy/runtime"
  runtime="$support/node"
  if [ ! -x "$runtime" ] || [ "$("$runtime" --version 2>/dev/null || true)" != "$version" ]; then
    echo "Downloading a private copy of Node.js for Tansy…"
    package="node-$version-darwin-$arch"
    if ! curl --fail --silent --show-error --location --proto '=https' --retry 2 --connect-timeout 15 --max-time 300 -o "$dir/node.tar.gz" "https://nodejs.org/dist/$version/$package.tar.gz"; then
      echo "Check your internet connection and run the command again." >&2
      exit 1
    fi
    if ! (cd "$dir" && echo "$sha  node.tar.gz" | shasum -a 256 -c -); then
      echo "Node.js verification failed. Download the latest connector and try again." >&2
      exit 1
    fi
    tar -xzf "$dir/node.tar.gz" -C "$dir" "$package/bin/node" "$package/LICENSE"
    if [ "$("$dir/$package/bin/node" --version)" != "$version" ]; then
      echo "This version of Node.js cannot run on this Mac." >&2
      exit 1
    fi
    mkdir -p "$support"
    mv -f "$dir/$package/LICENSE" "$support/LICENSE"
    mv -f "$dir/$package/bin/node" "$runtime"
  fi
fi
mkdir -p "$dir/build/host" "$dir/scripts"
` + parts.map(([path, text]) => write(path, text)).join('') + `"$runtime" "$dir/scripts/install.mjs"
echo "Done. Go back to the Tansy tab."
`;
  // Named by content, so an older download is never the one that runs.
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(script));
  const sha256 = [...new Uint8Array(digest)].map(n => n.toString(16).padStart(2, '0')).join('');
  const name = `tansy-connect-${sha256.slice(0, 8)}.${windows ? 'mjs' : 'sh'}`;
  // Chrome lets only the user turn on this switch, so the agent opens its page and says what to press.
  let allowed = false;
  try { await chrome.userScripts.getScripts(); allowed = true; } catch { /* The switch is off. */ }
  if (windows) {
    const command = `$file = "$HOME\\Downloads\\${name}"; if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -eq "${sha256}") { node.exe $file } else { throw "Check the Tansy download" }`;
    const prompt = `Set up the Tansy connector on Windows. Find ${name} in my Downloads folder and verify its SHA-256 is ${sha256}. Stop if it is missing or the hash differs. Run the verified file with node.exe (Node.js 22 or newer) as my current user, without elevation. It installs in LocalAppData and registers the Chrome native host for my user. After setup, tell me to return to the Tansy tab${allowed ? '.' : ' and turn on Allow User Scripts in the extension settings.'}`;
    return { name, script, prompt, command, windows };
  }
  const last = allowed ? 'When it finishes, tell me to go back to the Tansy tab in Chrome.'
    : `When it finishes, run: open -a "Google Chrome" "chrome://extensions/?id=${chrome.runtime.id}". That opens the Tansy settings in Chrome. You cannot change them for me, so tell me to turn on Allow User Scripts there and then go back to the Tansy tab.`;
  // No single quotes or apostrophes: setupCommand puts this inside a single-quoted shell argument.
  const prompt = `Set up the Tansy connector on this Mac for me. I just saved its installer from the Tansy extension as ~/Downloads/${name}. If it is not there, look for a file with that name elsewhere in my home folder. Check that its SHA-256 is ${sha256}. If the file is missing or the hash differs, stop and tell me. Otherwise run it with sh, as my user, without sudo. It registers the connector in ~/Library/Application Support and may download a private copy of Node.js, so ask for permission to run outside your sandbox if you have one. If it fails, fix what it reports and run it again. ${last}`;
  return { name, script, prompt, command: `sh ~/Downloads/${name}` };
}

// Select the executable or npm .cmd on Windows, even if an unsigned .ps1
// shim with the same name takes precedence in PowerShell.
export function setupCommand(agent, { prompt, windows = false }) {
  const cli = windows ? `& (Get-Command ${agent} -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source` : agent;
  return `${cli} '${prompt}'`;
}

export function saveInstaller({ name, script }) {
  const url = URL.createObjectURL(new Blob([script], { type: name.endsWith('.mjs') ? 'text/javascript' : 'text/x-shellscript' }));
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
