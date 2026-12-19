// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Pure rules of the Judge comments sheet (docs/plans/judge-comments.md sections 3 and 5). No DOM access, so bun test runs them
// directly. The verdict, proof, and choice rules come from src/shared/outcome.ts only.
import type { ConsultGroup } from "../../shared/consult";
import type { FixDto, JudgeChainDto, JudgeStep, PrRow, ReviewItemDto, RunDto } from "../../shared/dto";
import {
  type Choice,
  defaultChoice,
  fixState,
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
  threadOutcome,
  type Verdict,
} from "../../shared/outcome";
import { MAX_REPLY_THREADS, type Proof, type ReplyPayload } from "../../shared/review";
import { ordered, type ThreadModel } from "../pr/threads";
import { lineText } from "../review/model";
import type { FixReason, FixRow } from "./model";

// The newest chain of the PR, from GET runs and the run that this page started. root: the judge run. threads: the ticked threads, or
// null while the judge run runs (its record comes at its end). running: the step that runs now. failed: the error of a judge run that
// failed or was cancelled, which stores no chain record.
export type ChainView = {
  root: number;
  threads: number[] | null;
  running: JudgeStep | null;
  chain: JudgeChainDto | null;
  failed: string | null;
};

// started: the judge run that this page started, with its ticked threads. It shows before GET runs lists it.
export function chainView(runs: RunDto[] | undefined, started: { run: number; threads: number[] } | null): ChainView | null {
  const list = runs ?? [];
  const rootOf = (r: RunDto) => r.summary?.judge?.root ?? r.judge?.root ?? null;
  const newest = list.find((r) => r.id === rootOf(r) || r.id === started?.run) ?? null;
  const id = newest?.id ?? started?.run ?? null;
  if (id === null) return null;
  const root = list.find((r) => r.id === id) ?? null;
  const chain = root?.summary?.judge?.chain ?? null;
  const step = list.find((r) => r.status === "running" && (r.id === id || r.judge?.root === id));
  const running: JudgeStep | null = step ? (step.judge?.step ?? "judge") : root ? null : "judge";
  const ended = root && root.status !== "running" && !chain;
  return {
    root: id,
    threads: chain?.threads ?? (started?.run === id ? started.threads : null),
    running,
    chain,
    failed: ended ? (root.errorText ?? `The judge run ended ${root.status}.`) : null,
  };
}

// The words of the chain state above the rows. null: nothing runs and nothing went wrong.
export function chainText(v: ChainView | null): string | null {
  if (!v) return null;
  const n = v.threads?.length ?? 0;
  if (v.running === "judge") return n ? `Judging ${plural(n, "comment")}…` : "Judging the comments…";
  if (v.running === "second") return `Second pass for ${plural(v.chain?.notJudged.length || 1, "comment")} without a verdict…`;
  if (v.running === "fix") return "Proposing fixes for the valid comments…";
  if (v.failed) return `The judge run did not finish: ${v.failed}`;
  return v.chain?.stopped ?? null;
}

// One row of the Verdicts screen: a reviewer comment with a verdict, or a comment of the newest chain. full: the whole comment, text:
// its snippet. verdict: the verdict of the
// current reply draft, or of the newest fix note when that note made the draft. at: path:line of a found quote. choice: the default.
// stale: Out of date. code: Code changed. draft: the current reply draft. edits: the free edits of the newest fix run for the thread.
// fix: the newest fix run that has a note for the thread, for "Don't fix". done: a fix commit holds its edit, or you declined the fix.
// notJudged: the reason after "Not judged: ". judging: a step of the chain runs and the row has no verdict yet.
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
  const s = fixState(i.fixes, { kind: "thread", id: t.id }, null);
  const done = s?.kind === "done" ? s : null;
  const note = done?.note ?? null;
  const p = draft ? (draft.payload as ReplyPayload) : null;
  // The draft of a no-fix note states the note (thread-outcome.md: the newest fix result wins).
  const fromNote = !!note && !!draft && p?.origin === "nofix" && draft.run === done?.fix.run.id;
  const noteV = note ? noteVerdict(note) : null;
  const verdict = fromNote ? (noteV ?? (p ? replyVerdict(p) : null)) : ((p ? replyVerdict(p) : null) ?? noteV);
  const proofOf: { proof?: Proof | null } = fromNote || (!p?.judgement && !p?.verdict && noteV) ? (note ?? {}) : (p ?? {});
  const proof = proofState(proofOf);
  const at = proof === "found" && proofOf.proof ? `${proofOf.proof.path}:${proofOf.proof.line}` : null;
  const held = new Set(done?.fix.commits.filter((c) => c.state !== "undone").flatMap((c) => c.edits));
  const edits = done && !note?.declined ? done.edits.filter((e) => !held.has(e.id)).length : 0;
  const declined = !!note?.declined || !!p?.declined;
  const fixed = outcome.kind === "fixed" || outcome.kind === "partly";
  const chosen: Choice | null = declined ? "pushback" : fixed ? "fix" : defaultChoice(verdict, proof);
  const head = t.root.deleted ? (t.last ?? t.root) : t.root;
  const inChain = i.chain?.threads?.includes(t.id) ?? false;
  const nj = i.chain?.chain?.notJudged.find((n) => n.thread === t.id)?.reason ?? null;
  const judging = inChain && verdict === null && i.chain?.running != null;
  const notJudged = verdict !== null || judging ? null : (nj ?? (inChain && i.chain?.failed ? "the run did not finish." : null));
  const label = outcome.kind === "open" ? null : outcome.label;
  // A no-fix note without a verdict word has its own state (section 5). The newest fix result wins over the reply verdict.
  const noteState =
    note && !note.fixed && !note.declined && (note.why === "unclear" || note.why === "risk" || note.why === "dropped") ? note.why : null;
  const state: RowState = judging
    ? "judging"
    : draft?.status === "accepted"
      ? "ready"
      : declined
        ? "wont"
        : fixed
          ? "fixed"
          : edits
            ? "proposed"
            : draft?.status === "posted" || outcome.kind === "waiting"
              ? "waiting"
              : (noteState ?? verdict ?? (label === null ? "not-judged" : "waiting"));
  const markers = outcome.markers.filter((m): m is Marker => m === "stale" || m === "code");
  const live = !!draft && (draft.status === "new" || draft.status === "accepted") && !!draft.body.trim();
  return {
    thread: t.id,
    who: head.who.name,
    place: placeText(t),
    text: mdSnippet(head.text, 160),
    full: mdPlain(head.text),
    verdict,
    reason: (fromNote ? note?.reason : p?.reason) || null,
    proof,
    at,
    choice: verdict === null && !declined ? null : chosen,
    stale: outcome.markers.includes("stale"),
    code: outcome.markers.includes("code"),
    draft: draft ?? null,
    edits,
    fix: done && note ? done.fix.run.id : null,
    outcome: label && (outcome.commit ? `${label} ${outcome.commit}` : label),
    done: fixed || declined,
    declined,
    notJudged,
    judging,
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
    // The decline draft replaces the draft with the verdict, so a declined row stays by its Push back choice.
    if (r.verdict !== null || r.declined || r.judging || r.notJudged !== null || OWN_STATES.includes(r.item.state)) rows.push(r);
  }
  return { rows, need, again };
}

// The choice of a row: the user's pick, else the default. A judging row has none.
export const choiceOf = (r: JudgeRow, picks: ReadonlyMap<number, Choice | null>) =>
  r.judging ? null : picks.has(r.thread) ? (picks.get(r.thread) ?? null) : r.choice;

// Push back on a valid comment is "Don't fix" with a reason: it needs a fix run with a note for the thread (fix-routes.ts decline).
// Push back on Valid, Partly valid, or Fix proposed is the "Don't fix…" decline with a reason (section 5).
export const needsReason = (r: Pick<JudgeRow, "item">, c: Choice | null) =>
  c === "pushback" && rowNext(r.item, { kind: "pushback" }) !== null;

// The batch buttons of the Verdicts screen. A row that is out of date, judging, or done joins none.
// propose: Fix rows without a proposal. anyway: one of them refuses a fix, so the run is "Fix anyway" for all of them.
// apply: Fix rows with free edits. accept: the open drafts of Push back and Reply only rows. A push-back on a valid comment joins
// only after "Don't fix" made its "Won't fix" draft.
export type Batch = { propose: number[]; anyway: boolean; apply: number[]; accept: ReviewItemDto[] };
export function judgeBatch(rows: JudgeRow[], picks: ReadonlyMap<number, Choice | null>): Batch {
  const out: Batch = { propose: [], anyway: false, apply: [], accept: [] };
  for (const r of rows) {
    const c = choiceOf(r, picks);
    const at = r.item;
    // Section 5: an out-of-date row leaves the batch buttons.
    if (!c || at.markers.includes("stale") || at.state === "judging") continue;
    if (c === "fix") {
      if (rowNext(at, { kind: "apply" })) out.apply.push(r.thread);
      else if (rowNext(at, { kind: "edits" })) out.propose.push(r.thread);
      else if (rowNext(at, { kind: "fix" })) {
        // Fix on a refused verdict is "Fix anyway" for all such rows in one run (section 3, Overrides).
        out.propose.push(r.thread);
        out.anyway = true;
      }
    } else if (!needsReason(r, c) && r.draft?.status === "new" && rowNext(at, { kind: "accept" })) out.accept.push(r.draft);
  }
  return out;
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
  busy: string | null;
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
    text: `A read-only run judges each comment${o.fix ? ", then proposes edits for the valid ones" : ""}. You pick what to do with each verdict. Nothing posts. Profile: ${o.profile.name}.`,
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
