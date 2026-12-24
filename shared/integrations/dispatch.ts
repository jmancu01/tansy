import { linkedSession } from "../linked";
import { describeWrite } from "./describe";
import { callSite } from "./session";
import { host, integrations } from "./store";
import type { CallInput } from "./types";

// One call from a running app, or from the agent trying an action. The caller
// has already checked that the user approved this action for this app, and
// `live` tells whether it still runs. With `anyOutput` the answer is returned
// even when it differs from the action's output schema.
export async function callIntegration(
  app: { name: string },
  live: () => Promise<boolean>,
  params: { integrationId: string; operationId: string; input: CallInput },
  anyOutput = false,
) {
  const { integrationId, operationId, input } = params;
  const all = await integrations();
  const integration = Object.hasOwn(all, integrationId)
    ? all[integrationId]!
    : undefined;
  const operation =
    integration && Object.hasOwn(integration.operations, operationId)
      ? integration.operations[operationId]!
      : undefined;
  if (!integration || !operation)
    throw new Error(
      "Connect this integration in Settings, then rebuild the app.",
    );
  if (operation.effect === "write") {
    // Reads were approved when the app started. The user confirms every write.
    const request = crypto.randomUUID();
    const allowed = await browser.runtime
      .sendMessage({
        to: "integrationApproval",
        request,
        name: app.name,
        ...describeWrite(integration, operation, input),
      })
      .catch(() => undefined);
    // Another window may still show the question.
    void browser.runtime
      .sendMessage({ to: "integrationApproval", close: request })
      .catch(() => {});
    if (allowed === undefined)
      throw new Error("Open the Tansy panel to approve this write.");
    if (allowed !== true) throw new Error("Request declined.");
    if (!(await live())) throw new Error("App stopped or changed.");
  }
  // An installed connector may predate titles and accepts only the call itself.
  const { title, ...call } = operation;
  const sent = anyOutput ? { ...call, output: {} } : call;
  try {
    if (integration.app)
      return await (
        await linkedSession(integration.app)
      ).send(integrationId, sent, input);
    // A token is added by the local connector, a browser session by the site's tab.
    return integration.auth === "session"
      ? await callSite(integration, sent, input)
      : await host("execute", { id: integrationId, operation: sent, input });
  } catch (error) {
    // A disconnected connector may have sent the request before losing the receipt.
    if (
      operation.effect === "write" &&
      !(error instanceof Error && /^[A-Z_]+$/.test(error.message))
    )
      throw new Error("WRITE_UNKNOWN");
    throw error;
  }
}
