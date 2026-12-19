// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/judge-comments.md section 8: the table tests of the run chain, the item table, the verdict mapping, and the default choice.
import { describe, expect, test } from "bun:test";
import { type ChainEvent, chainEvents, chainStates, chainStep } from "../../src/server/review/judge";
import type { ChainState } from "../../src/shared/dto";
import {
  defaultChoice,
  noteVerdict,
  proofState,
  ROW_STATES,
  type Row,
  type RowEvent,
  type RowState,
  replyVerdict,
  rowNext,
  sessionVerdict,
  VERDICT,
  VERDICTS,
} from "../../src/shared/outcome";
import { fixWhys } from "../../src/shared/review";

console.log(`judge-tables.test.ts imported from ${Bun.resolveSync("../../src/server/review/judge", import.meta.dir)}`);

// One cell: "state/effect", "-" for no move, or "NEXT" for "fixing/fix" with the fix option on and a valid row, else "done/end".
const CHAIN: Record<ChainState, Record<ChainEvent, string>> = {
  idle: {
    start: "judging/judge",
    refused: "idle/refuse",
    result: "-",
    partial: "-",
    cut: "-",
    failure: "-",
    cancel: "-",
    restart: "-",
    again: "-",
  },
  judging: {
    start: "-",
    refused: "-",
    result: "NEXT",
    partial: "second/second",
    cut: "salvage/salvage",
    failure: "done/end",
    cancel: "done/end",
    restart: "done/end",
    again: "-",
  },
  salvage: {
    start: "-",
    refused: "-",
    result: "NEXT",
    partial: "second/second",
    cut: "done/end",
    failure: "done/end",
    cancel: "done/end",
    restart: "done/end",
    again: "-",
  },
  second: {
    start: "-",
    refused: "NEXT",
    result: "NEXT",
    partial: "NEXT",
    cut: "NEXT",
    failure: "NEXT",
    cancel: "done/end",
    restart: "done/end",
    again: "-",
  },
  fixing: {
    start: "-",
    refused: "done/end",
    result: "done/end",
    partial: "-",
    cut: "done/end",
    failure: "done/end",
    cancel: "done/end",
    restart: "done/end",
    again: "-",
  },
  done: {
    start: "-",
    refused: "-",
    result: "-",
    partial: "-",
    cut: "-",
    failure: "-",
    cancel: "-",
    restart: "-",
    again: "judging/judge",
  },
};

describe("the run chain (section 5)", () => {
  test("the table names every state and every event", () => {
    expect(Object.keys(CHAIN).sort()).toEqual([...chainStates].sort());
    for (const s of chainStates) expect(Object.keys(CHAIN[s]).sort()).toEqual([...chainEvents].sort());
  });
  for (const s of chainStates)
    for (const e of chainEvents)
      test(`${s} + ${e}`, () => {
        for (const fix of [true, false])
          for (const valid of [true, false]) {
            const want = CHAIN[s][e];
            const cell = want === "NEXT" ? (fix && valid ? "fixing/fix" : "done/end") : want;
            const m = chainStep(s, e, { fix, valid });
            expect(m ? `${m.state}/${m.effect}` : "-").toBe(cell);
          }
      });
});

// The rows of the item table. draft: the state has a reply draft.
const DRAFT: Record<RowState, boolean> = {
  "not-judged": false,
  judging: false,
  valid: true,
  partly: true,
  invalid: true,
  already: true,
  scope: true,
  question: true,
  decision: true,
  unclear: true,
  risk: true,
  dropped: true,
  proposed: true,
  wont: true,
  fixed: true,
  ready: true,
  waiting: false,
  resolved: false,
};
const EVENTS: Record<string, RowEvent> = {
  take: { kind: "take" },
  verdict: { kind: "verdict", verdict: "scope" },
  unjudged: { kind: "unjudged" },
  edits: { kind: "edits" },
  note: { kind: "note", why: "risk" },
  pushback: { kind: "pushback" },
  fix: { kind: "fix" },
  apply: { kind: "apply" },
  undo: { kind: "undo" },
  accept: { kind: "accept" },
  post: { kind: "post", resolve: false },
  "post resolve": { kind: "post", resolve: true },
  message: { kind: "message" },
  orphaned: { kind: "orphaned" },
  resolved: { kind: "resolved" },
  again: { kind: "again" },
};
// One cell: the next state with its markers after "+", or "-" for no move. same: the state stays.
const judged = { message: "same+stale", orphaned: "same+code" };
const ROWS: Record<RowState, Partial<Record<keyof typeof EVENTS, string>>> = {
  "not-judged": { take: "judging", resolved: "resolved", again: "judging" },
  judging: { verdict: "scope", unjudged: "not-judged", edits: "proposed", note: "risk", resolved: "resolved" },
  valid: { ...judged, edits: "proposed", note: "risk", pushback: "wont", accept: "ready", resolved: "resolved+resolved-since" },
  partly: { ...judged, edits: "proposed", note: "risk", pushback: "wont", accept: "ready", resolved: "resolved+resolved-since" },
  invalid: { ...judged, fix: "judging", accept: "ready", resolved: "resolved+resolved-since" },
  already: { ...judged, fix: "judging", accept: "ready", resolved: "resolved+resolved-since" },
  scope: { ...judged, fix: "judging", accept: "ready", resolved: "resolved+resolved-since" },
  question: { ...judged, accept: "ready", resolved: "resolved+resolved-since" },
  decision: { ...judged, fix: "judging", accept: "ready", resolved: "resolved+resolved-since" },
  unclear: { ...judged, accept: "ready", resolved: "resolved+resolved-since" },
  risk: { ...judged, accept: "ready", resolved: "resolved+resolved-since" },
  dropped: { ...judged, accept: "ready", resolved: "resolved+resolved-since" },
  proposed: { ...judged, pushback: "wont", apply: "fixed+push", accept: "ready", resolved: "resolved+resolved-since" },
  wont: { ...judged, accept: "ready", resolved: "resolved+resolved-since" },
  fixed: { ...judged, undo: "proposed", accept: "ready", resolved: "resolved+resolved-since" },
  ready: { ...judged, post: "waiting", "post resolve": "resolved", resolved: "resolved+resolved-since" },
  waiting: { orphaned: "same+code", resolved: "resolved" },
  resolved: {},
};
const show = (from: RowState, r: Row | null) =>
  r === null ? "-" : `${r.state === from ? "same" : r.state}${r.markers.length ? `+${r.markers.join("+")}` : ""}`;

describe("the item table (section 5)", () => {
  test("the table names every state", () => {
    expect(Object.keys(ROWS).sort()).toEqual([...ROW_STATES].sort());
  });
  for (const s of ROW_STATES)
    test(`${s} with every event`, () => {
      for (const [name, e] of Object.entries(EVENTS)) {
        const want = ROWS[s][name] ?? "-";
        const got = show(s, rowNext({ state: s, draft: DRAFT[s], markers: [] }, e));
        expect(`${name}: ${got}`).toBe(`${name}: ${want === s ? "same" : want}`);
      }
    });
  test("Judge again takes a row with Out of date or Code changed and clears the marker; Undo clears Waiting for push", () => {
    expect(rowNext({ state: "valid", draft: true, markers: ["stale"] }, { kind: "again" })).toEqual({
      state: "judging",
      draft: true,
      markers: [],
    });
    expect(rowNext({ state: "proposed", draft: true, markers: ["code", "push"] }, { kind: "again" })?.markers).toEqual(["push"]);
    expect(rowNext({ state: "fixed", draft: true, markers: ["push"] }, { kind: "undo" })?.markers).toEqual([]);
    expect(rowNext({ state: "valid", draft: true, markers: ["stale"] }, { kind: "message" })?.markers).toEqual(["stale"]);
  });
  test("each verdict and each note why gives its own state", () => {
    for (const v of VERDICTS)
      expect(rowNext({ state: "judging", draft: false, markers: [] }, { kind: "verdict", verdict: v })?.state).toBe(v);
    for (const why of fixWhys) expect(rowNext({ state: "valid", draft: true, markers: [] }, { kind: "note", why })?.state).toBe(why);
  });
});

describe("the verdict mapping (criterion 2)", () => {
  test("reply drafts, fix notes, and session entries give one list", () => {
    expect(replyVerdict({ judgement: "valid" })).toBe("valid");
    expect(replyVerdict({ judgement: "partly" })).toBe("partly");
    expect(replyVerdict({ judgement: "invalid" })).toBe("invalid");
    expect(replyVerdict({ judgement: "question" })).toBe("question");
    expect(replyVerdict({ judgement: "invalid", verdict: "already" })).toBe("already");
    expect(replyVerdict({ judgement: "invalid", verdict: "scope" })).toBe("scope");
    expect(replyVerdict({ judgement: null, verdict: "decision" })).toBe("decision");
    for (const j of ["settled", "unsettled", "followup", null] as const) expect(replyVerdict({ judgement: j })).toBeNull();
    expect(noteVerdict({ fixed: true, why: null })).toBeNull();
    for (const why of ["already", "invalid", "scope", "decision"] as const) expect(noteVerdict({ fixed: false, why })).toBe(why);
    for (const why of ["unclear", "risk", "dropped", null] as const) expect(noteVerdict({ fixed: false, why })).toBeNull();
    expect([sessionVerdict("accept"), sessionVerdict("reject"), sessionVerdict("question")]).toEqual(["valid", "invalid", "question"]);
    expect(VERDICTS.map((v) => VERDICT[v])).toEqual([
      "Valid",
      "Partly valid",
      "Not valid",
      "Already done",
      "Out of scope",
      "Question",
      "Needs your decision",
    ]);
  });
});

describe("the default choice (section 3, criterion 4)", () => {
  test("a push-back needs a found proof; a missing proof and Needs your decision give no choice", () => {
    expect(proofState({})).toBeNull();
    expect(proofState({ proof: null })).toBe("missing");
    expect(proofState({ proof: { found: false } })).toBe("missing");
    expect(proofState({ proof: { found: true } })).toBe("found");
    const cells: [Parameters<typeof defaultChoice>[0], Parameters<typeof defaultChoice>[1], string | null][] = [];
    for (const v of [...VERDICTS, null] as const)
      for (const p of ["found", "missing", null] as const) cells.push([v, p, defaultChoice(v, p)]);
    expect(cells.map(([v, p, c]) => `${v}/${p}: ${c}`)).toEqual([
      "valid/found: fix",
      "valid/missing: null",
      "valid/null: fix",
      "partly/found: fix",
      "partly/missing: null",
      "partly/null: fix",
      "invalid/found: pushback",
      "invalid/missing: null",
      "invalid/null: null",
      "already/found: pushback",
      "already/missing: null",
      "already/null: null",
      "scope/found: pushback",
      "scope/missing: null",
      "scope/null: null",
      "question/found: reply",
      "question/missing: null",
      "question/null: reply",
      "decision/found: null",
      "decision/missing: null",
      "decision/null: null",
      "null/found: null",
      "null/missing: null",
      "null/null: null",
    ]);
  });
});
