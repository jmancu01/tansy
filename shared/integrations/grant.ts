import { fail } from "./execute";
import type { OAuth } from "./types";

// The steps of an OAuth sign-in (OAuth 2.1 with PKCE) that are the same for
// the local connector and a branded extension. Each one shows the page and
// receives the code in its own way.

export type Grant = {
  access: string;
  refresh?: string;
  expires?: number; // epoch milliseconds
  client: string;
};

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const random = (bytes: number) =>
  base64url(crypto.getRandomValues(new Uint8Array(bytes)));
const token = (value: unknown): value is string =>
  typeof value === "string" && /^[\x21-\x7e]{1,8192}$/.test(value);

// The service answered and said no. The status tells a refusal from a limit.
export class Refused extends Error {
  constructor(
    code: string,
    public status: number,
  ) {
    super(code);
  }
}

async function post(
  transport: typeof fetch,
  url: string,
  body: Record<string, unknown> | URLSearchParams,
  refused = "PROVIDER_FAILURE",
) {
  let response: Response;
  try {
    response = await transport(url, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type":
          body instanceof URLSearchParams
            ? "application/x-www-form-urlencoded"
            : "application/json",
      },
      body:
        body instanceof URLSearchParams
          ? body.toString()
          : JSON.stringify(body),
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    throw fail("OFFLINE");
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw response.status < 500
      ? new Refused(refused, response.status)
      : fail("PROVIDER_FAILURE");
  }
  try {
    return (await response.json()) as Record<string, unknown>;
  } catch {
    throw fail("PROVIDER_FAILURE");
  }
}

function grant(
  data: Record<string, unknown>,
  client: string,
  previous?: Grant,
): Grant {
  const { access_token, refresh_token, expires_in } = data;
  if (!token(access_token)) throw fail("PROVIDER_FAILURE");
  const refresh = token(refresh_token) ? refresh_token : previous?.refresh;
  return {
    access: access_token,
    ...(refresh ? { refresh } : {}),
    ...(typeof expires_in === "number" && expires_in > 0
      ? { expires: Date.now() + expires_in * 1000 }
      : {}),
    client,
  };
}

// Whether the access can be sent. `stale` is one the service has refused.
export const fresh = ({ access, expires }: Grant, stale?: string) =>
  access !== stale && (expires === undefined || expires - 60000 > Date.now());

// `name` is what the service shows the user when it asks for their approval.
export async function register(
  oauth: OAuth,
  name: string,
  redirect: string,
  transport: typeof fetch,
): Promise<string> {
  const { client_id } = await post(transport, oauth.register, {
    client_name: name,
    redirect_uris: [redirect],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  });
  if (!token(client_id)) throw fail("PROVIDER_FAILURE");
  return client_id;
}

// The page to show the user, and the secrets that tie its answer to this request.
export async function authorization(
  oauth: OAuth,
  client: string,
  redirect: string,
) {
  const verifier = random(32);
  const state = random(24);
  const challenge = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  const url = new URL(oauth.authorize);
  for (const [key, value] of Object.entries({
    response_type: "code",
    client_id: client,
    redirect_uri: redirect,
    code_challenge: base64url(new Uint8Array(challenge)),
    code_challenge_method: "S256",
    state,
    ...(oauth.scopes.length ? { scope: oauth.scopes.join(" ") } : {}),
    ...(oauth.resource ? { resource: oauth.resource } : {}),
  }))
    url.searchParams.set(key, value);
  return { url: url.href, state, verifier };
}

export async function exchange(
  oauth: OAuth,
  received: {
    client: string;
    redirect: string;
    code: string;
    verifier: string;
  },
  transport: typeof fetch,
): Promise<Grant> {
  const { client, redirect, code, verifier } = received;
  return grant(
    await post(
      transport,
      oauth.token,
      new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirect,
        client_id: client,
        code_verifier: verifier,
        ...(oauth.resource ? { resource: oauth.resource } : {}),
      }),
      "ACCESS_DENIED",
    ),
    client,
  );
}

// A refused renewal means the user has to sign in again.
export async function renew(
  oauth: OAuth,
  current: Grant,
  transport: typeof fetch,
): Promise<Grant> {
  if (!current.refresh) throw fail("AUTH_EXPIRED");
  return grant(
    await post(
      transport,
      oauth.token,
      new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: current.refresh,
        client_id: current.client,
        ...(oauth.resource ? { resource: oauth.resource } : {}),
      }),
      "AUTH_EXPIRED",
    ),
    current.client,
    current,
  );
}
