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
        if (error) reject();
        else resolve(stdout.trim());
      },
    );
    child.stdin?.on("error", () => reject());
    child.stdin?.end(input);
  });
}

const service = "app.tansy.integration";
export const keychain: SecureStore = {
  async put(ref, token) {
    // Keep secrets out of argv. UUIDs and base64 contain no command separators.
    const encoded = Buffer.from(token).toString("base64");
    await security(
      ["-i"],
      `add-generic-password -s ${service} -a ${ref} -w ${encoded}\n`,
    );
    // Interactive mode may return success even if the individual command failed.
    if ((await this.get(ref)) !== token)
      throw new Error("SECURE_STORE_UNAVAILABLE");
  },
  async get(ref) {
    const encoded = await security([
      "find-generic-password",
      "-s",
      service,
      "-a",
      ref,
      "-w",
    ]);
    return Buffer.from(encoded, "base64").toString();
  },
  async remove(ref) {
    await security(["delete-generic-password", "-s", service, "-a", ref]);
  },
};
