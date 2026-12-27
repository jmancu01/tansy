import type { App } from "../../shared/apps";
import type { CatalogApp } from "../../shared/catalog";
import type { Report } from "../../shared/feature-checks";

// What a person reads about an app. The agent reads describeEvidence instead.
export type AppState = {
  label: string;
  tone?: "ok" | "warn";
  live?: boolean;
};

// A failure counts once the same result repeats, as in repair.ts.
export const needsRepair = (report?: Report) => (report?.failures ?? 0) >= 3;

export function appState(
  app: CatalogApp,
  on: boolean,
  report?: Report,
  fixing = false,
): AppState {
  if (!on)
    return { label: app.surface === "panel" ? "Not running" : "Paused" };
  if (fixing) return { label: "Fixing with AI…", live: true };
  if (needsRepair(report)) return { label: "Needs attention", tone: "warn" };
  if (report?.failures) return { label: "Checking…", live: true };
  // Only a check that passed says the app works. Otherwise it is just on.
  return report?.results.some((r) => r.status === "passed")
    ? { label: "Working", tone: "ok" }
    : { label: "Running", tone: "ok" };
}

export function problem(app: App, report: Report) {
  if (report.runtimeError) return "Not working: its code stops with an error";
  const [first, ...more] = report.results
    .filter((r) => r.status === "failed")
    .map((r) => app.features.find((f) => f.id === r.id)?.name ?? r.id);
  return `Not working: ${first}${more.length ? ` and ${more.length} more` : ""}`;
}

export function checked(app: App, report: Report) {
  const total = app.features.length;
  const done = report.results.filter(
    (r) => r.status === "passed" || r.status === "failed",
  ).length;
  if (!total) return report.runtimeError ? "Its code stops with an error" : "Its code runs without errors";
  if (!done) return "Nothing to check on this page";
  return total === 1 ? "Checked on this page" : `${done} of ${total} features checked`;
}

// The errors of a reply and of a save are written for the agent.
export function fixError({ name, message }: Error) {
  if (name === "SyntaxError" || message.includes("compatible repair"))
    return "The AI did not return a usable fix. The app did not change.";
  if (/^App not saved.*(verification failed|JavaScript)/s.test(message))
    return "The fix did not work on this page. The app did not change.";
  return message.replace(/^App not saved\. /, "");
}
