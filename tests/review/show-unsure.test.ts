// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The opt-in variant "show-unsure" (docs/eval/results.md, section "2026-11-29 next variants"): the display rule, the settle mark, and the
// eval rescore flag. No test starts the real CLI.
import { describe, expect, test } from "bun:test";
import { showUnsure } from "../../scripts/eval/rescore";
import type { EvalItem, EvalResult } from "../../scripts/eval/score";
import type { RunOutcome } from "../../src/server/review/claude";
import type { Candidate } from "../../src/server/review/context-files";
import { type Found, type SettleInput, settle } from "../../src/server/review/judge";
import type { NewItem } from "../../src/server/review/run-rows";
import { VOLUMES } from "../../src/shared/dto";
import {
  type Anchor,
  checkOf,
  displayGroup,
  type FindingPayload,
  type Severity,
  type VerifyVerdict,
  type VerifyVerdictName,
} from "../../src/shared/review";

console.log(`show-unsure.test.ts imported from ${Bun.resolveSync("../../src/shared/review", import.meta.dir)}`);

const SEVERITIES: Severity[] = ["blocker", "major", "minor", "nit"];
const VERDICTS: (VerifyVerdictName | undefined)[] = [undefined, "confirmed", "unsure", "question", "refuted", "duplicate"];

describe("displayGroup with the showUnsure mark", () => {
  test("the mark changes only balanced, unsure, non-nit, non-polish, non-preexisting, not discarded findings, to main", () => {
    let moved = 0;
    for (const volume of [...VOLUMES, undefined])
      for (const severity of SEVERITIES)
        for (const verdict of VERDICTS)
          for (const polish of [undefined, true])
            for (const preexisting of [undefined, true])
              for (const demoted of [undefined, true as const])
                for (const discardedBy of [undefined, "verify" as const]) {
                  const p = { severity, polish, preexisting, demoted, discardedBy, ...(verdict && { verify: { verdict } }) };
                  const off = displayGroup(p, volume);
                  const on = displayGroup({ ...p, showUnsure: true }, volume);
                  const allowed =
                    volume === "balanced" &&
                    checkOf(p) === "unsure" &&
                    severity !== "nit" &&
                    polish !== true &&
                    preexisting !== true &&
                    discardedBy === undefined;
                  expect({ p, volume, on }).toEqual({ p, volume, on: allowed ? "main" : off });
                  if (allowed) {
                    expect(off).toBe("fold");
                    moved++;
                  }
                }
    // 3 severities x 2 unsure verdicts x 2 demoted marks.
    expect(moved).toBe(12);
  });
});

const NONE = { read: [], skipped: [], unavailable: [], notChecked: [] };
const anchor = (line: number): Anchor => ({
  state: "exact",
  path: "src/a.ts",
  oldPath: null,
  line,
  lineEnd: line,
  excerpt: [{ n: line, kind: "add", text: `line ${line}` }],
});
const C = (n: number, o: Partial<FindingPayload> = {}): Candidate => ({
  n,
  group: null,
  from: null,
  finding: {
    path: "src/a.ts",
    side: "new",
    line: n,
    lineEnd: null,
    anchorText: `line ${n}`,
    severity: "major",
    category: "Correctness",
    body: `Body ${n}.`,
    evidence: `src/a.ts:${n}`,
    evidenceStatus: "code",
    confidence: "high",
    agent: null,
    title: `Title ${n}`,
    trigger: `Trigger ${n}.`,
    cause: null,
    module: "core",
    anchor: anchor(n),
    ...o,
  } as FindingPayload,
});
const V = (candidate: number, verdict: VerifyVerdict["verdict"], severity: Severity = "major"): VerifyVerdict => ({
  candidate,
  verdict,
  severity,
  reason: `Reason ${candidate}.`,
  evidence: `src/a.ts:${candidate}`,
  duplicateOf: null,
  question: "",
  finding: null,
});
const outcome = (structured: unknown): RunOutcome => ({
  status: "completed",
  kind: null,
  text: null,
  result: {
    type: "result",
    subtype: "success",
    is_error: false,
    structured_output: structured,
    num_turns: 2,
    duration_ms: 1000,
    total_cost_usd: 0.5,
    usage: { input_tokens: 10, output_tokens: 5, service_tier: "standard" },
    modelUsage: {},
    session_id: "s",
  },
  init: null,
  events: [],
  exitCode: 0,
  stderrTail: "",
});
const found = (candidates: Candidate[]): Found => ({
  raw: "RAW",
  outcome: outcome({}),
  summary: { summary: "S.", risks: [], coverage: { ...NONE, read: ["src/a.ts"] }, dropped: [] },
  candidates,
  questions: [],
  replies: [],
  gaps: [],
});
const input = (written: number, verdicts: VerifyVerdict[], o: Partial<SettleInput> = {}): SettleInput => ({
  volume: "balanced",
  find: { name: "find", startedAt: 1, endedAt: 2, usage: null },
  check: { o: outcome({ verdicts, coverage: NONE }), startedAt: 3, endedAt: 4, written, asked: 0 },
  verify: true,
  written,
  servers: [],
  ...o,
});
const payloads = (items: NewItem[]) => items.filter((i) => i.kind === "finding").map((i) => JSON.parse(i.payload_json) as FindingPayload);

describe("settle with the variant show-unsure", () => {
  // 1: unsure major, capped at minor. 2: unsure nit. 3: unsure polish point. 4: confirmed major. 5: refuted with demote. 6: unsure minor.
  const cands = [C(1), C(2, { severity: "nit" }), C(3, { polish: true }), C(4), C(5), C(6, { severity: "minor" })];
  const verdicts = [V(1, "unsure"), V(2, "unsure", "nit"), V(3, "unsure"), V(4, "confirmed"), V(5, "refuted"), V(6, "unsure", "minor")];
  const groups = (o: Partial<SettleInput>) =>
    payloads(settle(found(cands), input(6, verdicts, { demote: true, ...o })).result?.items ?? []).map((p) => [
      p.body,
      p.severity,
      displayGroup(p, "balanced"),
    ]);

  test("without the variant, payloads carry no mark and the groups stay as before", () => {
    const off = payloads(settle(found(cands), input(6, verdicts, { demote: true })).result?.items ?? []);
    expect(off.some((p) => "showUnsure" in p)).toBe(false);
    expect(JSON.stringify(off)).toBe(
      JSON.stringify(payloads(settle(found(cands), input(6, verdicts, { demote: true, showUnsure: false })).result?.items ?? [])),
    );
    expect(groups({})).toEqual([
      ["Body 1.", "minor", "fold"],
      ["Body 2.", "nit", "fold"],
      ["Body 3.", "minor", "fold"],
      ["Body 4.", "major", "main"],
      ["Body 5.", "major", "fold"],
      ["Body 6.", "minor", "fold"],
    ]);
  });

  test("with the variant, only the unsure findings above nit and not polish move to main, at minor severity", () => {
    expect(groups({ showUnsure: true })).toEqual([
      ["Body 1.", "minor", "main"],
      ["Body 2.", "nit", "fold"],
      ["Body 3.", "minor", "fold"],
      ["Body 4.", "major", "main"],
      ["Body 5.", "major", "fold"],
      ["Body 6.", "minor", "main"],
    ]);
  });
});

const item = (o: Partial<EvalItem>): EvalItem =>
  ({ path: "a", side: "new", line: 1, lineEnd: 1, severity: "minor", verdict: "unsure", check: "unsure", group: "fold", ...o }) as EvalItem;
const result = (volume: EvalResult["volume"], items: EvalItem[]) => ({ volume, runs: [{ case: "c", items }] }) as unknown as EvalResult;

describe("eval:rescore --show-unsure", () => {
  test("moves exactly the fold items that the variant shows, and marks the result", () => {
    const items = [
      item({}),
      item({ verdict: "question" }),
      item({ severity: "nit" }),
      item({ polish: true }),
      item({ verdict: "confirmed", check: "checked", severity: "nit" }),
      item({ verdict: "refuted", check: "unchecked", severity: "major" }),
      item({ group: "preexisting" }),
      item({ group: "hidden", verdict: "duplicate", check: "unchecked" }),
      item({ group: "main", severity: "major", verdict: "confirmed", check: "checked" }),
    ];
    const r = showUnsure(result("balanced", items));
    expect(r.n).toBe(2);
    expect(r.result.unsureShown).toBe(true);
    expect(r.result.runs[0]?.items.map((i) => i.group)).toEqual([
      "main",
      "main",
      "fold",
      "fold",
      "fold",
      "fold",
      "preexisting",
      "hidden",
      "main",
    ]);
    // quiet and thorough have no change.
    for (const v of ["quiet", "thorough"] as const) expect(showUnsure(result(v, items)).n).toBe(0);
  });
});
