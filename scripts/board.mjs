// Runs `vercel board` on the Tansy team: pnpm board <command>
// pnpm puts the project's own CLI first, which skips a wrapper that chooses the login by
// folder. When the person has one, it runs, and it can still find the project's CLI.
import { spawnSync } from "node:child_process";
import { accessSync, constants, realpathSync } from "node:fs";
import { delimiter, join } from "node:path";

const own = process.env.PATH.split(delimiter)
  .map((folder) => join(folder, "vercel"))
  .find((file) => {
    try {
      accessSync(file, constants.X_OK);
      // The CLI itself, from any package manager, lives in a node_modules.
      return !/[\\/]node_modules[\\/]/.test(realpathSync(file));
    } catch {
      return false;
    }
  });
const { status } = spawnSync(
  own ?? "vercel",
  ["--scope", "gettansy", "board", ...process.argv.slice(2)],
  { stdio: "inherit", shell: process.platform === "win32" },
);
process.exit(status ?? 1);
