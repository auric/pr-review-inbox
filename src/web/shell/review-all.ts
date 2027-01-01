// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Pure rules of the line above the list and of the confirm "Review pull requests" (docs/plans/review-v2/review-queue.md sections 5 and 6).
import type { ProfileDto, PrRow, ReviewQueueDto, RunDto, RunSlotsDto } from "../../shared/dto";
import { plural } from "../../shared/outcome";
import { tokenTotal } from "../review/model";
import { poolPlace } from "../review/wait-model";
import { prKey } from "./model";

// The limit of the server (dto.ts reviewQueueInput).
export const MAX_PICKS = 50;

export type Pick = { pr: PrRow; rereview: boolean; note: string; ticked: boolean };
export type Picks = { others: Pick[]; own: Pick[] };

// The list holds the starts of each kind. This line and the badge name only the reviews (docs/plans/review-v2/wait-for-slot.md section 7).
const reviews = <T extends { kind: string; pr: number | null }>(l: T[] | undefined) =>
  l?.filter((x): x is T & { pr: number } => x.kind === "review" && x.pr !== null) ?? [];

const reviewingPrs = (s: RunSlotsDto | undefined) => s?.running.flatMap((r) => (r.kind === "review" && r.pr !== null ? [r.pr] : [])) ?? [];

// The PRs of the confirm in inbox order, with the default ticks (D14, D15). dismissed: the user dismissed the hint of that own PR.
// The first 50 ticks stay, because the server takes no more.
export function reviewPicks(prs: PrRow[], slots: RunSlotsDto | undefined, dismissed: (pr: number) => boolean): Picks {
  const out: Picks = { others: [], own: [] };
  // The slots refetch before the PR list does.
  const skip = new Set([...reviewingPrs(slots), ...reviews(slots?.queue?.waiting).map((w) => w.pr)]);
  for (const pr of prs) {
    const t = pr.toReview;
    if (!t || skip.has(pr.id)) continue;
    const own = pr.role === "AUTHOR";
    const off = own && t.taskReviewed ? "Its task reviewed this commit" : own && dismissed(pr.id) ? "You dismissed the hint" : null;
    const rereview = t.kind === "rereview";
    (own ? out.own : out.others).push({ pr, rereview, note: off ?? (rereview ? "New commits" : "First review"), ticked: off === null });
  }
  let n = 0;
  for (const p of [...out.others, ...out.own]) p.ticked &&= ++n <= MAX_PICKS;
  return out;
}

// T1. null: the confirm would tick nothing, so the line hides.
export function offerText(p: Picks): string | null {
  const n = p.others.filter((x) => x.ticked).length;
  const own = p.own.filter((x) => x.ticked).length;
  const has = own === 1 ? "has" : "have";
  const text = [
    n && `${plural(n, "pull request")} ${n === 1 ? "waits" : "wait"} for your review.`,
    own && `${n ? `${own} of yours` : `${own} of your pull requests`} ${has} no review of the newest commit.`,
  ];
  return text.filter(Boolean).join(" ") || null;
}

// T2. null: no review waits.
export function waitText(s: RunSlotsDto | undefined): string | null {
  const wait = reviews(s?.queue?.waiting).length;
  if (!wait) return null;
  const run = reviewingPrs(s).length;
  return run
    ? `${plural(run, "review")} ${run === 1 ? "runs" : "run"}, ${wait} ${wait === 1 ? "waits" : "wait"}.`
    : `${plural(wait, "review")} ${wait === 1 ? "waits" : "wait"}.`;
}

// T3: one line per reason. A PR that the list no longer holds has no name.
export function leftLines(q: ReviewQueueDto | undefined, prs: PrRow[]): string[] {
  const by = new Map<string, number[]>();
  for (const { pr, why } of reviews(q?.left)) by.set(why, [...(by.get(why) ?? []), pr]);
  return [...by].map(([why, ids]) => {
    const one = ids.length === 1 ? prs.find((p) => p.id === ids[0]) : undefined;
    return `${one ? prKey(one) : plural(ids.length, "review")} did not start: ${why}`;
  });
}

// T14: the badge of each row, with the same place as the line of the PR page.
export function rowMarks(s: RunSlotsDto | undefined): ReadonlyMap<number, string> {
  const q = s?.queue;
  return new Map([
    ...reviews(q?.waiting).map((w) => {
      const { place, of } = poolPlace(q as ReviewQueueDto, w);
      return [w.pr, `Waits ${place} of ${of}`] as const;
    }),
    ...reviewingPrs(s).map((pr) => [pr, "Reviewing"] as const),
  ]);
}

// The reviews of the list that run at the same time (D4).
export const atOnce = (limit: number) => Math.max(1, limit - 1);

// T4 and T5. A review that the user starts directly does not count for the free slot, so the text says so.
export const confirmText = (runner: string, forge: string, limit: number) =>
  `${
    limit > 1
      ? `${runner} reviews them from top to bottom, ${limit > 2 ? `at most ${atOnce(limit)} at a time` : "one at a time"}. They leave one run slot free for your fixes. Questions have their own slots. A review that you start yourself can take that slot.`
      : `${runner} reviews them one after the other. Runs at once is 1, so a fix that you start waits for the running review, then it goes before the others. Cancel all ends the wait of the reviews that did not start.`
  } Nothing posts to ${forge}.`;

const median = (ns: number[]) => {
  const s = [...ns].sort((a, b) => a - b);
  const i = s.length >> 1;
  return s.length % 2 ? (s[i] as number) : ((s[i - 1] as number) + (s[i] as number)) / 2;
};
const tokens = (n: number) =>
  n >= 9.95e6 ? `${Math.round(n / 1e6)}M` : n >= 999_500 ? `${Number((n / 1e6).toFixed(1))}M` : `${Math.max(1, Math.round(n / 1000))}k`;
const minutes = (ms: number) => plural(Math.max(1, Math.round(ms / 60_000)), "minute");

// T8. runs: GET /api/runs, the 50 newest runs. n: the ticked PRs.
export function usageText(runs: RunDto[], profile: string, n: number, limit: number): string {
  const past = runs.flatMap((r) => {
    const used = tokenTotal(r.usage);
    const ended = r.status === "completed" || r.status === "incomplete";
    return r.kind === "review" && r.profile === profile && ended && used !== null && r.finishedAt !== null
      ? [{ used, ms: r.finishedAt - r.startedAt }]
      : [];
  });
  if (!past.length) return "No review with this profile in your last 50 runs, so there is no estimate.";
  const used = median(past.map((r) => r.used));
  const ms = median(past.map((r) => r.ms));
  const last =
    past.length === 1
      ? `Your last review with this profile used about ${tokens(used)} tokens and ${minutes(ms)}.`
      : `Your last ${past.length} reviews with this profile used about ${tokens(used)} tokens and ${minutes(ms)} each.`;
  return n ? `Rough usage: about ${tokens(used * n)} tokens and ${minutes(Math.ceil(n / atOnce(limit)) * ms)}. ${last}` : last;
}

// The first pick of the confirm: the last used profile, never an Explain profile. undefined: no review profile exists.
export const firstProfile = (profiles: ProfileDto[], last: string | null) =>
  profiles.find((p) => p.id === last && !p.explain) ?? profiles.find((p) => !p.explain);

// T10. kinds: the starts that waited when the service stopped.
export const goneText = (kinds: string[]) => {
  const n = kinds.length;
  return n
    ? ` ${plural(n, kinds.every((k) => k === "review") ? "waiting review" : "waiting run")} ${n === 1 ? "is gone. Start it again." : "are gone. Start them again."}`
    : "";
};
