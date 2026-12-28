export type Schema = Record<string, unknown>; // supported JSON Schema subset

// One documented HTTP call. Apps refer to it by id.
export type Operation = {
  id: string;
  title?: string; // the service's own name for the call, from its API description
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  effect: "read" | "write";
  input: Schema;
  output: Schema;
};

// A request header the site's own page sends to sign in. Tansy reads its value
// in that page when it calls: from where the site keeps it, or else the value
// the site sent last. The value never leaves the page.
export type SessionHeader = {
  name: string;
  prefix?: string; // e.g. "Bearer "
  from?: {
    store: "local" | "session" | "cookie" | "meta";
    key: string;
    path?: string[]; // inside a JSON value
  };
};

// How a web app signs in to its own API, as Tansy observed it in the page.
export type Session = {
  site: string; // origin of the web app; calls run in its open tab
  cookies: boolean;
  headers: SessionHeader[];
};

// The sign-in a service publishes for its API (OAuth 2.1 with PKCE). Tansy
// reads these addresses from the service's own metadata, never from a model.
export type OAuth = {
  authorize: string; // where the user signs in, in a browser tab
  token: string; // where the connector exchanges and renews the access
  register: string; // where the connector registers itself as a client
  scopes: string[];
  resource?: string;
};

// Where requests go and how they authenticate. A token or a sign-in lives with
// the local connector, which pins this record next to it. A session lives in
// the browser.
export type Service = {
  id: string;
  origin: string;
  auth: "bearer" | "none" | "session" | "oauth";
  headers?: Record<string, string>; // reviewed non-secret constants only
  session?: Session;
  oauth?: OAuth;
};

// A connected service and its action library. Every app shares the library and
// declares the actions it uses as "api:<integration>:<operation>" capabilities.
export type Integration = Service & {
  docs?: string; // public index to look up further actions
  // The app opened from a link whose sign-in the extension uses for this
  // service, without the local connector. See shared/linked.ts.
  app?: string;
  notes?: string; // what that app says about building with the service
  operations: Record<string, Operation>;
};

export type CallInput = {
  path?: Record<string, string>;
  query?: Record<string, string>;
  body?: unknown;
};

export type Ask = (prompt: string, system: string) => Promise<string>;
