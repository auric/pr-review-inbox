// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The repositories of a task (docs/plans/review-v2/spec.md section 6.16.5, design.md B20): the gitlinks of a commit, the submodule
// URLs of .gitmodules in that commit, the mapping to Bitbucket repositories without guesses, the access of each repository, the fetch
// per repository, and the task_repo rows. The app never runs `git submodule` and never reads .gitmodules from disk.
import type { Database } from "bun:sqlite";
import type { TaskPrDto, TaskRepoDto } from "../../shared/dto";
import { REPO_NAME } from "../../shared/dto";
import { foldCase } from "../../shared/me";
import { sameRepo } from "../../shared/noted-pr";
import { type PartState, REPO_REASON, type RepoAccess, type RepoRole, type StepDetail, stepDetail } from "../../shared/task";
import { ForgeError } from "../bitbucket/client";
import type { ForgeProvider, RepoInfo } from "../bitbucket/provider";
import { git } from "../review/git";
import {
  type BranchRemote,
  cachePath,
  fetchInto,
  gitSetup,
  type LongGit,
  locked,
  longPath,
  remoteHead,
  type SnapshotRepo,
  WorkspaceError,
} from "../review/workspace";

const HASH = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
// workspace.ts NAME: project keys and slugs become folder names of the cache.
const NAME = /^[A-Za-z0-9~_][A-Za-z0-9._~-]*$/;
// spec.md section 6.16.7 step 1: the app keeps a passed write check for 10 minutes.
export const WRITE_TTL_MS = 10 * 60_000;

export type RepoProvider = Pick<ForgeProvider, "origin" | "repository" | "writableRepos" | "readableRepos" | "defaultBranch">;

// ---------- URLs (git-submodule(1), git-clone(1) "GIT URLS") ----------

// A gitlink of a commit: path, pinned commit, and the URL that .gitmodules of the same commit gives for the path.
export type Gitlink = { path: string; pinned: string; url: string | null };

// The gitlinks (mode 160000) of commit with `git ls-tree -r -z`, and their URLs with `git config --blob <commit>:.gitmodules --null
// --list`. A missing or broken .gitmodules gives URL null.
export async function readGitlinks(cache: string, env: Record<string, string>, commit: string): Promise<Gitlink[]> {
  if (!HASH.test(commit)) throw new WorkspaceError(`Invalid commit hash: ${commit}`);
  const tree = await git([`--git-dir=${cache}`, "ls-tree", "-r", "-z", "--full-tree", commit], { env });
  const links: { path: string; pinned: string }[] = [];
  for (const rec of tree.split("\0")) {
    const m = /^160000 commit ([0-9a-f]{40}(?:[0-9a-f]{24})?)\t([\s\S]+)$/.exec(rec);
    if (m) links.push({ path: m[2] as string, pinned: m[1] as string });
  }
  if (!links.length) return [];
  const urls = await gitmoduleUrls(cache, env, commit);
  return links.map((l) => ({ ...l, url: urls.get(l.path) ?? null }));
}

// The submodule URL of each path in .gitmodules of commit. A missing or broken .gitmodules gives an empty map.
export async function gitmoduleUrls(cache: string, env: Record<string, string>, commit: string): Promise<Map<string, string>> {
  if (!HASH.test(commit)) throw new WorkspaceError(`Invalid commit hash: ${commit}`);
  // git-config(1): --blob reads the file of a commit, and --no-includes leaves out include.path. With --null, an entry is
  // "<key>\n<value>\0".
  const text = await git([`--git-dir=${cache}`, "config", "--no-includes", `--blob=${commit}:.gitmodules`, "--null", "--list"], {
    env,
  }).catch(() => "");
  const byName = new Map<string, { path?: string; url?: string }>();
  for (const e of text.split("\0")) {
    const nl = e.indexOf("\n");
    const m = /^submodule\.([\s\S]+)\.(path|url)$/.exec(nl < 0 ? "" : e.slice(0, nl));
    if (!m) continue;
    const entry = byName.get(m[1] as string) ?? {};
    entry[m[2] as "path" | "url"] = e.slice(nl + 1);
    byName.set(m[1] as string, entry);
  }
  const urls = new Map<string, string>();
  for (const e of byName.values()) if (e.path && e.url) urls.set(e.path.replace(/\/+$/, ""), e.url);
  return urls;
}

export const isRelativeUrl = (url: string) => url.startsWith("./") || url.startsWith("../");

// git-submodule(1), relative URL: "./" and "../" resolve against the URL of the superproject. Each "../" drops the last path part of
// that URL. null: the URL climbs above the host.
export function relativeUrl(parent: string, url: string): string | null {
  const m = /^([a-z][a-z0-9+.-]*:\/\/[^/]+)(\/.*)?$/i.exec(parent.replace(/\/+$/, ""));
  if (!m) return null;
  const parts = (m[2] ?? "").split("/").filter(Boolean);
  let rest = url;
  for (;;) {
    if (rest.startsWith("../")) {
      if (!parts.length) return null;
      parts.pop();
      rest = rest.slice(3);
    } else if (rest.startsWith("./")) rest = rest.slice(2);
    else break;
  }
  return [m[1], ...parts, rest].join("/");
}

// spec.md section 6.16.5: a URL without user info, with the scheme and the host in lowercase. null: no "<scheme>://" URL, such as the
// scp-like form git@host:path.
export function normalizeUrl(url: string): string | null {
  const m = /^([a-z][a-z0-9+.-]*):\/\/(?:[^/@]*@)?([^/]*)(\/[\s\S]*)?$/i.exec(url.trim());
  return m ? `${(m[1] as string).toLowerCase()}://${(m[2] as string).toLowerCase()}${m[3] ?? ""}` : null;
}

// The URL without user info, for task_repo.url. The scp-like form loses its "user@" part.
export const withoutUser = (url: string) => normalizeUrl(url) ?? url.trim().replace(/^[^@/:]+@/, "");

// The host name without port of a URL, also of the scp-like form [user@]host:path. null: no host.
export function hostOf(url: string): string | null {
  const n = normalizeUrl(url);
  const host = n ? (/^[^:]+:\/\/([^/]*)/.exec(n)?.[1] ?? "") : (/^(?:[^@/]+@)?([^:/]+):/.exec(url.trim())?.[1] ?? "");
  const name = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.replace(/:\d*$/, "");
  return name ? name.toLowerCase() : null;
}

// spec.md section 6.16.5: the last two path parts of the URL as the candidate project key and slug. A Bitbucket clone link ends with
// "<slug>.git", so the slug loses that ending.
export function candidate(url: string): { project: string; repo: string } | null {
  const parts = (/^[^:]+:\/\/[^/]*(\/.*)?$/.exec(url)?.[1] ?? "").split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const project = parts[parts.length - 2] as string;
  const repo = (parts[parts.length - 1] as string).replace(/\.git$/i, "");
  return NAME.test(project) && NAME.test(repo) ? { project, repo } : null;
}

// spec.md section 6.16.5: the repository maps only when one of its clone links equals the URL after normalizeUrl, both without one
// trailing "/" and then one trailing ".git".
const repoKey = (url: string | null) => url?.replace(/\/$/, "").replace(/\.git$/, "") ?? null;
export const cloneMatch = (info: RepoInfo, url: string) => info.clone.some((c) => repoKey(normalizeUrl(c.href)) === repoKey(url));

// The host set of the server: the host of the configured origin and of each clone link of the main repository.
export function serverHosts(p: Pick<RepoProvider, "origin">, main: RepoInfo): Set<string> {
  const hosts = new Set<string>();
  for (const u of [p.origin, ...main.clone.map((c) => c.href)]) {
    const h = hostOf(u);
    if (h) hosts.add(h);
  }
  return hosts;
}

// otherServer: the URL names a host outside hosts, and no request went out. url: the normalized URL, null when it has no candidate
// project key and slug. info: the repository whose clone link equals url, else null.
export type RepoMatch = { otherServer: boolean; url: string | null; info: RepoInfo | null };

// spec.md section 6.16.5: maps a submodule URL to a repository of the server. A relative URL resolves against parentUrl. readable gives
// the REPO_READ list (Gate G16); a caller passes a memoized function to ask for it once.
export async function mapRepoUrl(
  p: Pick<RepoProvider, "repository" | "readableRepos">,
  hosts: Set<string>,
  parentUrl: string,
  raw: string,
  readable: () => Promise<RepoInfo[]> = async () => (await p.readableRepos()).repos,
): Promise<RepoMatch> {
  const resolved = isRelativeUrl(raw) ? relativeUrl(parentUrl, raw) : raw;
  const host = resolved && hostOf(resolved);
  if (host && !hosts.has(host)) return { otherServer: true, url: null, info: null };
  const url = resolved && normalizeUrl(resolved);
  const cand = url && candidate(url);
  if (!url || !cand) return { otherServer: false, url: null, info: null };
  let info: RepoInfo | null = null;
  try {
    info = await p.repository(cand.project, cand.repo);
  } catch (e) {
    if (!(e instanceof ForgeError && e.kind === "not_found")) throw e;
  }
  // The candidate key is the URL part as given. Without a match there, the REPO_READ list gives the repository whose clone link equals
  // the URL. Both ways accept only that equality.
  if (!info || !cloneMatch(info, url)) info = (await readable()).find((r) => cloneMatch(r, url)) ?? null;
  return { otherServer: false, url, info };
}

// ---------- Write permission (spec.md section 6.16.7 step 1, Gate G15) ----------

const writes = new Map<string, number>();

// true: GET /rest/api/1.0/repos?permission=REPO_WRITE with the project key lists the repository by its slug. name: the repository name
// narrows the list when the caller knows it; without it, the slug match stays exact. A true stays WRITE_TTL_MS. A false is not stored, so
// "Try again" sees new access at once. A failed read throws.
export async function canWrite(
  p: Pick<RepoProvider, "origin" | "writableRepos">,
  r: Pick<RepoInfo, "project" | "slug"> & { name?: string },
  now = Date.now(),
): Promise<boolean> {
  const k = `${p.origin} ${r.project}/${r.slug}`;
  const hit = writes.get(k);
  if (hit !== undefined && now - hit < WRITE_TTL_MS) return true;
  const list = await p.writableRepos({ project: r.project, ...(r.name !== undefined && { name: r.name }) });
  const ok = list.repos.some((x) => x.project === r.project && x.slug === r.slug);
  if (ok) writes.set(k, now);
  return ok;
}

// ---------- Rows ----------

export type TaskRepoRow = {
  id: number;
  task: number;
  role: RepoRole;
  project: string | null;
  repo: string | null;
  url: string | null;
  parent: number | null;
  path: string | null;
  depth: number;
  access: RepoAccess;
  reason: string | null;
  base_branch: string | null;
  base_commit: string | null;
  pinned: string | null;
  source: number | null;
  proposal: "proposed" | "added" | "skipped" | null;
  proposal_reason: string | null;
  // 1: "Pick a base branch" changed base_branch of a submodule, so a part that starts later gets a task_base_change row (spec.md section
  // 6.16.7). UpdateRepo.picked is the mark of one part.
  base_changed: number;
};

const Q = {
  // A proposed or skipped repository is no repository of the task (spec.md section 6.16.5, Proposals). The main row comes first: an
  // added row has depth 0 too.
  rows: `SELECT * FROM task_repo WHERE task = $task AND (proposal IS NULL OR proposal = 'added')
    ORDER BY depth, role <> 'main', id`,
  all: "SELECT * FROM task_repo WHERE task = $task ORDER BY depth, role <> 'main', id",
  main: "SELECT id FROM task_repo WHERE task = $task AND role = 'main'",
  mainInsert: `INSERT INTO task_repo (task, role, project, repo, depth, access, base_branch, base_commit, created_at)
    VALUES ($task, 'main', $project, $repo, 0, 'edit', $base, $commit, $now)`,
  mainUpdate: "UPDATE task_repo SET base_branch = $base, base_commit = $commit WHERE id = $id",
  dropSubs: "DELETE FROM task_repo WHERE task = $task AND role = 'submodule'",
  // The base pick of each mapped submodule stays for the next resolve (spec.md section 6.16.3, Picker).
  subBases: "SELECT project, repo, base_branch FROM task_repo WHERE task = $task AND role = 'submodule' AND project IS NOT NULL",
  subs: "SELECT * FROM task_repo WHERE task = $task AND role = 'submodule' ORDER BY id",
  // A row with a PR keeps its repository, also when its pinned commit is on no branch now.
  subUpdate: `UPDATE task_repo SET project = COALESCE($project, project), repo = COALESCE($repo, repo), url = $url, parent = $parent,
    path = $path, depth = $depth, access = $access, reason = $reason, base_branch = $base, base_commit = $commit, pinned = $pinned,
    source = $source WHERE id = $id`,
  approved: "SELECT 1 FROM task_part WHERE task = $task",
  // A started part that did not end. Its worktrees and diffs use the commits of the rows. A tracked PR has no worktree.
  live: "SELECT 1 FROM task_part WHERE task = $task AND adopted = 0 AND state NOT IN ('planned', 'merged', 'abandoned')",
  added: "SELECT * FROM task_repo WHERE task = $task AND role = 'added' AND proposal = 'added' ORDER BY id",
  addedBase: "UPDATE task_repo SET base_commit = $commit WHERE id = $id",
  insert: `INSERT INTO task_repo (task, role, project, repo, url, parent, path, depth, access, reason, base_branch, base_commit, pinned,
    source, created_at)
    VALUES ($task, 'submodule', $project, $repo, $url, $parent, $path, $depth, $access, $reason, $base, $commit, $pinned, $source, $now)
    RETURNING id`,
  access: "UPDATE task_repo SET access = $access, reason = $reason WHERE id = $id",
  asks: `SELECT s.part, s.detail_json, p.branch FROM task_step s JOIN task_part p ON p.id = s.part
    WHERE s.task = $task AND json_type(s.detail_json, '$.repoAsk') = 'object' ORDER BY s.id`,
  // add-repo.md section 4.2: a proposed or skipped row of the repository becomes the added row.
  join: `INSERT INTO task_repo (task, role, project, repo, depth, access, base_branch, base_commit, proposal, created_at)
    VALUES ($task, 'added', $project, $repo, 0, 'edit', $base, $commit, 'added', $now)
    ON CONFLICT (task, project, repo) WHERE project IS NOT NULL DO UPDATE SET access = 'edit', base_branch = excluded.base_branch,
      base_commit = excluded.base_commit, proposal = 'added' WHERE role = 'added' AND proposal <> 'added'`,
  start: "SELECT base_commit FROM task_part_start WHERE part = $part AND task_repo = $repo",
  saveStart: `INSERT INTO task_part_start (part, task_repo, base_commit) VALUES ($part, $repo, $commit)
    ON CONFLICT (part, task_repo) DO UPDATE SET base_commit = excluded.base_commit`,
};

type TaskRef = { id: number; project: string; repo: string; target_branch: string; base_commit: string | null; created_at: number };

// The rows of a task, the main one first. A task without rows (made before migration 035 ran on it) gets its main row from the task.
export function taskRepos(db: Database, t: TaskRef): TaskRepoRow[] {
  const rows = db.query(Q.rows).all({ task: t.id }) as TaskRepoRow[];
  if (rows.some((r) => r.role === "main")) return rows;
  const main: TaskRepoRow = {
    id: 0,
    task: t.id,
    role: "main",
    project: t.project,
    repo: t.repo,
    url: null,
    parent: null,
    path: null,
    depth: 0,
    access: "edit",
    reason: null,
    base_branch: t.target_branch,
    base_commit: t.base_commit,
    pinned: null,
    source: null,
    proposal: null,
    proposal_reason: null,
    base_changed: 0,
  };
  return [main, ...rows];
}

// spec.md section 6.16.5, Worktrees and Snapshots: an added repository sits at repos/<project>/<slug> of the part folder, beside repo/.
export const ADDED_ROOT = "repos";

// The path of a row from the main repository root: the paths of its parents and its own. "" for main. An added repository gives
// ../repos/<project>/<slug>.
export function fullPath(rows: readonly TaskRepoRow[], r: TaskRepoRow): string {
  if (r.role === "added") return `../${ADDED_ROOT}/${r.project}/${r.repo}`;
  const out: string[] = [];
  for (let x: TaskRepoRow | undefined = r; x && x.role !== "main"; x = rows.find((y) => y.id === x?.parent)) out.unshift(x.path ?? "");
  return out.join("/");
}

// The repository whose cache holds a row: the earlier row of the same repository for a duplicate.
export function sourceOf(rows: readonly TaskRepoRow[], r: TaskRepoRow): TaskRepoRow {
  return (r.source !== null && rows.find((x) => x.id === r.source)) || r;
}

// The repositories that get the task branch: access edit, mapped to Bitbucket. A submodule that left the main repository is one of them
// only when keep holds its row, because a part that started before still has it.
export const editRows = (rows: readonly TaskRepoRow[], keep: { has: (id: number) => boolean } | null = null) =>
  rows.filter((r) => r.access === "edit" && r.project && r.repo && (r.reason !== REPO_REASON.left || !!keep?.has(r.id)));

// A submodule row that left, while another repository sits at its path now.
export const replaced = (rows: readonly TaskRepoRow[], r: TaskRepoRow) =>
  r.reason === REPO_REASON.left && rows.some((x) => x.id !== r.id && x.parent === r.parent && x.path === r.path);

// A started part that did not end: its worktrees and diffs use the start commits of the task_repo rows.
export const liveState = (s: PartState) => s !== "planned" && s !== "merged" && s !== "abandoned";

export function setAccess(db: Database, id: number, access: RepoAccess, reason: string | null) {
  db.query(Q.access).run({ id, access, reason });
}

// add-repo.md WAR-6: the commit where the branch of this part starts in an added repository. Commits of the part have their base in
// task_pr, which an update moves, so that base comes first (startOf in implement.ts).
export const partStart = (db: Database, part: number, repo: number) =>
  (db.query(Q.start).get({ part, repo }) as { base_commit: string } | null)?.base_commit ?? null;
export const savePartStart = (db: Database, part: number, repo: number, commit: string) =>
  db.query(Q.saveStart).run({ part, repo, commit });

// Every row of the task, the proposals too, for the plan screen.
export function repoDtos(db: Database, t: TaskRef): TaskRepoDto[] {
  const own = taskRepos(db, t);
  const rows = [...own, ...(db.query(Q.all).all({ task: t.id }) as TaskRepoRow[]).filter((r) => !own.some((x) => x.id === r.id))];
  return rows.map((r) => ({
    id: r.id,
    role: r.role,
    project: r.project,
    repo: r.repo,
    path: r.role === "main" || (r.role === "added" && r.proposal !== "added") ? null : fullPath(rows, r),
    depth: r.depth,
    access: r.access,
    reason: r.reason,
    baseBranch: r.base_branch,
    proposal: r.proposal,
    proposalReason: r.proposal_reason,
  }));
}

// ---------- The repository requests (docs/plans/review-v2/add-repo.md) ----------

// Two names of one repository: "PROJECT/repo", or the slug alone, which is how Claude can write it.
const sameName = (a: string, b: string) => {
  const [x, y] = [foldCase(a), foldCase(b)];
  return x === y || (!x.includes("/") && y.endsWith(`/${x}`)) || (!y.includes("/") && x.endsWith(`/${y}`));
};
export const inTask = (rows: readonly TaskRepoRow[], name: string) =>
  rows.some((r) => r.project !== null && r.repo !== null && sameName(name, `${r.project}/${r.repo}`));

// The requests of a task, oldest first.
const repoAsks = (db: Database, task: number) =>
  (db.query(Q.asks).all({ task }) as { part: number; detail_json: string; branch: string }[]).flatMap((r) => {
    const ask = stepDetail.parse(JSON.parse(r.detail_json)).repoAsk;
    return ask ? [{ part: r.part, branch: r.branch, ask }] : [];
  });
export const refusedRepo = (db: Database, task: number, part: number, name: string) =>
  repoAsks(db, task).some((r) => r.part === part && r.ask.state === "refused" && sameName(r.ask.repo, name));
export const repoAskCount = (db: Database, task: number, part: number) => repoAsks(db, task).filter((r) => r.part === part).length;

// add-repo.md section 5.5: the lines of the decided requests for step.md and answers.md. Claude trusts both files, so the reason of
// Claude never goes in, and its name goes in only as a valid repository name. own: the branch of the part that reads the lines, because
// each part has its own branch in an added repository, and a refusal counts only for the part that asked. Absent: the lines of every part.
export function repoAskLines(db: Database, t: TaskRef, own?: string): string[] {
  const rows = taskRepos(db, t);
  const out = repoAsks(db, t.id).flatMap(({ branch, ask }): string[] => {
    if (ask.state === "added") {
      const r = rows.find(
        (x) =>
          x.role === "added" &&
          sameRepo({ project: x.project ?? "", repo: x.repo ?? "" }, { project: ask.project ?? "", repo: ask.slug ?? "" }),
      );
      const name = r && `${r.project}/${r.repo}`;
      return r
        ? [
            `The user added ${name} to the task. Its folder is ./${ADDED_ROOT}/${name}, with access edit, on the branch ${own ?? branch} from ${r.base_branch}.`,
          ]
        : [];
    }
    if (ask.state !== "refused" || inTask(rows, ask.repo) || (own !== undefined && own !== branch)) return [];
    const segments = ask.repo.split("/");
    const name = segments.length <= 2 && segments.every((s) => REPO_NAME.test(s)) ? ask.repo : "the repository that you asked for";
    return [`The user refused ${name}. Go on without it, and say in summary what stays open.`];
  });
  return [...new Set(out)];
}

// Writes the row of an added repository. false: the task has a row of this repository that is no proposal.
export const joinRepo = (
  db: Database,
  task: number,
  r: { project: string; repo: string; base: string; commit: string },
  now: number,
): boolean => db.query(Q.join).run({ task, ...r, now }).changes === 1;

// ---------- The code PRs of a part (spec.md section 6.16.8) ----------

type PartRef = {
  id: number;
  branch: string;
  base_branch?: string;
  // spec.md section 6.20.6: set for a part with its own base, whose PR targets base_branch.
  base_commit: string | null;
  state: string;
  head: string | null;
  pushed: string | null;
  lines: number | null;
  files: number | null;
  pr: number | null;
  remote_pr: number | null;
};
type TaskPrRow = {
  id: number;
  task_repo: number;
  branch: string;
  base_branch: string;
  base_commit: string;
  head: string | null;
  pushed: string | null;
  lines: number | null;
  files: number | null;
  pr: number | null;
  remote_pr: number | null;
  state: TaskPrDto["state"];
  error: string | null;
  pointer_state: TaskPrDto["pointer"];
  source_head: string | null;
  earlier_json: string | null;
  other_head: string | null;
};
const PART_PR: Record<string, TaskPrDto["state"]> = { merged: "merged", declined: "declined", abandoned: "declined" };

// StepDetail.landed of a row at its head, with its step and the base commit of the row.
export type LandedMark = NonNullable<StepDetail["landed"]> & { step: number; base: string };
// A row of the PR dialog with its place in the repository tree. mark: also while it names another target branch than the row has now.
export type PrRow = Omit<TaskPrDto, "reviewers" | "build"> & {
  parent: number | null;
  depth: number;
  access: RepoAccess;
  mark: LandedMark | null;
  // library-again.md section 4: the PR merged, and the head is a commit of a branch of somebody else, so it starts no round.
  elsewhere?: true;
};
// no-main-pr.md rule 9: the marked rows that the base check compares again. The merge of a part ends the mark of its main repository, and a
// merged part keeps its task open until the check confirmed the marks of the others.
export type MarkedRow = PrRow & { mark: LandedMark };
export const unsettled = (state: string, rows: readonly PrRow[]): MarkedRow[] =>
  rows.filter((r): r is MarkedRow => r.mark !== null && !r.mark.end && (r.role !== "main" || state !== "merged"));

// The changed repositories of a part: each task_pr row, the submodules deepest first, then the main repository. The main row takes its
// state from the part, and its failure from its newest push or pr step (item "<project>/<repo>", or the part branch of the one-PR route).
export function prRows(db: Database, t: TaskRef, part: PartRef): PrRow[] {
  const rows = taskRepos(db, t);
  const main = rows.find((r) => r.role === "main") as TaskRepoRow;
  const steps = db
    .query("SELECT id, kind, state, item, detail_json FROM task_step WHERE part = $part AND kind IN ('push', 'pr') ORDER BY id DESC")
    .all({ part: part.id }) as { id: number; kind: "push" | "pr"; state: string; item: string | null; detail_json: string }[];
  // AC-PRG69: a retarget row counts only when it opened a new PR at another commit. A good push ends the line.
  const ended = db
    .query(
      `SELECT item, json_extract(detail_json, '$.otherHead') AS other FROM task_step WHERE part = $part AND state = 'ok'
      AND (kind IN ('push', 'pr') OR (kind = 'retarget' AND json_extract(detail_json, '$.otherHead') IS NOT NULL)) ORDER BY id DESC`,
    )
    .all({ part: part.id }) as { item: string | null; other: string | null }[];
  // AC-PRG78: no line while the open PR is at the pushed commit. source: the commit of the PR at the last sync.
  const otherHead = (state: TaskPrDto["state"], items: string[], pushed: string | null, source: string | null) => {
    const text =
      state === "pr_open" && (!source || source !== pushed) && ended.find((s) => s.item !== null && items.includes(s.item))?.other;
    return text ? { otherHead: text } : null;
  };
  // AC-PRG84: a row with movedBack comes just before or after the row of its push. No line before that push, and a later push ends it.
  // round: the branch name of a later round, whose first push has no line of the round before.
  const movedBack = (state: TaskPrDto["state"], items: string[], sent: boolean, round?: string) => {
    const pushes = steps.filter((s) => s.kind === "push" && s.state === "ok" && s.item !== null && items.includes(s.item));
    const line = pushes
      .slice(0, 2)
      .map((s) => JSON.parse(s.detail_json) as Pick<StepDetail, "movedBack" | "branch">)
      .find((x) => x.movedBack && x.branch === round)?.movedBack;
    return line && sent && state !== "merged" && state !== "declined" ? { movedBack: line } : null;
  };
  const newest = (items: string[]) => steps.find((s) => s.item !== null && items.includes(s.item));
  const running = (items: string[]) => {
    const s = newest(items);
    return s?.state === "running" ? s.kind : null;
  };
  // AC-PRG261: a good update of the repository, or a good move of the part to another target, ends the reason of a refused opening.
  // While a PR of the part is open, the failed row keeps its own "Try again" and its reason (reasonOf). A step without a note was
  // cut, and it has no reason.
  const moves = db
    .query(
      `SELECT s.id, COALESCE(r.value ->> '$.taskRepo', $main) AS repo FROM task_step s
      LEFT JOIN json_each(iif(s.kind = 'update', s.detail_json -> '$.update.repos', NULL)) r
      WHERE s.part = $part AND s.kind IN ('update', 'retarget') AND s.state = 'ok' AND COALESCE(s.detail_json ->> '$.update.undone', 0) = 0`,
    )
    .all({ part: part.id, main: main.id }) as { id: number; repo: number }[];
  const opened = () => part.remote_pr !== null || prs.some((p) => p.remote_pr !== null);
  const movedOn = (items: string[], repo: number) => {
    const s = newest(items);
    return s?.state === "failed" && !!notesOf(s)[0] && moves.some((m) => m.id > s.id && m.repo === repo);
  };
  const settled = (items: string[], repo: number) => !opened() && movedOn(items, repo);
  // AC-PRG284: the reason can still be true, so it stays. head: a commit step names the commit that it made (implement.ts).
  const reasonOf = (text: string | null, items: string[], repo: number, head: string | null) => {
    const s = newest(items);
    if (!text || s?.state !== "failed" || !opened()) return text;
    const old =
      movedOn(items, repo) ||
      db
        .query(
          `SELECT 1 FROM task_step s, json_each(s.detail_json, '$.notes') n WHERE s.part = $part AND s.id > $id AND s.kind = 'commit'
          AND s.state = 'ok' AND (n.value = 'Commit ' || $head OR n.value LIKE 'Commit ' || $head || ' in %')`,
        )
        .get({ part: part.id, id: s.id, head }) !== null;
    return old ? `The last try was before the newest change of this part: ${text}` : text;
  };
  const notesOf = (s: { detail_json: string }) => (JSON.parse(s.detail_json) as { notes?: string[] }).notes ?? [];
  const landedOf = (s: { detail_json: string }) => (JSON.parse(s.detail_json) as Pick<StepDetail, "landed">).landed;
  // The newest mark of this head. Only a row without a PR has one.
  const markOf = (items: string[], r: { remote_pr: number | null; head: string | null }, base: string | null): LandedMark | null => {
    if (r.remote_pr !== null || r.head === null || base === null || r.head === base) return null;
    const step = steps.find((s) => s.item !== null && items.includes(s.item) && landedOf(s)?.head === r.head);
    const mark = step && landedOf(step);
    return !mark || mark.end === "over" ? null : { ...mark, step: step.id, base };
  };
  // library-again.md section 3: a merged row has new commits. A pushed head is in the merged PR, unless that PR ended at an earlier push of the app. A source commit that no
  // push sent is of somebody else, and it holds the pushed head. A done task does not open again. A declined part without a main PR takes no
  // new PR.
  const fresh = (p: TaskPrRow, item: string) =>
    p.state === "merged" &&
    part.state !== "abandoned" &&
    !(part.state === "declined" && part.pr === null) &&
    p.head !== null &&
    p.head !== p.base_commit &&
    p.head !== p.source_head &&
    (p.head !== p.pushed ||
      (p.source_head !== null &&
        steps.some(
          (s) => s.kind === "push" && s.item === item && (JSON.parse(s.detail_json) as { sent?: string }).sent === p.source_head,
        ))) &&
    db.query("SELECT 1 FROM task WHERE id = $id AND state NOT IN ('done', 'failed')").get({ id: t.id }) !== null;
  const holds = (mark: LandedMark | null, to: string) => mark !== null && (mark.to === to || mark.end === "final");
  const prs = db
    .query("SELECT t.*, p.source_head FROM task_pr t LEFT JOIN pull_request p ON p.id = t.pr WHERE t.part = $part")
    .all({ part: part.id }) as TaskPrRow[];
  const out: PrRow[] = [];
  for (const p of prs) {
    const r = rows.find((x) => x.id === p.task_repo);
    if (!r?.project || !r.repo) continue;
    const mark = markOf([`${r.project}/${r.repo}`], p, p.base_commit);
    const landed = holds(mark, p.base_branch);
    const old = p.state === "failed" && settled([`${r.project}/${r.repo}`], r.id);
    const earlier = JSON.parse(p.earlier_json ?? "[]") as NonNullable<TaskPrDto["earlier"]>;
    out.push({
      id: p.id,
      part: part.id,
      taskRepo: r.id,
      role: r.role,
      project: r.project,
      repo: r.repo,
      path: fullPath(rows, r),
      branch: p.branch,
      baseBranch: p.base_branch,
      head: p.head,
      pushed: p.pushed,
      files: p.files,
      lines: p.lines,
      pr: p.pr,
      remotePr: p.remote_pr,
      state: old ? (p.pushed !== null && p.pushed === p.head ? "pushed" : "changed") : p.state,
      error: old ? null : p.state === "failed" ? reasonOf(p.error, [`${r.project}/${r.repo}`], r.id, p.head) : p.error,
      running: running([`${r.project}/${r.repo}`]),
      pointer: p.pointer_state,
      waits: null,
      // The source head of a merged PR is in the merge, also when the user pushed it by hand.
      ...((landed || p.head === p.base_commit || (p.state === "merged" && p.head !== p.pushed && p.head === p.source_head)) && {
        same: true as const,
      }),
      ...(landed && { landed: true as const }),
      ...(fresh(p, `${r.project}/${r.repo}`) && (p.head === p.other_head ? { elsewhere: true as const } : { again: true as const })),
      ...(earlier.length && { earlier: earlier.map(({ pr, remotePr }) => ({ pr, remotePr })) }),
      ...otherHead(p.state, [`${r.project}/${r.repo}`], p.pushed, p.source_head),
      ...movedBack(p.state, [`${r.project}/${r.repo}`], p.pushed === p.head, earlier.length ? p.branch : undefined),
      parent: r.parent,
      depth: r.depth,
      access: r.access,
      mark,
    });
  }
  out.sort((a, b) => b.depth - a.depth || a.taskRepo - b.taskRepo);
  const items = [`${t.project}/${t.repo}`, part.branch];
  const last = newest(items);
  // no-main-pr.md rule 1. Without a change in another repository, the sentence of the empty PR stays, because it names the way out.
  const other = out.some((r) => r.remotePr !== null || !r.same);
  const baseCommit = part.base_commit ?? t.base_commit;
  const baseBranch = part.base_commit && part.base_branch ? part.base_branch : t.target_branch;
  const mark = markOf(items, part, baseCommit);
  const inTarget = holds(mark, baseBranch);
  const landed = inTarget && other;
  const same = part.remote_pr === null && part.head !== null && (part.head === baseCommit || landed);
  // The sentence of an empty PR is true only while its mark holds.
  const failed =
    last?.state === "failed" &&
    part.remote_pr === null &&
    part.state !== "merged" &&
    !same &&
    (!landedOf(last) || inTarget) &&
    !settled(items, main.id);
  // A part can be merged without a PR of its own (merged-below.md rule 5).
  const state: TaskPrDto["state"] =
    part.remote_pr !== null || part.state === "merged"
      ? (PART_PR[part.state] ?? "pr_open")
      : failed
        ? "failed"
        : part.pushed !== null && part.pushed === part.head
          ? "pushed"
          : "changed";
  const own = db.query("SELECT source_head FROM pull_request WHERE id = $pr").get({ pr: part.pr }) as { source_head: string | null } | null;
  out.push({
    id: null,
    part: part.id,
    taskRepo: main.id,
    role: "main",
    project: t.project,
    repo: t.repo,
    path: null,
    branch: part.branch,
    baseBranch,
    head: part.head,
    pushed: part.pushed,
    files: part.files,
    lines: part.lines,
    pr: part.pr,
    remotePr: part.remote_pr,
    state,
    error: failed ? reasonOf(notesOf(last)[0] ?? null, items, main.id, part.head) : null,
    running: running(items),
    pointer: null,
    waits: null,
    ...(same && { same: true as const }),
    ...(landed && { landed: true as const }),
    ...otherHead(state, items, part.pushed, own?.source_head ?? null),
    ...movedBack(state, items, part.pushed === part.head),
    parent: null,
    depth: 0,
    access: main.access,
    mark,
  });
  for (const r of out) {
    const child = unsentChild(out, r);
    if (child) r.waits = `${child.project}/${child.repo}`;
  }
  return out;
}

// A parent commit points at the commit of each changed child, so such a child goes to the server first. A child whose PR ended with no change
// after it is on its base branch. there: the children whose commit the server has.
export const unsentChild = (rows: readonly PrRow[], r: PrRow, there: ReadonlySet<number> = new Set()): PrRow | undefined =>
  rows.find(
    (c) =>
      c.parent === r.taskRepo &&
      !there.has(c.taskRepo) &&
      !(c.same && (c.state === "merged" || c.state === "declined")) &&
      (c.head === null || c.pushed !== c.head),
  );

// The pull_request rows of the parts in their other repositories, with the merged PRs of earlier rounds (library-again.md section 5).
export const ROUND_PRS = `(SELECT x.part, x.pr FROM task_pr x WHERE x.pr IS NOT NULL
  UNION ALL SELECT x.part, e.value ->> '$.pr' FROM task_pr x, json_each(x.earlier_json) e)`;

// The commit that the changes of a row start from.
export const baseCommitOf = (db: Database, t: TaskRef, r: Pick<PrRow, "id" | "part">): string | null =>
  (
    (r.id === null
      ? db.query("SELECT base_commit AS c FROM task_part WHERE id = $id").get({ id: r.part })
      : db.query("SELECT base_commit AS c FROM task_pr WHERE id = $id").get({ id: r.id })) as { c: string | null } | null
  )?.c ?? t.base_commit;

// The base commits that a part had in a repository, each with the head of that time: before an update (preHeads), and before a merge by hand
// moved the base (keepStart). An Undo or a later update changes no old pair.
export type Start = { head: string; base: string };
export const startsOf = (db: Database, part: number, repo: number) =>
  db
    .query(
      `SELECT h.value ->> '$.head' AS head, COALESCE(h.value ->> '$.partBase', h.value ->> '$.baseCommit', h.value ->> '$.base') AS base
      FROM task_step s, json_each(json_array(s.detail_json -> '$.update.preHeads', s.detail_json -> '$.starts')) l, json_each(l.value) h
      WHERE s.part = $part AND h.value ->> '$.taskRepo' = $repo AND base IS NOT NULL ORDER BY s.id`,
    )
    .all({ part, repo }) as Start[];
// AC-PRG246: a commit row, because a second run of the checks writes its row again.
export const keepStart = (db: Database, part: number, r: Pick<UpdateRepo, "row" | "head" | "baseCommit">) =>
  db
    .query(
      `UPDATE task_step SET detail_json = json_set(detail_json, '$.starts', json(COALESCE(detail_json -> '$.starts', '[]')),
        '$.starts[#]', json_object('taskRepo', $repo, 'head', $head, 'base', $base))
      WHERE id = (SELECT id FROM task_step WHERE part = $part ORDER BY kind = 'commit' DESC, id DESC LIMIT 1)`,
    )
    .run({ part, repo: r.row.id, head: r.head, base: r.baseCommit });

// One repository that "Update from <base>" can change (spec.md section 6.18.3, Repositories): the main repository, or a submodule or an
// added repository with access edit and commits of the part. baseCommit: task.base_commit or task_pr.base_commit. head: the task
// branch head. published: the task branch exists on the server (task_part.pushed or task_pr.pushed; Continue sets it at the start,
// spec.md section 6.16.4). sent: the task branch, when a push without a stored result can have made it on the server (AC-PRG133). theirs:
// the task branch of the repository and its last pushed commit, when the task can take new commits of that branch (AC-PRG97). null: nothing
// was pushed, or its PR ended and the task has nothing to push.
export type UpdateRepo = {
  row: TaskRepoRow;
  project: string;
  repo: string;
  base: string;
  baseCommit: string;
  head: string;
  published: boolean;
  sent?: string;
  theirs: { branch: string; pushed: string } | null;
  // "Pick a base branch" changed the base, and the commits of the part still stand on the old one (task_base_change).
  picked: boolean;
};

// AC-PRG118, AC-PRG127, AC-PRG133: a push of the repository got no answer, or it failed and can still arrive. So its commits can be on the
// server, and only the server knows it. Only the pushes of the current round of the repository count (library-again.md section 5).
const sentPush = (db: Database, part: number, r: { project: string | null; repo: string | null }, main = false): boolean =>
  !!db
    .query(
      `SELECT 1 FROM task_step WHERE part = $part AND kind = 'push'
      AND (json_extract(detail_json, '$.lost') = 1 OR (state = 'failed' AND json_extract(detail_json, '$.sent') IS NOT NULL))
      AND (item = $name OR ($main AND item = (SELECT branch FROM task_part WHERE id = $part)))
      AND json_extract(detail_json, '$.branch') IS (SELECT x.branch FROM task_pr x JOIN task_repo q ON q.id = x.task_repo
        WHERE x.part = $part AND x.earlier_json IS NOT NULL AND q.project = $project AND q.repo = $repo AND NOT $main) LIMIT 1`,
    )
    .get({ part, name: `${r.project}/${r.repo}`, project: r.project, repo: r.repo, main });

// AC-PRG133: the branches of a task that such a push can have made in one repository. A later round of a repository has its own name
// (library-again.md section 5).
export const sentBranches = (db: Database, task: number, r: { project: string; repo: string }, main: boolean): string[] =>
  (
    db
      .query(
        `SELECT p.id, COALESCE(x.branch, p.branch) AS branch FROM task_part p
        LEFT JOIN task_repo q ON q.task = p.task AND q.project = $project AND q.repo = $repo AND NOT $main
        LEFT JOIN task_pr x ON x.part = p.id AND x.task_repo = q.id
        WHERE p.task = $task AND p.state NOT IN ('merged', 'abandoned')`,
      )
      .all({ task, project: r.project, repo: r.repo, main }) as { id: number; branch: string }[]
  )
    .filter((p) => sentPush(db, p.id, r, main))
    .map((p) => p.branch);
// Why the commits of such a branch do not move to a picked base. then: what the user does again.
export const sentText = (branch: string, repo: string, then: string) =>
  `The branch ${branch} of ${repo} is on the server from an earlier push of the app, and it starts from the old base branch. If nobody needs it, delete that branch on the server. Then ${then} again.`;

// The commits that the pushes of a part and of the parts below it sent, also a push whose answer the app did not get (AC-PRG83). A part
// above can hold commits of a colleague that this part does not have, so it is not in the list. Of all repositories of the parts.
export const ownCommits = (db: Database, part: number): string[] =>
  (
    db
      .query(
        `WITH RECURSIVE below (id) AS (SELECT $part UNION SELECT p.after_part FROM task_part p JOIN below b ON p.id = b.id)
        SELECT pushed AS c FROM task_part WHERE id IN below AND pushed IS NOT NULL
        UNION SELECT pushed FROM task_pr WHERE part IN below AND pushed IS NOT NULL
        UNION SELECT json_extract(detail_json, '$.sent') FROM task_step WHERE part IN below AND kind = 'push'
          AND json_extract(detail_json, '$.sent') IS NOT NULL`,
      )
      .all({ part }) as { c: string }[]
  ).map((x) => x.c);

// The repositories of a part that the update can change, deepest first and the main repository last. A part with its own base commit
// (spec.md section 6.20.6) takes its base branch and commit in the main repository, else the task base. A repository whose PR merged is
// not in the list: a merge commit on its branch is in no PR.
export function updateRepos(
  db: Database,
  t: TaskRef & { target_branch: string },
  part: {
    id: number;
    branch: string;
    state: string;
    head: string | null;
    pushed: string | null;
    base_branch?: string;
    base_commit?: string | null;
  },
): UpdateRepo[] {
  const rows = taskRepos(db, t);
  const theirs = (branch: string, pushed: string | null, ended: boolean) => (pushed === null || ended ? null : { branch, pushed });
  const marks = db.query("SELECT task_repo FROM task_base_change WHERE part = $part").all({ part: part.id }) as { task_repo: number }[];
  const picked = (row: TaskRepoRow) => marks.some((m) => m.task_repo === row.id);
  const out: UpdateRepo[] = [];
  for (const row of [...rows].sort((a, b) => b.depth - a.depth)) {
    if (row.role === "main" || row.access !== "edit" || !row.project || !row.repo || !row.base_branch) continue;
    const pr = db
      .query("SELECT branch, base_commit, head, pushed, state FROM task_pr WHERE part = $part AND task_repo = $repo")
      .get({ part: part.id, repo: row.id }) as {
      branch: string;
      base_commit: string;
      head: string | null;
      pushed: string | null;
      state: string;
    } | null;
    if (!pr?.head || pr.state === "merged" || pr.head === pr.base_commit) continue;
    out.push({
      row,
      project: row.project,
      repo: row.repo,
      base: row.base_branch,
      baseCommit: pr.base_commit,
      head: pr.head,
      published: pr.pushed !== null,
      ...(pr.pushed === null && sentPush(db, part.id, row) && { sent: pr.branch }),
      theirs: theirs(pr.branch, pr.pushed, pr.state === "declined" && pr.pushed === pr.head),
      picked: picked(row),
    });
  }
  const main = rows.find((r) => r.role === "main") as TaskRepoRow;
  const own = part.base_commit && part.base_branch ? { base: part.base_branch, commit: part.base_commit } : null;
  const baseCommit = own?.commit ?? t.base_commit;
  if (baseCommit && part.head)
    out.push({
      row: main,
      project: t.project,
      repo: t.repo,
      base: own?.base ?? t.target_branch,
      baseCommit,
      head: part.head,
      published: part.pushed !== null,
      ...(part.pushed === null && sentPush(db, part.id, t, true) && { sent: part.branch }),
      theirs: theirs(part.branch, part.pushed, PART_PR[part.state] !== undefined),
      picked: picked(main),
    });
  return out;
}

// The main row for a new task, or its new base.
export function saveMainRepo(
  db: Database,
  t: Pick<TaskRef, "id" | "project" | "repo">,
  base: string,
  commit: string | null,
  now = Date.now(),
) {
  const main = db.query(Q.main).get({ task: t.id }) as { id: number } | null;
  if (main) db.query(Q.mainUpdate).run({ id: main.id, base, commit });
  else db.query(Q.mainInsert).run({ task: t.id, project: t.project, repo: t.repo, base, commit, now });
}

// ---------- Resolve (spec.md section 6.16.5) ----------

export type RepoDeps = {
  dataDir: string;
  // null: no Bitbucket URL or token. The app asks only when the commit has gitlinks.
  provider: () => Promise<RepoProvider | null>;
  remote: (project: string, repo: string) => Promise<BranchRemote>;
  long?: LongGit;
  now?: () => number;
};

type Found = {
  project: string | null;
  repo: string | null;
  url: string | null;
  parent: number;
  path: string;
  full: string;
  depth: number;
  access: RepoAccess;
  reason: string | null;
  base: string | null;
  pinned: string;
  source: number | null;
};

// The base branch of a submodule: the default branch of Bitbucket, else the remote HEAD (spec.md section 6.16.3).
export async function baseOf(p: RepoProvider, deps: RepoDeps, project: string, repo: string, remote: BranchRemote): Promise<string> {
  try {
    return await p.defaultBranch(project, repo);
  } catch {
    return remoteHead(deps.dataDir, remote, deps.long);
  }
}

// Fetches the branches that hold pinned: the base branch first, then all heads (spec.md section 6.16.5, Fetch). A fetch by commit ID
// is not used. Returns the cache, or null when no branch holds pinned.
async function fetchPinned(
  deps: Pick<RepoDeps, "dataDir" | "remote" | "long">,
  task: number,
  project: string,
  repo: string,
  base: string,
  pinned: string,
) {
  const remote = await deps.remote(project, repo);
  const ns = `refs/rl/task/${task}/sub`;
  const cache = await fetchInto(deps.dataDir, project, repo, remote, [`+refs/heads/${base}:${ns}/base`], deps.long);
  const { env } = gitSetup(longPath(deps.dataDir));
  const has = async () =>
    (await git([`--git-dir=${cache}`, "rev-parse", "--verify", "--quiet", `${pinned}^{commit}`], { env }).catch(() => "")).trim() ===
    pinned;
  if (!(await has())) await fetchInto(deps.dataDir, project, repo, remote, [`+refs/heads/*:${ns}/heads/*`], deps.long);
  if (!(await has())) return null;
  // The ref keeps the pinned commit from gc while the task lives.
  await locked(cache, () => git([`--git-dir=${cache}`, "update-ref", `refs/rl/task/${task}/pin/${pinned}`, pinned], { env }));
  return cache;
}

const gitlink = async (cache: string, env: Record<string, string>, commit: string, path: string) =>
  /^160000 commit ([0-9a-f]{40}(?:[0-9a-f]{24})?)\t/.exec(
    await git([`--git-dir=${cache}`, "--literal-pathspecs", "ls-tree", "--full-tree", commit, "--", path], { env }),
  )?.[1] ?? null;

// The commit of each mapped submodule when the main repository is at commit, per row ID. heads: the commit of a submodule that
// continues a branch, where its nested submodules take their gitlinks. A commit that differs from its row is fetched.
export async function pinsAt(
  deps: Pick<RepoDeps, "dataDir" | "remote" | "long">,
  t: TaskRef,
  rows: readonly TaskRepoRow[],
  commit: string,
  heads: ReadonlyMap<number, string> = new Map(),
): Promise<Map<number, string>> {
  const dataDir = longPath(deps.dataDir);
  const { env } = gitSetup(dataDir);
  const pins = new Map<number, string>();
  // taskRepos lists each parent before its submodules.
  for (const r of rows) {
    const parent = rows.find((x) => x.id === r.parent);
    if (r.role !== "submodule" || r.access === "none" || !parent || !r.path || replaced(rows, r)) continue;
    const from = parent.role === "main" ? commit : (heads.get(parent.id) ?? pins.get(parent.id));
    const up = sourceOf(rows, parent);
    const src = sourceOf(rows, r);
    if (!from || !up.project || !up.repo || !src.project || !src.repo) continue;
    const pin = await gitlink(cachePath(dataDir, { project: up.project, repo: up.repo, id: t.id }), env, from, r.path);
    if (!pin) continue;
    if (pin !== r.pinned && !(await fetchPinned(deps, t.id, src.project, src.repo, src.base_branch ?? t.target_branch, pin)))
      throw new WorkspaceError(
        `${fullPath(rows, r)} points at commit ${pin.slice(0, 10)}, which is on no branch of ${src.project}/${src.repo}. Push it to a branch there, then resume.`,
      );
    pins.set(r.id, pin);
  }
  return pins;
}

// True when one of commits, the base and the head of a part, has the submodule of the row, or its first-level parent. An added
// repository is in every part.
export async function usesRow(dataDir: string, t: TaskRef, rows: readonly TaskRepoRow[], r: TaskRepoRow, commits: readonly string[]) {
  if (r.role !== "submodule") return true;
  const path = fullPath(rows, r);
  const top = rows.find((x) => x.role === "submodule" && x.depth === 1 && (path === x.path || path.startsWith(`${x.path}/`)))?.path ?? path;
  const { env } = gitSetup(longPath(dataDir));
  const cache = cachePath(longPath(dataDir), { project: t.project, repo: t.repo, id: t.id });
  for (const c of commits) if (await gitlink(cache, env, c, top)) return true;
  return false;
}

// Reads the gitlinks of the main repository at head, maps and fetches each submodule, writes the task_repo rows, and returns the
// folders of the task snapshot. The main cache already holds head. Nothing goes to a URL of another server. After the first approval
// ("Add to plan") the rows stay, because a delete takes their task_pr rows with it, and an added repository keeps its base commit. The
// snapshot has the new base head of an added repository, because the next part starts there (startPart in loop.ts).
export async function resolveTaskRepos(db: Database, deps: RepoDeps, t: TaskRef, head: string): Promise<SnapshotRepo[]> {
  const now = deps.now ?? Date.now;
  const dataDir = longPath(deps.dataDir);
  const { env } = gitSetup(dataDir);
  const mainCache = cachePath(dataDir, { project: t.project, repo: t.repo, id: t.id });
  const top = await readGitlinks(mainCache, env, head);
  const found: Found[] = [];
  const caches = new Map<number, string>();
  const kept = new Map(
    (db.query(Q.subBases).all({ task: t.id }) as { project: string; repo: string; base_branch: string | null }[]).map((r) => [
      `${r.project}/${r.repo}`,
      r.base_branch,
    ]),
  );
  const adds = db.query(Q.added).all({ task: t.id }) as TaskRepoRow[];
  if (top.length) {
    const p = await deps.provider();
    if (!p) throw new WorkspaceError("Configure the Bitbucket URL and token first.");
    const main = await p.repository(t.project, t.repo);
    const hosts = serverHosts(p, main);
    // -1: the main repository.
    const seen = new Map<string, number>([[`${main.project}/${main.slug}`, -1]]);
    // -2 and below: a repository that the user added. Its row and the work of the parts there stay, and the submodule is a read-only copy.
    for (const [i, r] of adds.entries()) if (r.project && r.repo) seen.set(`${r.project}/${r.repo}`, -2 - i);
    const place = (at: number) => (at === -1 ? "." : at < 0 ? fullPath([], adds[-2 - at] as TaskRepoRow) : (found[at] as Found).full);
    const http = (r: RepoInfo) => r.clone.find((c) => c.name === "http")?.href ?? "";
    let readable: RepoInfo[] | null = null;
    const walk = async (parent: number, parentUrl: string, depth: number, prefix: string, links: Gitlink[]) => {
      for (const l of [...links].sort((a, b) => (a.path < b.path ? -1 : 1))) {
        const full = prefix ? `${prefix}/${l.path}` : l.path;
        const row: Found = {
          project: null,
          repo: null,
          url: l.url === null ? null : withoutUser(l.url),
          parent,
          path: l.path,
          full,
          depth,
          access: "none",
          reason: REPO_REASON.noMatch,
          base: null,
          pinned: l.pinned,
          source: null,
        };
        found.push(row);
        const at = found.length - 1;
        if (l.url === null) continue;
        const m = await mapRepoUrl(p, hosts, parentUrl, l.url, async () => (readable ??= (await p.readableRepos()).repos));
        if (m.otherServer) {
          row.reason = REPO_REASON.otherServer;
          continue;
        }
        if (!m.url) continue;
        row.url = m.url;
        const info = m.info;
        if (!info) continue;
        const k = `${info.project}/${info.slug}`;
        const first = seen.get(k);
        if (first !== undefined) {
          row.access = "read";
          row.reason = REPO_REASON.twice(place(first));
          row.source = first;
        } else {
          seen.set(k, at);
          row.project = info.project;
          row.repo = info.slug;
          const write = depth === 1 && (await canWrite(p, info, now()));
          row.access = write ? "edit" : "read";
          row.reason = write ? null : depth === 1 ? REPO_REASON.noWrite : REPO_REASON.nested;
        }
        const own = first === undefined ? info : null;
        const src =
          first === undefined || first < -1
            ? { project: info.project, repo: info.slug }
            : first < 0
              ? { project: t.project, repo: t.repo }
              : found[first];
        const project = src?.project as string;
        const repo = src?.repo as string;
        const picked = own ? kept.get(k) : null;
        let cache: string | null | undefined;
        if (picked) {
          row.base = picked;
          // A kept base that is gone on the server falls back to the default branch.
          cache = await fetchPinned(deps, t.id, project, repo, picked, l.pinned).catch(() => undefined);
        }
        if (cache === undefined) {
          row.base = await baseOf(p, deps, project, repo, await deps.remote(project, repo));
          cache = await fetchPinned(deps, t.id, project, repo, row.base, l.pinned);
        }
        if (!cache) {
          Object.assign(row, { access: "none", reason: REPO_REASON.noBranch, project: null, repo: null, source: null });
          if (own) seen.delete(k);
          continue;
        }
        caches.set(at, cache);
        // A repository that is in the task a second time does not repeat its submodules, so a cycle ends.
        if (own) await walk(at, http(own), depth + 1, full, await readGitlinks(cache, env, l.pinned));
      }
    };
    await walk(-1, http(main), 1, "", top);
  }
  // spec.md section 6.16.5, Fetch: an added repository fetches its base branch into its own cache. Its base head is the start of the
  // task branch there.
  const approved = db.query(Q.approved).get({ task: t.id }) !== null;
  const added: { id: number; full: string; cache: string; head: string; base: string }[] = [];
  for (const r of adds) {
    if (!r.project || !r.repo || !r.base_branch) continue;
    const ref = `refs/rl/task/${t.id}/added/${r.id}`;
    const remote = await deps.remote(r.project, r.repo);
    const cache = await fetchInto(deps.dataDir, r.project, r.repo, remote, [`+refs/heads/${r.base_branch}:${ref}`], deps.long);
    const at = (await git([`--git-dir=${cache}`, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { env }).catch(() => "")).trim();
    if (!HASH.test(at)) throw new WorkspaceError(`${r.base_branch} has no commit in ${r.project}/${r.repo}.`);
    added.push({ id: r.id, full: fullPath([], r), cache, head: at, base: (approved && r.base_commit) || at });
  }
  db.transaction(() => {
    saveMainRepo(db, t, t.target_branch, head, now());
    for (const a of added) db.query(Q.addedBase).run({ id: a.id, commit: a.base });
    if (!approved) db.query(Q.dropSubs).run({ task: t.id });
    const mainId = (db.query(Q.main).get({ task: t.id }) as { id: number }).id;
    const live = db.query(Q.live).get({ task: t.id }) !== null;
    const rest = db.query(Q.subs).all({ task: t.id }) as TaskRepoRow[];
    const take = (same: (r: TaskRepoRow) => boolean) => {
      const i = rest.findIndex(same);
      return i < 0 ? undefined : rest.splice(i, 1)[0];
    };
    // The repository names a row. Without one, the place does.
    const byRepo = found.map((f) => (f.repo === null ? undefined : take((r) => r.project === f.project && r.repo === f.repo)));
    const ids: number[] = [];
    for (const [k, f] of found.entries()) {
      const parent = f.parent < 0 ? mainId : (ids[f.parent] as number);
      const old =
        byRepo[k] ?? take((r) => r.parent === parent && r.path === f.path && (r.project === null || f.reason === REPO_REASON.noBranch));
      if (old && live) {
        if (old.reason === REPO_REASON.left) setAccess(db, old.id, old.access, f.reason);
        ids.push(old.id);
        continue;
      }
      const row = {
        project: f.project,
        repo: f.repo,
        url: f.url,
        parent,
        path: f.path,
        depth: f.depth,
        access: f.access,
        reason: f.reason,
        base: f.base,
        commit: f.access === "none" ? null : f.pinned,
        pinned: f.pinned,
        source:
          f.source === null
            ? null
            : f.source < -1
              ? (adds[-2 - f.source] as TaskRepoRow).id
              : f.source < 0
                ? mainId
                : (ids[f.source] as number),
      };
      if (old) db.query(Q.subUpdate).run({ ...row, id: old.id });
      ids.push(old?.id ?? (db.query(Q.insert).get({ ...row, task: t.id, now: now() }) as { id: number }).id);
    }
    for (const r of rest) setAccess(db, r.id, r.access, REPO_REASON.left);
  })();
  return [
    ...found.flatMap((f, i) => {
      const cache = caches.get(i);
      return cache && f.access !== "none" ? [{ path: f.full, cache, commit: f.pinned }] : [];
    }),
    ...added.map((a) => ({ path: a.full, cache: a.cache, commit: a.head })),
  ];
}

// context/repos.md (spec.md section 6.16.5): each repository with its path, access, base branch, and reason. Untrusted data: the paths
// and names come from the repositories.
export function reposFile(rows: readonly TaskRepoRow[]): { name: string; text: string } {
  const out = ["# Repositories of the task", "", "Only a repository with access edit may change. The path starts at ./repo.", ""];
  for (const r of rows) {
    const name = r.project && r.repo ? `${r.project}/${r.repo}` : (r.url ?? "unknown");
    const path = r.role === "main" ? "." : fullPath(rows, r);
    out.push(`- ${path}: ${name} · access ${r.access} · base ${r.base_branch ?? "none"}${r.reason ? ` · ${r.reason}` : ""}`);
  }
  return { name: "repos.md", text: `${out.join("\n")}\n` };
}
