// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/judge-comments.md section 8: the table tests of the run chain, the item table, the verdict mapping, and the default choice.
import { describe, expect, test } from "bun:test";
import { type ChainEvent, chainEvents, chainStates, chainStep } from "../../src/server/review/judge";
import type { ChainState, JudgeChainDto, RunDto } from "../../src/shared/dto";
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
import type { RunStatus } from "../../src/shared/run-log";
import { type Batch, chainView, FLOW_STATES, type FlowState, flowOf, type JudgeRow } from "../../src/web/fix/judge";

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

// docs/plans/judge-panel.md section 4: the flow of the Judge comments panel, derived from the stored chain after each event. One cell: the
// state for the chain that chainStep gives, or "-" for no move. END: Ready with an open action, Done with settled rows only. NEXT: Fixing
// with the fix option on and a valid row, else END. The effect of a result, a partial, or a refusal is the next run of the chain.
const FLOW: Record<"judging" | "salvage" | "second" | "fixing", Partial<Record<ChainEvent, FlowState | "NEXT" | "END">>> = {
  judging: { result: "NEXT", partial: "second", cut: "judging", failure: "failed", cancel: "stopped", restart: "stopped" },
  salvage: { result: "NEXT", partial: "second", cut: "failed", failure: "failed", cancel: "stopped", restart: "stopped" },
  second: { refused: "stopped", result: "NEXT", partial: "NEXT", cut: "NEXT", failure: "NEXT", cancel: "stopped", restart: "stopped" },
  fixing: { refused: "stopped", result: "END", cut: "END", failure: "END", cancel: "stopped", restart: "stopped" },
};
const NO_BATCH: Batch = { propose: [], anyway: false, apply: [], accept: [] };
const row = (state: RowState, choice: JudgeRow["choice"] = "reply") =>
  ({ thread: 1, judging: false, choice, item: { state, draft: false, markers: [] } }) as unknown as JudgeRow;
const PICKS = new Map<number, null>();
const chainOf = (o: Partial<JudgeChainDto> = {}): JudgeChainDto => ({
  threads: [1],
  fix: true,
  state: "done",
  runs: { second: null, fix: null },
  notJudged: [],
  stopped: null,
  ...o,
});
const stepRun = (id: number, step: "judge" | "second" | "fix", status: RunStatus, chain?: JudgeChainDto) =>
  ({ id, kind: step === "fix" ? "fix" : "reply", status, errorText: null, judge: { root: 60, step, ...(chain && { chain }) } }) as RunDto;
// The rows of GET runs after an event at the end of the step of state, as advance() in src/server/review/jobs.ts stores them.
function after(state: keyof typeof FLOW, event: ChainEvent, ctx: { fix: boolean; valid: boolean }) {
  const move = chainStep(state, event, ctx);
  if (!move) return null;
  const step = state === "second" ? "second" : state === "fixing" ? "fix" : "judge";
  // A refused step has no run.
  const ran = event !== "refused";
  const ended: RunStatus =
    move.state === "salvage"
      ? "running"
      : event === "cancel"
        ? "cancelled"
        : event === "result"
          ? "completed"
          : event === "partial"
            ? "incomplete"
            : "failed";
  const chain = chainOf({
    fix: ctx.fix,
    state: move.state,
    runs: {
      second: (step === "second" && ran) || move.state === "second" ? 61 : null,
      fix: (step === "fix" && ran) || move.state === "fixing" ? 62 : null,
    },
    stopped: event === "restart" ? "The app stopped during the run." : event === "refused" ? "Another run is working." : null,
  });
  const runs = [stepRun(60, "judge", step === "judge" ? ended : "completed", chain)];
  for (const [id, name] of [
    [chain.runs.second, "second"],
    [chain.runs.fix, "fix"],
  ] as const)
    if (id) runs.unshift(stepRun(id, name, name === step ? ended : "running"));
  return chainView(runs, null);
}

describe("the flow of the panel (judge-panel.md section 4)", () => {
  for (const s of Object.keys(FLOW) as (keyof typeof FLOW)[])
    for (const e of chainEvents)
      test(`flow ${s} + ${e}`, () => {
        for (const fix of [true, false])
          for (const valid of [true, false]) {
            const want = FLOW[s][e] ?? "-";
            const next = want === "NEXT" ? (fix && valid ? "fixing" : "END") : want;
            const v = after(s, e, { fix, valid });
            // A second step that was refused, with a valid row and the fix option on, goes on to the fix step.
            const to = s === "second" && e === "refused" && fix && valid ? "fixing" : next;
            const open = v ? flowOf(v, [row("valid")], { ...NO_BATCH, propose: [1] }, PICKS) : "-";
            const settled = v ? flowOf(v, [row("ready")], NO_BATCH, PICKS) : "-";
            expect([open, settled]).toEqual(to === "END" ? ["ready", "done"] : [to, to]);
          }
      });

  test("the flow table names every state and every event", () => {
    const done = chainView([stepRun(60, "judge", "completed", chainOf())], null);
    const judging = chainView([stepRun(60, "judge", "running", chainOf({ state: "judging" }))], null);
    const at: Record<FlowState, FlowState> = {
      // No chain: verdicts of a "Draft replies" run give no bar part.
      idle: flowOf(null, [row("valid")], { ...NO_BATCH, propose: [1] }, PICKS),
      starting: flowOf(done, [], NO_BATCH, PICKS, { starting: true }),
      judging: flowOf(judging, [], NO_BATCH, PICKS),
      second: flowOf(after("judging", "partial", { fix: true, valid: true }), [], NO_BATCH, PICKS),
      // A plain fix run, with no chain.
      fixing: flowOf(null, [], NO_BATCH, PICKS, { fixing: true }),
      // A row without a choice needs the user, with no batch action too.
      ready: flowOf(done, [row("invalid", null), row("ready")], NO_BATCH, PICKS),
      applying: flowOf(done, [], NO_BATCH, PICKS, { applying: true }),
      done: flowOf(
        done,
        (["fixed", "wont", "ready", "waiting", "resolved"] as const).map((x) => row(x, null)),
        NO_BATCH,
        PICKS,
      ),
      failed: flowOf(after("judging", "failure", { fix: true, valid: true }), [], NO_BATCH, PICKS),
      stopped: flowOf(after("fixing", "cancel", { fix: true, valid: true }), [], NO_BATCH, PICKS),
    };
    expect(Object.keys(at).sort()).toEqual([...FLOW_STATES].sort());
    for (const s of FLOW_STATES) expect(`${s}: ${at[s]}`).toBe(`${s}: ${s}`);
    // Every event of the chain has a cell in at least one state. start and again give Judging.
    const cells = new Set(Object.values(FLOW).flatMap((c) => Object.keys(c)));
    expect([...cells, "start", "again"].sort()).toEqual([...chainEvents].sort());
    // An out-of-date row is no batch action and not settled, so the chain has nothing open and gives Idle. No row gives Idle too.
    expect(flowOf(done, [row("valid")], NO_BATCH, PICKS)).toBe("idle");
    expect(flowOf(done, [], NO_BATCH, PICKS)).toBe("idle");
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
