// Chrome downloads a new version of Tansy by itself and installs it once
// nothing of Tansy is in use. Until then the panel offers to do it at once.
const key = "updateReady";
const askedKey = "updateAsked";

// Session storage is cleared by the update itself, so this never outlives it.
export async function readyUpdate() {
  const { session } = browser.storage;
  return (await session.get(key))[key] as string | undefined;
}
export function onReadyUpdate(changed: (version?: string) => void) {
  const listener = (changes: Record<string, { newValue?: unknown }>) => {
    if (key in changes) changed(changes[key]!.newValue as string | undefined);
  };
  browser.storage.session.onChanged.addListener(listener);
  return () => browser.storage.session.onChanged.removeListener(listener);
}

export function registerUpdates() {
  browser.runtime.onUpdateAvailable.addListener(({ version }) => {
    void browser.storage.session.set({ [key]: version });
  });
}

// Whether a site asked for the update that was just installed. Only once.
export async function askedUpdate() {
  const { local } = browser.storage;
  const asked = !!(await local.get(askedKey))[askedKey];
  if (asked) await local.remove(askedKey);
  return asked;
}

// Whether Chrome has a newer version downloaded. It asks the store when it does
// not know of one yet, and waits for the download.
async function downloaded(seconds = 60) {
  if (await readyUpdate()) return true;
  let stop = () => {};
  const ready = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), seconds * 1000);
    const forget = onReadyUpdate((version) => version && resolve(true));
    stop = () => {
      clearTimeout(timer);
      forget();
    };
  });
  try {
    const { status } = await browser.runtime.requestUpdateCheck();
    return status === "update_available" && (await ready);
  } finally {
    stop();
  }
}

// For a site that needs a newer Tansy. A reply that is being written goes first.
export async function update(busy: () => boolean) {
  if (busy()) throw Error("BUSY");
  if (!(await downloaded())) throw Error("NO_UPDATE");
  if (busy()) throw Error("BUSY");
  await browser.storage.local.set({ [askedKey]: true });
  // After the answer to the site is on its way.
  setTimeout(() => browser.runtime.reload(), 100);
}
