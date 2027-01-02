// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The comment threads of the merged PRs of a repository (docs/plans/review-v2/suggested-checks.md sections 2 and 3): which ones are
// usable, and whether a Claude review missed the point. It sends GET requests only, one at a time.
import type { Database } from "bun:sqlite";
import { CHECK_MIN_PRS, type RunSummary } from "../../shared/dto";
import { commentUrl } from "../../shared/links";
import { isMe } from "../../shared/me";
import { displayGroup, type FindingPayload, type Side } from "../../shared/review";
import { type Comment, type ForgeErrorKind, type Spot, threadSpot, type User } from "../../shared/types";
import { ForgeError } from "../bitbucket/client";
import type { ForgeProvider, MergedPr } from "../bitbucket/provider";
import { git } from "./git";
import { commentsOf } from "./run-rows";
import { cachePath, gitSetup, longData } from "./workspace";

export const MAX_AGE_MS = 180 * 86_400_000;
// The caller cuts the usable threads to this count before threadStates.
export const MAX_THREADS = 150;
const MAX_TEXT = 2_000;
const MAX_REPLIES = 6;
const HASH = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
// After one of these answers, each later request fails too, or it loads a busy server.
const STOP: ReadonlySet<ForgeErrorKind> = new Set(["auth", "forbidden", "rate"]);

// Why a thread is not usable, in the order of the checks. A thread counts only at its first rule.
// unmarked: the anchor has no orphaned key. resolved, unchanged: no later push changed the line. Resolved alone proves no change (S2).
// app: this app posted it. Without the database: a comment of the token user that this app can have posted.
export const RULES = ["general", "file", "author", "service", "unmarked", "resolved", "unchanged", "app"] as const;
export type Rule = (typeof RULES)[number];

// root.text and the reply texts are cut to MAX_TEXT. replies: at most MAX_REPLIES, the oldest first. url: null without a server link.
export type PastThread = { pr: number; spot: Spot & { line: number }; root: Comment; replies: Comment[]; url: string | null };
export type PastThreads = {
  // The PRs of the merged list, then those that the search left out: closed too long ago, without a close date, or not readable.
  listed: number;
  old: number;
  undated: number;
  unread: Partial<Record<ForgeErrorKind | "cursor" | "page_limit", number>>;
  // The PRs that the search reads.
  reads: MergedPr[];
  threads: number;
  removed: Record<Rule, number>;
  // The newest first, not capped.
  usable: PastThread[];
};

// db: the app data. me: the username of the token user, for a caller without the app data.
export type Known = { db: Database } | { me: string };

// A suggestion needs threads from CHECK_MIN_PRS PRs, so with fewer PRs a search can find nothing. The caller gives only the threads that
// can support a check: cut to MAX_THREADS, and without the covered threads and the threads of dismissed checks.
export const enoughThreads = (threads: readonly Pick<PastThread, "pr">[]) => new Set(threads.map((t) => t.pr)).size >= CHECK_MIN_PRS;

function ruleOf(root: Comment, author: User, posted: (c: Comment) => boolean): Rule | null {
  const spot = threadSpot(root);
  if (!spot) return "general";
  // The Bitbucket Java API gives line 0 for a comment on a file.
  if (!spot.line) return "file";
  if (root.author.slug === author.slug) return "author";
  if (root.authorType !== undefined) return "service";
  if (!spot.orphaned) {
    if ((root.anchor as { orphaned?: unknown }).orphaned === undefined) return "unmarked";
    return root.threadResolved || root.state === "RESOLVED" ? "resolved" : "unchanged";
  }
  return posted(root) ? "app" : null;
}

// The local ID of a stored merged PR whose comments the app read after the merge: only such a sync writes pr_merge_commit.
const STORED = `SELECT p.id FROM pull_request p JOIN pr_merge_commit m ON m.pr = p.id
  WHERE p.project = $project AND p.repo = $repo AND p.pr_id = $pr AND p.state = 'MERGED'`;
const POSTED = `SELECT o.remote_id AS id FROM post o JOIN pull_request p ON p.id = o.pr
  WHERE p.project = $project AND p.repo = $repo AND p.pr_id = $pr AND o.remote_id IS NOT NULL`;

// Throws the ForgeError when the merged list or the first PR fails, and at each answer of STOP. An abort of signal throws its reason after
// the request that is out. onRead: the PRs that it is done with, of those that it reads. The first call comes after the merged list.
export async function readPastThreads(o: {
  provider: Pick<ForgeProvider, "mergedPullRequests" | "listComments">;
  project: string;
  repo: string;
  known: Known;
  now?: number;
  signal?: AbortSignal;
  onRead?: (done: number, of: number) => void;
}): Promise<PastThreads> {
  const { provider, project, repo, known } = o;
  const since = (o.now ?? Date.now()) - MAX_AGE_MS;
  const list = await provider.mergedPullRequests(project, repo);
  const removed = Object.fromEntries(RULES.map((r) => [r, 0])) as Record<Rule, number>;
  const out: PastThreads = { listed: list.length, old: 0, undated: 0, unread: {}, reads: [], threads: 0, removed, usable: [] };
  out.reads = list.filter((pr) => {
    if (pr.closedDate === null) out.undated++;
    else if (pr.closedDate < since) out.old++;
    else return true;
    return false;
  });
  let first = true;
  const { reads } = out;
  for (const [i, pr] of reads.entries()) {
    o.signal?.throwIfAborted();
    o.onRead?.(i, reads.length);
    const at = { project, repo, pr: pr.id };
    const stored = "db" in known ? (known.db.query(STORED).get(at) as { id: number } | null) : null;
    let comments: Comment[];
    if (stored && "db" in known) comments = commentsOf(known.db, stored.id);
    else {
      const ref = { project, repo, id: pr.id };
      const r = await provider.listComments(ref);
      if (!r.complete) {
        const kind = r.error?.kind;
        if (first || (kind && STOP.has(kind)))
          throw r.error instanceof ForgeError ? r.error : new ForgeError("shape", `pull-requests/${pr.id}/activities`);
        out.unread[r.reason] = (out.unread[r.reason] ?? 0) + 1;
        continue;
      }
      comments = r.items;
    }
    first = false;
    const ids = "db" in known ? new Set((known.db.query(POSTED).all(at) as { id: number }[]).map((x) => x.id)) : null;
    // The app posts line comments only with diffType COMMIT (provider.ts createComment). The web page of Bitbucket uses EFFECTIVE for
    // a comment on the whole diff (integration-check.md U2, U12).
    const posted = (c: Comment) =>
      ids ? ids.has(c.id) : "me" in known && isMe(c.author, known.me) && (c.anchor as { diffType?: unknown }).diffType !== "EFFECTIVE";
    const cut = (c: Comment): Comment => ({ ...c, text: c.text.slice(0, MAX_TEXT) });
    const replies = Map.groupBy(
      comments.filter((c) => c.parentId !== null),
      (c) => c.rootId,
    );
    for (const root of comments) {
      if (root.parentId !== null) continue;
      out.threads++;
      const rule = ruleOf(root, pr.author, posted);
      if (rule) {
        out.removed[rule]++;
        continue;
      }
      const own = (replies.get(root.id) ?? []).sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
      out.usable.push({
        pr: pr.id,
        spot: threadSpot(root) as PastThread["spot"],
        root: cut(root),
        replies: own.slice(0, MAX_REPLIES).map(cut),
        url: pr.webUrl ? commentUrl(pr.webUrl, root.id) : null,
      });
    }
  }
  o.signal?.throwIfAborted();
  o.onRead?.(reads.length, reads.length);
  out.usable.sort((a, b) => b.root.createdAt - a.root.createdAt || b.root.id - a.root.id);
  return out;
}

export type ThreadState = "missed" | "covered" | "unknown";

type Run = { id: number; status: string; head: string; base: string | null; range: string | null; at: number; summary: string | null };
const RUNS = `SELECT r.id, r.status, r.source_head AS head, r.merge_base AS base, r.range_base AS range, r.started_at AS at, r.summary_json AS summary
  FROM review_run r JOIN pull_request p ON p.id = r.pr
  WHERE p.project = $project AND p.repo = $repo AND p.pr_id = $pr AND r.kind = 'review' AND r.status IN ('completed', 'incomplete')
    AND COALESCE(r.explain, r.profile = 'explain') = 0`;
const FINDINGS = `SELECT path, side, line, line_end AS lineEnd, payload_json AS payload FROM review_item
  WHERE run = $run AND kind = 'finding' AND path IS NOT NULL AND line IS NOT NULL`;
type Found = { path: string; side: Side; line: number; lineEnd: number | null; payload: string };

// Whether the run shows that Claude read this file in full review. A re-review reads only the commits after the earlier run.
function readFile(run: Run, s: RunSummary | null, path: string): boolean {
  if (run.status !== "completed" || !s || (run.range !== null && run.range !== run.base)) return false;
  const unread = s.unreadPaths ?? [];
  return (s.unreadFiles ?? 0) <= unread.length && !unread.includes(path);
}

// Section 3: one state for each thread, in the same order. It reads the database and the app copy of the repository, and fetches nothing. An
// abort of signal ends the git call that is out, and it throws its reason.
export async function threadStates(o: {
  db: Database;
  dataDir: string;
  project: string;
  repo: string;
  threads: readonly PastThread[];
  signal?: AbortSignal;
}): Promise<ThreadState[]> {
  const { db, project, repo } = o;
  const dataDir = longData(o.dataDir);
  const cache = cachePath(dataDir, { project, repo, id: 0 });
  const { env } = gitSetup(dataDir);
  // git reads one spec per line. Its option -Z needs git 2.42.
  const spec = (commit: unknown, path: string) =>
    typeof commit === "string" && HASH.test(commit) && !path.includes("\n") ? `${commit}:${path}` : null;
  const runsOf = (t: PastThread) => (db.query(RUNS).all({ project, repo, pr: t.pr }) as Run[]).filter((run) => run.at < t.root.createdAt);
  const rows = o.threads.map((t) => ({ ...t, runs: runsOf(t), mine: spec((t.root.anchor as { toHash?: unknown }).toHash, t.spot.path) }));
  const asked = rows.flatMap(({ runs, mine, spot }) => (runs.length ? [mine, ...runs.map((run) => spec(run.head, spot.path))] : []));
  const specs = [...new Set(asked.filter((x) => x !== null))];
  // The object of each spec. Without one: the commit is not in the copy, or it has no such file.
  const blobs = new Map<string | null, string>();
  if (specs.length) {
    const args = [`--git-dir=${cache}`, "cat-file", "--batch-check=%(objectname)"];
    // Without a copy of the repository, git fails and each state is unknown.
    const lines = await git(args, { env, stdin: specs.map((x) => `${x}\n`).join(""), signal: o.signal }).catch(() => "");
    for (const [i, id] of lines.split("\n").entries()) if (HASH.test(id)) blobs.set(specs[i] as string, id);
  }
  o.signal?.throwIfAborted();
  const out: ThreadState[] = [];
  for (const { spot, runs, mine } of rows) {
    let state: ThreadState = "unknown";
    for (const run of runs) {
      const blob = blobs.get(mine);
      if (!blob || blob !== blobs.get(spec(run.head, spot.path))) continue;
      const summary = run.summary ? (JSON.parse(run.summary) as RunSummary) : null;
      const shown = (db.query(FINDINGS).all({ run: run.id }) as Found[]).filter(
        (f) => displayGroup(JSON.parse(f.payload) as FindingPayload, summary?.volume) !== "hidden",
      );
      const here = shown.filter((f) => f.path === spot.path);
      if (here.some((f) => f.side === spot.side && f.line <= spot.lineEnd && (f.lineEnd ?? f.line) >= spot.line)) {
        state = "covered";
        break;
      }
      // An old-side line number belongs to the base of its own diff, and a comment on an unchanged line has only that number
      // (integration-check.md U4). So no overlap proves nothing while the run shows a finding that can be on this line.
      const clear = spot.side === "new" || (!here.length && !shown.some((f) => f.side === "old"));
      if (clear && readFile(run, summary, spot.path)) state = "missed";
    }
    out.push(state);
  }
  return out;
}
