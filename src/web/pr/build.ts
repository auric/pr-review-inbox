// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The words of a forge build status (docs/plans/ci-builds.md, Layer A, UI). Pure: tests/web/build.test.ts.
import type { BuildState, BuildStatus } from "../../shared/build";
import type { BuildDto } from "../../shared/dto";
import { plural } from "../../shared/outcome";

// "none": no build reported a status, so the UI shows nothing.
export const BUILD_WORD: Record<BuildState, string | null> = {
  failed: "Build failed",
  running: "Build running",
  passed: "Build passed",
  other: "Build result unknown",
  none: null,
};

// "1 failed, 2 running, 3 passed". Only the counts above 0. The stored list can hold fewer failed builds than the counts, so the text
// gives their number.
export function countsText(b: BuildDto): string {
  const c = b.counts;
  const parts: [number, string][] = [
    [c.failed, "failed"],
    [c.inProgress, "running"],
    [c.successful, "passed"],
    [c.cancelled, "cancelled"],
    [c.unknown, "unknown"],
  ];
  const cut = b.state === "failed" && b.builds ? c.failed - namedBuilds(b).length : 0;
  const text = parts
    .filter(([n]) => n > 0)
    .map(([n, w]) => `${n} ${w}`)
    .join(", ");
  return cut > 0 ? `${text}; ${plural(cut, "failed build")} not listed` : text;
}

// The statuses that the build line names: each failed one, else the first running one. Other states name the only status, so one name
// never stands for several builds.
export function namedBuilds(b: BuildDto): BuildStatus[] {
  const list = b.builds ?? [];
  if (b.state === "failed") return list.filter((s) => s.state === "FAILED");
  if (b.state === "running") return list.filter((s) => s.state === "INPROGRESS").slice(0, 1);
  return list.length === 1 ? list : [];
}

// "Build failed: app build, QA tests. 2 failed, 1 passed." A hint of a list row.
export function buildHint(b: BuildDto): string {
  const names = namedBuilds(b).map((s) => s.name);
  return `${BUILD_WORD[b.state] ?? "No build"}${names.length ? `: ${names.join(", ")}` : ""}. ${countsText(b)}.`;
}
