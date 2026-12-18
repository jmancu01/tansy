import { useEffect, useMemo, useState } from "react";
import {
  integrations,
  integrationsKey,
} from "../../../shared/integrations/store";
import type { Integration } from "../../../shared/integrations/types";
import {
  checkService,
  record,
  routeKey,
} from "../../../shared/integrations/validate";
import { ServiceIcon } from "./ServiceIcon";
import "./integrations.css";

export const title = (id: string) =>
  id.replace(/[-_.]+/g, " ").replace(/\b\w/g, (s) => s.toUpperCase());

export function useIntegrations() {
  const [all, setAll] = useState<Record<string, Integration>>({});
  useEffect(() => {
    const refresh = () => void integrations().then(setAll);
    const changed = (changes: object) => {
      if (integrationsKey in changes) refresh();
    };
    refresh();
    browser.storage.local.onChanged.addListener(changed);
    return () => browser.storage.local.onChanged.removeListener(changed);
  }, []);
  return all;
}

function parse(detail = "") {
  try {
    const { docs, operations, actions, ...service } = JSON.parse(detail);
    checkService(service);
    if (record(operations))
      return {
        proposal: { ...service, docs, operations } as Integration,
        actions: Number(actions) || 0,
      };
  } catch {
    /* An unreadable proposal shows nothing. */
  }
}

// What an agent proposed, where it said so in the chat. Nothing is connected
// until the user reviews it.
export function Proposal({
  detail,
  review,
}: {
  detail?: string;
  review: (proposal: Integration) => void;
}) {
  const all = useIntegrations();
  const { proposal, actions = 0 } =
    useMemo(() => parse(detail), [detail]) ?? {};
  if (!proposal) return null;
  const known = Object.hasOwn(all, proposal.id) ? all[proposal.id]! : undefined;
  const routes = new Set(Object.values(known?.operations ?? {}).map(routeKey));
  const proposed = Object.values(proposal.operations);
  const added = proposed.filter((op) => !routes.has(routeKey(op))).length;
  const connected = known?.origin === proposal.origin;
  const count = connected ? added : actions;
  return (
    <div className="proposal" data-ui="integration-proposal">
      <ServiceIcon origin={proposal.origin} name={proposal.id} />
      <div>
        <b>{title(proposal.id)}</b>
        <small>
          {new URL(proposal.origin).host}
          {proposal.session && " · your browser sign-in"}
          {proposal.oauth && " · sign in to connect"}
          {count > 0 &&
            ` · ${count} ${connected ? "new " : ""}${count === 1 ? "action" : "actions"}`}
        </small>
      </div>
      {connected && !added ? (
        <small>Connected</small>
      ) : (
        <button
          type="button"
          className="btn small press"
          onClick={() => review(proposal)}
        >
          {connected ? "Review actions" : "Review and connect"}
        </button>
      )}
    </div>
  );
}
