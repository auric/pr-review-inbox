// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// part-session.md section 9.4 (AC-B253): each reason kind and cause has a primary exit, each exit names a route of routes.ts or a
// new route of section 9.3.6, and old blocked_json rows still parse.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { taskRepoAskInput, taskResumeInput, taskSkipCheckInput } from "../../src/shared/dto";
import {
  BLOCKED_CAUSES,
  BLOCKED_KINDS,
  REASON_EXITS,
  type ReasonExit,
  repoAskText,
  SKIP_STOPS,
  stepDetail,
  taskBlocked,
} from "../../src/shared/task";

console.log(`reasons.test.ts imported from ${Bun.resolveSync("../../src/shared/task", import.meta.dir)}`);

const routesFile = join(import.meta.dir, "../../src/server/tasks/routes.ts");
// Each `.post("/path"` or `.post(\n "/path"` of routes.ts, as "POST /path".
const ROUTES = new Set(
  [...readFileSync(routesFile, "utf8").matchAll(/\.(get|post|put|delete|patch)\(\s*"([^"]+)"/g)].map(
    ([, m, path]) => `${(m as string).toUpperCase()} ${path}`,
  ),
);
// part-session.md section 9.3.6: the new routes, and the package that adds each. ps4-plan.md WP-4 built hold, skip, and restart.
const NEW_ROUTES: Record<string, string> = {};
// The kinds that have a cause in the table of section 9.4.
const CAUSED = ["question", "red", "denied_path", "error", "budget", "size", "stuck"];

const entries = Object.entries(REASON_EXITS) as [string, { primary: ReasonExit; other: ReasonExit[] }][];

describe("REASON_EXITS (part-session.md section 9.4)", () => {
  test("the routes of routes.ts are read", () => {
    expect(ROUTES.has("POST /tasks/:id/resume")).toBe(true);
    expect(ROUTES.has("POST /tasks/:id/allow")).toBe(true);
    expect(ROUTES.size).toBeGreaterThan(30);
  });

  test("each kind has an entry; each key is a kind, with a known cause for a kind that has causes", () => {
    const kinds = new Set(entries.map(([key]) => key.split("/")[0]));
    expect(BLOCKED_KINDS.filter((k) => !kinds.has(k))).toEqual([]);
    for (const [key] of entries) {
      const [kind, cause] = key.split("/");
      expect({ key, kind: (BLOCKED_KINDS as readonly string[]).includes(kind as string) }).toEqual({ key, kind: true });
      if (CAUSED.includes(kind as string))
        expect({ key, cause: (BLOCKED_CAUSES as readonly string[]).includes(cause as string) }).toEqual({ key, cause: true });
      // usage/armed: the usage reason with armed true, not a cause.
      else expect({ key, cause: cause ?? null }).toEqual({ key, cause: kind === "usage" && cause ? "armed" : null });
    }
    // Every cause belongs to an entry.
    const causes = new Set(entries.map(([key]) => key.split("/")[1]));
    expect(BLOCKED_CAUSES.filter((c) => !causes.has(c))).toEqual([]);
  });

  test("large-repos.md table 7.2: a stored reason with the old cause large_repos keeps its kind and text and has no cause", () => {
    const old = { kind: "size", cause: "large_repos", step: null, text: "Needs you: x." };
    expect(taskBlocked.parse(old)).toEqual({ kind: "size", step: null, text: "Needs you: x." });
  });

  test("each reason has a primary exit, and each exit names a route or a driver", () => {
    for (const [key, { primary, other }] of entries) {
      expect({ key, primary: typeof primary.label }).toEqual({ key, primary: "string" });
      for (const e of [primary, ...other]) {
        if ("app" in e) {
          expect({ key, app: ["loop", "timer"].includes(e.app) }).toEqual({ key, app: true });
          continue;
        }
        if (ROUTES.has(e.route)) {
          // An exit on a route that exists is planned only for its new option.
          if (e.planned) expect({ key, label: e.label, option: typeof e.option }).toEqual({ key, label: e.label, option: "string" });
        } else {
          // A route that routes.ts does not have must be a new route of section 9.3.6, with the package that adds it.
          expect({ key, route: e.route, known: e.route in NEW_ROUTES }).toEqual({ key, route: e.route, known: true });
          expect({ key, route: e.route, planned: e.planned }).toEqual({ key, route: e.route, planned: NEW_ROUTES[e.route] });
        }
      }
    }
  });

  test("AC-B354: no exit is planned; each option of an exit parses in taskResumeInput", () => {
    const exits = entries.flatMap(([, x]) => [x.primary, ...x.other]);
    expect(exits.filter((e) => "planned" in e && e.planned)).toEqual([]);
    const options = new Set(exits.flatMap((e) => ("option" in e && e.option ? [e.option] : [])));
    // fix-setup-checks.md section 5.3: repair is "Let Claude find a fix", built with WP-FS4, so it is no planned exit.
    // CHECK_STOPS: checks is "Run the checks again", which starts no fix run.
    expect([...options].sort()).toEqual(["checks", "disarm", "leave", "part", "repair", "without"]);
    // part is the input field part, which names a task_part ID. repair takes the part of its reason.
    for (const option of options) {
      const input = option === "part" ? { part: 1 } : option === "repair" ? { option, part: 1 } : { option };
      expect([option, taskResumeInput.safeParse({ version: 1, ...input }).success]).toEqual([option, true]);
    }
  });

  // ps5-plan.md D2 (AC-B376): option setup takes part. part alone names a held part. task-commands.md section 3.5 adds checks with a part.
  test("AC-B376: option setup needs a part; checks may take a part; a part with any other option does not parse", () => {
    const ok = (o: object) => taskResumeInput.safeParse({ version: 1, ...o }).success;
    expect(ok({ option: "setup", part: 2 })).toBe(true);
    expect(ok({ option: "setup" })).toBe(false);
    expect(ok({ part: 2 })).toBe(true);
    // ps5-plan.md section 11 item 8: the option start-step-again is gone.
    expect(ok({ option: "start-step-again" })).toBe(false);
    for (const option of ["leave", "disarm", "without", "checks"]) {
      expect([option, ok({ option })]).toEqual([option, true]);
      expect([option, ok({ option, part: 2 })]).toEqual([option, option === "checks"]);
    }
    // fix-setup-checks.md section 5.3: option repair needs a part too.
    expect([ok({ option: "repair", part: 2 }), ok({ option: "repair" })]).toEqual([true, false]);
  });

  test("skip-check.md section 5: exactly the reasons of SKIP_STOPS have the exit Skip for this part", () => {
    const has = entries.filter(([, e]) => e.other.some((x) => x.label === "Skip for this part")).map(([key]) => key);
    expect(has.sort()).toEqual([...SKIP_STOPS].sort());
    const input = { version: 1, command: "u" };
    const parses = (o: object) => taskSkipCheckInput.safeParse({ ...input, ...o }).success;
    expect([parses({ skip: true, step: 2 }), parses({ skip: false }), parses({ skip: true }), parses({ step: 2 })]).toEqual([
      true,
      true,
      false,
      false,
    ]);
    // A row from before the skips.
    const old = stepDetail.parse({ commands: [{ name: "test", argv: ["t"], exit: 1, ms: 1, tail: "" }] });
    expect([old.skips, old.commands[0]?.userSkip, old.commands[0]?.before]).toEqual([[], undefined, undefined]);
  });

  test("Stop is an exit of every reason but red/update and held; a driver takes the primary exit only of slot and armed usage", () => {
    const stops = entries.filter(([, x]) => [x.primary, ...x.other].some((e) => "route" in e && e.route === "POST /tasks/:id/stop"));
    expect(entries.map(([k]) => k).filter((k) => !stops.some(([s]) => s === k))).toEqual(["red/update", "held"]);
    expect(entries.filter(([, x]) => "app" in x.primary).map(([k]) => k)).toEqual(["slot", "usage/armed"]);
  });
});

describe("a repository request (add-repo.md section 5)", () => {
  test("the route input: refuse, add with and without a base; a bad name, branch, or choice does not parse", () => {
    const ok = (o: object) => taskRepoAskInput.safeParse({ version: 1, step: 4, ...o }).success;
    const add = { choice: "add", project: "PROJ", repo: "lib" };
    expect([ok({ choice: "refuse" }), ok(add), ok({ ...add, base: "release/2.1" })]).toEqual([true, true, true]);
    for (const bad of [
      {},
      { choice: "skip" },
      { choice: "add" },
      { ...add, repo: "../lib" },
      { ...add, project: "https://git.example" },
      { ...add, base: "a..b" },
      { ...add, base: "" },
      { ...add, step: 0 },
    ])
      expect([bad, ok(bad)]).toEqual([bad, false]);
  });

  test("the texts of the reason, and an old step row without a request", () => {
    expect(repoAskText("PROJ/lib")).toBe("Needs you: Claude needs another repository: PROJ/lib.");
    expect(REASON_EXITS.repo.primary.label).toBe("Add the repository");
    expect(stepDetail.parse({}).repoAsk).toBeNull();
  });
});

describe("taskBlocked (part-session.md section 9.4, storage rules 2 and 5)", () => {
  test("an old row with no cause parses, and the legacy kinds stay", () => {
    for (const kind of ["budget", "size", "push", "question"])
      expect(taskBlocked.safeParse({ kind, step: 3, text: "Old." }).success).toBe(true);
  });

  test("the new kinds and fields parse; an unknown cause or kind does not", () => {
    expect(taskBlocked.parse({ kind: "usage", step: 4, text: "Limit.", resumeAt: 1_700_000_000_000, armed: true })).toEqual({
      kind: "usage",
      step: 4,
      text: "Limit.",
      resumeAt: 1_700_000_000_000,
      armed: true,
    });
    for (const kind of ["held", "stuck", "unfinished"]) expect(taskBlocked.safeParse({ kind, step: null, text: "x" }).success).toBe(true);
    expect(taskBlocked.safeParse({ kind: "stuck", step: 1, text: "x", cause: "stall" }).success).toBe(true);
    // An unknown cause drops to the no-cause path, so the reason text stays visible.
    expect(taskBlocked.parse({ kind: "stuck", step: 1, text: "x", cause: "nap" })).toEqual({ kind: "stuck", step: 1, text: "x" });
    expect(taskBlocked.safeParse({ kind: "pause", step: 1, text: "x" }).success).toBe(false);
  });
});
