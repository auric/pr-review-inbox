// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Pure review UI rules (plan v3 WP11, prototype/v3, replies.md step 6). No DOM access, so bun test runs them directly.
import {
  type BriefDto,
  type CommitDto,
  type ExcerptLine,
  type InstructionFileDto,
  type ItemActionInput,
  isQuestion,
  type ModuleId,
  type ProfileDto,
  type PrRow,
  type ReviewerMode,
  type ReviewItemDto,
  type RiskOutcome,
  type RunDetail,
  type RunDto,
  type RunKind,
  type RunnerDefaults,
  type RunSetup,
  type RunSlotsDto,
  type RunSummary,
  type RunUsage,
  type SlotRunDto,
  sharesPr,
  type Volume,
} from "../../shared/dto";
import { fromTalk, plural, shortHash, touchedDraft, undecidedGone } from "../../shared/outcome";
import {
  type Anchor,
  type AnchoredFinding,
  bugClass,
  type Check,
  type Coverage,
  checkOf,
  type DropReason,
  displayGroup,
  type FindingPayload,
  MAX_REPLY_THREADS,
  type ReplyPayload,
  type Side,
  severities,
  type Verdict,
} from "../../shared/review";
import { eventPhase, type RunEvent } from "../../shared/run-log";
import type { Turn } from "../../shared/turn";
import { lineText } from "../../shared/types";
import { EXPERIMENTAL, notWhile, OPT_INS } from "../settings/profiles";
import { matches } from "../shell/model";
import { sizeText } from "./tasks";

// src/shared/outcome.ts holds these, so the PR context file of a run uses the same words.
export { lineText, plural, shortHash, touchedDraft, undecidedGone };

const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);

// Base UI Switch clicks itself on Enter with no modifier check and skips the click only on a prevented keydown.
export const keepModEnter = (e: { key: string; ctrlKey: boolean; metaKey: boolean; preventDefault: () => void }) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) e.preventDefault();
};

// run-log.ts: the agent tool is always "Agent".
export const AGENT = "Agent";

// ---------- Run log ----------

export type LogNode = { e: RunEvent; kids: LogNode[] };

// The tree comes from parent alone. An event with an unknown parent, or one that a parent cycle hides, shows at the top level.
export function logTree(events: RunEvent[]): LogNode[] {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  const ids = new Set(sorted.map((e) => e.id));
  const kids = new Map<string | null, RunEvent[]>();
  for (const e of sorted) {
    const p = e.parent !== null && e.parent !== e.id && ids.has(e.parent) ? e.parent : null;
    const list = kids.get(p);
    if (list) list.push(e);
    else kids.set(p, [e]);
  }
  const seen = new Set<string>();
  const build = (p: string | null): LogNode[] =>
    (kids.get(p) ?? []).flatMap((e) => {
      if (seen.has(e.id)) return [];
      seen.add(e.id);
      return [{ e, kids: build(e.id) }];
    });
  const roots = build(null);
  for (const e of sorted) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    roots.push({ e, kids: build(e.id) });
  }
  return roots;
}

// The top-level nodes of the log by phase in run order: the re-check of posted findings (docs/plans/review-v2/recheck-findings.md
// section 7), the finder, then the check (design.md section 5.1). Only phases with events give a group. A run with no event gives one
// empty finder group.
export function logPhases(tree: LogNode[]): { phase: "recheck" | "find" | "check"; nodes: LogNode[] }[] {
  const groups = (["recheck", "find", "check"] as const)
    .map((phase) => ({ phase, nodes: tree.filter((n) => eventPhase(n.e) === phase) }))
    .filter((g) => g.nodes.length);
  return groups.length ? groups : [{ phase: "find", nodes: tree }];
}

// Finished tool calls of all agents. Agent calls count as agents (prototype/v3 toolCalls, agentCount).
export const toolCalls = (events: RunEvent[]) => events.filter((e) => e.tool !== AGENT && e.status !== "running").length;
export const agentCount = (events: RunEvent[]) => events.filter((e) => e.tool === AGENT).length;

export function agentInfo(n: LogNode) {
  const calls = n.kids.filter((k) => k.e.tool !== AGENT && k.e.status !== "running").length;
  return { calls, words: `${plural(calls, "tool call")}${n.e.status === "running" ? " so far" : ""}` };
}

// The facts of one Agent call that the stream gave: "built-in, <model>, 5k tokens".
export const agentDetails = (e: RunEvent) =>
  [e.builtin ? "built-in" : "", e.model ?? "", e.tokens === null ? "" : tokenText(e.tokens)].filter(Boolean).join(", ");

// The subagents of a run, one part per name in call order: "rl-reviewer ×3 (<model>)". null: the run used none.
export function subagentText(events: RunEvent[]): string | null {
  const by = new Map<string, { n: number; builtin: boolean; models: Set<string> }>();
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (e.tool !== AGENT) continue;
    const name = e.agent ?? "unnamed";
    const g = by.get(name) ?? { n: 0, builtin: false, models: new Set<string>() };
    g.n++;
    g.builtin ||= e.builtin;
    if (e.model) g.models.add(e.model);
    by.set(name, g);
  }
  if (!by.size) return null;
  return [...by]
    .map(([name, g]) => {
      const extra = [g.builtin ? "built-in" : "", ...g.models].filter(Boolean).join(", ");
      return `${name} ×${g.n}${extra ? ` (${extra})` : ""}`;
    })
    .join(", ");
}

// The first Agent call with this subagent name, then its ancestors.
export function agentPath(events: RunEvent[], name: string): string[] {
  const byId = new Map(events.map((e) => [e.id, e]));
  const out: string[] = [];
  let e = [...events].sort((a, b) => a.seq - b.seq).find((x) => x.tool === AGENT && x.agent === name);
  while (e && !out.includes(e.id)) {
    out.push(e.id);
    e = e.parent === null ? undefined : byId.get(e.parent);
  }
  return out;
}

export const seconds = (e: RunEvent) => (e.endedAt === null ? null : Math.max(0, e.endedAt - e.startedAt) / 1000);
// prototype/v3 dur: "52s", "2m 05s".
export const clockDur = (s: number) => {
  const r = Math.round(s);
  return r < 60 ? `${r}s` : `${Math.floor(r / 60)}m ${String(r % 60).padStart(2, "0")}s`;
};
export const callDur = (s: number) => (s < 60 ? `${s.toFixed(1)} s` : clockDur(s));
export function durLong(s: number) {
  const r = Math.round(s);
  const m = Math.floor(r / 60);
  return [m ? plural(m, "minute") : "", r % 60 || !m ? plural(r % 60, "second") : ""].filter(Boolean).join(" ");
}

// ---------- Run line ----------

// The token counters of the result event usage. Their sum is all tokens that the run read or wrote.
const TOKEN_FIELDS = ["input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"];
export function tokenTotal(u: RunUsage | null): number | null {
  if (!u) return null;
  const ns = TOKEN_FIELDS.map((k) => u.tokens[k]).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  return ns.length ? ns.reduce((a, b) => a + b, 0) : null;
}
export const tokenText = (n: number) => (n < 1000 ? `${n} tokens` : `${Math.round(n / 1000)}k tokens`);

// docs/plans/thread-outcome.md section 9: the reply drafts of a review run for the answers to the user's posted questions.
const answers = (items: ReviewItemDto[]) =>
  items.filter((i) => i.kind === "reply" && (i.payload as ReplyPayload).origin === "review").length;

// docs/plans/review-v2/recheck-findings.md section 6.11: the proposals of the re-check phase in the run line. A fixed finding (a reply
// and a resolve) and an outdated one (a resolve only) are threads to resolve. An invalid finding is a thread to withdraw.
function proposalParts(own: ReviewItemDto[]): string[] {
  const withdraw = own.filter((i) => (i.payload as ReplyPayload).recheck?.verdict === "invalid").length;
  const resolve = own.length - withdraw;
  return [
    resolve ? `${plural(resolve, "posted thread")} to resolve` : "",
    withdraw ? (resolve ? `${withdraw} to withdraw` : `${plural(withdraw, "posted thread")} to withdraw`) : "",
  ];
}

// Plan v3 section 7: an incomplete run says "No findings in what it read", never "No issues".
// A reply run counts its drafts and the threads where it found no reply needed.
// checked: a review v2 run (summary.verify). A complete one without findings names the checked areas (spec.md section 1.9).
// Refuted and duplicate findings stay in the run record only, so they do not count.
export function countText(items: ReviewItemDto[], incomplete: boolean, kind: RunKind = "review", checked = false) {
  // An ask run has no items. Its answer shows in the Ask panel. A fix run keeps its edits apart from the items.
  if (kind === "ask" || kind === "fix" || kind === "describe" || kind === "advice") return "";
  if (kind === "reply") {
    const p = (i: ReviewItemDto) => i.payload as ReplyPayload;
    const r = items.filter((i) => p(i).action !== "none").length;
    const resolve = items.filter((i) => p(i).resolve).length;
    const none = items.filter((i) => p(i).action === "none" && !p(i).resolve).length;
    return [
      r ? plural(r, "reply draft") : resolve ? "" : "No reply drafts",
      resolve ? `${plural(resolve, "thread")} to resolve` : "",
      none ? `${plural(none, "thread")} ${none === 1 ? "needs" : "need"} no reply` : "",
    ]
      .filter(Boolean)
      .join(", ");
  }
  // The re-check phase can add proposals for the threads of posted findings. They show under their threads.
  const f = items.filter((i) => i.kind === "finding" && !isHidden(i)).length;
  const q = items.filter((i) => i.kind === "question").length;
  const a = answers(items);
  const proposals = proposalParts(items.filter((i) => i.kind === "reply" && !!(i.payload as ReplyPayload).recheck));
  const none = incomplete
    ? "No findings in what it read"
    : q || a || proposals.some(Boolean)
      ? ""
      : checked
        ? "No problems found in the checked areas"
        : "No findings";
  return [f ? plural(f, "finding") : none, ...proposals, q ? plural(q, "question") : "", a ? plural(a, "answered thread") : ""]
    .filter(Boolean)
    .join(", ");
}

// Plan r2 UI-RR: "N new, M carried, K fixed or outdated". The server copies each carried finding with the verdict of the run.
export function rereviewCount(items: ReviewItemDto[]): string {
  let fresh = 0;
  let open = 0;
  let closed = 0;
  let q = 0;
  const a = answers(items);
  for (const i of items) {
    if (isHidden(i) || i.kind === "reply") continue;
    if (i.kind === "question") q++;
    else if (!i.payload.carried) fresh++;
    else if (i.payload.carried.verdict === "open") open++;
    else closed++;
  }
  return [
    `${fresh} new, ${open} carried, ${closed} fixed or outdated`,
    // Reply items: the answer drafts, and the proposals for the threads of posted findings. A proposal stored before the re-check
    // phase existed has no recheck mark. It counts as a thread to resolve.
    ...proposalParts(items.filter((i) => i.kind === "reply" && (i.payload as ReplyPayload).origin !== "review")),
    q ? plural(q, "question") : "",
    a ? plural(a, "answered thread") : "",
  ]
    .filter(Boolean)
    .join(", ");
}

// result: the outcome in a few words. It is empty while the items or the edits load.
// calls: null while the log loads.
export type RunLineState =
  | { kind: "running"; agents: number; calls: number; startedAt: number }
  | { kind: "done"; result: string; tokens: number | null; subagents: string | null }
  | { kind: "failed"; text: string; raw: boolean }
  | { kind: "limit"; text: string }
  | { kind: "cancelled"; calls: number | null };

// Plan v3 section 7, Stale: "Reviewed <hash>. N commits since." commits: newest first.
export function staleText(r: RunDto, commits: CommitDto[] | undefined): string | null {
  if (!r.stale) return null;
  if (!r.stale.source) return "The target branch moved since";
  const n = newCommits(r, commits);
  return n ? `${plural(n, "commit")} since` : "New commits since";
}

// The count of PR commits after the source head of r. The list is newest first. null: none, or the list does not hold that head.
export function newCommits(r: RunDto, commits: CommitDto[] | undefined): number | null {
  const i = commits?.findIndex((c) => c.hash === r.sourceHead) ?? -1;
  return i > 0 ? i : null;
}

// The outcome of an ended run. items, edits: undefined while they load.
function doneText(r: RunDto, items: ReviewItemDto[] | undefined, edits: number | undefined, profiles: ProfileDto[]): string {
  if (r.kind === "ask") return "Answered";
  if (r.kind === "describe") return "Wrote a description";
  // judge.ts judgeAdvice: "N recommendations".
  if (r.kind === "advice") return r.summary?.summary ?? "";
  // judge.ts judgeSession: "N answers".
  if (r.kind === "session") return r.summary?.summary ?? "";
  if (r.kind === "fix") return edits === undefined ? "" : edits ? plural(edits, "edit") : "No edits";
  // The flag stored at the start wins over the current profile. null falls back to the current profile.
  if (r.kind === "explain" || (r.kind === "review" && (r.explain ?? profiles.find((p) => p.id === r.profile)?.explain))) {
    const q = items?.filter((i) => i.kind === "question").length ?? 0;
    return ["Explained the change", q ? plural(q, "question") : ""].filter(Boolean).join(", ");
  }
  if (!items) return "";
  return r.since ? rereviewCount(items) : countText(items, r.status === "incomplete", r.kind, r.summary?.verify !== undefined);
}

// One row of the run list (R14). d: the detail of r, undefined while it loads. edits: the edit count of a fix run.
export function runLine(r: RunDto, d: RunDetail | undefined, profiles: ProfileDto[], edits?: number): RunLineState {
  switch (r.status) {
    case "running":
      return { kind: "running", agents: agentCount(d?.events ?? []), calls: toolCalls(d?.events ?? []), startedAt: r.startedAt };
    case "cancelled":
      return { kind: "cancelled", calls: d ? toolCalls(d.events) : null };
    case "failed":
      if (r.errorKind === "usage_limit") return { kind: "limit", text: r.errorText ?? "" };
      return { kind: "failed", text: r.errorText ?? "No reason was recorded.", raw: r.hasRaw };
    default:
      return {
        kind: "done",
        result: doneText(r, d?.items, edits, profiles),
        tokens: tokenTotal(r.usage),
        subagents: d ? subagentText(d.events) : null,
      };
  }
}

// Plan pr-view-v4 2.6. n counts the skipped and the unavailable lines of the model and of the app. judge.ts ended(): only the app
// lines make the run incomplete.
// lines: one plain line per gap. design: coverage.notChecked, what the run leaves out by design.
export type NotChecked = { n: number; label: string; lines: string[]; design: string | null };

const sentence = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

export function notChecked(c: Coverage): NotChecked {
  const lines = [...c.skipped, ...c.unavailable];
  return {
    n: lines.length,
    label: `Not checked: ${lines.length}`,
    lines,
    design: c.notChecked.length ? `Also not done, by design: ${c.notChecked.map(sentence).join(" ")}` : null,
  };
}

// The rows of the run record in screen order: true for a row whose gaps an earlier row lists word for word, such as a missing MCP
// server of the profile. Such a row keeps its "Not checked" lines (BRIEF section 5 UX), but it is not amber. null: no result.
export function repeatedGaps(summaries: (RunSummary | null | undefined)[]): boolean[] {
  const seen = new Set<string>();
  return summaries.map((s) => {
    const lines = s ? notChecked(s.coverage).lines : [];
    const repeat = lines.length > 0 && lines.every((l) => seen.has(l));
    for (const l of lines) seen.add(l);
    return repeat;
  });
}

// docs/plans/ui-polish-design.md section 1: the warning parts of the closed line "How this review ran". What they name stays visible
// while the line is closed. repeat: a row above lists each gap, so the gap part is no warning.
export function howLine(run: RunDto, repeat: boolean): { text: string; warn: boolean }[] {
  const gaps = run.summary ? notChecked(run.summary.coverage) : null;
  const dropped = run.summary?.dropped.length ?? 0;
  return [
    ...(run.status === "incomplete" ? [{ text: "Incomplete", warn: true }] : []),
    ...(gaps?.n ? [{ text: gaps.label, warn: !repeat }] : []),
    ...(dropped ? [{ text: `${plural(dropped, "finding")} dropped`, warn: true }] : []),
  ];
}

// The first sections of the detail. reviewed: a review run exists, so its record and its drafts lead.
export const sectionOrder = (reviewed: boolean) =>
  reviewed ? (["run", "drafts", "runs", "about", "notes"] as const) : (["about", "notes", "run", "runs", "drafts"] as const);

// The open questions of a run in screen order, for the counts of the Drafts head. Discarded and posted ones do not count.
export function questionJump(items: ReviewItemDto[]): { n: number; first: number } | null {
  const qs = items.filter((i) => i.kind === "question" && i.status !== "posted" && i.status !== "discarded");
  return qs[0] ? { n: qs.length, first: qs[0].id } : null;
}

// The words of each run kind (R14). running: the state of a running run in the run list.
// doing: "<runner> is <doing> <PR>" while the run works on that PR. now: "<profile>: <now> now." in the Review runs view.
export const RUN_TEXT: Record<RunKind, { running: string; failed: string; cancelled: string; doing: string; now: string }> = {
  review: { running: "Reviewing…", failed: "Review failed.", cancelled: "the review", doing: "reviewing", now: "reviewing" },
  reply: {
    running: "Drafting replies…",
    failed: "Reply drafts failed.",
    cancelled: "the reply drafts",
    doing: "drafting replies for",
    now: "drafting replies",
  },
  advice: {
    running: "Judging the push-backs…",
    failed: "The second opinion failed.",
    cancelled: "the second opinion",
    doing: "judging the push-backs of",
    now: "judging push-backs",
  },
  describe: {
    running: "Writing the description…",
    failed: "Write description failed.",
    cancelled: "the description",
    doing: "writing the description of",
    now: "writing a description",
  },
  ask: {
    running: "Answering…",
    failed: "The question failed.",
    cancelled: "the question",
    doing: "answering a question on",
    now: "answering a question",
  },
  fix: {
    running: "Proposing fixes…",
    failed: "The fix run failed.",
    cancelled: "the fix run",
    doing: "proposing fixes for",
    now: "proposing fixes",
  },
  session: {
    running: "Your session is answering…",
    failed: "The session run failed.",
    cancelled: "the session run",
    doing: "asking your session about",
    now: "asking your session",
  },
  explain: {
    running: "Explaining…",
    failed: "The walkthrough failed.",
    cancelled: "the walkthrough",
    doing: "explaining",
    now: "explaining the change",
  },
  // docs/plans/review-v2/spec.md section 2.20: a talk can be about a finding or a question, so the texts say "draft".
  discuss: {
    running: "Answering…",
    failed: "The answer about the draft failed.",
    cancelled: "the answer about the draft",
    doing: "answering about a draft on",
    now: "answering about a draft",
  },
  // The runs of a task. A PR view never lists them, but a busy line can name one.
  interview: {
    running: "Reading the task…",
    failed: "The questions failed.",
    cancelled: "the questions",
    doing: "preparing questions for",
    now: "preparing questions",
  },
  spec: {
    running: "Writing the plan…",
    failed: "The plan failed.",
    cancelled: "the plan",
    doing: "writing the plan for",
    now: "writing a plan",
  },
  implement: {
    running: "Building…",
    failed: "The build step failed.",
    cancelled: "the build step",
    doing: "building",
    now: "building a task",
  },
  // docs/plans/review-v2/suggested-checks.md section 5.1. A busy line can name a search, and no PR view lists it.
  checks: {
    running: "Looking for checks…",
    failed: "The search for checks failed.",
    cancelled: "the search for checks",
    doing: "looking for checks in",
    now: "looking for checks",
  },
};

// R14: GET /api/prs/:id/runs mixes the kinds, newest first. The newest review run drives the drafts, the summary, the brief,
// and the re-review offer. A cancelled or failed run has no result and keeps the run before it, as run-rows.ts SQL.baseRun does.
export const latestReview = (runs: RunDto[] | undefined) =>
  runs?.find((r) => r.kind === "review" && r.status !== "cancelled" && r.status !== "failed") ??
  runs?.find((r) => r.kind === "review") ??
  null;

// docs/plans/review-v2/parallel-runs.md section 3.6: what keeps a start on PR pr out of the run pool. The server still decides.
// pr: a run holds this PR (spec.md section 6.26.1, sharesPr). full: every slot of this kind of start is in use. Ask and talks have their own.
// The PR runs refetch apart from the slots, and SQL.end leaves the running status only once, so a run that the PR runs show as ended
// holds no slot. kind: the kind of the start. Absent: a review, or another start with the rules of a review.
export type SlotBusy = { kind: "pr"; run: SlotRunDto } | { kind: "full"; limit: number; running: SlotRunDto[] };
export function slotBusy(
  slots: RunSlotsDto | undefined,
  prRuns: RunDto[] | undefined,
  pr: number | null,
  kind: RunKind = "review",
): SlotBusy | null {
  if (!slots) return null;
  const live = (list: SlotRunDto[]) => list.filter((s) => !prRuns?.some((r) => r.id === s.run && r.status !== "running"));
  const mine = live([...slots.running, ...slots.questions.running]).find((s) => s.pr === pr && !sharesPr(kind, s.kind));
  if (mine) return { kind: "pr", run: mine };
  const { limit, running: list } = isQuestion(kind) ? slots.questions : slots;
  const running = live(list);
  return running.length >= limit ? { kind: "full", limit, running } : null;
}

// docs/plans/review-v2/spec.md section 3.2: the newest explain run with a result, as the Explain page shows it. Its questions join
// the Drafts.
export const latestExplain = (runs: RunDto[] | undefined) =>
  runs?.find((r) => r.kind === "explain" && (r.status === "completed" || r.status === "incomplete")) ?? null;

// The items of the Drafts: the items of the newest review run, then the questions and added risks of the newest explain run, then the
// drafts that the user made from ask answers (docs/plans/review-v2/spec.md section 2.21). The same array while neither exists.
export function withQuestions(review: ReviewItemDto[], explain: ReviewItemDto[] | undefined, asks?: ReviewItemDto[]): ReviewItemDto[] {
  // spec.md AC-B481: the risks that the user added as drafts are finding items of the explain run.
  const qs = explain?.filter((i) => i.kind === "question" || i.kind === "finding") ?? [];
  return qs.length || asks?.length ? [...review, ...qs, ...(asks ?? [])] : review;
}

// The run that one line shows for a PR with several runs: a run that holds the PR, then a run beside it, then the newest one. Without
// this, a question that ended would hide a review that still runs. runs: newest first.
const place = (r: RunDto) => (r.status !== "running" ? 0 : sharesPr(r.kind, "review") ? 1 : 2);
export const leadRun = (runs: readonly RunDto[] | undefined) =>
  runs?.reduce<RunDto | null>((best, r) => (best && place(best) >= place(r) ? best : r), null) ?? null;

// ---------- One row per run kind ----------

export const KIND_LABEL: Record<RunKind, string> = {
  review: "Review",
  reply: "Reply drafts",
  fix: "Fixes",
  ask: "Ask",
  session: "Session",
  explain: "Explain",
  describe: "Description",
  discuss: "Ask about a draft",
  interview: "Questions",
  spec: "Plan",
  implement: "Build step",
  advice: "Second opinion",
  checks: "Search for checks",
};

// The newest run of each kind, newest first. Asks and talks run side by side (spec.md section 6.26.1), so each running one shows too.
// runs: newest first.
export function kindRuns(runs: RunDto[] | undefined): RunDto[] {
  const seen = new Set<RunKind>();
  const out: RunDto[] = [];
  for (const r of runs ?? []) {
    if (seen.has(r.kind) && !(r.status === "running" && sharesPr(r.kind, r.kind))) continue;
    seen.add(r.kind);
    out.push(r);
  }
  return out;
}

export type Severity = AnchoredFinding["severity"];

// Plan r2 UI-RR, jobs.ts rereview(): the server takes a re-review of the newest review run only when that run ended with a result,
// was no Explain run, and the source head moved since. The stored brief must not use the Explain profile.
// since: the short head of that run. why: the reason for the key c when no re-review is possible.
export function rereviewState(
  latest: RunDto | null,
  brief: BriefDto | undefined,
  profiles: ProfileDto[],
): { since: string } | { why: string } {
  if (!latest) return { why: "No review has run on this pull request yet. Press r to start one." };
  if (latest.status === "running") return { why: "The review is still running." };
  if (!latest.summary) return { why: "The last review has no result. Press r to review again." };
  if (latest.explain ?? latest.profile === "explain")
    return { why: "The last run explained the change and gave no findings. Press r to review it." };
  if (!latest.stale?.source) return { why: "The source branch has no new commits since the last review." };
  if (!brief) return { why: "The review brief is still loading." };
  if (profileOf(profiles, brief.profile)?.explain) return { why: "The Explain profile gives no findings. Pick a review profile first." };
  return { since: shortHash(latest.sourceHead) };
}

// Plan v3 section 7, Usage limit: one line with the CLI message. No automatic retry.
export const limitText = (runner: string, text: string | null) =>
  `${text?.trim() ? `${runner}: ${text.trim()}` : `${runner} usage limit reached.`} PR Review Inbox does not retry by itself.`;

// The project instruction files of a run: a short line and one line per file. null: the run got none, or it ran before they were stored.
// notLoaded: the files and imports that the run left out. They are warnings, not coverage gaps.
export function instructionsText(
  run: Pick<RunDto, "instructions">,
): { short: string | null; long: string; notLoaded: string | null } | null {
  const files = run.instructions?.files ?? [];
  const missed = run.instructions?.notLoaded ?? [];
  if (!files.length && !missed.length) return null;
  const label = (f: InstructionFileDto) =>
    f.source === "settings" ? "your text" : f.source === "checks" ? "your checks" : f.source === "global" ? `global ${f.path}` : f.path;
  // A project can have many memories, so the short line counts them. long names each one.
  const memories = files.filter((f) => f.source === "memory").length;
  const labels = [
    ...new Set(files.filter((f) => f.source !== "memory").map(label)),
    ...(memories ? [`${memories} feedback ${memories > 1 ? "memories" : "memory"}`] : []),
  ];
  const from = {
    global: "from your global settings",
    target: "from the target branch",
    clone: "from your clone",
    settings: "from PR Review Inbox settings",
    memory: "from your feedback memories",
    checks: "that you kept",
  } as const;
  return {
    short: files.length ? `${labels.join(", ")} (${sizeText(run.instructions?.bytes ?? 0)})` : null,
    long: files
      .map((f) => `${f.source === "settings" ? "Text" : f.source === "checks" ? "Checks" : f.path} ${from[f.source]}, ${sizeText(f.bytes)}`)
      .join("\n"),
    notLoaded: missed.length ? `Not loaded: ${missed.join("; ")}` : null,
  };
}

// docs/plans/review-v2/submodule-prs.md section 5.6: the related context that a run read, one line per label in stored order. The run
// log footer shows each line. Empty: no related context, or a run made before it was stored.
export function relatedText(run: Pick<RunDto, "related">): { label: string; parts: { text: string; warn: boolean }[] }[] {
  const lines = new Map<string, { text: string; warn: boolean }[]>();
  for (const { label, text, warn } of run.related ?? []) lines.set(label, [...(lines.get(label) ?? []), { text, warn }]);
  return [...lines].map(([label, parts]) => ({ label, parts }));
}

// The warn parts of relatedText, one "<label>: <text>; <text>" per label. The run line shows only these, as it does for "Not loaded".
export const relatedWarnings = (run: Pick<RunDto, "related">) =>
  relatedText(run).flatMap(({ label, parts }) => {
    const warn = parts.filter((p) => p.warn).map((p) => p.text);
    return warn.length ? [`${label}: ${warn.join("; ")}`] : [];
  });

// The skills that a run got. null: no skill, or a run made before the skills were stored.
export const skillsText = (run: Pick<RunDto, "skills">) => {
  if (!run.skills?.length) return null;
  const picked = run.skills.filter((s) => !s.available).map((s) => `${s.id}${s.always ? " (always)" : ""}`);
  const available = run.skills.filter((s) => s.available).map((s) => s.id);
  return [picked.join(", "), available.length ? `available: ${available.join(", ")}` : ""].filter(Boolean).join("; ");
};

// The model and the effort of a run. A run without an init event and without --model names the default model of the run env.
// usage.advisor: the advisor models of a run with advisor calls.
// effortNow: the run stored no default effort, so the app resolved it now.
// The runner ignores the user settings file (--restricted), so no text names it.
export const setupText = (
  run: Pick<RunDto, "model" | "effort" | "effortDefault" | "effortNow" | "status"> & Partial<Pick<RunDto, "usage">>,
  defaults: RunnerDefaults | null,
) => {
  const mine = run.status === "running" ? "default" : "default now";
  const model = run.model ?? (defaults?.model ? `${defaults.model} (${mine})` : "default model");
  const effort =
    run.effort && run.effort !== "default"
      ? `${run.effort} effort`
      : run.effortDefault
        ? `${run.effortDefault} effort (${run.effortNow ? "default now" : "default"})`
        : "default effort";
  const advisor = run.usage?.advisor?.length ? `, ${run.usage.advisor.join(", ")} advisor` : "";
  return `${model}, ${effort}${advisor}`;
};

// ---------- Brief ----------

// The server rule (src/server/review/catalog.ts profileOf): an unknown ID gets the first review profile, never an Explain profile
// while a review profile exists.
export const profileOf = (profiles: ProfileDto[], id: string) =>
  profiles.find((p) => p.id === id) ?? profiles.find((p) => !p.explain) ?? profiles[0];

export type BriefState = {
  profile: string;
  name: string;
  hint: string;
};

// Every Review button and key opens the brief first. It holds the profile pick. Only "Start again" and the review hint start without it.
export function briefState(brief: BriefDto | undefined, profiles: ProfileDto[]): BriefState {
  const p = profileOf(profiles, brief?.profile ?? "general");
  const note = brief?.note.trim() ? " with your note" : "";
  return {
    profile: p?.id ?? "general",
    name: p?.name ?? "",
    hint: `Open the review brief${note}. Pick the profile and start the review there. Key: r.`,
  };
}

// Decision D2 (plan pr-view-v4): the brief preselects the profile of the stored brief of this PR. A PR without one gets the
// last profile that started a review on any PR. last: that profile ID, null when unknown. tag: what the "Last used" mark
// stands for, null when no profile was used yet.
export function briefProfile(brief: BriefDto, last: string | null, profiles: ProfileDto[]): { profile: string; tag: "pr" | "any" | null } {
  if (brief.updatedAt !== null) return { profile: brief.profile, tag: "pr" };
  if (last && profiles.some((p) => p.id === last)) return { profile: last, tag: "any" };
  return { profile: brief.profile, tag: null };
}

// docs/plans/review-v2/spec.md section 1.1 and docs/plans/settings-redesign.md question 3: the profile radios of the brief. The brief
// lists the review profiles only, because Explain has its own page. A chosen Explain profile stays in the list, so the user can pick a
// review profile again. Empty: one review profile, so the brief shows no picker.
export function briefProfiles(profiles: ProfileDto[], chosen: ProfileDto | undefined): ProfileDto[] {
  const list = profiles.filter((p) => !p.explain || p.id === chosen?.id);
  return chosen?.explain || list.length >= 2 ? list : [];
}

const MODE_NAME: Record<ReviewerMode, string> = { auto: "Auto", always: "Always", off: "Off" };

// The run setup of a profile before a run, as the brief shows it. A model or effort without a flag names the runner default.
export function profileSetupText(p: ProfileDto, defaults: RunnerDefaults | null): string {
  // A profile reads the defaults of now, as a running run does.
  const flags = setupText(
    { model: p.model, effort: p.effort, effortDefault: defaults?.effort[p.model ?? ""] ?? null, effortNow: false, status: "running" },
    defaults,
  );
  const agents = p.explain ? "No reviewer agents" : `Reviewer agents: ${MODE_NAME[p.reviewerMode]}`;
  const tools = [p.skillCount ? plural(p.skillCount, "skill") : "", p.mcpCount ? plural(p.mcpCount, "MCP server") : ""].filter(Boolean);
  const line = `${flags}. ${agents}. ${tools.length ? tools.join(", ") : "No skills or MCP servers"}.`;
  // An explain run ignores the variants (jobs.ts finder and stack, catalog.ts explainAgent). A hidden variant has no editor control,
  // so the line counts only the switches of the Experimental fold.
  if (p.explain) return line;
  const named = OPT_INS.filter(([v]) => p.variants.includes(v)).map(([, label]) => label);
  const trial = EXPERIMENTAL.filter(([v]) => p.variants.includes(v)).length;
  return [
    line,
    named.length ? `${named.join(", ")}.` : "",
    trial ? `${plural(trial, "experimental switch", "experimental switches")}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

// ---------- Drafts and summary ----------

export const SEVERITY: Record<AnchoredFinding["severity"], string> = { blocker: "Blocker", major: "Major", minor: "Minor", nit: "Nit" };
// docs/plans/review-v2/spec.md section 4.1: the discard reason chips.
export const EVIDENCE: Record<AnchoredFinding["evidenceStatus"], string> = {
  code: "Shown in code",
  reproduced: "Reproduced",
  unverified: "Unverified",
};
// The words before the reason of a reply draft. docs/plans/thread-outcome.md section 9: an answer draft shows its quote check. A fix-run
// note and the draft of a talk about a finding have no evidence status of their own.
export function evidenceLead(p: Pick<ReplyPayload, "origin" | "quote" | "evidenceStatus" | "judgement" | "verdict">): string {
  if (p.origin === "nofix" || (p.origin === "discuss" && !fromTalk(p))) return "";
  if (p.origin !== "review") return `${EVIDENCE[p.evidenceStatus]}. `;
  if (!p.quote) return "The app did not check the quote. ";
  const { found, messages } = p.quote;
  if (!messages.length) return "No message quote found. ";
  const many = messages.length > 1;
  return `${many ? "Quotes" : "Quote"} ${found ? "found" : "not found"} in ${many ? "messages" : "message"} ${messages.join(", ")}. `;
}
// review.ts DropReason.
export const DROP_REASON: Record<DropReason, string> = {
  path: "The path is outside the snapshot.",
  file: "The snapshot has no such file on that side.",
  match: "The snapshot of that file does not have this code.",
  size: "The file or the range is above the scan limits.",
  unchanged: "Not part of this change.",
  rule: "The quoted rule is not in the project instructions for this path.",
};

export const drafts = (items: ReviewItemDto[]) => items.filter((i) => i.kind === "finding" && i.status !== "posted");
export const questions = (items: ReviewItemDto[]) => items.filter((i) => i.kind === "question" && i.status !== "posted");

// ---------- Review v2: checks, volume, and draft groups (docs/plans/review-v2/spec.md sections 1.1 to 1.4, 1.8, 1.9) ----------

// spec.md section 1.3. tests/web/review-v2.test.ts pins them to the labels of src/server/review/catalog.ts MODULES.
export const MODULE_LABEL: Record<ModuleId, string> = {
  security: "Security",
  concurrency: "Threads and races",
  performance: "Performance",
  tests: "Tests",
  api: "Compatibility",
  docs: "Docs and comments",
  simplify: "Simplify (what to delete)",
  rules: "Project rules",
  intent: "Matches the task",
};
// spec.md section 1.1: the checks in view, then the checks under "More checks". The language checklists are the profile field
// languageChecks, the last one under "More checks".
export const SHOWN_CHECKS: readonly ModuleId[] = ["security", "concurrency", "performance", "tests", "api", "simplify"];
export const MORE_CHECKS: readonly ModuleId[] = ["docs", "rules", "intent"];
export const LANGUAGE_LABEL = "Language checklists (C++, C, Python, C#, Rust)";
// The runs with "Start again": a cancelled review or ask, and a cancelled reply or fix run that stored its inputs. taskPr: the pull request
// belongs to a live task, whose Task view handles the comments.
export const againOffered = (r: Pick<RunDto, "kind" | "status" | "question" | "again">, taskPr = false): boolean =>
  r.status === "cancelled" && (r.kind === "review" || (r.kind === "ask" && !!r.question) || (!!r.again && !taskPr));
// "Start again" of a cancelled review: the same kind, profile, and choices. The run reads the newest note and the newest commit.
export const againStart = (r: Pick<RunDto, "profile" | "setup" | "since">) => ({
  rereview: !!r.since,
  from: { profile: r.profile, ...(r.setup && { setup: r.setup }) },
});
// The follow-up text of a cancelled follow-up fix run. The pasted output stays on the server, so the start names the run that holds it.
export const againTell = (r: Pick<RunDto, "id" | "tell">) => r.tell && { text: r.tell.text, ...(r.tell.output > 0 && { outputOf: r.id }) };
// RunDto.setup in Details of a run.
export const ownSetupText = (s: RunSetup): string =>
  [
    s.modules && `checks ${s.modules.map((m) => MODULE_LABEL[m]).join(", ") || "none"}`,
    s.languageChecks !== undefined && `language checklists ${s.languageChecks ? "on" : "off"}`,
    s.volume && `show “${VOLUME_NAME[s.volume]}”`,
  ]
    .filter(Boolean)
    .join("; ");

// spec.md section 1.4.
export const VOLUME_NAME: Record<Volume, string> = { quiet: "Only what matters", balanced: "Balanced", thorough: "Show everything" };
export const VOLUME_LINE: Record<Volume, string> = {
  quiet: "Only what matters: blockers and majors. Everything else waits in a fold.",
  balanced: "Balanced: blockers, majors, and minors. Nits, low-confidence points, and refuted points wait in a fold.",
  thorough: "Show everything: also nits and low-confidence points.",
};
const FOLD_NAME: Record<Volume, string | null> = { quiet: "More", balanced: "More", thorough: null };

export const CHECK_LABEL: Record<Check, string> = { checked: "Checked", unsure: "Low confidence", unchecked: "Not checked" };

// A refuted or duplicate finding. It shows only in the run record, with Restore.
export const isHidden = (it: ReviewItemDto) => it.kind === "finding" && (it.payload as FindingPayload).discardedBy === "verify";

// The finding drafts of one run by display group, each in screen order. foldName: null when the volume has no fold.
// checked: the run is a review v2 run (summary.verify), so each card shows its check chip. A run from before review v2 has no volume,
// so every draft is in main. preexisting: the drafts of the Pre-existing fold (docs/plans/review-v3.md WP-V6), at every volume.
export type DraftGroups = {
  main: ReviewItemDto[];
  fold: ReviewItemDto[];
  preexisting: ReviewItemDto[];
  hidden: ReviewItemDto[];
  foldName: string | null;
  checked: boolean;
  // uncheckedWhy of the run.
  why: string | null;
};
export const PREEXISTING_NAME = "Pre-existing";
// A pre-existing finding posts only after Post anyway, so its card has no Accept, Edit, or Move (Triage.tsx Acts noPost).
export const isPreexisting = (it: ReviewItemDto) => it.kind === "finding" && (it.payload as FindingPayload).preexisting === true;
export function draftGroups(ds: ReviewItemDto[], summary: RunSummary | null | undefined): DraftGroups {
  const volume = summary?.volume;
  const g: DraftGroups = {
    main: [],
    fold: [],
    preexisting: [],
    hidden: [],
    foldName: volume ? FOLD_NAME[volume] : null,
    checked: !!summary?.verify,
    why: uncheckedWhy(summary),
  };
  // spec.md AC-R25: blockers first, and the bug classes in class order inside a severity. The sort is stable, so equals keep the run order.
  const bySeverity = [...ds].sort((a, b) => {
    const x = a.payload as FindingPayload;
    const y = b.payload as FindingPayload;
    return severities.indexOf(x.severity) - severities.indexOf(y.severity) || bugClass(x) - bugClass(y);
  });
  for (const d of bySeverity) g[displayGroup(d.payload as FindingPayload, volume)].push(d);
  // spec.md section 1.8: a demoted finding goes last in its group.
  g.main = [...g.main.filter((d) => !isDemoted(d)), ...g.main.filter(isDemoted)];
  g.fold = [...g.fold.filter((d) => !isDemoted(d)), ...g.fold.filter(isDemoted)];
  return g;
}

// spec.md section 1.8: a refuted finding that the profile or its class keeps in the list.
export const isDemoted = (it: ReviewItemDto) => {
  const p = it.payload as FindingPayload;
  return it.kind === "finding" && p.demoted === true && p.verify?.verdict === "refuted" && !p.discardedBy;
};

// The check chip of a finding card. null: a run from before review v2.
export const checkChip = (it: ReviewItemDto, checked: boolean) =>
  !checked ? null : isDemoted(it) ? "Refuted" : CHECK_LABEL[checkOf(it.payload as FindingPayload)];

// "Check: <reason> (path:line)". null: no verdict.
export function checkText(it: ReviewItemDto): string | null {
  const v = (it.payload as FindingPayload).verify;
  if (!v?.reason.trim()) return null;
  if (runCopy(it))
    return `The other run of the Thorough review raised the same point${v.evidence.trim() ? ` (${v.evidence.trim()})` : ""}.`;
  return `Check: ${v.reason.trim()}${v.evidence.trim() ? ` (${v.evidence.trim()})` : ""}`;
}

// spec.md section 1.8: a refuted or duplicate finding without discardedBy is one that you restored.
export function restoredNote(it: ReviewItemDto): string | null {
  const p = it.payload as FindingPayload;
  if (it.kind !== "finding" || p.discardedBy || it.status === "discarded") return null;
  if (isDemoted(it)) return "Refuted by the check. It stays last in its group.";
  const v = p.verify?.verdict;
  return v === "refuted"
    ? "Refuted by the check. You restored it."
    : v === "duplicate"
      ? runCopy(it)
        ? // checkText already names the other run and the place.
          "You restored it."
        : "A duplicate by the check. You restored it."
      : null;
}

// docs/plans/review-v2/thorough-review.md D2: mergeRuns marks a hidden copy with verify.by "app", not the check.
export const runCopy = (it: ReviewItemDto) => (it.payload as FindingPayload).verify?.by === "app";

// thorough-review.md D5: the Details line of a Thorough review. null: a one-run review.
export const runsText = (s: RunSummary | null | undefined) =>
  s?.runs ? `${s.runs.count} runs at once. ${plural(s.runs.copies, "repeated finding")} hidden.` : null;

// review-practice-2026-11-27.md R2: the run setup line of a stored run of the removed variant "second-look". null: no second run.
export const secondLookText = (s: RunSummary | null | undefined) =>
  s?.secondLook
    ? s.secondLook.failed !== undefined
      ? `The second run failed (${s.secondLook.failed}). The findings of the first run stay.`
      : `The second run found ${plural(s.secondLook.found, "more candidate")} before the check.`
    : null;

// docs/plans/review-v2/what-else.md: the run setup line of a stored run of the removed variant "what-else". null: no second turn.
export const whatElseText = (s: RunSummary | null | undefined) =>
  s?.whatElse
    ? s.whatElse.failed !== undefined
      ? `The second turn failed (${s.whatElse.failed}). The findings of the first turn stay.`
      : `The second turn found ${plural(s.whatElse.found, "more candidate")} before the check.`
    : null;

// docs/plans/review-v2/test-pass.md section 4: the run setup line of a run of the variant "test-pass". null: the variant is off.
export function testPassText(s: Pick<RunSummary, "testPass" | "testPassOff"> | null | undefined): string | null {
  if (s?.testPassOff) return `No test pass ran. It does ${notWhile(s.testPassOff)}`;
  const t = s?.testPass;
  if (!t) return null;
  if (t.failed !== undefined) return `The test pass failed (${t.failed}). The findings of the review stay.`;
  if (t.found === undefined) return `No test pass ran. The change has ${plural(t.lines, "changed test line")}, and the limit is ${t.min}.`;
  return `The test pass found ${plural(t.found, "more candidate")} before the check.`;
}

// The run setup line of a review run with changed files that no agent read. null: none, or the run did not count them.
export const unreadText = (s: RunSummary | null | undefined) =>
  s?.unreadFiles ? `${plural(s.unreadFiles, "changed file")} that no agent read.` : null;

// The listed paths of unreadText, and the count of paths that the list leaves out. A run from before 2026-12-10 lists no path.
export const unreadList = (s: RunSummary | null | undefined) => {
  const paths = s?.unreadPaths ?? [];
  return { paths, more: paths.length ? (s?.unreadFiles ?? 0) - paths.length : 0 };
};

// The title of a draft row. A finding from before review v2 has no title, so the row shows its body.
export const draftTitle = (it: ReviewItemDto) => (it.kind === "finding" && (it.payload as FindingPayload).title?.trim()) || it.body;

// resolve and withdraw: the live re-check proposals (proposalLedger). Their first is a reply draft, not a Drafts row.
export type LedgerPart = {
  key: AnchoredFinding["severity"] | "fold" | "questions" | "resolve" | "withdraw";
  n: number;
  first: number;
  word: string;
};
export const ledgerText = (p: LedgerPart) => `${p.n} ${p.word}`;

// BRIEF section 5 UX: the open drafts as severity counts, with the card words of SEVERITY, for example "2 blockers · 1 nit · 4 more".
// Each severity counts the main list only. first: the draft that the part goes to. qs: questionJump of the run.
export function ledgerParts(g: DraftGroups, qs: { n: number; first: number } | null): LedgerPart[] {
  const main = g.main.filter((i) => i.status !== "discarded");
  const part = (key: LedgerPart["key"], l: ReviewItemDto[], word: string): LedgerPart[] =>
    l[0] ? [{ key, n: l.length, first: l[0].id, word }] : [];
  const sevs = Object.keys(SEVERITY) as AnchoredFinding["severity"][];
  return [
    ...sevs.flatMap((s) => {
      const l = main.filter((i) => (i.payload as AnchoredFinding).severity === s);
      const word = SEVERITY[s].toLowerCase();
      return part(s, l, l.length === 1 ? word : `${word}s`);
    }),
    ...(g.foldName
      ? part(
          "fold",
          g.fold.filter((i) => i.status !== "discarded"),
          g.foldName.toLowerCase(),
        )
      : []),
    ...(qs ? [{ key: "questions" as const, n: qs.n, first: qs.first, word: qs.n === 1 ? "question" : "questions" }] : []),
  ];
}

// recheck-findings.md section 6.11: the live re-check proposals in screen order, split like proposalParts. first: the card to go to.
export function proposalLedger(live: ReviewItemDto[]): LedgerPart[] {
  const invalid = (i: ReviewItemDto) => replyOf(i).recheck?.verdict === "invalid";
  const part = (key: "resolve" | "withdraw", l: ReviewItemDto[]): LedgerPart[] =>
    l[0] ? [{ key, n: l.length, first: l[0].id, word: `posted ${l.length === 1 ? "thread" : "threads"} to ${key}` }] : [];
  return [
    ...part(
      "resolve",
      live.filter((i) => !invalid(i)),
    ),
    ...part("withdraw", live.filter(invalid)),
  ];
}

// spec.md section 1.1: "3 refuted by the check", "1 duplicate", "2 repeats of the other run". Empty: none.
export function hiddenParts(hidden: ReviewItemDto[]): string[] {
  const copies = hidden.filter(runCopy).length;
  const dup = hidden.filter((i) => (i.payload as FindingPayload).verify?.verdict === "duplicate").length - copies;
  const refuted = hidden.length - dup - copies;
  return [
    refuted ? `${refuted} refuted by the check` : "",
    dup ? plural(dup, "duplicate") : "",
    copies ? `${plural(copies, "repeat")} of the other run` : "",
  ].filter(Boolean);
}

// docs/plans/review-v2/review-questions.md: the finder questions that the check answered. They are not posted. null: none, or a
// run before prompt version 2.7.
export function answeredQuestions(s: RunSummary | null | undefined): { label: string; items: { text: string; answer: string }[] } | null {
  const a = s?.finderQuestions?.answers ?? [];
  if (!a.length) return null;
  return {
    label: `${plural(a.length, "question")} answered by the check`,
    items: a.map((q) => ({ text: q.text, answer: q.answer.trim() || "The check gave no reason." })),
  };
}

// docs/plans/review-v2/risk-check.md section 4.8: the word of each risk outcome on the toggle and on line 1 of an entry.
export const RISK_WORD: Record<RiskOutcome, string> = {
  found: "found",
  asked: "asked",
  cleared: "cleared",
  covered: "same as a finding",
  open: "open",
};
const RISK_ORDER: RiskOutcome[] = ["found", "asked", "cleared", "covered", "open"];

// The toggle of the risk list. null: the run has no finderRisks key (before prompt 2.9) or no risk.
export function risksLabel(s: RunSummary | null | undefined): string | null {
  const r = s?.finderRisks;
  if (!r?.listed) return null;
  return `Risks: ${RISK_ORDER.filter((k) => r[k] > 0)
    .map((k) => `${r[k]} ${RISK_WORD[k]}`)
    .join(", ")}`;
}

export type RiskEntry = {
  text: string;
  outcome: RiskOutcome;
  // Line 2 without a draft.
  note: string;
  // linked: Drafts shows the item, so "Show draft" can open it. Drafts drops posted items.
  draft?: { id: number; state: string; title: string; linked: boolean };
};

const RISK_NOTE: Partial<Record<RiskOutcome, string>> = { found: "Draft", asked: "Question", cleared: "The check says" };

// docs/plans/review-v2/postable-risks.md sections 4.2 and 4.3: each entry of finderRisks with the one item of the same run that has
// fromRisk k. A carried copy points into the list of an older run, and a Discuss revision is no draft, so neither matches.
// null: the run has no finderRisks key.
export function riskEntries(s: RunSummary | null | undefined, items: readonly ReviewItemDto[], run: number): RiskEntry[] | null {
  const r = s?.finderRisks;
  if (!r) return null;
  const byRisk = new Map<number, ReviewItemDto>();
  for (const it of items) {
    const p = it.payload as FindingPayload & { carried?: unknown };
    if (it.run === run && typeof p.fromRisk === "number" && !p.carried && p.revises === undefined) byRisk.set(p.fromRisk, it);
  }
  return r.list.map((e, k) => {
    const label = RISK_NOTE[e.outcome];
    const entry: RiskEntry = { text: e.text, outcome: e.outcome, note: label ? `${label}: ${e.note}` : e.note };
    const it = byRisk.get(k);
    if (!it) return entry;
    const state =
      it.status === "new" ? "Draft" : it.status === "accepted" ? "Accepted" : it.status === "posted" ? "Posted" : closedLabel(it);
    return { ...entry, draft: { id: it.id, state, title: draftTitle(it), linked: it.status !== "posted" } };
  });
}

// docs/plans/judge-panel.md section 5: the names of the chain steps in the run record.
const STEP_TEXT = { judge: "Judging comments…", second: "Second pass…", fix: "Proposing fixes…" } as const;

// spec.md section 1.1: the state of a running run. A review names its phase, and a step of a Judge comments chain names the step.
export function runningText(r: RunDto): string {
  if (r.phase === "indexing") return "Indexing for codegraph…";
  if (r.judge) return STEP_TEXT[r.judge.step];
  if (r.tell) return "Reworking fixes…";
  if (r.kind !== "review" || r.explain) return RUN_TEXT[r.kind].running;
  if (r.phase === "rechecking") return "Re-checking posted findings…";
  if (r.phase === "testing") return "Reading the changed tests…";
  // review-questions.md and risk-check.md section 4.2: a check with no candidate names its questions and risks.
  if (r.phase === "checking") {
    const rest = [r.checkQuestions && plural(r.checkQuestions, "question"), r.checkRisks && plural(r.checkRisks, "risk")].filter(Boolean);
    return !r.candidates && rest.length ? `Checking ${rest.join(" and ")}…` : `Checking ${plural(r.candidates ?? 0, "finding")}…`;
  }
  return r.since ? `Finding problems in the changes since ${shortHash(r.since.head)}…` : "Finding problems…";
}

const PHASE_NAME = { recheck: "Re-checking", find: "Finding", check: "Checking", "second-check": "Checking again" } as const;
const phaseDur = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);

// spec.md section 1.1: "Finding 8 min", "Checking 3 min". usage: add the tokens that the CLI reported for the phase.
export function phaseParts(s: RunSummary | null | undefined, usage = false): string[] {
  return (s?.phases ?? []).flatMap((p) => {
    if (p.endedAt === null) return [];
    const tokens = usage ? tokenTotal(p.usage) : null;
    return [`${PHASE_NAME[p.name]} ${phaseDur(p.endedAt - p.startedAt)}${tokens === null ? "" : `, ${tokenText(tokens)}`}`];
  });
}

// spec.md section 1.9: a check phase that ended without a result. null: the check finished, was off, or never ran.
export function checkFailedText(s: RunSummary | null | undefined): string | null {
  const v = s?.verify;
  // A second check that settled every finding leaves no finding unchecked. The risk list names the risks that stay open.
  if (!v?.failed || (v.second && v.unchecked === 0)) return null;
  const again = v.second ? ` A second check gave verdicts for ${v.second.settled} of ${plural(v.second.asked, "finding")}.` : "";
  return `The check did not finish: ${v.unchecked} ${v.unchecked === 1 ? "finding is" : "findings are"} not checked.${again}`;
}

// The reason of a "Not checked" chip, from the run summary (spec.md section 1.9). null: a run from before review v2.
export function uncheckedWhy(s: RunSummary | null | undefined): string | null {
  const v = s?.verify;
  if (!v) return null;
  if (v.off) return "the check is off in this profile";
  if (v.cut === "turns" || v.failed?.kind === "max_turns") return `the check reached its turn limit${v.turns ? ` (${v.turns})` : ""}`;
  if (v.cut === "time") return "the check stopped (time limit)";
  if (v.cut || v.failed) return "the check did not finish";
  if (s?.phases && !s.phases.some((p) => p.name === "check")) return "the check did not run";
  return "the check gave no verdict for it";
}
// spec.md AC-B481 and section 2.21: the reason of a draft from Explain or from an Ask answer.
export const ADDED_AFTER_CHECK = "added after the check";

// "Not checked: <reason>" for a finding without a verdict. A restored refuted or duplicate finding has a verdict, and restoredNote
// names it. why: uncheckedWhy of its run. explained: the draft is of the shown explain run. null: no reason is known.
export function notCheckedText(it: ReviewItemDto, why: string | null, explained = false): string | null {
  const p = it.payload as FindingPayload;
  if (it.kind !== "finding" || p.verify) return null;
  const reason = explained || p.fromExplain !== undefined || p.fromAsk !== undefined ? ADDED_AFTER_CHECK : why;
  return reason ? `${CHECK_LABEL.unchecked}: ${reason}` : null;
}

// The anchored lines are the range lines that exist on the finding's side.
export function draftExcerpt(a: Anchor & { side: Side }): ExcerptLine[] {
  const other = a.side === "new" ? "del" : "add";
  return a.excerpt.map((l) => ({ ...l, hit: l.kind !== other && l.n >= a.line && l.n <= a.lineEnd }));
}

// The line that the user chose when a re-review could not place it at the new head. null: the line needs no check, or a move or an accept
// was the check.
function uncheckedLine(it: ReviewItemDto): number | null {
  const at = it.kind === "finding" ? (it.payload as AnchoredFinding).anchor : null;
  const same = it.anchor && at && it.anchor.line === at.line && it.anchor.lineEnd === at.lineEnd;
  return same && it.status !== "accepted" && it.status !== "posted" ? (it.payload.carried?.unplaced ?? null) : null;
}

// How the app resolved the line against the snapshot. An exact match shows nothing.
// payload.anchor is the validator's anchor. A different current anchor is a move by the user (WP12).
export function anchorNote(it: ReviewItemDto): string | null {
  const a = it.anchor;
  if (!a || it.kind !== "finding") return null;
  const p = it.payload as AnchoredFinding;
  const chose = uncheckedLine(it);
  if (chose !== null)
    return `Check the line. You moved it to line ${chose}, and the app cannot find that line for sure in the new commits. Move it, or accept it here.`;
  if (a.state === "outside") return `Outside the diff. Posts as a general comment with a link to ${base(a.path)}:${lineText(a)}.`;
  if (a.line !== p.anchor.line || a.lineEnd !== p.anchor.lineEnd) return `You moved it from line ${lineText(p.anchor)}.`;
  if (a.state === "moved") return `Moved from line ${p.line}: the quoted code is on line ${lineText(a)}.`;
  if (p.movedFrom) return `Moved from ${p.movedFrom.path}:${p.movedFrom.line}: the quoted code is only in this file.`;
  return null;
}

const carriedLabel = (v: Verdict | undefined) => (v === "fixed" ? "Fixed in the new commits" : v === "outdated" ? "Outdated" : "Discarded");

// Plan r2 UI-RR: a re-review discards the carried drafts that it finds fixed or outdated. docs/plans/fix-ux.md decision 3: a fix
// commit discards the open findings that it covers. docs/plans/review-v2/spec.md section 2.2: a talk withdraws a finding. Other closed
// drafts are discards by you.
export function closedLabel(it: ReviewItemDto): string {
  const f = it.payload.fixed;
  if (f) return `Fixed in ${f.short}`;
  if (it.payload.withdrawn && !it.payload.withdrawn.restored) return "Withdrawn";
  return it.payload.session?.verdict === "reject" ? "Rejected by your session" : carriedLabel(it.payload.carried?.verdict);
}

// session-consult.md part C: the verdict of your session on a finding. A reject mark exists only while its discard holds.
export function sessionNote(it: ReviewItemDto): string | null {
  const s = it.payload.session;
  if (!s || it.kind !== "finding") return null;
  if (s.verdict === "question") return `Your session asks: ${s.reason}`;
  return `Your session: ${s.verdict === "accept" ? "Valid" : "Not valid"}. ${s.reason}`;
}

// A draft that a re-review carried. A fixed or outdated draft that is not discarded is one that you restored.
export function carriedNote(it: ReviewItemDto): string | null {
  const v = it.payload.carried?.verdict;
  if (!v) return null;
  if (v === "open") return `Still open after the new commits.${uncheckedLine(it) === null ? "" : " Check the line."}`;
  return `${carriedLabel(v)}. You restored it.`;
}

// A restore keeps the mark of the fix commit, so a fixed finding that is not discarded is one that you restored.
export function fixedNote(it: ReviewItemDto): string | null {
  const f = it.payload.fixed;
  return f && it.status !== "discarded" ? `Fixed in ${f.short}. You restored it.` : null;
}

// The live-region text after a triage action (WP15). The focus moves on to the next item, so the page says what happened.
// before: the item as the page showed it. after: the item that the server returned.
export function triageText(before: ReviewItemDto, after: ReviewItemDto, action: ItemActionInput["action"]): string {
  switch (action) {
    case "accept":
      return "Accepted.";
    case "discard":
      return undecidedGone(before) ? "Kept open." : "Discarded.";
    case "restore":
      return before.status === "accepted" ? "Accept undone." : "Restored.";
    case "edit":
      return "Saved and accepted.";
    case "move":
      return after.anchor ? `Moved to line ${lineText(after.anchor)}.` : "Moved.";
    case "resolve":
      return replyOf(after).resolveTick ? "The thread resolves after the post." : "The thread stays open after the post.";
    case "plain":
      return "The draft posts as a plain reply. Accepted.";
    case "use-revision":
      if (after.kind !== "reply") return `The new text is the ${after.kind} now. Accept it to post.`;
      return after.status === "discarded"
        ? "The revision says no reply is needed. Your draft is discarded."
        : "The revision is your draft now. Accept it to post.";
    case "keep-mine":
      return after.kind === "finding" ? "Kept your text. The new text is gone." : "Kept your draft. The revision is gone.";
    case "reply-to-newest":
      return "The draft answers the newest message now.";
    case "reason":
      return "Saved the reason.";
    case "post-anyway":
      return "Accepted. The finding posts with the next Post.";
  }
}

// ---------- Reply drafts (docs/plans/replies.md step 6) ----------

export const replyOf = (it: ReviewItemDto) => it.payload as ReplyPayload;

// GET /api/prs/:id/reply-drafts gives the newest unposted draft of each thread. Keys are thread IDs.
export function replyMap(items: ReviewItemDto[] | undefined): Map<number, ReviewItemDto> {
  const out = new Map<number, ReviewItemDto>();
  for (const it of items ?? []) if (it.kind === "reply") out.set(replyOf(it).thread, it);
  return out;
}

// none: action none, or no body yet. Accept needs a body (WP17), so it offers only a reply of your own.
// A draft without a body that proposes or ticks a resolve is a draft: Accept with the tick resolves the thread without a reply.
// stale: the draft answers a message that is no longer the newest live message of the thread.
// pending revise: the run revises your out-of-date draft (jobs.ts draftReplies), so it keeps your text. pending id: the draft that the
// run replaces or revises, so the line keeps the card ID. null: the thread has no draft.
export type ReplyCard =
  | { kind: "pending"; revise: boolean; id: number | null }
  | { kind: "none"; it: ReviewItemDto; stale: boolean }
  | { kind: "draft"; it: ReviewItemDto; stale: boolean }
  | { kind: "discarded"; it: ReviewItemDto };

// The state of a reply draft card that decides its focus after a render (ReplyDraft.tsx useCardFocus).
export type CardState = { kind: ReplyCard["kind"]; stale: boolean };

export const turnedStale = (before: CardState | null, now: CardState) => !!before && now.stale && !before.stale;

// lost: no element has the focus. gone: the element of the card that had the focus is gone. Returns where the focus goes: "again" is
// Draft again or Revise my reply, else the card itself. A pending line also takes the place of the button that started its run, such
// as Draft reply in the thread footer.
export function cardFocus(o: { before: CardState | null; now: CardState; lost: boolean; gone: boolean }): "again" | "card" | null {
  if (!o.lost) return null;
  if (o.gone) return turnedStale(o.before, o.now) ? "again" : "card";
  return o.now.kind === "pending" && o.before?.kind !== "pending" ? "card" : null;
}

// docs/plans/review-v2/recheck-findings.md table 4.3: a later open verdict removed the untouched re-check proposal. It is no decline
// of the user, so it shows no card and offers no Restore. The thread history keeps it.
export const removedProposal = (it: ReviewItemDto) =>
  it.status === "discarded" && replyOf(it).discardedBy === "ai" && replyOf(it).origin === "resolve";

// A re-check proposal that waits for the user (recheck-findings.md section 7). Its thread opens once, so the card shows.
export const liveProposal = (it: ReviewItemDto) =>
  it.kind === "reply" && replyOf(it).origin === "resolve" && (it.status === "new" || it.status === "accepted");

// A draft without a card. resolved: the thread is resolved, which settles an undecided proposal.
export const noCard = (it: ReviewItemDto, resolved: boolean) => removedProposal(it) || (resolved && undecidedGone(it));

// newest: the newest live message of the thread. pending: a reply run that this page started for the thread runs now.
export function replyCard(it: ReviewItemDto | undefined, newest: number | null, pending: boolean, resolved = false): ReplyCard | null {
  const stale = !!it && newest !== null && replyOf(it).replyTo !== newest;
  if (pending) return { kind: "pending", revise: !!it && stale && touchedDraft(it), id: it?.id ?? null };
  if (!it) return null;
  const p = replyOf(it);
  if (noCard(it, resolved)) return null;
  if (!it.body.trim() && !p.resolve && !p.resolveTick) return { kind: "none", it, stale };
  return it.status === "discarded" ? { kind: "discarded", it } : { kind: "draft", it, stale };
}

// The AI reply draft that the user's own reply in the thread puts out of date. null: no such draft, an out-of-date draft, or a draft that
// the user wrote. A draft stored before origin existed is an AI draft.
export function aiReplyDraft(it: ReviewItemDto | undefined, newest: number): ReviewItemDto | null {
  const card = replyCard(it, newest, false);
  if (card?.kind !== "draft" || card.stale || replyOf(card.it).origin === "user") return null;
  return card.it.status === "new" || card.it.status === "accepted" ? card.it : null;
}

// The Draft replies button (plan pr-view-v4 2.2). turns: the turn of each thread of the PR. your: the threads where it is your turn.
// need: the count on the button, the threads whose outcome needs a reply (outcome.ts needsReply). The run takes only these threads.
// why: the popover text when a click starts no run, null when it starts one. D12: the server refuses more than MAX_REPLY_THREADS
// threads in one run. "wait" means that your message is the newest (shared/turn.ts).
export function repliesButton(
  turns: readonly Turn[],
  need?: number,
): { your: number; need: number; why: { title: string; text: string } | null; hint: string } {
  const your = turns.filter((t) => t === "your").length;
  const n = Math.min(need ?? your, your);
  const why = repliesWhy(turns, your, n);
  const which = n === 1 ? "the thread that needs one" : `each of the ${n} threads that need one`;
  return { your, need: n, why, hint: why ? why.title : `Draft a reply for ${which}.` };
}

function repliesWhy(turns: readonly Turn[], your: number, need: number): { title: string; text: string } | null {
  if (need > MAX_REPLY_THREADS)
    return {
      title: `${need} threads wait for your reply.`,
      text: `Draft at most ${MAX_REPLY_THREADS} at a time: use Draft reply in each thread.`,
    };
  if (need) return null;
  if (your)
    return {
      title: "No thread needs a new reply draft.",
      text: "Each thread where it is your turn has a current draft, or its outcome needs no reply. Use Draft again or Draft reply in a thread.",
    };
  const open = turns.filter((t) => t !== "resolved").length;
  if (!open) return { title: "No open thread.", text: "Every thread is resolved, so no reply is due." };
  const title = "No thread waits for your reply.";
  if (turns.includes("other")) return { title, text: "Each open thread waits for another person, or it has no message from you." };
  return open === 1
    ? { title, text: "Your message is the newest in the open thread. It waits for the other person." }
    : { title, text: "Your message is the newest in each open thread. They wait for the other person." };
}

export const coverageRows = (c: Coverage): [string, string[]][] =>
  (
    [
      ["Read", c.read],
      ["Skipped", c.skipped],
      ["Unavailable", c.unavailable],
      ["Not checked", c.notChecked],
    ] as [string, string[]][]
  ).filter(([, v]) => v.length > 0);

// ---------- Review runs view ----------

// The leadRun of each PR. runs: newest first, as GET /api/runs returns them.
export function latestByPr(runs: RunDto[]): Map<number, RunDto> {
  const out = new Map<number, RunDto>();
  for (const r of runs) {
    const best = out.get(r.pr);
    if (!best || place(r) > place(best)) out.set(r.pr, r);
  }
  return out;
}

// A finished review opens at its findings. Each other run opens the thread that needs you.
export const opensFindings = (r: { kind: RunDto["kind"] | "judge"; status: RunDto["status"] } | null | undefined) =>
  r?.kind === "review" && (r.status === "completed" || r.status === "incomplete");

// prototype/v3 grouped() for the runs view: one flat list, the running review first, then the newest run.
export function runRows(prs: PrRow[], latest: ReadonlyMap<number, RunDto>, q: string): PrRow[] {
  const key = (p: PrRow) => {
    const r = latest.get(p.id);
    return r ? (r.status === "running" ? Number.MAX_SAFE_INTEGER : r.startedAt) : 0;
  };
  return prs.filter((p) => latest.has(p.id) && matches(p, q)).sort((a, b) => key(b) - key(a));
}

// chip: the run state in a word. error: the chip marks an error. count: the findings of a review run, else the run kind.
export type RunWhy = { chip: string; error: boolean; count: string; lead: string | null; text: string | null };

// prototype/v3 whyRun. A finished run shows its summary line. The run names the profile as it was at the start of the run.
export function runWhy(r: RunDto): RunWhy {
  const profile = r.profileName;
  const explain = r.kind === "review" && (r.explain ?? r.profile === "explain");
  // Plan v3 section 7: an incomplete run says "No findings in what it read", never "No issues".
  const none = r.status === "incomplete" ? "No findings in what it read" : "No findings";
  const count =
    r.kind !== "review" || explain || (r.status !== "completed" && r.status !== "incomplete")
      ? KIND_LABEL[r.kind]
      : r.findings
        ? plural(r.findings, "finding")
        : none;
  switch (r.status) {
    case "running":
      return { chip: "Running", error: false, count, lead: null, text: `${profile}: ${RUN_TEXT[r.kind].now} now.` };
    case "cancelled":
      return { chip: "Cancelled", error: false, count, lead: null, text: `${profile}: you cancelled it.` };
    case "failed":
      return {
        chip: r.errorKind === "usage_limit" ? "Usage limit" : "Failed",
        error: true,
        count,
        lead: null,
        text: `${profile}: ${r.errorText ?? ""}`.trim(),
      };
    default: {
      const line = r.summary?.summary.trim() || "done.";
      return {
        chip: "Done",
        error: false,
        count,
        lead: `${profile}:`,
        text: r.status === "incomplete" ? `${line} Coverage has gaps.` : line,
      };
    }
  }
}
