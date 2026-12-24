import { useRef, useState } from "react";
import { surfaceText } from "../../extension/library.js";
import { I } from "../../extension/kit.js";
import { appKey, type CatalogApp, type SiteApp } from "../../shared/catalog";
import { CheckNow, FeatureStatus, RepairSettings } from "./AppHealth";
import { ChatRow, Icon } from "./Chat";
import { useLibrary } from "./library";
import type { Chat } from "./state";

const sites = (app: SiteApp) =>
  app.matches
    .map((m) => m.replace(/^[^:]+:\/\//, "").replace(/\/\*$/, ""))
    .join(", ");

export function AppPanel({
  app,
  chats,
  busy,
  canEdit,
  removeFeature,
  openChat,
  newChat,
  removed,
}: {
  app: CatalogApp;
  chats: Chat[];
  busy: boolean;
  canEdit: boolean;
  removeFeature: (featureId: string) => Promise<void>;
  openChat: (id: string) => void;
  newChat: () => void;
  removed: () => void;
}) {
  const { running, stop, remove } = useLibrary();
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const code = useRef<HTMLDialogElement>(null);
  const key = appKey(app);
  const on = !!running[key];
  const panel = app.surface === "panel";
  const synced = app.kind === "html" && app.source === "cli";
  return (
    <div className="app-panel" role="group" aria-label={app.name + " settings"}>
      {error && (
        <div className="err" role="alert">
          <p>{error}</p>
        </div>
      )}
      {!panel && (
        <div className="app-line">
          <span className="grow" title={app.kind === "site" ? app.matches.join(", ") : undefined}>
            {app.kind === "site" ? sites(app) : surfaceText(app)}
          </span>
          <CheckNow key={app.updatedAt + ":" + on} app={app} />
        </div>
      )}
      {panel && on && (
        <div className="app-line">
          <span className="grow">Running in this panel</span>
          <button type="button" data-ui="button" data-variant="ghost" data-size="small" onClick={() => void stop(key)}>
            Stop
          </button>
        </div>
      )}
      {app.kind === "html" && app.description && <p className="note">{app.description}</p>}
      {synced && <p className="note">Synced from your folder. Chat edits save a copy.</p>}
      {app.kind === "site" && (
        <>
          {app.features.map((feature) => (
            <div className="app-line" key={feature.id}>
              <span className="grow">
                {feature.name}
                <FeatureStatus app={app} feature={feature} />
              </span>
              <button
                type="button"
                className="ib"
                aria-label={`Remove ${feature.name} with AI`}
                title={canEdit ? "Remove with AI" : "Connect a browser agent to remove features"}
                disabled={busy || !canEdit || !app.enabled}
                onClick={() => {
                  setError("");
                  void removeFeature(feature.id).catch((e) => setError(e.message));
                }}
              >
                <Icon html={I.x} />
              </button>
            </div>
          ))}
          {!app.features.length && (
            <p className="note">
              {app.css || app.js ? "Ask for a change to identify its features." : "No active features."}
            </p>
          )}
          {!app.enabled && <p className="note">Paused. Turn on this app to test edits.</p>}
          <RepairSettings app={app} />
        </>
      )}
      <div className="app-line">
        <button type="button" data-ui="button" data-size="small" onClick={() => code.current?.showModal()}>
          <Icon html={I.code} /> View code
        </button>
        {(!panel || chats.length > 0) && (
          <button
            type="button"
            data-ui="button"
            data-size="small"
            data-variant="ghost"
            aria-label="New chat about this app"
            disabled={busy}
            onClick={newChat}
          >
            <Icon html={I.plus} /> New chat
          </button>
        )}
      </div>
      {chats.length > 0 && (
        <section>
          <h2>Chats</h2>
          <div data-ui="list" data-variant="flat">
            {chats.map((c) => (
              <ChatRow key={c.id} chat={c} open={openChat} />
            ))}
          </div>
        </section>
      )}
      <dialog ref={code} aria-label="App code" onKeyDown={(e) => e.stopPropagation()}>
        <div className="app-line">
          <h2 className="grow">{app.name}</h2>
          <button type="button" className="ib" aria-label="Close code" onClick={() => code.current?.close()}>
            <Icon html={I.x} />
          </button>
        </div>
        {panel && <CheckNow key={app.updatedAt + ":" + on} app={app} />}
        {app.kind === "html" ? (
          <pre>{app.html}</pre>
        ) : (
          <>
            <p className="note">{app.matches.join(", ")}</p>
            {app.js.trim() && <p className="note">Reload other tabs to apply script changes.</p>}
            {app.css.trim() && <pre aria-label="CSS">{app.css}</pre>}
            {app.js.trim() && <pre aria-label="JavaScript">{app.js}</pre>}
          </>
        )}
      </dialog>
      {!synced && !panel &&
        (confirm ? (
          <div className="confirm">
            <p className="note">Delete this app? Its chats stay in your history.</p>
            <div className="two-btn">
              <button type="button" data-ui="button" data-variant="ghost" onClick={() => setConfirm(false)}>
                Cancel
              </button>
              <button
                type="button"
                data-ui="button"
                data-variant="danger"
                onClick={async () => {
                  try {
                    await remove(app);
                    removed();
                  } catch (e) {
                    setError((e as Error).message);
                  }
                }}
              >
                Delete app
              </button>
            </div>
          </div>
        ) : (
          <button type="button" data-ui="button" data-size="small" data-variant="ghost" className="app-delete" onClick={() => setConfirm(true)}>
            Delete app
          </button>
        ))}
    </div>
  );
}
