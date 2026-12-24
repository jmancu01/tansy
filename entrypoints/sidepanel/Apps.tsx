import { useHealth } from "./AppHealth";
import { useEffect, useRef, useState } from "react";
import { IntegrationSetup } from "./integrations/Integrations";
import { parseTool } from "../../extension/parse.js";
import { integrations } from "../../shared/integrations/store";
import { mountLibrary, surfaceText } from "../../extension/library.js";
import { useLibrary } from "./library";
import { command } from "./tool-store";
import { I } from "../../extension/kit.js";
import { type SiteApp } from "../../shared/catalog";
import type { Chat } from "./state";
import { BackButton, Head, Icon, ScriptsBanner } from "./Chat";

const sites = (app: SiteApp) =>
  app.matches
    .map((m) => m.replace(/^[^:]+:\/\//, "").replace(/\/\*$/, ""))
    .join(", ");

export function AppsView(props: {
  chats: Chat[];
  scripts: boolean;
  back: () => void;
  newChat: () => void;
  open: (key: string) => void;
}) {
  const { apps, run, report } = useLibrary();
  const [setup, setSetup] = useState<{
    file: string;
    id: string;
    docs: string;
  }>();
  function close() {
    if (history.state?.install)
      history.replaceState(null, "", location.pathname);
    setSetup(undefined);
  }
  // A packaged template names where its integrations are documented. Connect
  // the first one that is missing, then save the app once and open it.
  async function install(file: string) {
    const id = "template:" + file;
    try {
      const html = await fetch("templates/" + file)
        .then((r) => r.text())
        .catch(() => "");
      if (html) {
        const { capabilities, connect } = parseTool(html);
        const saved = await integrations();
        const needs = capabilities
          .map((capability) => capability.split(":"))
          .find(
            ([kind, service]) =>
              kind === "api" && connect[service!] && !saved[service!],
          )?.[1];
        if (needs) return setSetup({ file, id: needs, docs: connect[needs] });
      }
      close();
      // Reopening a setup link must never overwrite a user's edited app.
      if (!apps[id]) await command("save", { id, html, source: "template" });
      await run(id);
    } catch (e) {
      report(e);
    }
  }
  // A setup link opens Apps on one packaged template.
  const linked = useRef(false);
  useEffect(() => {
    const file: unknown = history.state?.install;
    if (typeof file !== "string" || linked.current) return;
    linked.current = true;
    void fetch("templates/index.json")
      .then((r) => r.json())
      .then((files: string[]) => (files.includes(file) ? install(file) : close()))
      .catch(report);
  }, []);
  if (setup)
    return (
      <IntegrationSetup
        key={setup.id}
        start={setup.docs}
        name={setup.id}
        backTitle="Back to apps"
        back={close}
        done={() => void install(setup.file)}
      />
    );
  return <LibraryList {...props} install={install} />;
}

function LibraryList(
  props: Parameters<typeof AppsView>[0] & {
    install: (file: string) => Promise<void>;
  },
) {
  const ref = useRef<HTMLDivElement>(null);
  const library = useLibrary();
  const latest = useRef({ library, props });
  latest.current = { library, props };
  const update = useRef<ReturnType<typeof mountLibrary> | null>(null);
  useEffect(() => {
    const ui = mountLibrary(
      ref.current!,
      async (action: string, key: string) => {
        const { library, props } = latest.current;
        const { run, stop, running, apps, edit, remove, report } = library;
        try {
          if (action === "new") return props.newChat();
          if (action === "template") return await props.install(key);
          const app = apps[key];
          if (!app) return;
          switch (action) {
            case "detail":
              return props.open(key);
            case "edit":
              return edit(key);
            case "delete":
              return await remove(app);
            case "end":
              await stop(key);
              break;
            case "run":
              if (running[key] && app.surface !== "panel") await stop(key);
              // A disconnected service leads back to its setup.
              else if (app.kind === "html" && app.source === "template")
                await props.install(key.slice("template:".length));
              else await run(key);
          }
        } catch (e) {
          report(e);
        }
      },
      library.report,
    );
    update.current = ui;
    return () => ui.destroy();
  }, []);
  const { chats } = props;
  const health = useHealth().items;
  const { apps, running } = library;
  useEffect(() => {
    const counts = new Map<string, number>();
    for (const chat of chats) {
      for (const key of chat.appKeys)
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const rows = Object.entries(apps).map(([key, app]) => [
      key,
      {
        ...app,
        id: key,
        chats: counts.get(key),
        needsRepair:
          app.kind === "site" &&
          health.some(
            (i) => i.app.id === app.id && (i.report?.failures ?? 0) >= 3,
          ),
      },
    ]);
    update.current?.render(Object.fromEntries(rows), running);
  }, [apps, chats, running, health]);
  return (
    <>
      <Head
        title="Apps"
        left={<BackButton onClick={props.back} title="Back to chat" />}
      >
        <button className="ib" title="New chat" onClick={props.newChat}>
          <Icon html={I.edit} />
        </button>
      </Head>
      <main id="view">
        {!props.scripts && <ScriptsBanner />}
        <div ref={ref} style={{ display: "contents" }} />
      </main>
    </>
  );
}
