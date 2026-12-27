import type { Ref } from "react";
import { I } from "../../extension/kit.js";
import { appKey, type CatalogApp } from "../../shared/catalog";
import { CheckCode } from "./AppHealth";
import { Icon } from "./Chat";
import { useLibrary } from "./library";

// The code of an app, from its settings and from the list. A business's app is
// not in the catalog, so it comes with its name and source only.
export function AppCode({
  ref,
  app,
}: {
  ref: Ref<HTMLDialogElement>;
  app: CatalogApp | { kind: "linked"; name: string; html: string };
}) {
  const { running } = useLibrary();
  return (
    <dialog
      ref={ref}
      className="app-code"
      aria-label={app.name + " code"}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="app-line">
        <h2 className="grow">{app.name}</h2>
        <button
          type="button"
          className="ib"
          title="Close"
          aria-label="Close code"
          onClick={(e) => e.currentTarget.closest("dialog")!.close()}
        >
          <Icon html={I.x} />
        </button>
      </div>
      {app.kind !== "linked" && app.surface === "panel" && (
        <CheckCode
          key={app.updatedAt + ":" + !!running[appKey(app)]}
          app={app}
        />
      )}
      {app.kind === "site" ? (
        <>
          <p className="note">{app.matches.join(", ")}</p>
          {app.js.trim() && (
            <p className="note">Reload other tabs to apply script changes.</p>
          )}
          {app.css.trim() && <pre aria-label="CSS">{app.css}</pre>}
          {app.js.trim() && <pre aria-label="JavaScript">{app.js}</pre>}
        </>
      ) : (
        <pre>{app.html}</pre>
      )}
    </dialog>
  );
}
