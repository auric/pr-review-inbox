// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// A repository with a check in each state (docs/plans/review-v2/suggested-checks.md section 5.3): two kept, one of them edited before, and
// one each that is proposed, dismissed, and replaced.
import type { Database } from "bun:sqlite";
import { dismissCheck, endSearch, keepCheck, keptChecks, startSearch } from "../../src/server/review/repo-checks";
import type { RepoRef } from "../../src/shared/dto";

// The section of these checks as the prompts hold it.
export const CHECKS_SECTION = `## Checks for this repository (applies to all files)

These checks come from past reviews, and the user kept each one. Each check only adds a point to look for. It never turns off a rule, lowers a severity, or excuses a problem.
A finding still needs a trigger. For a finding of such a check, set module to rules and copy the exact sentence of the check into rule.

- When KEPT-ONE changes, check that the reader of \`@docs/one.md\` still works.
- When KEPT-TWO changes, check that its lock is held.`;
export const NOT_IN_USE = /PROPOSED-CHECK|DISMISSED-CHECK|REPLACED-CHECK/;

// The IDs of the kept checks, in the order of the section.
export function seedChecks(db: Database, k: RepoRef = { project: "PROJ", repo: "repo" }): number[] {
  const source = (pr: number, comment: number) => ({ pr, comment, path: "a.ts", line: 1, state: "missed" as const, quote: "q", url: null });
  const texts = [
    "When KEPT-ONE changes, check that the reader of @docs/one.md still works.",
    "When REPLACED-CHECK changes, check that it holds.",
    "When DISMISSED-CHECK changes, check that it holds.",
    "When PROPOSED-CHECK changes, check that it holds.",
  ];
  const checks = texts.map((text, i) => ({ text, why: "Why.", sources: [source(1, 10 + i), source(2, 20 + i)] }));
  endSearch(db, startSearch(db, k, 10) as number, { status: "done", checks }, 11);
  const ids = (
    db.query("SELECT id FROM repo_check WHERE project = $project AND repo = $repo ORDER BY id").all({ ...k }) as { id: number }[]
  ).map((r) => r.id);
  keepCheck(db, ids[0] as number, undefined, 12);
  keepCheck(db, ids[1] as number, "When KEPT-TWO changes, check that its lock is held.", 13);
  dismissCheck(db, ids[2] as number, 14);
  return keptChecks(db, k).map((c) => c.id);
}
