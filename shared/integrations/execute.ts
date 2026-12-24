import { destination, valid } from "./request";
import type { CallInput, Service } from "./types";
import { checkOperation, record } from "./validate";

// One call to a service that Tansy authenticates itself. The local connector
// and a branded extension share it, so it uses no Node or extension API.
// Every failure is a short code, which carries nothing the service answered.

export const fail = (code: string) => new Error(code);
export function deny(code = "ACCESS_DENIED"): never {
  throw fail(code);
}
export const code = (error: unknown, fallback: string) =>
  error instanceof Error && /^[A-Z_]+$/.test(error.message)
    ? error.message
    : fallback;

export async function json(response: Response, limit = 800000) {
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  const reader = response.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new Error();
    }
    text += decoder.decode(value, { stream: true });
  }
  // A successful call may answer with no content.
  return size ? JSON.parse(text + decoder.decode()) : null;
}

// Failures that happen before a connection exists, so nothing was sent.
const unsent = ["ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "ECONNREFUSED"];

type Access = {
  transport: typeof fetch;
  // The token to send. `stale` is one the service has just refused.
  access: (stale?: string) => Promise<string>;
  // Throws when the service was disconnected while the call was prepared.
  live: () => unknown;
};

export async function execute(
  { origin, auth, headers: fixed, oauth }: Service,
  operation: unknown,
  input: unknown,
  { transport, access, live }: Access,
): Promise<unknown> {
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
  let token = auth === "none" ? undefined : await access();
  const failure =
    operation.effect === "write" ? "WRITE_UNKNOWN" : "PROVIDER_FAILURE";
  let response: Response;
  for (let attempt = 0; ; attempt++) {
    if (token) headers.set("Authorization", "Bearer " + token);
    await live();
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
      if (record(cause) && unsent.includes(String(cause.code))) deny("OFFLINE");
      deny(failure);
    }
    // The service refused the access before doing anything. Renew it once.
    if (response.status !== 401 || !oauth || attempt) break;
    await response.body?.cancel().catch(() => {});
    token = await access(token);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 401) deny("AUTH_EXPIRED");
    if (response.status === 403) deny();
    // A browser hides the status of a redirect, and some follow a finished write.
    deny(
      response.status >= 500 || response.type === "opaqueredirect"
        ? failure
        : "PROVIDER_FAILURE",
    );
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
