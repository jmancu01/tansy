import type { OAuth } from "./types";
import { record } from "./validate";

// The sign-in an API publishes for itself. An API names its authorization
// server (RFC 9728), and that server describes its endpoints (RFC 8414). Tansy
// follows only these well-known addresses, so no model chooses where the user
// signs in or where the connector sends a code.

async function json(url: string, transport: typeof fetch) {
  try {
    const response = await transport(url, {
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(12000),
    });
    const text = response.ok ? await response.text() : "";
    const data: unknown = text.length < 200000 ? JSON.parse(text) : undefined;
    return record(data) ? data : undefined;
  } catch {
    return;
  }
}

const https = (value: unknown): value is string =>
  typeof value === "string" &&
  URL.canParse(value) &&
  new URL(value).protocol === "https:";

export async function discoverOAuth(
  origin: string,
  transport: typeof fetch = fetch,
): Promise<OAuth> {
  const missing = (reason: string) =>
    Error(`Tansy cannot sign in to ${origin} with OAuth: ${reason}`);
  const known = "/.well-known/oauth-authorization-server";
  const resource = await json(
    origin + "/.well-known/oauth-protected-resource",
    transport,
  );
  const named = Array.isArray(resource?.authorization_servers)
    ? resource.authorization_servers[0]
    : undefined;
  if (resource && !https(named))
    throw missing("its metadata names no authorization server.");
  const issuer = new URL(https(named) ? named : origin);
  const path = issuer.pathname.replace(/\/$/, "");
  // The path of an issuer goes after the well-known part. Some servers also
  // answer with it in front.
  let server: Record<string, unknown> | undefined;
  for (const url of new Set([
    issuer.origin + known + path,
    issuer.origin + path + known,
    issuer.origin + path + "/.well-known/openid-configuration",
  ])) {
    server = await json(url, transport);
    if (server) break;
  }
  if (!server)
    throw missing(
      "it publishes no sign-in at /.well-known/oauth-protected-resource or /.well-known/oauth-authorization-server.",
    );
  const { authorization_endpoint, token_endpoint, registration_endpoint } =
    server;
  if (
    String(server.issuer).replace(/\/$/, "") !== issuer.origin + path ||
    !https(authorization_endpoint) ||
    !https(token_endpoint)
  )
    throw missing("its sign-in metadata is incomplete.");
  if (
    !Array.isArray(server.code_challenge_methods_supported) ||
    !server.code_challenge_methods_supported.includes("S256")
  )
    throw missing("its sign-in does not support PKCE.");
  if (!https(registration_endpoint))
    throw missing(
      "its sign-in needs an app registered by hand, which Tansy does not support yet.",
    );
  const scopes = resource?.scopes_supported;
  return {
    authorize: authorization_endpoint,
    token: token_endpoint,
    register: registration_endpoint,
    scopes: Array.isArray(scopes)
      ? scopes
          .filter(
            (scope): scope is string =>
              typeof scope === "string" && /^[\w.:/-]{1,80}$/.test(scope),
          )
          .slice(0, 20)
      : [],
    // The access is asked for this API when the API names itself.
    ...(https(resource?.resource) &&
    new URL(resource.resource).origin === origin
      ? { resource: resource.resource }
      : {}),
  };
}
