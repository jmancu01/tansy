import type { browserRuntime } from "../shared/integrations/browser";
import { record } from "../shared/integrations/validate";
import type { Access } from "./load";

type Deps = {
  access: Access;
  runtime: Pick<ReturnType<typeof browserRuntime>, "execute">;
  storage: Pick<typeof browser.storage.local, "get" | "set" | "remove">;
};
export type Choice = { value: string; name: string };
export type Choices = { choices: Choice[]; chosen?: string };

const key = "account";

// A sign-in may reach several workspaces, teams or accounts, and the service
// wants each call to name one. With a single one there is nothing to ask.
export function accounts({ access, runtime, storage }: Deps) {
  const { account, operations } = access;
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
