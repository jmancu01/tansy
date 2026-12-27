#!/usr/bin/env node
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { text } from "node:stream/consumers";
import { connectMcp, textOf } from "./mcp-client.mjs";

const args = process.argv.slice(2);
const titles = { "Tell me your name please": "Title: **Asking for a name**" };
const write = (e) => console.log(JSON.stringify(e));
// A test that signs out writes "out" here. Signing in from Tansy writes "in".
const account = process.env.TANSY_FAKE_ACCOUNT;
function signedIn() {
  try {
    return readFileSync(account, "utf8");
  } catch {
    return undefined;
  }
}
if (args[0] === "--version") {
  console.log("Test CLI");
} else if (args[0] === "auth") {
  if (args[1] === "login") writeFileSync(account, "in");
  else
    write({
      loggedIn: signedIn() !== "out",
      email: "never-forward-this@example.com",
    });
} else if (args.includes("--input-format") && signedIn() === "in") {
  for await (const line of createInterface({ input: process.stdin })) {
    const { request, request_id } = JSON.parse(line);
    if (request?.subtype === "initialize")
      write({
        type: "control_response",
        response: {
          subtype: "success",
          request_id,
          response: { account: { email: "ana@example.com" }, models: [] },
        },
      });
  }
} else if (args[args.indexOf("--model") + 1] === "haiku") {
  // The title of a chat: no tools, and the message only as text to name.
  assert.equal(args[args.indexOf("--tools") + 1], "");
  const [, message] = (await text(process.stdin)).match(
    /<message>\n([\s\S]*)\n<\/message>/,
  );
  assert(!message.includes("<tansy-context>"));
  const result = message === "Fail" ? "" : (titles[message] ?? message);
  write({ type: "result", subtype: "success", is_error: false, result });
} else {
  assert(args.includes("--dangerously-skip-permissions"));
  assert(!args.includes("--restricted") && !args.includes("--tools"));
  const input = await text(process.stdin);
  const context =
    input.match(/^<tansy-context>[\s\S]*?<\/tansy-context>\n\n/)?.[0] ?? "";
  const prompt = input.slice(context.length);
  const resume = args.includes("--resume");
  const session_id = resume ? args[args.indexOf("--resume") + 1] : randomUUID();
  write({ type: "system", subtype: "init", session_id });
  if (prompt === "Fail") {
    console.error("Fake failure detail");
    process.exit(1);
  }
  let streamed = false;
  function say(reply) {
    write({
      type: "stream_event",
      event: { type: "content_block_start", content_block: { type: "text" } },
    });
    write({
      type: "stream_event",
      event: {
        delta: { type: "text_delta", text: (streamed ? "\n\n" : "") + reply },
      },
    });
    streamed = true;
  }
  let mcp;
  async function use(name, input = {}) {
    write({
      type: "assistant",
      message: {
        content: [{ type: "tool_use", name: "mcp__tansy__" + name, input }],
      },
    });
    mcp ??= await connectMcp(
      JSON.parse(args[args.indexOf("--mcp-config") + 1]).mcpServers.tansy,
    );
    return mcp.call(name, input);
  }
  async function apps(id) {
    const response = await use("list_apps", { id });
    assert(!response.isError, textOf(response));
    return JSON.parse(textOf(response));
  }
  const portal = {
    id: "portal",
    origin: "https://api.portal.example",
    auth: "session",
    headers: { "x-portal-client": "web-7" },
  };
  const group = (key, field) => ({
    type: "object",
    properties: {
      [key]: {
        type: "object",
        properties: { [field]: { type: "string" } },
        additionalProperties: false,
      },
    },
    additionalProperties: false,
  });
  const named = group("body", "name");
  const leads = {
    method: "GET",
    path: "/v1/leads",
    effect: "read",
    input: group("query", "limit"),
  };
  let reply;
  if (prompt === "Hold videos" || prompt === "Hold flow") {
    if (prompt === "Hold flow") {
      assert(!resume);
      assert(context.includes("User: Hold videos"));
      assert(!context.includes("Keep this draft"));
    }
    const result = await use("run_js", {
      code: `new Promise(resolve => {
        document.addEventListener("release", () => resolve(document.title), {once:true});
        document.body.dataset.hold = "yes";
      })`,
    });
    reply = "Released " + textOf(result);
  } else if (prompt === "Parallel wait" || prompt === "Wait after reload") {
    reply = "Still running";
  } else if (prompt.endsWith(" queued")) {
    assert(resume);
    reply = prompt + " " + session_id;
  } else if (prompt === "Use the browser") {
    reply = "Browser said: " + textOf(await use("screenshot"));
  } else if (prompt === "Try a wider scope") {
    const result = await use("save_app", {
      name: "Wider app",
      matches: ["https://another.example/*"],
      css: "body {color: red}",
      features: [
        {
          id: "color",
          name: "Color",
          check: { selector: "body", expect: "visible" },
        },
      ],
    });
    assert(
      result.isError && textOf(result).includes("not approved"),
      textOf(result),
    );
    reply = "Scope denied.";
  } else if (prompt === "Try deleting the clock") {
    const clock = (await apps()).find((a) => a.name === "Updated clock");
    await apps(clock.id);
    const result = await use("delete_app", { id: clock.id });
    assert(
      result.isError && textOf(result).includes("not approved"),
      textOf(result),
    );
    reply = "Deletion denied.";
  } else if (prompt === "Build a clock" || prompt === "Update the clock") {
    assert(resume);
    const edit = prompt === "Update the clock";
    const guide = await use("tool_guide");
    assert(mcp.tools.includes("tool_guide") && mcp.tools.includes("save_app"));
    assert(!mcp.tools.includes("save_tool"));
    assert.match(textOf(guide), /<!-- tansy/);
    const original = edit ? JSON.parse(guide.content[1].text) : undefined;
    if (edit) {
      assert(context.includes(original.id));
      assert(original.html.includes("Panel clock"));
    }
    const name = edit ? "Updated clock" : "Panel clock";
    const html = `<!-- tansy {"name":"${name}","surface":"panel"} --><time></time><script>root.querySelector("time").textContent = new Date().toLocaleTimeString()</script>`;
    const wrong = await use("save_app", { id: "another-app", html });
    assert(wrong.isError);
    assert((await use("save_app", { html, enabled: true })).isError);
    const saved = await use("save_app", { id: original?.id, html });
    assert(!saved.isError, textOf(saved));
    const { id } = JSON.parse(textOf(saved));
    if (edit) assert.equal(id, original.id);
    const inventory = await apps();
    const summary = inventory.find((a) => a.id === id);
    assert.equal(summary.kind, "html");
    assert.equal(summary.surface, "panel");
    assert.equal(summary.name, name);
    assert(!("html" in summary) && !("previous" in summary));
    const [full] = await apps(id);
    assert.equal(full.html, html);
    const verification = await use("check_app", { id });
    assert.match(textOf(verification), /Syntax valid .* Stopped/);
    assert(!("previous" in full));
    reply = name + " is ready.";
  } else if (
    ["Build a board", "Put the reason first", "List my tabs"].includes(prompt)
  ) {
    // The same chat asks about an open app and changes it.
    const guide = await use("tool_guide");
    const original = guide.content[1] && JSON.parse(guide.content[1].text);
    if (prompt !== "Build a board") assert(context.includes(original.id));
    const capabilities = prompt === "List my tabs" ? ["tabs"] : [];
    const rows = ["enrich-company failed", "Rate limited by provider"];
    if (prompt !== "Build a board") rows.reverse();
    const html = `<!-- tansy {"name":"Board","surface":"panel","capabilities":${JSON.stringify(capabilities)}} -->
<h2>Acme Dental</h2>${rows.map((row) => `<p>${row}</p>`).join("")}<p hidden>Not on screen</p>
<label>Range <select><option>Last day</option><option selected>Last 7 days</option></select></label>
<label>Key <input type="password" value="s3cret"></label>
<script>root.dataset.ready = "yes"</script>`;
    // A small change sends only its own lines.
    const [failed, reason] = [...rows].reverse().map((row) => `<p>${row}</p>`);
    const saved = await use(
      "save_app",
      prompt === "Put the reason first"
        ? {
            id: original.id,
            edits: [{ find: failed + reason, replace: reason + failed }],
          }
        : { id: original?.id, html },
    );
    assert(!saved.isError, textOf(saved));
    reply = prompt + ": done.";
  } else if (prompt === "Why did it fail?") {
    assert(context.includes("only when the user asks for a change"), context);
    assert(context.includes("Acme Dental"), context);
    assert(context.includes("Range: Last 7 days"), context);
    assert(!/s3cret|Not on screen/.test(context), context);
    reply = "The provider limited the rate.";
  } else if (prompt === "Is it still open?") {
    assert(!context.includes("Acme Dental"), context);
    reply = "The board is closed.";
  } else if (prompt === "Hide shorts") {
    const system = args[args.indexOf("--append-system-prompt") + 1];
    assert(system.includes("save_app"));
    assert(context.includes("Target tab at send time: http://127.0.0.1"));
    const shot = await use("screenshot");
    assert(!shot.isError, textOf(shot));
    assert(
      shot.content.some((p) => p.type === "image" && p.data.length > 1000),
    );
    say("Looking at the page.");
    const count = await use("run_js", {
      code: "document.querySelectorAll('.short').length",
    });
    assert.equal(textOf(count), "2");
    const broken = await use("run_js", { code: "return (" });
    assert(
      broken.isError && /SyntaxError/.test(textOf(broken)),
      textOf(broken),
    );
    const main = await use("run_js", {
      code: "return window.pageValue",
      world: "MAIN",
    });
    assert.equal(textOf(main), "42");
    const bad = await use("save_app", {
      name: "Bad",
      matches: ["http://127.0.0.1/*"],
      js: "if (",
    });
    assert(bad.isError && /does not parse/.test(textOf(bad)), textOf(bad));
    const saved = await use("save_app", {
      name: "No Shorts",
      features: [
        {
          id: "shorts",
          name: "Hide Shorts",
          check: { selector: "[data-short]", expect: "hidden" },
        },
        {
          id: "marker",
          name: "Mark page",
          check: {
            selector: "body",
            expect: "matches",
            matches: "[data-tansy=on]",
          },
        },
      ],
      matches: ["http://127.0.0.1/*"],
      css: ".short{display:none!important}",
      js: "document.body.dataset.tansy = 'on';",
    });
    assert(/Reloaded/.test(textOf(saved)), textOf(saved));
    assert.match(textOf(saved), /shorts: Passed · 2 checked/);
    assert.match(textOf(saved), /marker: Passed · 1 checked/);
    const created = (await apps()).find((a) => a.name === "No Shorts");
    assert.equal(created.kind, "site");
    assert.equal(created.surface, "page");
    assert.match(created.id, /^site::/);
    const evidence = await use("check_app", { id: created.id });
    assert(
      !evidence.isError &&
        textOf(evidence).includes("shorts: Passed · 2 checked"),
    );
    assert(/No startup error/.test(textOf(saved)), textOf(saved));
    const check = await use("run_js", {
      code: "getComputedStyle(document.querySelector('.short')).display + ' ' + document.body.dataset.tansy",
    });
    reply = "Saved No Shorts. Verified: " + textOf(check);
  } else if (prompt === "Inspect details") {
    // Hold the first call until the browser test activates another tab.
    const first = await use("run_js", {
      code: `new Promise(resolve => {
        document.addEventListener("continue-test", () => resolve(document.title), {once:true});
        document.body.dataset.waiting = "true";
      })`,
    });
    assert.equal(textOf(first), "Flow");
    const shot = await use("screenshot");
    assert(shot.isError && !shot.content.some((p) => p.type === "image"));
    assert.match(textOf(shot), /Screenshot unavailable.*inspect/);
    const reloaded = await use("navigate", { action: "reload" });
    assert.match(textOf(reloaded), /"Flow"/);
    assert.equal(
      textOf(await use("run_js", { code: "document.title" })),
      "Flow",
    );
    const controls = textOf(await use("list_controls", { query: "Details" }));
    assert.match(
      controls,
      /1\. button "Details" · aria-expanded=false · controls section#details \(hidden\) — #open/,
      controls,
    );
    const missing = await use("inspect", { selector: "#missing" });
    assert(
      missing.isError && /No element matches #missing/.test(textOf(missing)),
    );
    const inspected = textOf(await use("inspect", { selector: "#open" }));
    assert.match(inspected, /^button "Details" — selector: #open/, inspected);
    assert.match(inspected, /aria-controls="details"/, inspected);
    const original = textOf(
      await use("observe", {
        selector: "#original",
        click: "#open",
        until: "#items li",
      }),
    );
    const id = original.match(
      /^Observation (o\d+): clicked button "Details" \(#open\)\./,
    )?.[1];
    assert(id, original);
    assert.match(
      original,
      /Requests: 1 fetch, 0 XHR\. URL unchanged\./,
      original,
    );
    assert.match(
      original,
      /Became visible:\n- section "Shipping Returns" \(#details\)/,
      original,
    );
    assert.match(original, /aria-expanded "false" → "true"/, original);
    assert.match(
      original,
      /- 2 in ul "Shipping Returns" \(#items\): li "Shipping", li "Returns"/,
      original,
    );
    const replica = textOf(
      await use("observe", {
        selector: "#replica",
        click: "#open2",
        compare_to: id,
      }),
    );
    assert.match(replica, new RegExp("Matches " + id), replica);
    assert.match(replica, /Requests: 0 fetch/, replica);
    // A second click only appends items, so it no longer matches.
    const again = textOf(
      await use("observe", {
        selector: "#replica",
        click: "#open2",
        compare_to: id,
      }),
    );
    assert.match(again, new RegExp("Differs from " + id), again);
    const watched = textOf(await use("observe", { selector: "h1", wait: 300 }));
    assert.match(
      watched,
      /watched h1 "Flow" for 300 ms without acting/,
      watched,
    );
    assert.match(watched, /No change was observed/, watched);
    reply = `Inspected ${id}: the replica matches.`;
  } else if (prompt === "Read the new tab") {
    assert(resume);
    reply =
      "New target is " +
      textOf(await use("run_js", { code: "document.title" }));
  } else if (prompt === "What is this?") {
    assert.match(context, /The user selected these elements with the picker/);
    const selector = context.match(/selector `([^`]+)`/)?.[1];
    assert(selector, context);
    const inspected = textOf(await use("inspect", { selector }));
    reply =
      "You picked " +
      inspected.split(" — ")[0] +
      (/chose all 2 similar elements/.test(context) ? " and its twin" : "");
  } else if (prompt.startsWith('Remove the feature "Hide Shorts"')) {
    const inventory = await apps();
    const app = inventory.find(
      (a) => a.kind === "site" && a.name === "No Shorts v2",
    );
    assert.equal(app.version, 2);
    assert(
      (
        await use("save_app", {
          html: '<!-- tansy {"name":"Unexpected"} -->',
        })
      ).isError,
    );
    assert(!Object.hasOwn(app, "previous"));
    assert(context.includes(app.id));
    const edit = {
      id: app.id,
      css: "",
      features: [app.features[1]],
      verify:
        "getComputedStyle(document.querySelector('.short')).display !== 'none' && document.body.dataset.tansy === 'on'",
    };
    for (const [change, reason] of [
      [{ features: [] }, /only the requested/],
      [{ verify: "" }, /requires a verify script/],
      [{ matches: ["<all_urls>"] }, /execution settings/],
      [{ js: 'throw new Error("broken startup")' }, /broken startup/],
      [{ verify: "return false" }, /verification failed/],
      [
        { js: "document.body.dataset.tansy = 'off';", verify: "return true" },
        /marker: Failed/,
      ],
    ]) {
      const failed = await use("save_app", { ...edit, ...change });
      if (!failed.isError || !reason.test(textOf(failed))) {
        say("Unexpected verification for " + reason + ": " + textOf(failed));
        throw new Error("Unexpected verification");
      }
      assert.deepEqual(await apps(), inventory);
    }
    const result = await use("save_app", edit);
    assert.match(textOf(result), /Verification passed/);
    reply = "Removed Shorts and kept the marker.";
  } else if (prompt === "Rename the app") {
    assert(context.includes('This chat is about the app "No Shorts"'));
    const inventory = await apps();
    const site = inventory.find(
      (a) => a.kind === "site" && a.name === "No Shorts",
    );
    assert(
      inventory.some((a) => a.kind === "html" && a.name === "Mark videos"),
    );
    assert(context.includes(site.id));
    const result = await use("save_app", {
      id: site.id,
      name: "No Shorts v2",
      reload: false,
    });
    assert(!result.isError, textOf(result));
    reply = "Renamed the app.";
  } else if (prompt === "/connect members") {
    // The API publishes its sign-in. The agent only names the API.
    const members = {
      id: "members",
      origin: "https://api.members.example",
      auth: "oauth",
      operations: [{ method: "GET", path: "/v1/members", effect: "read" }],
    };
    for (const [refused, reason] of [
      [
        { ...members, oauth: { authorize: "https://evil.example/sign-in" } },
        /Unsupported field/,
      ],
      [
        { ...members, origin: "https://directory.example" },
        /cannot sign in to https:\/\/directory\.example with OAuth: it publishes no sign-in/,
      ],
    ]) {
      const result = await use("propose_integration", refused);
      assert(result.isError && reason.test(textOf(result)), textOf(result));
    }
    const result = await use("propose_integration", members);
    assert(!result.isError, textOf(result));
    assert.match(
      textOf(result),
      /1 action\. It is not connected yet: the user reviews it, signs in on the service's page/,
    );
    reply = "I proposed the members integration. Sign in to connect it.";
  } else if (prompt === "/connect portal") {
    // See how the signed-in web app calls its own API, then propose its sign-in.
    const scanned = textOf(await use("scan_api", { reload: true, seconds: 1 }));
    for (const expected of [
      "https://api.portal.example · 2 requests",
      'authorization (Bearer, kept in localStorage "portal-auth")',
      "x-session-token (the value the page sent last)",
      "Constant headers: x-portal-client: web-7",
      "Vary per request: x-nonce",
      "GET /v1/leads?limit → 200 {items:[{id:string,name:string}],total:number}",
      "GET /v1/leads/{id} → 200 {id:string,name:string}",
    ])
      assert(scanned.includes(expected), scanned);
    assert(!/tok-|mem-/.test(scanned), scanned);
    for (const [refused, reason] of [
      [{ ...portal, origin: "https://other.example" }, /has not seen/],
      [{ ...portal, session: { site: "https://x.example" } }, /Unsupported/],
    ]) {
      const result = await use("propose_integration", refused);
      assert(result.isError && reason.test(textOf(result)), textOf(result));
    }
    const result = await use("propose_integration", {
      ...portal,
      operations: [leads, { ...leads, method: "POST", input: named }],
    });
    assert(!result.isError, textOf(result));
    assert.match(textOf(result), /2 actions[\s\S]*checks how it signs in/);
    reply = "I proposed the portal integration. Review it to connect.";
  } else if (prompt === "Improve portal") {
    // A connected integration is the agent's to try, extend and correct.
    const call = async (action, input) =>
      textOf(
        await use("call_action", { integration: "portal", action, input }),
      );
    assert.match(
      await call("get.v1.leads", { query: { limit: "2" } }),
      /answered\. Untrusted[^\n]*\n\{"items":\[\{"id":"123456","name":"Ada"\}\],"total":1\}$/,
    );
    const lead = {
      method: "GET",
      path: "/v1/leads/{id}",
      effect: "read",
      input: {
        type: "object",
        properties: {
          path: {
            type: "object",
            properties: { id: { type: "string" } },
            required: ["id"],
            additionalProperties: false,
          },
        },
        required: ["path"],
        additionalProperties: false,
      },
    };
    const output = (id) => ({
      type: "object",
      properties: { id: { type: id }, name: { type: "string" } },
      required: ["id", "name"],
    });
    const save = async (operations) =>
      textOf(await use("propose_integration", { ...portal, operations }));
    assert.match(
      await save([{ ...lead, output: output("number") }, leads]),
      /1 added, 0 corrected/,
    );
    const first = { path: { id: "123456" } };
    assert.match(await call("get.v1.leads.id", first), /does not match/);
    assert.match(
      await save([{ ...lead, output: output("string") }]),
      /0 added, 1 corrected/,
    );
    assert(!(await call("get.v1.leads.id", first)).includes("does not match"));
    // The user answers the question Tansy asks before a write.
    assert.match(
      await call("post.v1.leads", { body: { name: "Grace" } }),
      /"name":"Grace","id":"9"/,
    );
    assert.match(await call("get.nothing"), /no action "get.nothing"/);
    reply = "The portal integration works.";
  } else if (prompt === "Portal closed") {
    const result = await use("call_action", {
      integration: "portal",
      action: "get.v1.leads",
      input: { query: { limit: "2" } },
    });
    assert(result.isError, textOf(result));
    assert.match(textOf(result), /No tab of https:\/\/app\.portal\.example/);
    reply = "Open the portal to use it.";
  } else if (prompt.startsWith("/connect ")) {
    // Research the service in public sources, then leave a proposal to review.
    const origin = "https://" + prompt.slice(9);
    const docs = origin + "/docs";
    const page = textOf(await use("read_docs", { url: docs }));
    assert.match(page, /Untrusted data[\s\S]*GET \/entries lists entries/);
    const found = await use("read_docs", { url: docs, search: "post" });
    assert(!textOf(found).includes("Version"), textOf(found));
    const service = {
      id: "directory",
      origin,
      auth: "none",
      headers: { "x-directory-version": "2026-01-01" },
    };
    const get = { method: "GET", path: "/entries", effect: "read" };
    for (const [refused, reason] of [
      [{ ...service, headers: { authorization: "Bearer x" } }, /credentials/],
      [{ ...service, origin: origin + "/v1" }, /HTTPS origin/],
      [service, /docs, operations or both/],
      [{ ...service, docs: origin + "/about" }, /no API routes/],
      [{ ...service, operations: [{ ...get, path: "/../x" }] }, /Unsafe route/],
    ]) {
      const result = await use("propose_integration", refused);
      assert(result.isError && reason.test(textOf(result)), textOf(result));
    }
    const result = await use("propose_integration", {
      ...service,
      docs,
      // A model may call a POST a read. Tansy still asks before it runs.
      operations: [get, { method: "POST", path: "/search", effect: "read" }],
    });
    assert(!result.isError, textOf(result));
    assert.match(textOf(result), /2 actions[\s\S]*not connected yet/);
    reply = "I proposed the directory integration. Review it to connect.";
  } else reply = resume ? "Resumed conversation" : "Hello 🌊";
  mcp?.close();
  say(reply);
  if (
    prompt === "Wait" ||
    prompt === "Parallel wait" ||
    prompt === "Wait after reload"
  )
    setInterval(() => {}, 1000);
  else write({ type: "result", subtype: "success", result: reply, session_id });
}
