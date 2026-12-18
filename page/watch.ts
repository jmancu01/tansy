import type { Session, SessionHeader } from "../shared/integrations/types";

// Runs in the page's own world, on a site the user scans or connects through
// their browser session. It notes how the page calls its API and repeats such a
// call on request. Header values stay in the page: a report carries names and
// shapes, and a call returns only the response.

export type Route = {
  method: string;
  path: string;
  query: string[];
  count: number;
  status?: number;
  input?: string;
  output?: string;
};
export type OriginReport = {
  origin: string;
  requests: number;
  cookies: boolean;
  headers: SessionHeader[];
  constants: Record<string, string>;
  varying: string[];
  routes: Route[];
};
export type ScanReport = { site: string; origins: OriginReport[] };
export type SiteRequest = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  session: Session;
};
export type SiteResponse =
  | { status: number; text: string }
  | { failure: "AUTH_EXPIRED" | "NETWORK" | "UNSAFE" };
export type Watch = {
  start: () => void;
  report: () => ScanReport;
  request: (call: SiteRequest) => Promise<SiteResponse>;
};

type Seen = {
  method: string;
  url: URL;
  headers: Record<string, string>;
  cookies: boolean;
  input?: string;
  status?: number;
  output?: string;
};

export const watchKey = Symbol.for("tansy.watch");

// Headers a browser or a tracing library sets per request. They say nothing
// about how to call the API.
const ignored =
  /^(?:accept(?:-.*)?|content-.*|cache-control|pragma|if-.*|range|priority|sentry-trace|baggage|traceparent|tracestate|x-request-id|x-correlation-id|x-datadog-.*|x-b3-.*|next-.*|rsc)$/i;
const signsIn =
  /authorization|password|cookie|api[_-]?key|private[_-]?key|token|secret|csrf|xsrf|session|^x-auth/i;
const scheme = /^(?:Bearer|Token|JWT|Basic) (?=\S)/i;
const constant = /^[\w.:/ -]{1,120}$/;
const idLike =
  /^(?:\d+|[0-9a-f]{8}-[0-9a-f-]{27,}|[0-9a-f]{16,}|(?=.*\d)[\w-]{20,})$/i;

// The structure of a JSON value: key names and types, never values.
function shape(value: unknown, depth = 0): string {
  if (value === null) return "null";
  if (Array.isArray(value))
    return value.length ? `[${shape(value[0], depth + 1)}]` : "[]";
  if (typeof value !== "object") return typeof value;
  if (depth >= 4) return "{…}";
  const keys = Object.keys(value);
  return (
    "{" +
    keys
      .slice(0, 30)
      .map(
        (key) =>
          key.slice(0, 40) +
          ":" +
          shape((value as Record<string, unknown>)[key], depth + 1),
      )
      .join(",") +
    (keys.length > 30 ? ",…" : "") +
    "}"
  );
}
function shapeOf(text: unknown) {
  if (typeof text !== "string" || !text || text.length > 2_000_000) return;
  try {
    return shape(JSON.parse(text));
  } catch {
    return;
  }
}

const cookies = () =>
  document.cookie
    .split("; ")
    .filter(Boolean)
    .map((pair) => {
      const at = pair.indexOf("=");
      let value = pair.slice(at + 1);
      try {
        value = decodeURIComponent(value);
      } catch {
        /* Keep the raw value. */
      }
      return [pair.slice(0, at), value] as const;
    });

function find(value: unknown, secret: string, path: string[]): string[] | void {
  if (value === secret) return path;
  if (path.length >= 8 || !value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    const hit = find(child, secret, [...path, key]);
    if (hit) return hit;
  }
}
// Where a stored text holds the secret: itself, or a path inside its JSON.
function inside(raw: string, secret: string) {
  if (raw === secret) return [];
  if (!raw.includes(secret)) return;
  try {
    return find(JSON.parse(raw), secret, []) || undefined;
  } catch {
    return;
  }
}

// Where the page keeps a value it sends, so a later call reads a fresh one.
function locate(secret: string): SessionHeader["from"] {
  const at = (
    store: "local" | "session" | "cookie",
    key: string,
    raw: string,
  ) => {
    const path = inside(raw, secret);
    return path && { store, key, ...(path.length ? { path } : {}) };
  };
  try {
    for (const [store, area] of [
      ["local", localStorage],
      ["session", sessionStorage],
    ] as const)
      for (let i = 0; i < area.length; i++) {
        const key = area.key(i)!;
        const hit = at(store, key, area.getItem(key) ?? "");
        if (hit) return hit;
      }
  } catch {
    /* Storage is closed to this page. */
  }
  for (const [name, value] of cookies()) {
    const hit = at("cookie", name, value);
    if (hit) return hit;
  }
  for (const meta of document.querySelectorAll<HTMLMetaElement>("meta[name]"))
    if (meta.content === secret) return { store: "meta", key: meta.name };
}

function read(from: NonNullable<SessionHeader["from"]>) {
  let raw: string | null | undefined;
  if (from.store === "local") raw = localStorage.getItem(from.key);
  else if (from.store === "session") raw = sessionStorage.getItem(from.key);
  else if (from.store === "cookie")
    raw = cookies().find(([name]) => name === from.key)?.[1];
  else
    raw = [...document.querySelectorAll<HTMLMetaElement>("meta[name]")].find(
      (meta) => meta.name === from.key,
    )?.content;
  if (raw == null || !from.path) return raw ?? undefined;
  let value: unknown = JSON.parse(raw);
  for (const part of from.path)
    value = (value as Record<string, unknown> | null)?.[part];
  return typeof value === "string" ? value : undefined;
}

function describe(origin: string, list: Seen[]): OriginReport {
  const headers: SessionHeader[] = [];
  const constants: Record<string, string> = {};
  const varying: string[] = [];
  for (const name of new Set(
    list.flatMap((seen) => Object.keys(seen.headers)),
  )) {
    if (ignored.test(name)) continue;
    const values = list.flatMap((seen) =>
      name in seen.headers ? [seen.headers[name]!] : [],
    );
    const last = values.at(-1)!;
    const prefix = scheme.exec(last)?.[0];
    const secret = last.slice(prefix?.length ?? 0);
    const from = secret.length >= 8 ? locate(secret) : undefined;
    if (from || signsIn.test(name))
      headers.push({
        name,
        ...(prefix ? { prefix } : {}),
        ...(from ? { from } : {}),
      });
    else if (new Set(values).size === 1 && constant.test(last))
      constants[name] = last;
    else varying.push(name);
  }
  const routes = new Map<string, Route>();
  for (const seen of list) {
    const path = seen.url.pathname
      .split("/")
      .map((part) => (idLike.test(part) ? "{id}" : part))
      .join("/");
    const key = seen.method + " " + path;
    const route = routes.get(key) ?? {
      method: seen.method,
      path,
      query: [],
      count: 0,
    };
    route.count++;
    for (const name of seen.url.searchParams.keys())
      if (!route.query.includes(name)) route.query.push(name);
    route.status = seen.status ?? route.status;
    route.input ??= seen.input;
    route.output ??= seen.output;
    routes.set(key, route);
  }
  return {
    origin,
    requests: list.length,
    cookies: list.some((seen) => seen.cookies),
    headers: headers.slice(0, 12),
    constants,
    varying,
    routes: [...routes.values()].slice(0, 40),
  };
}

export function install(): Watch {
  const scope = window as unknown as Record<symbol, Watch | undefined>;
  if (scope[watchKey]) return scope[watchKey];
  const nativeFetch = window.fetch;
  // The headers the page sent last to each origin, for values it keeps in memory.
  const latest = new Map<string, Record<string, string>>();
  let records: Seen[] | undefined;

  function note(
    method: string,
    url: URL,
    headers: Record<string, string>,
    cookies: boolean,
    body: unknown,
  ) {
    if (url.protocol !== "https:") return;
    if (latest.size < 50 || latest.has(url.origin))
      latest.set(url.origin, { ...latest.get(url.origin), ...headers });
    if (!records || records.length >= 400) return;
    const seen: Seen = { method, url, headers, cookies, input: shapeOf(body) };
    records.push(seen);
    return seen;
  }
  function finish(
    seen: Seen,
    status: number,
    type: string | null,
    text: () => string | Promise<string>,
  ) {
    seen.status = status;
    if (!records || !type?.includes("json")) return;
    try {
      // Copy the answer now, before the page starts to read it.
      Promise.resolve(text()).then(
        (body) => {
          seen.output = shapeOf(body);
        },
        () => {},
      );
    } catch {
      /* The answer cannot be read twice. */
    }
  }

  window.fetch = function (this: unknown, ...args: Parameters<typeof fetch>) {
    let seen: Seen | undefined;
    try {
      const [input, init] = args;
      // Read the fields. Copying a Request would consume its body.
      const request = input instanceof Request ? input : undefined;
      const headers: Record<string, string> = {};
      new Headers(init?.headers ?? request?.headers).forEach((value, name) => {
        headers[name] = value;
      });
      const url = new URL(request ? request.url : String(input), location.href);
      const credentials =
        init?.credentials ?? request?.credentials ?? "same-origin";
      seen = note(
        (init?.method ?? request?.method ?? "GET").toUpperCase(),
        url,
        headers,
        credentials === "include" ||
          (credentials === "same-origin" && url.origin === location.origin),
        init?.body,
      );
    } catch {
      /* The page's own call decides what happens. */
    }
    const result = nativeFetch.apply(this as typeof window, args);
    if (seen) {
      const entry = seen;
      result.then(
        (response) =>
          finish(
            entry,
            response.status,
            response.headers.get("content-type"),
            () => response.clone().text(),
          ),
        () => {},
      );
    }
    return result;
  };

  const proto = XMLHttpRequest.prototype;
  const { open, setRequestHeader, send } = proto;
  const calls = new WeakMap<
    XMLHttpRequest,
    { method: string; url: string; headers: Record<string, string> }
  >();
  proto.open = function (this: XMLHttpRequest, ...args: unknown[]) {
    calls.set(this, {
      method: String(args[0]).toUpperCase(),
      url: String(args[1]),
      headers: {},
    });
    return open.apply(this, args as Parameters<typeof open>);
  };
  proto.setRequestHeader = function (name, value) {
    const call = calls.get(this);
    if (call) call.headers[String(name).toLowerCase()] = String(value);
    return setRequestHeader.call(this, name, value);
  };
  proto.send = function (body) {
    try {
      const call = calls.get(this);
      const url = call && new URL(call.url, location.href);
      const seen =
        url &&
        note(
          call.method,
          url,
          call.headers,
          this.withCredentials || url.origin === location.origin,
          body,
        );
      if (seen)
        this.addEventListener("loadend", () =>
          finish(
            seen,
            this.status,
            this.getResponseHeader("content-type"),
            () =>
              this.responseType === "json"
                ? JSON.stringify(this.response)
                : this.responseType === "" || this.responseType === "text"
                  ? this.responseText
                  : "",
          ),
        );
    } catch {
      /* The page's own call decides what happens. */
    }
    return send.call(this, body);
  };

  const watch: Watch = {
    start() {
      records ??= [];
    },
    // What the page called since the last report.
    report() {
      const groups = new Map<string, Seen[]>();
      for (const seen of records ?? [])
        groups.set(seen.url.origin, [
          ...(groups.get(seen.url.origin) ?? []),
          seen,
        ]);
      records = [];
      return {
        site: location.origin,
        origins: [...groups]
          .map(([origin, list]) => describe(origin, list))
          .sort(
            (a, b) =>
              Number(b.cookies || b.headers.length > 0) -
                Number(a.cookies || a.headers.length > 0) ||
              b.requests - a.requests,
          )
          .slice(0, 12),
      };
    },
    // One call signed in the way the page signs its own.
    async request({ url, method, headers, body, session }) {
      const sent = new Headers(headers);
      const secrets: string[] = [];
      const seen = latest.get(new URL(url).origin) ?? {};
      for (const { name, prefix = "", from } of session.headers) {
        let value: string | undefined;
        try {
          const stored = from && read(from);
          if (stored) value = prefix + stored;
        } catch {
          /* Fall back to what the page sent last. */
        }
        value ??= seen[name.toLowerCase()];
        if (!value) return { failure: "AUTH_EXPIRED" };
        sent.set(name, value);
        secrets.push(
          value.startsWith(prefix) ? value.slice(prefix.length) : value,
        );
      }
      let response: Response;
      try {
        response = await nativeFetch(url, {
          method,
          headers: sent,
          body,
          credentials: session.cookies ? "include" : "omit",
          redirect: "error",
          signal: AbortSignal.timeout(30000),
        });
      } catch {
        return { failure: "NETWORK" };
      }
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        return { status: response.status, text: "" };
      }
      const text = await response.text();
      // An answer that is too large or repeats the sign-in stays in the page.
      if (
        text.length > 800000 ||
        secrets.some((secret) => secret.length >= 8 && text.includes(secret))
      )
        return { failure: "UNSAFE" };
      return { status: response.status, text };
    },
  };
  Object.defineProperty(scope, watchKey, { value: watch });
  return watch;
}
