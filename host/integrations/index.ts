import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  Catalog,
  RequestData,
  TrustedContext,
} from "../../shared/integrations/contracts";
import { approveCatalog } from "../../shared/integrations/catalog/index";
import { keychain, type SecureStore } from "./keychain";
import {
  destination,
  permitted,
  record,
  valid,
  type Limits,
} from "./validation";

type Grant = {
  snapshot?: Catalog;
  appId: string;
  accountRef: string;
  operationId: string;
  limits: Limits;
};
type Options = {
  directory: string;
  secrets: SecureStore;
  transport: typeof fetch;
  offline?: () => boolean;
};

function deny(code = "ACCESS_DENIED"): never {
  throw new Error(code);
}
function bearer(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9._~+/-]+=*$/.test(value);
}

async function json(response: Response) {
  if (!response.body) throw new Error();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 800000) {
      await reader.cancel();
      throw new Error();
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

export function createRuntime({
  directory,
  secrets,
  transport,
  offline,
}: Options) {
  function file(kind: "grant" | "account", ref: string) {
    if (typeof ref !== "string" || !/^[0-9a-f-]{36}$/.test(ref)) deny();
    return join(directory, kind + "-" + ref + ".json");
  }
  function save(path: string, data: unknown) {
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      writeFileSync(path, JSON.stringify(data), { mode: 0o600, flag: "wx" });
    } catch {
      deny("SECURE_STORE_UNAVAILABLE");
    }
  }
  function read<T>(path: string): T {
    try {
      return JSON.parse(readFileSync(path, "utf8"));
    } catch {
      deny();
    }
  }
  function remove(path: string) {
    try {
      rmSync(path, { force: true });
    } catch {
      deny("SECURE_STORE_UNAVAILABLE");
    }
  }
  async function connect(catalog: Catalog, token?: string, indexed = false) {
    let approved: Catalog;
    try {
      approved = approveCatalog(
        {
          candidate: catalog,
          issues: [],
          evidence: {},
        },
        indexed,
      );
    } catch {
      deny("INVALID_INPUT");
    }
    if (approved.revision !== catalog.revision) deny("INVALID_INPUT");
    const ref = randomUUID();
    if (approved.auth === "bearer") {
      if (!bearer(token)) deny("AUTH_EXPIRED");
      if (JSON.stringify(approved).includes(token)) deny("INVALID_INPUT");
      try {
        await secrets.put(ref, token);
      } catch {
        await secrets.remove(ref).catch(() => {});
        deny("SECURE_STORE_UNAVAILABLE");
      }
    } else if (token) deny("INVALID_INPUT");
    try {
      save(file("account", ref), approved);
    } catch (error) {
      if (approved.auth === "bearer") await secrets.remove(ref).catch(() => {});
      throw error;
    }
    return ref;
  }

  async function grant(
    appId: string,
    accountRef: string,
    operationId: string,
    limits: Limits = {},
    snapshot?: Catalog,
  ) {
    const account = read<Catalog>(file("account", accountRef));
    let catalog = account;
    if (snapshot) {
      if (account.operations.length) deny();
      // Only the operation definitions may vary. The account pins all credential destinations and headers.
      catalog = approveCatalog({
        candidate: { ...account, operations: snapshot.operations },
        issues: [],
        evidence: {},
      });
      if (catalog.revision !== snapshot.revision) deny();
    }
    if (!catalog.operations.some((op) => op.id === operationId))
      deny("UNSUPPORTED_OPERATION");
    if (
      typeof appId !== "string" ||
      !appId ||
      !record(limits) ||
      Object.keys(limits).some((k) => !["fields", "resources"].includes(k)) ||
      (limits.fields !== undefined &&
        (!Array.isArray(limits.fields) ||
          limits.fields.some((f) => typeof f !== "string"))) ||
      (limits.resources !== undefined &&
        (!record(limits.resources) ||
          Object.values(limits.resources).some((v) => typeof v !== "string")))
    )
      deny("INVALID_INPUT");
    const ref = randomUUID();
    save(file("grant", ref), {
      appId,
      accountRef,
      operationId,
      limits,
      snapshot: snapshot ? catalog : undefined,
    });
    return ref;
  }
  async function revoke(grantRef: string) {
    remove(file("grant", grantRef));
  }
  async function disconnect(accountRef: string) {
    const path = file("account", accountRef);
    // Removing the immutable account invalidates every grant, even if Keychain is locked.
    const disabled = path + ".disabled";
    try {
      renameSync(path, disabled);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        deny("SECURE_STORE_UNAVAILABLE");
    }
    // Keep a tombstone until deletion succeeds so the user can retry.
    if (read<Catalog>(disabled).auth === "bearer") {
      try {
        await secrets.remove(accountRef);
      } catch {
        deny("SECURE_STORE_UNAVAILABLE");
      }
    }
    remove(disabled);
  }

  async function execute(
    context: TrustedContext,
    request: RequestData,
  ): Promise<unknown> {
    if (!record(context)) deny();
    if (
      !record(request) ||
      Object.keys(request).some(
        (k) =>
          !["integrationId", "revision", "operationId", "input"].includes(k),
      )
    )
      deny("INVALID_INPUT");
    const { appId, accountRef, grantRef } = context;
    const { integrationId, revision, operationId, input } = request;
    const accountPath = file("account", accountRef);
    const grantPath = file("grant", grantRef);
    const account = read<Catalog>(accountPath);
    const approval = read<Grant>(grantPath);
    const catalog = approval.snapshot ?? account;
    if (
      catalog.id !== integrationId ||
      catalog.revision !== revision ||
      approval.appId !== appId ||
      approval.accountRef !== accountRef
    )
      deny();
    const op = catalog.operations.find((op) => op.id === operationId);
    if (!op) deny("UNSUPPORTED_OPERATION");
    if (approval.operationId !== operationId) deny();
    if (!valid(op.input, input)) deny("INVALID_INPUT");
    if (!permitted(input, approval.limits)) deny();
    let url: URL;
    try {
      url = destination(catalog, op, input);
    } catch {
      deny("INVALID_INPUT");
    }
    const headers = new Headers(catalog.headers);
    const body = JSON.stringify(input.body);
    if (body !== undefined) headers.set("Content-Type", "application/json");
    let token: string | undefined;
    if (catalog.auth === "bearer") {
      try {
        token = await secrets.get(accountRef);
      } catch {
        deny("SECURE_STORE_UNAVAILABLE");
      }
      if (!bearer(token)) deny("AUTH_EXPIRED");
      headers.set("Authorization", "Bearer " + token);
    }
    // Neither record can be updated or reused. Check existence again after async key access.
    read(accountPath);
    read(grantPath);
    if (offline?.()) deny("OFFLINE");
    const failure =
      op.effect === "write" ? "WRITE_UNKNOWN" : "PROVIDER_FAILURE";
    let response: Response;
    try {
      response = await transport(url, {
        method: op.method,
        headers,
        body,
        redirect: "manual",
        credentials: "omit",
        signal: AbortSignal.timeout(30000),
      });
    } catch (error) {
      const cause = error instanceof Error ? error.cause : null;
      if (
        record(cause) &&
        ["ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "ECONNREFUSED"].includes(
          String(cause.code),
        )
      )
        deny("OFFLINE");
      deny(failure);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 401) deny("AUTH_EXPIRED");
      if (response.status === 403) deny();
      deny(response.status >= 500 ? failure : "PROVIDER_FAILURE");
    }
    try {
      const output = await json(response);
      if (
        !valid(op.output, output) ||
        (token && JSON.stringify(output).includes(token))
      )
        deny(failure);
      return output;
    } catch {
      deny(failure);
    }
  }
  return { connect, grant, revoke, disconnect, execute };
}

export const { connect, grant, revoke, disconnect, execute } = createRuntime({
  directory: join(homedir(), ".tansy", "integrations"),
  secrets: keychain,
  transport: fetch,
});
