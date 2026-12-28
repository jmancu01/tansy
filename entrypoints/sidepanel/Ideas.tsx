import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { connections, type Idea, type IdeaService } from "../../branded/app";
import { findFavicon, siteOf } from "../../extension/favicons.js";
import { I } from "../../extension/kit.js";
import { surfaceText } from "../../extension/library.js";
import { parseTool } from "../../extension/parse.js";
import { TOOL_ICONS, toolIcon } from "../../extension/tool-icons.js";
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
import {
  aside,
  check,
  endAside,
  isActive,
  onAsideEnd,
  setAside,
  show,
} from "../../shared/linked";
import { AppPower, BackButton, Head, Icon, ScriptsBanner } from "./Chat";
import { LinkedMark } from "./Context";
import { useLibrary } from "./library";
import { command } from "./tool-store";
import { useLinked } from "./use-linked";

// The website it works on is the quickest thing to recognize, so its icon comes
// first when Chrome already has it.
function Tile({
  icon,
  surface,
  matches,
  art,
}: {
  icon?: string;
  surface?: string;
  matches: string[];
  art?: string;
}) {
  const site = siteOf(matches);
  const [image, setImage] = useState("");
  useEffect(() => {
    let live = true;
    setImage("");
    if (site) void findFavicon(site).then((url) => live && setImage(url));
    return () => void (live = false);
  }, [site]);
  return image ? (
    <span data-part="tile" aria-hidden="true">
      <img src={image} alt="" />
    </span>
  ) : (
    <span
      data-part="tile"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: toolIcon(icon, surface, 20, art) }}
    />
  );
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
  tile,
  title,
  about,
  label,
  on,
  disabled,
  go,
  children,
}: {
  tile: ReactNode;
  title: string;
  about: ReactNode;
  label: string;
  on?: boolean;
  disabled?: boolean;
  go: () => void;
  children?: ReactNode;
}) {
  return (
    <li data-ui="item" data-on={on ? "" : undefined}>
      {tile}
      <button
        type="button"
        data-part="main"
        aria-label={label}
        disabled={disabled}
        onClick={go}
      >
        <b>{title}</b>
        <small>{about}</small>
      </button>
      {children}
    </li>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section>
      <h2 id={id}>{title}</h2>
      <ul data-ui="list" aria-labelledby={id}>
        {children}
      </ul>
    </section>
  );
}

// The other half of a connected app, next to its panel: what the person already
// has of it, on or paused, what its business has ready, what a chat can build
// from its ideas, and a chat for their own.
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
  // The panel of the app waits behind this screen while it is open, and Tansy
  // behind the panel. Leaving from there leaves both.
  useEffect(() => {
    let end = () => {};
    let live = true;
    void browser.windows.getCurrent().then(async ({ id }) => {
      if (!live) return;
      await setAside(id!, share);
      const stop = onAsideEnd(id!, share, () => leave.current());
      end = () => {
        stop();
        void aside(id!).then((now) => {
          if (now === share) return endAside(id!);
        });
      };
      if (!live) end();
    });
    return () => {
      live = false;
      end();
    };
  }, [share]);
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
  const added = ready.filter(({ prompt }) => !prompt);
  const guided = ready.filter(({ prompt }) => prompt);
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

  const offer = (idea: Idea, end: ReactNode) => (
    <Row
      key={idea.id}
      tile={
        <Tile
          icon={
            idea.app
              ? idea.app.icon
              : (TOOL_ICONS.find((name) => name === idea.icon) ?? "spark")
          }
          surface={idea.app?.surface}
          matches={idea.app?.matches ?? []}
        />
      }
      title={idea.title}
      about={idea.description}
      label={`Add ${idea.title}. ${idea.description}`}
      disabled={busy}
      go={() => void add(idea)()}
    >
      {connectButton(idea) ?? end}
    </Row>
  );

  return (
    <>
      <Head
        tabs={
          <div
            data-ui="segmented"
            className="linked-tabs"
            role="radiogroup"
            aria-label={app.name}
          >
            <button
              type="button"
              role="radio"
              aria-checked={false}
              aria-label={"Open " + app.name}
              onClick={() => void panel().catch(report)}
            >
              App
            </button>
            <button type="button" role="radio" aria-checked>
              Actions
            </button>
          </div>
        }
        left={<BackButton onClick={back} title={backTitle} />}
      />
      <main id="view" className="ideas">
        {!scripts && <ScriptsBanner />}
        <div className="ideas-list">
          <header>
            <LinkedMark app={app} />
            <h1>{app.name}</h1>
          </header>
          {!!mine.length && (
            <Group title="Your actions">
              {mine.map((one) => {
                const idea = ideas.find(({ id }) => isFrom(one, share, id));
                const { icon, surface, matches, art } = parseTool(one.html);
                const on = !!running[one.id];
                return (
                  <Row
                    key={one.id}
                    tile={
                      <Tile
                        icon={icon}
                        surface={surface}
                        matches={matches}
                        art={art}
                      />
                    }
                    title={one.name}
                    about={
                      one.surface === "panel"
                        ? one.description || surfaceText(one)
                        : `${on ? "On" : "Paused"} · ${surfaceText(one)}`
                    }
                    label={one.name}
                    on={on && one.surface !== "panel"}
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
            </Group>
          )}
          {!disabled && !!added.length && (
            <Group title="Ready to add">
              {added.map((idea) =>
                offer(
                  idea,
                  <span data-ui="button" data-size="small" aria-hidden="true">
                    Add
                  </span>,
                ),
              )}
            </Group>
          )}
          {!disabled && !!guided.length && (
            <Group title="Build in chat">
              {guided.map((idea) =>
                offer(
                  idea,
                  <span className="go" aria-hidden="true">
                    <Icon html={I.right} />
                  </span>,
                ),
              )}
            </Group>
          )}
        </div>
        {!disabled && (
          <div className="ideas-foot">
            <button
              type="button"
              id="customize"
              className="press"
              disabled={busy}
              onClick={() =>
                void act(async () => discuss(await ideaReference(linked)))()
              }
            >
              <span>Customize in chat</span>
              <i aria-hidden="true">
                <Icon html={I.up} />
              </i>
            </button>
          </div>
        )}
      </main>
    </>
  );
}
