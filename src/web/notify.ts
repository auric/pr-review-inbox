// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Notification claim flow (plan G7). The server claim gives each event to one tab only.
import { useEffect, useRef } from "react";
import type { Claimed, ClaimedEvent, ClaimedRun, ClaimedTaskEvent } from "../shared/dto";
import { plural } from "../shared/outcome";
import { liveEvents } from "./live";
import { opensFindings } from "./review/model";
import { prKey } from "./shell/model";

// pr null: a digest, or a task note with task set. A digest click opens Needs you, a task note click opens its task.
// review: each event of the note is a finished review, so a click opens the findings. judge: each event is the end of a Judge comments
// chain, so a click opens the panel.
export type Note = { title: string; body: string; tag: string; pr: number | null; task?: number; review?: true; judge?: true };

type CountKind = Exclude<ClaimedEvent["kind"], RunKind>;
type RunKind = "run_finished" | "run_failed";
const isRun = (k: ClaimedEvent["kind"]): k is RunKind => k === "run_finished" || k === "run_failed";

const KIND_TEXT: Record<CountKind, (n: number) => string> = {
  comment_new: (n) => plural(n, "new comment"),
  commits_pushed: () => "new commits",
  reviewer_added: () => "review requested",
  draft_stale: (n) => `${plural(n, "reply draft")} out of date`,
  build_failed: () => "build failed",
  build_passed: () => "build passed",
};

const REASON_MAX = 80;
const reason = (text: string) => {
  const line = text.trim().split(/\r?\n/)[0] ?? "";
  return line.length > REASON_MAX ? `${line.slice(0, REASON_MAX - 1)}…` : line;
};

// docs/plans/judge-panel.md WP5: what the end of a Judge comments chain leaves for the user.
function judgeText(r: ClaimedRun, why: string): string {
  if (r.status === "failed") return `judging failed${why}`;
  const { fixes, decide } = r.judge ?? { fixes: 0, decide: 0 };
  return [
    "comments judged",
    fixes && `${plural(fixes, "fix is", "fixes are")} ready`,
    decide && `${plural(decide, "needs", "need")} your decision`,
    r.status === "incomplete" && `stopped early${why}`,
  ]
    .filter(Boolean)
    .join(", ");
}

// The other run kinds: what a run made, and its name in a failure.
const MADE: Record<Exclude<ClaimedRun["kind"], "review" | "judge">, { name: string; ready: (n: number) => string }> = {
  explain: { name: "explanation", ready: () => "explanation ready" },
  reply: { name: "reply drafts", ready: (n) => (n ? `${plural(n, "reply draft")} ready` : "no reply needed") },
  fix: { name: "fix", ready: (n) => (n ? `${plural(n, "fix", "fixes")} ready` : "no fix proposed") },
  ask: { name: "answer", ready: () => "answer ready" },
  discuss: { name: "answer in your talk", ready: () => "answer in your talk ready" },
  describe: { name: "description", ready: () => "description ready" },
};

// The result of one run in plain words. A run row that is gone gives a short text.
export function runText(e: ClaimedEvent): string {
  const r = e.run;
  if (!r) return e.kind === "run_finished" ? "run done" : "run failed";
  const why = r.error ? ` (${reason(r.error)})` : "";
  if (r.kind === "judge") return judgeText(r, why);
  if (r.kind !== "review") {
    const { name, ready } = MADE[r.kind];
    if (r.status === "completed") return ready(r.made ?? 0);
    if (r.status === "incomplete") return r.made ? `${ready(r.made)}, stopped early${why}` : `${name} incomplete${why}`;
    return `${name} failed${why}`;
  }
  const name = r.rereview ? "re-review" : "review";
  const found = r.findings ? plural(r.findings, "finding") : "no findings";
  if (r.status === "completed") return `${name} done, ${found}`;
  if (r.status === "incomplete") return `${name} incomplete, ${found}${why}`;
  return `${name} failed${why}`;
}

const taskNote = (e: ClaimedTaskEvent): Note => ({
  title: `${e.key}: ${e.title}`,
  body: e.text,
  // One tag per event: a tag of the task would let two events of one claim replace each other.
  tag: `task-${e.task}-${e.id}`,
  pr: null,
  task: e.task,
});

// The first claim of a tab, or a batch with a digest event, gives one digest. Otherwise one note per PR and one per task event.
export function planNotes(claimed: Claimed[], first: boolean): Note[] {
  if (!claimed.length) return [];
  const events = claimed.filter((e): e is ClaimedEvent => !("task" in e));
  const tasks = claimed.filter((e): e is ClaimedTaskEvent => "task" in e);
  const byPr = new Map<number, ClaimedEvent[]>();
  for (const e of events) byPr.set(e.pr, [...(byPr.get(e.pr) ?? []), e]);
  if (first || events.some((e) => e.digest)) {
    // A task can have several events, such as two parts that got ready.
    const waiting = new Set(tasks.map((e) => e.task)).size;
    const parts = [
      ...(events.length ? [`${plural(events.length, "update")} in ${plural(byPr.size, "pull request")}`] : []),
      ...(waiting ? [`${plural(waiting, "task")} ${waiting === 1 ? "needs" : "need"} you`] : []),
    ];
    return [{ title: "PR Review Inbox", body: parts.join(", "), tag: "digest", pr: null }];
  }
  const prNotes = [...byPr].map(([pr, list]): Note => {
    const head = list[0] as ClaimedEvent;
    const counts = new Map<CountKind, number>();
    const runs: string[] = [];
    for (const e of list)
      if (isRun(e.kind)) runs.push(runText(e));
      else counts.set(e.kind, (counts.get(e.kind) ?? 0) + 1);
    const body = [...runs, ...[...counts].map(([kind, n]) => KIND_TEXT[kind](n))].join(", ");
    const review = list.every((e) => opensFindings(e.run)) && { review: true as const };
    const judge = list.every((e) => e.run?.kind === "judge") && { judge: true as const };
    return { title: head.title ?? prKey(head), body: `${prKey(head)}: ${body}`, tag: prKey(head), pr, ...review, ...judge };
  });
  return [...prNotes, ...tasks.map(taskNote)];
}

export const notifyPermission = (): NotificationPermission | "unsupported" =>
  typeof Notification === "undefined" ? "unsupported" : Notification.permission;

// docs/plans/ux-audit-2026-12-22.md finding 14: a run that works for this time is long, so the app offers notifications once.
export const OFFER_AFTER_MS = 60_000;
export const OFFER_KEY = "rl:notify-offer";

export function offerAnswered(): boolean {
  try {
    return localStorage.getItem(OFFER_KEY) !== null;
  } catch {
    return false;
  }
}

export function answerOffer() {
  try {
    localStorage.setItem(OFFER_KEY, "answered");
  } catch {}
}

// The time until the offer shows, or null for no offer. oldest: the start of the oldest running run.
export function offerIn(
  o: { enabled: boolean; permission: ReturnType<typeof notifyPermission>; answered: boolean; oldest: number | null },
  now: number,
): number | null {
  if (o.enabled || o.answered || o.oldest === null || o.permission === "denied" || o.permission === "unsupported") return null;
  return Math.max(0, o.oldest + OFFER_AFTER_MS - now);
}

// A visible page on a second screen has no focus while the user works elsewhere. The focus in an iframe of the page counts.
export const watching = (d: Pick<Document, "visibilityState" | "hasFocus">) => d.visibilityState === "visible" && d.hasFocus();

// Another tab can claim the event, so the tab that the user looks at holds a shared Web Lock for the PR that it shows.
const WATCH = "rl-watch-";

export function useWatched(pr: number | null) {
  useEffect(() => {
    if (pr === null || !navigator.locks) return;
    let release: (() => void) | null = null;
    const sync = () => {
      const on = watching(document);
      if (on === !!release) return;
      release?.();
      release = null;
      if (!on) return;
      const held = new Promise<void>((done) => {
        release = done;
      });
      navigator.locks.request(WATCH + pr, { mode: "shared" }, () => held).catch(() => {});
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    addEventListener("focus", sync);
    addEventListener("blur", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      removeEventListener("focus", sync);
      removeEventListener("blur", sync);
      release?.();
    };
  }, [pr]);
}

async function watchedPrs(): Promise<Set<number>> {
  const held = (await navigator.locks?.query().catch(() => null))?.held ?? [];
  return new Set(held.flatMap((l) => (l.name?.startsWith(WATCH) ? [Number(l.name.slice(WATCH.length))] : [])));
}

// The user sees the end of a run on the page of its PR, so that event gives no note.
export const unwatched = (claimed: Claimed[], watched: ReadonlySet<number>): Claimed[] =>
  claimed.filter((e) => "task" in e || !isRun(e.kind) || !watched.has(e.pr));

// Claims once on load and on each `events` message, also with notifications off, so no backlog floods later.
// ready: the settings are loaded and hold a base URL. An unconfigured server refuses the claim, and the next claim would count as the first.
export function useClaims(claim: () => Promise<Claimed[]>, ready: boolean, enabled: boolean, onOpen: (note: Note) => void) {
  const latest = useRef({ claim, enabled, onOpen });
  latest.current = { claim, enabled, onOpen };
  const first = useRef(true);
  useEffect(() => {
    if (!ready) return;
    const run = async () => {
      let events: Claimed[];
      try {
        events = unwatched(await latest.current.claim(), await watchedPrs());
      } catch {
        return;
      }
      const notes = planNotes(events, first.current);
      first.current = false;
      if (!latest.current.enabled || notifyPermission() !== "granted") return;
      for (const note of notes) {
        const n = new Notification(note.title, { body: note.body, tag: note.tag });
        n.onclick = () => {
          window.focus();
          latest.current.onOpen(note);
          n.close();
        };
      }
    };
    void run();
    liveEvents.addEventListener("events", run);
    return () => liveEvents.removeEventListener("events", run);
  }, [ready]);
}
