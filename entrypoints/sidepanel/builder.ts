import { findActions } from "../../shared/integrations/actions";
import { actionsGuide } from "../../shared/integrations/store";
import { referenceContext, type Reference } from "../../shared/chat/references";
import { pageControls } from "./tools";
import { complete, decide } from "../../extension/ai.js";
import {
  systemPrompt,
  extractTool,
  connectorPrompt,
  proseOf,
} from "../../extension/prompt.js";
import { checkRetired } from "../../extension/capabilities.js";
import { parseTool } from "../../extension/parse.js";
import { siteNotes } from "../../extension/sites.js";
import { screenContext } from "./prompt";
import { describePicks, type Picked } from "../../shared/inspection";
import { readTool, saveTool } from "./tool-store";
import type { Settings } from "./settings";
import { shortName } from "./connectors";
import type { Action, Chat } from "./state";
import type { AssistantEvent, Image } from "../../shared/protocol";
import { loadToolUI } from "./tool-ui";

export type Approval = Extract<AssistantEvent, { type: "approve" }>;
export type Attachment = { page: boolean; connectors: string[] };
type Options = {
  id: string;
  generate?: typeof import("../../shared/chat/generation").generate;
  chat?: Chat;
  text: string;
  picks: Picked[];
  references?: Reference[];
  screen?: string;
  images: Image[];
  toolId?: string;
  settings: Settings;
  attachment: Attachment;
  page: { tabId: number; url: string; title: string; host: string } | null;
  allowed: Set<string>;
  signal: AbortSignal;
  dispatch: (action: Action) => void;
  approval: (call: Approval) => void;
  writing: (text: string) => void;
};
// What the model is told when pictures are sent without words.
export const imagesOnly = "See the attached image.";
export const grantKey = (call: Approval) =>
  JSON.stringify([call.connector, call.tool]);

// Only include the current page and the most recent version of the tool.
// Neither an API provider nor a generated tool receives a native CLI session.
export async function buildTool(options: Options) {
  const {
    id,
    generate = complete,
    chat,
    text,
    picks,
    images,
    toolId,
    settings,
    attachment,
    signal,
    dispatch,
    allowed,
    approval,
    writing,
  } = options;
  const tool = toolId ? await readTool(toolId) : undefined;
  const page = attachment.page ? options.page : null;
  const context = [];
  if (options.references?.length) context.push(referenceContext(options.references));
  if (tool) context.push(`<current_tool>\n${tool.html}\n</current_tool>`);
  if (options.screen) context.push(screenContext(options.screen, false));
  if (page) {
    const outline = await pageControls(page.tabId);
    signal.throwIfAborted();
    dispatch({ type: "activity", name: "Read " + page.host });
    context.push(
      `<page url=${JSON.stringify(page.url)} title=${JSON.stringify(page.title)}>\n${outline}\n</page>`,
    );
  }
  if (page && picks.length) {
    const safe = picks.map((p) => {
      const u = new URL(p.url);
      const url = u.origin + u.pathname;
      if (url !== page.url)
        throw new Error("The page changed. Pick the elements again.");
      return { ...p, url };
    });
    context.push(...describePicks(safe));
  }
  const history = chat?.messages ?? [];
  const messages = history.flatMap((m) => {
    if (m.role === "user")
      return [
        {
          role: "user",
          content: m.text,
          ...(m.images ? { images: m.images } : {}),
        },
      ];
    const content = m.parts
      .map((p) => (p.kind === "text" ? p.text : ""))
      .join("")
      .trim();
    return content ? [{ role: "assistant", content }] : [];
  });
  messages.push({
    role: "user",
    content: [...context, text || imagesOnly].join("\n\n"),
    ...(images.length ? { images } : {}),
  });
  const connectors =
    settings.provider === "claude-code" ? attachment.connectors : [];
  // Look up API actions only when a connected integration fits the request.
  const actions = await findActions(
    text,
    (prompt, instructions) =>
      generate(settings, instructions, [{ role: "user", content: prompt }], {
        signal,
        onEvent: () => {},
      }),
    { signal, progress: (name) => dispatch({ type: "activity", name }) },
  );
  const system =
    systemPrompt((await loadToolUI()).icons) +
    (actions ? actionsGuide(actions) : "") +
    siteNotes(page?.host) +
    (connectors.length ? connectorPrompt(connectors.map(shortName)) : "");
  let streamed = "",
    shown = "";
  function onEvent(event: AssistantEvent) {
    if (signal.aborted) return;
    if (event.type === "approve") {
      if (event.readOnly && allowed.has(grantKey(event)))
        void decide(settings, event.id, true).catch(() => {
          if (!signal.aborted) approval(event);
        });
      else approval(event);
    }
    if (event.type === "text") {
      streamed += event.text;
      const prose = proseOf(streamed);
      if (prose.startsWith(shown) && prose.length > shown.length) {
        dispatch({ type: "delta", text: prose.slice(shown.length) });
        shown = prose;
      }
      const fence = streamed.search(/```html|<!--\s*(?:tansy|toolsmith)/i);
      if (fence >= 0) writing(streamed.slice(fence));
    }
  }
  const live = { signal, connectors, onEvent };
  signal.throwIfAborted();
  let reply: string = await generate(settings, system, messages, live);
  signal.throwIfAborted();
  if (!reply?.trim()) throw new Error("The model returned an empty response.");
  let { html, note } = extractTool(reply);
  if (!html) {
    dispatch({ type: "reply", id, text: reply.trim() });
    return;
  }
  try {
    checkRetired(parseTool(html).capabilities);
  } catch (e) {
    dispatch({ type: "activity", name: "Repairing the app" });
    streamed = "";
    writing("");
    reply = await generate(
      settings,
      system,
      [
        ...messages,
        { role: "assistant", content: reply },
        {
          role: "user",
          content: `That did not load: ${(e as Error).message} Send the whole corrected tool.`,
        },
      ],
      live,
    );
    ({ html, note } = extractTool(reply));
    if (!html) throw new Error("The corrected reply did not include a tool.");
    checkRetired(parseTool(html).capabilities);
  }
  signal.throwIfAborted();
  const saved = await saveTool(html, tool);
  dispatch({
    type: "activity",
    name:
      tool && tool.source !== "cli"
        ? "Updated the app"
        : tool
          ? "Saved a copy"
          : "Created an app",
  });
  dispatch({ type: "link", id, key: saved.id });
  dispatch({
    type: "reply",
    id,
    text: note || "Ready to review.",
  });
}
