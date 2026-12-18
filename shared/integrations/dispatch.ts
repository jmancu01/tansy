import { catalogFor, connections, host, resolveCall } from "./client";
import { parseTool } from "../../extension/parse.js";
import { readHtmlApps } from "../catalog";

export async function dispatchIntegration(
  appId: string,
  token: string,
  params: { integrationId: string; operationId: string; input: unknown },
) {
  const { integrationId, operationId, input } = params;
  const app = (await readHtmlApps())[appId];
  if (!app || app.surface !== "panel")
    throw new Error("Open the integration in its panel.");
  const account = (await connections()).find(
    (c) => c.catalog.id === integrationId,
  );
  if (!account) throw new Error("Connect the integration in Settings.");
  const { accountRef } = account;
  const catalog = await catalogFor(account, parseTool(app.html).integrations);
  const op = resolveCall(
    catalog,
    parseTool(app.html).integrations,
    operationId,
  );
  const request = {
    integrationId,
    revision: catalog.revision,
    operationId,
    input,
  };
  const check = async () => {
    const { tokens, running } = (await browser.storage.local.get([
      "tokens",
      "running",
    ])) as {
      tokens?: Record<string, string>;
      running?: Record<string, unknown>;
    };
    if (tokens?.[appId] !== token || !running?.[appId])
      throw new Error("App stopped or changed.");
  };
  await check();
  const allowed = await browser.runtime.sendMessage({
    to: "integrationApproval",
    appId,
    token,
    name: app.name,
    destination: catalog.origin,
    account: accountRef.slice(-8),
    operation: op.id,
    method: op.method,
    path: op.path,
    effect: op.effect,
    input,
  });
  if (allowed !== true) throw new Error("Request declined.");
  await check();
  try {
    return await host("execute", {
      appId,
      accountRef,
      request,
      ...(account.index ? { snapshot: catalog } : {}),
    });
  } catch (error) {
    // A disconnected host may have dispatched the request before losing the receipt.
    if (
      op.effect === "write" &&
      !(error instanceof Error && /^[A-Z_]+$/.test(error.message))
    )
      throw new Error("WRITE_UNKNOWN");
    throw error;
  }
}
