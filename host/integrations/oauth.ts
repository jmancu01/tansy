import { createServer } from "node:http";
import { fail } from "../../shared/integrations/execute";
import {
  authorization,
  exchange,
  register,
  type Grant,
} from "../../shared/integrations/grant";
import type { OAuth } from "../../shared/integrations/types";

// A user signs in to a service in their browser, and the connector receives
// the access as a native app does (RFC 8252): a one-time code arrives on a
// loopback address that only this process listens on, and PKCE ties it to this
// request. Neither the extension nor a model handles the code or the tokens.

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
    const client = await register(oauth, "Tansy", redirect, transport);
    const { url, state, verifier } = await authorization(
      oauth,
      client,
      redirect,
    );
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
      open(url);
    });
    return await exchange(
      oauth,
      { client, redirect, code, verifier },
      transport,
    );
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
