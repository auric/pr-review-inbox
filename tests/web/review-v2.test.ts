// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Review UI v2 (docs/plans/review-v2/spec.md sections 1.1, 1.4, 1.8, 1.9): the display groups per volume, the ledger, the check chip
// and lines, the refuted list, the phase line, and the run log groups. Pure rules only.
import { describe, expect, test } from "bun:test";
import { MODULES } from "../../src/server/review/catalog";
import { MODULE_IDS, type ProfileDto, type ReviewItemDto, type RunDto, type RunSummary, type Volume } from "../../src/shared/dto";
import { displayGroup, type FindingPayload, type VerifyMark } from "../../src/shared/review";
import type { RunEvent } from "../../src/shared/run-log";
import {
  answeredQuestions,
  briefProfiles,
  checkChip,
  checkFailedText,
  checkText,
  countText,
  draftGroups,
  draftTitle,
  hiddenParts,
  ledgerParts,
  ledgerText,
  logPhases,
  logTree,
  MODULE_LABEL,
  MORE_CHECKS,
  notCheckedText,
  phaseParts,
  profileSetupText,
  restoredNote,
  runCopy,
  runningText,
  runsText,
  SEVERITY,
  SHOWN_CHECKS,
  secondLookText,
  testPassText,
  uncheckedWhy,
  VOLUME_LINE,
  whatElseText,
} from "../../src/web/review/model";
import { problems, toDrafts, toProfiles } from "../../src/web/settings/profiles";

console.log(`review-v2.test.ts imported from ${Bun.resolveSync("../../src/web/review/model", import.meta.dir)}`);

const anchor = { state: "exact" as const, path: "src/cache.ts", oldPath: null, line: 40, lineEnd: 40, excerpt: [] };
const mark = (verdict: VerifyMark["verdict"], o: Partial<VerifyMark> = {}): VerifyMark => ({
  verdict,
  severity: "major",
  reason: "The guard on line 12 stops it.",
  evidence: "src/cache.ts:12",
  duplicateOf: null,
  by: "rl-verify",
  ...o,
});
const finding = (id: number, f: Partial<FindingPayload> = {}, o: Partial<ReviewItemDto> = {}): ReviewItemDto => {
  const payload: FindingPayload = {
    path: "src/cache.ts",
    side: "new",
    line: 40,
    lineEnd: null,
    anchorText: "x",
    severity: "major",
    category: "Correctness",
    body: `Body ${id}.`,
    evidence: "",
    evidenceStatus: "code",
    confidence: "high",
    agent: null,
    anchor,
    ...f,
  };
  return {
    id,
    run: 1,
    kind: "finding",
    body: payload.body,
    payload,
    anchor: { ...anchor, side: "new" },
    status: "new",
    revision: 0,
    edited: false,
    ...o,
  };
};
const summary = (o: Partial<RunSummary> = {}): RunSummary => ({
  summary: "S.",
  risks: [],
  coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
  dropped: [],
  ...o,
});
const VERIFY = { candidates: 0, confirmed: 0, refuted: 0, unsure: 0, questions: 0, duplicates: 0, unchecked: 0 };

// One finding of each kind that spec.md section 1.4 sorts.
const SET = [
  finding(1, { severity: "blocker", verify: mark("confirmed") }),
  finding(2, { severity: "major" }),
  finding(3, { severity: "minor", verify: mark("confirmed") }),
  finding(4, { severity: "minor", verify: mark("unsure") }),
  finding(5, { severity: "nit", verify: mark("confirmed") }),
  finding(6, { verify: mark("refuted"), discardedBy: "verify" }, { status: "discarded" }),
  finding(7, { verify: mark("duplicate"), discardedBy: "verify" }, { status: "discarded" }),
];
const ids = (l: ReviewItemDto[]) => l.map((i) => i.id);
const groupsOf = (volume?: Volume) => draftGroups(SET, summary({ ...(volume && { volume }), verify: VERIFY }));

describe("display groups per volume (spec.md section 1.4)", () => {
  test("quiet: blocker and major in main, the rest in the fold More", () => {
    const g = groupsOf("quiet");
    expect([ids(g.main), ids(g.fold), ids(g.hidden), g.foldName]).toEqual([[1, 2], [3, 4, 5], [6, 7], "More"]);
  });

  test("balanced: no nits and no unsure points in main; they wait in More", () => {
    const g = groupsOf("balanced");
    expect([ids(g.main), ids(g.fold), ids(g.hidden), g.foldName]).toEqual([[1, 2, 3], [4, 5], [6, 7], "More"]);
  });

  test("thorough: everything but refuted and duplicates in main, no fold", () => {
    const g = groupsOf("thorough");
    expect([ids(g.main), ids(g.fold), ids(g.hidden), g.foldName]).toEqual([[1, 2, 3, 4, 5], [], [6, 7], null]);
  });

  test("a run from before review v2 shows every finding and no chip", () => {
    const g = draftGroups(SET.slice(0, 5), summary());
    expect([ids(g.main), g.foldName, g.checked]).toEqual([[1, 2, 3, 4, 5], null, false]);
    expect(checkChip(SET[0] as ReviewItemDto, g.checked)).toBeNull();
    expect(draftGroups([], null)).toMatchObject({ main: [], checked: false });
  });

  test("a restored refuted finding leaves the run record and shows as not checked", () => {
    const back = finding(8, { severity: "minor", verify: mark("refuted") });
    const g = draftGroups([back], summary({ volume: "balanced", verify: VERIFY }));
    expect(ids(g.main)).toEqual([8]);
    expect(checkChip(back, g.checked)).toBe("Not checked");
    expect(restoredNote(back)).toBe("Refuted by the check. You restored it.");
    expect(restoredNote(finding(9, { verify: mark("duplicate") }))).toBe("A duplicate by the check. You restored it.");
    // A restored copy without its own verdict: the check text names the other run, so the note does not repeat it.
    const copy = finding(9, { verify: mark("duplicate", { by: "app", evidence: "src/cache.ts:41" }) });
    expect(restoredNote(copy)).toBe("You restored it.");
    expect(checkText(copy)).toBe("The other run of the Thorough review raised the same point (src/cache.ts:41).");
    // Hidden, or discarded again by the user: no note.
    expect(restoredNote(SET[5] as ReviewItemDto)).toBeNull();
    expect(restoredNote(finding(10, { verify: mark("refuted") }, { status: "discarded" }))).toBeNull();
    expect(restoredNote(SET[0] as ReviewItemDto)).toBeNull();
  });

  test("a demoted finding goes to the fold at quiet and balanced, last, with the Refuted chip and its note (review-quality-2026.md E5)", () => {
    const low = finding(11, { severity: "major", verify: mark("refuted"), demoted: true });
    const lowNit = finding(12, { severity: "nit", verify: mark("refuted"), demoted: true });
    const list = [low, ...SET, lowNit];
    const g = draftGroups(list, summary({ volume: "balanced", verify: VERIFY }));
    expect([ids(g.main), ids(g.fold), ids(g.hidden)]).toEqual([
      [1, 2, 3],
      [4, 5, 11, 12],
      [6, 7],
    ]);
    expect(ledgerParts(g, null).map(ledgerText)).toEqual(["1 blocker", "1 major", "1 minor", "4 more"]);
    const quiet = draftGroups(list, summary({ volume: "quiet", verify: VERIFY }));
    expect([ids(quiet.main), ids(quiet.fold)]).toEqual([
      [1, 2],
      [3, 4, 5, 11, 12],
    ]);
    // thorough has no fold: a demoted finding stays last in main.
    const all = draftGroups(list, summary({ volume: "thorough", verify: VERIFY }));
    expect([ids(all.main), ids(all.fold)]).toEqual([[1, 2, 3, 4, 5, 11, 12], []]);
    expect(checkChip(low, g.checked)).toBe("Refuted");
    expect(restoredNote(low)).toBe("Refuted by the check. It stays last in its group.");
    expect(checkText(low)).toBe("Check: The guard on line 12 stops it. (src/cache.ts:12)");
  });

  test("displayGroup: only a refuted demoted finding folds; hidden and unsure keep their rule", () => {
    const refuted = { severity: "blocker", verify: { verdict: "refuted" }, demoted: true } as const;
    expect(displayGroup(refuted, "quiet")).toBe("fold");
    expect(displayGroup(refuted, "balanced")).toBe("fold");
    expect(displayGroup(refuted, "thorough")).toBe("main");
    expect(displayGroup(refuted, undefined)).toBe("main");
    // Outcome hide on a class that is not protected: the check discards it.
    expect(displayGroup({ ...refuted, demoted: undefined, discardedBy: "verify" }, "balanced")).toBe("hidden");
    // markCopy keeps demoted on a copy that the user accepted, when a later check confirms it.
    expect(displayGroup({ ...refuted, verify: { verdict: "confirmed" } }, "balanced")).toBe("main");
    // A restored refuted finding has no demoted mark.
    expect(displayGroup({ ...refuted, demoted: undefined }, "balanced")).toBe("main");
    expect(displayGroup({ severity: "blocker", verify: { verdict: "unsure" } }, "balanced")).toBe("fold");
    expect(displayGroup({ severity: "blocker", verify: { verdict: "unsure" } }, "thorough")).toBe("main");
  });

  test("AC-B497: a draft from an Ask answer stays in the main list at every volume", () => {
    for (const volume of ["quiet", "balanced", "thorough", undefined] as const) {
      expect(displayGroup({ severity: "nit", fromAsk: 4 }, volume)).toBe("main");
      expect(displayGroup({ severity: "minor", fromAsk: 4 }, volume)).toBe("main");
    }
    expect(displayGroup({ severity: "nit" }, "balanced")).toBe("fold");
  });

  test("AC-R25: a minor finding with a class stands below a blocker and a major without one", () => {
    const list = [
      finding(1, { category: "Concurrency", severity: "minor" }),
      finding(2, { category: "Correctness", severity: "major" }),
      finding(3, { category: "Correctness", severity: "blocker" }),
    ];
    expect(ids(draftGroups(list, summary()).main)).toEqual([3, 2, 1]);
  });

  test("AC-R25: inside one severity the bug classes come first in class order; the rest keeps the run order; no finding drops", () => {
    const list = [
      finding(1, { category: "delete" }),
      finding(2, { category: "Behavior", severity: "nit" }),
      finding(3, { category: "naming", module: "api" }),
      finding(4, { category: "Security" }),
      finding(5, { category: "locks", severity: "minor" }),
      finding(6, { category: "races", verify: mark("refuted"), demoted: true }),
      finding(7, { category: "Correctness" }),
      finding(8, { category: "memory" }),
    ];
    const g = draftGroups(list, summary());
    // The majors: security, resource, behavior (module api), then the rest. A demoted finding stays last.
    expect(ids(g.main)).toEqual([4, 8, 3, 1, 7, 5, 2, 6]);
    const balanced = draftGroups(list, summary({ volume: "balanced", verify: VERIFY }));
    expect([ids(balanced.main), ids(balanced.fold)]).toEqual([
      [4, 8, 3, 1, 7, 5],
      [2, 6],
    ]);
  });

  test("AC-R25: the blockers come first; equal findings keep the run order; a demoted blocker stays last", () => {
    const list = [
      finding(1, { category: "Security", severity: "nit" }),
      finding(2, { category: "Security", severity: "blocker", verify: mark("refuted"), demoted: true }),
      finding(3, { category: "naming", severity: "blocker" }),
      finding(4, { category: "Security", severity: "minor" }),
      finding(5, { category: "Security", severity: "major" }),
      finding(6, { category: "Security", severity: "minor" }),
      finding(7, { category: "Security", severity: "blocker" }),
    ];
    expect(ids(draftGroups(list, summary()).main)).toEqual([7, 3, 5, 4, 6, 1, 2]);
  });
});

describe("cards: chip, title, trigger, and check reason (spec.md section 1.1)", () => {
  test("the chip names the check state in words", () => {
    expect(SET.slice(0, 4).map((i) => checkChip(i, true))).toEqual(["Checked", "Not checked", "Checked", "Low confidence"]);
  });

  test("the check line gives the reason and the line that shows it", () => {
    expect(checkText(SET[0] as ReviewItemDto)).toBe("Check: The guard on line 12 stops it. (src/cache.ts:12)");
    expect(checkText(finding(1, { verify: mark("unsure", { evidence: " " }) }))).toBe("Check: The guard on line 12 stops it.");
    expect(checkText(SET[1] as ReviewItemDto)).toBeNull();
  });

  test("a row shows the title, or the body of a finding without one", () => {
    expect(draftTitle(finding(1, { title: "Lost update on concurrent fill" }))).toBe("Lost update on concurrent fill");
    expect(draftTitle(finding(1, { title: " " }))).toBe("Body 1.");
    expect(draftTitle(finding(1))).toBe("Body 1.");
  });
});

describe("ledger and refuted line", () => {
  test("severity counts with the card words, then the fold and questions, each with its first draft", () => {
    const g = groupsOf("balanced");
    expect(ledgerParts(g, { n: 2, first: 30 }).map((p) => [p.key, ledgerText(p), p.first])).toEqual([
      ["blocker", "1 blocker", 1],
      ["major", "1 major", 2],
      ["minor", "1 minor", 3],
      ["fold", "2 more", 4],
      ["questions", "2 questions", 30],
    ]);
    expect(ledgerParts(groupsOf("quiet"), null).map(ledgerText)).toEqual(["1 blocker", "1 major", "3 more"]);
    expect(ledgerParts(groupsOf("thorough"), { n: 1, first: 30 }).map(ledgerText)).toEqual([
      "1 blocker",
      "1 major",
      "2 minors",
      "1 nit",
      "1 question",
    ]);
    // The words are the card words of SEVERITY, so the summary and the cards agree.
    expect(SEVERITY).toEqual({ blocker: "Blocker", major: "Major", minor: "Minor", nit: "Nit" });
  });

  test("discarded drafts do not count, and an empty run gives no part", () => {
    const g = draftGroups([finding(1, {}, { status: "discarded" }), finding(2, { severity: "minor" }, { status: "accepted" })], summary());
    expect(ledgerParts(g, null).map(ledgerText)).toEqual(["1 minor"]);
    expect(ledgerParts(draftGroups([], null), null)).toEqual([]);
  });

  test("the run record line counts refuted points and duplicates apart", () => {
    expect(hiddenParts(groupsOf("balanced").hidden)).toEqual(["1 refuted by the check", "1 duplicate"]);
    expect(hiddenParts([SET[5] as ReviewItemDto, SET[5] as ReviewItemDto])).toEqual(["2 refuted by the check"]);
    expect(hiddenParts([])).toEqual([]);
    // thorough-review.md D2: a copy that mergeRuns hid is no duplicate by the check.
    const copy = (id: number) => finding(id, { verify: mark("duplicate", { by: "app" }) }, { status: "discarded" });
    expect(hiddenParts([...groupsOf("balanced").hidden, copy(20), copy(21)])).toEqual([
      "1 refuted by the check",
      "1 duplicate",
      "2 repeats of the other run",
    ]);
    expect(hiddenParts([copy(20)])).toEqual(["1 repeat of the other run"]);
    const reason = { reason: "Run 1 of 2 raised the same point.", evidence: "src/cache.ts:41", by: "app" };
    expect(runCopy(copy(20))).toBe(true);
    expect(runCopy(finding(23, { verify: mark("duplicate") }))).toBe(false);
    expect(checkText(finding(22, { verify: mark("duplicate", reason) }))).toBe(
      "The other run of the Thorough review raised the same point (src/cache.ts:41).",
    );
  });

  test("the Details line of a Thorough review counts its hidden copies (thorough-review.md D5)", () => {
    expect(runsText(summary({ runs: { count: 2, copies: 3 } }))).toBe("2 runs at once. 3 repeated findings hidden.");
    expect(runsText(summary({ runs: { count: 2, copies: 1 } }))).toBe("2 runs at once. 1 repeated finding hidden.");
    expect(runsText(summary())).toBeNull();
    expect(runsText(null)).toBeNull();
  });

  test("a stored run of the removed variant second-look still shows its Details line (experimental-switches.md ES1)", () => {
    expect(secondLookText(summary({ secondLook: { found: 1, costUsd: 0.01 } }))).toBe(
      "The second run found 1 more candidate before the check.",
    );
    expect(secondLookText(summary({ secondLook: { found: 0, failed: "usage_limit" } }))).toBe(
      "The second run failed (usage_limit). The findings of the first run stay.",
    );
    expect(secondLookText(summary())).toBeNull();
  });

  test("a stored run of the removed variant what-else still shows its Details lines (experimental-switches.md section 11)", () => {
    expect(whatElseText(summary({ whatElse: { found: 2, costUsd: 0.01 } }))).toBe(
      "The second turn found 2 more candidates before the check.",
    );
    expect(whatElseText(summary({ whatElse: { found: 0, failed: "not sent" } }))).toBe(
      "The second turn failed (not sent). The findings of the first turn stay.",
    );
    expect(whatElseText(summary())).toBeNull();
    expect(testPassText(summary({ testPassOff: ["twice", "what-else"] }))).toBe(
      "No test pass ran. It does not run while Thorough review or What else? is on.",
    );
  });

  test("the run result leaves out the refuted points; a complete v2 run without findings names the checked areas", () => {
    expect(countText(SET, false, "review", true)).toBe("5 findings");
    expect(countText([SET[5] as ReviewItemDto], false, "review", true)).toBe("No problems found in the checked areas");
    // G6: an incomplete run never says that it found nothing wrong.
    expect(countText([SET[5] as ReviewItemDto], true, "review", true)).toBe("No findings in what it read");
    expect(countText([], false, "review", false)).toBe("No findings");
  });
});

describe("run line (spec.md sections 1.1 and 1.9)", () => {
  const run = (o: Partial<RunDto> = {}) => ({ kind: "review", explain: null, since: null, ...o }) as RunDto;

  test("a running review names its phase", () => {
    expect(runningText(run({ phase: "finding" }))).toBe("Finding problems…");
    expect(runningText(run())).toBe("Finding problems…");
    expect(runningText(run({ phase: "checking", candidates: 9 }))).toBe("Checking 9 findings…");
    expect(runningText(run({ phase: "checking", candidates: 1 }))).toBe("Checking 1 finding…");
    expect(runningText(run({ phase: "indexing" }))).toBe("Indexing for codegraph…");
    expect(runningText(run({ since: { head: "abcdef0123456789", incremental: true } }))).toBe(
      "Finding problems in the changes since abcdef0…",
    );
    expect(runningText(run({ kind: "reply" }))).toBe("Drafting replies…");
    expect(runningText(run({ explain: true }))).toBe("Reviewing…");
  });

  test("a finished run gives the time of each phase, and the run setup adds their tokens", () => {
    const usage = (n: number) => ({ costUsd: 0, turns: 1, durationMs: 1, tokens: { input_tokens: n, output_tokens: 0 } });
    const s = summary({
      phases: [
        { name: "find", startedAt: 0, endedAt: 8 * 60_000, usage: usage(120_000) },
        { name: "check", startedAt: 8 * 60_000, endedAt: 8 * 60_000 + 40_000, usage: null },
      ],
    });
    expect(phaseParts(s)).toEqual(["Finding 8 min", "Checking 40 s"]);
    expect(phaseParts(s, true)).toEqual(["Finding 8 min, 120k tokens", "Checking 40 s"]);
    expect(phaseParts(summary({ phases: [{ name: "find", startedAt: 0, endedAt: null, usage: null }] }))).toEqual([]);
    expect(phaseParts(summary())).toEqual([]);
  });

  test("a check that did not finish says how many findings are not checked", () => {
    const failed = { kind: "usage_limit" as const, text: "Limit." };
    expect(checkFailedText(summary({ verify: { ...VERIFY, unchecked: 9, failed } }))).toBe(
      "The check did not finish: 9 findings are not checked.",
    );
    expect(checkFailedText(summary({ verify: { ...VERIFY, unchecked: 1, failed } }))).toBe(
      "The check did not finish: 1 finding is not checked.",
    );
    // The check off: each finding is unchecked, but nothing failed.
    expect(checkFailedText(summary({ verify: { ...VERIFY, unchecked: 4 } }))).toBeNull();
    expect(checkFailedText(null)).toBeNull();
    // The second check after the failed check names its verdicts. When it settled every finding, no finding line shows.
    expect(checkFailedText(summary({ verify: { ...VERIFY, unchecked: 1, failed, second: { asked: 3, settled: 2 } } }))).toBe(
      "The check did not finish: 1 finding is not checked. A second check gave verdicts for 2 of 3 findings.",
    );
    expect(checkFailedText(summary({ verify: { ...VERIFY, unchecked: 0, failed, second: { asked: 3, settled: 3 } } }))).toBeNull();
    // A check of risks only keeps its line at zero findings.
    expect(checkFailedText(summary({ verify: { ...VERIFY, unchecked: 0, failed } }))).toBe(
      "The check did not finish: 0 findings are not checked.",
    );
  });

  test("the second check has its own phase part", () => {
    const s = summary({ phases: [{ name: "second-check", startedAt: 0, endedAt: 30_000, usage: null }] });
    expect(phaseParts(s)).toEqual(["Checking again 30 s"]);
  });

  test("a Not checked chip gets its reason from the run summary", () => {
    const check = { name: "check" as const, startedAt: 0, endedAt: 1, usage: null };
    const find = { name: "find" as const, startedAt: 0, endedAt: 1, usage: null };
    const why = (v: Partial<RunSummary["verify"]>, phases = [find, check]) =>
      uncheckedWhy(summary({ verify: { ...VERIFY, ...v }, phases }));
    const max = { kind: "max_turns" as const, text: "Reached maximum number of turns (25)" };
    expect(why({ failed: max, cut: "turns", turns: 25 })).toBe("the check reached its turn limit (25)");
    // A stored run from before the cut field: the kind still names the turn limit, without the cap.
    expect(why({ failed: max })).toBe("the check reached its turn limit");
    // A salvage result counts, so nothing failed, but the check process stopped at its cap.
    expect(why({ cut: "turns", turns: 13 })).toBe("the check reached its turn limit (13)");
    expect(why({ failed: { kind: "process", text: "The run passed its time limit." }, cut: "time" })).toBe(
      "the check stopped (time limit)",
    );
    expect(why({ failed: { kind: "schema", text: "Bad." } })).toBe("the check did not finish");
    expect(why({ cut: "stall" })).toBe("the check did not finish");
    expect(why({ off: true }, [find])).toBe("the check is off in this profile");
    // A stored run of a profile with the check off has no check phase.
    expect(why({}, [find])).toBe("the check did not run");
    expect(why({})).toBe("the check gave no verdict for it");
    expect(uncheckedWhy(summary())).toBeNull();
    expect(uncheckedWhy(null)).toBeNull();
    expect(draftGroups([], summary({ verify: { ...VERIFY, off: true } })).why).toBe("the check is off in this profile");
  });

  test("the reason shows only for a finding without a verdict; a draft from Explain or Ask was added after the check", () => {
    const why = "the check reached its turn limit (25)";
    expect(notCheckedText(finding(1), why)).toBe("Not checked: the check reached its turn limit (25)");
    expect(notCheckedText(finding(1), why, true)).toBe("Not checked: added after the check");
    expect(notCheckedText(finding(1, { fromExplain: 0 }), why)).toBe("Not checked: added after the check");
    expect(notCheckedText(finding(1, { fromAsk: 3 }), null)).toBe("Not checked: added after the check");
    expect(notCheckedText(finding(1), null)).toBeNull();
    // A restored refuted or duplicate finding shows Not checked too, but restoredNote names its verdict.
    expect(notCheckedText(finding(2, { verify: mark("refuted") }), why)).toBeNull();
    expect(notCheckedText(finding(3, { verify: mark("duplicate") }), why)).toBeNull();
    expect(notCheckedText({ ...finding(4), kind: "question" }, why)).toBeNull();
  });

  test("the questions that the check answered fold into one line with each question and its answer (review-questions.md)", () => {
    const fq = (answers: { text: string; answer: string }[]) =>
      summary({ finderQuestions: { asked: answers.length + 1, answered: answers.length, findings: 0, kept: 1, answers } });
    const a = { text: "Must `flush()` stay atomic?", answer: "Readers take the same lock." };
    expect(answeredQuestions(fq([a]))).toEqual({ label: "1 question answered by the check", items: [a] });
    expect(answeredQuestions(fq([a, { text: "Who reads b2?", answer: "  " }]))).toEqual({
      label: "2 questions answered by the check",
      items: [a, { text: "Who reads b2?", answer: "The check gave no reason." }],
    });
    // A run before prompt version 2.7 has no key. A run whose check answered nothing shows no line.
    expect(answeredQuestions(summary())).toBeNull();
    expect(answeredQuestions(fq([]))).toBeNull();
    expect(answeredQuestions(null)).toBeNull();
  });
});

describe("run log groups (design.md section 5.1)", () => {
  const ev = (id: string, seq: number, parent: string | null = null): RunEvent => ({
    id,
    seq,
    parent,
    tool: "Read",
    target: "x",
    status: "ok",
    note: null,
    agent: null,
    model: null,
    tokens: null,
    builtin: false,
    startedAt: 0,
    endedAt: 1,
  });

  test("the check events show under Check, after the finder events", () => {
    const tree = logTree([ev("a", 1), ev("check:b", 2), ev("check:c", 3, "check:b"), ev("d", 0)]);
    expect(logPhases(tree).map((g) => [g.phase, g.nodes.map((n) => n.e.id)])).toEqual([
      ["find", ["d", "a"]],
      ["check", ["check:b"]],
    ]);
    expect(logPhases(logTree([ev("a", 1)])).map((g) => g.phase)).toEqual(["find"]);
  });
});

describe("checks and volume of a profile (spec.md sections 1.1 to 1.4)", () => {
  test("the labels are the module labels of the review prompt", () => {
    expect(MODULE_LABEL).toEqual(Object.fromEntries(MODULE_IDS.map((m) => [m, MODULES[m].label])) as typeof MODULE_LABEL);
    expect([...SHOWN_CHECKS, ...MORE_CHECKS].sort()).toEqual([...MODULE_IDS].sort());
    expect(VOLUME_LINE.balanced).toBe(
      "Balanced: blockers, majors, and minors. Nits, low-confidence points, and refuted points wait in a fold.",
    );
  });

  test("the editor keeps the check step: an empty model or effort saves as null, and a bad model name is a problem", () => {
    const base = {
      id: "general",
      name: "Review",
      note: "",
      prompt: "P.",
      explain: false,
      docs: true,
      languageChecks: true,
      jiraFamily: false,
      waitJira: false,
      maxTurns: 100,
      skills: [],
      alwaysSkills: [],
      mcp: [],
      model: null,
      effort: null,
      advisor: null,
      advisorInReviews: true,
      reviewer: { model: null, effort: null, mode: "auto" as const },
      modules: ["security" as const],
      volume: "quiet" as const,
      verifier: { mode: "on" as const, model: null, effort: "high" as const },
      variants: [],
    };
    const [d] = toDrafts([base]);
    expect(d?.verifier).toEqual({ mode: "on", model: "", effort: "high", outcome: "hide" });
    expect(
      toProfiles([{ ...(d as NonNullable<typeof d>), verifier: { mode: "off", model: " ", effort: "", outcome: "hide" } }])[0],
    ).toMatchObject({
      modules: ["security"],
      volume: "quiet",
      verifier: { mode: "off", model: null, effort: null },
    });
    expect(
      problems({ ...(d as NonNullable<typeof d>), verifier: { mode: "on", model: "bad name", effort: "", outcome: "hide" } }).verifierModel,
    ).toBeTruthy();
  });
});

describe("the profile list and the run setup of the review brief (docs/plans/settings-redesign.md section 3.8)", () => {
  const profile = (id: string, o: Partial<ProfileDto> = {}): ProfileDto => ({
    id,
    name: id,
    note: "",
    explain: false,
    maxTurns: 100,
    model: null,
    effort: null,
    reviewerMode: "auto",
    skillCount: 0,
    alwaysSkills: [],
    mcpCount: 0,
    variants: [],
    ...o,
  });
  const review = profile("general");
  const explain = profile("explain", { explain: true });
  const ids = (l: ProfileDto[]) => l.map((p) => p.id);

  test("the brief lists the review profiles only, plus a chosen Explain profile", () => {
    const all = [review, profile("over"), explain, profile("security")];
    expect(ids(briefProfiles(all, review))).toEqual(["general", "over", "security"]);
    expect(ids(briefProfiles(all, explain))).toEqual(["general", "over", "explain", "security"]);
    // One review profile: no picker. A chosen Explain profile keeps the picker, so the user can pick the review profile again.
    expect(briefProfiles([review, explain], review)).toEqual([]);
    expect(ids(briefProfiles([review, explain], explain))).toEqual(["general", "explain"]);
    expect(briefProfiles([review, explain], undefined)).toEqual([]);
  });

  test("the run setup names the opt-in switches that are on and counts the experimental ones", () => {
    const base = "default model, default effort. Reviewer agents: Auto. No skills or MCP servers.";
    expect(profileSetupText(review, null)).toBe(base);
    expect(profileSetupText(profile("p", { variants: ["blind-spots", "lists2", "spec-focus", "stack", "twice"] }), null)).toBe(
      `${base} Stacked PRs, Thorough review. 2 experimental switches.`,
    );
    expect(profileSetupText(profile("p", { variants: ["spec-focus"] }), null)).toBe(`${base} 1 experimental switch.`);
    expect(profileSetupText(profile("p", { variants: ["submodules"] }), null)).toBe(`${base} Submodule changes.`);
    // A hidden variant has no editor control. An explain run ignores the variants.
    expect(profileSetupText(profile("p", { variants: ["lists2", "request-scope", "test-pass"] }), null)).toBe(base);
    expect(profileSetupText(profile("p", { explain: true, variants: ["twice", "spec-focus"] }), null)).toBe(
      "default model, default effort. No reviewer agents. No skills or MCP servers.",
    );
  });
});
