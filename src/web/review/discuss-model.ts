// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Pure rules of a talk about a finding, a question, or the verdict of a reply draft (docs/plans/review-v2/spec.md sections 2.1 and 2.20,
// verdict-talk.md). No DOM access, so bun test runs them directly.
import {
  DISCUSS_CHANGED,
  DISCUSS_CHANGED_QUESTION,
  DISCUSS_OVERTAKEN,
  type DiscussTurnDto,
  PLAN_MISSING,
  type PostDto,
  type ReviewItemDto,
  type RunConflict,
  type RunDto,
  type RunKind,
} from "../../shared/dto";
import { replyVerdict, VERDICT } from "../../shared/outcome";
import { type DiscussVerdict, type FindingPayload, MAX_DISCUSS_MESSAGES, type QuestionPayload } from "../../shared/review";
import { fullText } from "../ask/model";
import { type DiffLine, wordDiff } from "../lib/textdiff";
import { KIND_LABEL, plural, RUN_TEXT, replyOf, SEVERITY } from "./model";

type Kind = ReviewItemDto["kind"];
// The word for the item of a talk. A talk about a reply draft is about its verdict.
export const SUBJECT: Record<Kind, string> = { finding: "finding", question: "question", reply: "verdict" };

// The ID part of a talk in the page and in the storage. A talk about a verdict belongs to the thread, because a used verdict is a new item.
// The PR is a part of the identity of a thread (BRIEF.md, Comment identity), and the Task view shows several PRs.
export const threadTalk = (pr: number, thread: number) => `t${pr}-${thread}`;
export const talkName = (pr: number, it: ReviewItemDto) => (it.kind === "reply" ? threadTalk(pr, replyOf(it).thread) : String(it.id));

// The chip of an answer. The words carry the state, so the icon only repeats it. A talk about a verdict withdraws nothing, and
// its new verdict waits for the click of the user.
export function verdictChip(v: DiscussVerdict, runner: string, kind: Kind = "finding"): string {
  if (kind === "reply") return v === "revised" ? `${runner} proposes a change` : `${runner} keeps this verdict`;
  if (kind === "question") {
    if (v === "upheld") return `${runner} keeps this question`;
    return v === "revised" ? `${runner} reworded this question` : `${runner} withdrew this question`;
  }
  if (v === "upheld") return `${runner} keeps this point`;
  return v === "revised" ? `${runner} changed this point` : `${runner} withdrew this point`;
}

// answered: chip null when the run ended without a valid result.
export type TurnView =
  | { kind: "running"; startedAt: number }
  | { kind: "answered"; chip: string | null; answer: string | null; reason: string | null }
  | { kind: "failed"; text: string }
  | { kind: "cancelled" };

export function turnView(t: DiscussTurnDto, runner: string, kind: Kind = "finding"): TurnView {
  switch (t.status) {
    case "running":
      return { kind: "running", startedAt: t.at };
    case "cancelled":
      return { kind: "cancelled" };
    case "failed":
      return { kind: "failed", text: `${RUN_TEXT.discuss.failed} ${t.error?.trim() || "No reason was recorded."}` };
    default:
      return { kind: "answered", chip: t.verdict ? verdictChip(t.verdict, runner, kind) : null, answer: t.answer, reason: t.reason };
  }
}

// The turns that offer Ask again: a failed or cancelled one, and one whose item changed during the run, so its answer applied nothing
// (spec.md section 2.21). A comment that you sent and a resolved thread take no new turn (verdict-talk.md section 4.1).
export const turnAgain = (t: DiscussTurnDto) =>
  t.status === "failed" ||
  t.status === "cancelled" ||
  (t.status !== "running" && t.changed && t.overtaken !== "sent" && t.overtaken !== "resolved");

// "Started 20 s ago." while the run works.
export function startedText(startedAt: number, now: number): string {
  const s = Math.max(0, Math.round((now - startedAt) / 1000));
  return s < 60 ? `Started ${s} s ago.` : `Started ${Math.floor(s / 60)} min ago.`;
}

// The messages that the talk still takes. Every turn counts, also a failed one (jobs.ts discuss counts each run).
export const talkLeft = (turns: readonly DiscussTurnDto[]) => Math.max(0, MAX_DISCUSS_MESSAGES - turns.length);

// spec.md section 2.1: the talk has a running turn. A second turn waits for its answer (section 6.26.1).
export const turnWaitsText = (runner: string) => `${runner} is still answering your last message. Send the next one when the answer comes.`;

// The line under the box. busy: the turn note, or the run-slot note (W1 or W2) of useSlots.
export function talkHint(turns: readonly DiscussTurnDto[], busy: string | null): string {
  if (busy) return busy;
  const left = talkLeft(turns);
  return `Ctrl+Enter asks. Esc closes the talk.${turns.length ? ` ${plural(left, "message")} left.` : ""}`;
}

// A refused start: a run works on this PR. where: "this pull request" or the PR key.
export const busyLine = (kind: RunKind, where: string) =>
  `Another run is working: ${KIND_LABEL[kind]} of ${where}. Ask again when it ends.`;

// docs/plans/review-v2/parallel-runs.md section 3.5, W4: the line of a 409. A full pool names the limit.
export const refusedLine = (runner: string, c: RunConflict, where: (pr: number | null) => string) =>
  c.full ? `${fullText(runner, c.full, c.running.kind)} Ask again when one ends.` : busyLine(c.running.kind, where(c.running.pr));

export const askedText = (runner: string) => `Asked. ${runner} is reading the code.`;

// What the run stored, in plain words. posted: the finding is posted. waiting: the revision that the card shows now. A talk
// about a verdict shows its proposal in the talk, so no line points to it.
export function outcomeLines(
  t: DiscussTurnDto,
  o: { posted: boolean; waiting: number | undefined; runner: string; kind?: Kind },
): string[] {
  const question = o.kind === "question";
  if (t.overtaken) return [DISCUSS_OVERTAKEN[t.overtaken]];
  if (t.changed) return [question ? DISCUSS_CHANGED_QUESTION : DISCUSS_CHANGED];
  if (o.kind === "reply") return t.planMissing ? [PLAN_MISSING] : [];
  if (t.applied.draft !== undefined) return [`${o.runner} drafted a reply in this thread. Nothing posts until you accept it.`];
  if (o.posted) return [];
  if (t.applied.revision !== undefined && t.applied.revision === o.waiting)
    return ["The new text waits on the card. Use it, or keep your text."];
  if (t.applied.discarded) return [`The ${question ? "question" : "finding"} moved to the discarded drafts. Restore brings it back.`];
  return [];
}

// The turn that a start adds before the next fetch.
export const pendingTurn = (run: RunDto, message: string): DiscussTurnDto => ({
  run: run.id,
  status: run.status,
  message,
  answer: null,
  verdict: null,
  reason: null,
  revision: null,
  at: run.startedAt,
  error: null,
  cites: [],
  notes: [],
  applied: {},
  changed: false,
});

// The posted items that a talk can start from, by thread. discuss.ts postedThread takes the newest confirmed post that holds the
// finding. An inline post holds exactly one finding (run-rows.ts SQL.posted). A general post groups many items, and each finding of it
// takes a talk (spec.md section 2.21). items: the item IDs of the post. shared: the comment holds other items too.
export type TalkThread = { items: number[]; run: number; shared: boolean };
export function talkThreads(posts: readonly PostDto[] | undefined): Map<number, TalkThread> {
  const out = new Map<number, TalkThread>();
  for (const p of posts ?? []) {
    const kind = p.destination.kind;
    if (p.state !== "confirmed" || p.remoteId === null || p.run === null || !p.items.length) continue;
    if (!(kind === "general" || (kind === "inline" && p.items.length === 1))) continue;
    const items = p.items.map((i) => i.id);
    const was = out.get(p.remoteId);
    if (!was || Math.max(...was.items) < Math.max(...items)) out.set(p.remoteId, { items, run: p.run, shared: kind === "general" });
  }
  return out;
}

// The new text of a changed finding against the current text. severity and title: null when they stay. A finding from before
// review v2 has no title, so its new title shows as added text. A question has why instead (spec.md section 2.20): null when it stays.
// severity of a reply draft: its verdict word. A new verdict comes with a new reply, so the old and the new reply show whole.
export function revisionParts(
  it: ReviewItemDto,
  rev: ReviewItemDto,
): { severity: DiffLine[] | null; title: DiffLine[] | null; body: DiffLine[]; why: DiffLine[] | null } {
  if (it.kind === "question") {
    const whyA = (it.payload as QuestionPayload).why.trim();
    const whyB = (rev.payload as QuestionPayload).why.trim();
    return {
      severity: null,
      title: null,
      body: wordDiff(it.body.trim(), rev.body.trim()),
      why: whyA === whyB ? null : wordDiff(whyA, whyB),
    };
  }
  if (it.kind === "reply") {
    const was = replyVerdict(replyOf(it));
    const now = replyVerdict(replyOf(rev));
    return {
      severity: was === now ? null : wordDiff(was ? VERDICT[was] : "", now ? VERDICT[now] : ""),
      title: null,
      body:
        was === now
          ? wordDiff(it.body.trim(), rev.body.trim())
          : [
              { kind: "del", text: it.body.trim() },
              { kind: "same", text: "\n" },
              { kind: "add", text: rev.body.trim() },
            ],
      why: null,
    };
  }
  const a = it.payload as FindingPayload;
  const b = rev.payload as FindingPayload;
  const titleA = a.title?.trim() ?? "";
  const titleB = b.title?.trim() ?? "";
  return {
    severity: a.severity === b.severity ? null : wordDiff(SEVERITY[a.severity], SEVERITY[b.severity]),
    title: titleA === titleB ? null : wordDiff(titleA, titleB),
    body: wordDiff(it.body.trim(), rev.body.trim()),
    why: null,
  };
}

const sentence = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

// spec.md sections 2.2 and 2.20: the withdrawn mark of a finding or a question. A restore keeps the mark and says so. null: no mark, or
// the user discarded the item again after the restore.
export function withdrawnNote(it: ReviewItemDto): string | null {
  const w = it.kind === "reply" ? undefined : it.payload.withdrawn;
  if (!w) return null;
  const lead = `Withdrawn after your talk: ${sentence(w.reason)}`;
  if (!w.restored) return it.status === "discarded" ? lead : null;
  return it.status === "discarded" ? null : `${lead} You restored it.`;
}
