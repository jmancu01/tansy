// Between the side panel and the worker. The panel never sees a token.
export type Request =
  | { type: "signedIn" }
  | { type: "signIn" }
  | { type: "signOut" }
  | { type: "accounts" }
  | { type: "choose"; value: string }
  | { type: "rpc"; method: unknown; params: unknown };

export type Reply =
  { ok: true; result?: unknown } | { ok: false; error: string };

// Sent to every open panel when the sign-in or the chosen account changes.
export type Session = {
  type: "session";
  signedIn: boolean;
  reason?: string;
  account?: "changed" | "missing";
};
