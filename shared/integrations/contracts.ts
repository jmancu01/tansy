export type Schema = Record<string, unknown>; // supported JSON Schema subset
export type Operation = {
  id: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  input: Schema;
  output: Schema;
  effect: "read" | "write";
};
export type Catalog = {
  id: string;
  revision: string;
  origin: string;
  auth: "bearer" | "none";
  operations: Operation[];
  headers?: Record<string, string>; // reviewed non-secret protocol constants only
};
export type Source = {
  format: "openapi" | "markdown" | "catalog";
  text: string;
};
export type Draft = {
  candidate: Partial<Catalog>;
  issues: string[];
  evidence: Record<string, string>;
};
export type RequestData = {
  integrationId: string;
  revision: string;
  operationId: string;
  input: {
    path?: Record<string, string>;
    query?: Record<string, string>;
    body?: unknown;
  };
};
export type TrustedContext = {
  appId: string;
  accountRef: string;
  grantRef: string;
};
export type InferenceInput = { prompt: string; system?: string };
