import type { browserRuntime } from "../shared/integrations/browser";
import { record } from "../shared/integrations/validate";
import type { Access, Connection } from "./app";

type Deps = {
  connection: Pick<Connection, "account" | "operations">;
  key: string; // where the choice is saved
  runtime: Pick<ReturnType<typeof browserRuntime>, "execute">;
  storage: Pick<typeof browser.storage.local, "get" | "set" | "remove">;
};
export type Choice = { value: string; name: string };
export type Choices = { choices: Choice[]; chosen?: string };

// The first packages had one service and saved its account under this name.
export const accountKey = (access: Access, service: string) =>
  "services" in access ? "account:" + service : "account";

// A sign-in may reach several workspaces, teams or accounts, and the service
// wants each call to name one. With a single one there is nothing to ask.
export function accounts({ connection, key, runtime, storage }: Deps) {
  const { account, operations } = connection;
  const saved = async () => (await storage.get(key))[key] as string | undefined;

  async function list(): Promise<Choices> {
    if (!account) return { choices: [] };
    const answer = await runtime.execute(operations[account.action], {});
    const rows = record(answer) ? answer[account.list] : undefined;
    const found = (Array.isArray(rows) ? rows : []).filter(
      (row) => record(row) && row.active !== false,
    );
    const names = found.map((row) => String(row[account.name]));
    const choices = found.map((row, index) => {
      const name = names[index]!;
      // Two accounts may share a name; the detail tells them apart.
      const detail = account.detail && row[account.detail];
      const repeated = names.filter((other) => other === name).length > 1;
      return {
        value: String(row[account.value]),
        name: repeated && detail ? `${name} (${String(detail)})` : name,
      };
    });
    let chosen = await saved();
    // The person may have left it, or signed in as somebody else.
    if (!choices.some(({ value }) => value === chosen)) {
      chosen = choices.length === 1 ? choices[0]!.value : undefined;
      if (chosen) await storage.set({ [key]: chosen });
      else await storage.remove(key);
    }
    return { choices, ...(chosen ? { chosen } : {}) };
  }

  return {
    list,
    async choose(value: unknown) {
      const { choices } = await list();
      if (!choices.some((choice) => choice.value === value))
        throw Error("ACCESS_DENIED");
      await storage.set({ [key]: value });
    },
    // The header every call of the app carries. Undefined means it has to be chosen.
    async headers(): Promise<Record<string, string> | undefined> {
      if (!account) return {};
      let chosen = await saved();
      if (!chosen) {
        const found = await list();
        if (found.choices.length > 1) return;
        chosen = found.chosen;
      }
      return chosen ? { [account.header]: chosen } : {};
    },
    forget: () => storage.remove(key),
  };
}
