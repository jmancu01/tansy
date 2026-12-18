import {
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  CallInput,
  Operation,
  Service,
} from "../../shared/integrations/types";
import {
  checkName,
  checkOperation,
  checkService,
  record,
} from "../../shared/integrations/validate";
import { destination, valid } from "../../shared/integrations/request";
import { keychain, type SecureStore } from "./keychain";
import { renew, signIn, type Grant } from "./oauth";

type Options = {
  directory: string;
  secrets: SecureStore;
  transport: typeof fetch;
};
// What the connector asks the extension to do while a request is running.
type Emit = (event: { type: "open"; url: string }) => void;
const code = (error: unknown, fallback: string) =>
  error instanceof Error && /^[A-Z_]+$/.test(error.message)
    ? error.message
    : fallback;

function deny(code = "ACCESS_DENIED"): never {
  throw new Error(code);
}
const bearer = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9._~+/-]+=*$/.test(value);

async function json(response: Response) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 800000) {
      await reader.cancel();
      throw new Error();
    }
    chunks.push(value);
  }
  // A successful call may answer with no content.
  return size ? JSON.parse(Buffer.concat(chunks).toString()) : null;
}

// The connector holds one record per connected service: where its credential
// may go. Operations arrive with each call and are checked against that record.
export function createRuntime({ directory, secrets, transport }: Options) {
  const file = (id: string) => join(directory, id + ".json");
  function service(id: unknown): Service {
    try {
      checkName(id);
      const saved = JSON.parse(readFileSync(file(id), "utf8"));
      checkService(saved);
      if (saved.id !== id) throw new Error();
      return saved;
    } catch {
      deny();
    }
  }

  // Connecting again replaces the credential and the destination together.
  // With a sign-in, `emit` asks the extension to show the service's page.
  async function connect(
    candidate: unknown,
    token?: unknown,
    emit?: Emit,
    signal?: AbortSignal,
  ) {
    try {
      checkService(candidate);
    } catch {
      deny("INVALID_INPUT");
    }
    const { id, origin, auth, headers, oauth } = candidate;
    // A browser session never reaches the connector.
    if (auth === "session") deny("INVALID_INPUT");
    const saved: Service = {
      id,
      origin,
      auth,
      ...(headers ? { headers } : {}),
      ...(oauth ? { oauth } : {}),
    };
    let secret: string | undefined;
    if (auth === "bearer") {
      if (!bearer(token)) deny("AUTH_EXPIRED");
      if (JSON.stringify(saved).includes(token)) deny("INVALID_INPUT");
      secret = token;
    } else if (token) deny("INVALID_INPUT");
    if (oauth) {
      if (!emit) deny("INVALID_INPUT");
      try {
        secret = JSON.stringify(
          await signIn(oauth, transport, (url) => emit({ type: "open", url }), {
            signal,
          }),
        );
      } catch (error) {
        deny(code(error, "PROVIDER_FAILURE"));
      }
    }
    try {
      // Without its record the old credential has no destination.
      rmSync(file(id), { force: true });
      if (secret) await secrets.put(id, secret);
      else await secrets.remove(id).catch(() => {});
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      writeFileSync(file(id), JSON.stringify(saved), { mode: 0o600 });
    } catch {
      deny("SECURE_STORE_UNAVAILABLE");
    }
  }

  // Removing twice succeeds, so a half-removed integration can always be cleared.
  async function disconnect(id: unknown) {
    try {
      checkName(id);
    } catch {
      deny("INVALID_INPUT");
    }
    let auth: Service["auth"] | undefined;
    try {
      auth = service(id).auth;
    } catch {
      /* The record is already gone. Still clear what may be left of it. */
    }
    try {
      if (auth !== "none") await secrets.remove(id);
    } catch {
      if (auth) deny("SECURE_STORE_UNAVAILABLE");
    }
    rmSync(file(id), { force: true });
  }

  // The access of a signed-in integration, renewed when it ran out or when the
  // service refused `stale`. Calls run in separate processes, so one of them
  // renews while the others wait for what it stores.
  async function access(
    id: string,
    oauth: NonNullable<Service["oauth"]>,
    stale?: string,
  ) {
    const read = async (): Promise<Grant> => {
      try {
        return JSON.parse(await secrets.get(id));
      } catch {
        deny("AUTH_EXPIRED");
      }
    };
    const fresh = ({ access, expires }: Grant) =>
      access !== stale &&
      (expires === undefined || expires - 60000 > Date.now());
    let grant = await read();
    if (fresh(grant)) return grant.access;
    const lock = file(id) + ".lock";
    for (let waited = 0; ; waited += 200) {
      try {
        writeFileSync(lock, "", { flag: "wx" });
        break;
      } catch {
        // A lock left by a process that died is taken over.
        if (waited > 20000 || Date.now() - age(lock) > 40000)
          rmSync(lock, { force: true });
        await new Promise((resolve) => setTimeout(resolve, 200));
        grant = await read();
        if (fresh(grant)) return grant.access;
      }
    }
    try {
      grant = await read();
      if (fresh(grant)) return grant.access;
      let renewed: Grant;
      try {
        renewed = await renew(oauth, grant, transport);
      } catch (error) {
        deny(code(error, "AUTH_EXPIRED"));
      }
      try {
        await secrets.put(id, JSON.stringify(renewed));
      } catch {
        deny("SECURE_STORE_UNAVAILABLE");
      }
      return renewed.access;
    } finally {
      rmSync(lock, { force: true });
    }
  }
  function age(path: string) {
    try {
      return statSync(path).mtimeMs;
    } catch {
      return Date.now();
    }
  }

  async function execute(
    id: unknown,
    operation: unknown,
    input: unknown,
  ): Promise<unknown> {
    const { origin, auth, headers: fixed, oauth } = service(id);
    if (auth === "session") deny();
    try {
      checkOperation(operation);
    } catch {
      deny("UNSUPPORTED_OPERATION");
    }
    if (!record(input) || !valid(operation.input, input)) deny("INVALID_INPUT");
    const call = input as CallInput;
    let url: URL;
    try {
      url = destination(origin, operation, call);
    } catch {
      deny("INVALID_INPUT");
    }
    const headers = new Headers(fixed);
    const body = JSON.stringify(call.body);
    if (body !== undefined) headers.set("Content-Type", "application/json");
    let token: string | undefined;
    if (auth === "bearer") {
      try {
        token = await secrets.get(id as string);
      } catch {
        deny("SECURE_STORE_UNAVAILABLE");
      }
      if (!bearer(token)) deny("AUTH_EXPIRED");
    } else if (oauth) token = await access(id as string, oauth);
    const failure =
      operation.effect === "write" ? "WRITE_UNKNOWN" : "PROVIDER_FAILURE";
    let response: Response;
    for (let attempt = 0; ; attempt++) {
      if (token) headers.set("Authorization", "Bearer " + token);
      // The integration may have been disconnected while the secure store answered.
      service(id);
      try {
        response = await transport(url, {
          method: operation.method,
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
      // The service refused the access before doing anything. Renew it once.
      if (response.status !== 401 || !oauth || attempt) break;
      await response.body?.cancel().catch(() => {});
      token = await access(id as string, oauth, token);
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
        !valid(operation.output, output) ||
        (token && JSON.stringify(output).includes(token))
      )
        deny(failure);
      return output;
    } catch {
      deny(failure);
    }
  }

  // Messages come from the extension, which has already asked the user.
  // `signal` ends a sign-in nobody is waiting for any more.
  async function handle(
    message: Record<string, unknown>,
    emit?: Emit,
    signal?: AbortSignal,
  ) {
    switch (message.action) {
      case "connect":
        return connect(message.service, message.token, emit, signal);
      case "disconnect":
        return disconnect(message.id);
      case "execute":
        return execute(message.id, message.operation, message.input);
      default:
        deny("INVALID_INPUT");
    }
  }
  return { connect, disconnect, execute, handle };
}

export const { handle: integrationMessage } = createRuntime({
  directory: join(homedir(), ".tansy", "integrations"),
  secrets: keychain,
  transport: fetch,
});
