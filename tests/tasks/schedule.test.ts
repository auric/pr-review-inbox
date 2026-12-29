// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 6.20.6 (WP-ST3, AC-B78): the truth table of the pure scheduler nextPart. No I/O.
import { describe, expect, test } from "bun:test";
import { nextPart, type SchedulePart } from "../../src/server/tasks/schedule";
import { repoHold } from "../../src/shared/task-status";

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

// large-repos.md table 7.3. The scheduler has no other rule for a sub-task: its part keeps after when the lower part is dropped, and a part of
// a large task goes to the part below.
describe("AC-LG7: another repository of a part below (large-repos.md table 7.3)", () => {
  const hold = (kind: "open" | "declined" | "pointer") => ({ hold: { kind, repo: "PROJ/lib" } });
  const T = {
    open: "Waits for the PROJ/lib change of ABC-11 to merge.",
    declined: "Waits: the PROJ/lib PR of ABC-11 is declined. Reopen it, or tell Claude to take its change back and push.",
    pointer: "Waits until ABC-11 points at the merged commit of PROJ/lib.",
  };
  const at = (lower: Partial<SchedulePart>, upper: Partial<SchedulePart> = {}) => {
    const s = nextPart([p(1, lower), p(2, { start: "stack", after: 1, ...upper })], 5);
    return s.starts.find((x) => x.id === 2) ?? [s.waits.get(2), s.kinds.get(2) ?? null];
  };

  test("rows 1 to 3 come first: merged into another part, declined, and the start after the merge", () => {
    for (const kind of ["open", "declined", "pointer"] as const) {
      expect(at({ state: "approved", gate: true, away: "Away.", ...hold(kind) })).toEqual(["Waits for ABC-11. Away.", null]);
      expect(at({ state: "declined", ...hold(kind) })).toEqual(["Waits for ABC-11, which is declined.", null]);
      expect(at({ state: "approved", gate: true, ...hold(kind) }, { start: "merge" })).toEqual(["Waits for ABC-11 to merge.", null]);
    }
  });

  test("rows 4 to 6: the hold comes before the review, the gate, and Start now, for each lower part that lives", () => {
    for (const kind of ["open", "declined", "pointer"] as const)
      for (const state of ["self_reviewed", "pr_open", "changes_requested", "approved"] as const)
        for (const override of [false, true])
          expect([state, at({ state, gate: state === "approved", ...hold(kind) }, { override })]).toEqual([state, [T[kind], kind]]);
  });

  test("row 4 holds after the lower part merged, also with the start after the merge; row 7 starts from the base", () => {
    for (const start of ["stack", "merge"] as const) {
      expect(at({ state: "merged", ...hold("open") }, { start })).toEqual([T.open, "open"]);
      expect(at({ state: "merged" }, { start })).toEqual({ id: 2, on: null });
      expect(at({ state: "abandoned" }, { start })).toEqual({ id: 2, on: null });
      expect(at({ adopted: true, state: "pr_open", done: true, ...hold("open") }, { start })).toEqual({ id: 2, on: null });
    }
  });

  test("rows 8 and 9: no hold gives the start on the lower part, or the wait for a review, which Start now ends", () => {
    expect(at({ state: "approved", gate: true })).toEqual({ id: 2, on: 1 });
    expect(at({ state: "pr_open" }, { override: true })).toEqual({ id: 2, on: 1 });
    expect(at({ state: "pr_open" })).toEqual(["Waits for a review of ABC-11.", "review"]);
    expect(at({ state: "self_reviewed" })).toEqual(["Waits for a review of ABC-11.", null]);
  });

  test("the hold goes through the parts below down to a start from the base; an open change is named before the others", () => {
    const three = (one: Partial<SchedulePart>, two: Partial<SchedulePart>) =>
      nextPart(
        [p(1, one), p(2, { start: "stack", after: 1, state: "approved", gate: true, ...two }), p(3, { start: "stack", after: 2 })],
        5,
      );
    expect(three({ state: "pr_open", ...hold("open") }, {}).waits.get(3)).toBe(T.open);
    expect(three({ state: "merged", ...hold("open") }, hold("pointer")).waits.get(3)).toBe(T.open);
    expect(three({ state: "pr_open", ...hold("open") }, hold("open")).waits.get(3)).toBe(T.open);
    expect(three({ state: "pr_open", ...hold("open") }, { start: "base" }).starts).toEqual([{ id: 3, on: 2 }]);
    expect(three({ state: "abandoned", ...hold("open") }, {}).starts).toEqual([{ id: 3, on: 2 }]);
  });

  test("the hold of a part comes from its state and its PR rows", () => {
    type Row = Parameters<typeof repoHold>[1][number];
    const row = (o: Partial<Row>): Row => ({
      id: 1,
      taskRepo: 1,
      path: "lib",
      role: "submodule",
      project: "PROJ",
      repo: "lib",
      state: "pr_open",
      remotePr: 5,
      pointer: "task_branch",
      head: "b",
      pushed: "b",
      ...o,
    });
    const main = row({ id: 2, taskRepo: 2, path: null, role: "main", repo: "app", pointer: null });
    const kind = (state: SchedulePart["state"], o: Partial<Row>) => repoHold(state, [row(o), main])?.kind ?? null;
    for (const [name, o, lives, merged] of [
      ["commits without a PR", { state: "changed", remotePr: null, pushed: null }, "open", "open"],
      ["an open PR", {}, "open", "open"],
      ["commits that wait for the push", { head: "c" }, "open", "open"],
      ["a declined PR", { state: "declined" }, "declined", null],
      ["a merged submodule", { state: "merged" }, "pointer", null],
      ["a merged submodule after the pointer move", { state: "merged", pointer: "merged_commit", same: true }, null, null],
      [
        "a submodule change after the pointer move, before its push",
        { state: "merged", pointer: "merged_commit", head: "c", again: true },
        "open",
        "open",
      ],
      [
        "a submodule change after the pointer move, after its push",
        { state: "merged", pointer: "merged_commit", again: true },
        "open",
        "open",
      ],
      // AC-LG24: a commit of somebody else. It starts no round, so only a living part holds.
      ["a pointer by hand at a commit of another branch", { state: "merged", pointer: "merged_commit", head: "c" }, "open", null],
      ["a change after the merge, before the pointer move", { state: "merged", head: "c", again: true }, "open", "open"],
      ["a merged added repository with a new change", { state: "merged", role: "added", path: null, again: true }, "open", "open"],
      ["a declined PR whose change is taken back", { state: "declined", same: true }, null, null],
      ["a merged added repository", { state: "merged", role: "added", path: null, pointer: null }, null, null],
      ["no change", { state: "changed", remotePr: null, same: true }, null, null],
    ] as [string, Partial<Row>, string | null, string | null][])
      expect([name, kind("approved", o), kind("merged", o), kind("abandoned", o)]).toEqual([name, lives, merged, null]);
    expect(repoHold("approved", [main])).toBeNull();
    // Until its push, the main branch on the server still points at the declined commit.
    const back = row({ state: "declined", same: true, head: "a" });
    expect(repoHold("approved", [back, { ...main, head: "c" }])?.kind).toBe("declined");
    expect(repoHold("approved", [back, main])).toBeNull();
  });

  test("AC-LG17, AC-LG18: a part without a main branch on the server frees no part before it merged", () => {
    const gone = { state: "approved", gate: true, unsent: true } as const;
    expect(at(gone)).toEqual(["Waits for ABC-11 to merge.", null]);
    expect(at(gone, { override: true })).toEqual(["Waits for ABC-11 to merge.", null]);
    expect(at({ ...gone, ...hold("open") })).toEqual([T.open, "open"]);
    expect(at({ ...gone, state: "merged" })).toEqual({ id: 2, on: null });
    // The code below such a part comes with the merge of the part below it.
    const three = (one: Partial<SchedulePart>) =>
      nextPart([p(1, one), p(2, { start: "stack", after: 1, ...gone }), p(3, { start: "stack", after: 2 })], 5).waits.get(3);
    expect(three({ state: "pr_open" })).toBe("Waits for ABC-11 to merge.");
    for (const state of ["merged", "abandoned"] as const) expect(three({ state })).toBe("Waits for ABC-12 to merge.");
  });

  test("a part that starts from the base waits for no other part", () => {
    expect(nextPart([p(1, { state: "pr_open", ...hold("open") }), p(2)], 5).starts).toEqual([{ id: 2, on: null }]);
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
