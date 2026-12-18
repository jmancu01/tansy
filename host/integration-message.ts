import { z } from "zod";
import * as runtime from "./integrations";
import type { Catalog, RequestData } from "../shared/integrations/contracts";

const ref = z.string().min(1).max(512);
export async function integrationMessage(raw: unknown) {
  const m = z.object({ action: z.string() }).passthrough().parse(raw);
  switch (m.action) {
    case "connect":
      return runtime.connect(
        m.catalog as Catalog,
        z.string().optional().parse(m.token),
        m.indexed === true,
      );
    case "disconnect":
      return runtime.disconnect(ref.parse(m.accountRef));
    case "execute": {
      // The trusted panel has approved this exact call. Never give the app a reusable grant.
      const appId = ref.parse(m.appId);
      const accountRef = ref.parse(m.accountRef);
      const request = m.request as RequestData;
      const operationId = ref.parse(request?.operationId);
      const grantRef = await runtime.grant(
        appId,
        accountRef,
        operationId,
        {},
        m.snapshot as Catalog | undefined,
      );
      try {
        return await runtime.execute({ appId, accountRef, grantRef }, request);
      } finally {
        await runtime.revoke(grantRef);
      }
    }
    default:
      throw new Error("INVALID_INPUT");
  }
}
