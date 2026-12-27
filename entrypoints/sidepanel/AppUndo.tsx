import { Redo2, Undo2 } from "lucide-react";
import { useState } from "react";
import { matchesUrl, restoreApp } from "../../shared/apps";
import type { CatalogApp } from "../../shared/catalog";
import { Note } from "./Blank";
import { command } from "./tool-store";

export function AppUndo({ app, busy }: { app: CatalogApp; busy: boolean }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  if (!app.previous || (app.kind === "html" && app.source === "cli"))
    return null;
  const redo = app.previous.version > app.version;
  const action = redo ? "Redo" : "Undo";
  const Arrow = redo ? Redo2 : Undo2;

  async function restore() {
    setPending(true);
    setError("");
    try {
      if (app.kind === "html") {
        await command("restoreApp", { id: app.id, updatedAt: app.updatedAt });
        return;
      }
      const [tab] = await browser.tabs.query({
        active: true,
        currentWindow: true,
      });
      const restored = await restoreApp(app);
      // Replacing a stylesheet is live, but a script can leave event handlers behind.
      if (
        tab?.id &&
        restored.enabled &&
        (app.js || restored.js) &&
        (matchesUrl(app.matches, tab.url) ||
          matchesUrl(restored.matches, tab.url))
      ) {
        const current = await browser.tabs.get(tab.id).catch(() => undefined);
        if (current?.url === tab.url) {
          await browser.tabs
            .reload(tab.id)
            .catch(() =>
              setError("Restored. Reload the page to apply script changes."),
            );
        }
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className="ib"
        aria-label={`${action} to v${app.previous.version}`}
        disabled={busy || pending}
        onClick={() => void restore()}
        title={
          busy
            ? "Available when the current reply finishes"
            : `${action} to version ${app.previous.version} without AI`
        }
      >
        <Arrow size={17} aria-hidden="true" />
      </button>
      {error && (
        <Note>
          <p>{error}</p>
        </Note>
      )}
    </>
  );
}
