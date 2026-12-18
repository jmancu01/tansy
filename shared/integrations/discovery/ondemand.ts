import { approveCatalog } from "../catalog";
import { connections, snapshotKey, type Connection } from "../client";
import { discover, type DocumentSource } from "./index";
import { choosePages, hasOperations, interpret } from "./model";
import type { Catalog, Draft } from "../contracts";

type Ask = (prompt: string, system: string) => Promise<string>;

export async function analyzePages(
  sources: DocumentSource[],
  ask: Ask,
  goal = "",
) {
  const drafts: Draft[] = [];
  let batch: DocumentSource[] = [];
  for (const source of sources) {
    if (!hasOperations(source)) continue;
    if (batch.length && JSON.stringify([...batch, source]).length > 170000) {
      drafts.push(await interpret(batch, ask, goal));
      batch = [];
    }
    batch.push(source);
  }
  if (batch.length) drafts.push(await interpret(batch, ask, goal));
  const first = drafts[0];
  if (!first)
    throw Error("No documented HTTP actions found. Try another request.");
  for (const next of drafts.slice(1)) {
    if (
      next.candidate.origin !== first.candidate.origin ||
      next.candidate.auth !== first.candidate.auth
    )
      throw Error("Choose pages for one API at a time.");
    for (const op of next.candidate.operations ?? []) {
      if (
        !first.candidate.operations?.some(
          (existing) => JSON.stringify(existing) === JSON.stringify(op),
        )
      )
        first.candidate.operations?.push(op);
    }
    Object.assign(first.evidence, next.evidence);
    first.issues.push(...next.issues);
  }
  return first;
}

export async function discoverActions(
  account: Connection,
  goal: string,
  ask: Ask,
  transport = fetch,
): Promise<Catalog> {
  const base = account.catalog;
  if (
    !account.attached ||
    !account.index ||
    new URL(account.index).origin !== base.origin ||
    !goal.trim()
  )
    throw Error(
      "Choose an enabled integration and describe the required actions.",
    );
  const page = await discover(account.index, transport);
  const selected = await choosePages(account.index, page.links, goal, ask);
  const sources: DocumentSource[] = [];
  for (const url of selected) {
    const { source } = await discover(url, transport);
    sources.push({
      ...source,
      protocol: JSON.stringify({ auth: base.auth, headers: base.headers }),
    });
  }
  const draft = await analyzePages(sources, ask, goal);
  if (draft.candidate.origin && draft.candidate.origin !== base.origin)
    throw Error(
      "The documented API destination differs from the connected account.",
    );
  return approveCatalog({
    ...draft,
    candidate: { ...base, operations: draft.candidate.operations },
  });
}

export async function lookupActions(
  id: string,
  goal: string,
  ask: Ask,
  signal?: AbortSignal,
) {
  const account = (await connections()).find(
    (c) => c.catalog.id === id && c.index && c.attached,
  );
  if (!account)
    throw Error("List available integrations with tool_guide first.");
  const snapshot = await discoverActions(account, goal, ask);
  signal?.throwIfAborted();
  if (
    !(await connections()).some(
      (c) => c.attached && c.accountRef === account.accountRef,
    )
  )
    throw Error("Integration disconnected.");
  await chrome.storage.local.set({
    [snapshotKey(account, snapshot.revision)]: snapshot,
  });
  return snapshot;
}
