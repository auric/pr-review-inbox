// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Fix it API (plan r3 S-APPLY): the clone routes, commit, and undo. Git in the user's clone runs no network command.
import type { Database } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { validator } from "hono/validator";
import { oneLine } from "../../shared/consult";
import {
  type ApiError,
  branchName,
  CLONE_INSTRUCTION_FILES,
  type CloneDto,
  type CloneProblem,
  type CloneRowDto,
  cloneInput,
  cloneOpenQuery,
  type FixCheckDto,
  type FixCommitDto,
  type FixCommitInput,
  type FixConflict,
  type FixDeclineInput,
  type FixDto,
  type FixUndeclineInput,
  fixCheckInput,
  fixCommitInput,
  fixDeclineInput,
  fixUndeclineInput,
  type GlobalInstructionsDto,
  globalInstructionsInput,
  type InstructionPreviewDto,
  type InstructionRepoDto,
  type InstructionsInput,
  instructionsInput,
  type PrReadRepoDto,
  READ_REPOS_MAX,
  REPO_NAME,
  type ReadRepo,
  type RepoRef,
  readRefInput,
  readReposInput,
  titleFormatInput,
} from "../../shared/dto";
import { type FixNote, parseFixNotes, type ReplyPayload } from "../../shared/review";
import { newestLive, type TurnMsg } from "../../shared/turn";
import type { PullRequest } from "../../shared/types";
import { ForgeError } from "../bitbucket/client";
import { openFolder } from "../context/attachments";
import type { Live } from "../live";
import { log } from "../log";
import type { Settings } from "../settings";
import { commentPart, taskPrText } from "../tasks/task-pr";
import {
  applyCheck,
  applyIndex,
  buildPatch,
  CLONE_TEXT,
  cacheCommit,
  checkClone,
  cloneHead,
  clonePath,
  cloneProblem,
  commitIndex,
  commitPaths,
  copyCommit,
  type FixCommitRow,
  fixRef,
  handCommit,
  hooksFolder,
  IN_CACHE,
  identity,
  indexEntries,
  indexLocked,
  type PatchEdit,
  prFolder,
  resetKeep,
  stackIds,
  stagedPaths,
  toFixCommitDto,
  treeEntries,
} from "./clone";
import { currentDrafts, writeThreadDraft } from "./drafts";
import { GitError, git } from "./git";
import {
  detectedTitleFormat,
  GLOBAL_FILE,
  instructionSettings,
  projectInstructions,
  prReadRepos,
  readRepos,
  saveInstructionSettings,
  saveReadRef,
  saveReadRepos,
  saveTitleFormat,
  storedTitleFormat,
  treeReader,
} from "./instructions";
import type { ReviewJobs } from "./jobs";
import { listed, pointName } from "./point-name";
import { effortsNow, type FixEditRow, SQL as RUN_SQL, type RunRow as RunDtoRow, toFixEditDto, toRunDto } from "./run-rows";
import { repoPath } from "./validate";
import { cachePath, gitSetup, locked, longPath } from "./workspace";

type PrRow = {
  id: number;
  project: string;
  repo: string;
  pr_id: number;
  source_branch: string | null;
  source_head: string | null;
  target_head: string | null;
};
// source: the commit of the cache that the run read: S, or the fix commit base. in_clone: the same commit in the clone. The two hashes
// differ for a clone commit (docs/plans/judge-feedback.md section 4.3). source_branch: the synced PR source branch.
type RunRow = {
  run: number;
  kind: string;
  source: string;
  in_clone: string;
  base: number | null;
  base_mode: string | null;
  base_short: string | null;
  base_state: string | null;
  tell: number;
  pr: number;
  project: string;
  repo: string;
  pr_id: number;
  source_branch: string | null;
};
// Exactly one of thread and item is set. item: the review_item ID of a finding.
type EditRow = PatchEdit & { thread: number | null; item: number | null };
type CommitRow = FixCommitRow & { project: string; repo: string; message: string };

const SQL = {
  pr: "SELECT id, project, repo, pr_id, source_branch, source_head, target_head FROM pull_request WHERE id = $id",
  // The repositories of the stored PRs and of the tasks. pr: null for a repository that only tasks name.
  repos: `SELECT k.project, k.repo, (SELECT MAX(p.id) FROM pull_request p WHERE p.project = k.project AND p.repo = k.repo) AS pr,
      c.path AS clone
    FROM (SELECT project, repo FROM pull_request UNION SELECT project, repo FROM task_repo WHERE project IS NOT NULL AND repo IS NOT NULL) k
    LEFT JOIN repo_clone c ON c.project = k.project AND c.repo = k.repo ORDER BY k.project, k.repo`,
  // The newest target commit of a repository: the target head of its newest PR, else the base commit of its newest task.
  repoHead: `SELECT COALESCE(
      (SELECT target_head FROM pull_request WHERE project = $project AND repo = $repo AND target_head IS NOT NULL ORDER BY pr_id DESC LIMIT 1),
      (SELECT COALESCE(base_commit, pinned) FROM task_repo WHERE project = $project AND repo = $repo
        AND COALESCE(base_commit, pinned) IS NOT NULL ORDER BY id DESC LIMIT 1)) AS head`,
  // A repository of a PR or a task. A task repository can have no stored PR.
  known: `SELECT 1 FROM pull_request WHERE project = $project AND repo = $repo
    UNION ALL SELECT 1 FROM task_repo WHERE project = $project AND repo = $repo LIMIT 1`,
  clone: "SELECT path FROM repo_clone WHERE project = $project AND repo = $repo",
  saveClone: `INSERT INTO repo_clone (project, repo, path, updated_at) VALUES ($project, $repo, $path, $now)
    ON CONFLICT (project, repo) DO UPDATE SET path = excluded.path, updated_at = excluded.updated_at`,
  dropClone: "DELETE FROM repo_clone WHERE project = $project AND repo = $repo",
  // PUT /prs/:id/clone writes a row only for a stored PR, and the app never deletes a PR row.
  clones: `SELECT c.project, c.repo, c.path, MAX(p.id) AS pr FROM repo_clone c
    JOIN pull_request p ON p.project = c.project AND p.repo = c.repo GROUP BY c.project, c.repo ORDER BY c.project, c.repo`,
  run: `SELECT r.id AS run, r.kind, COALESCE(${IN_CACHE}, r.source_head) AS source, COALESCE(c.commit_hash, r.source_head) AS in_clone,
      r.fix_base AS base, c.mode AS base_mode, c.short_hash AS base_short, c.state AS base_state, r.fix_input_json IS NOT NULL AS tell,
      p.id AS pr, p.project, p.repo, p.pr_id, p.source_branch
    FROM review_run r JOIN pull_request p ON p.id = r.pr LEFT JOIN fix_commit c ON c.id = r.fix_base WHERE r.id = $id`,
  edits: "SELECT id, thread, item, path, old, new FROM fix_edit WHERE run = $run ORDER BY ord",
  byKey: "SELECT id FROM fix_commit WHERE idem_key = $key AND state <> 'undone'",
  commit: "SELECT c.*, p.pr_id, p.project, p.repo FROM fix_commit c JOIN pull_request p ON p.id = c.pr WHERE c.id = $id",
  stagedIn: "SELECT id FROM fix_commit WHERE state = 'staged' AND clone_path = $path ORDER BY id",
  insert: `INSERT INTO fix_commit (pr, run, idem_key, edits_json, mode, clone_path, branch, before_head, state, message, created_at, updated_at)
    VALUES ($pr, $run, $key, $edits, $mode, $clone, $branch, $before, 'staged', $message, $now, $now) RETURNING id`,
  committed: "UPDATE fix_commit SET state = 'committed', commit_hash = $hash, short_hash = $short, updated_at = $now WHERE id = $id",
  undone: "UPDATE fix_commit SET state = 'undone', updated_at = $now WHERE id = $id",
  remove: "DELETE FROM fix_commit WHERE id = $id",
  prHead: "UPDATE fix_commit SET pr_head = $head WHERE id = $id",
  copied: "UPDATE fix_commit SET copy_hash = $copy WHERE id = $id",
  // The commit of the cache with the tree of a clone commit that the app made.
  inCache: `SELECT ${IN_CACHE} AS hash FROM fix_commit c WHERE c.pr = $pr AND c.commit_hash = $hash AND c.state = 'committed'`,
  // A fix commit that stands on a fix commit.
  onTop: `SELECT short_hash AS short FROM fix_commit WHERE pr = $pr AND before_head = $hash AND state <> 'undone' ORDER BY id DESC LIMIT 1`,
  // The earlier fix commits with an edit of the thread. pushed: the PR commits list it.
  earlier: `SELECT c.id, c.short_hash AS short, EXISTS (SELECT 1 FROM pr_commit k WHERE k.pr = c.pr AND k.hash = c.commit_hash) AS pushed
    FROM fix_commit c WHERE c.pr = $pr AND c.state = 'committed' AND c.id < $id
      AND EXISTS (SELECT 1 FROM fix_edit e JOIN json_each(c.edits_json) j ON j.value = e.id WHERE e.thread = $thread) ORDER BY c.id`,
  thread: `SELECT comment_id AS id, root_id AS rootId, author_slug AS authorSlug, author_login AS authorLogin, created_at AS createdAt,
      tombstoned_at IS NOT NULL AS deleted, thread_resolved AS threadResolved FROM comment WHERE pr = $pr AND root_id = $root`,
  item: `INSERT INTO review_item (run, kind, payload_json, body, status, thread, edited)
    VALUES ($run, 'reply', $payload, $body, 'new', $thread, 0) RETURNING id`,
  fixDrafts: "SELECT thread, payload_json FROM review_item WHERE kind = 'reply' AND json_extract(payload_json, '$.fix.id') = $id",
  discard: `UPDATE review_item SET status = 'discarded', revision = revision + 1
    WHERE kind = 'reply' AND status IN ('new', 'accepted') AND json_extract(payload_json, '$.fix.id') = $id`,
  openDraft: `SELECT 1 FROM review_item i JOIN review_run r ON r.id = i.run
    WHERE r.pr = $pr AND i.kind = 'reply' AND i.thread = $thread AND i.status IN ('new', 'accepted')`,
  bringBack: "UPDATE review_item SET status = 'new', revision = revision + 1 WHERE id = $id AND status = 'discarded'",
  pushed: "SELECT 1 FROM pr_commit WHERE pr = $pr AND hash = $hash",
  // docs/plans/fix-ux.md decision 3: the commit discards each open finding that it covers. In SQLite, SET reads the old status.
  fixed: `UPDATE review_item SET status = 'discarded', revision = revision + 1,
      payload_json = json_set(payload_json, '$.fixed', json_object('id', $id, 'commit', $commit, 'short', $short, 'was', status))
    WHERE id = $item AND kind = 'finding' AND status IN ('new', 'accepted') AND run IN (SELECT id FROM review_run WHERE pr = $pr)`,
  // Undo: a finding that the mark still discards gets its status back. A finding that the user restored keeps its status. A posted one stays.
  unfixed: `UPDATE review_item SET status = CASE WHEN status = 'discarded' THEN json_extract(payload_json, '$.fixed.was') ELSE status END,
      payload_json = json_remove(payload_json, '$.fixed'), revision = revision + 1
    WHERE kind = 'finding' AND status <> 'posted' AND json_extract(payload_json, '$.fixed.id') = $id`,
  // The runs of the findings that a commit covers. Their drafts change with the commit and the undo.
  findingRuns: `SELECT DISTINCT i.run FROM fix_edit e JOIN review_item i ON i.id = e.item
    WHERE e.id IN (SELECT value FROM json_each($edits)) ORDER BY i.run`,
  notes: "SELECT fix_json FROM review_run WHERE id = $id",
  saveNotes: "UPDATE review_run SET fix_json = $json WHERE id = $id",
  // The edit IDs of the commits of a run that are not undone. A staged commit holds its edits too.
  held: "SELECT value AS id FROM fix_commit c, json_each(c.edits_json) WHERE c.run = $run AND c.state <> 'undone'",
  openDrafts: `SELECT i.id FROM review_item i JOIN review_run r ON r.id = i.run
    WHERE r.pr = $pr AND i.kind = 'reply' AND i.thread = $thread AND i.status IN ('new', 'accepted') ORDER BY i.id`,
  discardOpen: "UPDATE review_item SET status = 'discarded', revision = revision + 1 WHERE id = $id AND status IN ('new', 'accepted')",
  draftStatus: "SELECT status FROM review_item WHERE id = $id",
  // Undo of a decline: the "Won't fix" draft goes, and it no longer declines a fix. A posted draft stays.
  dropDecline: `UPDATE review_item SET status = 'discarded', payload_json = json_set(payload_json, '$.declined', json('null')),
      revision = revision + 1 WHERE id = $id AND status <> 'posted'`,
  finding: `SELECT i.id, i.run, i.status FROM review_item i JOIN review_run r ON r.id = i.run
    WHERE i.id = $id AND i.kind = 'finding' AND r.pr = $pr`,
  // In SQLite, SET reads the old status.
  declineFinding: `UPDATE review_item SET status = 'discarded', revision = revision + 1,
      payload_json = json_set(payload_json, '$.declined', json_object('run', $run, 'reason', $reason, 'was', status))
    WHERE id = $id AND status <> 'posted'`,
  // As unfixed: a finding that the mark still discards gets its status back. A finding that the user restored keeps its status.
  undeclineFinding: `UPDATE review_item SET status = CASE WHEN status = 'discarded' THEN json_extract(payload_json, '$.declined.was') ELSE status END,
      payload_json = json_remove(payload_json, '$.declined'), revision = revision + 1
    WHERE id = $id AND kind = 'finding' AND status <> 'posted' AND json_extract(payload_json, '$.declined.run') = $run`,
};

const positiveId = (what: string) =>
  validator("param", (v: Record<string, string>, c) => {
    const id = Number(v.id);
    return Number.isSafeInteger(id) && id > 0 ? { id } : c.json<ApiError>({ error: `Invalid ${what} ID.` }, 400);
  });
const prParam = positiveId("pull request");
const runParam = positiveId("run");
const commitParam = positiveId("fix commit");
export const repoParam = validator("param", (v: Record<string, string>, c) =>
  REPO_NAME.test(v.project ?? "") && REPO_NAME.test(v.repo ?? "")
    ? { project: v.project as string, repo: v.repo as string }
    : c.json<ApiError>({ error: "Invalid repository." }, 400),
);
// A repository of a stored pull request or of a task.
export const isKnownRepo = (db: Database, k: RepoRef) => db.query(SQL.known).get({ project: k.project, repo: k.repo }) !== null;
const openQuery = validator("query", (v, c) => {
  const r = cloneOpenQuery.safeParse(v);
  return r.success ? r.data : c.json<ApiError>({ error: "Invalid query." }, 400);
});
const instructionsBody = validator("json", (v, c) => {
  const r = instructionsInput.safeParse(v);
  return r.success ? r.data : c.json<ApiError>({ error: "Invalid project instructions." }, 400);
});
const readReposBody = validator("json", (v, c) => {
  const r = readReposInput.safeParse(v);
  if (r.success) return r.data;
  const rule = r.error.issues.some((i) => i.path.at(-1) === "rule");
  return c.json<ApiError>({ error: rule ? "Invalid branch rule." : "Invalid repository name." }, 400);
});
const titleFormatBody = validator("json", (v, c) => {
  const r = titleFormatInput.safeParse(v);
  return r.success ? r.data : c.json<ApiError>({ error: r.error.issues[0]?.message ?? "Invalid PR title format." }, 400);
});
const readRefBody = validator("json", (v, c) => {
  const r = readRefInput.safeParse(v);
  return r.success ? r.data : c.json<ApiError>({ error: "Give a repository and a branch name, or null." }, 400);
});
// The forge answers these kinds when the token cannot read a repository or the repository does not exist.
const UNREADABLE = new Set(["auth", "forbidden", "not_found"]);

const unconfigured = { error: "Configure the Bitbucket URL and token first." } satisfies ApiError;
const notFound = (what: string) => ({ error: `${what} not found.` }) satisfies ApiError;
// Undo refuses a clone that moved. Only problems that a reset can break count.
const UNDO_BLOCKS: CloneProblem[] = ["missing", "not_repo", "detached", "branch", "dirty", "busy"];

type Out = { status: 200 | 201; dto: FixCommitDto } | { status: 404 | 409 | 502; body: ApiError | FixConflict };
// A decline or its undo: the PR and the runs whose items changed, or an error.
type DeclineOut = { status: 200; pr: number; runs: number[] } | { status: 404 | 409; body: ApiError };
const MOVED = "The newest commit of your clone is not this fix. Click Close on the card. It changes nothing in your clone.";
const target = (n: FixNote, t: { thread?: number; finding?: number }) =>
  t.thread !== undefined ? n.thread === t.thread : n.finding === t.finding;
const conflict = (error: string, problems: FixConflict["problems"] = []): Out => ({ status: 409, body: { error, problems } });

// GET /api/prs/:id/fixes: the newest fix runs of a PR with their notes, edits, and commits. The PR context file builds the State line
// of each thread from the same rows (docs/plans/review-v2/spec.md section 2.8). dataDir: the data folder of the runs.
export function prFixes(db: Database, dataDir: string, pr: { id: number; project: string; repo: string; pr_id: number }): FixDto[] {
  const cache = cachePath(longPath(dataDir), { project: pr.project, repo: pr.repo, id: pr.pr_id });
  const now = effortsNow();
  return (db.query(`${RUN_SQL.run} ${RUN_SQL.fixes}`).all({ pr: pr.id }) as RunDtoRow[]).map((r) => ({
    run: toRunDto(r, now),
    threads: parseFixNotes(r.fix_json),
    edits: (db.query(RUN_SQL.fixEdits).all({ run: r.id }) as FixEditRow[]).map(toFixEditDto),
    ...(r.fix_base !== null && { base: r.fix_base }),
    commits: (db.query(RUN_SQL.fixCommits).all({ run: r.id }) as FixCommitRow[]).map((c) => toFixCommitDto(c, cache)),
  }));
}

// openFolder: the tests pass a recorder.
export function createFixRoutes(opts: {
  review: ReviewJobs;
  settings: Settings;
  live: Live;
  openFolder?: (path: string) => Promise<boolean>;
}) {
  const { review, settings, live } = opts;
  const opener = opts.openFolder ?? openFolder;
  // syncCache keys the cache and its lock by the long path of the data folder.
  const dataDir = () => longPath(review.dataDir);
  const env = () => gitSetup(dataDir()).env;
  const cacheOf = (p: { project: string; repo: string; pr_id: number }) =>
    cachePath(dataDir(), { project: p.project, repo: p.repo, id: p.pr_id });
  const prRow = (db: Database, id: number) => db.query(SQL.pr).get({ id }) as PrRow | null;
  const cloneOf = (db: Database, p: { project: string; repo: string }) =>
    (db.query(SQL.clone).get({ project: p.project, repo: p.repo }) as { path: string } | null)?.path ?? null;
  const commitRow = (db: Database, id: number) => db.query(SQL.commit).get({ id }) as CommitRow | null;
  const dtoOf = (db: Database, id: number) => {
    const r = commitRow(db, id) as CommitRow;
    return toFixCommitDto(r, cacheOf(r));
  };
  // A commit or an undo changes the fix commits, the reply drafts, and the covered findings of the PR.
  const changed = (db: Database, dto: FixCommitDto) => {
    const found = db.query(SQL.findingRuns).all({ edits: JSON.stringify(dto.edits) }) as { run: number }[];
    live.broadcast("changed", { prs: [(commitRow(db, dto.id) as CommitRow).pr], runs: [dto.run, ...found.map((r) => r.run)] });
  };
  // The folder for a PR (docs/plans/pr-worktree.md). null: no clone is set.
  const folderOf = async (db: Database, pr: { project: string; repo: string; source_branch: string | null }) => {
    const clone = cloneOf(db, pr);
    return clone === null ? null : { clone, ...(await prFolder(clone, pr.source_branch ?? "", review.dataDir)) };
  };
  // GET and PUT: no network. The synced source head stands for the live head.
  const cloneState = async (db: Database, pr: PrRow): Promise<CloneDto> => {
    const f = await folderOf(db, pr);
    const state = await checkClone(f?.path ?? null, {
      branch: pr.source_branch ?? "",
      ...(pr.source_head ? { live: pr.source_head } : {}),
    });
    return { ...state, clone: f?.clone ?? null, problems: [...(f?.several ? [cloneProblem("several")] : []), ...state.problems] };
  };
  const globalDto = (): GlobalInstructionsDto => ({
    on: settings.globalInstructions(),
    path: join(review.configDir(), GLOBAL_FILE),
    memories: settings.feedbackMemories(),
  });
  // Reads the sources as a run does, with no network. The target branch comes from the cache at head.
  async function instructionPreview(
    db: Database,
    k: { project: string; repo: string },
    head: string | null,
  ): Promise<InstructionPreviewDto> {
    const cache = cachePath(dataDir(), { project: k.project, repo: k.repo, id: 0 });
    const cached = head !== null && existsSync(cache);
    const b = await projectInstructions(
      db,
      k,
      cached ? { cache, env: env(), commit: head } : null,
      settings.globalInstructions() ? review.configDir() : null,
      settings.feedbackMemories() ? review.configDir() : null,
    );
    const isFile = (p: string) => {
      try {
        return statSync(p).isFile();
      } catch {
        return false;
      }
    };
    const found = b.clone ? CLONE_INSTRUCTION_FILES.filter((f) => isFile(join(b.clone as string, f))) : [];
    // A file that exists but does not load, or that AGENTS.md rules skip, is still on the target.
    const onTarget: string[] = [];
    if (b.settings.target && cached) {
      const tree = treeReader(cache, env(), head);
      for (const f of found) if (!("missing" in (await tree.load(null, f)))) onTarget.push(f);
    }
    return {
      readAt: Date.now(),
      found,
      onTarget,
      target: !b.settings.target ? "off" : cached ? "read" : "no-cache",
      files: b.files,
      bytes: b.bytes,
      text: b.text,
      notLoaded: b.notLoaded,
    };
  }

  function insert(
    db: Database,
    run: RunRow,
    key: string,
    ids: number[],
    input: FixCommitInput,
    at: { clone: string | null; branch: string | null; before: string },
  ) {
    const now = Date.now();
    const v = { pr: run.pr, run: run.run, key, edits: JSON.stringify(ids), mode: input.mode, message: input.message, now, ...at };
    return (db.query(SQL.insert).get(v) as { id: number }).id;
  }

  // One transaction: the commit, the superseded drafts of each thread, one "Fixed in" reply draft per thread, and the fixed mark of each finding.
  // A thread keeps a draft that the user declined the fix with: it gets no "Fixed in" draft, and the fix run records it in its coverage.
  // A draft that the user edited or accepted stays too. Its "Fixed in" text waits as a revision of it (payload revises).
  // docs/plans/thread-outcome.md: the draft keeps an untouched answer and adds "Fixed in X: <what>", with what from
  // the note reply. A thread with edits outside the committed ones gets "Partly fixed in X" and no resolve proposal.
  // docs/plans/judge-feedback.md section 4.4: a commit on an earlier fix of the thread says "Fixed in X and Y".
  function finish(db: Database, run: RunRow, id: number, edits: EditRow[], made: { commit: string; short: string }) {
    db.transaction(() => {
      db.query(SQL.committed).run({ id, hash: made.commit, short: made.short, now: Date.now() });
      for (const item of new Set(edits.flatMap((e) => (e.item === null ? [] : [e.item]))))
        db.query(SQL.fixed).run({ item, pr: run.pr, id, commit: made.commit, short: made.short });
      const me = settings.config()?.userSlug ?? null;
      const drafts = currentDrafts(db, run.pr);
      const notes = parseFixNotes((db.query(SQL.notes).get({ id: run.run }) as { fix_json: string | null }).fix_json);
      const all = db.query(SQL.edits).all({ run: run.run }) as EditRow[];
      const held = new Set((db.query(SQL.held).all({ run: run.run }) as { id: number }[]).map((r) => r.id));
      const under = run.tell || run.base !== null ? new Set(stackIds(db, run.pr, id)) : null;
      for (const thread of new Set(edits.flatMap((e) => (e.thread === null ? [] : [e.thread])))) {
        const partly = all.some((e) => e.thread === thread && !held.has(e.id));
        const what = notes.find((n) => n.thread === thread)?.reply.trim() ?? "";
        const paths = [...new Set(edits.filter((e) => e.thread === thread).map((e) => e.path))];
        type Earlier = { id: number; short: string; pushed: number };
        const earlier = under
          ? (db.query(SQL.earlier).all({ pr: run.pr, id, thread }) as Earlier[]).filter((c) => c.pushed || under.has(c.id))
          : [];
        const shorts = earlier.length ? `${earlier.map((c) => c.short).join(", ")} and ${made.short}` : made.short;
        writeThreadDraft(db, drafts, me, {
          pr: run.pr,
          run: run.run,
          thread,
          line: `${partly ? "Partly fixed" : "Fixed"} in ${shorts}${what ? `: ${what}` : "."}`,
          reason: partly ? "The app committed a part of the fix." : "The app committed the fix.",
          origin: "fix",
          fix: { id, commit: made.commit },
          resolveEvidence: partly ? null : `Commit ${made.short} changes ${paths.join(", ")}.`,
        });
      }
    })();
  }

  const notesOf = (db: Database, run: number) =>
    parseFixNotes((db.query(SQL.notes).get({ id: run }) as { fix_json: string | null }).fix_json);
  const saveNotes = (db: Database, run: number, notes: FixNote[]) => db.query(SQL.saveNotes).run({ id: run, json: JSON.stringify(notes) });

  // docs/plans/thread-outcome.md "Don't fix": one transaction folds the note. A thread gets an unaccepted "Won't fix" draft that replaces
  // its open drafts. A finding is discarded with the reason.
  function decline(db: Database, input: FixDeclineInput): DeclineOut {
    const run = db.query(SQL.run).get({ id: input.run }) as RunRow | null;
    if (run?.kind !== "fix") return { status: 404, body: notFound("Fix run") };
    const notes = notesOf(db, run.run);
    const note = notes.find((n) => target(n, input));
    if (!note) return { status: 404, body: notFound("Fix note") };
    if (note.declined) return { status: 409, body: { error: "You declined this fix already." } };
    const held = new Set((db.query(SQL.held).all({ run: run.run }) as { id: number }[]).map((r) => r.id));
    const edits = db.query(SQL.edits).all({ run: run.run }) as EditRow[];
    if (edits.some((e) => held.has(e.id) && (input.thread !== undefined ? e.thread === input.thread : e.item === input.finding)))
      return { status: 409, body: { error: "A fix commit holds this fix. Undo the commit first." } };
    const body = `Won't fix: ${input.reason}`;
    if (input.thread !== undefined) {
      const thread = input.thread;
      const msgs = db.query(SQL.thread).all({ pr: run.pr, root: thread }) as TurnMsg[];
      const last = newestLive(msgs);
      if (!last) return { status: 409, body: { error: "The thread has no live message." } };
      db.transaction(() => {
        const replaced = (db.query(SQL.openDrafts).all({ pr: run.pr, thread }) as { id: number }[]).map((r) => r.id);
        for (const r of replaced) db.query(SQL.discardOpen).run({ id: r });
        const payload: ReplyPayload = {
          thread,
          action: "reply",
          body,
          reason: "You declined the fix.",
          evidenceStatus: "unverified",
          judgement: null,
          replyTo: last.id,
          resolve: false,
          resolveEvidence: "",
          resolveTick: false,
          threadOpen: !msgs.some((m) => m.threadResolved),
          origin: "nofix",
          declined: { run: run.run },
        };
        const { id: draft } = db.query(SQL.item).get({ run: run.run, payload: JSON.stringify(payload), body, thread }) as { id: number };
        note.declined = { reason: input.reason, draft, ...(replaced.length > 0 && { replaced }) };
        saveNotes(db, run.run, notes);
      })();
      return { status: 200, pr: run.pr, runs: [run.run] };
    }
    const finding = db.query(SQL.finding).get({ id: input.finding as number, pr: run.pr }) as {
      id: number;
      run: number;
      status: string;
    } | null;
    if (!finding) return { status: 404, body: notFound("Finding") };
    if (finding.status === "posted") return { status: 409, body: { error: "The finding is posted." } };
    db.transaction(() => {
      db.query(SQL.declineFinding).run({ id: finding.id, run: run.run, reason: input.reason });
      note.declined = { reason: input.reason };
      saveNotes(db, run.run, notes);
    })();
    return { status: 200, pr: run.pr, runs: [run.run, finding.run] };
  }

  // Undo of a decline: the proposal unfolds, the "Won't fix" draft goes, and the newest draft that it replaced comes back.
  function undecline(db: Database, input: FixUndeclineInput): DeclineOut {
    const run = db.query(SQL.run).get({ id: input.run }) as RunRow | null;
    if (run?.kind !== "fix") return { status: 404, body: notFound("Fix run") };
    const notes = notesOf(db, run.run);
    const note = notes.find((n) => target(n, input));
    if (!note) return { status: 404, body: notFound("Fix note") };
    const d = note.declined;
    if (!d) return { status: 409, body: { error: "This fix is not declined." } };
    const runs = [run.run];
    if (input.thread !== undefined && d.draft !== undefined) {
      if ((db.query(SQL.draftStatus).get({ id: d.draft }) as { status: string } | null)?.status === "posted")
        return { status: 409, body: { error: "The Won't fix reply is posted. The decline stays." } };
    } else if (input.finding !== undefined) {
      const finding = db.query(SQL.finding).get({ id: input.finding, pr: run.pr }) as { run: number } | null;
      if (finding) runs.push(finding.run);
    }
    db.transaction(() => {
      if (input.thread !== undefined && d.draft !== undefined) {
        db.query(SQL.dropDecline).run({ id: d.draft });
        if (d.replaced?.length && !db.query(SQL.openDraft).get({ pr: run.pr, thread: input.thread }))
          db.query(SQL.bringBack).run({ id: Math.max(...d.replaced) });
      } else if (input.finding !== undefined) db.query(SQL.undeclineFinding).run({ id: input.finding, run: run.run });
      delete note.declined;
      saveNotes(db, run.run, notes);
    })();
    return { status: 200, pr: run.pr, runs };
  }

  async function intoClone(db: Database, run: RunRow, clone: string, edits: EditRow[], key: string, ids: number[], input: FixCommitInput) {
    const forge = await settings.provider().catch(() => null);
    if (!forge) return { status: 409, body: unconfigured } satisfies Out;
    let live: PullRequest;
    try {
      live = await forge.getPullRequest({ project: run.project, repo: run.repo, id: run.pr_id });
    } catch {
      return { status: 502, body: { error: "Could not read the pull request on Bitbucket." } } satisfies Out;
    }
    const state = await checkClone(clone, { branch: live.sourceBranch, base: run.in_clone, live: live.sourceHead });
    if (state.problems.length || !state.head) return conflict("The clone is not ready for the fix.", state.problems);
    const hooks = await hooksFolder(clone);
    const cache = cacheOf(run);
    const patch = await locked(cache, () => buildPatch(cache, env(), run.source, edits, hooks));
    if ("error" in patch) return conflict(patch.error);
    if (!(await applyCheck(clone, patch.patch))) return conflict(CLONE_TEXT.patch, [cloneProblem("patch")]);
    const id = insert(db, run, key, ids, input, { clone, branch: state.branch, before: state.head });
    db.query(SQL.prHead).run({ id, head: live.sourceHead });
    try {
      await applyIndex(clone, patch.patch);
    } catch (e) {
      db.query(SQL.remove).run({ id });
      if (indexLocked(e)) throw e;
      return conflict(CLONE_TEXT.patch, [cloneProblem("patch")]);
    }
    let made: { commit: string; short: string };
    try {
      made = await commitIndex(clone, input.message);
      if (made.commit === state.head) throw new GitError("git commit made no commit.");
    } catch (e) {
      return conflict(
        `The commit failed. The edits stay staged. Fix the problem, then commit in your clone, or Undo. ${(e as Error).message}`,
      );
    }
    finish(db, run, id, edits, made);
    await copyToCache(db, run, id, { clone, commit: made.commit, before: state.head }, patch.patch, input.message);
    return { status: 201, dto: dtoOf(db, id) } satisfies Out;
  }

  // docs/plans/judge-feedback.md section 4.3: the next fix run reads a clone commit that is not pushed from its copy in the cache.
  // Without an exact copy, the next fix run asks to push or undo the commit. The commit is made, so a failure here is only logged.
  async function copyToCache(
    db: Database,
    run: RunRow,
    id: number,
    at: { clone: string; commit: string; before: string },
    patch: string,
    message: string,
  ) {
    const cache = cacheOf(run);
    const parent = (db.query(SQL.inCache).get({ pr: run.pr, hash: at.before }) as { hash: string | null } | null)?.hash ?? at.before;
    try {
      await locked(cache, async () => {
        const copy = await copyCommit(cache, env(), { clone: at.clone, commit: at.commit, parent }, patch, message);
        if (copy === null) return log(`Fix commit ${id}: no exact copy in the cache.`);
        await git([`--git-dir=${cache}`, "update-ref", fixRef(run.pr_id, id), copy, ""], { env: env() });
        db.query(SQL.copied).run({ id, copy });
      });
    } catch (e) {
      log(`Fix commit ${id}: no copy in the cache. ${(e as Error).message}`);
    }
  }

  // A hook refused the commit, or the app stopped before it stored the commit. The user can commit the staged edits by hand. Then this
  // finishes the row as Apply does. moved: HEAD moved in another way, or the user changed the fix. Runs under the folder lock and only
  // reads git in the clone.
  async function settle(db: Database, r: CommitRow): Promise<FixCheckDto["state"]> {
    if (r.state !== "staged") return r.state;
    const path = r.clone_path as string;
    const { head, branch } = await cloneHead(path);
    if (head === r.before_head) return "staged";
    if (head === null || branch !== r.branch) return "moved";
    const run = db.query(SQL.run).get({ id: r.run }) as RunRow;
    const edits = editsOf(db, r);
    const cache = cacheOf(r);
    const patch = await locked(cache, () => buildPatch(cache, env(), run.source, edits));
    if ("error" in patch) return "moved";
    const short = await handCommit(path, { head, before: r.before_head }, cache, env(), patch);
    if (short === null) return "moved";
    finish(db, run, r.id, edits, { commit: head, short });
    await copyToCache(db, run, r.id, { clone: path, commit: head, before: r.before_head }, patch.patch, r.message);
    changed(db, dtoOf(db, r.id));
    return "committed";
  }
  const editsOf = (db: Database, r: CommitRow) => {
    const ids = JSON.parse(r.edits_json) as number[];
    return (db.query(SQL.edits).all({ run: r.run }) as EditRow[]).filter((e) => ids.includes(e.id));
  };

  // Runs under the cache lock.
  async function intoCache(
    db: Database,
    run: RunRow,
    clone: string | null,
    edits: EditRow[],
    key: string,
    ids: number[],
    input: FixCommitInput,
  ) {
    const cache = cacheOf(run);
    const patch = await buildPatch(cache, env(), run.source, edits);
    if ("error" in patch) return conflict(patch.error);
    const who = await identity(clone);
    if (!who) return conflict(CLONE_TEXT.identity, [cloneProblem("identity")]);
    const id = insert(db, run, key, ids, input, { clone: null, branch: null, before: run.source });
    try {
      const made = await cacheCommit(cache, env(), { base: run.source, tree: patch.tree }, input.message, who);
      await git([`--git-dir=${cache}`, "update-ref", fixRef(run.pr_id, id), made.commit, ""], { env: env() });
      finish(db, run, id, edits, made);
    } catch (e) {
      db.query(SQL.remove).run({ id });
      return conflict((e as Error).message);
    }
    return { status: 201, dto: dtoOf(db, id) } satisfies Out;
  }

  async function commit(db: Database, runId: number, input: FixCommitInput): Promise<Out> {
    const run = db.query(SQL.run).get({ id: runId }) as RunRow | null;
    if (run?.kind !== "fix") return { status: 404, body: notFound("Fix run") };
    // AC-B396: an older fix run of a PR that became a live task PR. Undo stays open.
    const live = commentPart(db, run.pr);
    if (live) return conflict(taskPrText(live.key));
    const ids = [...new Set(input.edits)].sort((a, b) => a - b);
    const edits = (db.query(SQL.edits).all({ run: runId }) as EditRow[]).filter((e) => ids.includes(e.id));
    if (edits.length !== ids.length) return { status: 404, body: notFound("Fix edit") };
    // A declined proposal stays out of the commit until the user undoes the decline.
    const notes = notesOf(db, runId).filter((n) => n.declined);
    const no = edits.find((e) => notes.some((n) => (e.thread !== null ? n.thread === e.thread : n.finding === e.item)));
    if (no)
      return conflict(
        `You declined the fix of ${pointName(db, run.pr, settings.config()?.userSlug ?? null, no.thread !== null ? { thread: no.thread } : { finding: no.item as number })}. Undo the decline first.`,
      );
    const key = `${runId}:${input.mode}:${ids.join(",")}`;
    const clone = cloneOf(db, run);
    // The server never writes to a path from the client. The echo must equal the folder that the server finds.
    const folder = input.mode === "clone" ? await folderOf(db, run) : null;
    if (input.mode === "clone") {
      if (folder === null) return conflict(CLONE_TEXT.not_set, [cloneProblem("not_set")]);
      if (folder.several) return conflict(CLONE_TEXT.several, [cloneProblem("several")]);
      if (input.path !== folder.path) return conflict("The folder of this pull request changed. Check the clone again.");
    }
    // Plan r3: apply, commit, and undo run under a per-folder lock, not in the run slot. Undo locks on the stored clone_path.
    return locked(folder ? `clone:${folder.path}` : cacheOf(run), async (): Promise<Out> => {
      // The new commit moves HEAD, and settle finds a commit by hand only at HEAD.
      if (folder)
        for (const { id } of db.query(SQL.stagedIn).all({ path: folder.path }) as { id: number }[])
          await settle(db, commitRow(db, id) as CommitRow);
      const done = db.query(SQL.byKey).get({ key }) as { id: number } | null;
      if (done) return { status: 200, dto: dtoOf(db, done.id) };
      const held = new Set((db.query(SQL.held).all({ run: runId }) as { id: number }[]).map((r) => r.id));
      const taken = [...new Set(edits.filter((e) => held.has(e.id)).map((e) => `an edit of ${oneLine(e.path)}`))];
      if (taken.length) return conflict(`Another fix commit already has ${listed(taken)}. Undo that commit first.`);
      // Read under the lock: an undo of the base can come before. The edits hold only the changes on top of it.
      const now = db.query(SQL.run).get({ id: runId }) as RunRow;
      if (now.base !== null && now.base_state !== "committed")
        return conflict(`These edits stand on commit ${now.base_short ?? now.base}, which you undid. Run the fix again.`);
      // The parent would be the copy, and the clone does not hold it, so `git merge --ff-only` would refuse the branch.
      if (now.base_mode === "clone" && !folder)
        return conflict(`These edits stand on commit ${now.base_short} of your clone. Commit them in your clone.`);
      return folder ? intoClone(db, run, folder.path, edits, key, ids, input) : intoCache(db, run, clone, edits, key, ids, input);
    });
  }

  // A committed clone fix: HEAD still at the commit on its branch and a clean tree. Returns the refusal text.
  async function undoCommitted(db: Database, r: CommitRow): Promise<string | null> {
    const path = r.clone_path as string;
    const state = await checkClone(path, { branch: r.branch ?? "" });
    const block = state.problems.find((p) => UNDO_BLOCKS.includes(p.kind));
    if (block) return block.text;
    // The user reset the commit away. The app still reads the row as an unpushed commit, so Undo only closes it.
    if (state.head === r.before_head) return null;
    if (state.head === null || state.head !== r.commit_hash) return "The clone HEAD moved since the fix commit. Undo it in your clone.";
    const own = new Set(editsOf(db, r).map((e) => repoPath(e.path)));
    if ((await commitPaths(path, r.before_head, state.head)).some((p) => !own.has(p)))
      return "The commit also changes files that are not in the fix. Undo it in your clone.";
    await resetKeep(path, r.before_head);
    return null;
  }

  // A staged clone fix: HEAD at the head before, and the index holds exactly the patch. Reverse-applies the patch.
  async function undoStaged(db: Database, r: CommitRow): Promise<string | null> {
    const path = r.clone_path as string;
    const run = db.query(SQL.run).get({ id: r.run }) as RunRow;
    const cache = cacheOf(r);
    const patch = await locked(cache, () => buildPatch(cache, env(), run.source, editsOf(db, r)));
    if ("error" in patch) return patch.error;
    const state = await checkClone(path, { branch: r.branch ?? "" });
    const block = state.problems.find((p) => p.kind === "missing" || p.kind === "not_repo");
    if (block) return block.text;
    const differ = "The staged changes differ from the fix. Undo them in your clone.";
    if (state.head !== r.before_head) return differ;
    const staged = await stagedPaths(path);
    const want = await treeEntries(cache, env(), patch.tree, patch.paths);
    const have = await indexEntries(path, patch.paths);
    // A forward apply that passes means no part of the fix is in the clone, for example after `git reset --hard`. Undo then leaves the clone as it is.
    if (staged.length !== patch.paths.length || patch.paths.some((p) => !staged.includes(p) || have.get(p) !== want.get(p))) {
      const absent = await applyCheck(path, patch.patch);
      return absent ? null : differ;
    }
    if (!(await applyCheck(path, patch.patch, true))) return differ;
    await applyIndex(path, patch.patch, true);
    return null;
  }

  async function undo(db: Database, id: number): Promise<Out> {
    const first = commitRow(db, id);
    if (!first) return { status: 404, body: notFound("Fix commit") };
    const cache = cacheOf(first);
    return locked(first.mode === "clone" ? `clone:${first.clone_path}` : cache, async (): Promise<Out> => {
      const r = commitRow(db, id) as CommitRow;
      if (r.state === "undone") return { status: 200, dto: toFixCommitDto(r, cache) };
      if (r.commit_hash && db.query(SQL.pushed).get({ pr: r.pr, hash: r.commit_hash }))
        return conflict("The commit is on the pull request already. Revert it in your clone.");
      const top = r.commit_hash ? (db.query(SQL.onTop).get({ pr: r.pr, hash: r.commit_hash }) as { short: string | null } | null) : null;
      if (top) return conflict(top.short ? `Commit ${top.short} stands on this commit. Undo it first.` : "Undo the staged fix first.");
      if (r.mode === "clone" && r.state === "staged") {
        const now = await settle(db, r);
        if (now === "moved") return conflict(MOVED);
        // The user asked to drop staged edits, not a commit.
        if (now === "committed")
          return conflict(
            `You committed this fix as ${commitRow(db, id)?.short_hash} in your clone. To undo that commit, click Undo again.`,
          );
      }
      if (r.mode === "clone") {
        const why = r.state === "committed" ? await undoCommitted(db, r) : await undoStaged(db, r);
        if (why) return conflict(why);
      }
      // The ref of an app-branch commit, or of the copy of a clone commit.
      const drop = () => git([`--git-dir=${cache}`, "update-ref", "-d", fixRef(r.pr_id, r.id)], { env: env() }).catch(() => "");
      // In cache mode the caller holds the cache lock already.
      await (r.mode === "cache" ? drop() : locked(cache, drop));
      db.transaction(() => {
        db.query(SQL.undone).run({ id, now: Date.now() });
        const drafts = db.query(SQL.fixDrafts).all({ id }) as { thread: number; payload_json: string }[];
        db.query(SQL.discard).run({ id });
        // The drafts that the commit replaced come back. One open draft per thread: only the newest, and only into a thread without one.
        for (const d of drafts) {
          const replaced = (JSON.parse(d.payload_json) as ReplyPayload).fix?.replaced ?? [];
          if (replaced.length && !db.query(SQL.openDraft).get({ pr: r.pr, thread: d.thread }))
            db.query(SQL.bringBack).run({ id: Math.max(...replaced) });
        }
        db.query(SQL.unfixed).run({ id });
      })();
      return { status: 200, dto: dtoOf(db, id) };
    });
  }

  // The check of a staged row. close: a moved row ends as undone, and its edits are free again. Its row has no commit, draft, or mark,
  // so nothing else changes. A row that the check finishes stays committed.
  async function check(db: Database, id: number, close: boolean): Promise<FixCheckDto | null> {
    const first = commitRow(db, id);
    if (!first) return null;
    if (first.mode !== "clone") return { state: first.state };
    return locked(`clone:${first.clone_path}`, async () => {
      const state = await settle(db, commitRow(db, id) as CommitRow);
      if (state !== "moved" || !close) return { state };
      db.query(SQL.undone).run({ id, now: Date.now() });
      changed(db, dtoOf(db, id));
      return { state: "undone" };
    });
  }

  // A git failure in the clone is a conflict with its stderr tail, not a server error.
  const guarded = async (f: () => Promise<Out>): Promise<Out> => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof GitError) return conflict(e.message);
      throw e;
    }
  };

  const declined = (c: Context, r: DeclineOut) => {
    if ("body" in r) return r.status === 404 ? c.json(r.body, 404) : c.json(r.body, 409);
    live.broadcast("changed", { prs: [r.pr], runs: [...new Set(r.runs)] });
    return c.body(null, 204);
  };

  // PUT read-repos (docs/plans/review-v2/linked-repos.md section 7.2): the refusals keep the order of that section. Only new entries
  // get a forge read, so Remove always works. repoParam runs before knownRepo, so the raw names are valid.
  const knownRepo = createMiddleware(async (c, next) => {
    const db = review.open();
    if (!db) return c.json(unconfigured, 409);
    if (!db.query(SQL.known).get({ project: c.req.param("project") ?? "", repo: c.req.param("repo") ?? "" }))
      return c.json(notFound("Repository"), 404);
    await next();
  });
  // PUT read-ref (linked-repos.md section 8): the refusals keep the order of spec.md section 6.34. An unknown PR gives 404 before the
  // body check. prParam runs first, so the ID is valid. Only a set branch gets a forge read, a GET of one branch search page.
  const knownPr = createMiddleware(async (c, next) => {
    const db = review.open();
    if (!db) return c.json(unconfigured, 409);
    if (!prRow(db, Number(c.req.param("id")))) return c.json(notFound("Pull request"), 404);
    await next();
  });

  return new Hono()
    .get("/prs/:id/clone", prParam, async (c) => {
      const db = review.open();
      if (!db) return c.json(unconfigured, 409);
      const pr = prRow(db, c.req.valid("param").id);
      if (!pr) return c.json(notFound("Pull request"), 404);
      c.header("Cache-Control", "no-store");
      try {
        return c.json(await cloneState(db, pr), 200);
      } catch (e) {
        if (e instanceof GitError) return c.json<ApiError>({ error: e.message }, 409);
        throw e;
      }
    })
    .put(
      "/prs/:id/clone",
      prParam,
      validator("json", (v, c) => {
        const r = cloneInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: "Invalid clone path." }, 400);
      }),
      async (c) => {
        const db = review.open();
        if (!db) return c.json(unconfigured, 409);
        const pr = prRow(db, c.req.valid("param").id);
        if (!pr) return c.json(notFound("Pull request"), 404);
        const r = await clonePath(c.req.valid("json").path, review.dataDir);
        if ("error" in r) return c.json<ApiError>({ error: r.error }, 400);
        db.query(SQL.saveClone).run({ project: pr.project, repo: pr.repo, path: r.path, now: Date.now() });
        try {
          return c.json(await cloneState(db, pr), 200);
        } catch (e) {
          if (e instanceof GitError) return c.json<ApiError>({ error: e.message }, 409);
          throw e;
        }
      },
    )
    .delete("/prs/:id/clone", prParam, (c) => {
      const db = review.open();
      if (!db) return c.json(unconfigured, 409);
      const pr = prRow(db, c.req.valid("param").id);
      if (!pr) return c.json(notFound("Pull request"), 404);
      db.query(SQL.dropClone).run({ project: pr.project, repo: pr.repo });
      return c.body(null, 204);
    })
    .post("/prs/:id/clone/open-folder", prParam, openQuery, async (c) => {
      // The path comes from the stored clone row, or with worktree=1 from the worktree list of that clone. Never from the request.
      // 501: no file manager. The client then offers Copy.
      const db = review.open();
      if (!db) return c.json(unconfigured, 409);
      const pr = prRow(db, c.req.valid("param").id);
      if (!pr) return c.json(notFound("Pull request"), 404);
      const clone = cloneOf(db, pr);
      if (clone === null) return c.json<ApiError>({ error: CLONE_TEXT.not_set }, 404);
      const path = c.req.valid("query").worktree ? (await prFolder(clone, pr.source_branch ?? "", review.dataDir)).path : clone;
      if (!existsSync(path)) return c.json<ApiError>({ error: CLONE_TEXT.missing }, 409);
      if (!(await opener(path))) return c.json({ error: "No file manager opened the folder. Copy the path.", path }, 501);
      return c.body(null, 204);
    })
    .get("/instructions", (c) => {
      const db = review.open();
      if (!db) return c.json(unconfigured, 409);
      const rows = db.query(SQL.repos).all() as Omit<InstructionRepoDto, "settings">[];
      c.header("Cache-Control", "no-store");
      return c.json(
        rows.map(
          (r): InstructionRepoDto => ({
            ...r,
            settings: instructionSettings(db, r),
            read: readRepos(db, r.project, r.repo),
            titleFormat: storedTitleFormat(db, r),
            titleDetected: detectedTitleFormat(db, r),
          }),
        ),
        200,
      );
    })
    .get("/instructions/global", (c) => {
      c.header("Cache-Control", "no-store");
      return c.json<GlobalInstructionsDto>(globalDto(), 200);
    })
    .put(
      "/instructions/global",
      validator("json", (v, c) => {
        const r = globalInstructionsInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: "Invalid global instructions switch." }, 400);
      }),
      async (c) => {
        if (!(await settings.saveGlobalInstructions(c.req.valid("json")))) return c.json(unconfigured, 409);
        return c.json<GlobalInstructionsDto>(globalDto(), 200);
      },
    )
    .put("/prs/:id/instructions", prParam, instructionsBody, (c) => {
      const db = review.open();
      if (!db) return c.json(unconfigured, 409);
      const pr = prRow(db, c.req.valid("param").id);
      if (!pr) return c.json(notFound("Pull request"), 404);
      saveInstructionSettings(db, pr, c.req.valid("json"));
      return c.json<InstructionsInput>(instructionSettings(db, pr), 200);
    })
    .get("/prs/:id/instructions/preview", prParam, async (c) => {
      const db = review.open();
      if (!db) return c.json(unconfigured, 409);
      const pr = prRow(db, c.req.valid("param").id);
      if (!pr) return c.json(notFound("Pull request"), 404);
      c.header("Cache-Control", "no-store");
      return c.json<InstructionPreviewDto>(await instructionPreview(db, pr, pr.target_head), 200);
    })
    .put("/repos/:project/:repo/instructions", repoParam, instructionsBody, (c) => {
      const db = review.open();
      if (!db) return c.json(unconfigured, 409);
      const k = c.req.valid("param");
      if (!db.query(SQL.known).get(k)) return c.json(notFound("Repository"), 404);
      saveInstructionSettings(db, k, c.req.valid("json"));
      return c.json<InstructionsInput>(instructionSettings(db, k), 200);
    })
    .put("/repos/:project/:repo/title-format", repoParam, knownRepo, titleFormatBody, (c) => {
      const db = review.open();
      if (!db) return c.json(unconfigured, 409);
      const k = c.req.valid("param");
      saveTitleFormat(db, k, c.req.valid("json").format);
      return c.json<{ format: string }>({ format: storedTitleFormat(db, k) }, 200);
    })
    .put("/repos/:project/:repo/read-repos", repoParam, knownRepo, readReposBody, async (c) => {
      const db = review.open();
      if (!db) return c.json(unconfigured, 409);
      const k = c.req.valid("param");
      const list = c.req.valid("json").repos;
      const name = (r: { project: string; repo: string }) => `${r.project}/${r.repo}`;
      if (list.length > READ_REPOS_MAX) return c.json<ApiError>({ error: `The list holds at most ${READ_REPOS_MAX} repositories.` }, 400);
      if (list.some((r) => r.project === k.project && r.repo === k.repo))
        return c.json<ApiError>({ error: `${name(k)} is the repository of the pull request.` }, 400);
      const seen = new Set<string>();
      for (const r of list) {
        if (seen.has(name(r))) return c.json<ApiError>({ error: `${name(r)} is in the list twice.` }, 400);
        seen.add(name(r));
      }
      const stored = new Set(readRepos(db, k.project, k.repo).map(name));
      const added = list.filter((r) => !stored.has(name(r)));
      if (added.length) {
        const forge = await settings.provider().catch(() => null);
        if (!forge) return c.json(unconfigured, 409);
        for (const r of added) {
          try {
            await forge.repository(r.project, r.repo);
          } catch (e) {
            if (e instanceof ForgeError && UNREADABLE.has(e.kind))
              return c.json<ApiError>({ error: `Your token cannot read ${name(r)}, or it does not exist.` }, 409);
            return c.json<ApiError>({ error: `Could not read ${name(r)} on Bitbucket.` }, 502);
          }
        }
      }
      saveReadRepos(db, k, list);
      return c.json<ReadRepo[]>(readRepos(db, k.project, k.repo), 200);
    })
    .put("/prs/:id/read-ref", prParam, knownPr, readRefBody, async (c) => {
      const db = review.open();
      if (!db) return c.json(unconfigured, 409);
      const pr = prRow(db, c.req.valid("param").id) as PrRow;
      const { project, repo, branch } = c.req.valid("json");
      const name = `${project}/${repo}`;
      if (!readRepos(db, pr.project, pr.repo).some((r) => r.project === project && r.repo === repo))
        return c.json<ApiError>({ error: `${name} is not a linked repository of this pull request.` }, 400);
      if (branch !== null) {
        if (!branchName.safeParse(branch).success) return c.json<ApiError>({ error: "Invalid branch name." }, 400);
        const forge = await settings.provider().catch(() => null);
        if (!forge) return c.json(unconfigured, 409);
        let found: boolean;
        try {
          found = (await forge.listBranches(project, repo, branch)).branches.some((b) => b.name === branch);
        } catch (e) {
          if (e instanceof ForgeError && UNREADABLE.has(e.kind))
            return c.json<ApiError>({ error: `Your token cannot read ${name}, or it does not exist.` }, 409);
          return c.json<ApiError>({ error: `Could not read the branches of ${name} on Bitbucket.` }, 502);
        }
        if (!found) return c.json<ApiError>({ error: `${name} has no branch ${branch}.` }, 409);
      }
      saveReadRef(db, pr.id, { project, repo }, branch);
      live.broadcast("changed", { prs: [pr.id] });
      return c.json<PrReadRepoDto[]>(prReadRepos(db, pr), 200);
    })
    .get("/repos/:project/:repo/instructions/preview", repoParam, async (c) => {
      const db = review.open();
      if (!db) return c.json(unconfigured, 409);
      const k = c.req.valid("param");
      if (!db.query(SQL.known).get(k)) return c.json(notFound("Repository"), 404);
      const head = (db.query(SQL.repoHead).get(k) as { head: string | null } | null)?.head ?? null;
      c.header("Cache-Control", "no-store");
      return c.json<InstructionPreviewDto>(await instructionPreview(db, k, head), 200);
    })
    .get("/clones", (c) => {
      const db = review.open();
      if (!db) return c.json(unconfigured, 409);
      const rows = db.query(SQL.clones).all() as Omit<CloneRowDto, "missing">[];
      c.header("Cache-Control", "no-store");
      return c.json(
        rows.map((r): CloneRowDto => ({ ...r, missing: !existsSync(r.path) })),
        200,
      );
    })
    .post(
      "/fix-runs/:id/commit",
      runParam,
      validator("json", (v, c) => {
        const r = fixCommitInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: "Invalid fix commit." }, 400);
      }),
      async (c) => {
        const db = review.open();
        if (!db) return c.json(unconfigured, 409);
        const r = await guarded(() => commit(db, c.req.valid("param").id, c.req.valid("json")));
        if ("dto" in r) {
          changed(db, r.dto);
          return r.status === 201 ? c.json(r.dto, 201) : c.json(r.dto, 200);
        }
        if (r.status === 404) return c.json(r.body, 404);
        return r.status === 502 ? c.json(r.body, 502) : c.json(r.body, 409);
      },
    )
    .post("/fix-commits/:id/undo", commitParam, async (c) => {
      const db = review.open();
      if (!db) return c.json(unconfigured, 409);
      const r = await guarded(() => undo(db, c.req.valid("param").id));
      if ("dto" in r) {
        changed(db, r.dto);
        return c.json(r.dto, 200);
      }
      if (r.status === 404) return c.json(r.body, 404);
      return r.status === 502 ? c.json(r.body, 502) : c.json(r.body, 409);
    })
    .post(
      "/fix-commits/:id/check",
      commitParam,
      validator("json", (v, c) => {
        const r = fixCheckInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: "Invalid fix commit check." }, 400);
      }),
      async (c) => {
        const db = review.open();
        if (!db) return c.json(unconfigured, 409);
        try {
          const r = await check(db, c.req.valid("param").id, c.req.valid("json").close);
          return r ? c.json(r, 200) : c.json(notFound("Fix commit"), 404);
        } catch (e) {
          if (e instanceof GitError) return c.json<ApiError>({ error: e.message }, 409);
          throw e;
        }
      },
    )
    .post(
      "/fix-declines",
      validator("json", (v, c) => {
        const r = fixDeclineInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: "Invalid decline." }, 400);
      }),
      (c) => {
        const db = review.open();
        if (!db) return c.json(unconfigured, 409);
        return declined(c, decline(db, c.req.valid("json")));
      },
    )
    .post(
      "/fix-declines/undo",
      validator("json", (v, c) => {
        const r = fixUndeclineInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: "Invalid decline undo." }, 400);
      }),
      (c) => {
        const db = review.open();
        if (!db) return c.json(unconfigured, 409);
        return declined(c, undecline(db, c.req.valid("json")));
      },
    );
}
