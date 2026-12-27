import assert from "node:assert/strict";
import test from "node:test";
import type { App } from "../shared/apps";
import type { CatalogApp } from "../shared/catalog";
import type { Evidence, Report } from "../shared/feature-checks";
import { appState, checked, fixError, problem } from "../entrypoints/sidepanel/app-state";

const app = {
  features: ["Hide banner", "Bigger prices", "Sticky cart"].map((name, i) => ({ id: "f" + i, name })),
} as App;
const site = { ...app, surface: "page" } as unknown as CatalogApp;
const report = (statuses: Evidence["status"][], extra: Partial<Report> = {}): Report => ({
  results: statuses.map((status, i) => ({ id: "f" + i, status, found: 1, failed: 0 })),
  runtimeError: false,
  failures: 0,
  updatedAt: 1,
  checkedAt: 1,
  ...extra,
});

test("an app only works when a check passed, and a failure waits to be confirmed", () => {
  const label = (r?: Report, on = true, fixing = false) => appState(site, on, r, fixing).label;
  assert.equal(label(), "Running");
  assert.equal(label(report(["unchecked", "unknown"])), "Running");
  assert.equal(label(report(["passed", "unchecked"])), "Working");
  assert.equal(label(report(["failed"], { failures: 2 })), "Checking…");
  assert.equal(label(report(["failed", "passed"], { failures: 3 })), "Needs attention");
  assert.equal(label(report(["failed"], { failures: 3 }), true, true), "Fixing with AI…");
  assert.equal(label(report(["passed"]), false), "Paused");
  assert.equal(appState({ surface: "panel" } as CatalogApp, false).label, "Not running");
});

test("what is wrong names the first feature and counts the rest", () => {
  assert.equal(problem(app, report(["failed", "passed"])), "Not working: Hide banner");
  assert.equal(problem(app, report(["passed", "failed", "failed"])), "Not working: Bigger prices and 1 more");
  assert.equal(problem(app, report([], { runtimeError: true })), "Not working: its code stops with an error");
});

test("what was checked counts only the features that could be", () => {
  assert.equal(checked(app, report(["passed", "unchecked", "failed"])), "2 of 3 features checked");
  assert.equal(checked(app, report(["unknown", "unchecked"])), "Nothing to check on this page");
  assert.equal(checked({ ...app, features: app.features.slice(1, 2) }, report(["passed"])), "Checked on this page");
});

test("a failed fix is told without the agent's details", () => {
  assert.match(fixError(new SyntaxError("Unexpected token")), /usable fix/);
  assert.match(fixError(new Error("App not saved. Feature verification failed. f3: Failed · 6 of 6")), /did not work on this page/);
  assert.equal(fixError(new Error("App not saved. The target page changed.")), "The target page changed.");
  assert.equal(fixError(new Error("Your usage limit was reached.")), "Your usage limit was reached.");
});
