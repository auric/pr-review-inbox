// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The plan approval keeps its edits while the user looks at another task or PR (docs/plans/review-v2/spec.md section 6.12).
import { describe, expect, test } from "bun:test";
import type { TaskDto } from "../../src/shared/dto";
import { dropPlanForm, keepPlanForm, loadPlanForm, planFormKey } from "../../src/web/tasks/plan-form";
import { PLAN, task as sample, step } from "../support/task-samples";

console.log(`plan-form.test.ts imported from ${Bun.resolveSync("../../src/web/tasks/plan-form", import.meta.dir)}`);

type Plan = NonNullable<TaskDto["plan"]>;
const command = (id: string, name: string, argv: string[]): Plan["commands"][number] => ({
  id,
  name,
  kind: "test",
  argv,
  timeoutSec: 600,
  saved: false,
  unused: false,
  local: "runs",
});
const pattern = (id: string, p: string, saved = false) => ({ id, pattern: p, reason: "r", saved, warning: null });
const TESTS = command("new-1", "Tests", ["bun", "test"]);
const LINT = command("new-2", "Lint", ["bun", "run", "lint"]);
const starts = (...keys: string[]): Plan["starts"] =>
  keys.map((k, i) => ({ n: i + 1, keys: [k], start: "base", after: null, reason: "", skip: false, title: k, lines: 10 }));

let nextId = 1;
const task = (plan: Partial<Plan> = {}, o: { id?: number; run?: number; docs?: number } = {}) =>
  sample({
    id: o.id ?? nextId++,
    docs: { plan: "# Plan", version: o.docs ?? 1 },
    steps: [step({ id: o.run ?? 5, kind: "spec" })],
    plan: {
      ...PLAN,
      maxOpen: { value: 3, reason: "" },
      starts: starts("ABC-2", "ABC-3"),
      commands: [TESTS, LINT],
      allow: [pattern("new-1", "cargo *"), pattern("new-2", "npm *")],
      ...plan,
    },
  });
const changed = (t: TaskDto) => {
  const f = loadPlanForm(t);
  const form = {
    ...f,
    starts: f.starts.map((s) => (s.n === 2 ? { ...s, start: "stack" as const, after: "1" } : s)),
    track: { "ABC-3": 7 },
    maxOpen: "5",
    builds: "2",
    picked: new Set(["new-1"]),
    drafts: f.drafts.map((d) => (d.id === "new-1" ? { ...d, line: "bun test tests/web" } : d)),
    allowPicked: new Set(["new-2"]),
    allowDrafts: [...f.allowDrafts, { id: "new-u1", pattern: "make build", reason: "" }],
    warned: true,
    review: "spec-pr" as const,
  };
  keepPlanForm(t, form);
  return form;
};

describe("the kept form of the plan approval", () => {
  test("every edit, tick, and typed value comes back; another task has its own form", () => {
    const t = task();
    const form = changed(t);
    expect(loadPlanForm(t)).toEqual(form);
    expect(loadPlanForm(task()).allowPicked).toEqual(new Set(["new-1", "new-2"]));
  });

  test("an edit of the plan text or of the size raises docs.version, and an unticked pattern stays unticked", () => {
    const t = task();
    changed(t);
    expect(loadPlanForm(task({}, { id: t.id, docs: 2 })).allowPicked).toEqual(new Set(["new-2"]));
  });

  test("another task saved a pattern: the list and its IDs change, and each unticked pattern and command stays unticked", () => {
    const t = task();
    changed(t);
    const next = task(
      { commands: [LINT, TESTS], allow: [pattern("p9", "npm *", true), pattern("new-1", "cargo *"), pattern("new-2", "make *")] },
      { id: t.id },
    );
    const f = loadPlanForm(next);
    expect(f.allowPicked).toEqual(new Set(["p9", "new-2"]));
    expect(f.picked).toEqual(new Set(["new-1"]));
    expect(f.allowDrafts.map((d) => d.pattern)).toEqual(["npm *", "cargo *", "make *"]);
    // The parts did not change, so their starts stay.
    expect(f.starts[1]?.start).toBe("stack");
  });

  test("a plan edit that changes the parts starts the start picks again", () => {
    const t = task();
    changed(t);
    const f = loadPlanForm(task({ starts: starts("ABC-2") }, { id: t.id }));
    expect(f.starts).toEqual([{ n: 1, start: "base", after: null }]);
    expect(f.allowPicked).toEqual(new Set(["new-2"]));
  });

  test("a new plan of Claude starts fresh, also with the same docs.version and the same commands; so does the form after the approval", () => {
    const t = task();
    changed(t);
    const again = task({}, { id: t.id, run: 9 });
    expect(planFormKey(again)).not.toBe(planFormKey(t));
    expect(loadPlanForm(again).allowPicked).toEqual(new Set(["new-1", "new-2"]));
    expect(loadPlanForm(again).warned).toBe(false);
    changed(t);
    dropPlanForm(t.id);
    expect(loadPlanForm(t).allowPicked).toEqual(new Set(["new-1", "new-2"]));
  });
});
