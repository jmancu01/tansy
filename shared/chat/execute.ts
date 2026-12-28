import { offscreen } from "../../extension/background.js";
import { findActions } from "../integrations/actions";
import { infer, getSettings } from "../../extension/ai.js";
import type { Settings } from "../../entrypoints/sidepanel/settings";
import { nativeTurn } from "../../entrypoints/sidepanel/native-turn";
import { contextBlock, systemPrompt } from "../../entrypoints/sidepanel/prompt";
import {
  buildTool,
  imagesOnly,
  type Approval,
} from "../../entrypoints/sidepanel/builder";
import type { ToolContext, Tried } from "../../entrypoints/sidepanel/tools";
import {
  builderOnly,
  type Action,
  type Chat,
  type Pending,
} from "../../entrypoints/sidepanel/state";
import { appKey, readCatalog, siteKey } from "../catalog";
import { pageAddress, fingerprint, type Consent } from "./protocol";
import { applied } from "./settings";
import { generate } from "./generation";
import { cloudTurn } from "./cloud-turn";

type Turn = {
  chat: Chat;
  item: Pending;
  history?: Chat;
  windowId: number;
  signal: AbortSignal;
  allowed: Set<string>;
  removal?: ToolContext["removal"];
  emit: (change: Action) => void;
  ask: (question: Consent) => Promise<boolean>;
  approval: (call: Approval) => void;
  writing: (writing: string) => void;
};
export async function execute({
  chat,
  item,
  history,
  windowId,
  signal,
  allowed,
  removal,
  emit,
  ask,
  approval,
  writing,
}: Turn) {
  const { id } = chat;
  const { target, text, picks, images, connectors } = item;
  const tab = target
    ? await browser.tabs.get(target.tabId).catch(() => undefined)
    : undefined;
  if (
    target &&
    (!tab ||
      tab.windowId !== windowId ||
      pageAddress(tab.url) !== target.url ||
      (target.fingerprint &&
        (await fingerprint(tab.url)) !== target.fingerprint))
  )
    throw new Error(
      "The target tab closed or changed. Check the page and try again.",
    );
  signal.throwIfAborted();
  const key = chat.appKeys[0];
  if (chat.api === "cloud" && chat.access !== "full")
    throw new Error("Start a new Tansy Cloud chat.");
  // An API key never falls through to the browser agent of another account.
  if (chat.access === "restricted" || builderOnly(chat)) {
    const prefs = (await getSettings()) as Settings;
    if (chat.api && chat.api !== prefs.apiProvider)
      throw new Error("Set up this API provider again in Settings.");

    await buildTool({
      id,
      chat: history,
      references: item.references,
      screen: item.screen,
      generate: chat.api ? generate : undefined,
      text,
      picks,
      images,
      toolId: key,
      settings: applied(prefs, chat),
      attachment: { page: !!target, connectors },
      page:
        target && tab
          ? {
              ...target,
              title: tab.title || "",
              host: new URL(target.url).host,
            }
          : null,
      allowed,
      signal,
      dispatch: emit,
      approval,
      writing,
    });
  } else {
    const scope = key
      ? (await readCatalog()).find((a) => appKey(a) === key)
      : undefined;
    if (key && !scope) throw new Error("This app is no longer available.");
    const app = scope?.kind === "site" ? scope : undefined;
    const link = (key: string) => emit({ type: "link", id, key });
    const cloud = chat.api === "cloud";
    const context: ToolContext = {
      findActions: async (only, goal) => {
        const settings = applied((await getSettings()) as Settings, chat);
        const actions = await findActions(
          goal,
          (prompt, system) => infer({ settings, signal }, { prompt, system }),
          {
            only,
            signal,
            progress: (name) => emit({ type: "activity", name }),
          },
        );
        return actions!;
      },
      onProposal: (integration, actions) =>
        emit({
          type: "activity",
          name: "integration_proposed",
          detail: JSON.stringify({ ...integration, actions }),
        }),
      tabId: target?.tabId,
      removal,
      signal,
      draft: {
        id: scope?.kind === "html" ? scope.id : undefined,
        saved: link,
      },
      readVersions: new Map(app ? [[app.id, app.updatedAt]] : []),
      confirmScope: (sites, main) => ask({ sites, main }),
      confirmDelete: (name) => ask({ name }),
      onDeleted: (kind, id) =>
        emit({ type: "unlink", key: appKey({ kind, id }) }),
      tryApp: async (trial) => {
        const tried: Partial<Tried> = await offscreen({ op: "try", ...trial });
        signal.throwIfAborted();
        // The hidden page answers with only an error when the trial did not run.
        if (tried.text === undefined)
          throw new Error(tried.error ?? "The app could not be tried.");
        return tried as Tried;
      },
      onEvidence: (detail) =>
        emit({ type: "activity", name: "app_evidence", detail }),
      onSaved: (app) => link(siteKey(app.id)),
    };
    if (cloud) {
      const page = target?.url
        ? { url: target.url, title: tab?.title }
        : undefined;
      if (!page) context.tabId = undefined;
      const safePicks = picks.map((p) => ({ ...p, url: pageAddress(p.url) }));
      const prompt =
        contextBlock(page, scope, safePicks, item.references, item.screen) +
        (text || imagesOnly);
      await cloudTurn({
        chat,
        history,
        item,
        prompt,
        context,
        signal,
        ask,
        emit,
      });
    } else {
      await nativeTurn(
        {
          type: "send",
          provider: chat.provider,
          account: chat.account,
          model: chat.model,
          prompt:
            contextBlock(tab, scope, picks, item.references, item.screen) +
            (text || imagesOnly),
          ...(images.length ? { images } : {}),
          system: systemPrompt,
          sessionId: chat.sessionId,
        },
        context,
        signal,
        emit,
      );
    }
  }
  signal.throwIfAborted();
}
