// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/linked-repos.md section 8: the pull requests of a linked repository that the kept notes of a PR name in "Waits for
// PR". The run and the PR header share this order, so both name the same pull request.
import type { NoteRef } from "./dto";
import { foldCase } from "./me";

type Repo = { project: string; repo: string };
// The forge ignores case in project keys and repository slugs.
export const sameRepo = (a: Repo, b: Repo) => foldCase(a.project) === foldCase(b.project) && foldCase(a.repo) === foldCase(b.repo);

// The newest note first, one entry per pull request. notes: kept notes only.
export function notedRefs<R extends Pick<NoteRef, "project" | "repo" | "prId">>(
  notes: readonly { id: number; createdAt: number; ref: R | null }[],
  repo: Repo,
): R[] {
  const out = new Map<number, R>();
  for (const n of [...notes].sort((a, b) => b.createdAt - a.createdAt || b.id - a.id))
    if (n.ref && sameRepo(n.ref, repo) && !out.has(n.ref.prId)) out.set(n.ref.prId, n.ref);
  return [...out.values()];
}
