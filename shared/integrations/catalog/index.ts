import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { Catalog, Draft, Source, Schema } from "../contracts";
import { markdown, openApi } from "./import";
import { diagnostics, record } from "./validate";

export async function compileCatalog(source: Source): Promise<Draft> {
  try {
    let imported: { candidate: Schema; evidence: string[] };
    if (source.format === "markdown") imported = markdown(source.text);
    else {
      const data: unknown = JSON.parse(source.text);
      if (!record(data)) throw Error();
      if (source.format === "openapi") imported = openApi(data);
      else if (source.format === "catalog")
        imported = { candidate: data, evidence: [] };
      else throw Error();
    }
    const { candidate, evidence } = imported;
    delete candidate.revision;
    const ops = Array.isArray(candidate.operations) ? candidate.operations : [];
    const entries = ops.map((op, i) => [
      record(op) && typeof op.id === "string" ? op.id : String(i),
      evidence[i] ?? "operations[" + i + "]",
    ]);
    return {
      candidate,
      issues: diagnostics(candidate),
      evidence: Object.fromEntries(entries),
    };
  } catch {
    return {
      candidate: {},
      issues: [
        "Invalid or unsupported document. Supply OpenAPI 3 JSON, catalog JSON or Markdown.",
      ],
      evidence: {},
    };
  }
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v) => {
    if (!record(v)) return v;
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, v[k]]),
    );
  });
}

export function approveCatalog(draft: Draft, allowEmpty = false): Catalog {
  const candidate = structuredClone(draft.candidate);
  const issues = diagnostics(candidate, allowEmpty);
  if (issues.length) throw new Error(issues.join("; "));
  delete candidate.revision;
  candidate.operations!.sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  const definition = canonical(candidate);
  const revision = bytesToHex(sha256(new TextEncoder().encode(definition)));
  return { ...JSON.parse(definition), revision };
}

export function describeCatalog(catalog: Catalog): string {
  const { id, revision, operations } = approveCatalog({
    candidate: catalog,
    issues: [],
    evidence: {},
  });
  if (revision !== catalog.revision)
    throw new Error("Catalog changed. Review again.");
  return canonical({
    id,
    revision,
    operations: operations.map(({ id, effect, input, output }) => ({
      id,
      effect,
      input,
      output,
    })),
  });
}
