// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 6.20.6 (WP-ST3, AC-B78): the truth table of the pure scheduler nextPart. No I/O.
import { describe, expect, test } from "bun:test";
import { nextPart, type SchedulePart } from "../../src/server/tasks/schedule";

console.log(`schedule.test.ts imported from ${Bun.resolveSync("../../src/server/tasks/schedule", import.meta.dir)}`);

// Part id n has ord n and the label ABC-1n.
const p = (id: number, o: Partial<SchedulePart> = {}): SchedulePart => ({
  id,
  ord: id,
  label: `ABC-1${id}`,
  state: "planned",
  spec: false,
  start: "base",
  after: null,
  gate: false,
  override: false,
  adopted: false,
  done: false,
  ...o,
});
const waits = (parts: SchedulePart[], max = 3, atOnce = 1) => Object.fromEntries(nextPart(parts, max, atOnce).waits);
// The default atOnce of 1 is the build of one part after the other (design.md B12).
const start = (parts: SchedulePart[], max = 3) => nextPart(parts, max).starts[0] ?? null;
const starts = (parts: SchedulePart[], max: number, atOnce: number) => nextPart(parts, max, atOnce).starts;

// spec-pr-path.md section 3.5 (AC-SP7, AC-SP8): the spec part is ord 0, code part 1 stacks on it, and its PR does not count toward maxOpen.
describe("nextPart with a spec part (spec-pr-path.md section 3.5)", () => {
  const spec = (o: Partial<SchedulePart> = {}) => p(9, { ord: 0, label: "ABC-10 (plan)", spec: true, ...o });
  const one = (o: Partial<SchedulePart> = {}) => p(1, { start: "stack", after: 9, ...o });

  test("AC-SP7: with maxOpen 1, an approved spec PR does not block code part 1, and an open code PR does", () => {
    expect(starts([spec({ state: "approved", gate: true }), one()], 1, 1)).toEqual([{ id: 1, on: 9 }]);
    const two = p(2, { state: "pr_open" });
    expect(waits([spec({ state: "approved", gate: true }), one(), two], 1)).toEqual({ 1: "Waits: 1 PR of this task is open, your limit." });
  });

  test("AC-SP8: code part 1 waits for the review of the spec part, takes the override, and starts from the base after a merge or a drop", () => {
    for (const state of ["planned", "implementing", "self_reviewed", "pr_open", "changes_requested"] as const)
      expect([state, waits([spec({ state }), one()], 1)]).toEqual([state, { 1: "Waits for a review of ABC-10 (plan)." }]);
    expect(starts([spec({ state: "pr_open" }), one({ override: true })], 1, 1)).toEqual([{ id: 1, on: 9 }]);
    expect(waits([spec({ state: "declined" }), one()], 1)).toEqual({ 1: "Waits for ABC-10 (plan), which is declined." });
    for (const state of ["merged", "abandoned"] as const) expect(starts([spec({ state }), one()], 1, 1)).toEqual([{ id: 1, on: null }]);
  });
});

describe("nextPart (spec.md section 6.20.6, AC-B78)", () => {
  test("base: the first planned part by ord starts; the others wait for its build", () => {
    const parts = [p(3, { ord: 1 }), p(1, { ord: 2 }), p(2, { ord: 3 })];
    expect(start(parts)).toEqual({ id: 3, on: null });
    expect(waits(parts)).toEqual({ 1: "Waits for the build of ABC-13.", 2: "Waits for the build of ABC-13." });
  });

  test("start commits: a stored check holds a part only for the lower part that it checked, and the next part starts", () => {
    const lower = p(1, { state: "approved", gate: true });
    const pins = (on: number | null) => ({ start: "stack" as const, after: 1, pins: { on, text: "Waits: ABC-11." } });
    expect(waits([lower, p(2, pins(1)), p(3)], 5)).toEqual({ 2: "Waits: ABC-11." });
    expect(starts([lower, p(2, pins(1)), p(3)], 5, 1)).toEqual([{ id: 3, on: null }]);
    expect(starts([lower, p(2, pins(null))], 5, 1)).toEqual([{ id: 2, on: 1 }]);
  });

  test("one build at a time: no start while a part is implementing", () => {
    const parts = [p(1, { state: "implementing" }), p(2)];
    expect(start(parts)).toBeNull();
    expect(waits(parts)).toEqual({ 2: "Waits for the build of ABC-11." });
  });

  test("the limit counts self_reviewed, pr_open, changes_requested, approved, and tracked PRs", () => {
    const open = [
      p(1, { state: "self_reviewed" }),
      p(2, { state: "pr_open" }),
      p(3, { state: "changes_requested" }),
      p(4, { state: "approved" }),
    ];
    expect(start([...open, p(5)], 4)).toBeNull();
    expect(waits([...open, p(5)], 4)).toEqual({ 5: "Waits: 4 PRs of this task are open, your limit." });
    expect(start([...open, p(5)], 5)).toEqual({ id: 5, on: null });
    // A tracked PR is an open part too. Merged, declined, and dropped parts are not open.
    const closed = [p(1, { state: "merged" }), p(2, { state: "declined" }), p(3, { state: "abandoned" }), p(4, { state: "pr_open" })];
    expect(waits([...closed, p(5)], 1)).toEqual({ 5: "Waits: 1 PR of this task is open, your limit." });
    expect(start([...closed, p(5)], 2)).toEqual({ id: 5, on: null });
  });

  test("stack: the part waits for the gate of its lower part, and starts on it when the gate passed", () => {
    const upper = p(2, { start: "stack", after: 1 });
    for (const state of ["planned", "implementing", "self_reviewed", "pr_open", "changes_requested"] as const)
      expect(waits([p(1, { state }), upper], 5)[2]).toBe("Waits for a review of ABC-11.");
    expect(start([p(1, { state: "pr_open" }), upper])).toBeNull();
    expect(start([p(1, { state: "approved", gate: true }), upper])).toEqual({ id: 2, on: 1 });
  });

  test("override: a part on an unapproved PR starts on it; it still needs the lower PR", () => {
    expect(start([p(1, { state: "pr_open" }), p(2, { start: "stack", after: 1, override: true })])).toEqual({ id: 2, on: 1 });
    expect(start([p(1, { state: "changes_requested" }), p(2, { start: "stack", after: 1, override: true })])).toEqual({ id: 2, on: 1 });
    expect(waits([p(1, { state: "self_reviewed" }), p(2, { start: "stack", after: 1, override: true })])).toEqual({
      2: "Waits for a review of ABC-11.",
    });
  });

  test("merge: the part waits for the merge of its lower part, then starts from the base", () => {
    const upper = p(2, { start: "merge", after: 1 });
    expect(waits([p(1, { state: "approved", gate: true }), upper])).toEqual({ 2: "Waits for ABC-11 to merge." });
    expect(start([p(1, { state: "merged" }), upper])).toEqual({ id: 2, on: null });
  });

  test("a lower part that merged before the start gives a base start; a dropped one too; a declined one waits", () => {
    expect(start([p(1, { state: "merged" }), p(2, { start: "stack", after: 1 })])).toEqual({ id: 2, on: null });
    expect(start([p(1, { state: "abandoned" }), p(2, { start: "stack", after: 1 })])).toEqual({ id: 2, on: null });
    expect(waits([p(1, { state: "declined" }), p(2, { start: "stack", after: 1 })])).toEqual({ 2: "Waits for ABC-11, which is declined." });
    // A lower part that the plan no longer has.
    expect(start([p(2, { start: "stack", after: 9 })])).toEqual({ id: 2, on: null });
  });

  test("AC-PRG159: Done in Jira does not free the part above a part that the app built", () => {
    const wait = {
      implementing: "Waits for a review of ABC-11.",
      self_reviewed: "Waits for a review of ABC-11.",
      pr_open: "Waits for a review of ABC-11.",
      changes_requested: "Waits for a review of ABC-11.",
      approved: "Waits for a review of ABC-11.",
      declined: "Waits for ABC-11, which is declined.",
    };
    for (const [state, text] of Object.entries(wait) as [SchedulePart["state"], string][])
      expect([state, waits([p(1, { state, done: true }), p(2, { start: "stack", after: 1 })], 5, 2)]).toEqual([state, { 2: text }]);
    expect(waits([p(1, { state: "pr_open", done: true }), p(2, { start: "merge", after: 1 })])).toEqual({
      2: "Waits for ABC-11 to merge.",
    });
    // Its approved PR takes the next part on top, as without Done.
    expect(start([p(1, { state: "approved", gate: true, done: true }), p(2, { start: "stack", after: 1 })])).toEqual({ id: 2, on: 1 });
    for (const state of ["merged", "abandoned"] as const)
      expect(start([p(1, { state, done: true }), p(2, { start: "merge", after: 1 })])).toEqual({ id: 2, on: null });
  });

  test("AC-PRG159: Done in Jira frees the part above a part that never started, and above a tracked PR (design.md Q70)", () => {
    expect(starts([p(1, { done: true }), p(2, { start: "merge", after: 1 })], 5, 2)).toContainEqual({ id: 2, on: null });
    for (const state of ["pr_open", "changes_requested", "approved", "declined"] as const)
      expect(start([p(1, { state, adopted: true, done: true }), p(2, { start: "merge", after: 1 })])).toEqual({ id: 2, on: null });
  });

  test("AC-PRG154: a lower part whose PR merged below holds the part in each state, also when Jira says Done, and takes no place of the limit", () => {
    const away = "Its PR merged into feature/ABC-10-a, and main does not have it yet.";
    const upper = p(2, { start: "stack", after: 1 });
    for (const state of ["self_reviewed", "pr_open", "changes_requested", "approved", "declined", "merged"] as const)
      for (const done of [false, true])
        expect([state, done, waits([p(1, { state, done, away, gate: true }), upper], 5)]).toEqual([
          state,
          done,
          { 2: `Waits for ABC-11. ${away}` },
        ]);
    expect(waits([p(1, { state: "approved", away }), p(2, { start: "merge", after: 1 })])).toEqual({ 2: `Waits for ABC-11. ${away}` });
    expect(start([p(1, { state: "approved", away }), p(2)], 1)).toEqual({ id: 2, on: null });
  });

  test("the reason of the order comes before the limit and the build; a met part waits for the limit", () => {
    const parts = [p(1, { state: "pr_open" }), p(2, { start: "merge", after: 1 }), p(3)];
    expect(waits(parts, 1)).toEqual({ 2: "Waits for ABC-11 to merge.", 3: "Waits: 1 PR of this task is open, your limit." });
    expect(start(parts, 2)).toEqual({ id: 3, on: null });
  });
});

describe("nextPart with parts at the same time (spec.md section 6.20.6, user decision of 2026-11-02)", () => {
  test("two independent parts start at once, never more than atOnce", () => {
    const parts = [p(1), p(2), p(3)];
    expect(starts(parts, 5, 2)).toEqual([
      { id: 1, on: null },
      { id: 2, on: null },
    ]);
    expect(waits(parts, 5, 2)).toEqual({ 3: "Waits for the build of ABC-11." });
    expect(starts(parts, 5, 3).map((s) => s.id)).toEqual([1, 2, 3]);
    // A part that builds takes a place.
    expect(starts([p(1, { state: "implementing" }), p(2), p(3)], 5, 2)).toEqual([{ id: 2, on: null }]);
    expect(starts([p(1, { state: "implementing" }), p(2, { state: "implementing" }), p(3)], 5, 2)).toEqual([]);
    expect(waits([p(1, { state: "implementing" }), p(2, { state: "implementing" }), p(3)], 5, 2)).toEqual({
      3: "Waits for the build of ABC-11.",
    });
  });

  test("atOnce 1 keeps the order of one part after the other", () => {
    const parts = [p(1), p(2), p(3)];
    expect(starts(parts, 5, 1)).toEqual([{ id: 1, on: null }]);
    expect(waits(parts, 5, 1)).toEqual({ 2: "Waits for the build of ABC-11.", 3: "Waits for the build of ABC-11." });
  });

  test("a part that builds counts toward the open PRs limit", () => {
    // One open PR and one build fill a limit of 2.
    const parts = [p(1, { state: "pr_open" }), p(2, { state: "implementing" }), p(3)];
    expect(starts(parts, 2, 3)).toEqual([]);
    expect(waits(parts, 2, 3)).toEqual({ 3: "Waits for the build of ABC-12." });
    expect(starts([p(1), p(2), p(3)], 2, 3).map((s) => s.id)).toEqual([1, 2]);
  });

  test("a part on top of another part never builds with it, and starts beside an independent part once its lower part passed", () => {
    const upper = p(2, { start: "stack", after: 1 });
    expect(starts([p(1), upper, p(3)], 5, 3)).toEqual([
      { id: 1, on: null },
      { id: 3, on: null },
    ]);
    expect(waits([p(1), upper, p(3)], 5, 3)).toEqual({ 2: "Waits for a review of ABC-11." });
    expect(starts([p(1, { state: "implementing" }), upper], 5, 3)).toEqual([]);
    expect(starts([p(1, { state: "approved", gate: true }), upper, p(3)], 5, 3)).toEqual([
      { id: 2, on: 1 },
      { id: 3, on: null },
    ]);
  });
});
