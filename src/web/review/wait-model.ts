// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Pure rules of the starts that wait (docs/plans/review-v2/wait-for-slot.md section 7): the lines, the notes of the start buttons, and
// the text of a box whose start waits. No DOM access, so bun test runs them directly.
import { isQuestion, type RepoRef, type ReviewQueueDto, type RunKind, type RunSlotsDto, sharesPr } from "../../shared/dto";
import { sameRepo } from "../../shared/noted-pr";
import { plural } from "../../shared/outcome";
import { busyText, fullText, runPlace } from "../ask/model";
import { RUN_TEXT, type SlotBusy } from "./model";

// judge: Judge comments, a run of the kind reply. output: the build output that the user pasted. run: this run started without the points
// that why names.
type More = { judge?: true; output?: string };
export type Waiting = ReviewQueueDto["waiting"][number] & More;
type Left = ReviewQueueDto["left"][number] & More & { run?: number };

const OWN: Partial<Record<RunKind, string>> = { fix: "fix", discuss: "message" };
const noun = (kind: RunKind, judge?: boolean) => (judge ? "judge run" : (OWN[kind] ?? RUN_TEXT[kind].cancelled.replace(/^the /, "")));
const many = (kind: RunKind, judge?: boolean) => kind === "reply" && !judge;
const s = (kind: RunKind, judge?: boolean) => (many(kind, judge) ? "" : "s");
// The end of the run that holds the PR: "the review ends".
const ends = (kind: RunKind) => `${RUN_TEXT[kind].cancelled} end${s(kind)}`;

const samePool = (a: RunKind, b: RunKind) => isQuestion(a) === isQuestion(b);
const poolOf = (slots: RunSlotsDto, kind: RunKind) => (isQuestion(kind) ? slots.questions : slots);
const poolFull = (slots: RunSlotsDto, kind: RunKind) => poolOf(slots, kind).running.length >= poolOf(slots, kind).limit;

// The entries that can start before a new start of this kind on this PR: those of the same full slots, and those that need the same PR.
export const othersWaiting = (slots: RunSlotsDto | undefined, pr: number | null, kind: RunKind): number =>
  slots?.queue?.waiting.filter((x) => (samePool(x.kind, kind) && poolFull(slots, kind)) || (x.pr === pr && !sharesPr(kind, x.kind)))
    .length ?? 0;

// The entries of the same slots, so a question does not count the reviews before it.
export function poolPlace(q: ReviewQueueDto, w: Waiting): { place: number; of: number } {
  const pool = q.waiting.filter((x) => samePool(x.kind, w.kind));
  return { place: pool.findIndex((x) => x.id === w.id) + 1, of: pool.length };
}

// One line of the page for one start. short: the state at the box or the button of the start, while the note of the PR has the text. spoken: the words for a screen reader, without the place, so a new place gives no announcement.
// ended: the words after Cancel. said: the text that the user typed.
export type WaitLine = {
  id: number;
  kind: RunKind;
  state: "waits" | "left";
  text: string;
  short: string;
  spoken: string;
  ended: string;
  said: string | null;
};

const said = (l: { text?: string; output?: string }) => [l.text, l.output].filter(Boolean).join("\n\n") || null;

export function waitLine(slots: RunSlotsDto, w: Waiting, runner: string): WaitLine {
  const q = slots.queue ?? { waiting: [], left: [] };
  const name = noun(w.kind, w.judge);
  const end = s(w.kind, w.judge);
  const lead = `The ${name} wait${end}`;
  const it = many(w.kind, w.judge) ? "They start" : "It starts";
  // An older start on the same PR goes first.
  const before = q.waiting.slice(
    0,
    Math.max(
      0,
      q.waiting.findIndex((x) => x.id === w.id),
    ),
  );
  const first = before.findLast((x) => x.pr === w.pr && !sharesPr(w.kind, x.kind)) as Waiting | undefined;
  const line = {
    id: w.id,
    kind: w.kind,
    state: "waits" as const,
    short: `${lead}.`,
    ended: `The ${name} no longer wait${end}.`,
    said: said(w),
  };
  const { place, of } = poolPlace(q, w);
  const question = isQuestion(w.kind);
  const limit = fullText(runner, poolOf(slots, w.kind).limit, w.kind);
  if (first || w.holds) {
    const after = [w.holds && RUN_TEXT[w.holds].cancelled, first && `the ${noun(first.kind, first.judge)}`].filter(Boolean).join(" and ");
    const spoken = `${lead}. ${it} after ${after}.`;
    // An older start of another PR takes the slot that the end of the run frees.
    if (poolFull(slots, w.kind) && before.some((x) => x.pr !== w.pr && samePool(x.kind, w.kind)))
      return { ...line, text: `${lead}, place ${place} of ${of}. ${it} after ${after}. ${limit}`, spoken };
    return { ...line, text: first || !w.holds ? spoken : `${lead}. ${it} when ${ends(w.holds)}.`, spoken };
  }
  return {
    ...line,
    text: `${lead}, place ${place} of ${of}. ${it} when a ${question ? "question" : "run"} ends. ${limit}`,
    spoken: `${lead} for a free ${question ? "question" : "run"} slot.`,
  };
}

function leftLine(l: Left): WaitLine {
  const name = noun(l.kind, l.judge);
  const text = l.run === undefined ? `The ${name} did not start: ${l.why}` : `The ${name} started, but not for each point: ${l.why}`;
  const short = `The ${name} ${l.run === undefined ? "did not start" : "started, but not for each point"}. The reason stands at the top.`;
  return { id: l.id, kind: l.kind, state: "left", text, short, spoken: text, ended: "", said: said(l) };
}

// The lines of one PR, or of the searches for checks of one repository: the starts that wait, in start order, then the starts that did not
// start.
export function waitLines(slots: RunSlotsDto | undefined, of: number | RepoRef, runner: string): WaitLine[] {
  const q = slots?.queue;
  if (!q) return [];
  const mine = (l: Waiting | Left) => (typeof of === "number" ? l.pr === of : !!l.repo && sameRepo(l.repo, of));
  return [...q.waiting.filter(mine).map((w) => waitLine(slots, w, runner)), ...q.left.filter(mine).map((l) => leftLine(l))];
}

// The note of a start button while its start would wait. The button stays on. others: othersWaiting. The place comes with the click, because
// the starts of "Review all waiting" stay behind a click, and the list does not mark them.
export function startsText(
  runner: string,
  b: SlotBusy,
  o: { kind: RunKind; judge?: boolean; others?: number; where: (pr: number | null, task?: string) => string },
): string {
  const own = `Your ${noun(o.kind, o.judge)} start${s(o.kind, o.judge)}`;
  const more = o.others ? ` ${plural(o.others, "other start")} ${o.others === 1 ? "waits" : "wait"} too.` : "";
  return b.kind === "pr"
    ? `${busyText(runner, b.run.kind, runPlace(b.run, o.where))} ${own} ${more ? `after ${RUN_TEXT[b.run.kind].cancelled}` : `when ${ends(b.run.kind)}`}.${more}`
    : `${fullText(runner, b.limit, o.kind)} ${own} when a ${isQuestion(o.kind) ? "question" : "run"} ends.${more}`;
}

// A second run of these kinds on one PR cannot start, and a session run never waits (section 3).
export const startOff = (b: SlotBusy, kind: RunKind) =>
  kind === "session" || (b.kind === "pr" && b.run.kind === kind && (kind === "review" || kind === "explain" || kind === "describe"));

// ---------- The text of a box whose start waits ----------
// The text of a click that waits, with the time of the click on the server. id: the entry in the list. targets: the points of a message about
// fixes, by cardKey (fix/model.ts).
export type Sent = { at: number; text: string; id?: number; targets?: string[] };
export type BoxFacts = {
  // The start of this box that waits now.
  wait: (Pick<Waiting, "at" | "text"> & { id?: number }) | undefined;
  // The runs of this box, with their start on the server. The caller leaves out the runs of the other boxes: two boxes can hold the same text.
  runs: readonly { at: number; text: string | null | undefined }[];
};

// text: the box. sent: the record of the click, or null. held: the box shows the text that waits, so it is read-only.
// Only a run with the same text and a later start clears the box. The lists refetch apart, so a run wins over an old entry. Without a run,
// the text stays: the start did not start, the user cancelled it, or the service restarted.
export function settleBox(text: string, sent: Sent | null, f: BoxFacts): { text: string; sent: Sent | null; held: boolean } {
  const ran = (x: Sent) => f.runs.some((r) => r.at >= x.at && r.text?.trim() === x.text);
  const w = f.wait?.text === undefined ? null : { at: f.wait.at, text: f.wait.text.trim(), id: f.wait.id };
  if (w && !ran(w)) {
    // Another page of the user can hold a text of its own. That text stays, and it can change.
    const own = !!text.trim() && text.trim() !== w.text;
    return { text: own ? text : text.trim() ? text : w.text, sent: w, held: !own };
  }
  const at = sent ?? w;
  if (!at) return { text, sent: null, held: false };
  if (ran(at)) return { text: sent && text.trim() === at.text ? "" : text, sent: null, held: false };
  // The box holds a newer text, so the old one does not come back after it.
  if (text.trim() && text.trim() !== at.text) return { text, sent: null, held: false };
  return { text: text.trim() ? text : at.text, sent: at, held: false };
}
