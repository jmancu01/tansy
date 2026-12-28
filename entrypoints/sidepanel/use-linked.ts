import { useEffect, useState } from "react";
import { isLinkedKey, linkedApps, type Linked } from "../../shared/linked";

// The apps opened from links, as they are stored now. Undefined until read.
export function useLinked(report: (error: unknown) => void = console.warn) {
  const [linked, setLinked] = useState<Linked[]>();
  useEffect(() => {
    const refresh = () => void linkedApps().then(setLinked).catch(report);
    const changed = (changes: object) => {
      if (Object.keys(changes).some(isLinkedKey)) refresh();
    };
    refresh();
    browser.storage.local.onChanged.addListener(changed);
    return () => browser.storage.local.onChanged.removeListener(changed);
  }, []);
  return linked;
}
