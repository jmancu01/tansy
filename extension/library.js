import { sp, I, esc } from "./kit.js";
import { parseTool } from "./parse.js";
import { toolIcon } from "./tool-icons.js";
import { findFavicon, siteOf } from "./favicons.js";
import { matchesWords, walkRows } from "../entrypoints/sidepanel/search.ts";

export const surfaceText = (t) => {
  if (t.surface === "panel") return "Opens in this panel";
  if (t.surface === "background") return "Runs in the background";
  const { matches } = t.kind === "site" ? t : parseTool(t.html);
  if (matches.some((m) => /^(<all_urls>|(\*|https?):\/\/\*\/)/.test(m)))
    return "All websites";
  const hosts = [
    ...new Set(matches.map((m) => m.split("/")[2]?.replace(/^\*\./, ""))),
  ].filter(Boolean);
  return hosts.length > 2
    ? `${hosts[0]} and ${hosts.length - 1} more`
    : hosts.join(", ");
};

// What people remember of an app: its name, what it does and where.
const about = (t) => [
  t.name,
  t.description,
  ...(t.surface === "page"
    ? [
        surfaceText(t),
        ...(t.kind === "site" ? t : parseTool(t.html)).matches.map((m) =>
          m.replace(/^[^:]+:\/\//, "").replace(/\/\*$/, ""),
        ),
      ]
    : []),
];
// A shorter list is easier to read than to search.
const FEW = 8;

export function mountLibrary(view, action, report) {
  const $ = (selector) => view.querySelector(selector);
  const S = {
    templates: [],
    tools: {},
    running: {},
    view: "tools",
    still: false,
  };
  const menu = document.createElement("div");
  menu.id = "toolMenu";
  menu.popover = "auto";
  view.append(menu);
  const main = document.createElement("div");
  main.style.display = "contents";
  view.prepend(main);
  const render = () => {
    if (view.isConnected) renderTools(main);
  };
  // The tools list is updated in place, row by row, so rows move without losing focus.
  // Yours come first, then the ready-made ones not added yet. Adding one keeps its row, which moves up.
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  const OUT = "cubic-bezier(.19,1,.22,1)",
    MOVE = "cubic-bezier(.32,.72,0,1)";
  const ease = (el, from, options) => {
    if (!S.still)
      el.animate([calm.matches ? { opacity: from.opacity ?? 1 } : from, {}], {
        duration: 260,
        easing: OUT,
        fill: "backwards",
        ...options,
      });
  };
  // Best first: the icon of the site the tool is for, the agent's own drawing, a stock icon.
  const favicons = {},
    looked = new Set();
  async function lookUp(site) {
    if (looked.has(site)) return;
    looked.add(site);
    const found = await findFavicon(site);
    if (!found) return;
    favicons[site] = found;
    if (S.view === "tools") render();
  }
  function iconOf(t, size) {
    if (t.image) return `<img class="fav" src="${esc(t.image)}" alt="">`;
    const { matches, icon, art } = t.kind === "site" ? t : parseTool(t.html),
      site = siteOf(matches);
    if (favicons[site])
      return `<img class="fav" src="${esc(favicons[site])}" alt="">`;
    if (site && t.updatedAt) lookUp(site);
    return toolIcon(t.icon ?? icon, t.surface, size, art);
  }

  function toolsShell() {
    const tile = (name) => `<i>${toolIcon(name, "page", 20)}</i>`;
    return `<label class="find" hidden><span class="i" aria-hidden="true">${I.search}</span><input type="text" aria-label="Search apps" placeholder="Search apps" autocomplete="off" spellcheck="false"></label><div class="plain" id="tools"><div class="fold" id="blank"><div><div class="blank"><div class="fan" aria-hidden="true">${tile("color")}${tile("eye-off")}<i>${sp.mark(26)}</i></div>
      <h2>No apps yet</h2><p>Ask for a website change or build an app in chat. You can also start with a template.</p>${sp.button("New chat", { attrs: "data-new" })}</div></div></div>
    <ul id="library"></ul><p id="nothing" role="status"></p></div>`;
  }
  function toolRow(key) {
    const li = document.createElement("li");
    li.dataset.key = key;
    li.innerHTML =
      '<div class="row"><span class="ico"></span><button type="button" class="t"><span class="copy"><b></b><small></small></span><span class="open-label">Open</span></button><span class="end"></span></div>';
    return li;
  }
  function fillRow(li, t, mine) {
    const $$ = (s) => li.querySelector(s),
      id = esc(t.id),
      on = mine && !!S.running[t.id],
      panel = t.surface === "panel";
    const put = (el, html) => {
      if (el.html === html) return false;
      el.innerHTML = el.html = html;
      return true;
    };
    const kind = !mine ? "ready" : panel ? "panel" : "action",
      was = li.dataset.kind;
    li.dataset.kind = kind;
    li.classList.toggle("on", on);
    put($$(".ico"), iconOf(t));
    put($$("b"), esc(t.name));
    const main = $$(".t");
    for (const k of ["template", "detail", "run"]) delete main.dataset[k];
    main.dataset[!mine ? "template" : panel ? "run" : "detail"] = mine ? t.id : t.file;
    if (mine) main.setAttribute("aria-label", panel ? "Open " + t.name : t.name);
    else main.setAttribute("aria-label", `Add ${t.name}. ${t.description}`);
    put(
      $$("small"),
      !mine || (panel && t.description)
        ? esc(t.description)
        : `${t.needsRepair ? "Needs attention · " : ""}${esc(surfaceText(t))}${t.source === "cli" ? " · from folder" : ""}${t.chats ? " · " + t.chats + (t.chats === 1 ? " chat" : " chats") : ""}`,
    );
    li.changed = !!was && was !== kind;
    if (was !== kind) {
      $$(".end").innerHTML = !mine
        ? `<span class="plus">${I.plus}</span>`
        : `${panel ? "" : sp.button("", { kind: "small quiet", attrs: `data-run="${id}"` })}<button type="button" class="ib" data-menu="${id}" popovertarget="toolMenu" aria-expanded="false">${I.more}</button>`;
      if (was) {
        ease($$(".end"), { opacity: 0, transform: "scale(.9)" });
        ease($$("small"), { opacity: 0 });
      }
    }
    const action = $$(".end [data-run]");
    if (action) {
      const label = on ? "Pause" : "Start";
      put(action, label);
      action.setAttribute("aria-label", label + " " + t.name);
    }
    $$(".ib")?.setAttribute("aria-label", `More for ${t.name}`);
  }
  function toolMenu(id) {
    const t = S.tools[id],
      item = (attr, label, kind = "") =>
        `<li><button type="button" ${attr}="${esc(id)}" class="${kind}">${label}</button></li>`;
    $("#toolMenu").innerHTML =
      `${t.description ? `<p>${esc(t.description)}</p>` : ""}<ul>${item("data-edit", t.linked ? "Customize" : t.source === "cli" ? "Edit a copy in chat" : "Edit in chat")}${S.running[id] && t.surface === "panel" ? item("data-end", "Stop") : ""}${item("data-code", "View code")}${t.source === "cli" ? "" : item("data-delete", t.linked ? "Remove" : "Delete", "danger")}</ul>`;
  }
  function renderTools(view) {
    const fresh = !$("#tools");
    if (fresh) {
      view.innerHTML = toolsShell();
      $(".find input").oninput = () => {
        // The rows answer each key at once.
        const still = S.still;
        S.still = true;
        render();
        S.still = still;
      };
    }
    const list = $("#library"),
      focused = document.activeElement;
    const all = Object.values(S.tools).sort(
      (a, b) => b.updatedAt - a.updatedAt,
    );
    const search = $(".find input"),
      query = search.value.trim();
    search.parentElement.hidden = all.length < FEW && !query;
    // Ready to type, as in the chat menu.
    if (fresh && !search.parentElement.hidden) search.focus();
    const found = (t) => !query || matchesWords(query, ...about(t));
    const mine = all.filter(found);
    // A ready-made one is not offered next to a tool of the same name.
    const plain = (name) => name.trim().toLowerCase(),
      have = new Set(all.map((t) => plain(t.name)));
    const ready = S.templates
      .map((t) => ({ ...t, id: "template:" + t.file }))
      .filter((t) => !S.tools[t.id] && !have.has(plain(t.name)))
      .filter(found);
    $("#tools").classList.toggle("none", !all.length);
    $("#blank").classList.toggle("open", !all.length);
    $("#nothing").textContent =
      query && !mine.length && !ready.length ? "No matches" : "";

    const rows = new Map(
      [...list.children]
        .filter((li) => li.dataset.key)
        .map((li) => [li.dataset.key, li]),
    );
    const before = new Map(
      [...rows.values()].map((li) => [li, li.getBoundingClientRect().top]),
    );
    const wanted = [...mine, ...ready],
      keys = new Set(wanted.map((t) => t.id));
    for (const [key, li] of rows) if (!keys.has(key)) leaveRow(li);
    wanted.forEach((t, i) => {
      const li = rows.get(t.id) || toolRow(t.id),
        at = [...list.children].filter((n) => n.dataset.key)[i];
      if (at !== li) list.insertBefore(li, at || null);
      fillRow(li, t, i < mine.length);
    });
    const firstTemplate = list.querySelector("[data-key][data-kind=ready]");
    const heading = list.querySelector(".templates");
    if (!firstTemplate) heading?.remove();
    else if (heading?.nextElementSibling !== firstTemplate) {
      const label = heading ?? document.createElement("li");
      label.className = "templates";
      label.innerHTML = "<h2>Templates</h2>";
      list.insertBefore(label, firstTemplate);
    }
    if (focused !== document.activeElement && focused?.isConnected)
      focused.focus({ preventScroll: true, focusVisible: false });

    wanted.forEach((t, i) => {
      const li = list.querySelector(`[data-key="${CSS.escape(t.id)}"]`);
      if (!before.has(li)) {
        // The whole list trickles in once per panel; after that the view arrives as one piece.
        if (!fresh || !S.seenTools)
          ease(
            li,
            { opacity: 0, transform: "translateY(8px)" },
            { duration: 420, delay: fresh ? 60 + Math.min(i, 8) * 30 : 0 },
          );
        return;
      }
      if (li.moving?.playState === "running" && li.heading === li.offsetTop)
        return; // already on its way there
      li.moving?.cancel();
      li.heading = li.offsetTop;
      const by = before.get(li) - li.getBoundingClientRect().top;
      if (Math.abs(by) <= 1 || S.still || calm.matches)
        return li.classList.remove("lift");
      li.moving = li.animate(
        [{ transform: `translateY(${by}px)` }, { transform: "none" }],
        { duration: 380, easing: MOVE },
      );
      if (li.changed) li.classList.add("lift"); // the row that was added or removed passes over the others
      li.moving.onfinish = () => li.classList.remove("lift");
    });
    if (fresh && wanted.length) S.seenTools = true;
  }
  // Fades where it stood while the rows below close the gap.
  function leaveRow(li) {
    // Keep the keyboard in the list when the row it was on goes away.
    if (li.contains(document.activeElement))
      (li.nextElementSibling ?? li.previousElementSibling)
        ?.querySelector("button")
        ?.focus({ preventScroll: true, focusVisible: S.still });
    if (S.still) return li.remove();
    li.style.top = li.offsetTop + "px";
    delete li.dataset.key;
    li.classList.add("gone");
    li.inert = true;
    li.animate(
      [
        {},
        calm.matches ? { opacity: 0 } : { opacity: 0, transform: "scale(.98)" },
      ],
      { duration: 140, easing: "ease", fill: "forwards" },
    );
    setTimeout(() => li.remove(), 140);
  }

  function click(e) {
    const b = e.target.closest("button");
    if (!b || b.disabled) return;
    S.still = !e.detail;
    const d = b.dataset;
    if (d.menu) {
      for (const other of view.querySelectorAll("#library .ib"))
        other.style.anchorName = "";
      b.style.anchorName = "--tool";
      toolMenu((S.menu = d.menu));
      return;
    }
    // Deleting can be undone. Removing an app from a link also ends its sign-in.
    if (d.delete && S.tools[d.delete]?.linked && !d.sure) {
      b.dataset.sure = "1";
      b.textContent = b.textContent + " it?";
      return;
    }
    if (menu.matches(":popover-open")) menu.hidePopover();
    const key = ["new", "detail", "code", "edit", "delete", "end", "template", "run"].find((k) =>
      Object.hasOwn(d, k),
    );
    if (key) action(key, d[key]);
  }
  menu.ontoggle = () => {
    for (const b of view.querySelectorAll("#library .ib"))
      b.setAttribute(
        "aria-expanded",
        menu.matches(":popover-open") && b.dataset.menu === S.menu,
      );
  };
  view.addEventListener("click", click);
  main.addEventListener("keydown", (e) => {
    if (e.target.closest(".find, .t"))
      walkRows(e, $(".find input"), "#library [data-key] .t");
  });
  async function load() {
    const files = await (await fetch("templates/index.json")).json();
    S.templates = await Promise.all(
      files.map(async (file) => {
        const html = await (await fetch("templates/" + file)).text();
        return { file, html, ...parseTool(html) };
      }),
    );
    render();
  }
  load().catch(report);
  return {
    render(tools, running) {
      if (menu.matches(":popover-open") && !tools[S.menu]) menu.hidePopover();
      S.tools = tools;
      S.running = running;
      render();
    },
    destroy() {
      S.view = null;
      view.removeEventListener("click", click);
      view.replaceChildren();
    },
  };
}
