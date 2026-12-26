// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The build status rules of the sync (docs/plans/ci-builds.md, Layer A).
import { type BuildCounts, type BuildStatus, buildState } from "../../shared/build";
import type { NewEvent } from "./reconcile";

// The statuses that pr_build keeps of one page.
const MAX_BUILDS = 10;
const RANK: Record<string, number> = { FAILED: 0, INPROGRESS: 1 };

export type StoredBuild = { head: string; stats_json: string; builds_json: string | null };

const KEYS = ["successful", "inProgress", "failed", "cancelled", "unknown"] as const;

// The status list is read again when the head or a count changed. The sync also reads it while a build is red, because another build can
// fail with equal counts.
export function buildChanged(prev: StoredBuild | null, head: string, stats: BuildCounts): boolean {
  if (!prev || prev.head !== head) return true;
  const old = JSON.parse(prev.stats_json) as Partial<BuildCounts>;
  return KEYS.some((k) => old[k] !== stats[k]);
}

// Failed first, then in progress, then the others in server order.
export function keptBuilds(list: BuildStatus[]): BuildStatus[] {
  return list
    .map((b, i) => ({ b, i, r: RANK[b.state] ?? 2 }))
    .sort((x, y) => x.r - y.r || x.i - y.i)
    .slice(0, MAX_BUILDS)
    .map((x) => x.b);
}

// The key of each failed build of the list.
export const failedKeys = (list: BuildStatus[]) => list.filter((b) => b.state === "FAILED").map((b) => b.key ?? b.name);

// mine: the user is the PR author. first: the first build read of the PR, or the first sync after a follow. No event while a build runs.
// build_passed: one event per head. build_failed: one event per failed build and head. Its ref is the head and the keys of the new failed
// builds, one per line. failed: failedKeys, empty without a list. told: the build_failed refs of the head. A ref without keys stands for
// each failed build of the head.
export function buildEvents(
  stats: BuildCounts,
  head: string,
  o: { mine: boolean; first: boolean; failed: string[]; told: string[] },
): NewEvent[] {
  if (o.first || !o.mine || stats.inProgress > 0) return [];
  const state = buildState(stats);
  if (state === "failed") {
    const told = new Set(o.told.flatMap((ref) => ref.split("\n")));
    const fresh = o.failed.filter((k) => !told.has(k));
    if (o.told.includes(head) || (o.told.length > 0 && !fresh.length)) return [];
    return [{ kind: "build_failed", ref: [head, ...fresh].join("\n") }];
  }
  return state === "passed" ? [{ kind: "build_passed", ref: head }] : [];
}
