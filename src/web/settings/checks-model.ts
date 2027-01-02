// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Pure rules of the suggested checks (docs/plans/review-v2/suggested-checks.md sections 5, 6, and 8). No DOM access, so bun test runs them
// directly.
import {
  CHECK_MIN_PRS,
  type CheckCounts,
  type CheckSearchDto,
  type CheckSource,
  type RepoCheckDto,
  type RepoChecksDto,
} from "../../shared/dto";
import { plural } from "../../shared/outcome";
import { limitText } from "../review/model";

// spoken: the words for a screen reader, without the count of the read pull requests, so the progress does not talk all the time.
export type SearchLine = { text: string; spoken: string; failed: boolean };

// starting: the search holds a run slot, and the page did not read its state yet.
export function searchLine(search: CheckSearchDto | null, runner: string, starting = false): SearchLine | null {
  const line = (text: string, o: Partial<SearchLine> = {}): SearchLine => ({ text, spoken: text, failed: false, ...o });
  if (starting) return line("Reading the list of pull requests.");
  if (!search) return null;
  const n = search.counts;
  switch (search.state) {
    case "running":
      if (!n.toRead) return line("Reading the list of pull requests.");
      return n.read < n.toRead
        ? line(`Reading comments: ${n.read} of ${plural(n.toRead, "pull request")}.`, { spoken: "Reading comments." })
        : line(`${runner} looks for a point that came up twice.`);
    case "stopped":
      return line("You stopped the search.");
    case "failed":
      return line(
        search.errorKind === "usage_limit"
          ? `The search for checks failed. ${limitText(runner, search.error)}`
          : `The search for checks failed. ${search.error ?? "No reason was recorded."}`,
        { failed: true },
      );
    default:
      return line(doneText(n, runner));
  }
}

function doneText(n: CheckSearchDto["counts"], runner: string): string {
  const unread = n.unread ? ` The app could not read ${plural(n.unread, "pull request")}.` : "";
  if (!n.toRead) return "No pull request merged in the last 180 days.";
  const left = (more: string) => `The app left out ${n.left}${more}. The run log says why.`;
  if (n.found) return `The search found ${plural(n.found, "suggestion")}.${n.left ? ` ${left(" more")}` : ""}${unread}`;
  if (n.prs < CHECK_MIN_PRS) {
    const led = n.threads
      ? `${plural(n.threads, "comment")} in ${plural(n.prs, "pull request")} led to a change`
      : "no comment led to a change";
    const covered = n.covered ? ` ${runner} had shown the point of ${n.covered} more already.` : "";
    return `Not enough comments yet: ${led}. A check needs the same point in two.${covered}${unread}`;
  }
  return `No suggestion. ${n.left ? left(` of ${runner}'s proposals`) : "No point came up in two pull requests."}${unread}`;
}

export function sourcesText(sources: readonly CheckSource[], runner: string): string {
  const missed = sources.filter((s) => s.state === "missed").length;
  const unknown = sources.length - missed;
  const parts = [`${plural(sources.length, "comment")} in ${plural(new Set(sources.map((s) => s.pr)).size, "pull request")}.`];
  if (missed) parts.push(`${runner} missed ${missed === sources.length ? "the point each time" : `${missed} of them`}.`);
  // A review can also have read another version of the file, so the text does not say that there was no review.
  if (unknown)
    parts.push(`Not known ${missed ? `for ${unknown}` : `if ${runner} missed the point`}: this app has no finished review that shows it.`);
  return parts.join(" ");
}

const WEAK_REVIEWS = 20;
// The line of a kept check, and the second line when the check brought nothing so far.
export function countsText(c: CheckCounts, now: number): { line: string; weak: string | null } {
  const year = new Date(c.since).getFullYear() === new Date(now).getFullYear() ? undefined : ("numeric" as const);
  const since = new Date(c.since).toLocaleDateString(undefined, { day: "numeric", month: "long", year });
  const found = c.found ? `${plural(c.found, "finding")}, ${c.posted} posted, ${c.discarded} discarded` : "no finding";
  const weak =
    c.found === 0
      ? c.reviews >= WEAK_REVIEWS
        ? `No finding in ${c.reviews} reviews.`
        : null
      : c.discarded === c.found
        ? c.found === 1
          ? "You did not post its finding."
          : `You posted none of its ${c.found} findings.`
        : null;
  return { line: `In ${plural(c.reviews, "review")} since ${since}: ${found}.`, weak };
}

// ---------- The lists and the open edits ----------
export type Group = "proposed" | "kept" | "dismissed";
export const GROUPS: readonly Group[] = ["proposed", "kept", "dismissed"];
// check: the check as it was at the click on Edit. at: its place in the list.
export type Edit = { check: RepoCheckDto; group: Group; at: number; text: string };
// gone: no list of the server holds the check, so the server takes no text for it.
export type Row = { check: RepoCheckDto; gone: boolean };

// An open edit keeps its check in its place, whatever the new lists say. So no search end and no other tab can take the text of the user.
export function checkRows(dto: RepoChecksDto, edits: readonly Edit[]): Record<Group, Row[]> {
  const known = new Map(GROUPS.flatMap((g) => dto[g].map((c) => [c.id, c] as const)));
  const rows = (group: Group): Row[] => {
    const out = dto[group]
      .filter((c) => !edits.some((e) => e.check.id === c.id && e.group !== group))
      .map((check) => ({ check, gone: false }));
    for (const e of edits)
      if (e.group === group && !out.some((r) => r.check.id === e.check.id)) {
        const now = known.get(e.check.id);
        out.splice(Math.min(e.at, out.length), 0, { check: now ?? e.check, gone: !now });
      }
    return out;
  };
  return { proposed: rows("proposed"), kept: rows("kept"), dismissed: rows("dismissed") };
}

// The card that takes the focus after a card left its list: the next one of the list, else the one before it. null: the list is empty.
export function nextCard(before: readonly number[], left: number, now: readonly number[]): number | null {
  const at = before.indexOf(left);
  const here = (ids: readonly number[]) => ids.find((id) => id !== left && now.includes(id));
  return here(before.slice(at + 1)) ?? here(before.slice(0, Math.max(0, at)).reverse()) ?? null;
}

// The text is one line, because the server refuses a line break.
export const oneLine = (text: string) => text.replace(/[\t\r\n\u2028\u2029]+/g, " ");
