import type { Catalog } from "../../../shared/integrations/contracts";

const empty = { type: "object", additionalProperties: false };
const entry = {
  type: "object",
  properties: { name: { type: "string" }, website: { type: "string" } },
  required: ["name", "website"],
  additionalProperties: false,
};

// Offline examples only. Verify actual response schemas against the provider before use.
export const lifty = {
  id: "lifty",
  revision: "fixture-1",
  origin: "https://lifty.example",
  auth: "bearer",
  headers: { "x-lifty-client-contract": "lifty-cli-context.v11" },
  operations: [
    {
      id: "targeting.get",
      method: "GET",
      path: "/v1/workspace/targeting",
      input: empty,
      output: { type: "object" },
      effect: "read",
    },
  ],
} as const satisfies Catalog;

export const directory = {
  id: "directory",
  revision: "fixture-1",
  origin: "https://directory.example",
  auth: "bearer",
  operations: [
    {
      id: "entries.list",
      method: "GET",
      path: "/entries",
      input: empty,
      output: { type: "array", items: entry },
      effect: "read",
    },
    {
      id: "entries.create",
      method: "POST",
      path: "/entries",
      input: { ...empty, properties: { body: entry }, required: ["body"] },
      output: entry,
      effect: "write",
    },
  ],
} as const satisfies Catalog;
