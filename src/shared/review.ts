// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Review and reply results (plan v3 WP9, replies.md WP17). zod parses the CLI output. reviewJsonSchema() and replyJsonSchema() feed --json-schema.
import { z } from "zod";
import { aiJsonSchema, exact } from "./caps";
import type { Volume } from "./dto";

export const severities = ["blocker", "major", "minor", "nit"] as const;
export const evidenceStatuses = ["code", "reproduced", "unverified"] as const;
export const confidences = ["high", "medium", "low"] as const;
export const MAX_FINDINGS = 100;

const lineNo = z.number().int().min(1);

// Raise it with each change of the review agent prompts. A run row with prompt_version NULL reads as "1".
// "2.0": the finder prompts of review v2 without the verify phase. "2.1": with the verify phase. "2.2": with the PR context rules.
// "2.3": the Build section of pr-context.md stays out of coverage, and a rule finding out of its scope stays as core.
// "2.4": the category classes that the check never hides, and the skip list of each language checklist.
// "2.5": the Fix rules that confirm the defect, keep the fix small, keep rules by design, and define scope.
// "2.6": the C# language checklist.
// "2.7": the finder looks for answers before it asks, the check judges each finder question, the issue tool lines, and the
// acceptance criteria of the intent module (docs/plans/review-v2/review-questions.md).
// "2.8": each lead with the Agent tool passes no model and no effort on an Agent call (Gate B38).
// "2.9": the lines of the former variant "preexisting" are always on, and the CLI schemas ask for the mark (docs/plans/review-v3.md WP-V6).
// The check of the former variant "risk-check" is always on, without risk question items (docs/plans/review-v2/risk-check.md WP-RC3).
// "2.10": the re-review finder gets no posted findings. The re-check phase has its own prompt (docs/plans/review-v2/recheck-findings.md).
// "2.11": the Rust language checklist, and three corrected lines: C++ atomics, C++ windows, and C# structs
// (docs/plans/review-v2/language-checks.md WP-LC1).
export const REVIEW_PROMPT_VERSION = "2.11";

const place = {
  path: z.string().describe("File path relative to the repository root, with / separators."),
  side: z.enum(["new", "old"]).describe("new: the line exists at the head commit. old: a removed line, numbered at the base commit."),
  line: lineNo.describe("First line of the range on that side."),
  lineEnd: lineNo.nullable().describe("Last line of the range, or null for one line."),
  anchorText: z.string().describe("Code copied verbatim from the lines line..lineEnd. It anchors the finding."),
};

export const finding = z.object({
  ...place,
  severity: z.enum(severities),
  category: z.string(),
  body: z.string(),
  evidence: z.string(),
  evidenceStatus: z.enum(evidenceStatuses),
  confidence: z.enum(confidences),
  agent: z.string().nullable().describe("Name of the subagent that found it, or null for the main agent."),
  // docs/plans/review-v2/spec.md section 1.5. The defaults keep results stored before these keys valid. --json-schema still lists them as required.
  title: z.string().max(200).default("").describe("The problem in one line of 12 words or fewer."),
  trigger: z
    .string()
    .max(2000)
    .default("")
    .describe("A concrete case: the input or state, the path through the code, and the wrong result. Empty when you cannot name one."),
  cause: z
    .object(place)
    .nullable()
    .default(null)
    .describe("The changed line that adds the problem, when the anchor is on unchanged code. null when the anchor is on a changed line."),
  // validate.ts matches rule verbatim against the loaded instruction files, and module is an ID, so a cut would change them.
  rule: exact(z.string().max(2000)).default("").describe("The exact sentence of the project rule, for a rule finding. Else empty."),
  module: exact(z.string().max(40)).default("core").describe("core, or the ID of the check section that found it."),
  // docs/plans/review-v3.md WP-V6. Optional, so results without the key parse. The CLI schemas list it as required (findingList).
  preexisting: z.boolean().optional(),
  // docs/plans/review-v2/minor-fold.md D2: the mark of the variant "minor-fold", removed on 2026-11-28. Findings stored before keep it.
  // The CLI schemas do not list it, and validate.ts drops it.
  polish: z.boolean().optional(),
});

// docs/plans/review-v3.md Q6: at most this many pre-existing findings per run (judge.ts settle).
export const PREEXISTING_MAX = 5;
const PREEXISTING = z
  .boolean()
  .describe("true only for a blocker or major problem in unchanged code that the change touches or relies on. Else false.");
const findingList = () => z.array(finding.omit({ preexisting: true, polish: true }).extend({ preexisting: PREEXISTING })).max(MAX_FINDINGS);

export const question = z.object({ text: z.string(), why: z.string() });

export const coverage = z.object({
  read: z.array(z.string()),
  skipped: z.array(z.string()),
  unavailable: z.array(z.string()),
  notChecked: z.array(z.string()),
});

// docs/plans/thread-outcome.md section 9: the outcome of a question that the user posted and another person answered.
export const answerOutcomes = ["settled", "followup", "issue"] as const;
export type AnswerOutcome = (typeof answerOutcomes)[number];
export const MAX_ANSWERED = 100;

export const answeredQuestion = z.object({
  thread: lineNo.describe("A thread number from ./context/questions.md."),
  // The defaults keep entries without these keys valid. --json-schema still lists them as required.
  question: lineNo
    .nullable()
    .default(null)
    .describe("The question number in that thread from ./context/questions.md. null for a thread with one question."),
  outcome: z
    .enum(answerOutcomes)
    .describe(
      "settled: the answer settles the question. followup: the answer is partial or unclear. issue: the answer shows a real problem.",
    ),
  evidence: z.string().describe("The message number of the answer and a short quote of it."),
  reply: z
    .string()
    .describe(
      "The reply as short Markdown in the user's voice. A thread gets one reply, so the other entries of the thread leave it empty.",
    ),
  finding: z
    .number()
    .int()
    .min(0)
    .nullable()
    .default(null)
    .describe("For issue: the index of the new finding in findings, counting from 0. Else null."),
});

export const reviewResult = z.object({
  summary: z.string().describe("One line."),
  risks: z.array(z.string()),
  questions: z.array(question),
  coverage,
  findings: z.array(finding).max(MAX_FINDINGS),
  // Results stored before this key get the default.
  answered: z
    .array(answeredQuestion)
    .max(MAX_ANSWERED)
    .default([])
    .describe("One entry for each question in ./context/questions.md that a newer message answers. Empty when that file does not exist."),
});

export type Side = Finding["side"];
export type Finding = z.infer<typeof finding>;
export type Question = z.infer<typeof question>;
export type Coverage = z.infer<typeof coverage>;
export type AnsweredQuestion = z.infer<typeof answeredQuestion>;
export type ReviewResult = z.infer<typeof reviewResult>;

// The CLI checks the schema with a default Ajv instance, which knows draft-07 only. A 2020-12 $schema fails every run.
// An Explain run gets no answered key: it judges no answer (docs/plans/thread-outcome.md section 9).
export const reviewJsonSchema = (explain = false): Record<string, unknown> => {
  const r = reviewResult.extend({ findings: findingList() });
  return aiJsonSchema(explain ? r.omit({ answered: true }) : r);
};

// docs/plans/review-v2/test-pass.md section 4: the run of the variant "test-pass" gives findings and coverage only.
export const testPassJsonSchema = (): Record<string, unknown> => aiJsonSchema(z.object({ findings: findingList(), coverage }));

// ---------- Verify phase (docs/plans/review-v2/spec.md sections 1.6 to 1.8) ----------

// The name verdicts belongs to the re-review verdicts below.
export const verifyVerdicts = ["confirmed", "refuted", "unsure", "question", "duplicate"] as const;
export type VerifyVerdictName = (typeof verifyVerdicts)[number];

// The place, the title, and the body of a defect that the verify phase reports. Its JSON schema is the one of prompt version 2.7.
const defect = z.object({
  ...place,
  title: z.string().max(200).describe("The defect in one line of 12 words or fewer."),
  body: z.string().max(2000).describe("The consequence and a fix direction in 3 sentences or fewer."),
});

export const verifyVerdict = z.object({
  candidate: lineNo.describe("A candidate number from ./context/candidates.md."),
  verdict: z.enum(verifyVerdicts),
  severity: z.enum(severities).describe("The severity after your check."),
  reason: z.string().max(1000).describe("One or two sentences: why this verdict, with path:line."),
  evidence: z.string().max(1000).describe("path:line of the line that confirms or refutes it."),
  // The defaults keep entries without these keys valid. --json-schema still lists them as required.
  duplicateOf: lineNo.nullable().default(null).describe("For duplicate: the candidate that it repeats. Else null."),
  question: z.string().max(1000).default("").describe("For question: the question for the author. Else empty."),
  // docs/plans/review-v2/review-questions.md and risk-check.md section 4.3: the defect that answers a finder question or risk.
  finding: defect
    .nullable()
    .default(null)
    .describe('For confirmed on a "## Question N" or "## Risk N" block: the place and the title of the defect. Else null.'),
});

// docs/plans/review-v2/obligations.md section 4.2: a thing that must be true at the head for the change to be complete.
export const MAX_OBLIGATIONS = 5;
export const obligationSources = ["surface", "criterion"] as const;
export const obligationStatuses = ["met", "deferred", "covered", "missing", "unsure"] as const;

export const obligation = z.object({
  source: z
    .enum(obligationSources)
    .describe(
      "surface: a public interface that the change adds, removes, or changes. criterion: an acceptance criterion or a stated requirement of the task.",
    ),
  must: z.string().max(300).describe("What must exist or change, and in which file, in one sentence."),
  consumer: z.string().max(200).describe("Who acts wrongly or fails when it is missing."),
  cite: z.object({
    path: z.string().describe("A repository path, or context/task.md, context/pr.md, or context/pr-context.md."),
    quote: z.string().max(500).describe("Text copied exactly from that file at the head."),
  }),
  status: z.enum(obligationStatuses),
  evidence: z
    .string()
    .max(1000)
    .describe("met: path:line. deferred: the line that names the other pull request or ticket. unsure: what is missing."),
  severity: z.enum(severities),
  duplicateOf: lineNo.nullable().default(null).describe("For covered: the block number in ./context/candidates.md. Else null."),
  finding: defect
    .extend({
      cause: z
        .object(place)
        .nullable()
        .default(null)
        .describe("The changed line that makes the obligation, when the anchor is on unchanged code. Else null."),
    })
    .nullable()
    .default(null)
    .describe("For missing: the place, the title, the body, and the cause. Else null."),
});

// Results stored before the obligations key get the default.
export const verifyResult = z.object({
  verdicts: z.array(verifyVerdict).max(MAX_FINDINGS),
  coverage,
  obligations: z.array(obligation).max(MAX_OBLIGATIONS).default([]),
});

export type VerifyVerdict = z.infer<typeof verifyVerdict>;
export type VerifyResult = z.infer<typeof verifyResult>;
export type Obligation = z.infer<typeof obligation>;
export type Defect = z.infer<typeof defect>;

// obligations: the check of obligations.md is on. Without it, the schema has no obligations key, as for the explain key above.
export const verifyJsonSchema = (obligations = false): Record<string, unknown> =>
  aiJsonSchema(obligations ? verifyResult : verifyResult.omit({ obligations: true }));

export type Severity = (typeof severities)[number];
// The check state of a finding item. It comes from the verdict at read time (spec.md section 1.7).
export type Check = "checked" | "unsure" | "unchecked";
// payload.verify of a finding item with a verdict. duplicateOf: an item ID. by: the agent that gave the verdict.
export type VerifyMark = Omit<VerifyVerdict, "candidate" | "question" | "duplicateOf" | "finding"> & {
  duplicateOf: number | null;
  by: string;
};
// docs/plans/review-v2/spec.md section 2.2: a discuss run withdrew the finding. run: that discuss run. was: the status before.
// restored: the user restored the finding. The mark stays.
export type WithdrawnMark = { run: number; reason: string; was: "new" | "accepted"; restored?: true };
// A finding item payload. finderSeverity: set when the verdict changed the severity. discardedBy "verify": a refuted or duplicate item.
// A restore removes discardedBy and keeps verify (spec.md section 1.8).
// spec.md section 2.2: a revision of a finding is a discarded finding item with revises (the finding ID) and discussedIn (the discuss
// run). It waits for Use the new text or Keep mine (items.ts) and never counts as a finding. dropped: Keep mine, Use the new text, or a
// newer revision ended the wait. revisedBy: on the finding, the revision whose text the user took.
// demoted: a refuted finding that stays in the list, last in its group (spec.md section 1.8).
// showUnsure: the run had the variant "show-unsure" (docs/eval/results.md, section "2026-11-29 next variants"). Absent: the variant was off.
// pushback (pushback.md section 6.23.2): Claude pushed back on the point in the judging row step. citeFound: the cite names a file of the
// part worktree, a plan file, or answers.md. fixedBy: the commit row of "Fix it anyway", else null.
// skipFix (ps5-plan.md D3): the user chose "Go on without these fixes". The loop fixes the point no more, and "Fix these too" lists it.
// fromRisk (postable-risks.md section 4.1): the index in summary.finderRisks.list of the same run. Only a found risk sets it.
// fromExplain (spec.md AC-B480): the index of the risk in explain_json of the same explain run. Add as draft sets it, so no check judged it.
// fromAsk (spec.md section 2.21): the ask run whose answer the user added as this draft. No check judged it either.
// postAnyway (AC-B483): the finding had the pre-existing mark, and Post anyway removed it.
export type FindingPayload = AnchoredFinding & {
  skipFix?: boolean;
  fromRisk?: number;
  fromExplain?: number;
  fromAsk?: number;
  postAnyway?: true;
  pushback?: {
    step: number;
    why: "already" | "invalid" | "plan" | "scope" | null;
    reason: string;
    cite: string;
    citeFound: boolean;
    fixedBy: number | null;
  };
  verify?: VerifyMark;
  // thorough-review.md D2: the own check verdict of a copy that mergeRuns hid. Restore puts it back as verify.
  ownVerify?: VerifyMark;
  finderSeverity?: Severity;
  discardedBy?: "verify";
  demoted?: true;
  showUnsure?: true;
  withdrawn?: WithdrawnMark;
  revises?: number;
  discussedIn?: number;
  dropped?: true;
  revisedBy?: number;
};

// spec.md section 1.7. A carried finding keeps its kind, so a question verdict on it reads as unsure.
export const checkOf = (p: { verify?: Pick<VerifyMark, "verdict"> }): Check =>
  p.verify?.verdict === "confirmed"
    ? "checked"
    : p.verify?.verdict === "unsure" || p.verify?.verdict === "question"
      ? "unsure"
      : "unchecked";

// main: the Drafts list. fold: "More" (quiet and balanced). hidden: refuted and duplicates, in the run record only. preexisting: a
// problem in unchanged code (docs/plans/review-v3.md WP-V6) in its own fold. It posts only after Post anyway. A finding that the user
// added from Explain or from Ask stays in main at every volume (spec.md AC-B481 and section 2.21). A polish point
// of a finding stored before 2026-11-28 (docs/plans/review-v2/minor-fold.md D3) goes to fold at quiet and balanced, whatever its severity.
export type DisplayGroup = "main" | "fold" | "preexisting" | "hidden";

// spec.md section 1.4: the place of a finding from its check, its severity, and the volume of its run. A run without a volume is from
// before review v2, which showed every finding. A demoted finding goes to fold (review-quality-2026.md E5). markCopy can keep demoted
// on a copy that a later check confirmed, so the verdict must also be refuted. showUnsure at balanced: an unsure finding above nit goes to
// main. The check caps an unsure finding at minor (judge.ts capOf), so it shows as minor.
export function displayGroup(
  p: Pick<FindingPayload, "severity" | "discardedBy" | "demoted" | "preexisting" | "polish" | "showUnsure" | "fromExplain" | "fromAsk"> & {
    verify?: Pick<VerifyMark, "verdict">;
  },
  volume: Volume | undefined,
): DisplayGroup {
  if (p.discardedBy === "verify") return "hidden";
  if (p.preexisting === true) return "preexisting";
  if (p.fromExplain !== undefined || p.fromAsk !== undefined) return "main";
  if (p.polish === true && (volume === "quiet" || volume === "balanced")) return "fold";
  if (p.demoted && p.verify?.verdict === "refuted" && (volume === "quiet" || volume === "balanced")) return "fold";
  const check = checkOf(p);
  if (volume === "quiet") return check !== "unsure" && (p.severity === "blocker" || p.severity === "major") ? "main" : "fold";
  if (volume === "balanced") return (check !== "unsure" || p.showUnsure === true) && p.severity !== "nit" ? "main" : "fold";
  return "main";
}

// docs/plans/review-v2/thorough-review.md D2: two findings of two runs are one point when path, side, preexisting, and polish are equal
// and the ranges overlap after one range grows by COPY_LINES at each end. The eval uses the same rule.
export const COPY_LINES = 3;
export type CopySpot = { path: string; side: Side; line: number; lineEnd: number | null; preexisting?: boolean; polish?: boolean };

// One to one, a to b only. Each b spot in order takes the unpaired a spot with the smallest gap between the ranges (0 when they
// overlap), then the first in order. Returns [a index, b index] in b order.
export function copyPairs(a: readonly CopySpot[], b: readonly CopySpot[]): [number, number][] {
  const gap = (x: CopySpot, y: CopySpot) => Math.max(0, y.line - (x.lineEnd ?? x.line), x.line - (y.lineEnd ?? y.line));
  const same = (x: CopySpot, y: CopySpot) =>
    x.path === y.path &&
    x.side === y.side &&
    (x.preexisting === true) === (y.preexisting === true) &&
    (x.polish === true) === (y.polish === true);
  const used = new Set<number>();
  const pairs: [number, number][] = [];
  for (const [j, y] of b.entries()) {
    let best: { i: number; d: number } | null = null;
    for (const [i, x] of a.entries()) {
      if (used.has(i) || !same(x, y)) continue;
      const d = gap(x, y);
      if (d <= COPY_LINES && (best === null || d < best.d)) best = { i, d };
    }
    if (best) {
      used.add(best.i);
      pairs.push([best.i, j]);
    }
  }
  return pairs;
}

// spec.md section 1.8: the bug classes in the order of the finder rule (catalog.ts finderRules). The categories are the finder rule
// and the words of the languages.ts items of each class. The modules are the check sections of a class.
const BUG_CLASSES: readonly { modules: readonly string[]; categories: readonly string[] }[] = [
  { modules: ["security"], categories: ["security", "injection", "sql", "deserialization", "unsafe-calls", "format"] },
  { modules: ["concurrency"], categories: ["concurrency", "races", "atomics", "locks", "threads", "async-tasks"] },
  { modules: [], categories: ["resource", "ownership", "resources", "memory", "windows"] },
  { modules: ["api"], categories: ["behavior", "abi", "packaging"] },
];
// The index of the bug class of a finding. A finding of no class gets BUG_CLASSES.length, so it sorts after each bug of its severity.
export function bugClass(c: { module?: string | null; category?: string }): number {
  const category = (c.category ?? "").trim().toLowerCase();
  const byCategory = BUG_CLASSES.findIndex((k) => k.categories.includes(category));
  if (byCategory >= 0) return byCategory;
  const byModule = BUG_CLASSES.findIndex((k) => k.modules.includes(c.module ?? "core"));
  return byModule >= 0 ? byModule : BUG_CLASSES.length;
}
// spec.md section 1.8: the classes that the check never hides.
export const neverHidden = (c: { module?: string | null; category?: string }) => bugClass(c) < BUG_CLASSES.length;

// ---------- Discuss a finding (docs/plans/review-v2/spec.md section 2) ----------

export const MAX_DISCUSS_MESSAGES = 100;
export const MAX_DISCUSS_ANSWER = 8000;
export const discussVerdicts = ["upheld", "revised", "withdrawn"] as const;
export type DiscussVerdict = (typeof discussVerdicts)[number];

// ---------- PR notes and cites (docs/plans/review-v2/spec.md section 2.9) ----------

// A note of the user has no visible limit. NOTE_TEXT_MAX only guards the server and the run prompt against a runaway paste.
export const NOTE_TEXT_MAX = 100_000;
// A suggestion of Claude is one sentence.
export const NOTE_PROPOSAL_MAX = 500;
export const MAX_NOTE_PROPOSALS = 2;
export const MAX_CITES = 5;

export const noteProposal = z.object({
  text: z.string().min(1).max(NOTE_PROPOSAL_MAX).describe("One sentence: the agreement or the wait that the thread shows."),
  thread: lineNo.describe("The thread in ./context/pr-context.md that shows it."),
  pr: z
    .number()
    .int()
    .positive()
    .nullable()
    .default(null)
    .describe("The number of another pull request in ./context/pr-context.md that this pull request waits for. Else null."),
});
export type NoteProposal = z.infer<typeof noteProposal>;

const cites = z
  .array(lineNo)
  .max(MAX_CITES)
  .default([])
  .describe("The numbers of other threads in ./context/pr-context.md whose decision this reply relies on. Else empty.");
const notes = z
  .array(noteProposal)
  .max(MAX_NOTE_PROPOSALS)
  .default([])
  .describe("Notes that you propose to the user. Empty when no thread shows an agreement of the user or a wait for another pull request.");

export const discussResult = z.object({
  answer: z.string().max(MAX_DISCUSS_ANSWER).describe("The answer as short Markdown."),
  verdict: z.enum(discussVerdicts),
  reason: z.string().max(500).describe("One line: why this verdict."),
  // The defaults keep results without these keys valid. --json-schema still lists them as required.
  revision: z
    .object({ severity: z.enum(severities), title: z.string().max(200), body: z.string().max(4000) })
    .nullable()
    .default(null)
    .describe("For revised: the new finding text. Else null."),
  reply: z.string().max(4000).default("").describe("For a posted finding: a reply to the thread in the user's voice, or empty."),
  coverage,
  notes,
  cites,
});

// docs/plans/review-v2/spec.md section 2.20: the talk about a question item. revised gives the new question text and its why.
export const discussQuestionResult = discussResult.extend({
  revision: z
    .object({ text: z.string().max(4000), why: z.string().max(4000) })
    .nullable()
    .default(null)
    .describe("For revised: the new question text and why the author must answer it. Else null."),
});

export type FindingRevision = NonNullable<z.infer<typeof discussResult>["revision"]>;
export type QuestionRevision = NonNullable<z.infer<typeof discussQuestionResult>["revision"]>;
export type DiscussResult = Omit<z.infer<typeof discussResult>, "revision"> & {
  revision: FindingRevision | QuestionRevision | VerdictRevision | null;
  plan?: PlanChange;
  planMissing?: true;
};
// review_run.discuss_json (spec.md sections 2.2 and 2.9). cites: the checked cites. notes: the IDs of the stored note suggestions.
// applied: the revision item, the discard of the item, or the reply draft that the run stored. changed: the item changed during
// the run, so the run applied nothing. A talk about a question stores a QuestionRevision.
// verdict-talk.md section 3, a talk about a verdict only: revision is a VerdictRevision. plan: the plan change that Claude proposes.
// planMissing: the plan does not hold the quote of the change. overtaken: why changed is set.
export type DiscussRecord = Pick<DiscussResult, "verdict" | "reason" | "revision" | "reply" | "cites" | "plan" | "planMissing"> & {
  notes: number[];
  applied: { revision?: number; discarded?: true; draft?: number };
  changed?: true;
  overtaken?: Overtaken;
};
// What ended a talk about a verdict before its answer. message: a new message in the thread. draft: the reply draft changed. sent: the
// comment went to Claude. resolved: the thread is resolved.
export type Overtaken = "message" | "draft" | "sent" | "resolved";

export const discussJsonSchema = (): Record<string, unknown> => aiJsonSchema(discussResult);
export const discussQuestionJsonSchema = (): Record<string, unknown> => aiJsonSchema(discussQuestionResult);
// A question item payload. withdrawn, revises, discussedIn, dropped, and revisedBy work as on FindingPayload (spec.md section 2.20).
export type QuestionPayload = Question & {
  fromRisk?: number;
  withdrawn?: WithdrawnMark;
  revises?: number;
  discussedIn?: number;
  dropped?: true;
  revisedBy?: number;
  // spec.md section 2.21: the ask run whose answer the user added as this draft.
  fromAsk?: number;
};

// ---------- Explain this PR (docs/plans/review-v2/spec.md section 3) ----------

export const MAX_WALKTHROUGH = 60_000;
export const MAX_DIAGRAMS = 3;
export const MAX_DIAGRAM_CHARS = 20_000;
export const fileRoles = ["core", "supporting", "tests", "config", "generated", "docs"] as const;
export type FileRole = (typeof fileRoles)[number];

export const explainResult = z.object({
  summary: z.string().max(300).describe("One line: what the change does."),
  walkthrough: z.string().max(MAX_WALKTHROUGH).describe("The walkthrough as Markdown. Links into the change use diff: links."),
  order: z
    .array(z.object({ path: z.string(), why: z.string().max(300) }))
    .max(60)
    .describe("The files in the order to read them."),
  files: z.array(z.object({ path: z.string(), role: z.enum(fileRoles), summary: z.string().max(600) })).max(300),
  risks: z
    .array(
      z.object({
        text: z.string().max(600),
        path: z.string().nullable(),
        side: z.enum(["new", "old"]),
        line: lineNo.nullable(),
        lineEnd: lineNo.nullable(),
        anchorText: z.string(),
      }),
    )
    .max(30),
  // The default keeps results without this key valid. --json-schema still lists it as required.
  glossary: z
    .array(z.object({ term: z.string().max(80), meaning: z.string().max(300) }))
    .max(40)
    .default([]),
  questions: z.array(question).max(20),
  coverage,
});

export type ExplainResult = z.infer<typeof explainResult>;
// The result as GET /api/prs/:id/explain gives it. draft: the risk has a stored anchor, so Add as draft can use it (spec.md AC-B480).
// A result stored before Add as draft has no anchor, and its risks only link into the diff.
export type ShownExplain = Omit<ExplainResult, "risks"> & { risks: (ExplainResult["risks"][number] & { draft?: true })[] };

export const explainJsonSchema = (): Record<string, unknown> => aiJsonSchema(explainResult);

// ---------- Reply drafts (plan replies.md WP17) ----------

export const replyActions = ["reply", "none"] as const;
export const MAX_REPLY_THREADS = 25;
// docs/plans/fix-ux.md WP3: the threads and findings of one Fix run together (limits.md decision 2).
export const MAX_FIX_ITEMS = 100;
// docs/plans/fix-ux.md: valid and partly tick a thread in the Fix list at the start.
// valid to question: the user answers a point of another person. settled to followup: the user made the point or asked the question.
export const judgements = ["valid", "partly", "invalid", "question", "settled", "unsettled", "followup"] as const;
export type Judgement = (typeof judgements)[number];

export const replyDraft = z.object({
  thread: lineNo.describe("A thread number from the Threads line."),
  action: z.enum(replyActions).describe("reply: the user should answer. none: the thread needs no answer from the user."),
  body: z.string().describe("The reply as short Markdown in the user's voice. Empty for none."),
  reason: z.string().describe("One line: why this reply, or why no reply."),
  evidenceStatus: z.enum(evidenceStatuses),
  judgement: z
    .enum(judgements)
    .nullable()
    .describe(
      "For a point or question of another person: valid: the review point is right. partly: only a part of it is right. invalid: the code is right as it is. question: the newest message asks a question. For a point or question of the user: settled: the code or the answers settle it. unsettled: a part is still missing. followup: the user asks a new question. null: the newest message asks for no change and asks no question.",
    ),
  // The defaults keep results without these keys valid. --json-schema still lists them as required.
  resolve: z
    .boolean()
    .default(false)
    .describe(
      "true: the code at the head commit or the answer in the thread settles the review point, so the thread can be resolved. Only with judgement settled.",
    ),
  resolveEvidence: z
    .string()
    .default("")
    .describe("For resolve true: the proof in one line, such as path:line at the head commit or the message that settles it. Else empty."),
  cites,
  // docs/plans/review-v2/part-session.md section 2.14. The default keeps drafts stored before it valid.
  group: lineNo
    .nullable()
    .default(null)
    .describe("Threads with one cause share a number, starting at 1. null: the judgement is null, or the instructions ask for no groups."),
});

export const replyResult = z.object({
  summary: z.string().describe("One line."),
  replies: z.array(replyDraft).max(MAX_REPLY_THREADS),
  coverage,
  notes,
});

// docs/plans/judge-comments.md: three more verdict words and a proof per verdict. Every reply run sends proofReplyResult (probe
// G-CE-P). A fix run sends proofFixResult only with the hidden variant "judge-proof". The app keeps judgement within judgements (judgementOf) and the word
// in ReplyPayload.verdict, so every reader of Judgement stays valid.
export const JUDGE_WORDS = ["already", "scope", "decision"] as const;
export type JudgeWord = (typeof JUDGE_WORDS)[number];
export const MAX_PROOF_QUOTE = 500;
// A shorter quote, such as "}" or "return", names no code: judge.ts checkProofs counts it as not found.
export const MIN_PROOF_CHARS = 12;
const proofField = z
  .object({
    path: z.string().describe("File path in ./repo relative to the repository root, with / separators. Never a file of ./context."),
    line: lineNo.describe("The line of the quote at the head commit."),
    quote: z.string().max(MAX_PROOF_QUOTE).describe("A short quote copied verbatim from that line of the file at the head commit."),
  })
  .nullable()
  .default(null);
const proofReplyDraft = replyDraft.extend({
  judgement: z
    .enum([...judgements, ...JUDGE_WORDS])
    .nullable()
    .describe(
      "For a point or question of another person: valid: the review point is right. partly: only a part of it is right. invalid: the review point is wrong. already: the code at the head commit already does what the comment asks. scope: the change belongs outside this pull request. decision: the user must choose between options. question: the newest message asks a question. For a point or question of the user: settled: the code or the answers settle it. unsettled: a part is still missing. followup: the user asks a new question. null: the newest message asks for no change and asks no question.",
    ),
  proof: proofField.describe(
    "For valid, partly, invalid, already, and scope: the code at the head commit that shows the judgement. The app checks the quote. Else null.",
  ),
});
export const proofReplyResult = replyResult.extend({ replies: z.array(proofReplyDraft).max(MAX_REPLY_THREADS) });
export type ProofReplyDraft = z.infer<typeof proofReplyDraft>;
// docs/plans/review-v2/build-record.md section 5: what a verdict rests on. Only a reply run with context/build-record.md sends the field.
export const BASIS_SOURCES = ["plan", "answers", "task"] as const;
export type BasisSource = (typeof BASIS_SOURCES)[number];
const basisReplyDraft = proofReplyDraft.extend({
  basis: z
    .object({
      source: z
        .enum(BASIS_SOURCES)
        .describe("plan: the plan of the task. answers: the answers of the user. task: the task text from the issue tracker."),
      quote: z.string().max(MAX_PROOF_QUOTE).describe("A short quote copied verbatim from ./context/task.md."),
    })
    .nullable()
    .default(null)
    .describe("Set it only when the plan, an answer of the user, or the task text decides the point. The app checks the quote. Else null."),
});
export const basisReplyResult = replyResult.extend({ replies: z.array(basisReplyDraft).max(MAX_REPLY_THREADS) });
// found: context/task.md, as the app wrote it, holds the quote (judge.ts judgeReplies).
export type Basis = { source: BasisSource; quote: string; found: boolean };
// The stored judgement of a verdict word: already and scope push back as invalid does, and decision asks for no action.
export const judgementOf = (j: ProofReplyDraft["judgement"]): Judgement | null =>
  j === "already" || j === "scope" ? "invalid" : j === "decision" ? null : j;
// found: the file at the head commit holds the quote (judge.ts checkProofs). It proves that the text exists, not the argument.
export type Proof = { path: string; line: number; quote: string; found: boolean };

// docs/plans/review-v2/verdict-talk.md section 3: the talk about the verdict of a reply draft. The app derives verdict (upheld or
// revised) from revision. plan: the run has the plan of the task, so the result also has basis and plan.
const verdictRevision = z.object({
  judgement: z
    .enum(["valid", "partly", "invalid", "question", ...JUDGE_WORDS])
    .describe(
      "valid: the review point is right. partly: only a part of it is right. invalid: the review point is wrong. already: the code at the head commit already does what the comment asks. scope: the change belongs outside this pull request. decision: the user must choose between options. question: the newest message asks a question.",
    ),
  body: z.string().max(4000).describe("The full reply as short Markdown in the user's voice."),
  proof: proofReplyDraft.shape.proof,
});
const REVISION_TEXT = "The new verdict with its reply. null when the verdict and the reply stay.";
const talkResult = discussResult
  .omit({ verdict: true, reply: true })
  .extend({ revision: verdictRevision.nullable().default(null).describe(REVISION_TEXT) });
const talkPlanResult = talkResult.extend({
  revision: verdictRevision.extend({ basis: basisReplyDraft.shape.basis }).nullable().default(null).describe(REVISION_TEXT),
  plan: z
    .object({
      quote: z
        .string()
        .max(MAX_PROOF_QUOTE)
        .describe('A short quote copied verbatim from the section "The plan of the task" of ./context/task.md.'),
      now: z.string().max(4000).describe("The text that replaces the quote."),
    })
    .nullable()
    .default(null)
    .describe("Set it only when the plan or an earlier answer of the user is wrong here. The app checks the quote. Else null."),
});
export const discussVerdictResult = (plan: boolean) => (plan ? talkPlanResult : talkResult);
export const discussVerdictJsonSchema = (plan: boolean): Record<string, unknown> => aiJsonSchema(discussVerdictResult(plan));
// A checked revision (judge.ts judgeVerdict). basis null: none, or a run without the plan.
export type VerdictRevision = {
  judgement: z.infer<typeof verdictRevision>["judgement"];
  body: string;
  proof: Proof | null;
  basis: Basis | null;
};
// The plan section of the run held quote. now: the text that replaces it.
export type PlanChange = { quote: string; now: string };

export type ReplyDraft = z.infer<typeof replyDraft>;
export type ReplyResult = z.infer<typeof replyResult>;
// review: a review run, such as the reply to an answered question. reply: a reply run. fix: a "Fixed in" draft. nofix: the reply of a fix note without a fix. session: an import of
// your session. resolve: a proposal of the re-check of posted findings, with or without a reply (docs/plans/review-v2/recheck-findings.md
// section 6.9). user: a draft that the user wrote. A "Won't fix" draft of a user decline
// has origin nofix and declined set. discuss: a talk about a posted finding (docs/plans/review-v2/spec.md section 2.5), or a new verdict
// from a talk about a verdict (outcome.ts fromTalk).
export const replyOrigins = ["review", "reply", "fix", "nofix", "session", "resolve", "user", "discuss"] as const;
export type ReplyOrigin = (typeof replyOrigins)[number];
// replyTo: the message that the reply answers. The post uses it as the parent.
// judgement: absent in drafts stored before Release 3. Read it as null.
// fix: a "Fixed in" reply. It posts only when the PR commits hold the commit (plan r3). id: the fix_commit row, null for a task
// commit (docs/plans/review-v2/ps6-ps7-plan.md section 1 item 4). replaced: the drafts that the commit discarded. Undo brings them back.
// group: the group of the thread in a reply run of a task PR. Absent in older drafts: read it as null.
// resolve, resolveEvidence: the proposal to resolve the thread. Absent in drafts stored before it existed.
// resolveTick: the user's choice to resolve the thread after the post. Only a ticked draft resolves.
// threadOpen: the thread was open when the app stored the draft. Absent in drafts stored before it existed.
// origin: the writer of the draft (docs/plans/thread-outcome.md). Absent in drafts stored before it existed.
// declined: the fix run whose proposal the user declined with this draft, else null. No writer replaces such a draft (drafts.ts userDraft).
// revises: the ID of the user's draft that this draft revises. A revision waits as a discarded item until the user picks Use revision
// or Keep mine (items.ts). It is never the current draft of its thread (drafts.ts CURRENT_DRAFTS). Use revision removes the key.
// dropped: Keep mine or a newer revision dropped this revision. The row stays, because SQLite gives the ID of a deleted last row again.
// discardedBy: who discarded the draft. ai: a reply run found that no reply is needed. Absent: the user, or a draft stored before it
// existed. A draft that the AI discarded is no user decline (drafts.ts userDraft).
// touchedAt: the time (ms) of the last accept, edit, plain, reply-to-newest, or use-revision. Absent: no such action since it existed.
// revisionOf: on a used revision, the ID of the user's draft that it revised (items.ts takeRevision).
// cites: the other threads whose decision the reply relies on (spec.md section 2.9). Absent in older drafts: read it as [].
// quote: origin review only, the check of the quote in reason (review/quote.ts). Absent: the app did not check it.
// recheck: the verdict of the re-check phase that wrote the proposal (docs/plans/review-v2/recheck-findings.md). Absent: another writer.
// head: the PR head that the phase checked. Absent in proposals stored before 2026-12-16.
// verdict: the verdict word of a reply run that judgements has no word for. judgement then holds judgementOf(verdict). Absent: another
// word, or a reply run before 2026-12-20 without the variant "judge-proof".
// proof: the proof of the verdict of a reply run, with the app check. null: the run gave no proof. Absent: another writer, or a reply
// run before 2026-12-20 without the variant "judge-proof".
// basis: the plan, answer, or task text of the verdict, with the app check. null: the run gave none. Absent: a run without the build record.
// plan: only on a waiting revision of a talk about a verdict, the plan change that goes with it (verdict-talk.md section 3).
// fix.pr: the PR that must show the commit, when it is another PR of the task part (build-record.md section 15.4). Absent: the own PR.
export type QuoteCheck = { found: boolean; messages: number[] };
export type ReplyPayload = Omit<ReplyDraft, "judgement" | "resolve" | "resolveEvidence" | "cites" | "group"> & {
  cites?: number[];
  judgement?: Judgement | null;
  group?: number | null;
  replyTo: number;
  fix?: { id: number | null; commit: string; pr?: number; replaced?: number[] };
  resolve?: boolean;
  resolveEvidence?: string;
  resolveTick?: boolean;
  threadOpen?: boolean;
  origin?: ReplyOrigin;
  quote?: QuoteCheck;
  declined?: { run: number } | null;
  revises?: number;
  dropped?: true;
  discardedBy?: "ai" | "user";
  touchedAt?: number;
  revisionOf?: number;
  recheck?: { verdict: RecheckVerdict; head?: string };
  verdict?: JudgeWord;
  proof?: Proof | null;
  basis?: Basis | null;
  plan?: PlanChange;
};

// recheck-findings.md section 7: the re-check did not find the code, and you gave the proposal no text and no tick. Its card has only
// Resolve thread and Keep open, so a discard of it means Keep open.
export const codeGone = (p: ReplyPayload, edited: boolean) =>
  p.origin === "resolve" && p.recheck?.verdict === "outdated" && !edited && !p.resolveTick;

// proof: a reply run of the app always sends true (probe G-CE-P). basis: the run has context/build-record.md.
export const replyJsonSchema = (proof = false, basis = false): Record<string, unknown> =>
  aiJsonSchema(basis ? basisReplyResult : proof ? proofReplyResult : replyResult);

// ---------- Fix runs (plan r3) ----------

export const MAX_FIX_EDITS = 50;
// The UTF-8 bytes of all old and new texts of one fix result.
export const MAX_FIX_BYTES = 200_000;
export const MAX_EDIT_TEXT = 20_000;

// docs/plans/fix-ux.md WP3: each note and each edit names exactly one thread or one finding. validateFix checks it.
const fixTarget = {
  thread: lineNo.optional().describe("A thread number from the Fix threads line. Leave it out for a finding."),
  finding: lineNo.optional().describe("A finding ID from the Fix findings line. Leave it out for a thread."),
};

export const fixEdit = z.object({
  ...fixTarget,
  path: z.string().describe("File path relative to the repository root, with / separators."),
  // An edit text must stay verbatim, so the app never cuts it.
  old: exact(
    z
      .string()
      .max(MAX_EDIT_TEXT)
      .describe("Text copied verbatim from the file at the head commit. It must match exactly one place. Empty only for a new file."),
  ),
  new: exact(z.string().max(MAX_EDIT_TEXT).describe("The text that replaces old.")),
});

// docs/plans/thread-outcome.md: why a note gives no fix. The app adds "dropped" when validateFix drops every edit of a note.
export const fixWhys = ["already", "invalid", "scope", "decision", "risk", "unclear"] as const;
export type FixWhy = (typeof fixWhys)[number] | "dropped";

export const fixThread = z.object({
  ...fixTarget,
  fixed: z.boolean().describe("true: the edits of this thread or finding fix the review point."),
  reason: z.string().describe("One line: what the edits change, or why there is no fix."),
  // The defaults keep notes stored before these keys valid. --json-schema still lists them as required.
  why: z
    .enum(fixWhys)
    .nullable()
    .default(null)
    .describe(
      "For fixed false: already: the code already does what the comment asks. invalid: the review point is wrong. scope: the change belongs outside this pull request. decision: the user must choose between options. risk: the fix can break other code. unclear: the comment does not say what to change. null for fixed true.",
    ),
  reply: z
    .string()
    .default("")
    .describe(
      "For a thread: short Markdown in the user's voice. For fixed false: the answer to the commenter. For fixed true: what the edits change. Empty for a finding.",
    ),
});

export const fixResult = z.object({
  summary: z.string().describe("One line."),
  threads: z.array(fixThread).max(MAX_FIX_ITEMS).describe("One entry per thread and per finding."),
  edits: z.array(fixEdit).max(MAX_FIX_EDITS),
  coverage,
});

// docs/plans/judge-comments.md, the hidden variant "judge-proof": a proof for each note without a fix.
const proofFixThread = fixThread.extend({
  proof: proofField.describe(
    "For fixed false with why already, invalid, or scope: the code at the head commit that shows the reason. The app checks the quote. Else null.",
  ),
});
export const proofFixResult = fixResult.extend({
  threads: z.array(proofFixThread).max(MAX_FIX_ITEMS).describe("One entry per thread and per finding."),
});

// docs/plans/judge-feedback.md section 4.4: a follow-up fix run ("Tell Claude") can keep the earlier fix of a point.
const tellNote = {
  kept: z
    .boolean()
    .default(false)
    .describe(
      "true: the earlier fix of this point stays, because the code and the pasted output do not support the user's claim. Then fixed is false and the point has no edits.",
    ),
  answer: z
    .string()
    .default("")
    .describe("Short Markdown to the user: what the new edits change, or the evidence why the earlier fix stays."),
};
export const tellFixResult = fixResult.extend({
  threads: z.array(fixThread.extend(tellNote)).max(MAX_FIX_ITEMS).describe("One entry per thread and per finding."),
});
export const tellProofFixResult = fixResult.extend({
  threads: z.array(proofFixThread.extend(tellNote)).max(MAX_FIX_ITEMS).describe("One entry per thread and per finding."),
});

export type FixEdit = z.infer<typeof fixEdit>;
export type FixThread = z.infer<typeof fixThread>;
// A stored note. Only the app sets why to "dropped". drops: the drop reasons of its edits, only with why "dropped".
// declined: the user declined the proposal ("Don't fix"). draft: the "Won't fix" reply draft of a thread. replaced: the open drafts
// that it discarded. Undo of the decline brings the newest back.
// replyTo: a thread note only, set by the app: the newest live message of the thread at the run start. A newer message makes the note
// out of date (docs/plans/judge-comments.md section 4). Absent in notes stored before 2026-12-19.
// proof: as ReplyPayload proof, for a run with the variant "judge-proof" only. kept, answer: a note of a follow-up fix run only
// (docs/plans/judge-feedback.md section 4.4). A kept note has fixed false, why null, and no edits.
export type FixDecline = { reason: string; draft?: number; replaced?: number[] };
export type FixNote = Omit<FixThread, "why"> & {
  why: FixWhy | null;
  drops?: string[];
  declined?: FixDecline;
  replyTo?: number;
  proof?: Proof | null;
  kept?: boolean;
  answer?: string;
};
export type FixResult = z.infer<typeof fixResult>;

// "Change it anyway": the run keeps the earlier fix only when no edit can make the change.
const anywayNote = {
  ...tellNote,
  kept: z
    .boolean()
    .default(false)
    .describe(
      "true: the earlier fix of this point stays, because no edit can make the change. Then fixed is false and the point has no edits.",
    ),
};

// proof: the variant "judge-proof" is on. tell: a follow-up fix run. anyway: "Change it anyway", only with tell. It changes no field.
export const fixJsonSchema = (proof = false, tell = false, anyway = false): Record<string, unknown> =>
  aiJsonSchema(
    tell && anyway
      ? fixResult.extend({
          threads: z
            .array((proof ? proofFixThread : fixThread).extend(anywayNote))
            .max(MAX_FIX_ITEMS)
            .describe("One entry per thread and per finding."),
        })
      : tell
        ? proof
          ? tellProofFixResult
          : tellFixResult
        : proof
          ? proofFixResult
          : fixResult,
  );

const fixNotes = z.array(
  fixThread.extend({
    why: z
      .enum([...fixWhys, "dropped"])
      .nullable()
      .default(null),
    drops: z.array(z.string()).optional(),
    declined: z
      .object({ reason: z.string(), draft: z.number().int().optional(), replaced: z.array(z.number().int()).optional() })
      .optional(),
    replyTo: z.number().int().optional(),
    proof: z.object({ path: z.string(), line: z.number().int(), quote: z.string(), found: z.boolean() }).nullable().optional(),
    kept: z.boolean().optional(),
    answer: z.string().optional(),
  }),
);
// review_run.fix_json. Notes stored before why and reply existed get the defaults.
export const parseFixNotes = (json: string | null): FixNote[] => (json ? fixNotes.parse(JSON.parse(json)) : []);

// The edit rules of every run that proposes edits: the fix agent (catalog.ts) and a session run that proposes fixes (consult.ts).
// edits.ts deniedPath enforces the path rules. workspace.ts sanitize gives the *.untrusted.md names.
export const FIX_EDIT_RULES = [
  "Copy old verbatim from the file in ./repo. old must match exactly one place in the file. Add nearby lines to old when the text occurs more than once.",
  "Keep old as short as a unique match allows.",
  "Leave old empty only for a new file.",
  "Change only the lines that the fix needs. Do not reformat, rename, reorder, or refactor other code.",
  "Never edit .claude folders, .mcp.json, CLAUDE.md, CLAUDE.local.md, AGENTS.md, .gitmodules, or the sources of git hooks: .githooks, .husky, and the pre-commit, lefthook, lint-staged, and commitlint configs.",
  "./repo shows CLAUDE.md, CLAUDE.local.md, and AGENTS.md as *.untrusted.md files. Never edit them under either name.",
];

// docs/plans/thread-outcome.md: the why rules of the fix agent (catalog.ts) and of a session run that proposes fixes (consult.ts).
export const FIX_WHY_RULES = [
  "When fixed is false, set why to one of these values.",
  '"already": the code already does what the comment asks.',
  '"invalid": the review point is wrong.',
  '"scope": the change belongs outside this pull request.',
  "A defect that this change adds is always in scope.",
  'A request for more than the goal in ./context/pr.md or ./context/task.md is "scope".',
  '"decision": the user must choose between options.',
  '"risk": the fix can break other code.',
  '"unclear": the comment does not say what to change.',
  "When fixed is true, set why to null.",
];

// ---------- Re-review (plan r2 S-RR) ----------

export const verdicts = ["open", "fixed", "outdated"] as const;
export type Verdict = (typeof verdicts)[number];

export const earlierVerdict = z.object({
  id: lineNo.describe("An ID from the Earlier findings line."),
  status: z
    .enum(verdicts)
    .describe("open: the problem is still in the code. fixed: the new commits fix it. outdated: the code that it names is gone."),
  reason: z.string().describe("One line."),
  path: z.string().nullable().describe("The current path of an open finding when the file moved, else null."),
  line: lineNo.nullable().describe("The current first line of an open finding when the code moved, else null."),
});

export const MAX_EARLIER = 100;
export const rereviewResult = reviewResult.extend({ earlier: z.array(earlierVerdict).max(MAX_EARLIER) });

export type EarlierVerdict = z.infer<typeof earlierVerdict>;
export type RereviewResult = z.infer<typeof rereviewResult>;

export const rereviewJsonSchema = (): Record<string, unknown> => aiJsonSchema(rereviewResult.extend({ findings: findingList() }));

// ---------- Re-check of posted findings (docs/plans/review-v2/recheck-findings.md section 6.6) ----------

// invalid: the finding was wrong when the user posted it. The finder verdicts above stay as they are.
export const recheckVerdicts = ["open", "fixed", "invalid", "outdated"] as const;
export type RecheckVerdict = (typeof recheckVerdicts)[number];

export const recheckEntry = z.object({
  id: lineNo.describe("An ID from the Posted findings line."),
  verdict: z
    .enum(recheckVerdicts)
    .describe(
      "open: the problem is still in the code at the head commit. fixed: the code changed after the post, and the problem is gone. invalid: the finding was wrong when the user posted it. outdated: the code that it names is gone.",
    ),
  reason: z.string().describe("One line of proof, such as path:line at the head commit."),
  reply: z.string().describe("For invalid only: short Markdown in the user's voice. Else empty."),
});

export const recheckResult = z.object({ rechecked: z.array(recheckEntry).max(MAX_EARLIER) });

export type RecheckEntry = z.infer<typeof recheckEntry>;
export type RecheckResult = z.infer<typeof recheckResult>;

export const recheckJsonSchema = (): Record<string, unknown> => aiJsonSchema(recheckResult);

// A finding or question that a re-review copied from its base run. from: the source item ID. since: the head that the base run reviewed.
// unplaced: findings only, the line that the user chose at that head. The app could not place it for sure at the new head, so anchor holds
// only a line number, and the copy waits for a new accept.
export type Carried = { from: number; verdict: Verdict; reason: string; since: string; unplaced?: number };

// docs/plans/fix-ux.md decision 3: a fix commit that covers an open finding discards it with this mark. id: the fix_commit ID.
// was: the status before the mark. An undo of the commit and a restore by the user return it. A restore keeps the mark.
export type FixedMark = { id: number; commit: string; short: string; was: "new" | "accepted" };

// docs/plans/session-consult.md part C: the verdict of the session that wrote the code. run: the consult run of the import.
// was: findings only, the status before a reject discarded it. replaced: reply drafts only, the open drafts that it replaced.
// A reject mark lives only while its discard holds: a restore or an undo removes it.
export type SessionMark = {
  run: number;
  verdict: "accept" | "reject" | "question";
  reason: string;
  was?: "new" | "accepted";
  replaced?: { id: number; was: "new" | "accepted" }[];
};

// ---------- Ask (plan r2 S-ASK) ----------

export const MAX_QUESTION = 4000;
export const MAX_ANSWER = 20_000;

export const askResult = z.object({
  answer: z.string().max(MAX_ANSWER).describe("The answer as Markdown."),
  // docs/plans/review-v2/spec.md section 2.21: "Add as draft" makes a finding at this place. The default keeps older results valid, and
  // a place that fails the schema becomes null, so it never fails the answer.
  place: z
    .object(place)
    .nullable()
    .default(null)
    .catch(null)
    .describe("The one place in the change that the answer is about. null when the answer is not about one place."),
  coverage,
});

export type AskResult = z.infer<typeof askResult>;

export const askJsonSchema = (): Record<string, unknown> => aiJsonSchema(askResult);

// ---------- Write description ----------

// App caps. Bitbucket applies its own limits on the update and names a refusal.
export const MAX_PR_TITLE = 255;
export const MAX_PR_DESCRIPTION = 30_000;

export const describeResult = z.object({
  title: z.string().trim().min(1).max(MAX_PR_TITLE).describe("The pull request title. One line."),
  description: z.string().max(MAX_PR_DESCRIPTION).describe("The pull request description as Markdown."),
  coverage,
});

export type DescribeResult = z.infer<typeof describeResult>;

export const describeJsonSchema = (): Record<string, unknown> => aiJsonSchema(describeResult);

// ---------- Second opinion on push-backs (pushback.md section 6.23.12) ----------

export const ADVICE_REASON_MAX = 500;
export const ADVICE_CITE_MAX = 300;

export const adviceEntry = z.object({
  id: z.number().int().describe("The push-back ID from a '## Push-back <id>:' heading of ./context/pushbacks.md."),
  recommend: z
    .enum(["accept", "fix"])
    .describe("accept: the push-back is right, and the point can close. fix: the point is right, and Claude must fix it."),
  reason: z.string().trim().min(1).max(ADVICE_REASON_MAX).describe("Your reason in one or two short sentences."),
  cite: z.string().trim().max(ADVICE_CITE_MAX).describe("The proof: path:line in ./repo, or spec/<file>.md#<heading>. Empty when none."),
});
export type AdviceEntry = z.infer<typeof adviceEntry>;

export const adviceResult = z.object({
  advice: z.array(adviceEntry).max(MAX_FINDINGS).describe("One entry for each push-back of ./context/pushbacks.md."),
  coverage,
});
export type AdviceResult = z.infer<typeof adviceResult>;

export const adviceJsonSchema = (): Record<string, unknown> => aiJsonSchema(adviceResult);

// ---------- Improve prompt ----------

// The server extends prompt with the profile prompt rule of dto.ts. dto.ts imports this module, so this module cannot import it.
export const improveResult = z.object({
  prompt: z.string(),
  reasons: z.array(z.string().trim().min(1)).describe("One short line for each change."),
});

// ---------- Suggested checks (docs/plans/review-v2/suggested-checks.md section 7) ----------

export const MAX_SUGGESTIONS = 5;
// The app builds "When <when>, check that <look>." and drops a sentence over CHECK_TEXT_MAX of dto.ts. So when and look have no cap here:
// a cut would change what the check says.
export const suggestedCheck = z.object({
  when: z.string().trim().min(1).describe('The change that the check applies to, as the words after "When". No final period.'),
  look: z.string().trim().min(1).describe('The fact to check, as the words after "check that". No final period.'),
  threads: z.array(z.number().int()).describe("The numbers of the threads that show the defect, from ./context/threads.md."),
  why: z.string().trim().min(1).max(300).describe("One sentence: what these comments have in common."),
});
export type SuggestedCheck = z.infer<typeof suggestedCheck>;
export const suggestResult = z.object({
  checks: z.array(suggestedCheck).max(MAX_SUGGESTIONS).describe("The strongest first. Empty when no kind of defect repeats."),
});
export type SuggestResult = z.infer<typeof suggestResult>;

export const suggestJsonSchema = (): Record<string, unknown> => aiJsonSchema(suggestResult);

// ---------- Validator output ----------

export type DiffKind = "add" | "del" | "ctx";

// n: the line number on the side of its kind. ctx lines use the number on the finding's side.
// hunk: a ctx line that the diff hunks show. Other ctx lines are outside the diff.
// old: the old-side number of a hunk ctx line on the new side. Bitbucket numbers a CONTEXT anchor on the old side (Gate v3 U4).
export type ExcerptLine = { n: number; kind: DiffKind; text: string; hunk?: true; old?: number };

// exact: the reported range holds the quote. moved: another range holds it. outside: a line of the range is not in the diff.
export type AnchorState = "exact" | "moved" | "outside";

export type Anchor = {
  state: AnchorState;
  // The path in the diff. oldPath is set only for a renamed file.
  path: string;
  oldPath: string | null;
  line: number;
  lineEnd: number;
  excerpt: ExcerptLine[];
};

// A finding as review_item.payload_json and summary_json.dropped store it. Rows stored before review v2 lack the v2 keys.
type V2Keys = "title" | "trigger" | "cause" | "rule" | "module";
export type StoredFinding = Omit<Finding, V2Keys> & Partial<Pick<Finding, V2Keys>>;

// cause.anchor: set when the anchor holds no changed line and the cause range does (spec.md section 1.7).
export type Cause = NonNullable<Finding["cause"]>;
// movedFrom: the place that the finder gave, when validate.ts moved the finding to the one exact match in another changed file.
export type AnchoredFinding = Omit<StoredFinding, "cause"> & {
  cause?: (Cause & { anchor?: Anchor }) | null;
  anchor: Anchor;
  movedFrom?: { path: string; line: number };
  // docs/plans/review-v2/focused-passes.md section 4.4: the finder pass of the finding, from 1. Only judge.ts mergeFound sets it.
  pass?: number;
};

// path: absolute, "..", or outside the snapshot. file: no such file on that side. match: the quote is not in the file.
// size: the file or the range is above the scan limits. unchanged: neither the anchor nor the cause holds a changed line.
// rule: no loaded instruction file holds the quoted rule.
export type DropReason = "path" | "file" | "match" | "size" | "unchanged" | "rule";
export type DroppedFinding = StoredFinding & { reason: DropReason };

export type ValidatedResult = Omit<ReviewResult, "findings"> & { findings: AnchoredFinding[]; dropped: DroppedFinding[] };

// A user move may pick only these lines: the excerpt lines that exist on the finding's side.
export const moveChoices = (excerpt: ExcerptLine[], side: Side): number[] =>
  excerpt.filter((l) => l.kind !== (side === "new" ? "del" : "add")).map((l) => l.n);

// The code of line n on the finding's side. undefined: the line is not in the excerpt.
export const lineOf = (excerpt: ExcerptLine[], side: Side, n: number): string | undefined =>
  excerpt.find((l) => l.n === n && l.kind !== (side === "new" ? "del" : "add"))?.text;

// The excerpt line n of the finding's side, if the diff shows it. Excerpts stored without the hunk flag count ctx lines as outside.
export const diffLine = (excerpt: ExcerptLine[], side: Side, n: number): ExcerptLine | undefined =>
  excerpt.find((l) => l.n === n && (l.kind === (side === "new" ? "add" : "del") || (l.kind === "ctx" && l.hunk === true)));
