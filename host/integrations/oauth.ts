import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { OAuth } from "../../shared/integrations/types";

// A user signs in to a service in their browser, and the connector receives
// the access as a native app does (RFC 8252): a one-time code arrives on a
// loopback address that only this process listens on, and PKCE ties it to this
// request. Neither the extension nor a model handles the code or the tokens.

export type Grant = {
  access: string;
  refresh?: string;
  expires?: number; // epoch milliseconds
  client: string;
};

const fail = (code: string) => new Error(code);
const random = (bytes: number) => randomBytes(bytes).toString("base64url");
const token = (value: unknown): value is string =>
  typeof value === "string" && /^[\x21-\x7e]{1,8192}$/.test(value);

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
    throw fail(response.status < 500 ? refused : "PROVIDER_FAILURE");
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

const page = (text: string) =>
  `<!doctype html><meta charset="utf-8"><title>Tansy</title><body style="font:16px system-ui;margin:20vh auto;max-width:26em;text-align:center"><p>${text}</p>`;

// `open` shows the sign-in page to the user. The promise settles when the
// service sends them back, when the extension stops waiting, or after `wait`
// milliseconds.
export async function signIn(
  oauth: OAuth,
  transport: typeof fetch,
  open: (url: string) => void,
  { signal, wait = 300000 }: { signal?: AbortSignal; wait?: number } = {},
): Promise<Grant> {
  const server = createServer();
  await new Promise<void>((resolve, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  try {
    const { port } = server.address() as { port: number };
    const redirect = `http://127.0.0.1:${port}/callback`;
    const { client_id: client } = await post(transport, oauth.register, {
      client_name: "Tansy",
      redirect_uris: [redirect],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
    if (!token(client)) throw fail("PROVIDER_FAILURE");
    const verifier = random(32);
    const state = random(24);
    const url = new URL(oauth.authorize);
    for (const [key, value] of Object.entries({
      response_type: "code",
      client_id: client,
      redirect_uri: redirect,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      state,
      ...(oauth.scopes.length ? { scope: oauth.scopes.join(" ") } : {}),
      ...(oauth.resource ? { resource: oauth.resource } : {}),
    }))
      url.searchParams.set(key, value);
    const code = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(fail("SIGN_IN_TIMEOUT")), wait);
      const left = () => {
        clearTimeout(timer);
        reject(fail("SIGN_IN_TIMEOUT"));
      };
      if (signal?.aborted) return left();
      signal?.addEventListener("abort", left, { once: true });
      server.on("request", (request, response) => {
        const back = new URL(request.url ?? "/", redirect);
        // Only the browser that was sent to sign in knows the state.
        if (
          back.pathname !== "/callback" ||
          back.searchParams.get("state") !== state
        ) {
          response.writeHead(404).end();
          return;
        }
        clearTimeout(timer);
        const code = back.searchParams.get("code");
        response.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
        });
        response.end(
          page(
            code
              ? "Signed in. You can close this tab and go back to Tansy."
              : "The sign-in was not completed. You can close this tab.",
          ),
        );
        if (code) resolve(code);
        else reject(fail("ACCESS_DENIED"));
      });
      open(url.href);
    });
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
  } finally {
    server.close();
    server.closeAllConnections();
  }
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
