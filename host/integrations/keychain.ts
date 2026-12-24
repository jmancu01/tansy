import { execFile } from "node:child_process";

export interface SecureStore {
  put(ref: string, token: string): Promise<void>;
  get(ref: string): Promise<string>;
  remove(ref: string): Promise<void>;
}

function security(args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    if (process.platform !== "darwin") return reject();
    const child = execFile(
      "/usr/bin/security",
      args,
      { timeout: 30000 },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout.trim());
      },
    );
    child.stdin?.on("error", () => reject());
    child.stdin?.end(input);
  });
}

const service = "app.tansy.integration";
// One line of the interactive mode holds a few thousand characters. A longer
// secret is kept in parts, and its own item says how many.
const part = 1800;
const add = (ref: string, value: string) =>
  security(
    ["-i"],
    `add-generic-password -U -s ${service} -a ${ref} -w ${value}\n`,
  );
const find = (ref: string) =>
  security(["find-generic-password", "-s", service, "-a", ref, "-w"]);
const drop = (ref: string) =>
  // 44 means the item is already gone.
  security(["delete-generic-password", "-s", service, "-a", ref]).catch(
    (error) => {
      if (error?.code !== 44) throw error;
    },
  );
const parts = (head: string) =>
  head.startsWith("*") ? Number(head.slice(1)) : 0;

export const keychain: SecureStore = {
  async put(ref, token) {
    // Keep secrets out of argv. Integration ids and base64 contain no command separators.
    // -U replaces the credential when the user connects again.
    const encoded = Buffer.from(token).toString("base64");
    const before = parts(await find(ref).catch(() => ""));
    const chunks =
      encoded.length <= part
        ? []
        : encoded.match(new RegExp(`.{1,${part}}`, "g"))!;
    for (const [i, chunk] of chunks.entries()) await add(`${ref}~${i}`, chunk);
    await add(ref, chunks.length ? "*" + chunks.length : encoded);
    // A shorter secret leaves no part of the longer one behind.
    for (let i = chunks.length; i < before; i++) await drop(`${ref}~${i}`);
    // Interactive mode may return success even if the individual command failed.
    if ((await this.get(ref)) !== token)
      throw new Error("SECURE_STORE_UNAVAILABLE");
  },
  async get(ref) {
    const head = await find(ref);
    let encoded = parts(head) ? "" : head;
    for (let i = 0; i < parts(head); i++) encoded += await find(`${ref}~${i}`);
    return Buffer.from(encoded, "base64").toString();
  },
  async remove(ref) {
    const head = await find(ref).catch(() => "");
    for (let i = 0; i < parts(head); i++) await drop(`${ref}~${i}`);
    await drop(ref);
  },
};
