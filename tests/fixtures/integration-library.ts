import type { TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRuntime } from "../../host/integrations";
import type { Session } from "../../shared/integrations/types";
import type { SiteRequest, SiteResponse } from "../../page/watch";
import { directory } from "./integrations";

export const { operations: _, ...service } = directory;

// How a fictional web app signs in: one value from storage, one from memory.
export const signIn: Session = {
  site: "https://app.directory.example",
  cookies: true,
  headers: [
    {
      name: "authorization",
      prefix: "Bearer ",
      from: { store: "local", key: "auth", path: ["token"] },
    },
    { name: "x-csrf-token" },
  ],
};

// Chrome storage, the panel and the local connector, all in memory.
export function extension(
  t: TestContext,
  transport: typeof fetch = async () => Response.json([]),
) {
  const dir = mkdtempSync(join(tmpdir(), "tansy-library-"));
  const secrets = new Map<string, string>();
  const runtime = createRuntime({
    directory: dir,
    secrets: {
      put: async (ref, value) => void secrets.set(ref, value),
      get: async (ref) => secrets.get(ref)!,
      remove: async (ref) => void secrets.delete(ref),
    },
    transport,
  });
  const stored: Record<string, unknown> = {};
  const panel = {
    answer: undefined as unknown,
    asked: [] as Record<string, unknown>[],
  };
  // The open tabs of a site, and what its page answers to a signed-in call.
  const site = {
    tabs: [] as { id: number }[],
    origin: signIn.site,
    scripts: [] as string[],
    sent: [] as SiteRequest[],
    answer: { status: 200, text: "[]" } as SiteResponse,
  };
  // The tabs Tansy opens for a sign-in, and what the user does in each.
  const opened = {
    urls: [] as string[],
    closed: [] as number[],
    removed: new Set<(id: number) => void>(),
    visit: (_: { url: string }) => {},
  };
  const chrome = {
    tabs: {
      query: async () => site.tabs,
      create: async ({ url }: { url: string }) => {
        const id = opened.urls.push(url);
        setTimeout(() => opened.visit({ url }));
        return { id };
      },
      remove: async (id: number) => void opened.closed.push(id),
      onRemoved: {
        addListener: (fn: (id: number) => void) => opened.removed.add(fn),
        removeListener: (fn: (id: number) => void) => opened.removed.delete(fn),
      },
    },
    scripting: {
      getRegisteredContentScripts: async () =>
        site.scripts.map((id) => ({ id })),
      registerContentScripts: async (scripts: { id: string }[]) =>
        void site.scripts.push(...scripts.map((script) => script.id)),
      unregisterContentScripts: async ({ ids }: { ids: string[] }) => {
        site.scripts = site.scripts.filter((id) => !ids.includes(id));
      },
      executeScript: async (call: {
        files?: string[];
        args?: [string, SiteRequest];
      }) => {
        // Chrome names the document and its origin. The page answers the rest.
        if (!call.files && !call.args)
          return [{ documentId: "d1", result: site.origin }];
        if (call.args?.[0] !== "request") return [];
        site.sent.push(call.args[1]);
        return [{ result: site.answer }];
      },
    },
    storage: {
      local: {
        get: async (key: string) => structuredClone({ [key]: stored[key] }),
        set: async (items: object) =>
          void Object.assign(stored, structuredClone(items)),
      },
    },
    runtime: {
      sendMessage: async (message: { close?: string; input?: unknown }) => {
        if (message.close) return;
        panel.asked.push(message);
        if (panel.answer === undefined) throw new Error("No receiver");
        return panel.answer;
      },
      connectNative() {
        let listener: (event: object) => void;
        const left = new AbortController();
        return {
          onMessage: { addListener: (fn: typeof listener) => (listener = fn) },
          onDisconnect: { addListener() {} },
          disconnect: () => left.abort(),
          postMessage: (request: Record<string, unknown>) =>
            request.type === "integration" &&
            runtime.handle(request, listener, left.signal).then(
              (value) => listener({ type: "result", value }),
              (error) => listener({ type: "error", message: error.message }),
            ),
        };
      },
    },
  };
  Object.assign(globalThis, { chrome, browser: chrome });
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    Reflect.deleteProperty(globalThis, "chrome");
    Reflect.deleteProperty(globalThis, "browser");
  });
  return { panel, secrets, site, opened };
}
