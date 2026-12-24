import type { App, Shell } from "./app";

// Between the panel of a business's app and the worker. The panel never sees a
// token. `to` keeps these apart from Tansy's own messages.
export type Request =
  | { type: "open" }
  | { type: "signedIn" }
  | { type: "signIn" }
  | { type: "signOut" }
  | { type: "accounts" }
  | { type: "choose"; value: string }
  | { type: "rpc"; method: unknown; params: unknown }
  | TansyRequest;

// The light build of Tansy (store/) only opens apps from links. It asks Chrome
// for the sites of each one, and has no library to copy an app to.
declare const __LIGHT__: boolean;
export const light = typeof __LIGHT__ !== "undefined" && __LIGHT__;

// What the menu offers when the app runs inside Tansy.
export type TansyRequest =
  | { type: "approve"; at: number }
  | { type: "copy"; windowId: number }
  | { type: "leave"; windowId: number }
  | { type: "remove" };
export const to = "brand";

export type Reply =
  { ok: true; result?: unknown } | { ok: false; error: string };

// The answer to "open". With `update`, a newer version wants more access than
// the person agreed to, and `adds` says what.
export type Opened = {
  shell: Shell;
  app: App;
  update?: { at: number; adds: string; hosts?: string[] };
  // Only from the light build: the sites Chrome has to allow, and whether there
  // are more apps to go to.
  hosts?: string[];
  others?: boolean;
};

// Sent to every open panel when the sign-in or the chosen account changes.
// `app` names the one it is about when several are installed.
export type Session = {
  type: "session";
  app?: string;
  signedIn: boolean;
  reason?: string;
  account?: "changed" | "missing";
};
