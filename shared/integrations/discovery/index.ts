import { packageDocs, type Reference } from "./package-docs";
import { compileCatalog } from "../catalog";
import { record } from "../catalog/validate";
import type { Draft } from "../contracts";

export function discoveryCommand(text: string) {
  if (/^\/connect$/i.test(text.trim())) return "";
  const match = /^(?:\/connect|connect(?: to)?)\s+(\S+)$/i.exec(text.trim());
  if (!match) return;
  const address = match[1]!;
  if (/^https:\/\//i.test(address)) return address;
  if (/^[\w.-]+\.[a-z]{2,}(?:\/\S*)?$/i.test(address))
    return "https://" + address;
  // A product name alone cannot establish a trusted API origin.
  return text.trim().startsWith("/connect ") ? "" : undefined;
}

function publicUrl(raw: string, base?: string) {
  const url = new URL(raw, base);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  )
    throw Error(
      "Use a public HTTPS documentation URL without credentials, query or fragment.",
    );
  return url.href;
}
async function load(url: string, transport: typeof fetch) {
  const response = await transport(url, {
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok || !response.body)
    throw Error(
      "Could not load public documentation (HTTP " + response.status + ").",
    );
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let text = "",
    size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 1000000) {
      await reader.cancel();
      throw Error("Documentation exceeds 1 MB.");
    }
    text += decoder.decode(value, { stream: true });
  }
  return (text + decoder.decode()).trim();
}

export type DocumentSource = { url: string; text: string; protocol?: string };
export type DiscoveryResult = {
  source: DocumentSource;
  links: string[];
  draft?: Draft;
  references?: Reference[];
};

export function looksLikeJson(text: string) {
  return text.startsWith("{") || /^\[\s*(?:\{|\[|")/.test(text);
}

function extract(text: string, url: string) {
  const links = new Set<string>();
  function link(href: string) {
    if (links.size >= 80 || href.startsWith("#")) return;
    try {
      const address = publicUrl(href, url);
      if (address !== url) links.add(address);
    } catch {
      /* Ignore invalid links. No discovered address is fetched without selection. */
    }
  }
  // Never insert downloaded HTML into a browser document.
  if (text.startsWith("<")) {
    text = text.replace(
      /<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi,
      " ",
    );
    for (const m of text.matchAll(
      /<(?:a|link)\b[^>]*?\shref\s*=\s*["']([^"']+)["']/gi,
    )) {
      if (
        /docs?|developer|api|openapi|swagger|reference|mcp|llms|\.json|\.md/i.test(
          m[1]!,
        )
      )
        link(m[1]!);
    }
    text = text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  }
  const strings: string[] = [];
  let data: unknown;
  if (looksLikeJson(text)) {
    data = JSON.parse(text, (_, value) => {
      if (typeof value === "string") {
        if (
          /^https:\/\/\S+$/.test(value) &&
          /docs?|openapi|swagger|reference|\.json|\.md/i.test(value)
        )
          link(value);
        if (value.includes("](")) strings.push(value);
      }
      return value;
    });
  } else strings.push(text);
  for (const content of strings)
    for (const m of content.matchAll(/\[[^\]\n]*\]\(([^\s)]+)\)/g)) link(m[1]!);
  return { links: [...links], data, text };
}

export async function discover(
  raw: string,
  transport = fetch,
): Promise<DiscoveryResult> {
  const url = publicUrl(raw);
  const root = new URL(url).pathname === "/";
  let body = "";
  try {
    body = await load(url, transport);
  } catch (error) {
    if (
      !root ||
      !(error instanceof Error && error.message.includes("HTTP 404"))
    )
      throw error;
  }
  const { links, data, text } = extract(body, url);
  const source = { url, text };
  if (
    record(data) &&
    (data.openapi || (Array.isArray(data.operations) && data.origin))
  ) {
    return {
      source,
      links,
      draft: await compileCatalog({
        format: data.openapi ? "openapi" : "catalog",
        text,
      }),
    };
  }
  if (!data && text) {
    const draft = await compileCatalog({ format: "markdown", text });
    if (draft.candidate.operations?.length && !draft.issues.length)
      return { source, links, draft };
  }
  if (root) {
    for (const path of ["/openapi.json", "/llms.txt"]) {
      try {
        const result = await discover(new URL(path, url).href, transport);
        if (result.draft) return result;
        if (result.source.text) links.push(result.source.url);
      } catch {
        /* Optional well-known files may not exist. */
      }
    }
  }
  if (root && !links.length) {
    const references = await packageDocs(url, body, (addr) =>
      load(addr, transport),
    ).catch(() => []);
    if (references.length) return { source, links, references };
  }
  if (!text && !links.length)
    throw Error(
      "No documentation found. Enter a direct public API documentation URL.",
    );
  return { source, links: [...new Set(links)] };
}
