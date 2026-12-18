// Read public package documentation as inert text. Never install or execute a package.
import { record } from "../catalog/validate";

export type Reference = { url: string; packageName: string; protocol: string };
export async function packageDocs(
  home: string,
  html: string,
  read: (url: string) => Promise<string>,
): Promise<Reference[]> {
  const match =
    /\bhref=["']https:\/\/(?:www\.)?npmjs\.com\/package\/((?:@[\w-]+\/)?[\w.-]+)\/?["']/i.exec(
      html,
    );
  if (!match) return [];
  const name = match[1]!;
  const meta = JSON.parse(
    await read(
      "https://registry.npmjs.org/" + name.replace("/", "%2f") + "/latest",
    ),
  );
  if (
    meta.name !== name ||
    typeof meta.version !== "string" ||
    !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(meta.version) ||
    !record(meta.bin)
  )
    return [];
  const [bin, file] = Object.entries(meta.bin)[0] ?? [];
  const safe = (s: unknown): s is string =>
    typeof s === "string" && /^[\w./-]+$/.test(s) && !s.includes("..");
  if (!bin || !safe(file) || !file.endsWith(".js")) return [];
  const id = name + "@" + meta.version;
  const cdn = "https://cdn.jsdelivr.net/npm/" + id + "/";
  const [listing, entry] = await Promise.all([
    read("https://data.jsdelivr.com/v1/package/npm/" + id + "/flat"),
    read(cdn + file),
  ]);
  const files: unknown = JSON.parse(listing).files;
  if (!Array.isArray(files)) return [];
  const docs = files
    .filter((f) => f && safe(f.name) && /\.md$/i.test(f.name) && f.size < 80000)
    .slice(0, 8);
  const examples = (
    await Promise.all(
      docs.map((f) => read(cdn + f.name.replace(/^\//, "")).catch(() => "")),
    )
  ).join("\n");
  const host = new URL(home).hostname.replace(/^www\./, "");
  const origins = new Set<string>();
  for (const m of entry.matchAll(/["'`](https:\/\/[\w.-]+)["'`]/g)) {
    if (origins.size >= 8) break;
    const target = new URL(m[1]!);
    if (target.hostname === host || target.hostname.endsWith("." + host))
      origins.add(target.origin);
  }
  const protocol: string[] = [];
  if (/authorization\s*:\s*["'`]Bearer /i.test(entry))
    protocol.push("Authentication: Bearer");
  let remainingHeaders = 16;
  for (const m of entry.matchAll(
    /["'](x-[\w-]+-(?:version|contract))["']\s*:\s*([A-Z_][A-Z0-9_]*)\b/gi,
  )) {
    if (!remainingHeaders--) break;
    const value = new RegExp(
      "\\b" + m[2] + "\\s*=\\s*[\"']([\\w.-]{1,80})[\"']",
    ).exec(entry)?.[1];
    if (value) protocol.push(m[1] + ": " + value);
  }
  const refs = new Map<string, Reference>();
  let remainingTemplates = 32;
  const lines = examples
    .split("\n")
    .filter((line) => line.trim().startsWith(bin))
    .slice(0, 500);
  // Match documented CLI examples to request templates instead of guessing routes.
  for (const m of entry.matchAll(
    /fetch\(\s*`\$\{[\w.]+\}(\/(?:[\w-]+\/)+)\$\{[^}]+\}(?:\?|`)/g,
  )) {
    if (!remainingTemplates--) break;
    const prefix = m[1]!;
    for (const line of lines) {
      const [command, group, resource, ...rest] = line.trim().split(/\s+/);
      if (
        command !== bin ||
        !group ||
        !resource ||
        rest.length ||
        !prefix.endsWith("/" + group + "/") ||
        !/^\w[\w-]*$/.test(resource)
      )
        continue;
      for (const origin of origins) {
        const url = origin + prefix + resource;
        refs.set(url, {
          url,
          packageName: id,
          protocol: [...new Set(protocol)].join("\n"),
        });
        if (refs.size === 6) return [...refs.values()];
      }
    }
  }
  return [...refs.values()];
}
