import { plan } from "./select";
import { integrations, type Actions } from "./store";
import type { Ask } from "./types";

// The personal builder can use operations of installed apps and existing
// connections. It never expands their scope by discovering a new operation.
export async function findActions(
  goal: string,
  ask: Ask,
  {
    only,
    signal,
  }: {
    only?: string;
    signal?: AbortSignal;
    progress?: (text: string) => void;
  } = {},
): Promise<Actions | undefined> {
  const all = await integrations();
  if (only && !Object.hasOwn(all, only))
    throw Error("Open the linked app and sign in first.");
  const candidates = only ? [all[only]!] : Object.values(all);
  if (!candidates.length || !goal.trim()) return;
  const { chosen, ids } = await plan(goal, candidates, ask);
  signal?.throwIfAborted();
  const integration = only ? all[only] : chosen;
  if (!integration) return;
  return {
    integration,
    operations: [...new Set(ids)].map((id) => integration.operations[id]!),
  };
}
