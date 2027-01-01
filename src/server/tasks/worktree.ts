// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The app-owned worktree of one task part (docs/plans/review-v2/spec.md section 6.8, design.md section 5.5 "Git and Bitbucket").
// <dataDir>/tasks/<db stem>/<task ID>/part-<n>/ is the cwd of a Claude step: repo/ is the worktree, context/ holds the step files.
// The task folder also holds patches/. The worktree comes from the bare cache of the repository, never from the user's clone.
import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { copyFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { BRANCH_SUFFIX_MAX, type TaskCommand } from "../../shared/task";
import { dbStem } from "../context/attachments";
import { log } from "../log";
import { removePath, removePathSync } from "../remove";
import { GitError, git, gitEnv, gitFailed, worktreeConfig } from "../review/git";
import {
  type BranchRemote,
  cachePath,
  freeEntry,
  gitSetup,
  guardGitLink,
  keepEntry,
  locked,
  longPath,
  makeGitLink,
  noUrl,
  ownCommon,
  pruneWorktrees,
  WorkspaceError,
} from "../review/workspace";
import { changedPaths, inTheWay, moveText, others, settleMoves } from "./move";
import { ADDED_ROOT, fullPath, partStart, replaced, savePartStart, sourceOf, type TaskRepoRow } from "./repos";

// spec.md section 6.8: the sparse patterns of a task worktree, in this order. The matching paths are absent on disk, and a commit keeps
// them unchanged.
export const SPARSE = [
  "/*",
  "!/.claude/",
  "!**/.claude/",
  "!/.mcp.json",
  "!**/.mcp.json",
  "!/.codegraph/",
  "!**/CLAUDE.md",
  "!**/CLAUDE.local.md",
  "!**/AGENTS.md",
  "!/.gitmodules",
  "!/.githooks/",
  "!/.husky/",
];
// A name that exists gets -2, -3, and so on (spec.md section 6.16.4). The search stops here.
const MAX_SUFFIX = BRANCH_SUFFIX_MAX;
const HEAD = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const LS_REMOTE_MS = 60_000;

export type Worktree = {
  // The cwd of a Claude step. It holds repo/ and context/.
  dir: string;
  repo: string;
  context: string;
  // <cache>/worktrees/<name>: the git folder of the worktree. git gets it in --git-dir, so repo/.git is never read. repo/.git is a link
  // to it, for the git calls of the project tools (fix-setup-checks.md section 3.2).
  admin: string;
  cache: string;
  branch: string;
  // The env of every git call in the worktree: the isolated config, and a hooks path that no folder can have.
  env: Record<string, string>;
};

// part-session.md section 2.19: the task card of a small plan sits in the part folder, beside repo/. git never holds it.
export const CARD = "card.md";
export const cardPath = (wt: Pick<Worktree, "dir">) => join(wt.dir, CARD);

const norm = (p: string) => {
  const r = resolve(p).replaceAll("\\", "/");
  return process.platform === "win32" ? r.toLowerCase() : r;
};

// POSIX gives ENOTDIR for a path below a file, and throwIfNoEntry covers ENOENT only.
export function statOf(file: string) {
  try {
    return lstatSync(file, { throwIfNoEntry: false });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOTDIR") return undefined;
    throw e;
  }
}

// true: p is root or a path under root.
export function inside(root: string, p: string) {
  const r = relative(root, p);
  return !r.startsWith(`..${sep}`) && r !== ".." && !isAbsolute(r);
}

// The real path of p: the nearest folder that exists goes through realpath, so a link, a junction, and a Windows 8.3 name resolve.
export function realOf(p: string): string {
  let head = p;
  const rest: string[] = [];
  while (!existsSync(head)) {
    const up = dirname(head);
    if (up === head) return p;
    rest.unshift(basename(head));
    head = up;
  }
  try {
    return join(realpathSync.native(head), ...rest);
  } catch {
    return p;
  }
}

// The real path, because git writes real paths and Claude Code reports them. The tasks folder can be a link to another drive.
export const tasksRoot = (dataDir: string) => longPath(join(longPath(dataDir), "tasks"));
export const taskDir = (dataDir: string, db: Database, task: number) => join(tasksRoot(dataDir), dbStem(db), String(task));
export const partDir = (dataDir: string, db: Database, task: number, ord: number) => join(taskDir(dataDir, db, task), `part-${ord}`);
export const copiesDir = (dataDir: string, db: Database, task: number) => join(taskDir(dataDir, db, task), "patches");
export const patchFile = (dataDir: string, db: Database, task: number, step: number) => join(copiesDir(dataDir, db, task), `${step}.patch`);

// The Task view shows the same name before the build (PlanTab.tsx).
export { branchName, slug } from "../../shared/task";

const lsError = (e: unknown, remote: BranchRemote) => {
  let m = noUrl((e as Error).message);
  for (const [, v] of remote.config) if (v) m = m.replaceAll(v, "[redacted]");
  return new WorkspaceError(m, e instanceof GitError && e.stopped);
};

// The answer depends only on the name, so git checks each valid name one time per process.
const validNames = new Set<string>();
async function checkBranchName(name: string, env: Record<string, string>) {
  if (validNames.has(name)) return;
  await git(["check-ref-format", "--branch", name], { env }).catch(() => {
    throw new WorkspaceError(`${name} is not a valid branch name.`);
  });
  validNames.add(name);
}

// The remote branches name and name-* of each name with their heads (`git ls-remote --heads`). paths: also the branches whose path
// blocks a name (pathBlock), in the same call.
export async function remoteBranches(
  dataDir: string,
  remote: BranchRemote,
  names: string | readonly string[],
  paths = false,
  signal?: AbortSignal,
): Promise<Map<string, string>> {
  const { empty, env } = gitSetup(longPath(dataDir));
  const list = typeof names === "string" ? [names] : names;
  for (const name of list) await checkBranchName(name, env);
  let out: string;
  try {
    const refs = list.flatMap((name) => {
      const parts = name.split("/");
      const blocks = paths ? [...parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/")), `${name}/*`] : [];
      return [name, `${name}-*`, ...blocks].map((r) => `refs/heads/${r}`);
    });
    out = await git(["ls-remote", "--heads", "--end-of-options", remote.url, ...new Set(refs)], {
      env: gitEnv(empty, remote.config),
      timeoutMs: LS_REMOTE_MS,
      ...(signal && { signal }),
    });
  } catch (e) {
    throw lsError(e, remote);
  }
  const heads = new Map<string, string>();
  for (const l of out.split("\n")) {
    const m = /^([0-9a-f]{40}(?:[0-9a-f]{24})?)\trefs\/heads\/(.+)$/.exec(l.trimEnd());
    if (m) heads.set(m[2] as string, m[1] as string);
  }
  return heads;
}

// git refs.c refs_verify_refname_available: refs are paths, so a branch "a" blocks "a/b", and "a/b/c" blocks "a/b". The first branch
// of heads that blocks name, else null.
export const pathBlock = (name: string, heads: Iterable<string>): string | null => {
  for (const h of heads) if (name.startsWith(`${h}/`) || h.startsWith(`${name}/`)) return h;
  return null;
};

// The first of name-<from>, ..., name-99 (name itself for from 1) that taken does not hold, also not as the folder of a branch. A branch
// above name blocks each of them, so it does not count here.
export function firstFree(name: string, taken: ReadonlySet<string>, from = 1): string {
  for (let i = from; i <= MAX_SUFFIX; i++) {
    const n = i === 1 ? name : `${name}-${i}`;
    if (!taken.has(n) && ![...taken].some((t) => t.startsWith(`${n}/`))) return n;
  }
  throw new WorkspaceError(`The branch names ${name} to ${name}-${MAX_SUFFIX} are all taken.`);
}

type BranchTask = { dataDir: string; db: Database; task: number };
type Holder = { admin: string; repo: string; task: number | null; gone: boolean };

// The folders that hold a branch of a cache. A paused rebase holds its branch with a detached HEAD (git worktree.c,
// is_worktree_being_rebased). A folder that is gone holds its branch only with the mark of keepEntry: without it, the prune before
// `git worktree add` deletes the entry. task: null when the folder is not in the tasks folder of this database. gone: the folder is not
// there or is empty, as in openWorktree.
function holdersOf(i: BranchTask, cache: string, branch: string): Holder[] {
  const root = join(cache, "worktrees");
  const own = join(tasksRoot(i.dataDir), dbStem(i.db));
  const read = (...p: string[]) => {
    try {
      return readFileSync(join(...p), "utf8").trim();
    } catch {
      return "";
    }
  };
  const ref = `refs/heads/${branch}`;
  return (existsSync(root) ? readdirSync(root) : []).flatMap((n) => {
    const admin = join(root, n);
    if (read(admin, "HEAD") !== `ref: ${ref}` && !REBASES.some((f) => read(admin, f, "head-name") === ref)) return [];
    const link = read(admin, "gitdir");
    if (!link || (!existsSync(link) && !existsSync(join(admin, "locked")))) return [];
    const repo = resolve(dirname(link));
    const at = realOf(repo);
    // A task folder can be a link, so its real path can be outside own.
    const id =
      dirsIn(own).find((t) => /^\d+$/.test(t) && inside(realOf(join(own, t)), at)) ??
      /^(\d+)\/part-\d+\//.exec(relative(realOf(own), at).replaceAll("\\", "/"))?.[1];
    return [{ admin, repo, task: id === undefined ? null : Number(id), gone: !dirsIn(repo).length }];
  });
}
const REBASES = ["rebase-merge", "rebase-apply"];

const keyOf = (db: Database, id: number | null) =>
  db.query("SELECT key, state IN ('done', 'failed') AS ended FROM task WHERE id = $id").get({ id }) as {
    key: string;
    ended: number;
  } | null;

// The sentence when a holder is not an ended task of the app, else null. The app never changes such a folder. A task worktree
// (only it has hooks) of no known task whose folder is gone stops nothing: after a move of the data folder, each old entry is one.
function heldText(i: BranchTask, held: readonly Holder[], branch: string): string | null {
  for (const h of held) {
    if (h.task === null && !(h.gone && existsSync(hooksDir(h))))
      return `The folder ${h.repo} holds ${branch}, and no task made that folder. Start a new branch, or put that folder on another branch.`;
    const t = h.task === i.task ? null : keyOf(i.db, h.task);
    if (t && !t.ended) return `The open task ${t.key} works on ${branch}. Finish or abandon ${t.key} first, or start a new branch.`;
  }
  return null;
}

// git allows a branch in one worktree only. The folder of an ended task gives the branch away: its HEAD names the commit and no branch.
// No file, no index, no merge, and no commit there changes, and a stash is in the cache. One ref write does it, so an app end leaves no
// half state.
async function releaseBranch(i: BranchTask, cache: string, branch: string, env: Record<string, string>) {
  const held = holdersOf(i, cache, branch);
  const stop = heldText(i, held, branch);
  if (stop) throw new WorkspaceError(stop);
  for (const h of held) {
    const { gone } = h;
    if (h.task === i.task && !gone) continue;
    // git needs a work folder that exists. These commands touch no file in it.
    const wt: Worktree = { dir: dirname(h.repo), repo: gone ? h.admin : h.repo, context: "", admin: h.admin, cache, branch, env };
    if (gone) ownCommon(cache, h.admin);
    // A paused merge stays as it is, so only the rebase counts.
    const aside = (await keepAutostash(wt, REBASE_AUTOSTASH)).map((c) => asideNote(h.repo, c));
    await detach(wt, gone);
    const index = h.task === null && existsSync(join(h.admin, "index"));
    if (index && !(await holds((args) => wtGit(wt, args), ["diff-index", "--cached", "--quiet", "HEAD"])))
      aside.push(
        `The folder ${h.repo} is not there now, and the app cannot tell which task had it. The app could not take over the content that was staged there. It is still in the git data of that folder: ${h.admin}.`,
      );
    const told: string[] = [];
    if (h.task !== i.task && h.task !== null) {
      const who = keyOf(i.db, h.task)?.key;
      told.push(
        `This task continues on ${branch}. ${who ? `The ended task ${who}` : "An ended task"} had that branch in the folder ${h.repo}. ${gone ? "That folder is not there now. When it comes back, it is on no branch." : "The folder keeps all its files, but it is on no branch now."}`,
      );
    }
    if (!told.length && !aside.length) continue;
    const step = i.db
      .query("SELECT id FROM task_step WHERE task = $task ORDER BY state IN ('waiting', 'running'), id DESC LIMIT 1")
      .get({ task: i.task }) as { id: number } | null;
    noteCopy({ db: i.db, task: i.task, ord: 0, step: step?.id }, [...told, ...aside], aside);
  }
}

// Takes a worktree off its branch, and ends a paused rebase, which holds the branch too.
async function detach(wt: Worktree, gone: boolean) {
  // git-rebase(1): --quit leaves HEAD, the index, and the files as they are.
  const quit = async () => {
    if (REBASES.some((f) => existsSync(join(wt.admin, f, "head-name")))) await wtGit(wt, ["rebase", "--quit"]);
  };
  try {
    await quit();
    await wtGit(wt, ["update-ref", "--no-deref", "HEAD", await headOf(wt)]);
  } catch (e) {
    if (!gone) throw e;
    // A power loss can leave an empty HEAD or a HEAD.lock. No git command works with an empty HEAD, and nobody can repair a folder that
    // is gone. The branch has the commit that HEAD named before the rebase.
    log(`Could not take ${wt.repo} off its branch with git: ${noUrl((e as Error).message)}`);
    const tip = () => git([`--git-dir=${wt.cache}`, "rev-parse", "--verify", `refs/heads/${wt.branch}^{commit}`], { env: wt.env });
    writeFileSync(join(wt.admin, "HEAD"), `${(await headOf(wt).catch(tip)).trim()}\n`);
    await quit();
  }
}

const REBASE_AUTOSTASH = REBASES.map((f) => `${f}/autostash`);
const AUTOSTASH = [...REBASE_AUTOSTASH, "MERGE_AUTOSTASH"];
// git-rebase(1) and git-merge(1), --autostash (also rebase.autoStash and merge.autoStash): the changes that were not committed are in a
// commit that only these files name. Call it before the app deletes or resets a paused operation. It puts the commits into refs/stash,
// because git applies them only at a regular end. Returns them. A commit that the cache does not have cannot come back.
async function keepAutostash(wt: Worktree, files = AUTOSTASH): Promise<string[]> {
  const kept: string[] = [];
  // <cache>/worktrees/<name>. Not in the worktree: an entry can have a broken HEAD. Not wt.cache: subOf keeps the one of its parent.
  const cache = resolve(longPath(wt.admin), "..", "..");
  const c = (args: string[]) => git([`--git-dir=${cache}`, `--work-tree=${cache}`, ...args], { env: wt.env, cwd: cache });
  for (const f of files) {
    const file = join(wt.admin, f);
    const commit = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
    if (!HEAD.test(commit) || !(await holds(c, ["rev-parse", "--verify", "--quiet", `${commit}^2^{commit}`]))) continue;
    await c(["stash", "store", "-q", "-m", "autostash", commit]);
    rmSync(file);
    kept.push(commit);
  }
  return kept;
}
// The folder itself can go, for example with a skipped part.
const asideNote = (repo: string, commit: string) =>
  `A paused rebase or merge in the folder ${repo} had put changes aside. They are in the git stash now. To get them, run git stash apply ${commit.slice(0, 12)} in a task folder of the same repository.`;
const asideNotes = async (wt: Worktree) => (await keepAutostash(wt)).map((c) => asideNote(wt.repo, c));

const localHead = async (c: (args: string[]) => Promise<string>, name: string) =>
  (await c(["rev-parse", "--verify", "--quiet", `refs/heads/${name}^{commit}`]).catch(() => "")).trim();
const holds = (c: (args: string[]) => Promise<string>, args: string[]) =>
  c(args).then(
    () => true,
    () => false,
  );
const aheadText = (name: string) => `The app copy of ${name} has commits that the server does not have. Start a new branch.`;

// The cache branch goes to head. A cache branch with commits that head does not hold stays, and the call throws: the app never drops
// commits. The caller holds the lock of the cache.
async function moveBranch(i: BranchTask, cache: string, name: string, head: string, env: Record<string, string>) {
  const c = (args: string[]) => git([`--git-dir=${cache}`, ...args], { env });
  const local = await localHead(c, name);
  if (local && local !== head && !(await holds(c, ["merge-base", "--is-ancestor", local, head]))) throw new WorkspaceError(aheadText(name));
  await releaseBranch(i, cache, name, env);
  await c(["update-ref", `refs/heads/${name}`, head, local]);
}

// spec.md section 6.16.4, Continue: the remote branch goes into the cache as refs/heads/<name>. Returns the fetched head, the lease of
// the first push.
export async function takeRemoteBranch(i: BranchTask, cache: string, remote: BranchRemote, name: string): Promise<string> {
  const { empty, env } = gitSetup(longPath(i.dataDir));
  const ref = `refs/rl/task/${i.task}/remote`;
  return locked(cache, async () => {
    try {
      // A task ref, so the fetch never moves a branch of the cache.
      await git([`--git-dir=${cache}`, "fetch", "--no-tags", "--end-of-options", remote.url, `+refs/heads/${name}:${ref}`], {
        env: gitEnv(empty, remote.config),
        timeoutMs: LS_REMOTE_MS,
      });
    } catch (e) {
      throw lsError(e, remote);
    }
    const head = (await git([`--git-dir=${cache}`, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { env }).catch(() => "")).trim();
    if (!HEAD.test(head)) throw new WorkspaceError(`The server has no branch ${name}.`);
    await moveBranch(i, cache, name, head, env);
    return head;
  });
}

// Continue in a repository whose server has no such branch: a branch that an ended task left in the cache goes to the start commit.
export async function takeLocalBranch(i: BranchTask, cache: string, name: string, start: string) {
  const { env } = gitSetup(longPath(i.dataDir));
  await locked(cache, async () => {
    if (await localHead((a) => git([`--git-dir=${cache}`, ...a], { env }), name)) await moveBranch(i, cache, name, start, env);
  });
}

// Why a task cannot continue on a branch, for the plan approval, else null. It changes nothing. head: the server head of the branch, or
// the start commit. A head that the cache does not have yet refuses nothing: the part start fetches it and checks again.
export async function whyHeld(i: BranchTask, at: { project: string; repo: string }, name: string, head: string): Promise<string | null> {
  const cache = cachePath(longPath(i.dataDir), { ...at, id: i.task });
  if (!existsSync(join(cache, "HEAD"))) return null;
  const { env } = gitSetup(longPath(i.dataDir));
  const c = (args: string[]) => git([`--git-dir=${cache}`, ...args], { env });
  const stop = heldText(i, holdersOf(i, cache, name), name);
  if (stop) return stop;
  const local = await localHead(c, name);
  if (!local || local === head || !(await holds(c, ["cat-file", "-e", `${head}^{commit}`]))) return null;
  return (await holds(c, ["merge-base", "--is-ancestor", local, head])) ? null : aheadText(name);
}

// git merge-base of a with b in the cache, or null when they share no history. More commits in b: the newest commit of a that one of them
// holds.
export async function mergeBase(dataDir: string, cache: string, a: string, ...b: string[]): Promise<string | null> {
  const { env } = gitSetup(longPath(dataDir));
  const out = await git([`--git-dir=${cache}`, "merge-base", a, ...b], { env }).catch(() => "");
  return HEAD.test(out.trim()) ? out.trim() : null;
}

// The first of name, name-2, name-3, ... that neither the remote (`git ls-remote --heads`) nor the cache has as a branch.
export async function freeBranch(dataDir: string, cache: string, remote: BranchRemote, name: string): Promise<string> {
  return firstFree(name, await takenBranches(dataDir, cache, remote, name));
}

// The branches name and name-* of the remote and of the cache, and the remote branches whose path blocks name.
export async function takenBranches(dataDir: string, cache: string, remote: BranchRemote, name: string): Promise<Set<string>> {
  const { env } = gitSetup(longPath(dataDir));
  const taken = new Set((await remoteBranches(dataDir, remote, name, true)).keys());
  const local = existsSync(join(cache, "HEAD"))
    ? (
        await git([`--git-dir=${cache}`, "for-each-ref", "--format=%(refname:lstrip=2)", `refs/heads/${name}`, `refs/heads/${name}-*`], {
          env,
        })
      )
        .split("\n")
        .filter(Boolean)
    : [];
  for (const b of local) taken.add(b);
  return taken;
}

// git in the worktree. --git-dir and --work-tree name both folders, so a changed repo/.git cannot point git at another repository.
// git(1) GIT_OPTIONAL_LOCKS=0: a read such as git status does not refresh and write the index. A write still takes its lock.
// git(1) GIT_REFLOG_ACTION names the program that moved a ref, and git writes it before the message of the reflog entry (handWork).
const REFLOG = "rl";
const OWN_MOVE = /^rl\b/;
export function wtGit(wt: Worktree, args: string[], o: { stdin?: string; extra?: Record<string, string>; signal?: AbortSignal } = {}) {
  return git([`--git-dir=${wt.admin}`, `--work-tree=${wt.repo}`, "--literal-pathspecs", ...args], {
    env: { ...wt.env, GIT_OPTIONAL_LOCKS: "0", GIT_REFLOG_ACTION: REFLOG, ...o.extra },
    cwd: wt.repo,
    ...(o.stdin !== undefined && { stdin: o.stdin }),
    ...(o.signal && { signal: o.signal }),
  });
}

// git that blocks, for the restart recovery inside a database transaction (tasks.ts recoverTasks). The recovery only compares, apart
// from the put-back of a cut repair run (fix-setup-checks.md section 5.2). GIT_OPTIONAL_LOCKS=0 as in wtGit.
const SYNC_MS = 60_000;
export function gitSync(args: string[], env: Record<string, string>, cwd?: string, stdin?: string): string {
  const p = Bun.spawnSync(["git", ...args], {
    env: { ...env, GIT_OPTIONAL_LOCKS: "0" },
    cwd,
    stdin: stdin === undefined ? "ignore" : Buffer.from(stdin),
    stdout: "pipe",
    stderr: "pipe",
    timeout: SYNC_MS,
    killSignal: "SIGKILL",
  });
  if (p.exitCode !== 0) {
    const cmd = args.find((a) => !a.startsWith("-") && !a.includes("=")) ?? "";
    throw new GitError(gitFailed(cmd, p.exitCode ?? p.signalCode, p.stderr.toString()));
  }
  return p.stdout.toString();
}

export const wtGitSync = (wt: Worktree, args: string[], o: { stdin?: string; extra?: Record<string, string> } = {}) =>
  gitSync(
    [`--git-dir=${wt.admin}`, `--work-tree=${wt.repo}`, "--literal-pathspecs", ...args],
    { ...wt.env, GIT_REFLOG_ACTION: REFLOG, ...o.extra },
    wt.repo,
    o.stdin,
  );

// The git folder of the worktree at repo: the entry of <cache>/worktrees whose gitdir file names repo/.git. The app wrote both files. git
// writes the real path there, and a folder can move behind a link later. The text goes first, because realOf asks the disk per entry.
export function adminOf(cache: string, repo: string): string | null {
  const root = join(cache, "worktrees");
  const entries = dirsIn(root).flatMap((n) => {
    try {
      return [{ admin: join(root, n), at: dirname(readFileSync(join(root, n, "gitdir"), "utf8").trim()) }];
    } catch {
      return [];
    }
  });
  for (const f of [norm, (p: string) => norm(realOf(p))]) {
    const want = f(repo);
    const hit = entries.find((e) => f(e.at) === want);
    if (hit) return hit.admin;
  }
  return null;
}

// true: repo/.git is a link to the git folder of the worktree.
export function gitLinkOk(wt: Pick<Worktree, "repo" | "admin">) {
  const p = join(wt.repo, ".git");
  try {
    return lstatSync(p).isSymbolicLink() && norm(readlinkSync(p)) === norm(wt.admin);
  } catch {
    return false;
  }
}

// true: repo/.git is the gitdir file of the layout before WP-FS1, with the git folder of the worktree. openWorktree replaces it.
export function gitFileOk(wt: Pick<Worktree, "repo" | "admin">) {
  const p = join(wt.repo, ".git");
  try {
    const text = readFileSync(p, "utf8");
    return lstatSync(p).isFile() && /^gitdir: (.+)\r?\n?$/.test(text) && norm(text.slice(8).trim()) === norm(wt.admin);
  } catch {
    return false;
  }
}

// Writes repo/.git again as the link to the git folder. What is in its place goes first (dropGit). A link in the place of the worktree
// folder goes before that, and the files of the index come back: the .git in its target is the one of another repository.
export async function restoreGitLink(wt: Worktree, say: Say = log) {
  const links = linksOn(wt.dir, relative(wt.dir, wt.repo).replaceAll("\\", "/"));
  for (const l of links) if (statOf(join(wt.dir, l))) dropLink(wt.dir, l, say);
  await dropGit(wt, say);
  // A step can delete the folder of a submodule worktree.
  mkdirSync(wt.repo, { recursive: true });
  makeGitLink(wt.admin, join(wt.repo, ".git"));
  if (!links.length) return;
  await wtGit(wt, ["checkout-index", "-q", "-a"]);
  await wtGit(wt, ["sparse-checkout", "reapply"]);
}

// spec.md AC-PRG144: takes away what is in the place of the git link. A link goes without its target. gitrepository-layout(5): a .git
// file holds only the path of a repository. A .git folder can hold commits of the user, so it moves to the patches folder.
export async function dropGit(wt: Worktree, say: Say) {
  const p = join(wt.repo, ".git");
  const st = statOf(p);
  if (!st) return;
  if (!st.isDirectory()) return rm(p, { force: true });
  const to = join(partFiles(wt), ".git");
  await moveAside(p, to).catch((e) => {
    throw copyFailed(e, wt.repo);
  });
  say(`The app moved the .git folder of "${wt.repo}" to "${to}", because the app needs its own .git there. No commit in it is lost.`);
}

// The hooks folder of a part (fix-setup-checks.md section 3.3). A project hook that a build writes to repo/.git/hooks lands here.
export const hooksDir = (wt: Pick<Worktree, "admin">) => join(wt.admin, "hooks");

const dirsIn = (p: string) => {
  try {
    return readdirSync(p);
  } catch {
    return [];
  }
};

// The git folders of the worktrees under dir, with the repo/.git path that each gitdir file names. It reads every cache of
// <dataDir>/git (cachePath), so it finds the main, submodule, and added worktrees of a part with no database row.
export function worktreesUnder(dataDir: string, dir: string): { admin: string; link: string }[] {
  const root = join(dataDir, "git");
  const real = realOf(dir);
  const out: { admin: string; link: string }[] = [];
  for (const project of dirsIn(root))
    for (const c of dirsIn(join(root, project))) {
      const entries = join(root, project, c, "worktrees");
      for (const n of c.endsWith(".git") ? dirsIn(entries) : []) {
        try {
          const link = readFileSync(join(entries, n, "gitdir"), "utf8").trim();
          if (inside(dir, dirname(link)) || inside(real, realOf(dirname(link)))) out.push({ admin: join(entries, n), link });
        } catch {}
      }
    }
  return out;
}

// fix-setup-checks.md section 3.3: empties the hooks folder of each worktree under dir. A link in its place goes without its target.
// Returns the removed paths through repo/.git, from dir.
export function clearHooks(dataDir: string, dir: string): string[] {
  const out: string[] = [];
  for (const w of worktreesUnder(dataDir, dir)) {
    const hooks = hooksDir(w);
    const label = (n: string) => relative(realOf(dir), join(realOf(dirname(w.link)), ".git", "hooks", n)).replaceAll("\\", "/");
    const st = lstatSync(hooks, { throwIfNoEntry: false });
    if (st && (!st.isDirectory() || st.isSymbolicLink())) {
      rmSync(hooks, { force: true });
      out.push(label(""));
    } else
      for (const n of dirsIn(hooks).sort()) {
        removePathSync(join(hooks, n));
        out.push(label(n));
      }
    mkdirSync(hooks, { recursive: true });
  }
  return out;
}

// fix-setup-checks.md section 3.2: an absolute commondir, the hooks folder, the worktree config, then the link. Through the link, the
// relative commondir that git writes names a folder of the part (gate G-FS1). Each write runs only when its value differs, because a
// git call in the worktree can read the file at the same time.
async function linkGitFolder(wt: Worktree, say: Say) {
  // First: a prune of git can run while the link is away.
  keepEntry(wt.admin);
  ownCommon(wt.cache, wt.admin);
  mkdirSync(hooksDir(wt), { recursive: true });
  // GitPython is_git_dir accepts repo/.git only with an objects folder. git ignores it, because objects is a common path.
  mkdirSync(join(wt.admin, "objects"), { recursive: true });
  // A link of an older version is not read-only.
  if (gitLinkOk(wt)) guardGitLink(join(wt.repo, ".git"));
  // The link comes last, so a right link means that an open wrote the config before it. A Claude step cannot keep a change of
  // config.worktree: gitstate.ts puts the file back. This skips one git spawn per open.
  if (gitLinkOk(wt) && existsSync(join(wt.admin, "config.worktree"))) return;
  // git-config(1) --list -z: "key\nvalue" NUL, with the key in lower case. A missing config.worktree fails the list, and the writes
  // below make it again.
  const list = await wtGit(wt, ["config", "--worktree", "--list", "-z"]).catch(() => "");
  const now = new Set(list.split("\0"));
  for (const [k, v] of worktreeConfig(hooksDir(wt)))
    if (!now.has(`${k.toLowerCase()}\n${v}`)) await wtGit(wt, ["config", "--worktree", k, v]);
  if (!gitLinkOk(wt)) await restoreGitLink(wt, say);
}

// fix-setup-checks.md section 3.3: the hooks folder that older versions shared between all parts goes. An empty file takes its path,
// so an old worktree config that still names it finds no hook.
function retireNoHooks(gitDir: string) {
  const p = join(gitDir, "no-hooks");
  const st = lstatSync(p, { throwIfNoEntry: false });
  if (st?.isFile()) return;
  if (st?.isDirectory() && !st.isSymbolicLink()) {
    const names = readdirSync(p);
    if (names.length) log(`Removed the old shared hooks folder ${p}. It held: ${names.join(", ")}.`);
    removePathSync(p);
  } else if (st) rmSync(p, { force: true });
  writeFileSync(p, "");
}

export type WorktreeInput = {
  dataDir: string;
  db: Database;
  project: string;
  repo: string;
  task: number;
  // task_part.ord: the folder part-<ord>.
  ord: number;
  // The local branch of the cache, named like the remote branch. A missing branch starts at base.
  branch: string;
  base: string;
  // A submodule worktree (spec.md section 6.16.5, Worktrees): its folder inside the parent worktree, or part-<ord>/repos/<project>/<slug>
  // for an added repository. Absent: part-<ord>/repo.
  at?: string;
  // Access read: a detached worktree at base. branch is not used.
  detach?: boolean;
  // The ended step whose notes name a copy that the open saves (section 6.8, Copy).
  step?: number;
  // spec.md AC-PRG54: the call changes nothing. A folder that is gone or not on its branch throws OffBranch.
  look?: boolean;
};

export class OffBranch extends WorkspaceError {
  // loose: the HEAD of the folder repo, when it has commits that the branch does not have. rebase: git refuses to leave a paused rebase.
  // wt: the worktree of a task branch whose git data the app can read.
  constructor(
    readonly input: Pick<WorktreeInput, "project" | "repo" | "branch" | "detach">,
    readonly loose: { repo: string; head: string; rebase: boolean } | null = null,
    readonly wt: Worktree | null = null,
  ) {
    super(`The folder of ${input.project}/${input.repo} is not ${input.detach ? "as the app left it" : `on the branch ${input.branch}`}.`);
  }
}

// The worktree of a part: the existing one, or a new one from the branch in the cache (spec.md section 6.14: "The worktree folder is
// gone: Resume makes it again from the branch"). One call per cache runs at a time, because sparse-checkout writes the cache config.
// A folder that is not on its branch goes back to it, and a folder without git data moves aside. Both keep a copy of the work (spec.md
// section 6.8, Copy). Without that copy the call throws and changes nothing.
export async function openWorktree(i: WorktreeInput): Promise<Worktree> {
  mkdirSync(i.dataDir, { recursive: true });
  const dataDir = longPath(i.dataDir);
  const cache = cachePath(dataDir, { project: i.project, repo: i.repo, id: i.task });
  if (!existsSync(join(cache, "HEAD"))) throw new WorkspaceError(`The app has no copy of ${i.project}/${i.repo} yet.`);
  if (!HEAD.test(i.base)) throw new WorkspaceError(`Invalid commit hash: ${i.base}`);
  const { dir: gitDir, empty, env: plain } = gitSetup(dataDir);
  const branch = i.detach ? "" : i.branch;
  if (!i.detach) await checkBranchName(branch, plain);
  if (!i.look) retireNoHooks(gitDir);
  // gitEnv sets its own core.hooksPath, so commits and checkouts of the app run no hook (spec.md section 6.7).
  const env = gitEnv(empty);
  const dir = partDir(dataDir, i.db, i.task, i.ord);
  const repo = i.at ?? join(dir, "repo");
  if (!inside(join(dir, "repo"), repo) && !(repo !== join(dir, ADDED_ROOT) && inside(join(dir, ADDED_ROOT), repo)))
    throw new WorkspaceError(`A submodule path is outside the worktree: ${repo}`);
  const context = join(dir, "context");
  if (i.look) {
    const admin = existsSync(repo) ? adminOf(cache, repo) : null;
    const wt = admin && { dir, repo, context, admin, cache, branch, env };
    const head = wt ? (await wtGit(wt, ["symbolic-ref", "-q", "HEAD"]).catch(() => "")).trim() : "";
    if (!wt || !existsSync(join(wt.admin, "index"))) throw new OffBranch(i);
    if (head === (i.detach ? "" : `refs/heads/${branch}`)) return wt;
    const loose = i.detach ? "" : (await wtGit(wt, ["rev-list", "-1", "HEAD", "--not", `refs/heads/${branch}`]).catch(() => "")).trim();
    const rebase = ["rebase-merge", "rebase-apply"].some((f) => existsSync(join(wt.admin, f)));
    throw new OffBranch(i, loose ? { repo, head: loose, rebase } : null, i.detach ? null : wt);
  }
  mkdirSync(context, { recursive: true });
  const c = (args: string[]) => git([`--git-dir=${cache}`, ...args], { env });
  const patch = join(taskDir(dataDir, i.db, i.task), "patches", `part-${i.ord}.patch`);
  const note = (n: string) => noteCopy(i, [n], [n]);
  return locked(cache, async () => {
    // The .git in the target can be the one of another repository, so the worktree gets a new folder.
    for (const l of linksOn(dir, relative(dir, repo).replaceAll("\\", "/"))) if (statOf(join(dir, l))) dropLink(dir, l, note);
    // An empty folder is a worktree that is gone: a checkout of its parent makes the folder of a submodule again.
    const found = dirsIn(repo).length ? adminOf(cache, repo) : null;
    let off: Worktree | null = null;
    // git writes the index at the end of a checkout, so a cut first checkout leaves none (spec.md AC-PRG146).
    const cut = !!found && !existsSync(join(found, "index"));
    if (found) {
      const wt: Worktree = { dir, repo, context, admin: found, cache, branch, env };
      // A part of an older version has a gitdir file and the shared hooks folder. It moves to the link here, with no checkout.
      await linkGitFolder(wt, note);
      const head = await wtGit(wt, ["symbolic-ref", "-q", "HEAD"]).catch(() => "");
      if (cut) {
        if (!(await holdsMore(wt).catch(() => true))) await removePath(repo);
      } else if (i.detach ? !head.trim() : head.trim() === `refs/heads/${branch}`) return wt;
      else off = wt;
    }
    const has = i.detach ? "" : await c(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`]).catch(() => "");
    if (!has.trim()) {
      const base = await c(["rev-parse", "--verify", "--quiet", `${i.base}^{commit}`]).catch(() => "");
      if (base.trim() !== i.base)
        throw new WorkspaceError(`The base commit ${i.base.slice(0, 12)} is not in the app copy of the repository.`);
      if (!i.detach) await c(["branch", "--no-track", "--end-of-options", branch, i.base]);
    }
    if (!i.detach) await releaseBranch({ ...i, dataDir }, cache, branch, env);
    if (off) {
      const { notes, aside } = await copyOff(off, i, patch, has.trim() || i.base);
      const say = (n: string) => {
        notes.push(n);
        aside.push(n);
      };
      try {
        await backOnBranch(off, i, has.trim() || i.base, say);
        noteCopy(i, [`The folder ${repo} was not on its branch. The app put it back.`, ...notes], aside);
        return off;
      } catch (e) {
        // For example, a killed git left index.lock. The new worktree below needs none of the old git data.
        log(`Task ${i.task}: could not put ${repo} back on its branch: ${noUrl((e as Error).message)}`);
        noteCopy(i, notes, aside);
      }
    }
    // The prune below deletes this git data.
    const old = adminOf(cache, repo);
    if (old) {
      const away: Worktree = { dir, repo, context, admin: old, cache, branch, env };
      ownCommon(cache, old);
      if (!found) await saveAway(away, i, patch, has.trim() || i.base, note);
      await keepModules(away, note);
    }
    // A .git that is a real folder is a repository of the user.
    if (dirsIn(repo).some((n) => n !== ".git" || !!statOf(join(repo, n))?.isDirectory())) {
      const to = filesOf(freePatch(patch));
      await moveAside(repo, to).catch((e) => {
        throw copyFailed(e, repo);
      });
      // The link would show the git data of the next worktree with this name.
      if (linksOn(to, ".git").length) await rm(join(to, ".git"), { force: true });
      note(`The app could not use the git data of the folder ${repo}. It moved the files to ${basename(to)} in the patches folder.`);
    }
    await removePath(repo);
    if (old) freeEntry(old);
    await pruneWorktrees(cache, env);
    await c(["worktree", "add", "--no-checkout", ...(i.detach ? ["--detach", repo, i.base] : [repo, branch])]);
    const admin = adminOf(cache, repo);
    if (!admin) throw new WorkspaceError("git made no worktree entry for the task folder.");
    const wt: Worktree = { dir, repo, context, admin, cache, branch, env };
    // sparse-checkout enables extensions.worktreeConfig, so the --worktree values stay in the git folder of this worktree.
    await wtGit(wt, ["sparse-checkout", "set", "--no-cone", ...SPARSE]);
    await linkGitFolder(wt, note);
    await wtGit(wt, ["checkout", "-q"]);
    return wt;
  });
}

// true: a worktree with no index holds a file that HEAD does not have, or something in the folder of a submodule. A file that the cut
// checkout wrote in part counts too. The temp index leaves the git folder as it is, because a killed git can leave index.lock.
async function holdsMore(wt: Worktree): Promise<boolean> {
  const tmp = mkdtempSync(join(tmpdir(), "rl-index-"));
  try {
    const w = { ...wt, env: { ...wt.env, GIT_INDEX_FILE: join(tmp, "index") } };
    await wtGit(w, ["read-tree", "HEAD"]);
    const onDisk = (p: string) => join(wt.repo, ...p.split("/"));
    if ((await others(w)).length || (await workEntries(w)).some((e) => statOf(onDisk(e.path)))) return true;
    return (await indexRows(w)).some((r) => r.mode === "160000" && dirsIn(onDisk(r.path)).length > 0);
  } finally {
    await removePath(tmp);
  }
}

// The copy of a worktree that is not on its branch. target: the commit that it gets. Returns the sentences for the notes and for the Task
// view.
// shortcut: the patch leaves out the setup files only, not the files of the checks (madeSet is in implement.ts). An equal copy stays one.
async function copyOff(wt: Worktree, i: WorktreeInput, first: string, target: string) {
  try {
    const app = new Set(readSetupMark(wt)?.files ?? []);
    const paths = (await workEntries(wt)).map((e) => e.path).filter((p) => !app.has(p));
    const { moved, patch: made } = await saveTree(wt, freePatch(first), paths);
    const patch = made && oneCopy(first, made);
    const refs = await keepHead(wt, i.task, target, false, i.detach ? "head" : offName(i.ord));
    const lost = refs.map(
      (r) =>
        `The folder ${wt.repo} was not on its branch, and the app put it back. The commits that it had are at ${r}.${i.detach ? "" : ` To get them, run git -C "${wt.repo}" merge ${r}.`}`,
    );
    moved.push(...(await asideNotes(wt)));
    return {
      notes: copyNotes({ patch, moved }, refs),
      aside: [...(patch ? [backNote(wt, patch)] : []), ...moved, ...lost],
    };
  } catch (e) {
    throw copyFailed(e, wt.repo);
  }
}

// keep-worktrees.md WP2: the folder of wt is gone, and the open replaces its git data. The index can hold staged content, and a paused
// rebase can hold a commit, that nothing else has. target: the commit of the new folder. A save that fails does not stop the open,
// because the folder can be gone for ever.
async function saveAway(wt: Worktree, i: WorktreeInput, first: string, target: string, say: Say) {
  if (!existsSync(join(wt.admin, "index"))) return;
  // git needs a work folder that exists. These commands read no file in it.
  const at = { ...wt, repo: wt.admin };
  const gone = `The folder ${wt.repo} was not there, so the app made it again.`;
  try {
    for (const r of await keepHead(at, i.task, target, false, i.detach ? "head" : offName(i.ord)))
      say(`${gone} The commits that only it had are at ${r}.${i.detach ? "" : ` To get them, run git -C "${wt.repo}" merge ${r}.`}`);
    const file = freePatch(first);
    let unmerged: string[] = [];
    const made = await writePatch(at, file, function* (tmp) {
      const index = join(tmp, "index");
      copyIndex(at, index);
      const rows = yield { args: ["ls-files", "--unmerged", "-z"], index };
      unmerged = [
        ...new Set(
          rows
            .split("\0")
            .filter(Boolean)
            .map((r) => r.slice(r.indexOf("\t") + 1)),
        ),
      ];
      return yield* patchOf(index, file, tmp);
    });
    const left = unmerged.length ? [`The app did not save ${listOf(unmerged)}, because a merge conflict was open there.`] : [];
    if (made || left.length) say([gone, ...(made ? [backNote(wt, oneCopy(first, file))] : []), ...left].join(" "));
  } catch (e) {
    say(`${gone} The app could not save the content that was staged there: ${noUrl((e as Error).message)}`);
  }
}

// Puts a worktree back on its branch, or on base when it is detached. A paused merge or rebase ends. The ignored files and the submodule
// worktrees under it stay.
async function backOnBranch(wt: Worktree, i: WorktreeInput, target: string, say: Say) {
  for (const f of SEQUENCER) await removePath(join(wt.admin, f));
  // git-checkout(1): -f goes on with changes and with untracked files in the way.
  await resetWorktree(wt, target, [], say, ["checkout", "-q", "-f", ...(i.detach ? ["--detach", i.base] : [i.branch]), "--"]);
}

// The notes of an open go to i.step, or to the newest ended step of the part: a step that runs writes its notes again at its end. With no
// ended step they go to the newest one, which keeps its aside.
const NOTE_SQL = `UPDATE task_step SET detail_json = json_set(detail_json, $list, json(COALESCE(json_extract(detail_json, $list), '[]')),
    $list || '[#]', $note)
  WHERE id = COALESCE($step, (SELECT s.id FROM task_step s JOIN task_part p ON p.id = s.part
    WHERE p.task = $task AND p.ord = $ord ORDER BY s.state IN ('waiting', 'running'), s.id DESC LIMIT 1))`;
// aside: the sentences for the Task view (StepDetail.aside).
function noteCopy(i: Pick<WorktreeInput, "db" | "task" | "ord" | "step">, notes: string[], aside: string[]) {
  for (const note of notes) log(`Task ${i.task}: ${note}`);
  for (const [list, note] of [...notes.map((n) => ["$.notes", n] as const), ...aside.map((n) => ["$.aside", n] as const)]) {
    try {
      i.db.query(NOTE_SQL).run({ list, note, step: i.step ?? null, task: i.task, ord: i.ord });
    } catch (e) {
      log(`Task ${i.task}: could not write the note: ${(e as Error).message}`);
    }
  }
}

// The worktree HEAD.
export const headOf = async (wt: Worktree) => (await wtGit(wt, ["rev-parse", "--verify", "HEAD^{commit}"])).trim();

// One entry of `git status --porcelain=v1 -z`. A path that ends with "/" is a folder that git does not enter: a nested repository or a
// link to a folder.
export type StatusEntry = { xy: string; path: string };

// spec.md section 6.16.6: --ignore-submodules=none lists a gitlink path when its worktree has changes or a new HEAD.
const STATUS = ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none"];

export const status = async (wt: Worktree) => statusOf(await wtGit(wt, STATUS));
// The changes of tracked paths. A submodule that has only untracked files is no change.
export const trackedStatus = async (wt: Worktree) =>
  statusOf(await wtGit(wt, ["status", "--porcelain=v1", "-z", "--untracked-files=no", "--ignore-submodules=untracked"]));
export const statusSync = (wt: Worktree) => statusOf(wtGitSync(wt, STATUS));

function statusOf(text: string): StatusEntry[] {
  const parts = text.split("\0");
  const out: StatusEntry[] = [];
  for (let k = 0; k < parts.length; k++) {
    const p = parts[k] as string;
    if (p.length < 4) continue;
    const xy = p.slice(0, 2);
    out.push({ xy, path: p.slice(3) });
    // git-status(1), porcelain v1 with -z: a rename or copy has the source path in the next field.
    if (xy[0] === "R" || xy[0] === "C") out.push({ xy, path: parts[++k] ?? "" });
  }
  return out.filter((e) => e.path);
}

// A step never needs to write a file that git ignores: `git add -A` leaves it out of the commit, so no review sees it, but a check
// command can still load it. The cap bounds the memory of the two listings around one step.
export const MAX_IGNORED = 200_000;
// The ignored files under repo/ by path, with their kind, size, and mtime.
export type IgnoredSnapshot = Map<string, string>;

// git-ls-files(1): --others --ignored --exclude-standard lists each ignored file, also inside an ignored folder.
const IGNORED = ["ls-files", "-z", "--others", "--ignored", "--exclude-standard"];

export const ignoredSnapshot = async (wt: Worktree) => ignoredOf(wt, await wtGit(wt, IGNORED));
export const hasIgnored = async (wt: Worktree) => (await wtGit(wt, [...IGNORED, "--directory", "--no-empty-directory"])) !== "";
export const ignoredSnapshotSync = (wt: Worktree) => ignoredOf(wt, wtGitSync(wt, IGNORED));

function ignoredOf(wt: Worktree, text: string): IgnoredSnapshot {
  const list = text.split("\0").filter(Boolean);
  if (list.length > MAX_IGNORED)
    throw new WorkspaceError(`The worktree has more than ${MAX_IGNORED} files that git ignores, so the app cannot check them.`);
  const out: IgnoredSnapshot = new Map();
  for (const p of list) {
    const st = statOf(join(wt.repo, p));
    if (st) out.set(p, `${st.isSymbolicLink() ? "link" : "file"} ${st.size} ${st.mtimeMs}`);
  }
  return out;
}

// The ignored paths that are new, changed, or gone in after.
export function ignoredChanges(before: IgnoredSnapshot, after: IgnoredSnapshot): string[] {
  const out = [...after].filter(([p, v]) => before.get(p) !== v).map(([p]) => p);
  for (const p of before.keys()) if (!after.has(p)) out.push(p);
  return out.sort();
}

// The setup commands ran in this worktree. The mark lives in the git folder of the worktree, so a new worktree has none. It holds the
// setupHash of the list that ran and files: the new paths that git does not ignore, which the green setup made. changed: the tracked
// paths that the green setup changed (fix-setup-checks.md section 4.2). complete: files names each untracked path that a setup run can
// have made. Without it, an empty list can miss the files of an earlier run. A mark from before WP-R1a holds the plain hash; its files
// are null.
export const setupMark = (wt: Worktree) => join(wt.admin, "rl-setup-done");
export type SetupMark = { hash: string; files: string[] | null; changed?: string[]; complete?: boolean };
const setupMarkJson = z.object({
  hash: z.string(),
  files: z.array(z.string()),
  changed: z.array(z.string()).optional(),
  complete: z.boolean().optional(),
});

export function readSetupMark(wt: Worktree): SetupMark | null {
  let text: string;
  try {
    text = readFileSync(setupMark(wt), "utf8");
  } catch {
    return null;
  }
  if (/^[0-9a-f]{64}$/.test(text)) return { hash: text, files: null };
  try {
    return setupMarkJson.parse(JSON.parse(text));
  } catch {
    return null;
  }
}

export const writeSetupMark = (wt: Worktree, mark: { hash: string; files: string[]; changed?: string[]; complete?: boolean }) =>
  writeFileSync(setupMark(wt), JSON.stringify(mark));

// Setup runs again, but its files stay app files: the mark keeps them with no hash (fix-setup-checks.md section 4.2). A reset that cleans
// the worktree removes the mark instead, because git clean removed those files.
export function dropSetupMark(wt: Worktree) {
  const files = readSetupMark(wt)?.files ?? [];
  if (files.length) writeSetupMark(wt, { hash: "", files });
  else rmSync(setupMark(wt), { force: true });
}

// spec.md AC-PRG47: the command-made files at the end of the last setup or check commands, from the main repository root. at: a hash of
// each content. changed: the files whose content changed between two runs of the commands, while git still lists them as changed. It lies
// beside the setup mark, so a new worktree has none.
const madeMark = (wt: Pick<Worktree, "admin">) => join(wt.admin, "rl-made");
const madeMarkJson = z.object({ at: z.record(z.string(), z.string()), changed: z.array(z.string()) });
export type MadeMark = z.infer<typeof madeMarkJson>;
export function readMadeMark(wt: Pick<Worktree, "admin">): MadeMark {
  try {
    return madeMarkJson.parse(JSON.parse(readFileSync(madeMark(wt), "utf8")));
  } catch {
    return { at: {}, changed: [] };
  }
}
// The content of a path for MadeMark.at. "gone": no file. "other": a folder or a link. "unread": a file that the app cannot read.
export function contentHash(file: string): string {
  try {
    if (!lstatSync(file).isFile()) return "other";
  } catch {
    return "gone";
  }
  try {
    return Bun.hash(readFileSync(file)).toString(36);
  } catch {
    return "unread";
  }
}
export const writeMadeMark = (wt: Worktree, mark: MadeMark) => writeFileSync(madeMark(wt), JSON.stringify(mark));

// sha256 of the setup commands in run order, argv and timeout of each (spec.md section 6.7). A changed list runs setup again.
export const setupHash = (list: readonly Pick<TaskCommand, "argv" | "timeoutSec">[]) =>
  createHash("sha256")
    .update(JSON.stringify(list.map((c) => [c.argv, c.timeoutSec])))
    .digest("hex");

// The paths of p and its parent folders inside repo that are links (symbolic links, and junctions on Windows).
export function linksOn(repo: string, p: string): string[] {
  const parts = p.replace(/\/+$/, "").split("/");
  const out: string[] = [];
  for (let k = 1; k <= parts.length; k++) {
    const rel = parts.slice(0, k).join("/");
    try {
      if (lstatSync(join(repo, rel)).isSymbolicLink()) out.push(rel);
    } catch {}
  }
  return out;
}

// A copy with a new mtime disables the racy-git check: a file rewritten at the same size in the checkout tick looks unchanged.
function copyIndex(wt: Worktree, to: string) {
  const from = join(wt.admin, "index");
  copyFileSync(from, to);
  const st = statSync(from);
  utimesSync(to, st.atime, st.mtime);
}

// A hash of the files of the worktrees: HEAD with every change and each new file that git does not ignore. A commit of these files does
// not change it, so the pointer of a submodule with its own worktree here does not count.
export async function contentOf(trees: readonly RepoTree[]): Promise<string> {
  const own = new Set(trees.filter((t) => t.wt).map((t) => t.full));
  const hash = createHash("sha256");
  for (const { wt, full } of trees) {
    if (!wt) continue;
    const tmp = mkdtempSync(join(tmpdir(), "rl-content-"));
    try {
      const extra = { GIT_INDEX_FILE: join(tmp, "index") };
      copyIndex(wt, extra.GIT_INDEX_FILE);
      await wtGit(wt, ["add", "-A", "--sparse"], { extra });
      hash.update(`${full}\0\0`);
      // git-ls-files(1), -s: "<mode> <object> <stage> TAB <path>".
      for (const row of (await wtGit(wt, ["ls-files", "-s", "-z"], { extra })).split("\0")) {
        const path = row.slice(row.indexOf("\t") + 1);
        if (!row.startsWith("160000 ") || !own.has(full ? `${full}/${path}` : path)) hash.update(`${row}\0`);
      }
    } finally {
      await removePath(tmp);
    }
  }
  return hash.digest("hex");
}

// The paths that are on the disk, and the paths that are gone. git add fails on a path that is gone from the disk and the index, such as a
// staged delete, so update-index --remove takes the gone ones.
function onDisk(wt: Worktree, list: string[]): [string[], string[]] {
  const here = (p: string) => !!statOf(join(wt.repo, p));
  return [list.filter(here), list.filter((p) => !here(p))];
}

// The content that a patch in the patches folder holds, saved by this process, by Worktree.repo: the hash of each path. "": the index, for its staged content.
const kept = new Map<string, Map<string, string>>();
const keptOf = (wt: Worktree) => kept.get(wt.repo) ?? (kept.set(wt.repo, new Map()).get(wt.repo) as Map<string, string>);
const keep = (wt: Worktree, hashes: readonly (readonly [string, string])[]) => {
  for (const [p, h] of hashes) if (h !== "unread") keptOf(wt).set(p, h);
};
// kept goes first: a reset must not skip a copy that is gone.
export async function deleteCopies(dataDir: string, db: Database, task: number) {
  for (const repo of kept.keys()) if (inside(taskDir(dataDir, db, task), repo)) kept.delete(repo);
  await removePath(copiesDir(dataDir, db, task));
}

// git writes the patch file itself: a decoded string loses each byte that is not UTF-8.
const diffTo = (file: string) => [
  "diff",
  "--cached",
  "--ita-invisible-in-index",
  "--binary",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  `--output=${file}`,
  "HEAD",
];

type GitStep = { args: string[]; index: string; stdin?: string };

// The patch of an index against HEAD, with its proof. git diff --output can end with exit 0 on a full disk and leave a short file, so the
// patch must give the same index again, from HEAD. Returns false when the index has no change; then no file stays. An unmerged path has
// no content in a patch. git diff-index shows a file of `git add -N` as empty, and git diff leaves it out, so both leave it out here.
function* patchOf(index: string, file: string, tmp: string): Generator<GitStep, boolean, string> {
  const args = ["diff-index", "--cached", "--ita-invisible-in-index", "--no-renames", "-z", "HEAD"];
  const want = (yield { args, index }).replace(/:\d+ \d+ \w+ \w+ U\0[^\0]*\0/g, "");
  mkdirSync(dirname(file), { recursive: true });
  yield { args: diffTo(file), index };
  const back = join(tmp, "back");
  yield { args: ["read-tree", "HEAD"], index: back };
  yield { args: ["apply", "--cached", "--allow-empty", "--whitespace=nowarn", file], index: back };
  if ((yield { args, index: back }) !== want) throw new WorkspaceError(`The patch ${basename(file)} does not hold every change.`);
  if (!want) rmSync(file, { force: true });
  return want !== "";
}

function* patchPathsOf(wt: Worktree, file: string, list: string[], only: boolean, tmp: string): Generator<GitStep, boolean, string> {
  const index = join(tmp, "index");
  copyIndex(wt, index);
  // The staged paths go, and also the unmerged ones.
  if (only) yield { args: ["read-tree", "HEAD"], index };
  const [add, gone] = onDisk(wt, list);
  // -f: the undo of a step also saves an ignored file, and a run can add an ignore rule for a file that it changed.
  if (add.length)
    yield {
      args: ["add", "-A", "-f", "--sparse", "--pathspec-from-file=-", "--pathspec-file-nul"],
      index,
      stdin: `${add.join("\0")}\0`,
    };
  if (gone.length) yield { args: ["update-index", "--remove", "-z", "--stdin"], index, stdin: `${gone.join("\0")}\0` };
  return yield* patchOf(index, file, tmp);
}

// Runs the git calls of a patch. A call that fails removes the patch file.
async function writePatch(wt: Worktree, file: string, steps: (tmp: string) => Generator<GitStep, boolean, string>) {
  const tmp = mkdtempSync(join(tmpdir(), "rl-patch-"));
  try {
    const g = steps(tmp);
    let r = g.next();
    while (!r.done) r = g.next(await wtGit(wt, r.value.args, { stdin: r.value.stdin, extra: { GIT_INDEX_FILE: r.value.index } }));
    return r.value;
  } catch (e) {
    rmSync(file, { force: true });
    throw e;
  } finally {
    await removePath(tmp);
  }
}

const patchList = (wt: Worktree, paths: string[]) => paths.filter((p) => p && !p.endsWith("/") && linksOn(wt.repo, p).length === 0);

// Saves the changes of paths as a binary patch against HEAD, for the user and for Resume (spec.md section 6.7). A copy of the index
// keeps the skip-worktree bits, so the files that sparse checkout hides do not show as deleted. Links are left out. only: the patch
// holds these paths only; a paused merge or rebase has other staged paths (spec.md section 6.18.4). null: git sees no change, or no path.
export async function savePatch(wt: Worktree, file: string, paths: string[], only = false): Promise<string | null> {
  const list = patchList(wt, paths);
  if (!list.length) return null;
  // A change after this hash gives another hash, so guardReset saves the file again.
  const hashes = list.map((p) => [p, contentHash(join(wt.repo, ...p.split("/")))] as const);
  const made = await writePatch(wt, file, (tmp) => patchPathsOf(wt, file, list, only, tmp));
  // A patch in another folder is no copy: the continue diff of a run (loop.ts) goes with its folder.
  if (longPath(dirname(file)) === join(dirname(wt.dir), "patches")) keep(wt, hashes);
  return made ? file : null;
}

// ---------- The copy before a reset (spec.md section 6.8, Copy) ----------

// The copy failed, so the caller does not reset. The text goes to the user.
export class CopyError extends WorkspaceError {}
// Names the copies that a failed call already made, because the files are no longer in the worktree.
export function withCopies(e: unknown, copies: readonly string[]): unknown {
  return e instanceof CopyError && copies.length ? new CopyError([e.message.replace(/\.?$/, "."), ...copies].join(" ")) : e;
}
export function copyFailed(e: unknown, repo: string): CopyError {
  if (e instanceof CopyError) return e;
  return new CopyError(
    `The app could not save a copy of the work that is not committed, so it did not reset the files. The files are in ${repo}. To go on without them, move that folder to another place. ${noUrl((e as Error).message)}`,
  );
}

// The patch file of one repository: file for main, <name>-<task_repo id>.patch for the others (spec.md section 6.16.6).
export const treePatch = (file: string, t: RepoTree) => (t.row.role === "main" ? file : file.replace(/\.patch$/, `-${t.row.id}.patch`));
// No patch can hold a nested repository, so it moves to this folder beside the patch.
const filesOf = (patch: string) => patch.replace(/\.patch$/, ".files");
// The first free folder for what an open or a reset moves out of the part, with no step.
const partFiles = (wt: Pick<Worktree, "dir">) => filesOf(freePatch(join(dirname(wt.dir), "patches", `${basename(wt.dir)}.patch`)));
// The first free name: <step>.patch, then <step>.1.patch, and so on. No copy replaces another one.
export function freePatch(first: string, trees: readonly RepoTree[] = []) {
  const taken = (f: string) => [f, ...trees.map((t) => treePatch(f, t))].some((p) => existsSync(p) || existsSync(filesOf(p)));
  let file = first;
  for (let n = 1; taken(file); n++) file = first.replace(/\.patch$/, `.${n}.patch`);
  return file;
}

// A second try after a failed reset makes the same copy again. Then the new files go, and the copy before them counts. file: a name of
// freePatch(first). Returns the name that holds the copy.
function oneCopy(first: string, file: string, trees: readonly RepoTree[] = []): string {
  const n = Number(/\.(\d+)\.patch$/.exec(file)?.[1] ?? 0);
  if (!n) return file;
  const last = n === 1 ? first : file.replace(/\.\d+\.patch$/, `.${n - 1}.patch`);
  const names = (f: string) => [f, ...trees.map((t) => treePatch(f, t))];
  const read = (f: string) => (existsSync(filesOf(f)) ? f : existsSync(f) ? readFileSync(f, "latin1") : "");
  if (names(file).some((f, k) => read(f) !== read(names(last)[k] as string))) return file;
  for (const f of names(file)) rmSync(f, { force: true });
  return last;
}

// The retries of removePath, because a process on Windows can hold a file for a moment.
async function moveAside(from: string, to: string) {
  mkdirSync(dirname(to), { recursive: true });
  await removePath(from, {}, (p) => rename(p, to));
}

const moveFailed = (e: unknown, from: string) =>
  new CopyError(
    `The app could not move "${from}" to the patches folder, so it did not delete it. Close each program that uses it, or move it to another place, then try again. ${noUrl((e as Error).message)}`,
  );

// spec.md AC-PRG141: moves these paths of the part folder outside repo/ to the folder of the copy patch. The app cannot tell who made
// them. A rename keeps a large folder fast. A path that does not move stops the call, and nothing is deleted.
export async function saveOutside(wt: Worktree, patch: string, paths: readonly string[], say: Say) {
  const to = filesOf(existsSync(filesOf(patch)) ? freePatch(patch) : patch);
  const did: string[] = [];
  try {
    for (const p of paths) {
      const from = join(wt.dir, ...p.split("/").filter(Boolean));
      if (!statOf(from)) continue;
      await moveAside(from, join(to, relative(wt.dir, from))).catch((e) => {
        throw moveFailed(e, from);
      });
      did.push(p);
    }
  } finally {
    if (did.length)
      say(
        `The app moved ${listOf(did)} from the folder "${wt.dir}" to the folder "${to}". Only files of the app may stay beside the folder repo.`,
      );
  }
}

// patch: the patch file. moved: the folders and the large files that no patch can hold, with their new place.
export type Copy = { patch: string | null; moved: string[] };
export const copyNotes = (c: Copy, refs: readonly string[] = []) => [
  ...(c.patch ? [`The work that was not committed is in the patch ${basename(c.patch)}.`] : []),
  ...c.moved,
  ...refs.map((r) => `The old head is at ${r}.`),
];

// The sentence of the Task view for one patch. The app runs git with core.autocrlf false, so the patch holds the bytes of the files. The git
// of the user can have true, and then the files come back with other line ends.
export const backNote = (wt: Worktree, patch: string) =>
  `The app moved the uncommitted files into a patch, and git -C "${wt.repo}" -c core.autocrlf=false apply --whitespace=nowarn "${patch}" brings them back.`;
// The commands write these files again, so git-apply(1) refuses their patch. The app cannot tell who wrote a file while a command ran.
export const madeNote = (patch: string) =>
  `The app saved the files that changed while the setup or the checks ran in the patch "${patch}". An edit of yours can be among them.`;

export const listOf = (names: readonly string[]) =>
  `${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}`;

// git apply.c, MAX_APPLY_SIZE: git refuses a patch over 1023 MiB, and then no file of it comes back. Returns the largest files, until the
// others have this size together. A binary patch holds the old content and the new one.
const PATCH_BYTES = 50 * 2 ** 20;
async function tooLarge(wt: Worktree, paths: string[], limit: number): Promise<string[]> {
  if (!paths.length) return [];
  // git-cat-file(1), -Z: NUL ends each input and output record. A path that HEAD does not have gives "<name> missing".
  const old = (
    await wtGit(wt, ["cat-file", "-Z", "--batch-check=%(objectsize)"], { stdin: paths.map((p) => `HEAD:${p}\0`).join("") })
  ).split("\0");
  let sum = 0;
  return paths
    .map((p, k) => [p, (/^\d+$/.test(old[k] ?? "") ? Number(old[k]) : 0) + (sizeOf(wt, p) ?? 0)] as const)
    .sort((a, b) => a[1] - b[1])
    .filter(([, size]) => {
      sum += size;
      return sum > limit;
    })
    .map(([p]) => p);
}
// null: no regular file is there.
const sizeOf = (wt: Worktree, p: string) => {
  const st = statOf(join(wt.repo, ...p.split("/")));
  return st?.isFile() ? st.size : null;
};

// compat/mingw.c of Git for Windows, is_valid_win32_path: git reads no path with such a name.
const RESERVED = /(?:^|\/)(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9\u00b9\u00b2\u00b3]) *(?:[./]|$)/i;
const isReserved = (p: string) => process.platform === "win32" && RESERVED.test(p);

const tooLargeText = (list: readonly string[]) => `because ${list.length > 1 ? "the files are" : "the file is"} too large for a patch`;

// The files that no patch can hold go to the folder to. A file that git tracks stays on the disk, because the caller can fail before
// its reset, and a file that is gone looks like a delete of the user. moved gets the sentences, also when a later file fails.
async function saveFiles(wt: Worktree, to: string, paths: string[], why: (list: readonly string[]) => string, moved: string[]) {
  if (!paths.length) return;
  const index = new Set((await wtGit(wt, ["ls-files", "-z"])).split("\0"));
  const did = { moved: [] as string[], copied: [] as string[] };
  try {
    for (const p of paths) {
      const from = join(wt.repo, ...p.split("/"));
      if (!index.has(p)) {
        await moveAside(from, join(to, p));
        did.moved.push(p);
        continue;
      }
      const hash = contentHash(from);
      mkdirSync(dirname(join(to, p)), { recursive: true });
      await copyFile(from, join(to, p));
      keep(wt, [[p, hash]]);
      did.copied.push(p);
    }
  } finally {
    for (const [how, list] of Object.entries(did))
      if (list.length) moved.push(`The app ${how} ${listOf(list)} to the folder "${to}", ${why(list)}.`);
  }
}

// Saves these paths of one worktree before a reset drops them. It throws CopyError when a part of the copy fails. A link has no copy: it
// holds no file.
export async function saveTree(wt: Worktree, file: string, paths: string[], only = false, limit = PATCH_BYTES): Promise<Copy> {
  const moved: string[] = [];
  try {
    // The files of another repository are no work of the task.
    if (!gitLinkOk(wt)) await restoreGitLink(wt, (n) => moved.push(n));
    const list = patchList(wt, paths);
    const odd = list.filter((p) => isReserved(p) && sizeOf(wt, p) !== null);
    const large = await tooLarge(
      wt,
      list.filter((p) => !isReserved(p)),
      limit,
    );
    const out = new Set([...large, ...odd]);
    // only: the copy of the index can hold a staged large file.
    const patch = await savePatch(
      wt,
      file,
      paths.filter((p) => !out.has(p)),
      only || large.length > 0,
    );
    await saveFiles(wt, filesOf(file), odd, () => "because git cannot read a file with a reserved Windows name", moved);
    const gone = large.filter((p) => sizeOf(wt, p) === null);
    await saveFiles(
      wt,
      filesOf(file),
      large.filter((p) => !gone.includes(p)),
      tooLargeText,
      moved,
    );
    if (gone.length) moved.push(`No patch holds the delete of ${listOf(gone)}, ${tooLargeText(gone)}.`);
    for (const p of paths.filter((x) => x.endsWith("/") && !linksOn(wt.repo, x).length)) {
      await ownSubs(wt, p);
      await moveAside(join(wt.repo, p), join(filesOf(file), p));
      moved.push(`The app moved ${p} to ${basename(filesOf(file))} in the patches folder, because it is a git repository of its own.`);
    }
    return { patch, moved };
  } catch (e) {
    throw withCopies(copyFailed(e, wt.repo), moved);
  }
}

// The status entries that hold work. A gitlink folder is out: its worktree has its own entries, and its commits have a ref.
// "!!": an ignored file in a folder that took the place of a tracked file. A reset puts the file back, and then the folder goes.
export async function workEntries(wt: Worktree): Promise<StatusEntry[]> {
  const all = await status(wt);
  const isFolder = (e: StatusEntry) => !e.path.endsWith("/") && !!statOf(join(wt.repo, e.path))?.isDirectory();
  const out = all.filter((e) => !isFolder(e));
  const folders = all.filter((e) => e.xy.includes("D") && isFolder(e)).map((e) => `${e.path}/`);
  if (!folders.length) return out;
  const listed = new Set(out.map((e) => e.path));
  const more = (await others(wt)).filter((p) => !listed.has(p) && folders.some((d) => p.startsWith(d)));
  return [...out, ...more.map((path) => ({ xy: "!!", path }))];
}

// Moves the files in the folder of a repository with access none, which no git call lists. clearNone makes the folder again.
// A link in the place of a parent folder goes first: the files in its target are not of the part.
export async function saveNone(trees: readonly RepoTree[], t: RepoTree, file: string): Promise<string[]> {
  const p = folderOf(trees, t);
  const notes: string[] = [];
  const up = trees.find((x) => x.row.id === t.row.parent)?.wt;
  if (up && linksOn(up.repo, posix.dirname(t.row.path ?? "")).length) await dropLinks(up, (n) => notes.push(n));
  if (!statOf(p) || linkTo(trees, t)) return notes;
  const to = filesOf(treePatch(file, t));
  try {
    if (up) await ownSubs(up, t.row.path ?? "");
    await moveAside(p, to);
  } catch (e) {
    throw copyFailed(e, p);
  }
  return [...notes, `The app moved the files of ${t.full} to ${basename(to)} in the patches folder.`];
}

// ---------- Submodules that the user checked out (spec.md AC-PRG148) ----------

// `git submodule update` in a worktree keeps each submodule repository in <admin>/modules/<name>. The .git file of the submodule folder and
// core.worktree name each other with relative paths, so a move of one side breaks both. Prune deletes <admin> with these commits.
// Returns the names under root. A name can have slashes.
function subRepos(root: string, sub = ""): string[] {
  return dirsIn(join(root, sub)).flatMap((n) => {
    const p = join(sub, n);
    if (!statOf(join(root, p))?.isDirectory()) return [];
    return existsSync(join(root, p, "HEAD")) ? [p] : subRepos(root, p);
  });
}
const subConfig = (wt: Worktree, gitDir: string, ...args: string[]) =>
  git(["config", "--file", join(gitDir, "config"), ...args], { env: wt.env });
// The folder of a submodule repository, or null. was: the place of gitDir when git wrote core.worktree.
async function subFolder(wt: Worktree, gitDir: string, was = gitDir): Promise<string | null> {
  const at = (await subConfig(wt, gitDir, "--get", "core.worktree").catch(() => "")).trim();
  return at ? resolve(was, at) : null;
}

// Moves the repository of each submodule of wt into the .git of its folder, as in a clone. The folder can then move. only: this submodule.
async function ownSubs(wt: Worktree, only?: string) {
  const root = join(longPath(wt.admin), "modules");
  for (const n of subRepos(root)) {
    const from = join(root, n);
    const dir = await subFolder(wt, from);
    const at = dir && realOf(dir);
    if (!dir || !at || !inside(realOf(wt.repo), at) || (only !== undefined && norm(at) !== norm(realOf(join(wt.repo, only))))) continue;
    const file = join(dir, ".git");
    if (!statOf(file)?.isFile()) continue;
    const text = readFileSync(file, "utf8");
    if (norm(resolve(dir, text.replace(/^gitdir: /, "").trim())) !== norm(from)) continue;
    await rm(file);
    await moveAside(from, file).catch((e) => {
      writeFileSync(file, text);
      throw e;
    });
    await subConfig(wt, file, "--unset", "core.worktree");
    await relinkSubs(wt, file, from, dir);
  }
}

// The repositories of the submodules in a submodule, after gitDir moved from was. dir: the folders under it get the new paths.
async function relinkSubs(wt: Worktree, gitDir: string, was: string, dir: string | null) {
  const slash = (p: string) => p.replaceAll("\\", "/");
  for (const n of subRepos(join(gitDir, "modules"))) {
    const [now, old] = [join(gitDir, "modules", n), join(was, "modules", n)];
    const at = await subFolder(wt, now, old);
    if (dir && at && inside(dir, at) && statOf(join(at, ".git"))?.isFile()) {
      writeFileSync(join(at, ".git"), `gitdir: ${slash(relative(at, now))}\n`);
      await subConfig(wt, now, "core.worktree", slash(relative(now, at)));
    } else if (at) await subConfig(wt, now, "--unset", "core.worktree");
    await relinkSubs(wt, now, old, dir);
  }
}

// Call it before the git data of wt goes. Changes that a paused rebase or merge put aside go to the stash of git. A submodule
// repository without its folder moves to the patches folder. git refuses to run there while core.worktree names a folder that is gone.
export async function keepModules(wt: Worktree, say: Say) {
  (await asideNotes(wt)).forEach(say);
  const root = join(longPath(wt.admin), "modules");
  if (!statOf(root)) return;
  try {
    await ownSubs(wt);
    const names = subRepos(root);
    if (!names.length) return;
    const to = join(partFiles(wt), "modules");
    await moveAside(root, to);
    for (const n of names) if (await subFolder(wt, join(to, n))) await subConfig(wt, join(to, n), "--unset", "core.worktree");
    for (const n of names) await relinkSubs(wt, join(to, n), join(root, n), null);
    const list = names.map((n) => n.replaceAll("\\", "/"));
    say(
      `The app moved the git data of the submodule ${listOf(list)} to the folder "${to}". Your commits are in it, and git --git-dir="${to}/${list[0]}" log --all shows them.`,
    );
  } catch (e) {
    throw copyFailed(e, wt.repo);
  }
}

// spec.md AC-PRG148: before a part folder goes, moves each submodule folder with files that is no worktree of the app, and the git data that
// keepModules moves. patch: the name of the copy.
export async function saveSubs(trees: readonly RepoTree[], patch: string, say: Say) {
  const own = new Set(trees.flatMap((t) => (t.wt ? [norm(t.wt.repo)] : [])));
  for (const t of trees) {
    const wt = t.wt;
    if (!wt) continue;
    await keepModules(wt, say);
    const to = filesOf(freePatch(treePatch(patch, t)));
    const did: string[] = [];
    try {
      for (const r of await indexRows(wt)) {
        const from = join(wt.repo, ...r.path.split("/"));
        if (r.mode !== "160000" || own.has(norm(from)) || linksOn(wt.repo, r.path).length || !dirsIn(from).length) continue;
        await moveAside(from, join(to, r.path)).catch((e) => {
          throw moveFailed(e, from);
        });
        did.push(r.path);
      }
    } finally {
      if (did.length)
        say(
          `The app moved the submodule ${listOf(did)} from the folder "${wt.repo}" to the folder "${to}". Commits that you made in it moved too.`,
        );
    }
  }
}

// Saves the work of every repository of a part before a reset (spec.md section 6.16.6): a patch per changed worktree under one free name.
// The files in the folder of a repository with access none move too. skip: the paths that need no copy, from the main repository root.
// work: something other than skip changed. patch: the first saved patch. files: each saved patch. only: as in savePatch.
export async function saveWork(
  trees: readonly RepoTree[],
  first: string,
  skip: Pick<ReadonlySet<string>, "has">,
  entries: (wt: Worktree) => Promise<StatusEntry[]> = workEntries,
  only = false,
): Promise<Copy & { work: boolean; files: { wt: Worktree; patch: string }[] }> {
  const file = freePatch(first, trees);
  const out: { moved: string[]; work: boolean } = { moved: [], work: false };
  const saved: RepoTree[] = [];
  const fail = (e: unknown): never => {
    throw withCopies(e, out.moved);
  };
  const own = new Set(trees.flatMap((t) => (t.wt && t.full ? [`${t.full}/`] : [])));
  for (const t of trees) {
    if (!t.wt) {
      if (!noneDirty(trees, t)) continue;
      out.work = true;
      out.moved.push(...(await saveNone(trees, t, file).catch(fail)));
      continue;
    }
    const paths = (await entries(t.wt)).map((e) => e.path).filter((p) => !skip.has(at(t, p)) && !own.has(at(t, p)));
    if (!paths.length) continue;
    out.work = true;
    const c = await saveTree(t.wt, treePatch(file, t), paths, only).catch(fail);
    if (c.patch) saved.push(t);
    out.moved.push(...c.moved);
  }
  const last = saved.length ? oneCopy(first, file, trees) : file;
  const files = saved.map((t) => ({ wt: t.wt as Worktree, patch: treePatch(last, t) }));
  return { ...out, patch: files[0]?.patch ?? null, files };
}
const at = (t: RepoTree, p: string) => (t.full ? `${t.full}/${p}` : p);

// Keeps HEAD under an own ref when target does not hold it, for a reset to target. The name has the hash, so a second try writes the same
// ref. The fetched base heads of an update are no work, so they get no ref. server: a commit that any fetched ref holds gets none either.
// Every ref under refs/rl/ apart from the backups holds a head that the app fetched. The caller holds the lock of the cache. Returns the
// refs.
export async function keepHead(wt: Worktree, task: number, target: string, server = false, name = "head"): Promise<string[]> {
  const head = await headOf(wt);
  const known = server ? ["--exclude=refs/rl/task/*/backup/*", "--glob=refs/rl/*"] : [`--glob=refs/rl/task/${task}/update/*`];
  if (!(await wtGit(wt, ["rev-list", "-1", head, `^${target}`, "--not", ...known])).trim()) return [];
  const ref = `refs/rl/task/${task}/backup/${name}-${head.slice(0, 12)}`;
  await wtGit(wt, ["update-ref", ref, head]);
  return [ref];
}
// AC-PRG245: the copies from a folder of a part that was not on its branch. They have an own name, because a part can end with the others.
const offName = (ord: number) => `off-${ord}`;
export const offCopies = async (wt: Worktree, task: number, ord: number) =>
  (await wtGit(wt, ["for-each-ref", "--format=%(refname)", "--no-merged=HEAD", `refs/rl/task/${task}/backup/${offName(ord)}-*`]))
    .split("\n")
    .filter(Boolean);

// savePatch that blocks, for the put-back of a repair run (fix-setup-checks.md section 5.2), also inside the restart recovery.
export function savePatchSync(wt: Worktree, file: string, paths: string[]): string | null {
  const list = patchList(wt, paths);
  if (!list.length) return null;
  const tmp = mkdtempSync(join(tmpdir(), "rl-patch-"));
  try {
    const g = patchPathsOf(wt, file, list, false, tmp);
    let r = g.next();
    while (!r.done) r = g.next(wtGitSync(wt, r.value.args, { stdin: r.value.stdin, extra: { GIT_INDEX_FILE: r.value.index } }));
    return r.value ? file : null;
  } catch (e) {
    rmSync(file, { force: true });
    throw e;
  } finally {
    removePathSync(tmp);
  }
}

// ---------- The guard of a reset (spec.md section 6.8, Guard) ----------

// Takes the sentence of a copy that a reset made.
export type Say = (note: string) => void;

// git-update-index(1), --assume-unchanged: git does not report a change of such a file, and a reset or a merge writes over it. git-ls-files(1)
// -v prints a lower case tag for the flag.
export async function showEdits(wt: Worktree) {
  const flagged = (await wtGit(wt, ["ls-files", "-v", "-z"])).split("\0").filter((l) => /^[a-z] /.test(l));
  if (flagged.length)
    await wtGit(wt, ["update-index", "--no-assume-unchanged", "-z", "--stdin"], {
      stdin: `${flagged.map((l) => l.slice(2)).join("\0")}\0`,
    });
}

// true: the folder p is a worktree of the app. The .git of another repository is a folder or a file.
const isTree = (wt: Worktree, p: string) => statOf(join(wt.repo, p, ".git"))?.isSymbolicLink() === true;

// Removes a link of root, and never a file in its target: unlink does not walk into a folder.
function dropLink(root: string, link: string, say: Say) {
  const p = join(root, ...link.split("/"));
  const to = readlinkSync(p);
  unlinkSync(p);
  say(
    `The app removed the link ${link} from the folder "${root}", because git tracks files at its place. It points to "${to}", and the files there stay.`,
  );
}

type IndexRow = { tag: string; mode: string; path: string };
// git-ls-files(1) -t -s -z: "<tag> <mode> <oid> <stage>" TAB "<path>" NUL.
const ROWS = ["ls-files", "-t", "-s", "-z"];
const rowsOf = (text: string): IndexRow[] =>
  text
    .split("\0")
    .filter(Boolean)
    .map((r) => ({ tag: r.slice(0, 1), mode: r.slice(2, 8), path: r.slice(r.indexOf("\t") + 1) }));
const indexRows = async (wt: Worktree) => rowsOf(await wtGit(wt, ROWS));
// Removes these links, and makes the empty folder of each submodule at their place, as a checkout does: git shows a folder that is gone as a
// delete. Returns the files of the index there, as the stdin of FILES_BACK. H: git tracks the file, and it is not hidden or in a conflict.
function unlinkAll(wt: Worktree, rows: readonly IndexRow[], links: readonly string[], say: Say): string {
  for (const l of links) dropLink(wt.repo, l, say);
  const at = rows.filter((r) => r.tag === "H" && links.some((l) => r.path === l || r.path.startsWith(`${l}/`)));
  for (const r of at) if (r.mode === "160000") mkdirSync(join(wt.repo, ...r.path.split("/")), { recursive: true });
  return at.flatMap((r) => (r.mode === "160000" ? [] : [`${r.path}\0`])).join("");
}
const FILES_BACK = ["checkout-index", "-q", "-z", "--stdin"];

// The links in the place of a file that git tracks or of a folder with such files. Git for Windows takes a junction for a folder, so a
// reset, a merge, and a rebase write and delete in its target. more: paths that git writes too. A submodule folder can be a link: git
// writes nothing there. Its parent folder cannot: the app makes and moves the submodule folder in it. The files stay unread, because each lstat costs time.
export async function linksInPlace(wt: Worktree, more: Iterable<string> = [], rows?: IndexRow[]): Promise<string[]> {
  const all = rows ?? (await indexRows(wt));
  const subs = new Set(all.filter((r) => r.mode === "160000").map((r) => r.path));
  const at = new Set<string>();
  const parents = (p: string) => {
    for (let d = posix.dirname(p); d !== "." && !at.has(d); d = posix.dirname(d)) at.add(d);
  };
  for (const r of all) parents(r.path);
  for (const p of [...(await trackedStatus(wt)).map((e) => e.path), ...more]) {
    if (subs.has(p)) continue;
    parents(p);
    at.add(p);
  }
  const found: string[] = [];
  for (const p of [...at].sort())
    if (!found.some((l) => p.startsWith(`${l}/`)) && statOf(join(wt.repo, ...p.split("/")))?.isSymbolicLink()) found.push(p);
  return found;
}

// Removes the links of linksInPlace, and the files of the index come back there. Returns true when a link went.
export async function dropLinks(wt: Worktree, say: Say, more: Iterable<string> = []): Promise<boolean> {
  const rows = await indexRows(wt);
  const links = await linksInPlace(wt, more, rows);
  const back = unlinkAll(wt, rows, links, say);
  if (back) await wtGit(wt, FILES_BACK, { stdin: back });
  return links.length > 0;
}

// dropLinks that blocks, for these links only.
export function dropLinksSync(wt: Worktree, links: readonly string[], say: Say) {
  if (!links.length) return;
  const back = unlinkAll(wt, rowsOf(wtGitSync(wt, ROWS)), links, say);
  if (back) wtGitSync(wt, FILES_BACK, { stdin: back });
}

// Saves what a reset of wt to last deletes or replaces, when no patch of savePatch holds that content. It names the ignored files that
// last replaces, the changes that the caller did not list, and staged content that is not on the disk. A file of the made mark gets its
// own patch (madeNote). It moves only an untracked file that saveTree moves, and it throws CopyError when a copy fails. Returns the
// untracked paths that the reset removes. An ignored file stays, also when last has other ignore rules.
export async function guardReset(wt: Worktree, last: string, say: Say): Promise<string[]> {
  try {
    if (!HEAD.test(last)) throw new WorkspaceError(`Invalid commit hash: ${last}`);
    if (!gitLinkOk(wt)) await restoreGitLink(wt, say);
    (await asideNotes(wt)).forEach(say);
    await showEdits(wt);
    await dropLinks(wt, say, (await changedPaths(wt, "HEAD", last)).keys());
    const list = await workEntries(wt);
    // git diff AUTO_MERGE: the changes after the stop of a merge or a rebase. git staged the others itself.
    const paused = SEQUENCER.some((f) => statOf(join(wt.admin, f)));
    const auto = paused
      ? await wtGit(wt, ["diff", "--name-only", "-z", "--no-renames", "--ignore-submodules=all", "AUTO_MERGE"]).catch(() => null)
      : null;
    const own = auto === null ? null : new Set(auto.split("\0"));
    const mine = (e: StatusEntry) => !paused || (own ? /^[?!]/.test(e.xy) || own.has(e.path) : e.xy[1] !== " ");
    const mark = readMadeMark({ admin: join(wt.dir, "repo", ".git") });
    const main = join(wt.dir, "repo");
    const isMade = (p: string) => {
      const m = relative(main, join(wt.repo, ...p.split("/"))).replaceAll("\\", "/");
      return m in mark.at || mark.changed.includes(m);
    };
    const lost = (p: string) => {
      const f = join(wt.repo, ...p.split("/"));
      if (linksOn(wt.repo, p).length) return false;
      if (p.endsWith("/")) return !!statOf(f) && !isTree(wt, p);
      const h = contentHash(f);
      return h !== "gone" && h !== "other" && keptOf(wt).get(p) !== h;
    };
    const paths = [...new Set([...list.filter(mine).map((e) => e.path), ...(await inTheWay(wt, "HEAD", last))])].filter(lost);
    const first = join(dirname(wt.dir), "patches", `${basename(wt.dir)}.patch`);
    const made = paths.filter(isMade);
    for (const list of [paths.filter((p) => !isMade(p)), made]) {
      if (!list.length) continue;
      const c = await saveTree(wt, freePatch(first), list, true);
      const patch = c.patch && oneCopy(first, c.patch);
      for (const n of [...(patch ? [list === made ? madeNote(patch) : backNote(wt, patch)] : []), ...c.moved]) say(n);
    }
    const staged = paused ? [] : list.filter((e) => /^[MTARC][MTD]$/.test(e.xy)).map((e) => e.path);
    const at = contentHash(join(wt.admin, "index"));
    if (staged.length && keptOf(wt).get("") !== at) {
      const file = freePatch(first);
      const saved = await writePatch(wt, file, (tmp) => {
        const index = join(tmp, "index");
        copyIndex(wt, index);
        return patchOf(index, file, tmp);
      });
      keptOf(wt).set("", at);
      if (saved)
        say(
          `The app saved the staged content of ${staged.join(", ")} in the patch "${oneCopy(first, file)}", because the files on the disk differ.`,
        );
    }
    return list.filter((e) => e.xy === "??").map((e) => e.path);
  } catch (e) {
    throw copyFailed(e, wt.repo);
  }
}

// true: a worktree of the app holds a file that no commit holds, also one that git ignores.
async function holdsWork(wt: Worktree): Promise<boolean> {
  if (!statOf(wt.admin)?.isSymbolicLink()) return readdirSync(wt.repo).length > 0;
  if ((await workEntries(wt)).length || (await others(wt)).length) return true;
  for (const l of (await wtGit(wt, ["ls-files", "-s", "-z"])).split("\0"))
    if (l.startsWith("160000 ") && (await holdsWork(subOf(wt, l.slice(l.indexOf("\t") + 1))))) return true;
  return false;
}
const subOf = (wt: Worktree, p: string): Worktree => {
  const repo = join(wt.repo, ...p.replace(/\/$/, "").split("/"));
  return { ...wt, repo, admin: join(repo, ".git") };
};

// Removes the folder of a submodule that wt no longer has. A folder with a file that no commit holds moves to the patches folder.
async function dropSub(wt: Worktree, p: string, say: Say) {
  const sub = subOf(wt, p);
  if (!statOf(sub.repo)?.isDirectory()) return;
  if (isTree(wt, p)) await keepModules(sub, say);
  if (!(await holdsWork(sub))) {
    await removePath(sub.repo);
    return freeEntries(wt.cache, sub.repo);
  }
  await ownSubs(wt, p);
  const to = partFiles(wt);
  if (isTree(wt, p)) await rm(sub.admin, { force: true });
  await moveAside(sub.repo, join(to, p));
  freeEntries(wt.cache, sub.repo);
  say(`The app moved ${p.replace(/\/$/, "")} to ${basename(to)} in the patches folder, because it has files that no commit holds.`);
}

// Deletes an untracked path that guardReset gave, and the folders that are then empty.
async function dropLoose(wt: Worktree, p: string) {
  await removeUnder(wt.repo, p).catch(() => {
    throw new WorkspaceError(
      `The app could not delete ${p} in the folder ${wt.repo}. Close each program that uses that file, then try again.`,
    );
  });
  for (let d = posix.dirname(p); d !== "."; d = posix.dirname(d))
    try {
      rmdirSync(join(wt.repo, d));
    } catch {
      break;
    }
}

// Returns the worktree to commit last (spec.md section 6.8). The guard removes each link in the place of tracked files, and it saves what
// nobody saved. Then the links of the caller and the untracked files go, and `git reset --hard` runs. git clean after the reset would use the ignore rules of
// last, and delete files that nobody listed. move: the git command in place of the reset. Ignored files stay. The setup mark goes when a
// path that setup made is gone, or when setup changed a tracked path, because the reset restores it. A mark without files, and an empty list
// that is not complete, go when any path went.
// git status clears the skip-worktree bit of a hidden file that is present (git 2.37, sparse.expectFilesOutsideOfPatterns), so
// `sparse-checkout reapply` hides those paths again.
export async function resetWorktree(
  wt: Worktree,
  last: string,
  links: string[] = [],
  say: Say = log,
  move: string[] = ["reset", "-q", "--hard", last],
) {
  if (!HEAD.test(last)) throw new WorkspaceError(`Invalid commit hash: ${last}`);
  const loose = await guardReset(wt, last, say);
  for (const l of links) {
    const p = join(wt.repo, l);
    if (inside(wt.repo, p) && statOf(p)?.isSymbolicLink()) await rm(p, { force: true });
  }
  const subs = [...(await changedPaths(wt, "HEAD", last))].filter(([, d]) => d.from?.mode === "160000" && d.to?.mode !== "160000");
  for (const p of loose) await (isTree(wt, p) ? dropSub(wt, p, say) : dropLoose(wt, p));
  for (const [p] of subs) await dropSub(wt, p, say);
  await wtGit(wt, move).catch((e) => {
    throw new WorkspaceError(moveText(e, `the folder ${wt.repo}`));
  });
  kept.delete(wt.repo);
  // The card can hold ticks after last. The loop writes it again from the commits of the part.
  if (wt.repo === join(wt.dir, "repo")) await rm(cardPath(wt), { force: true });
  const mark = readSetupMark(wt);
  const named = mark && (mark.files?.length || mark.complete) ? (mark.files ?? []) : null;
  const lost = !!mark?.changed?.length || (named ? named.some((f) => !statOf(join(wt.repo, f))) : loose.length > 0);
  if (lost) rmSync(setupMark(wt), { force: true });
  await wtGit(wt, ["sparse-checkout", "reapply"]);
}

// Deletes path under root. A link on the way goes instead, so the delete never follows it out of root.
export async function removeUnder(root: string, path: string) {
  const link = linksOn(root, path)[0];
  const p = join(root, ...(link ?? path.replace(/\/+$/, "")).split("/"));
  if (inside(root, p) && p !== root) await (link ? rm(p, { force: true }) : removePath(p));
}

// docs/plans/review-v2/part-session.md section 2.5: these paths of repo/ go back to HEAD, and no other path changes. The git link is
// written again. A path that the index holds gets `git checkout HEAD`. A new file, a new folder, a nested repository, and a link go. A link
// in the place of tracked files goes first, and all files at its place come back: a delete that stays would go into the next commit.
// `sparse-checkout reapply` then hides a restored hidden file again, as in resetWorktree.
export async function restorePaths(wt: Worktree, paths: readonly string[], say: Say = log) {
  const linked = new Set(paths.filter((p) => linksOn(wt.repo, p).length && p !== ".git"));
  if (linked.size) await dropLinks(wt, say);
  const tracked = new Set((await status(wt)).filter((e) => e.xy !== "??").map((e) => e.path));
  const back: string[] = [];
  for (const p of paths) {
    if (p === ".git") await restoreGitLink(wt, say);
    else if (linksOn(wt.repo, p).length) await removeUnder(wt.repo, p);
    else if (tracked.has(p)) back.push(p);
    // dropLinks removed the link of the others, and what is there now comes from the index.
    else if (!linked.has(p)) await removeUnder(wt.repo, p);
  }
  if (!back.length) return;
  await wtGit(wt, ["checkout", "-q", "HEAD", "--pathspec-from-file=-", "--pathspec-file-nul"], { stdin: `${back.join("\0")}\0` });
  await wtGit(wt, ["sparse-checkout", "reapply"]);
}

// Takes the mark of each worktree under dir away, in every cache, after the app removed dir. cache: <dataDir>/git/<project>/<repo>.git.
function freeEntries(cache: string, dir: string) {
  for (const w of worktreesUnder(resolve(cache, "..", "..", ".."), dir)) freeEntry(w.admin);
}

// Deletes the part folder and its worktree entry. The branch stays in the cache.
export async function removeWorktree(wt: Worktree) {
  await removePath(wt.dir);
  freeEntries(wt.cache, wt.dir);
  await locked(wt.cache, () => pruneWorktrees(wt.cache, wt.env));
}

// removeWorktree, but the part folder moves to the patches folder with the ignored files that no patch holds. trees: the worktrees in it,
// whose git links would show the git data of the next worktrees. why: the reason in the sentence.
export async function moveWorktree(
  wt: Worktree,
  trees: readonly Worktree[],
  patch: string,
  say: Say,
  why = "a file that git ignores changed. The app makes the folder again.",
) {
  for (const t of trees) await keepModules(t, say);
  const to = filesOf(freePatch(patch));
  // Windows refuses the move while a program uses the folder, so the folder keeps its links until then.
  await moveAside(wt.dir, to).catch((e) => {
    throw copyFailed(e, wt.dir);
  });
  for (const t of trees) {
    const at = join(to, relative(wt.dir, t.repo));
    if (linksOn(at, ".git").length) await rm(join(at, ".git"), { force: true });
  }
  say(`The app moved the folder ${basename(wt.dir)} to ${basename(to)} in the patches folder, because ${why}`);
  await removeWorktree(wt);
}

// ---------- Several repositories (spec.md sections 6.16.5 and 6.16.6) ----------

// One repository of a part folder. full: the path from the main repository root, "" for main. wt null: access none, an empty folder
// at full that the app keeps empty, or a submodule under such a folder.
export type RepoTree = { row: TaskRepoRow; full: string; wt: Worktree | null };

// The gitlink of path in a commit of the worktree, or null.
export async function gitlinkAt(wt: Worktree, commit: string, path: string): Promise<string | null> {
  const out = await wtGit(wt, ["ls-tree", "-z", commit, "--", path]);
  return /^160000 commit ([0-9a-f]{40}(?:[0-9a-f]{24})?)\t/.exec(out)?.[1] ?? null;
}

// The commit of a submodule with access read in this part: its gitlink in the last commit of its parent. All parts of a task share
// task_repo.pinned, and each part can have another gitlink. mainLast: the last commit of the main repository.
export async function lockedAt(trees: readonly RepoTree[], t: RepoTree, mainLast: string): Promise<string> {
  const up = trees.find((x) => x.row.id === t.row.parent);
  const last = !up?.wt
    ? null
    : up.row.role === "main"
      ? mainLast
      : up.row.access === "edit"
        ? await headOf(up.wt)
        : await lockedAt(trees, up, mainLast);
  return (up?.wt && last && (await gitlinkAt(up.wt, last, t.row.path as string))) || (t.row.pinned as string);
}

const PART_ID = "SELECT id FROM task_part WHERE task = $task AND ord = $ord";
const PART_ROW = `SELECT 1 FROM task_pr r JOIN task_part p ON p.id = r.part
  WHERE p.task = $task AND p.ord = $ord AND r.task_repo = $repo`;

// AC-PRG331: the first repository of a part whose branch or HEAD something other than the app moved since the commits in known, or null.
// The proof is the reflog: git writes an entry for each move, and each git of the app names itself there. known: by the row of the
// repository. off: a rebase or a merge is open there, or HEAD is not on the branch.
export async function handWork(i: {
  dataDir: string;
  db: Database;
  task: number;
  ord: number;
  branch: string;
  rows: readonly TaskRepoRow[];
  known: ReadonlyMap<number, readonly string[]>;
}): Promise<{ repo: string; off: boolean } | null> {
  const dataDir = longPath(i.dataDir);
  const dir = partDir(dataDir, i.db, i.task, i.ord);
  for (const row of i.rows) {
    const known = i.known.get(row.id);
    if (!known || (row.role !== "main" && row.access !== "edit")) continue;
    const src = sourceOf(i.rows, row);
    if (!src.project || !src.repo) continue;
    const full = fullPath(i.rows, row);
    const repo =
      row.role === "added" ? join(dir, ADDED_ROOT, src.project, src.repo) : join(dir, "repo", ...full.split("/").filter(Boolean));
    const cache = cachePath(dataDir, { project: src.project, repo: src.repo, id: i.task });
    const admin = existsSync(repo) ? adminOf(cache, repo) : null;
    if (!admin) continue;
    const wt = { dir, repo, context: join(dir, "context"), admin, cache, branch: i.branch, env: gitEnv(gitSetup(dataDir).empty) };
    const read = async (...args: string[]) => (await wtGit(wt, args).catch(() => "")).trim();
    for (const ref of ["HEAD", `refs/heads/${i.branch}`]) {
      const at = await read("rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
      if (!at || known.includes(at)) continue;
      const moves = (await read("log", "--walk-reflogs", "--format=%H %gs", ref, "--")).split("\n");
      const start = moves.findIndex((m) => known.includes(m.slice(0, at.length)));
      const since = moves.slice(0, start);
      if (start > 0 && since[0]?.startsWith(at) && since.every((m) => OWN_MOVE.test(m.slice(at.length + 1)))) continue;
      const off =
        (await read("symbolic-ref", "-q", "HEAD")) !== `refs/heads/${i.branch}` || SEQUENCER.some((f) => existsSync(join(admin, f)));
      return { repo, off };
    }
  }
  return null;
}

// The worktrees of the submodules inside the main worktree, parents first: `git worktree add` from the cache of each repository at its
// gitlink in the HEAD of the parent, on the task branch for access edit, detached for access read. The gitlink folder that the parent
// checkout made takes the worktree. An added repository gets its worktree at repos/<project>/<slug> of the part folder, on the task branch
// from its start commit in this part (add-repo.md WAR-6). A submodule row gets no tree when the commit of the part has no gitlink for it: the main repository gained it after the part
// started, or lost it before. A worktree that exists stays.
export async function openRepoTrees(i: {
  dataDir: string;
  db: Database;
  task: number;
  ord: number;
  branch: string;
  main: Worktree;
  rows: readonly TaskRepoRow[];
  look?: string;
}): Promise<RepoTree[]> {
  const out: RepoTree[] = [];
  for (const row of i.rows) {
    if (row.role === "main") {
      out.push({ row, full: "", wt: i.main });
      continue;
    }
    if (row.role === "added") {
      const full = fullPath(i.rows, row);
      if (row.access !== "edit" || !row.project || !row.repo || !row.base_commit) {
        out.push({ row, full, wt: null });
        continue;
      }
      const at = join(i.main.dir, ADDED_ROOT, row.project, row.repo);
      const part = (i.db.query(PART_ID).get({ task: i.task, ord: i.ord }) as { id: number } | null)?.id;
      const start = part === undefined ? null : partStart(i.db, part, row.id);
      // The task got the repository after this part started, and the part has nothing there.
      if (i.look && !existsSync(at) && !i.db.query(PART_ROW).get({ task: i.task, ord: i.ord, repo: row.id })) continue;
      const wt = await openWorktree({
        dataDir: i.dataDir,
        db: i.db,
        project: row.project,
        repo: row.repo,
        task: i.task,
        ord: i.ord,
        branch: i.branch,
        base: start ?? row.base_commit,
        at,
        look: !!i.look,
      });
      // The task got the repository after this part started. An update of another part can move the row later.
      if (part !== undefined && !start && !i.look && (await headOf(wt)) === row.base_commit)
        savePartStart(i.db, part, row.id, row.base_commit);
      out.push({ row, full, wt });
      continue;
    }
    if (row.role !== "submodule") continue;
    const full = fullPath(i.rows, row);
    const parent = out.find((x) => x.row.id === row.parent);
    if (!parent || out.some((x) => x.full === full)) continue;
    const src = sourceOf(i.rows, row);
    const at = join(i.main.repo, ...full.split("/"));
    if (!i.look && parent.wt && linksOn(parent.wt.repo, posix.dirname(row.path as string)).length)
      await dropLinks(parent.wt, (n) => noteCopy(i, [n], [n]));
    const cache = src.project && src.repo && cachePath(longPath(i.dataDir), { project: src.project, repo: src.repo, id: i.task });
    const link = parent.wt && (await gitlinkAt(parent.wt, "HEAD", row.path as string));
    if (parent.wt && !(cache && existsSync(at) && adminOf(cache, at)) && (replaced(i.rows, row) || !link)) continue;
    const base = link ?? row.pinned;
    if (row.access === "none" || !parent.wt || !base || !src.project || !src.repo) {
      out.push({ row, full, wt: null });
      continue;
    }
    const wt = await openWorktree({
      dataDir: i.dataDir,
      db: i.db,
      project: src.project,
      repo: src.repo,
      task: i.task,
      ord: i.ord,
      branch: i.branch,
      base,
      at,
      detach: row.access !== "edit",
      look: !!i.look,
    });
    out.push({ row, full, wt });
  }
  await settleMoves(out, i.look);
  return out;
}

export const deepestFirst = (trees: readonly RepoTree[]) => [...trees].sort((a, b) => b.row.depth - a.row.depth);

// The worktree folders of the added repositories, relative to the part folder (repos/<project>/<slug>). The check of the files outside
// repo/ leaves them to their own path check.
export const addedFolders = (trees: readonly RepoTree[]) =>
  trees.filter((t) => t.row.role === "added" && t.wt).map((t) => t.full.replace(/^\.\.\//, ""));

const mainOf = (trees: readonly RepoTree[]) => trees.find((x) => x.row.role === "main")?.wt as Worktree;
const folderOf = (trees: readonly RepoTree[], t: RepoTree) => join(mainOf(trees).repo, ...t.full.split("/"));
// The first link on the way to the folder of a repository, from the main repository root. The files behind it are not of the part.
const linkTo = (trees: readonly RepoTree[], t: RepoTree) => linksOn(mainOf(trees).repo, t.full)[0];

// true: the folder of a repository with access none holds something.
export const noneDirty = (trees: readonly RepoTree[], t: RepoTree) =>
  t.row.access === "none" && !!trees.find((x) => x.row.id === t.row.parent)?.wt && noneChanges(trees, t).length > 0;

// The paths in the folder of a repository with access none: it must stay an empty folder. A missing folder counts as a change of it.
export function noneChanges(trees: readonly RepoTree[], t: RepoTree): string[] {
  const p = folderOf(trees, t);
  const st = lstatSync(p, { throwIfNoEntry: false });
  if (!st?.isDirectory() || linkTo(trees, t)) return [t.full];
  return readdirSync(p).map((n) => `${t.full}/${n}`);
}

// Empties the folder of a repository with access none. A link or a file in its place goes, and the folder comes back.
export async function clearNone(trees: readonly RepoTree[], t: RepoTree) {
  const p = folderOf(trees, t);
  const link = linkTo(trees, t);
  if (link) await rm(join(mainOf(trees).repo, ...link.split("/")), { force: true });
  const st = statOf(p);
  if (st && !st.isDirectory()) await rm(p, { force: true });
  else if (st)
    for (const n of readdirSync(p))
      await (lstatSync(join(p, n)).isSymbolicLink() ? rm(join(p, n), { force: true }) : removePath(join(p, n)));
  mkdirSync(p, { recursive: true });
}

// spec.md AC-PRG61: a reset of a submodule to target drops a commit by hand, so the commit gets a ref first. Returns the notes that name it.
export async function keepSub(t: RepoTree, target: string): Promise<string[]> {
  const wt = t.wt;
  if (!wt) return [];
  const refs = await locked(wt.cache, () => keepHead(wt, t.row.task, target, true));
  return refs.map((r) => `The app took a commit away in ${t.full}. It keeps the commit at ${r} in its copy of the repository.`);
}

// keepSub for each submodule that resetTrees returns to its gitlink. The caller writes the notes before the reset.
export async function keepLocked(trees: readonly RepoTree[], mainLast: string): Promise<string[]> {
  const out: string[] = [];
  for (const t of trees)
    if (t.wt && t.row.role !== "main" && t.row.access !== "edit") out.push(...(await keepSub(t, await lockedAt(trees, t, mainLast))));
  return out;
}

// spec.md section 6.16.6, Reset: each repository returns to its last commit, deepest first. A submodule with access read returns to its
// gitlink in this part, and the caller calls keepLocked first. The main worktree goes last. links: the links of each worktree, as in
// resetWorktree.
export async function resetTrees(
  trees: readonly RepoTree[],
  mainLast: string,
  links: ReadonlyMap<RepoTree, string[]> = new Map(),
  say: Say = log,
) {
  for (const t of deepestFirst(trees)) {
    if (t.row.role === "main") continue;
    if (!t.wt) {
      if (t.row.access === "none" && trees.find((x) => x.row.id === t.row.parent)?.wt) await clearNone(trees, t);
      continue;
    }
    await resetWorktree(t.wt, t.row.access === "edit" ? await headOf(t.wt) : await lockedAt(trees, t, mainLast), links.get(t), say);
  }
  const main = trees.find((x) => x.row.role === "main");
  if (main?.wt) await resetWorktree(main.wt, mainLast, links.get(main), say);
}

// spec.md section 6.7: the untracked files of the worktree that no ignore rule covers, split by claimed: add, the ones that the commit
// takes, and left, the others. Windows compares the names without case, as its file systems do. shown: left for a note, a folder
// that git lists whole (`ls-files --directory`) as one "<folder>/" entry.
export async function newFiles(wt: Worktree, claimed: readonly string[]): Promise<{ add: string[]; left: string[]; shown: string[] }> {
  const key = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
  const want = new Set(claimed.map(key));
  const others = async (extra: string[]) =>
    (await wtGit(wt, ["ls-files", "-z", "--others", "--exclude-standard", ...extra])).split("\0").filter(Boolean);
  const all = await others([]);
  const add = all.filter((p) => want.has(key(p)));
  const left = all.filter((p) => !want.has(key(p)));
  if (!left.length) return { add, left, shown: [] };
  const rest = new Set(left);
  const shown = (await others(["--directory"])).flatMap((e) => {
    if (!e.endsWith("/")) return rest.has(e) ? [e] : [];
    const mine = left.filter((p) => p.startsWith(e));
    return add.some((p) => p.startsWith(e)) ? mine : mine.length ? [e] : [];
  });
  return { add, left, shown };
}

// git-ls-files(1) --eol with -z: "i/<eolinfo> w/<eolinfo> attr/<eolattr>" TAB "<path>" NUL. eolinfo is the text check of git
// (convert.c gather_convert_stats_ascii): -text, none, lf, crlf, or mixed. "" is no regular file.
const EOL_ROW = /^i\/(\S*)\s+w\/(\S*)\s+attr\/([^\t]*)\t(.+)$/s;
const eolRows = (out: string) =>
  out.split("\0").flatMap((r) => {
    const m = EOL_ROW.exec(r);
    return m ? [{ i: m[1] as string, w: m[2] as string, attr: (m[3] as string).trim(), path: m[4] as string }] : [];
  });
// Windows limits a command line to 32767 characters.
const PATHS_PER_CALL = 100;

// Writes the text file at path with the line ends to. w: its eolinfo. A file with no line end or a -text file stays.
function setEol(wt: Worktree, path: string, w: string, to: "lf" | "crlf") {
  if (w === to || !["lf", "crlf", "mixed"].includes(w)) return;
  const f = join(wt.repo, ...path.split("/"));
  // latin1 maps each byte to one char and back, so only the line ends change.
  const text = readFileSync(f, "latin1");
  writeFileSync(f, to === "lf" ? text.replaceAll("\r\n", "\n") : text.replace(/\r?\n/g, "\r\n"), "latin1");
}

// spec.md section 6.7, Line endings: a changed text file takes the line ends of its blob at ref, so a file that differs only in line
// ends equals ref again. A file with mixed line ends at ref and a binary file stay as written. A new file and a file with no line end
// at ref follow the text, eol, and crlf attributes of the repository: git stores a text file with LF. The "* -text" of the cache
// (info/attributes) hides those attributes, so an empty git folder reads them from the worktree. only: these paths, for a paused merge.
// ref: HEAD for a commit, the part base for the repair. skip: the paths that the commit leaves out, which stay as they are on disk.
export async function matchEol(
  wt: Worktree,
  added: readonly string[],
  only?: readonly string[],
  ref = "HEAD",
  skip: readonly string[] = [],
) {
  const keep = only && new Set(only);
  const out = new Set(skip);
  // git-diff(1) --raw -z: ":<mode> <mode> <oid> <oid> <status>" NUL "<path>" NUL. The old side is the blob at ref.
  const raw = (
    await wtGit(wt, ["diff", "--raw", "-z", "--no-abbrev", "--no-renames", "--ignore-submodules=all", "--diff-filter=AM", ref])
  ).split("\0");
  let info = "";
  const loose = [...added];
  for (let k = 0; k + 1 < raw.length; k += 2) {
    const [mode, , oid, , kind] = (raw[k] as string).slice(1).split(" ");
    const path = raw[k + 1] as string;
    if ((keep && !keep.has(path)) || out.has(path)) continue;
    if (kind === "A") loose.push(path);
    else if (mode?.startsWith("100")) info += `${mode} ${oid}\t${path}\0`;
  }
  if (!info && !loose.length) return;
  const tmp = mkdtempSync(join(tmpdir(), "rl-eol-"));
  try {
    if (info) {
      // A temp index of the blobs at ref: Claude can stage files through a shell command.
      const extra = { GIT_INDEX_FILE: join(tmp, "index") };
      await wtGit(wt, ["update-index", "-z", "--index-info"], { stdin: info, extra });
      for (const e of eolRows(await wtGit(wt, ["ls-files", "--eol", "-z"], { extra })))
        if (e.i === "lf" || e.i === "crlf") setEol(wt, e.path, e.w, e.i);
        else if (e.i === "none") loose.push(e.path);
    }
    if (!loose.length) return;
    const bare = join(tmp, "attr.git");
    await git(["init", "-q", "--bare", "--template=", bare], { env: wt.env });
    for (let k = 0; k < loose.length; k += PATHS_PER_CALL) {
      const args = ["ls-files", "--eol", "-z", "--others", "--", ...loose.slice(k, k + PATHS_PER_CALL)];
      const out = await git([`--git-dir=${bare}`, `--work-tree=${wt.repo}`, "--literal-pathspecs", ...args], { env: wt.env, cwd: wt.repo });
      // convert.c convert_attrs: "text", "text eol=...", and "text=auto ..." convert CRLF to LF on add; a -text file never converts.
      for (const e of eolRows(out)) if (e.attr.startsWith("text")) setEol(wt, e.path, e.w, "lf");
    }
  } finally {
    await removePath(tmp);
  }
}

// The files of a paused merge, cherry-pick, revert, or rebase in the git folder of a worktree. git-commit(1): with MERGE_HEAD, git commit
// makes a merge commit with a second parent that no diff of the step shows. With CHERRY_PICK_HEAD, it takes the author of that commit
// over GIT_AUTHOR_NAME (builtin/commit.c, author_message).
export const SEQUENCER = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer"];

// Throws when the git folder of wt holds a file of SEQUENCER. The update of a part makes its own merge commits (update.ts), so a paused
// operation before a one-parent commit of the app is not the app's.
export function refusePaused(wt: Pick<Worktree, "admin">) {
  const paused = SEQUENCER.filter((f) => lstatSync(join(wt.admin, f), { throwIfNoEntry: false }));
  if (paused.length) throw new WorkspaceError(`The app did not commit: the worktree has a paused git operation (${paused.join(", ")}).`);
}

export const idsOf = (who: { name: string; email: string }) => ({
  GIT_AUTHOR_NAME: who.name,
  GIT_AUTHOR_EMAIL: who.email,
  GIT_COMMITTER_NAME: who.name,
  GIT_COMMITTER_EMAIL: who.email,
});

// `git commit -F -` of the index with the isolated git config, the empty core.hooksPath, and the user's name and email, then oneParent.
// --no-verify also skips the hooks that core.hooksPath would name. Call refusePaused first.
export async function commitIndex(wt: Worktree, message: string, who: { name: string; email: string }): Promise<string> {
  const before = await headOf(wt);
  await wtGit(wt, ["commit", "-q", "--no-verify", "-F", "-"], { stdin: message, extra: idsOf(who) });
  const made = await headOf(wt);
  await oneParent(wt, before, made);
  return made;
}

// spec.md section 6.7: the line ends first (matchEol), then `git add -u` (tracked changes and deletes), `git add` of add (the new files
// that the commit takes), then commitIndex. null: nothing to commit. eol false: the line ends stay, for the repair. keepOut: the tracked
// paths that go back to HEAD in the index, so the commit leaves them out and the files stay on disk (fix-setup-checks.md section 4.2).
export async function commitStep(
  wt: Worktree,
  message: string,
  who: { name: string; email: string },
  add: readonly string[],
  eol = true,
  keepOut: readonly string[] = [],
): Promise<string | null> {
  if (!message.trim()) throw new WorkspaceError("A commit needs a message.");
  refusePaused(wt);
  if (eol) await matchEol(wt, add, undefined, "HEAD", keepOut);
  await wtGit(wt, ["add", "-u"]);
  if (add.length) await wtGit(wt, ["add", "--pathspec-from-file=-", "--pathspec-file-nul"], { stdin: `${add.join("\0")}\0` });
  if (keepOut.length)
    await wtGit(wt, ["reset", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"], { stdin: `${keepOut.join("\0")}\0` });
  if (!(await wtGit(wt, ["diff", "--cached", "--name-only", "-z"])).length) return null;
  return commitIndex(wt, message, who);
}

// A commit of the app has exactly one parent: before, the HEAD before the commit. Else HEAD goes back to before, the index keeps the
// work, and it throws. cat-file prints the raw parents, which no graft and, with --no-replace-objects, no replace ref changes.
export async function oneParent(wt: Worktree, before: string, made: string) {
  const raw = await wtGit(wt, ["--no-replace-objects", "cat-file", "commit", made]);
  const parents = raw
    .slice(0, raw.indexOf("\n\n"))
    .split("\n")
    .flatMap((l) => (l.startsWith("parent ") ? [l.slice("parent ".length)] : []));
  if (parents.length === 1 && parents[0] === before) return;
  await wtGit(wt, ["update-ref", "-m", "rl: undo a commit with other parents", "HEAD", before, made]);
  throw new WorkspaceError(
    `The app undid its commit ${made.slice(0, 12)}: it had ${parents.length} parents, not only ${before.slice(0, 12)}.`,
  );
}
