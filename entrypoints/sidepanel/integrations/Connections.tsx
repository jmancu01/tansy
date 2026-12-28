import { useRef, useState } from "react";
import { I } from "../../../extension/kit.js";
import { show } from "../../../shared/linked";
import { disconnect } from "../../../shared/integrations/store";
import type { Integration } from "../../../shared/integrations/types";
import { Icon } from "../Chat";
import { title, useIntegrations } from "./Proposal";
import { ServiceIcon } from "./ServiceIcon";
import "./integrations.css";

// The local connector answers with codes, so nothing private reaches the panel.
const codes: Record<string, string> = {
  INVALID_INPUT: "Check the name, the API address and the fixed headers.",
  AUTH_EXPIRED: "Enter the bearer token on its own, without spaces.",
  SECURE_STORE_UNAVAILABLE:
    "The access could not be stored. Tokens and sign-ins need macOS Keychain.",
  ACCESS_DENIED: "The sign-in was cancelled or refused.",
  SIGN_IN_TIMEOUT: "The sign-in was not finished in time. Try again.",
  PROVIDER_FAILURE: "The service did not complete the sign-in.",
  OFFLINE: "The service could not be reached.",
};
export const integrationError = (error: unknown) =>
  error instanceof Error
    ? (codes[error.message] ?? error.message)
    : "Something went wrong.";

// Its sign-in belongs to an app opened from a link, which is where to change it.
const openApp = async (share: string) =>
  show((await browser.windows.getCurrent()).id!, share);

// Asks in place, under the row, before something that can't be undone.
export function Confirm({
  question,
  action,
  busy,
  cancel,
  confirm,
}: {
  question: string;
  action: string;
  busy: boolean;
  cancel: () => void;
  confirm: () => void;
}) {
  const opener = useRef(document.activeElement as HTMLElement | null);
  return (
    <div className="integration-confirm" role="group" aria-label={question}>
      <span>{question}</span>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          opener.current?.focus();
          cancel();
        }}
      >
        Cancel
      </button>
      <button type="button" disabled={busy} onClick={confirm}>
        {action}
      </button>
    </div>
  );
}

export function IntegrationsList({
  open,
  allowNew = true,
}: {
  allowNew?: boolean;
  open: (start: string | Integration) => void;
}) {
  const all = Object.values(useIntegrations());
  const [removing, setRemoving] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function remove(id: string) {
    setBusy(true);
    setError("");
    try {
      await disconnect(id);
      setRemoving(undefined);
    } catch (e) {
      setError(integrationError(e));
    } finally {
      setBusy(false);
    }
  }
  if (!allowNew && !all.length) return null;
  return (
    <>
      <h2>Integrations</h2>
      <div className="list integrations-list">
        {all.map((integration) => {
          const { id, origin, operations } = integration;
          const count = Object.keys(operations).length;
          return (
            <div key={id}>
              <div className="keyed">
                <button
                  type="button"
                  className="item"
                  disabled={busy}
                  title="Update the connection"
                  onClick={() =>
                    integration.app
                      ? void openApp(integration.app)
                      : open(integration)
                  }
                >
                  <ServiceIcon
                    origin={origin}
                    name={id}
                    app={integration.app}
                  />
                  <span className="t">
                    <b>{title(id)}</b>
                    <small>
                      {new URL(origin).host} · {count}{" "}
                      {count === 1 ? "action" : "actions"}
                    </small>
                  </span>
                </button>
                <button
                  type="button"
                  className="remove"
                  disabled={busy}
                  aria-label={"Remove " + title(id)}
                  onClick={() => setRemoving(id)}
                >
                  Remove
                </button>
              </div>
              {removing === id && (
                <Confirm
                  question={`Disconnect ${title(id)}? Apps that use it stop working.`}
                  action="Disconnect"
                  busy={busy}
                  cancel={() => setRemoving(undefined)}
                  confirm={() => void remove(id)}
                />
              )}
            </div>
          );
        })}
        {allowNew && (
          <button type="button" className="item" onClick={() => open("")}>
            <span className="ico">
              <Icon html={I.plus} />
            </span>
            <span className="t">
              <b>Add integration</b>
            </span>
            <Icon html={I.right} />
          </button>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </>
  );
}
