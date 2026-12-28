import { useEffect, useRef, useState, type ReactNode } from "react";
import { connections, type Idea, type IdeaService } from "../../branded/app";
import { I } from "../../extension/kit.js";
import { surfaceText } from "../../extension/library.js";
import { parseTool } from "../../extension/parse.js";
import { toolIcon } from "../../extension/tool-icons.js";
import type { HtmlApp } from "../../shared/catalog";
import type { Reference } from "../../shared/chat/references";
import {
  connectService,
  hasNewer,
  ideaReference,
  isFrom,
  missingServices,
  saveIdea,
} from "../../shared/ideas";
import { copyLinked } from "../../shared/linked-copy";
import { check, iconOf, isActive, show } from "../../shared/linked";
import { AppPower, BackButton, Head, Icon, ScriptsBanner } from "./Chat";
import { useLibrary } from "./library";
import { command } from "./tool-store";
import { useLinked } from "./use-linked";

const drawing = ({ app }: Idea) =>
  toolIcon(app ? app.icon : "edit", app?.surface, 20);
function drawingOf({ html }: HtmlApp) {
  const { icon, surface, art } = parseTool(html);
  return toolIcon(icon, surface, 20, art);
}

// The services of other apps that each idea needs and the person has not
// connected, by the id of the idea.
function useMissing(ideas?: Idea[]) {
  const [missing, setMissing] = useState<Record<string, IdeaService[]>>({});
  useEffect(() => {
    let live = true;
    let turn = 0;
    const look = async () => {
      const mine = ++turn;
      const found = await Promise.all(
        (ideas ?? []).map(
          async (idea) => [idea.id, await missingServices(idea)] as const,
        ),
      );
      if (live && mine === turn) setMissing(Object.fromEntries(found));
    };
    const changed = (changes: object) => {
      if (Object.keys(changes).some((key) => key.startsWith("linked:")))
        void look();
    };
    void look();
    browser.storage.local.onChanged.addListener(changed);
    return () => {
      live = false;
      browser.storage.local.onChanged.removeListener(changed);
    };
  }, [ideas]);
  return missing;
}

function Row({
  icon,
  title,
  about,
  label,
  ready,
  on,
  disabled,
  go,
  children,
}: {
  icon: string;
  title: string;
  about: string;
  label: string;
  ready?: boolean;
  on?: boolean;
  disabled?: boolean;
  go: () => void;
  children?: ReactNode;
}) {
  return (
    <li data-kind={ready ? "ready" : "action"} className={on ? "on" : ""}>
      <div className="row">
        <span
          className="ico"
          aria-hidden="true"
          dangerouslySetInnerHTML={{ __html: icon }}
        />
        <button
          type="button"
          className="t"
          aria-label={label}
          disabled={disabled}
          onClick={go}
        >
          <span className="copy">
            <b>{title}</b>
            <small>{about}</small>
          </span>
        </button>
        <span className="end">{children}</span>
      </div>
    </li>
  );
}

// Everything a connected app can do for the person: what they already have of
// it, on or paused, what its business has ready, and their own idea in a chat.
export function IdeasView({
  share,
  scripts,
  back,
  backTitle,
  open,
  discuss,
}: {
  share: string;
  scripts: boolean;
  back: () => void;
  backTitle: string;
  // The app of the library, with its settings.
  open: (key: string) => void;
  // A new chat about this app, or about one that was just added.
  discuss: (reference: Reference, prompt?: string, key?: string) => void;
}) {
  const { apps, running, run, report, tell } = useLibrary();
  const all = useLinked(report);
  const linked = all?.find((one) => one.share === share);
  const missing = useMissing(linked?.app.ideas);
  // Its site may have newer ideas than the last time its panel was open.
  useEffect(() => void check(share).catch(console.warn), [share]);
  const [busy, setBusy] = useState(false);
  // A saved app starts once the library has that version of it.
  const [start, setStart] = useState<{ id: string; updatedAt: number }>();
  useEffect(() => {
    const app = start && apps[start.id];
    if (!app || app.updatedAt < start.updatedAt) return;
    setStart(undefined);
    void run(start.id);
  }, [start, apps]);
  const gone = !!all && !linked;
  const leave = useRef(back);
  leave.current = back;
  useEffect(() => {
    if (gone) leave.current();
  }, [gone]);
  if (!linked) return null;

  const { app, disabled } = linked;
  const ideas = app.ideas ?? [];
  const services = connections(app.access).map(
    ({ service }) => `api:${service.id}:`,
  );
  const mine = Object.values(apps)
    .filter(
      (one): one is HtmlApp =>
        one.kind === "html" &&
        (isFrom(one, share) ||
          one.capabilities.some((capability) =>
            services.some((service) => capability.startsWith(service)),
          )),
    )
    .sort((a, b) => b.createdAt - a.createdAt);
  const ready = ideas.filter(
    ({ id, app }) => !app || !mine.some((one) => isFrom(one, share, id)),
  );
  const here = async () => (await browser.windows.getCurrent()).id!;
  const panel = async () => show(await here(), share);

  // One thing at a time, and only while the person is signed in: the panel of
  // the app is where they do it.
  const act = (work: () => Promise<unknown>) => async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (await isActive(linked)) await work();
      else await panel();
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  };
  const add = (idea: Idea) =>
    act(async () => {
      // It may have been signed out since the list was drawn.
      const [need] = await missingServices(idea);
      if (need) return connectService(need, share, await here());
      const saved = idea.app ? await saveIdea(linked, idea) : undefined;
      if (idea.prompt)
        discuss(await ideaReference(linked, idea), idea.prompt, saved?.id);
      else setStart(saved);
    });
  const connectButton = (idea?: Idea) => {
    const need = idea && missing[idea.id]?.[0];
    return need ? (
      <button
        type="button"
        data-ui="button"
        data-size="small"
        aria-label={`Connect ${need.name} for ${idea.title}`}
        disabled={busy}
        onClick={() =>
          void act(async () => connectService(need, share, await here()))()
        }
      >
        Connect {need.name}
      </button>
    ) : undefined;
  };
  const update = (one: HtmlApp, idea: Idea) =>
    act(async () => {
      const saved = await saveIdea(linked, idea, one);
      const now = await command<{ running: Record<string, boolean> }>(
        "status",
        { summary: true },
      );
      // It stopped because the new version asks for more.
      if (running[one.id] && !now.running[one.id]) setStart(saved);
      tell(`${idea.title} updated`, () => command("restoreApp", saved));
    });

  return (
    <>
      <Head
        title={
          <span className="linked-title">
            <img src={iconOf(app)} alt="" />
            {app.name}
          </span>
        }
        left={<BackButton onClick={back} title={backTitle} />}
      >
        <button
          type="button"
          data-ui="button"
          data-size="small"
          aria-label={"Open " + app.name}
          onClick={() => void panel().catch(report)}
        >
          Open
        </button>
      </Head>
      <main id="view">
        {!scripts && <ScriptsBanner />}
        <div className="plain ideas" id="tools">
          <ul id="library">
            {mine.map((one) => {
              const idea = ideas.find(({ id }) => isFrom(one, share, id));
              return (
                <Row
                  key={one.id}
                  icon={drawingOf(one)}
                  title={one.name}
                  about={one.description || surfaceText(one)}
                  label={one.name}
                  on={!!running[one.id]}
                  go={() => open(one.id)}
                >
                  {idea && hasNewer(one, idea) && (
                    <button
                      type="button"
                      data-ui="button"
                      data-size="small"
                      aria-label={"Update " + one.name}
                      disabled={busy}
                      onClick={() => void update(one, idea)()}
                    >
                      Update
                    </button>
                  )}
                  {connectButton(idea) ??
                    (one.surface === "panel" ? (
                      <button
                        type="button"
                        data-ui="button"
                        data-size="small"
                        aria-label={"Open " + one.name}
                        onClick={() => void run(one.id)}
                      >
                        Open
                      </button>
                    ) : (
                      <AppPower app={one} />
                    ))}
                </Row>
              );
            })}
            {!disabled && !!mine.length && (
              <li className="templates">
                <h2>Ready to add</h2>
              </li>
            )}
            {!disabled &&
              ready.map((idea) => (
                <Row
                  key={idea.id}
                  ready
                  icon={drawing(idea)}
                  title={idea.title}
                  about={idea.description}
                  label={`Add ${idea.title}. ${idea.description}`}
                  disabled={busy}
                  go={() => void add(idea)()}
                >
                  {connectButton(idea) ?? (
                    <span className="plus">
                      <Icon html={idea.prompt ? I.edit : I.plus} />
                    </span>
                  )}
                </Row>
              ))}
            {!disabled && (
              <Row
                ready
                icon={`<img class="fav" src="${iconOf(app)}" alt="">`}
                title={`Your own ${app.name}`}
                about="Start from this app and change it in chat."
                label={`Your own ${app.name}`}
                disabled={busy}
                go={() =>
                  void act(async () => copyLinked(share, await here()))()
                }
              >
                <span className="plus">
                  <Icon html={I.edit} />
                </span>
              </Row>
            )}
          </ul>
          {!disabled && (
            <button
              type="button"
              className="btn press"
              id="customize"
              disabled={busy}
              onClick={() =>
                void act(async () => discuss(await ideaReference(linked)))()
              }
            >
              Customize
            </button>
          )}
        </div>
      </main>
    </>
  );
}
