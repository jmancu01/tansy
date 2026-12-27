import { readCatalog, type HtmlApp } from "../../shared/catalog";
export type Tool = HtmlApp;

// A service worker cannot send an extension message to itself.
let localCommand:
  ((type: string, fields: object) => Promise<unknown>) | undefined;
export function useLocalCommands(run: NonNullable<typeof localCommand>) {
  localCommand = run;
}

export async function command<T = void>(
  type: string,
  fields: object = {},
): Promise<T> {
  if (localCommand) return (await localCommand(type, fields)) as T;
  const result = await browser.runtime.sendMessage({ type, ...fields });
  if (!result?.ok)
    throw new Error(result?.error || "The tool service did not respond.");
  return result.result;
}

export async function readTool(id: string) {
  const app = (await readCatalog()).find(
    (a) => a.kind === "html" && a.id === id,
  );
  if (app?.kind !== "html") throw new Error("This app is no longer available.");
  return app;
}

// Synced files are owned by the folder. Always edit a local copy.
// The worker rejects stale revisions and rechecks scope and permissions.
export function saveTool(html: string, tool?: Tool) {
  const original = tool?.source === "cli" ? undefined : tool;
  return command<{ id: string; updatedAt: number }>("save", {
    id: original?.id,
    html,
    updatedAt: original?.updatedAt,
  });
}

// Deletes an app and leaves its saved data on disk while it can come back. The
// worker erases it when this lock is free: it expired, or this panel closed.
export async function removeTool({ id, updatedAt }: HtmlApp) {
  const undo = crypto.randomUUID();
  const { promise: over, resolve: expire } = Promise.withResolvers<void>();
  await new Promise<void>((held) => {
    void navigator.locks.request("undo:" + undo, () => {
      held();
      return over;
    });
  });
  try {
    await command("remove", { id, updatedAt, undo });
  } catch (error) {
    // The app can be gone although stopping it failed. Then it can come back.
    const stored = await browser.storage.local.get("deletedApps");
    const deleted = stored.deletedApps as
      Record<string, { undo: string }> | undefined;
    if (deleted?.[id]?.undo !== undo) {
      expire();
      throw error;
    }
    console.warn(error);
  }
  return {
    expire,
    // After an error the data stays, so Undo can be tried again.
    putBack: () => command<void>("putBack", { id, undo }).then(expire),
  };
}

export async function checkSdkApp({ id, updatedAt }: HtmlApp) {
  const labels = {
    stopped: "Stopped",
    registered: "Page script registered",
    panel: "Panel open",
    background: "Background app loaded",
  };
  const { state, missing } = await command<{
    state: keyof typeof labels;
    missing: string[];
  }>("checkApp", { id, updatedAt });
  return (
    "Syntax valid · " +
    labels[state] +
    (missing.length ? " · Needs approval for " + missing.join(", ") : "")
  );
}
