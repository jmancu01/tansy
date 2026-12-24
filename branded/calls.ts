import type { browserRuntime } from "../shared/integrations/browser";
import type { Operation } from "../shared/integrations/types";
import { record } from "../shared/integrations/validate";
import type { Access } from "./app";

type Deps = {
  access: Access;
  runtime: Pick<ReturnType<typeof browserRuntime>, "execute">;
  storage: Pick<
    typeof browser.storage.local,
    "get" | "set" | "remove" | "getKeys"
  >;
  readPage: (name: string, tabId?: number) => Promise<unknown>;
  // The chosen account, or undefined when the person has to choose one first.
  headers: () => Promise<Record<string, string> | undefined>;
};

const own = "app:";

// Everything the packaged app can ask for. Its button is the confirmation, so
// a write is sent without a second question.
export function appCalls({
  access,
  runtime,
  storage,
  readPage,
  headers,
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
  // One action of the service, for the account the person chose.
  async function send(operation: Operation | undefined, input: unknown) {
    // The list of accounts is the same for all of them.
    if (operation && operation.id === access.account?.action)
      return runtime.execute(operation, input);
    const chosen = await headers();
    if (!chosen) throw Error("CHOOSE_ACCOUNT");
    return runtime.execute(operation, input, chosen);
  }
  return {
    send,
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
          return send(access.operations[String(operationId)], input);
        }
        case "page.read": {
          const { name, tabId } = args;
          need("read:" + name);
          return readPage(
            String(name),
            Number.isInteger(tabId) ? (tabId as number) : undefined,
          );
        }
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
}
