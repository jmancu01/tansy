import { useId, useRef, useState, type ReactNode } from "react";
import { surfaceText } from "../../extension/library.js";
import { I } from "../../extension/kit.js";
import type { App } from "../../shared/apps";
import { appKey, type CatalogApp, type SiteApp } from "../../shared/catalog";
import { AppCode } from "./AppCode";
import { AppRepair, CheckRow, RepairSettings, useReport } from "./AppHealth";
import { appState, needsRepair } from "./app-state";
import { AppPower, ChatRow, Icon } from "./Chat";
import { useLibrary } from "./library";
import type { Chat } from "./state";

const sites = (app: SiteApp) =>
  app.matches
    .map((m) => m.replace(/^[^:]+:\/\//, "").replace(/\/\*$/, ""))
    .join(", ");

// Something to do, as a row. `reason` says why it is unavailable.
function Action({
  label,
  name = label,
  note,
  reason,
  icon,
  danger,
  onClick,
}: {
  label: string;
  name?: string;
  note?: string;
  reason?: string;
  icon?: string;
  danger?: boolean;
  onClick: () => void;
}) {
  const id = useId();
  const text = reason ?? note;
  return (
    <button
      type="button"
      data-ui="item"
      data-tone={danger ? "danger" : undefined}
      aria-label={name}
      aria-describedby={text ? id : undefined}
      disabled={!!reason}
      onClick={onClick}
    >
      <div>
        <b>{label}</b>
        {text && <small id={id}>{text}</small>}
      </div>
      {icon && <Icon html={icon} />}
    </button>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2>{title}</h2>
      <div data-ui="list">{children}</div>
    </section>
  );
}

function RemoveFeature({
  ref,
  app,
  remove,
}: {
  ref: React.Ref<HTMLDialogElement>;
  app: App;
  remove: (featureId: string) => void;
}) {
  const close = (e: React.MouseEvent) =>
    e.currentTarget.closest("dialog")!.close();
  return (
    <dialog
      ref={ref}
      className="app-code"
      aria-label="Remove a feature with AI"
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="app-line">
        <h2 className="grow">Remove a feature with AI</h2>
        <button
          type="button"
          className="ib"
          title="Close"
          aria-label="Close features"
          onClick={close}
        >
          <Icon html={I.x} />
        </button>
      </div>
      <div data-ui="list" data-variant="flat">
        {app.features.map((feature) => (
          <div data-ui="item" key={feature.id}>
            <div>{feature.name}</div>
            <button
              type="button"
              data-ui="button"
              data-size="small"
              aria-label={`Remove ${feature.name} with AI`}
              onClick={(e) => {
                close(e);
                remove(feature.id);
              }}
            >
              Remove
            </button>
          </div>
        ))}
      </div>
    </dialog>
  );
}

export function AppPanel({
  app,
  chats,
  busy,
  canEdit,
  removeFeature,
  openChat,
  newChat,
  edit,
  removed,
}: {
  app: CatalogApp;
  chats: Chat[];
  busy: boolean;
  canEdit: boolean;
  removeFeature: (featureId: string) => Promise<void>;
  openChat: (id: string) => void;
  newChat: () => void;
  edit: () => void;
  removed: () => void;
}) {
  const { running, run, stop, remove } = useLibrary();
  const { report, fixing } = useReport(app);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const code = useRef<HTMLDialogElement>(null);
  const features = useRef<HTMLDialogElement>(null);
  const key = appKey(app);
  const site = app.kind === "site";
  const panel = app.surface === "panel";
  const synced = app.kind === "html" && app.source === "cli";
  const on = site ? app.enabled : !!running[key];
  const state = appState(app, on, report, fixing);
  const wait = busy ? "Available when the current reply finishes" : undefined;
  // One thing to do next: start it, fix it, open it or change it.
  const change = (
    <button
      type="button"
      data-ui="button"
      data-variant={
        panel || !on || fixing || needsRepair(report) ? undefined : "primary"
      }
      onClick={edit}
    >
      {synced ? "Edit a copy in chat" : "Edit in chat"}
    </button>
  );
  return (
    <div className="app-panel" role="group" aria-label={app.name + " settings"}>
      <div data-ui="card">
        <div data-ui="row">
          <div data-grow>
            <div
              data-ui="status"
              data-tone={state.tone}
              data-live={state.live || undefined}
              role="status"
            >
              <h2>{state.label}</h2>
            </div>
            <small title={site ? app.matches.join(", ") : undefined}>
              {site ? sites(app) : surfaceText(app)}
              {synced && " · from your folder"}
            </small>
          </div>
          {!panel && <AppPower app={app} main />}
          {panel && on && (
            <button
              type="button"
              data-ui="button"
              data-size="small"
              onClick={() => void stop(key)}
            >
              Stop
            </button>
          )}
        </div>
        {site ? (
          <AppRepair app={app}>{change}</AppRepair>
        ) : (
          <div data-ui="row">
            {panel && (
              <button
                type="button"
                data-ui="button"
                data-variant="primary"
                onClick={() => void run(key)}
              >
                Open app
              </button>
            )}
            {change}
          </div>
        )}
      </div>
      {error && (
        <div data-ui="note" data-tone="danger" role="alert">
          {error}
        </div>
      )}
      {site && (
        <Section title="What it does">
          {app.features.map((feature) => {
            const result = report?.results.find((r) => r.id === feature.id);
            return (
              <div data-ui="item" key={feature.id}>
                <div>{feature.name}</div>
                {needsRepair(report) && result?.status === "failed" && (
                  <span data-ui="badge" data-tone="warn">
                    Not working
                  </span>
                )}
                {result?.status === "invalid" && (
                  <span data-ui="badge">Cannot be checked</span>
                )}
              </div>
            );
          })}
          {!app.features.length && (
            <div data-ui="item">
              <div>
                {app.css || app.js
                  ? "Ask for a change in chat to list its features"
                  : "Nothing yet. Ask for a change in chat."}
              </div>
            </div>
          )}
          {/* Removing one is verified on the page, so the app has to be on. */}
          {on && app.features.length > 0 && (
            <Action
              label="Remove a feature"
              icon={I.right}
              reason={
                wait ??
                (canEdit
                  ? undefined
                  : "Connect a browser agent to remove features")
              }
              onClick={() => features.current?.showModal()}
            />
          )}
        </Section>
      )}
      {app.kind === "html" && app.description && (
        <Section title="What it does">
          <div data-ui="item">
            <div>{app.description}</div>
          </div>
        </Section>
      )}
      {chats.length > 0 && (
        <Section title="Chats">
          <Action
            label="New chat"
            name="New chat about this app"
            icon={I.plus}
            reason={wait}
            onClick={newChat}
          />
          {chats.map((c) => (
            <ChatRow key={c.id} chat={c} open={openChat} />
          ))}
        </Section>
      )}
      <Section title="Manage">
        {site
          ? on && (
              <>
                {(app.js || app.features.some((f) => f.check)) && (
                  <CheckRow app={app} />
                )}
                <RepairSettings app={app} />
              </>
            )
          : !panel && <CheckRow key={app.updatedAt + ":" + on} app={app} />}
        <Action
          label="View code"
          note={"Version " + app.version}
          icon={I.right}
          onClick={() => code.current?.showModal()}
        />
        {!synced && (
          <Action
            label="Delete app"
            danger
            reason={deleting ? "Deleting…" : undefined}
            onClick={async () => {
              setDeleting(true);
              try {
                await remove(app);
                removed();
              } catch (e) {
                setDeleting(false);
                setError((e as Error).message);
              }
            }}
          />
        )}
      </Section>
      <AppCode ref={code} app={app} />
      {site && (
        <RemoveFeature
          ref={features}
          app={app}
          remove={(id) => {
            setError("");
            void removeFeature(id).catch((e) => setError(e.message));
          }}
        />
      )}
    </div>
  );
}
