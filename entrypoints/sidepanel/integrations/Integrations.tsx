import { useState } from "react";
import { connect } from "../../../shared/integrations/store";
import type { Integration } from "../../../shared/integrations/types";
import { BackButton, Head } from "../Chat";
import {
  integrationError,
  IntegrationsList as Connections,
} from "./Connections";
export { integrationError };

export function IntegrationsList({
  open,
}: {
  open: (start: string | Integration) => void;
}) {
  return <Connections open={open} allowNew={false} />;
}

// Existing personal apps keep their approved operations. A saved proposal
// cannot be used to introduce a new provider or change a destination.
export function IntegrationSetup({
  start,
  proposed,
  backTitle,
  back,
  done,
}: {
  start: string | Integration;
  name?: string;
  proposed?: boolean;
  backTitle: string;
  back: () => void;
  done: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <>
      <Head
        title="Update integration"
        left={<BackButton title={backTitle} onClick={back} />}
      />
      <main id="view">
        <div className="plain settings api-settings">
          {typeof start === "string" || proposed ? (
            <p>Open the app from its original link to connect.</p>
          ) : (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const token = new FormData(e.currentTarget).get("token");
                setBusy(true);
                try {
                  await connect(
                    start,
                    typeof token === "string" ? token : undefined,
                  );
                  done();
                } catch (error) {
                  setError(integrationError(error));
                } finally {
                  setBusy(false);
                }
              }}
            >
              <p>
                {start.id} · {new URL(start.origin).host}
              </p>
              {start.auth === "bearer" && (
                <label>
                  API token
                  <input
                    name="token"
                    type="password"
                    autoComplete="off"
                    required
                  />
                </label>
              )}
              {start.auth === "session" ? (
                <p>Sign in again on {start.session?.site}.</p>
              ) : (
                start.auth !== "none" && (
                  <button disabled={busy} className="btn primary">
                    Reconnect
                  </button>
                )
              )}
              {error && <p role="alert">{error}</p>}
            </form>
          )}
        </div>
      </main>
    </>
  );
}
