import type { browserRuntime } from "../shared/integrations/browser";
import type { Operation } from "../shared/integrations/types";
import { record } from "../shared/integrations/validate";
import { operationOf, type Access, type Connection } from "./app";

type Link = Pick<Connection, "account"> & {
  runtime: Pick<ReturnType<typeof browserRuntime>, "execute">;
  // The chosen account, or undefined when the person has to choose one first.
  headers: () => Promise<Record<string, string> | undefined>;
};
type Deps = {
  access: Access;
  links: Map<string, Link>; // one for each service, by its id
  storage: Pick<
    typeof browser.storage.local,
    "get" | "set" | "remove" | "getKeys"
  >;
  readPage: (
    name: string,
    tabId: undefined,
    options: { more?: unknown; open?: unknown },
  ) => Promise<unknown>;
  runPage: (sites: string[], code: string, tabId?: number) => Promise<unknown>;
  useTabs: (
    sites: string[],
    path: unknown,
    args: unknown[],
  ) => Promise<unknown>;
};

const own = "app:";

// Everything the packaged app can ask for. Its button is the confirmation, so
// a write is sent without a second question.
export function appCalls({
  access,
  links,
  storage,
  readPage,
  runPage,
  useTabs,
}: Deps) {
  const allowed = new Set(access.capabilities);
  const need = (capability: string) => {
    if (!allowed.has(capability))
      throw Error(`This app cannot use "${capability}".`);
  };
  const keyOf = (value: unknown) => {
    if (typeof value !== "string" || !value)
      throw Error("Name a stored value.");
    return own + value;
  };
  // One action of a service, for the account the person chose there.
  async function send(
    service: string,
    operation: Operation | undefined,
    input: unknown,
  ) {
    const link = links.get(service);
    if (!link) throw Error("AUTH_EXPIRED");
    const { account, runtime, headers } = link;
    // The list of accounts is the same for all of them.
    if (operation && operation.id === account?.action)
      return runtime.execute(operation, input);
    const chosen = await headers();
    if (!chosen) throw Error("CHOOSE_ACCOUNT");
    return runtime.execute(operation, input, chosen);
  }
  const self = {
    send,
    // From the script that runs in pages. The page around it can press what the
    // script adds, so a press there is no confirmation: writes stay in the panel.
    async callFromPage(method: unknown, params: unknown): Promise<unknown> {
      const { integrationId, operationId } = record(params) ? params : {};
      const reads =
        method === "integration" &&
        operationOf(access, String(integrationId), String(operationId))
          ?.effect === "read";
      if (!reads && !/^(log|store\.(get|set|remove))$/.test(String(method)))
        throw Error(`A page script cannot use "${String(method)}".`);
      return self.call(method, params);
    },
    async call(method: unknown, params: unknown): Promise<unknown> {
      const args = record(params) ? params : {};
      switch (method) {
        case "log":
          console[args.level === "error" ? "error" : "info"](
            `[${access.name}]`,
            String(args.message).slice(0, 2000),
          );
          return;
        case "store.get": {
          const key = keyOf(args.key);
          return (await storage.get(key))[key];
        }
        case "store.set":
          return storage.set({ [keyOf(args.key)]: args.value });
        case "store.remove":
          return storage.remove(keyOf(args.key));
        case "integration": {
          const { integrationId, operationId, input } = args;
          need(`api:${integrationId}:${operationId}`);
          const service = String(integrationId);
          const operation = operationOf(access, service, String(operationId));
          return send(service, operation, input);
        }
        case "page.read": {
          // Always the tab the person is looking at: the app cannot pick another.
          const { name, more, open } = args;
          need("read:" + name);
          return readPage(String(name), undefined, { more, open });
        }
        case "page.run":
          // The tab the person is looking at or, with "tabs", the one it names.
          // Either way only while it shows one of the app's sites.
          need("pages");
          if (args.tabId === undefined)
            return runPage(access.sites ?? [], String(args.code));
          need("tabs");
          return runPage(
            access.sites ?? [],
            String(args.code),
            Number(args.tabId),
          );
        case "chrome":
          need("tabs");
          return useTabs(
            access.sites ?? [],
            args.path,
            Array.isArray(args.args) ? args.args : [],
          );
        default:
          throw Error(`This app cannot use "${method}".`);
      }
    },
    // What the app kept for this person goes when they sign out.
    async forget() {
      const keys = await storage.getKeys();
      await storage.remove(keys.filter((key) => key.startsWith(own)));
    },
  };
  return self;
}
