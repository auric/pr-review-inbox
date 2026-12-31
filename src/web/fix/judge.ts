// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Pure rules of the Judge comments sheet (docs/plans/judge-comments.md sections 3 and 5). No DOM access, so bun test runs them
// directly. The verdict, proof, and choice rules come from src/shared/outcome.ts only.
import type { ConsultGroup } from "../../shared/consult";
import type { ChainState, FixDto, JudgeChainDto, JudgeStep, PrRow, ReviewItemDto, RunDto } from "../../shared/dto";
import {
  type Choice,
  defaultChoice,
  fixState,
  fromTalk,
  type Marker,
  mdPlain,
  mdSnippet,
  noteVerdict,
  type ProofState,
  plural,
  proofState,
  type Row,
  type RowState,
  replyVerdict,
  rowNext,
  tells,
  threadOutcome,
  type Verdict,
} from "../../shared/outcome";
import { MAX_REPLY_THREADS, type Proof, type ReplyPayload } from "../../shared/review";
import type { RunEvent } from "../../shared/run-log";
import { ordered, type ThreadModel } from "../pr/threads";
import { lineText } from "../review/model";
import { conversation, type FixReason, type FixRow, type TellTurn } from "./model";

// The newest chain of the PR, from GET runs and the run that this page started. root: the judge run. running: the step that runs now.
// run: the run of the newest step, for Log and Cancel. stopped: why the chain ended before its last step. failed: the error of a judge run
// that failed. An app restart gives a run that failed and a chain that stopped: it is stopped. lost: the judge run stored no result.
export type ChainView = {
  root: number;
  running: JudgeStep | null;
  run: number;
  chain: JudgeChainDto;
  failed: string | null;
  stopped: string | null;
  lost: boolean;
};

const STEP_OF: Record<ChainState, JudgeStep | null> = {
  idle: null,
  judging: "judge",
  salvage: "judge",
  second: "second",
  fixing: "fix",
  done: null,
};
const CANCELLED: Record<JudgeStep, string> = {
  judge: "The judge step was cancelled.",
  second: "The second pass was cancelled.",
  fix: "The fix step was cancelled.",
};

// started: the judge run that this page started. It shows before GET runs lists it.
export function chainView(runs: RunDto[] | undefined, started: RunDto | null): ChainView | null {
  const list = runs ?? [];
  const all = started && !list.some((r) => r.id === started.id) ? [started, ...list] : list;
  const root = all.find((r) => r.id === r.judge?.root && r.judge.chain);
  const chain = root?.judge?.chain;
  if (!root || !chain) return null;
  const running = STEP_OF[chain.state];
  const run = chain.runs.fix ?? chain.runs.second ?? root.id;
  const last = all.find((r) => r.id === run);
  const stopped = running ? null : (chain.stopped ?? (last?.status === "cancelled" ? CANCELLED[last.judge?.step ?? "judge"] : null));
  const lost = !running && root.status === "failed";
  return {
    root: root.id,
    running,
    run,
    chain,
    failed: lost && !stopped ? (root.errorText ?? "No reason was recorded.") : null,
    stopped,
    lost,
  };
}

// The words of the chain state above the rows. null: nothing runs and nothing went wrong.
export function chainText(v: ChainView | null): string | null {
  if (!v) return null;
  if (v.chain.state === "salvage") return "The judge step reached its limit. Collecting its verdicts from the run notes…";
  if (v.running === "judge") return `Judging ${plural(v.chain.threads.length, "comment")}…`;
  if (v.running === "second") return `Second pass for ${plural(v.chain.notJudged.length || 1, "comment")} without a verdict…`;
  if (v.running === "fix") return "Proposing fixes for the valid comments…";
  if (v.failed) return `The judge run did not finish: ${v.failed}`;
  return v.stopped && `Stopped. ${v.stopped}`;
}

// One row of the Verdicts screen: a reviewer comment with a verdict, or a comment of the newest chain. full: the whole comment, text:
// its snippet. verdict: the verdict of the
// current reply draft, or of the newest fix note when that note made the draft. at: path:line of a found quote. choice: the default.
// stale: Out of date. code: Code changed. draft: the current reply draft. edits: the free edits of the newest fix run for the thread.
// fix: the newest fix run that has a note for the thread, for "Don't fix". done: a fix commit holds its edit, or you declined the fix.
// notJudged: the reason after "Not judged: ". judging: the running step of the chain judges the comment. Its old verdict does not show.
export type JudgeRow = {
  thread: number;
  who: string;
  place: string;
  text: string;
  full: string;
  verdict: Verdict | null;
  reason: string | null;
  proof: ProofState;
  at: string | null;
  choice: Choice | null;
  stale: boolean;
  code: boolean;
  draft: ReviewItemDto | null;
  edits: number;
  fix: number | null;
  outcome: string | null;
  // Fixed in X or Won't fix (yours). Section 5 gives a done row only Undo or Accept, so its choice is fixed.
  done: boolean;
  declined: boolean;
  notJudged: string | null;
  judging: boolean;
  // The messages of the user about the fix, oldest first (docs/plans/judge-feedback.md section 4.5).
  turns: TellTurn[];
  // The new verdict of a talk that waits for you (docs/plans/review-v2/verdict-talk.md section 4.1). live: it answers the newest message.
  proposal: { rev: ReviewItemDto; live: boolean } | null;
  // The item state of section 5. rowNext gives each batch action from it.
  item: Row;
};

const placeText = (t: ThreadModel) => {
  const a = t.anchor;
  if (!a) return "General comment";
  return a.line === undefined ? a.path : `${a.path}:${lineText({ line: a.line, lineEnd: a.lineEnd ?? a.line })}`;
};

// A reviewer comment: an open thread with a live message, not your own comment and not a finding that you posted.
const reviewer = (t: ThreadModel) => !!t.last && t.turn !== "resolved" && t.root.posted !== "run" && !t.root.who.me;

type Input = {
  threads: ThreadModel[];
  replies: ReviewItemDto[] | undefined;
  fixes: FixDto[] | undefined;
  chain: ChainView | null;
  prHead?: string | null;
  // The follow-up run that runs now. Its rows show Reworking….
  rework?: RunDto["tell"] | null;
};

const byThread = (replies: ReviewItemDto[] | undefined) =>
  new Map((replies ?? []).flatMap((it) => (it.kind === "reply" ? [[(it.payload as ReplyPayload).thread, it] as const] : [])));

function rowOf(t: ThreadModel, draft: ReviewItemDto | undefined, i: Input): JudgeRow {
  const { outcome } = threadOutcome({
    thread: { id: t.id, turn: t.turn, newest: t.last?.id ?? null, orphanedAt: t.root.orphanedAt ?? null },
    draft,
    fixes: i.fixes,
    commits: undefined,
    ticks: new Map(),
    author: true,
    prHead: i.prHead ?? null,
  });
  const target = { kind: "thread" as const, id: t.id };
  const s = fixState(i.fixes, target, null);
  const done = s?.kind === "done" ? s : null;
  const note = done?.note ?? null;
  const p = draft ? (draft.payload as ReplyPayload) : null;
  // The draft of a no-fix note states the note (thread-outcome.md: the newest fix result wins).
  const fromNote = !!note && !!draft && p?.origin === "nofix" && draft.run === done?.fix.run.id;
  const noteV = note ? noteVerdict(note) : null;
  const stored = fromNote ? (noteV ?? (p ? replyVerdict(p) : null)) : ((p ? replyVerdict(p) : null) ?? noteV);
  const proofOf: { proof?: Proof | null } = fromNote || (!p?.judgement && !p?.verdict && noteV) ? (note ?? {}) : (p ?? {});
  const c = i.chain;
  const inChain = c?.chain.threads.includes(t.id) ?? false;
  const nj = c?.chain.notJudged.find((n) => n.thread === t.id)?.reason ?? null;
  // A comment that you answered needs no verdict.
  const answered = outcome.kind === "waiting";
  // The judge step takes every comment of the chain, and the second pass takes those of notJudged. A comment in neither state has a
  // stored verdict that GET reply-drafts does not list yet.
  const judging =
    inChain &&
    !!c?.running &&
    (c.running === "judge" || (c.running === "second" && nj !== null) || (stored === null && nj === null && !answered));
  const verdict = judging ? null : stored;
  const proof = judging ? null : proofState(proofOf);
  const at = proof === "found" && proofOf.proof ? `${proofOf.proof.path}:${proofOf.proof.line}` : null;
  const held = new Set(done?.fix.commits.filter((c) => c.state !== "undone").flatMap((c) => c.edits));
  const edits = done && !note?.declined ? done.edits.filter((e) => !held.has(e.id)).length : 0;
  const declined = !!note?.declined || !!p?.declined;
  const fixed = outcome.kind === "fixed" || outcome.kind === "partly";
  // The user asked for these edits, so they win over the choice of the verdict: a follow-up, or a fix run that the user started after the
  // verdict. The fix step of a chain and a session run make edits without that request.
  const fixRun = done?.fix.run;
  const asked = !!fixRun && !fixRun.judge && !fixRun.consult && fixRun.id > (draft?.run ?? 0);
  // A verdict that you took from a talk after the fix run wins over the result of that run.
  const talked = !!draft && !!p && fromTalk(p) && draft.run > (fixRun?.id ?? 0);
  const told = edits > 0 && !judging && !talked && (!!fixRun?.tell || asked);
  const chosen: Choice | null = declined ? "pushback" : fixed || told ? "fix" : defaultChoice(verdict, proof);
  const head = t.root.deleted ? (t.last ?? t.root) : t.root;
  const notJudged = verdict !== null || judging || answered ? null : (nj ?? (inChain && c?.lost ? "the run did not finish." : null));
  const label = outcome.kind === "open" ? null : outcome.label;
  // A no-fix note without a verdict word has its own state (section 5). The newest fix result wins over the reply verdict.
  const noteState =
    note && !talked && !note.fixed && !note.declined && (note.why === "unclear" || note.why === "risk" || note.why === "dropped")
      ? note.why
      : null;
  const state: RowState = judging
    ? "judging"
    : draft?.status === "accepted"
      ? "ready"
      : declined
        ? "wont"
        : fixed
          ? "fixed"
          : edits && !(talked && verdict !== "valid" && verdict !== "partly")
            ? "proposed"
            : draft?.status === "posted" || outcome.kind === "waiting"
              ? "waiting"
              : (noteState ?? verdict ?? (label === null ? "not-judged" : "waiting"));
  const markers: Marker[] = judging ? [] : outcome.markers.filter((m) => m === "stale" || m === "code" || m === "followup");
  if (!judging && tells(i.rework, target)) markers.push("reworking");
  const rev = draft?.revised;
  const live = !!draft && (draft.status === "new" || draft.status === "accepted") && !!draft.body.trim();
  return {
    thread: t.id,
    who: head.who.name,
    place: placeText(t),
    text: mdSnippet(head.text, 160),
    full: mdPlain(head.text),
    verdict,
    reason: judging ? null : (fromNote ? note?.reason : p?.reason) || null,
    proof,
    at,
    choice: verdict === null && !declined && !fixed && !told ? null : chosen,
    stale: markers.includes("stale"),
    code: markers.includes("code"),
    draft: draft ?? null,
    edits,
    fix: done && note ? done.fix.run.id : null,
    outcome: label && (outcome.commit ? `${label} ${outcome.commit}` : label),
    done: fixed || declined,
    declined,
    notJudged,
    judging,
    turns: conversation(i.fixes, target),
    proposal: rev && fromTalk(rev.payload as ReplyPayload) ? { rev, live: (rev.payload as ReplyPayload).replyTo === t.last?.id } : null,
    item: { state, draft: live, markers },
  };
}

// The reviewer comments that need a verdict: none yet, or an out-of-date one (section 5: "counts in N"). The header counts them, and
// screen 1 ticks them. Code changed alone lets Judge again run, but it does not count in N.
export const needsVerdict = (r: Pick<JudgeRow, "item">): boolean =>
  rowNext(r.item, { kind: "again" }) !== null && (r.item.state === "not-judged" || r.item.markers.includes("stale"));

// Judge again (section 5): Not judged, Out of date, or Code changed.
export const judgeable = (r: Pick<JudgeRow, "item">) => rowNext(r.item, { kind: "again" }) !== null;
// The states that keep a row on the Verdicts screen without a verdict word: a no-fix note without one.
const OWN_STATES: readonly RowState[] = ["unclear", "risk", "dropped"];

// rows: the Verdicts screen, in screen order. need: the threads that need a verdict. again: the threads that a judge run can take.
export function judgeRows(i: Input): { rows: JudgeRow[]; need: number[]; again: number[] } {
  const drafts = byThread(i.replies);
  const rows: JudgeRow[] = [];
  const need: number[] = [];
  const again: number[] = [];
  for (const t of ordered(i.threads, false)) {
    if (!reviewer(t)) continue;
    const r = rowOf(t, drafts.get(t.id), i);
    if (needsVerdict(r)) need.push(t.id);
    if (judgeable(r)) again.push(t.id);
    // The "Fixed in" draft and the decline draft replace the draft with the verdict, so a done row stays without a verdict.
    // A row with a conversation stays too: the new edits can replace a note without a verdict word.
    if (r.verdict !== null || r.done || r.judging || r.notJudged !== null || r.turns.length || OWN_STATES.includes(r.item.state))
      rows.push(r);
  }
  return { rows, need, again };
}

// The server takes a talk about this verdict (review/discuss.ts verdictRefusal).
export function takesTalk(r: Pick<JudgeRow, "draft" | "judging">): boolean {
  if (!r.draft || r.judging || (r.draft.status !== "new" && r.draft.status !== "accepted")) return false;
  const p = r.draft.payload as ReplyPayload;
  return !p.fix && (replyVerdict(p) !== null || p.origin === "nofix");
}

// The choice that Use this verdict sets.
export const verdictChoice = (p: ReplyPayload) => defaultChoice(replyVerdict(p), proofState(p));

// A new verdict waits for you, so the row joins no batch and no Apply.
const waits = (r: JudgeRow) => !!r.proposal?.live;

// The choice of a row: the user's pick, else the default. A judging row has none.
export const choiceOf = (r: JudgeRow, picks: ReadonlyMap<number, Choice | null>) =>
  r.judging ? null : picks.has(r.thread) ? (picks.get(r.thread) ?? null) : r.choice;

// The bottom bar and the Apply button of the panel take the free edits of a row only while its choice is Fix. A row without a choice
// counts as "without a choice", and an out-of-date row waits for Judge again, so their edits wait too.
export const takesEdits = (r: JudgeRow, picks: ReadonlyMap<number, Choice | null>) =>
  choiceOf(r, picks) === "fix" && !r.item.markers.includes("stale") && !waits(r);

// Push back on a valid comment is "Don't fix" with a reason: it needs a fix run with a note for the thread (fix-routes.ts decline).
// Push back on Valid, Partly valid, or Fix proposed is the "Don't fix…" decline with a reason (section 5).
export const needsReason = (r: Pick<JudgeRow, "item">, c: Choice | null) =>
  c === "pushback" && rowNext(r.item, { kind: "pushback" }) !== null;

// The rows that "Something does not work…" names: Fix proposed and Fixed in X, without a run on them.
export const tellAll = (rows: JudgeRow[]) =>
  rows.filter((r) => (r.item.state === "proposed" || r.item.state === "fixed") && rowNext(r.item, { kind: "tell" })).map((r) => r.thread);

// The batch buttons of the Verdicts screen. A row that is out of date, judging, reworking, or waits for your word on a new verdict joins none.
// propose: Fix rows without a proposal. anyway: one of them refuses a fix, so the run is "Fix anyway" for all of them.
// apply: Fix rows with free edits, also when the reply is accepted already or a commit holds a part of the fix. accept: the open drafts of
// Push back and Reply only rows, and the "Fixed in" drafts. A push-back on a valid comment joins only after "Don't fix" made its "Won't fix"
// draft. An accepted "Fixed in" draft still posts only after the push (outbox.ts fixCheck).
export type Batch = { propose: number[]; anyway: boolean; apply: number[]; accept: ReviewItemDto[] };
export function judgeBatch(rows: JudgeRow[], picks: ReadonlyMap<number, Choice | null>): Batch {
  const out: Batch = { propose: [], anyway: false, apply: [], accept: [] };
  for (const r of rows) {
    const c = choiceOf(r, picks);
    const at = r.item;
    // Section 5: an out-of-date row leaves the batch buttons.
    if (!c || waits(r) || at.markers.includes("stale") || at.markers.includes("reworking") || at.state === "judging") continue;
    if (c === "fix") {
      if (r.edits) out.apply.push(r.thread);
      else if (rowNext(at, { kind: "edits" })) out.propose.push(r.thread);
      else if (rowNext(at, { kind: "fix" })) {
        // Fix on a refused verdict is "Fix anyway" for all such rows in one run (section 3, Overrides).
        out.propose.push(r.thread);
        out.anyway = true;
      } else if (at.state === "fixed" && r.draft?.status === "new" && !r.draft.revised && (r.draft.payload as ReplyPayload).fix)
        out.accept.push(r.draft);
    } else if (!needsReason(r, c) && r.draft?.status === "new" && rowNext(at, { kind: "accept" })) out.accept.push(r.draft);
  }
  return out;
}

// ---------- The flow of the panel (docs/plans/judge-panel.md sections 4 and 5) ----------

export const FLOW_STATES = ["idle", "starting", "judging", "second", "fixing", "ready", "applying", "done", "failed", "stopped"] as const;
export type FlowState = (typeof FLOW_STATES)[number];
const FLOW_OF = { judge: "judging", second: "second", fix: "fixing" } as const;
const SETTLED: readonly RowState[] = ["fixed", "wont", "ready", "waiting", "resolved"];
const noChoice = (rows: JudgeRow[], picks: ReadonlyMap<number, Choice | null>) =>
  rows.filter((r) => waits(r) || (choiceOf(r, picks) === null && !SETTLED.includes(r.item.state))).length;

// The state table of section 4. page: what only this page knows. starting: the POST of a judge run is out. fixing: a fix run outside the
// chain runs. applying: the Apply dialog is open. A stale row has no state of its own: its markers carry it.
export function flowOf(
  chain: ChainView | null,
  rows: JudgeRow[],
  batch: Batch,
  picks: ReadonlyMap<number, Choice | null>,
  page: { starting?: boolean; fixing?: boolean; applying?: boolean } = {},
): FlowState {
  if (page.starting) return "starting";
  if (chain?.running) return FLOW_OF[chain.running];
  if (page.fixing) return "fixing";
  if (page.applying) return "applying";
  if (!chain) return "idle";
  if (chain.stopped) return "stopped";
  if (chain.failed) return "failed";
  if (batch.propose.length || batch.apply.length || batch.accept.length || noChoice(rows, picks)) return "ready";
  return rows.length && rows.every((r) => SETTLED.includes(r.item.state)) ? "done" : "idle";
}

// The step strip of a running flow. null: nothing runs. A fix run outside the chain is the step after the verdicts. rework: that run is a
// follow-up, which has one step only.
export function chainSteps(
  v: ChainView | null,
  flow: FlowState,
  rework = false,
): { label: string; current: boolean; done: boolean }[] | null {
  if (flow !== "judging" && flow !== "second" && flow !== "fixing") return null;
  if (rework && flow === "fixing" && !v?.running) return [{ label: "Rework", current: true, done: false }];
  const chain = v?.running ? v.chain : null;
  const steps = [
    { label: "Judge", at: "judging" },
    ...(chain?.runs.second ? [{ label: "Second pass", at: "second" }] : []),
    ...(chain?.fix || flow === "fixing" ? [{ label: "Propose fixes", at: "fixing" }] : []),
  ];
  const now = steps.findIndex((s) => s.at === flow);
  return steps.map((s, i) => ({ label: s.label, current: i === now, done: i < now }));
}

// "Now: <tool> <target>": the newest call that still runs. names: the display name of a tool (RunnerDto tools). null: no call runs.
export function nowText(events: RunEvent[], names: Readonly<Record<string, string>>): string | null {
  const running = events.filter((e) => e.status === "running");
  if (!running.length) return null;
  const e = running.reduce((a, b) => (b.seq > a.seq ? b : a));
  return `${names[e.tool] ?? e.tool} ${e.target}`.trim();
}

// The bar part of the state Ready: the open batch actions, and the rows that wait for a choice.
export function verdictsText(b: Batch, rows: JudgeRow[], picks: ReadonlyMap<number, Choice | null>): string {
  const open = noChoice(rows, picks);
  const parts = [
    b.propose.length && `${plural(b.propose.length, "fix", "fixes")} to propose`,
    b.apply.length && `${plural(b.apply.length, "fix", "fixes")} to apply`,
    b.accept.length && `${plural(b.accept.length, "reply", "replies")} to accept`,
    open && `${plural(open, "comment")} without a choice`,
  ].filter(Boolean);
  return `Verdicts: ${parts.join(", ")}`;
}

// ---------- Screen 1 and the entry ----------

// The header button on the PR. none: a pull request of another author. task: a live task part opens its Task view (AC-B397).
export const judgeEntry = (role: PrRow["role"], task: boolean): "none" | "task" | "sheet" =>
  role !== "AUTHOR" ? "none" : task ? "task" : "sheet";

// "Judge with" (section 3, screen 1 footer). The session option shows only with the opt-in of Settings, Clones on.
export type JudgeWith = { kind: "app"; label: string } | { kind: "session"; label: string; session: string | null };
export function judgeWith(profile: string, sessions: boolean, session: { id: string; title: string | null } | null): JudgeWith[] {
  const app: JudgeWith = { kind: "app", label: `PR Review Inbox run · ${profile}` };
  if (!sessions) return [app];
  return [
    app,
    {
      kind: "session",
      label: `Your session · ${session ? (session.title ?? "Session without a title") : "none on this branch"}`,
      session: session?.id ?? null,
    },
  ];
}

// The picked items that a session run left out because of the text size cap: they are absent from the snapshot of the run.
export const overLimit = (picked: readonly string[], snapshot: Readonly<Record<string, string>>) =>
  picked.filter((id) => !(id in snapshot));
export const OVER_LIMIT = "Not judged: over the size limit.";

// The text under the Judge button of screen 1. Only "ok" lets it start a run. ticked: the ticked comments. fix: the option "Then propose
// fixes for the valid comments". The server refuses the Explain profile with that option and more than 25 threads (dto.ts replyRunInput).
export function judgeReason(o: {
  ticked: number;
  synced: boolean;
  profile: { name: string; explain: boolean };
  fix: boolean;
  // busy: why your session cannot start now. waits: what an app run waits for first (useSlots).
  busy?: string | null;
  waits?: string | null;
  // The cap of one run: MAX_REPLY_THREADS for the app run, the entry cap for a session run.
  max?: number;
}): FixReason {
  if (!o.synced) return { kind: "sync", text: "Sync the pull request first. Wait for the next sync, or click Check now." };
  if (o.fix && o.profile.explain)
    return {
      kind: "explain",
      text: `The brief uses the ${o.profile.name} profile, which proposes no fixes. Untick the fix option, or press r and pick a review profile.`,
    };
  if (o.busy) return { kind: "busy", text: `${o.busy} Judge when a run ends.` };
  if (!o.ticked) return { kind: "none", text: "Tick at least one comment." };
  const max = o.max ?? MAX_REPLY_THREADS;
  if (o.ticked > max) return { kind: "many", text: `Tick at most ${max} comments for one run. Now ${o.ticked} are ticked.` };
  return {
    kind: "ok",
    text: `${o.waits ? `${o.waits} ` : ""}A read-only run judges each comment${o.fix ? ", then proposes edits for the valid ones" : ""}. You pick what to do with each verdict. Nothing posts. Profile: ${o.profile.name}.`,
  };
}

// The consult groups of the ticked rows of a session run. consult.ts threadItem puts a posted finding in "findings", with the finding
// drafts. own: the badge of each ticked own-thread row.
export function sessionGroups(o: { reviewers: number; own: FixRow["badge"][]; findings: number }): ConsultGroup[] {
  return [
    ...(o.reviewers > 0 ? (["reviewers"] as const) : []),
    ...(o.own.includes("own") ? (["own"] as const) : []),
    ...(o.findings > 0 || o.own.includes("posted") ? (["findings"] as const) : []),
  ];
}
