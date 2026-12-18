import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Integration, Operation } from "../../shared/integrations/types";

const entry = {
  type: "object",
  properties: { name: { type: "string" }, website: { type: "string" } },
  required: ["name", "website"],
  additionalProperties: false,
};

// A fictional directory API. Nothing here reaches a real provider.
export const list: Operation = {
  id: "get.entries",
  method: "GET",
  path: "/entries",
  effect: "read",
  input: { type: "object", properties: {}, additionalProperties: false },
  output: { type: "array", items: entry },
};
export const create: Operation = {
  id: "post.entries",
  method: "POST",
  path: "/entries",
  effect: "write",
  input: {
    type: "object",
    properties: { body: entry },
    required: ["body"],
    additionalProperties: false,
  },
  output: entry,
};
export const read: Operation = {
  id: "get.entries.id",
  method: "GET",
  path: "/entries/{id}",
  effect: "read",
  input: {
    type: "object",
    properties: {
      path: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      },
      query: {
        type: "object",
        properties: { q: { type: "string" } },
        additionalProperties: false,
      },
    },
    required: ["path"],
    additionalProperties: false,
  },
  output: { type: "object" },
};

export const directory: Integration = {
  id: "directory",
  origin: "https://directory.example",
  auth: "bearer",
  headers: { "x-directory-version": "2024-01-01" },
  operations: {},
};

// A fictional service that publishes an OAuth sign-in, and the browser of a
// user who approves it. Every access and renewal it hands out is numbered.
export const oauth = {
  authorize: "https://login.example/authorize",
  token: "https://login.example/token",
  register: "https://login.example/register",
  scopes: ["openid", "email"],
  resource: "https://directory.example/mcp",
};
export function provider() {
  const state = { issued: 0, renewals: 0, challenge: "", revoked: "" };
  const respond = async (url: URL | RequestInfo, init: RequestInit = {}) => {
    const form = new URLSearchParams(String(init.body));
    switch (String(url)) {
      case oauth.register: {
        const asked = JSON.parse(String(init.body));
        assert.match(
          asked.redirect_uris[0],
          /^http:\/\/127\.0\.0\.1:\d+\/callback$/,
        );
        assert.equal(asked.token_endpoint_auth_method, "none");
        return Response.json({ client_id: "client-1" });
      }
      case oauth.token: {
        const valid =
          form.get("grant_type") === "authorization_code"
            ? form.get("code") === "code-1" &&
              createHash("sha256")
                .update(form.get("code_verifier")!)
                .digest("base64url") === state.challenge
            : form.get("refresh_token") === "refresh-" + state.issued;
        if (!valid || form.get("client_id") !== "client-1")
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        if (form.get("grant_type") === "refresh_token") state.renewals++;
        state.issued++;
        return Response.json({
          access_token: "access-" + state.issued,
          refresh_token: "refresh-" + state.issued,
          expires_in: 3600,
        });
      }
      default: {
        const sent = new Headers(init.headers).get("authorization");
        return sent === "Bearer access-" + state.issued &&
          sent !== state.revoked
          ? Response.json([])
          : new Response(null, { status: 401 });
      }
    }
  };
  // The user's browser: it follows the sign-in page back to the connector.
  const browser =
    (approve = true) =>
    ({ url }: { url: string }) => {
      const page = new URL(url);
      const asked = Object.fromEntries(page.searchParams);
      assert.equal(page.origin + page.pathname, oauth.authorize);
      assert.deepEqual(
        [asked.response_type, asked.client_id, asked.code_challenge_method],
        ["code", "client-1", "S256"],
      );
      assert.deepEqual(
        [asked.scope, asked.resource],
        ["openid email", oauth.resource],
      );
      state.challenge = asked.code_challenge!;
      const back = (state: string) =>
        fetch(
          `${asked.redirect_uri}?state=${state}&${approve ? "code=code-1" : "error=access_denied"}`,
        );
      void back("forged").then(async (response) => {
        assert.equal(response.status, 404);
        assert.match(await (await back(asked.state!)).text(), /close this tab/);
      });
    };
  return { state, respond, browser };
}
