import type { App, Shell } from "./app";

// Between the panel of a business's app and the worker. The panel never sees a
// token. `to` keeps these apart from Tansy's own messages.
export type Request =
  | { type: "open" }
  | { type: "signedIn" } // the ids of the services that are
  | { type: "signIn"; service: string }
  | { type: "signOut"; service?: string } // every one, and the app's data
  | { type: "accounts"; service: string }
  | { type: "choose"; service: string; value: string }
  | { type: "rpc"; method: unknown; params: unknown }
  | TansyRequest;

// The light build of Tansy (store/) only opens apps from links. It asks Chrome
// for the sites of each one, and has no library to copy an app to.
declare const __LIGHT__: boolean;
export const light = typeof __LIGHT__ !== "undefined" && __LIGHT__;

// What the menu offers when the app runs inside Tansy.
export type TansyRequest =
  | { type: "approve"; at: number }
  | { type: "agree"; rev?: string }
  | { type: "copy"; windowId: number }
  // What else the app offers. `first` asks for it once, after the first sign-in.
  | { type: "ideas"; windowId: number; first?: boolean }
  | { type: "leave"; windowId: number }
  | { type: "remove" }
  // Asks the site for a newer version, and whether tabs the app opened are left.
  | { type: "check" }
  | { type: "working" };
export const to = "brand";

export type Reply =
  { ok: true; result?: unknown } | { ok: false; error: string };

// The answer to "open". With `update`, a newer version wants more access than
// the person agreed to, and `adds` says what.
export type Opened = {
  rev?: string; // the stored version this is
  shell: Shell;
  app: App;
  update?: { at: number; adds: string; hosts?: string[] };
  // It has no sign-in, and the person has not agreed to what it can do.
  ask?: true;
  ideas?: true;
  // Only from the light build: the sites Chrome has to allow, and whether there
  // are more apps to go to.
  hosts?: string[];
  others?: boolean;
};

// The site turned the app off. It has a name only where it was added before.
export type Off = {
  off: true;
  rev?: string;
  shell?: Pick<Shell, "name" | "theme" | "icon">;
};

// Sent to every open panel when a sign-in or a chosen account changes. `app`
// names the one it is about when several are installed. Without `service` it is
// about all of them.
export type Session = {
  type: "session";
  app?: string;
  service?: string;
  signedIn: boolean;
  reason?: string;
  account?: "changed" | "missing";
};
