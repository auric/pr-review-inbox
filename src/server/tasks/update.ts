// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// "Update from <base>" of a task part (docs/plans/review-v2/spec.md sections 6.18.3 to 6.18.5, design.md B24 to B27): the base check,
// the rebase or the merge in one repository, the unmerged paths, the marker check, the continue, the pointer of a parent, the reset to the
// heads before the update, and the context file of a resolve step. After a squash merge of the lower part, the squash check and the
// three merges of section 6.20.10. Every git call runs in the worktree env or the cache env: the isolated config and the empty
// core.hooksPath. The update pushes nothing.
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { TheirCommitsDto } from "../../shared/dto";
import type { ImplementResult, UpdateDetail } from "../../shared/task";
import { removePath } from "../remove";
import { CONTROL } from "../review/connectors";
import { mergeTree } from "../review/diff";
import { deniedPath } from "../review/edits";
import { GitError, git } from "../review/git";
import { type BranchRemote, type ContextFile, cachePath, fetchInto, gitSetup, longPath } from "../review/workspace";
import { listOf, outsideRepo, type PathProblem, sparseHidden } from "./implement";
import { caseTwins, inTheReplay, inTheWay, moveText, splitWay, type Twin, twinText } from "./move";
import { type Start, sourceOf, type TaskRepoRow, type UpdateRepo } from "./repos";
import {
  addedFolders,
  deepestFirst,
  gitLinkOk,
  gitlinkAt,
  guardReset,
  headOf,
  type IgnoredSnapshot,
  ignoredChanges,
  ignoredSnapshot,
  linksInPlace,
  linksOn,
  matchEol,
  mergeBase,
  noneChanges,
  type RepoTree,
  refusePaused,
  remoteBranches,
  resetWorktree,
  type Say,
  statOf,
  status,
  type Worktree,
  wtGit,
} from "./worktree";

const HASH = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
// git-merge(1), "How conflicts are presented": the default conflict-marker-size.
const MARKER_SIZE = 7;

export class UpdateAbort extends Error {}
// A branch that a start or an update needs, and that the server does not have.
export class BranchGone extends UpdateAbort {
  constructor(branch: string, repo: string) {
    super(goneText(branch, repo));
  }
}
export const goneText = (branch: string, repo: string) =>
  `${branch} no longer exists in ${repo}. Create ${branch} on the server again, then try again.`;
// A conflict without markers that would end with the version of the task only. The way by hand goes on (AC-PRG174).
export class SideLost extends UpdateAbort {}
// AC-PRG285: two names that differ only in case, and only one of them is on the other side or both are. The caller knows the commit.
export class CaseTwin extends SideLost {
  constructor(
    readonly wt: Worktree,
    readonly full: string,
    readonly twin: Twin,
  ) {
    super(twinText(full, twin));
  }
  // commit: the head of the other side.
  async way(commit: string, shell: boolean, again: string): Promise<UpdateAbort> {
    const has = (await wtGit(this.wt, ["ls-tree", "-z", "--name-only", commit, "--", ...this.twin])).split("\0");
    return new UpdateAbort(
      twinText(this.full, this.twin, { own: this.twin.find((p) => !has.includes(p)) ?? null, repo: this.wt.repo, shell, again }),
    );
  }
}

// A moved base (spec.md section 6.18.5, Base check). newHead: the fetched base head; null when the base did not move. theirs: AC-PRG97.
// their: the fetched head of the task branch when the task does not hold it. rewritten: the number of pushed commits that their does not
// hold (AC-PRG102). dropped: the number of commits of their that the task lost with a pushed commit (AC-PRG185). held: the fetched base head
// when the task holds it and the base commit is older (AC-PRG187).
export type BaseMove = {
  taskRepo: number;
  branch: string;
  newCommits: number;
  newHead: string | null;
  theirs: TheirCommitsDto | null;
  their: string | null;
  rewritten: number;
  dropped: number;
  held: string | null;
};

const cacheGit = (dataDir: string, cache: string, args: string[]) =>
  git([`--git-dir=${cache}`, ...args], { env: gitSetup(longPath(dataDir)).env });

const isAncestor = (dataDir: string, cache: string, a: string, b: string) =>
  cacheGit(dataDir, cache, ["merge-base", "--is-ancestor", a, b]).then(
    () => true,
    () => false,
  );

const repoCache = (dataDir: string, r: Pick<UpdateRepo, "project" | "repo">) =>
  cachePath(longPath(dataDir), { project: r.project, repo: r.repo, id: 0 });

// The base is in the name, because two parts can have two bases of one repository. Encoded: no "/", so "a" and "a/b" can both exist.
const baseRef = (task: number, r: UpdateRepo) => `refs/rl/task/${task}/update/${r.row.id}-${encodeURIComponent(r.base)}`;
// Not under update/: keepHead (worktree.ts) saves no commit that a ref there holds, and a rewritten branch moves this ref.
const theirRef = (task: number, r: UpdateRepo, branch: string) => `refs/rl/task/${task}/theirs/${r.row.id}-${encodeURIComponent(branch)}`;

const NEWEST = 5;
const AUTHOR_MAX = 100;
const TITLE_MAX = 200;
const oneLine = (text: string, max: number) => {
  const all = Array.from(text.replace(CONTROL, " ").replace(/\s+/g, " ").trim());
  return all.length > max ? `${all.slice(0, max - 1).join("")}…` : all.join("");
};

export const countOf = async (dataDir: string, cache: string, range: string[]) =>
  Number((await cacheGit(dataDir, cache, ["rev-list", "--count", ...range])).trim()) || 0;

const refHead = (dataDir: string, cache: string, ref: string) =>
  cacheGit(dataDir, cache, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).then(
    (x) => x.trim(),
    () => "",
  );
// The base head of the last fetch, or "".
export const fetchedBase = (dataDir: string, task: number, r: UpdateRepo) => refHead(dataDir, repoCache(dataDir, r), baseRef(task, r));

// AC-WAR46 and AC-WAR48: the rebase by hand that takes the commits of the old base out of the branch. null: the branch holds none that the
// new base does not have. It starts at the newest commit of the branch that a fetched old base holds, because a merge by hand can bring a
// newer one than the base commit. The new base is no old base: after its merge, git merge-base would return its head. git-rebase(1) replays
// the commits of that merge, and it drops the edits in a merge commit.
export async function ontoText(dataDir: string, task: number, r: UpdateRepo, branch: string, folder: string): Promise<string | null> {
  const cache = repoCache(dataDir, r);
  const at = `refs/heads/${branch}`;
  const list = (args: string[]) =>
    cacheGit(dataDir, cache, args).then(
      (x) => x.split("\n").filter(Boolean),
      () => [],
    );
  const refs = await list(["for-each-ref", "--format=%(refname)", `refs/rl/task/${task}/update/${r.row.id}-*`]);
  const old = refs.filter((x) => x !== baseRef(task, r));
  const from = (await mergeBase(dataDir, cache, at, r.baseCommit, ...old)) ?? r.baseCommit;
  const head = await fetchedBase(dataDir, task, r);
  if (head && (await isAncestor(dataDir, cache, from, head))) return null;
  const merges = await list(["rev-list", "--merges", "--max-count=1", at, `^${from}`, ...(head ? [`^${head}`] : [])]);
  const replays = head && (await isAncestor(dataDir, cache, head, at)) && !(await isAncestor(dataDir, cache, head, from));
  return [
    `Run git rebase --onto ${head.slice(0, 12) || r.base} ${from.slice(0, 12)} in the folder ${folder}.`,
    ...(replays ? [`When git stops at a commit of ${r.base}, run git rebase --skip.`] : []),
    ...(merges.length ? ["Make the edits of each merge commit again, and commit them."] : []),
  ].join(" ");
}

// spec.md section 6.18.5, Base check. heads: the branches of the server (`git ls-remote --heads`), with the picked base and the task branch.
// A base head that differs from base_commit is fetched into its ref (baseRef). The base moved when that head is no ancestor of the task
// head. A base that is gone gives no move: the pre-flight blocks it (spec.md section 6.18.7). AC-PRG97 and AC-PRG98: a head of the task
// branch that the task does not hold is fetched too. own: the commits that the app sent, read after the fetch, because a push can end
// meanwhile. One fetch gets both heads, and a head that its ref holds already needs none.
export async function checkBase(
  dataDir: string,
  task: number,
  r: UpdateRepo,
  remote: BranchRemote,
  heads: ReadonlyMap<string, string>,
  own: () => string[],
): Promise<BaseMove & { fetched: string | null }> {
  const cache = repoCache(dataDir, r);
  const at = (ref: string) => refHead(dataDir, cache, ref);
  const base = heads.get(r.base);
  const theirs = r.theirs && heads.get(r.theirs.branch);
  const want: { branch: string; ref: string; head: string }[] = [];
  const baseAt = base && base !== r.baseCommit ? baseRef(task, r) : null;
  if (base && baseAt) want.push({ branch: r.base, ref: baseAt, head: base });
  const theirsAt = r.theirs && theirs && !(await isAncestor(dataDir, cache, theirs, r.head)) ? theirRef(task, r, r.theirs.branch) : null;
  if (r.theirs && theirs && theirsAt) want.push({ branch: r.theirs.branch, ref: theirsAt, head: theirs });
  const old: string[] = [];
  for (const w of want) if ((await at(w.ref)) !== w.head) old.push(`+refs/heads/${w.branch}:${w.ref}`);
  if (old.length) await fetchInto(dataDir, r.project, r.repo, remote, old);

  // A colleague can merge the base into the task branch, also an older head of it. Its commits are not the commits of the colleague.
  const known = async () => [baseAt ? await at(baseAt) : r.baseCommit, ...own()];
  const their = theirsAt && (await at(theirsAt));
  const whole = !r.theirs || !their || (await isAncestor(dataDir, cache, r.theirs.pushed, r.head));
  const none = {
    taskRepo: r.row.id,
    branch: r.base,
    newCommits: 0,
    newHead: null,
    theirs: r.theirs && their && whole ? await theirCommits(dataDir, cache, r.head, r.theirs.pushed, their, await known()) : null,
    their,
    rewritten: r.theirs && their && whole ? await countOf(dataDir, cache, [`${their}..${r.theirs.pushed}`]) : 0,
    dropped: whole ? 0 : await countOf(dataDir, cache, [`${r.head}..${their}`]),
    held: null,
  };
  if (!baseAt) return { ...none, fetched: base ?? null };
  const fetched = await at(baseAt);
  if (await baseIn(dataDir, r, fetched)) {
    // A base that has the commits of the task came from a merge of its PR. The sync reads that PR.
    const held =
      (await isAncestor(dataDir, cache, r.baseCommit, fetched)) && !(await isAncestor(dataDir, cache, r.theirs?.pushed ?? r.head, fetched));
    return { ...none, held: held ? fetched : null, fetched };
  }
  const n = await countOf(dataDir, cache, [`${r.baseCommit}..${fetched}`]);
  return { ...none, newCommits: n, newHead: fetched, fetched };
}

// AC-PRG97: the commits of theirs that neither head nor a commit of known holds. null: none, or theirs does not hold the pushed commit,
// because somebody rewrote the branch.
async function theirCommits(
  dataDir: string,
  cache: string,
  head: string,
  pushed: string,
  theirs: string,
  known: string[],
): Promise<TheirCommitsDto | null> {
  if (!(await isAncestor(dataDir, cache, pushed, theirs))) return null;
  // git-rev-list(1), --ignore-missing: a sent commit of another repository, or one that git pruned, is not in this cache.
  const range = ["--ignore-missing", theirs, "--not", head, ...known.filter((c) => HASH.test(c))];
  const count = await countOf(dataDir, cache, range);
  if (!count) return null;
  const f = (await cacheGit(dataDir, cache, ["log", "-z", `--max-count=${NEWEST}`, "--format=%H%x00%an%x00%s", ...range])).split("\0");
  const newest: TheirCommitsDto["newest"] = [];
  for (let i = 0; i + 2 < f.length; i += 3)
    newest.push({
      hash: (f[i] as string).slice(0, 12),
      author: oneLine(f[i + 1] as string, AUTHOR_MAX),
      title: oneLine(f[i + 2] as string, TITLE_MAX),
    });
  return { count, newest };
}

// true: the task head holds the base head, so the base did not move (`git merge-base --is-ancestor`).
export const baseIn = (dataDir: string, r: UpdateRepo, head: string) => isAncestor(dataDir, repoCache(dataDir, r), head, r.head);

// Fetches one branch into a ref, and returns the cache. git gives the same exit code for a missing branch and for a network fault, so the
// list of the server decides. A failed list keeps the error of the fetch.
export async function fetchBranch(
  dataDir: string,
  r: { project: string; repo: string },
  branch: string,
  ref: string,
  remote: BranchRemote,
): Promise<string> {
  try {
    return await fetchInto(dataDir, r.project, r.repo, remote, [`+refs/heads/${branch}:${ref}`]);
  } catch (e) {
    const there = await remoteBranches(dataDir, remote, branch).catch(() => null);
    throw there && !there.has(branch) ? new BranchGone(branch, `${r.project}/${r.repo}`) : e;
  }
}

// Fetches the picked base branch of a repository into its cache (spec.md section 6.18.3 step 2). Returns the fetched head.
export async function fetchBase(dataDir: string, task: number, r: UpdateRepo, remote: BranchRemote): Promise<string> {
  const ref = baseRef(task, r);
  const cache = await fetchBranch(dataDir, r, r.base, ref, remote);
  const head = (await cacheGit(dataDir, cache, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).trim();
  if (!HASH.test(head)) throw new UpdateAbort(`The server has no branch ${r.base}.`);
  return head;
}

// ---------- One repository ----------

const gitPath = async (wt: Worktree, name: string) => {
  const p = (await wtGit(wt, ["rev-parse", "--git-path", name])).trim();
  return isAbsolute(p) ? p : join(wt.repo, p);
};
export const inRebase = async (wt: Worktree) =>
  existsSync(await gitPath(wt, "rebase-merge")) || existsSync(await gitPath(wt, "rebase-apply"));
export const inMerge = async (wt: Worktree) => existsSync(await gitPath(wt, "MERGE_HEAD"));

// The user's name and email, and GIT_EDITOR=true, so a continue never opens an editor (spec.md section 6.18.3 step 3).
const ids = (who: { name: string; email: string }) => ({
  GIT_AUTHOR_NAME: who.name,
  GIT_AUTHOR_EMAIL: who.email,
  GIT_COMMITTER_NAME: who.name,
  GIT_COMMITTER_EMAIL: who.email,
  GIT_EDITOR: "true",
});

// spec.md section 6.18.4: `git diff --name-only -z --diff-filter=U`.
export async function unmergedPaths(wt: Worktree): Promise<string[]> {
  return (await wtGit(wt, ["diff", "--name-only", "-z", "--diff-filter=U"])).split("\0").filter(Boolean);
}

// Windows limits a command line to 32767 characters.
const PATHS_PER_CALL = 100;
const chunks = (list: string[]) =>
  Array.from({ length: Math.ceil(list.length / PATHS_PER_CALL) }, (_, k) => list.slice(k * PATHS_PER_CALL, (k + 1) * PATHS_PER_CALL));
const nul = (list: string[]) => `${list.join("\0")}\0`;

type Entry = { mode: string; oid: string };
// The index entries by path and stage (git-ls-files(1), --stage: "<mode> <object> <stage>\t<path>").
async function indexEntries(wt: Worktree, args: string[]): Promise<Map<string, Entry[]>> {
  const out = new Map<string, Entry[]>();
  for (const rec of (await wtGit(wt, ["ls-files", "-z", ...args])).split("\0")) {
    const m = /^(\d{6}) ([0-9a-f]+) (\d)\t([\s\S]+)$/.exec(rec);
    if (!m) continue;
    const list = out.get(m[4] as string) ?? [];
    list[Number(m[3])] = { mode: m[1] as string, oid: m[2] as string };
    out.set(m[4] as string, list);
  }
  return out;
}

// One file with a conflict, before the resolve step: its entry in the merge base (from), on the task side, and on the other side. An absent
// entry: that side has no file at this path. git-merge(1): stage 1 is the merge base, 2 is HEAD, and 3 is the merged commit. A rebase
// replays the task commits on the base, so there stage 3 is the task side. marked: git wrote conflict markers into the file. settled: a later
// commit of the task gives this path the version of the other side, so the replayed commit loses nothing. change: for a file that one side deleted, the diff from the merge base to the file that is left. later: the last name that later commits of a rebase give
// the file.
export type Conflict = {
  path: string;
  marked: boolean;
  settled?: boolean;
  from?: Entry | undefined;
  task?: Entry | undefined;
  other?: Entry | undefined;
  change?: string;
  later?: string | undefined;
};

// A stop of a rebase or a merge: the unmerged paths, split into gitlinks (the pointer rule) and files (a resolve step). null: the
// operation did not stop for a conflict.
export type Stop = { gitlinks: string[]; files: Conflict[] };

async function stopOf(wt: Worktree, mode: "rebase" | "merge", full: string): Promise<Stop | null> {
  if (!(mode === "rebase" ? await inRebase(wt) : await inMerge(wt))) return null;
  const paths = await unmergedPaths(wt);
  if (!paths.length) return null;
  const entries = await indexEntries(wt, ["-u"]);
  const clash = await folderClash(
    wt,
    paths.filter((p) => !(entries.get(p)?.[2] && entries.get(p)?.[3])),
  );
  if (clash) throw clashText(full, clash);
  await refuseCaseTwin(wt, paths, full);
  const out: Stop = { gitlinks: [], files: [] };
  // The branch keeps its old head until the rebase ends. A later commit of the task can move a file to a new name.
  const { name, moved } =
    mode === "rebase" ? await laterNames(wt, paths) : { name: new Map<string, string>(), moved: new Map<string, string>() };
  const last = new Map<string, string>();
  for (const some of mode === "rebase" ? chunks([...new Set([...paths, ...name.values()])]) : [])
    for (const x of (await wtGit(wt, ["ls-tree", "-r", "-z", `refs/heads/${wt.branch}`, "--", ...some])).split("\0")) {
      const [meta, path] = x.split("\t");
      if (path) last.set(path, meta?.split(" ")[2] as string);
    }
  for (const p of paths) {
    const [, from, ours, merged] = entries.get(p) ?? [];
    const has = (mode: string) => [from, ours, merged].some((e) => e?.mode === mode);
    if (has("160000")) out.gitlinks.push(p);
    // spec.md section 6.18.4: a path outside the sparse patterns, a link, or a denied path never goes to Claude.
    else if (has("120000") || deniedPath(p) || sparseHidden(p) || linksOn(wt.repo, p).length)
      throw new UpdateAbort(`The update changes ${full ? `${full}/${p}` : p}, which the task cannot edit.`);
    else {
      const [task, other] = mode === "rebase" ? [merged, ours] : [ours, merged];
      out.files.push({
        path: p,
        marked: false,
        settled: mode === "rebase" && (other ? last.get(p) === other.oid : !moved.has(p) && !last.has(name.get(p) ?? p)),
        from,
        task,
        other,
        later: name.get(p) ?? moved.get(p),
      });
    }
  }
  const marked = new Set(await withMarkers(wt, out.files));
  for (const f of out.files) {
    f.marked = marked.has(f.path);
    const left = f.task && f.other ? undefined : (f.task ?? f.other);
    if (f.from && left) f.change = await wtGit(wt, ["diff", f.from.oid, left.oid]);
  }
  return out;
}

// The paths that the task commits after the stopped one move, by the rename detection of git. name: the last new name, followed from commit
// to commit, so a later rewrite does not hide it. moved: the paths that have another name in the last commit, with that name. Only this comparison finds a
// copy whose old file goes in a later commit.
async function laterNames(wt: Worktree, paths: string[]): Promise<{ name: Map<string, string>; moved: Map<string, string> }> {
  const head = `refs/heads/${wt.branch}`;
  // git-diff(1) --name-status with -z: "R<score>" NUL "<old path>" NUL "<new path>" NUL.
  const renames = async (args: string[]) => {
    const f = (await wtGit(wt, [...args, "--name-status", "-z", "-M", "--diff-filter=R"])).split("\0").filter(Boolean);
    return Array.from({ length: Math.floor(f.length / 3) }, (_, k) => [f[3 * k + 1], f[3 * k + 2]] as [string, string]);
  };
  const name = new Map<string, string>();
  for (const [from, to] of await renames(["log", "--reverse", "--format=", `REBASE_HEAD..${head}`]))
    for (const p of paths) if ((name.get(p) ?? p) === from) name.set(p, to);
  return { name, moved: new Map(await renames(["diff", "REBASE_HEAD", head])) };
}

// CONFLICT (file/directory): git keeps the folder and gives the file the name "<path>~<side>" (merge-ort.c, unique_path). Returns the path
// that is a file on one side and a folder on the other, or null. names: the new names that git gave.
async function folderClash(wt: Worktree, names: string[]): Promise<string | null> {
  const revs = ["HEAD", (await inMerge(wt)) ? "MERGE_HEAD" : "REBASE_HEAD"];
  for (const n of names)
    for (let k = n.indexOf("~"); k > 0; k = n.indexOf("~", k + 1)) {
      // git-ls-tree(1): "<mode> <type> <object>\t<path>".
      const types = await Promise.all(revs.map(async (rev) => (await wtGit(wt, ["ls-tree", rev, "--", n.slice(0, k)])).split(" ")[1]));
      if (types.every(Boolean) && types.filter((t) => t === "tree").length === 1) return n.slice(0, k);
    }
  return null;
}
const clashText = (full: string, path: string) =>
  new SideLost(`${full ? `${full}/${path}` : path} is a file on one side and a folder on the other, and git cannot keep both`);

// AC-PRG285: throws when the index holds one of these paths under a second name that the disk cannot tell from it. git then has two entries
// for one file, and a git rm or the next commit loses one of them. An entry with only the merge base (stage 1) is no file of the result.
// before: a pair that this commit holds already passes.
export async function refuseCaseTwin(wt: Worktree, paths: string[], full: string, before?: string) {
  const near = await caseTwins(wt, paths);
  if (!near.length) return;
  const files = new Set<string>();
  const old = new Set<string>();
  for (const some of chunks([...new Set(near.flat())])) {
    for (const [p, e] of await indexEntries(wt, ["-s", "--", ...some])) if (e[0] || e[2] || e[3]) files.add(p);
    if (before) for (const p of (await wtGit(wt, ["ls-tree", "-z", "--name-only", before, "--", ...some])).split("\0")) old.add(p);
  }
  const twin = near.find(([a, b]) => files.has(a) && files.has(b) && !(old.has(a) && old.has(b)));
  if (twin) throw new CaseTwin(wt, full, twin);
}

// The note of stageResolved. The Undo takes it out of the Task view. The result can be right: one change can hold the other one.
const versionNote = (path: string, side: string, lost: string) =>
  `In ${path}, the result has the version of ${side}. Check that no change of ${lost} is missing.`;
// The notes about a file that one side deleted (delete-conflicts.md, Rules). why: text of Claude. shared/task.ts isVersionNote reads them.
const WHY_MAX = 300;
const byClaude = (why = "") => {
  const text = oneLine(why, WHY_MAX);
  return text ? ` Claude: ${text}` : "";
};
const goneNote = (path: string, who: string, why?: string) =>
  `${path} is gone: ${who} deleted it, and this task had changed it. Check that no change of this task is missing.${byClaude(why)}`;
const keptNote = (path: string, who: string, why?: string) =>
  `${path} stays: this task changed it, and ${who} had deleted it.${byClaude(why)}`;
const backAgainNote = (path: string, who: string) =>
  `${path} stays: ${who} changed it, and this task had deleted it. To delete it again, tell Claude.`;
const newFileNote = (path: string, who: string, why?: string) =>
  `${path} is a new file now: ${who} deleted the old one, and this task had changed it. Check that no change of this task is missing.${byClaude(why)}`;
const movedNote = (path: string, old: string, who: string, why?: string) =>
  `${path} stays: this task moved it from ${old} and changed it, and ${who} had deleted it.${byClaude(why)}`;

// The notes of the stops of one repository. file: the note is about a file that one side deleted, and finalNotes compares it with the last
// commit. end: the task change is gone, the file of the task stays, or the file of the other side is back.
type SideNote = {
  text: string;
  file?: { path: string; later?: string | undefined; end: "gone" | "kept" | "back"; who: string; why?: string };
};
export type SideNotes = Map<string, SideNote>;

// AC-PRG287: the notes that hold for HEAD, because a later commit can add, delete, or move a file. A note about a lost change of the task never
// goes. A note about a file that stays goes only when no file is left of it.
export async function finalNotes(wt: Worktree, notes: SideNotes, at: (path: string) => string): Promise<string[]> {
  const files = [...notes.values()].flatMap((n) => (n.file ? [n.file.path, n.file.later ?? n.file.path] : []));
  const there = new Set<string>();
  // git-ls-tree(1): "<mode> <type> <object>\t<path>".
  for (const some of chunks([...new Set(files)]))
    for (const x of (await wtGit(wt, ["ls-tree", "-z", "HEAD", "--", ...some])).split("\0"))
      if (x.split(" ")[1] === "blob") there.add(x.slice(x.indexOf("\t") + 1));
  return [...notes.values()].flatMap(({ text, file }) => {
    if (!file) return [text];
    const { path, later, end, who, why } = file;
    if (end === "gone") return [there.has(path) ? newFileNote(at(path), who, why) : text];
    if (there.has(path)) return [text];
    return end === "kept" && later && there.has(later) && !notes.has(at(later)) ? [movedNote(at(later), at(path), who, why)] : [];
  });
}

// spec.md section 6.18.4, Continue: the line ends of the resolved files (spec.md section 6.7, Line endings), then `git add -- <path>` or
// `git rm -- <path>` for a deleted path. It throws SideLost when a file without markers ends as the task side had it, and the other side
// changed it (AC-PRG174). Line ends make no difference here: matchEnds can change them after the resolve step (AC-PRG200). who: the other side. at: the path for the user. said: ImplementResult.deletedFiles. Only an entry for a file that the task changed and the other
// side deleted counts. A file that the other side changed and the task deleted always gets the version of the other side. notes: of the
// stops before, and this stop adds the notes about a side whose changes are gone (AC-PRG175, AC-PRG275 to AC-PRG278). A note about a deleted
// file has the path as its key, so the note of a later stop replaces it. A stop without such a note takes an older one out only when nothing
// is lost: the task deletes the file in the end, or it adds a file again that it had deleted.
export async function stageResolved(
  wt: Worktree,
  files: Conflict[],
  who: string,
  at: (path: string) => string,
  said: ImplementResult["deletedFiles"],
  notes: SideNotes,
): Promise<void> {
  await matchEnds(wt, files);
  const paths = ["--pathspec-from-file=-", "--pathspec-file-nul"];
  const back = files.filter((f) => f.from && !f.task && f.other).map((f) => f.path);
  // git-checkout(1): --ours is stage 2 and --theirs is stage 3.
  if (back.length) await wtGit(wt, ["checkout", (await inMerge(wt)) ? "--theirs" : "--ours", ...paths], { stdin: nul(back) });
  // Two entries that disagree keep the file.
  const entryOf = (f: Conflict) => {
    const mine = f.from && f.task && !f.other ? said.filter((x) => x.path === at(f.path)) : [];
    return mine.find((x) => x.action === "keep") ?? mine[0];
  };
  const stage = new Map<string, string[]>();
  for (const f of files) {
    // git-config(1), core.fileMode: without it, git add takes the mode of HEAD or of the merge base. The side that changed the mode gives it.
    // Two new files have no merge base, so the bit of either side counts.
    const { from, task, other } = f;
    const mode = task && other ? (task.mode === (from?.mode ?? "100644") ? other : task).mode : (task ?? other)?.mode;
    // AC-PRG286: settled without the other side: the task deletes the file in a later commit, so both sides deleted it.
    const gone = (f.settled && from && !other) || entryOf(f)?.action === "delete" || !statOf(join(wt.repo, ...f.path.split("/")));
    const how = gone ? "rm -q" : mode ? `add --chmod=${mode === "100755" ? "+x" : "-x"}` : "add";
    stage.set(how, [...(stage.get(how) ?? []), f.path]);
  }
  for (const [how, list] of stage) await wtGit(wt, [...how.split(" "), ...paths], { stdin: nul(list) });
  const now = new Map<string, Entry[]>();
  for (const some of chunks(files.map((f) => f.path))) for (const [p, e] of await indexEntries(wt, ["-s", "--", ...some])) now.set(p, e);
  const result = (f: Conflict) => now.get(f.path)?.[0]?.oid;
  const ends = await endsOf(
    wt,
    files.flatMap((f) => [f.from?.oid, f.task?.oid, f.other?.oid, result(f)]),
  );
  // git diff compares two blobs without a path, so no attribute counts.
  const same = async (a: string | undefined, b: string | undefined) => {
    if (a === b || !a || !b) return a === b;
    const [x, y] = [ends.get(a), ends.get(b)];
    if (x === "-text" || y === "-text" || (x === y && x !== "mixed")) return false;
    return !(await wtGit(wt, ["diff", "--numstat", "--ignore-cr-at-eol", a, b])).trim();
  };
  const add = (path: string, side: string, lost: string) => {
    const text = versionNote(path, side, lost);
    notes.set(text, { text });
  };
  for (const f of files) {
    const [from, task, other, end] = [f.from?.oid, f.task?.oid, f.other?.oid, result(f)];
    // git-merge-tree(1), CONFLICT (rename/rename): one file with two new names has one entry per name, with the same merged object.
    const twin = !from && !other && end && files.find((x) => !x.from && !x.task && x.other?.oid === task && result(x));
    if (twin && files.some((x) => x.from && !x.task && !x.other))
      throw new SideLost(`${at(f.path)} and ${at(twin.path)} are one file with two new names, one from this task and one from ${who}`);
    const path = at(f.path);
    if ((f.settled && !other) || (task && notes.get(path)?.file?.end === "back")) notes.delete(path);
    if (f.settled) continue;
    if (from && other && !task) {
      notes.set(path, { text: backAgainNote(path, who), file: { path: f.path, end: "back", who } });
      continue;
    }
    const entry = entryOf(f);
    if (from && task && !other && (!end || entry || !(await same(end, task)))) {
      const file = { path: f.path, later: f.later, end: end ? ("kept" as const) : ("gone" as const), who, why: entry?.why };
      notes.set(path, { text: (end ? keptNote : goneNote)(path, who, file.why), file });
      continue;
    }
    // A path that only one side has is a new name or a new file. Its other name tells what is lost.
    if ((!from && !(task && other)) || (await same(task, other))) continue;
    if ((await same(end, task)) && !(await same(other, from))) {
      if (!f.marked) throw new SideLost(`${path} is still as this task has it, but ${who} ${other ? "changed" : "deleted"} it`);
      add(path, "this task", who);
    } else if (end && (await same(end, other)) && !(await same(task, from))) add(path, who, "this task");
  }
}

// The line ends of each blob, as git-ls-files(1) --eol names them: lf, crlf, mixed, none, or -text for a binary file.
async function endsOf(wt: Worktree, blobs: (string | undefined)[]): Promise<Map<string, string>> {
  const ends = new Map<string, string>();
  const oids = [...new Set(blobs.filter((o) => o !== undefined))];
  if (!oids.length) return ends;
  const tmp = mkdtempSync(join(tmpdir(), "rl-ends-"));
  try {
    const extra = { GIT_INDEX_FILE: join(tmp, "index") };
    await wtGit(wt, ["update-index", "-z", "--index-info"], { stdin: nul(oids.map((o) => `100644 ${o}\t${o}`)), extra });
    // "i/<eolinfo> w/<eolinfo> attr/<eolattr>\t<path>".
    for (const x of (await wtGit(wt, ["ls-files", "--eol", "-z"], { extra })).split("\0")) {
      const m = /^i\/(\S*)[^\t]*\t(.+)$/.exec(x);
      if (m) ends.set(m[2] as string, m[1] as string);
    }
  } finally {
    await removePath(tmp);
  }
  return ends;
}

// The files of from..to that are new or whose line ends changed. only: look at these paths.
export async function endsChanged(wt: Worktree, from: string, to: string, only?: string[]): Promise<string[]> {
  const rows: { old: string; now: string; path: string }[] = [];
  const diff = ["diff", "--raw", "-z", "--no-abbrev", "--no-renames", "--ignore-submodules=all", "--diff-filter=AM", from, to, "--"];
  for (const some of only ? chunks(only) : [[]]) {
    // git-diff(1) --raw -z: ":<mode> <mode> <oid> <oid> <status>" NUL "<path>" NUL.
    const raw = (await wtGit(wt, [...diff, ...some])).split("\0");
    for (let k = 0; k + 1 < raw.length; k += 2) {
      const [, mode, old, now] = (raw[k] as string).split(" ");
      if (mode?.startsWith("100")) rows.push({ old: old as string, now: now as string, path: raw[k + 1] as string });
    }
  }
  const real = (o: string) => (/^0+$/.test(o) ? undefined : o);
  const ends = await endsOf(
    wt,
    rows.flatMap((r) => [real(r.old), r.now]),
  );
  return rows.filter((r) => ends.get(r.old) !== ends.get(r.now)).map((r) => r.path);
}

// matchEol for the files of a stop. HEAD is the task side of a merge and the other side of a rebase. The side that changed the line ends of
// the merge base gives them, as for the mode (AC-PRG190).
async function matchEnds(wt: Worktree, files: Conflict[]) {
  const ends = await endsOf(
    wt,
    files.flatMap(({ from, task, other }) => (from && task && other ? [from.oid, task.oid, other.oid] : [])),
  );
  const merge = await inMerge(wt);
  const [head, side]: string[][] = [[], []];
  for (const { path, from, task, other } of files) {
    const [f, t, o] = [from, task, other].map((e) => e && ends.get(e.oid));
    const want = t === f ? o : t;
    const swap = f !== undefined && t !== o && (t === f) === merge && want !== "none";
    (swap ? side : head)?.push(path);
  }
  if (head?.length) await matchEol(wt, [], head);
  if (side?.length) await matchEol(wt, [], side, merge ? "MERGE_HEAD" : "REBASE_HEAD");
}

// Stops the update before git replaces files that no commit holds. git-merge(1) and git-reset(1) --hard replace an ignored file without a
// word, and git deletes the ignored files in a folder that commit makes a file. merge: git writes no file that only the task branch
// deleted, so that file is not in the way. A tracked file under another name in upper and lower case gives the reason of refuseCaseTwin
// (AC-PRG300): commit has both names, or the tracked one would go away. point: of twinText.
// shortcut: a file that git puts into a renamed folder has another name than in commit; read `git merge-tree` when that happens.
async function refuseWay(wt: Worktree, commit: string, full: string, merge = false, point = false) {
  const names = async (args: string[]) => (await wtGit(wt, args)).split("\0").filter(Boolean);
  const diff = ["diff-tree", "-r", "-z", "--no-renames", "--name-only"];
  const way = await inTheWay(wt, "HEAD", commit);
  if (!way.length) return;
  const from = merge && (await wtGit(wt, ["merge-base", "HEAD", commit]).catch(() => "")).trim();
  const theirs = from ? await names([...diff, from, commit]) : null;
  const real = theirs ? way.filter((w) => theirs.some((p) => p === w || p.startsWith(`${w}/`) || w.startsWith(`${p}/`))) : way;
  const { loose, twin } = await splitWay(wt, real);
  if (loose.length) throw wayText(wt, full, "no commit holds", loose);
  if (twin) throw new UpdateAbort(twinText(full, twin, { point }));
}
const wayText = (wt: Worktree, full: string, what: string, paths: string[]) =>
  new UpdateAbort(
    `${full || "The main repository"} has files that ${what}, and the update would replace them: ${listOf(paths)}. Move them out of the folder ${wt.repo}, then try again`,
  );
async function refuseReplay(wt: Worktree, base: string, full: string) {
  const way = await inTheReplay(wt, base);
  if (way.length) throw wayText(wt, full, "git does not track", way);
}

// spec.md section 6.18.3 step 3: `git rebase --onto <new base head> <base_commit> <branch>` before the first push, else
// `git merge --no-ff -m "<KEY>: merge <base> into <branch>" <new base head>`. Returns the first stop, or null when it ended clean.
export async function startUpdate(
  wt: Worktree,
  o: { mode: "rebase" | "merge"; newBaseHead: string; baseCommit: string; key: string; base: string; full: string },
  who: { name: string; email: string },
): Promise<Stop | null> {
  for (const h of [o.newBaseHead, o.baseCommit]) if (!HASH.test(h)) throw new UpdateAbort(`Invalid commit hash: ${h}`);
  await refuseWay(wt, o.newBaseHead, o.full, o.mode === "merge");
  if (o.mode === "rebase") await refuseReplay(wt, o.baseCommit, o.full);
  const args =
    o.mode === "rebase"
      ? ["rebase", "--no-verify", "--onto", o.newBaseHead, o.baseCommit, wt.branch]
      : ["merge", "--no-ff", "--no-verify", "-m", `${o.key}: merge ${o.base} into ${wt.branch}`, o.newBaseHead];
  return run(wt, o.mode, o.full, args, who);
}

// One merge of an update after the lower part merged (spec.md section 6.20.10, steps 3a, 3c, and 3d), or of the task branch on the server
// (AC-PRG99, AC-PRG100). ours: `-s ours` records a commit whose changes the branch already holds. ff: a head that holds HEAD needs no merge
// commit. Returns the first stop, or null when it ended clean.
export async function mergeInto(
  wt: Worktree,
  o: { head: string; message: string; ours?: boolean; ff?: boolean; full: string },
  who: { name: string; email: string },
): Promise<Stop | null> {
  if (!HASH.test(o.head)) throw new UpdateAbort(`Invalid commit hash: ${o.head}`);
  if (!o.ours) await refuseWay(wt, o.head, o.full, true);
  const args = ["merge", o.ff ? "--ff" : "--no-ff", "--no-verify", ...(o.ours ? ["-s", "ours"] : []), "-m", o.message, o.head];
  return run(wt, "merge", o.full, args, who);
}

// true: head, by default the worktree branch, holds the commit (`git merge-base --is-ancestor`).
export const holds = (wt: Worktree, commit: string, head = "HEAD") =>
  wtGit(wt, ["merge-base", "--is-ancestor", commit, head]).then(
    () => true,
    () => false,
  );

// AC-PRG106: the base commit after a merge of the task branch, whose commits can hold a newer base. baseHead: the fetched base head.
// AC-PRG205: a branch that no longer holds the base commit got another start by hand.
export async function baseAfter(wt: Worktree, baseCommit: string, head: string, baseHead: string | null): Promise<string> {
  const at = baseHead && (await wtGit(wt, ["merge-base", head, baseHead]).catch(() => "")).trim();
  return at && ((await holds(wt, baseCommit, at)) || !(await holds(wt, baseCommit, head))) ? at : baseCommit;
}

// spec.md section 6.20.10 step 3b, the squash check: S has one parent, S is an ancestor of M1, and `git merge-tree --write-tree S^1
// A_final` prints the tree of S. Returns S^1, or null when any part fails. A git before 2.38 has no --write-tree, and a conflict exits 1:
// both fail the check.
export async function squashCheck(dataDir: string, cache: string, s: string, aFinal: string, m1: string): Promise<string | null> {
  if (![s, aFinal, m1].every((h) => HASH.test(h))) return null;
  try {
    const [, parent, ...more] = (await cacheGit(dataDir, cache, ["rev-list", "--parents", "-n", "1", s])).trim().split(" ");
    if (!parent || more.length || !(await isAncestor(dataDir, cache, s, m1))) return null;
    const tree = (await cacheGit(dataDir, cache, ["merge-tree", "--write-tree", parent, aFinal])).split("\n")[0]?.trim();
    return tree === (await cacheGit(dataDir, cache, ["rev-parse", `${s}^{tree}`])).trim() ? parent : null;
  } catch {
    return null;
  }
}

// AC-PRG132: true when a merge of head into target changes no file, also after a squash merge. git-merge-tree(1): exit 1 is a conflict, so
// there is a change. Another failure throws: a git before 2.38 has no --write-tree.
async function addsNothing(dataDir: string, cache: string, target: string, head: string): Promise<boolean> {
  const tree = await cacheGit(dataDir, cache, ["merge-tree", "--write-tree", "--no-messages", target, head]).catch((e) => {
    if (e instanceof GitError && e.message.includes("(exit 1)")) return "";
    throw e;
  });
  return tree.trim() === (await cacheGit(dataDir, cache, ["rev-parse", "--verify", "--quiet", `${target}^{tree}`])).trim();
}

// AC-PRG335: target holds the commit, or everything in it, also after a squash or a rebase.
export const hasWork = async (dataDir: string, cache: string, target: string, commit: string) =>
  (await isAncestor(dataDir, cache, commit, target)) || (await addsNothing(dataDir, cache, target, commit));

// AC-PRG239: the change of a branch that target has, from its start commit to its tip. After an update that merged target, base..head changes
// no file, also when target lost the change. So this walks back over such updates to the tip before them. starts: the base
// commits that the branch had (repos.ts startsOf). The one of that tip counts, else the newest one that the tip holds: the app did not see
// the tip before a merge by hand. null: the commits of the branch cancel each other out. undefined: no start commit is known.
async function ownChange(
  dataDir: string,
  cache: string,
  base: string,
  head: string,
  target: string,
  starts: readonly Start[],
): Promise<{ from: string; to: string } | null | undefined> {
  const read = async (...args: string[]) => (await cacheGit(dataDir, cache, args)).trim().split("\n");
  const same = async (a: string, b: string) => {
    const [x, y] = await read("rev-parse", `${a}^{tree}`, `${b}^{tree}`);
    return x === y;
  };
  // An old head of target is on its first-parent line. A commit of a colleague that the branch merged is not.
  const wasHead = async (c: string) => (await read("rev-list", "--first-parent", target, "--not", `${c}^@`)).includes(c);
  for (let start = base, tip = head; ; ) {
    let update: { at: string; before: string; onto: string } | undefined;
    for (const line of await read("rev-list", "--first-parent", "--merges", "--parents", `${start}..${tip}`)) {
      const [at = "", before = "", onto] = line.split(" ");
      if (!onto || (onto !== start && !(await wasHead(onto)))) continue;
      update = { at, before, onto };
      break;
    }
    const from = update?.onto ?? start;
    if (!(await same(from, tip))) return { from, to: tip };
    if (!update || !(await same(from, update.at))) return null;
    const { before } = update;
    let older = starts.findLast((x) => x.head === before)?.base;
    for (const c of [start, ...starts.map((x) => x.base).reverse()]) if (!older && (await isAncestor(dataDir, cache, c, before))) older = c;
    if (!older) return undefined;
    start = older;
    tip = before;
  }
}

// AC-PRG196, AC-PRG238: true when target has the commits base..head and not the whole change, or the app cannot know. The change goes onto
// target again, with its start as the merge base, so the merge changes each file whose change somebody took out. A conflict is a newer edit
// in target, which stays: -X decides text, and conflicts has the other paths. git before 2.43 has no -X here and throws.
// strict (AC-PRG249): a conflict counts as taken out too.
async function takenOut(
  dataDir: string,
  cache: string,
  base: string,
  head: string,
  target: string,
  starts: readonly Start[],
  strict: boolean,
): Promise<boolean> {
  const own = await ownChange(dataDir, cache, base, head, target, starts);
  if (!own) return own === undefined;
  const { env } = gitSetup(longPath(dataDir));
  const { tree, conflicts } = await mergeTree({ cache, env, mergeBase: target }, own.from, own.to, strict ? [] : ["-X", "theirs"]);
  if (strict && conflicts.size) return true;
  const names = await cacheGit(dataDir, cache, ["diff-tree", "-r", "-z", "--no-renames", "--name-only", target, tree]);
  return names.split("\0").some((f) => f && !conflicts.has(f));
}

// AC-PRG132, AC-PRG196: whether target has the change base..head. undone: it has the commits, and at least a part of the change is not
// there any more, or the app cannot know. starts: repos.ts startsOf.
export async function landedIn(
  dataDir: string,
  cache: string,
  base: string | null,
  head: string,
  target: string,
  starts: readonly Start[],
  strict = false,
): Promise<"yes" | "no" | "undone"> {
  if (!(await addsNothing(dataDir, cache, target, head))) return "no";
  return base && (await takenOut(dataDir, cache, base, head, target, starts, strict)) ? "undone" : "yes";
}

export type LowerMerge = { how: "merge" | "squash" | "other"; s: string | null; parent: string | null };

// spec.md section 6.20.10, after the lower part merged. merge: A_final is an ancestor of M1 (a merge commit or a fast-forward). squash: the
// squash check of S holds. other: any other merge. mergeCommit reads S (provider.mergeCommit); it runs only when A_final is not in M1.
export async function lowerMerge(
  dataDir: string,
  cache: string,
  aFinal: string | null,
  m1: string,
  mergeCommit: () => Promise<string | null>,
): Promise<LowerMerge> {
  if (aFinal && HASH.test(aFinal) && (await isAncestor(dataDir, cache, aFinal, m1))) return { how: "merge", s: null, parent: null };
  const s = await mergeCommit();
  const parent = s && aFinal ? await squashCheck(dataDir, cache, s, aFinal, m1) : null;
  return { how: parent ? "squash" : "other", s, parent };
}

async function run(wt: Worktree, mode: "rebase" | "merge", full: string, args: string[], who: { name: string; email: string }) {
  // The abort of the update removes the link (guardReset).
  const links = await linksInPlace(wt);
  if (links.length)
    throw new UpdateAbort(
      `${full || "The main repository"} has a link in the place of files that git tracks, and the update would change the files in its target: ${listOf(links)}`,
    );
  try {
    await wtGit(wt, args, { extra: ids(who) });
    return null;
  } catch (e) {
    const stop = await stopOf(wt, mode, full);
    if (stop) return stop;
    const name = full || "the main repository";
    const text = (e as Error).message;
    // Windows refuses a ":" in the name that git gives the file, so the rebase fails before it writes the index.
    const odd = /invalid path '(.+)'/.exec(text)?.[1];
    const clash = odd && ((await inRebase(wt)) || (await inMerge(wt))) ? await folderClash(wt, [odd]) : null;
    if (clash) throw clashText(full, clash);
    const why = moveText(e, name, wt.repo);
    const plain = why.replace(/^hint:.*(?:\n|$)/gm, "").trim();
    throw new UpdateAbort(why === text ? `git ${args[0]} failed in ${name}: ${plain}` : why);
  }
}

// spec.md section 6.18.4, Continue: after stageResolved, the gitlinks at their commits (`git update-index --cacheinfo`), then
// `git rebase --continue` or `git commit --no-edit`. base: the base commit of the rebase. A file can come into its way during a resolve step. Returns the next stop of
// a rebase, or null.
export async function continueUpdate(
  wt: Worktree,
  mode: "rebase" | "merge",
  full: string,
  gitlinks: Map<string, string>,
  who: { name: string; email: string },
  base: string,
): Promise<Stop | null> {
  for (const [p, commit] of gitlinks) await setGitlink(wt, p, commit);
  if (mode === "rebase") await refuseReplay(wt, base, full);
  // git-merge(1): MERGE_MSG lists the conflicts in # lines, and --no-edit alone keeps them.
  const commit = ["commit", "--no-edit", "--cleanup=strip", "--no-verify", "-q"];
  return run(wt, mode, full, mode === "rebase" ? ["rebase", "--continue"] : commit, who);
}

export async function setGitlink(wt: Worktree, path: string, commit: string, extra?: Record<string, string>) {
  if (!HASH.test(commit)) throw new UpdateAbort(`Invalid commit hash: ${commit}`);
  await wtGit(wt, ["update-index", "--cacheinfo", `160000,${commit},${path}`], { extra });
}

// next: what the user can do, or nothing.
export const pointerText = (parent: string, base: string, path: string, sub: string, next = "") =>
  `The new ${base} of ${parent} points ${path} at a commit that the ${sub} task branch does not contain.${next && ` ${next}`}`;

// spec.md section 6.18.3, Pointer: a gitlink conflict resolves to the new submodule head when the gitlink of the parent's new base head
// is an ancestor of it (`git merge-base --is-ancestor` in the submodule cache). merged: the submodule PR merged, so the gitlink of the base
// wins when it holds the submodule head. AC-LG64: after a squash the head has the change of that gitlink and not its commit, so it is enough
// that a merge of the gitlink into the head changes no file. A change that the head does not have, also of somebody else, fails that check.
// Else the update aborts with the pointer sentence. A stop that names its clicks (next) stays.
export async function pointerFor(
  dataDir: string,
  parent: { wt: Worktree; name: string; base: string; newBaseHead: string },
  sub: { path: string; name: string; cache: string; head: string; merged: boolean; next: string },
): Promise<string> {
  const at = await gitlinkAt(parent.wt, parent.newBaseHead, sub.path);
  if (at && (await isAncestor(dataDir, sub.cache, at, sub.head))) return sub.head;
  if (at && sub.merged && (await isAncestor(dataDir, sub.cache, sub.head, at))) return at;
  if (at && !sub.merged && !sub.next && (await addsNothing(dataDir, sub.cache, sub.head, at).catch(() => false))) return sub.head;
  throw new UpdateAbort(pointerText(parent.name, parent.base, sub.path, sub.name, sub.next));
}

// Commits the gitlink of path at commit in the parent worktree, unless it is already there (spec.md section 6.18.3, Pointer). Both
// callers commit after the update of the parent ends, so the commit has one parent. go: what the user does when HEAD moved.
// from: the head that the caller checked. The commit holds the tree of from and the gitlink only, also when the user stages or commits a file at the same time (AC-PRG91). Returns the
// commit, or null when from already has the gitlink.
export async function commitPointer(
  wt: Worktree,
  path: string,
  commit: string,
  message: string,
  who: { name: string; email: string },
  go: string,
  from?: string,
): Promise<string | null> {
  const parent = from ?? (await headOf(wt));
  if ((await gitlinkAt(wt, parent, path)) === commit) return null;
  refusePaused(wt);
  const tmp = mkdtempSync(join(tmpdir(), "rl-pointer-"));
  let made: string;
  try {
    const extra = { ...ids(who), GIT_INDEX_FILE: join(tmp, "index") };
    await wtGit(wt, ["read-tree", parent], { extra });
    await setGitlink(wt, path, commit, extra);
    const tree = (await wtGit(wt, ["write-tree"], { extra })).trim();
    made = (await wtGit(wt, ["commit-tree", tree, "-p", parent, "-F", "-"], { stdin: message, extra })).trim();
  } finally {
    await removePath(tmp);
  }
  // The index first: after a stop between the two, a commit by hand holds the new pointer and not the old one.
  await setGitlink(wt, path, commit);
  await wtGit(wt, ["update-ref", "-m", "rl: point a submodule", "HEAD", made, parent]).catch(() => {
    throw new UpdateAbort(`${wt.branch} changed while the app moved the pointer of ${path}. ${go}`);
  });
  return made;
}

// spec.md section 6.18.4, Marker check: in each unmerged path that still exists, no line starts with <<<<<<<, |||||||, or >>>>>>> at the
// marker size, followed by a space or the line end. The size comes from `git check-attr conflict-marker-size`, else 7. git
// wrote the markers with the attributes of HEAD, and the worktree can have the merged .gitattributes already. A new name that meets
// another file gets markers one character longer (merge-ort.c, extra_marker_size), and the index entry of that file holds them (AC-PRG204).
// A lone ======= line is valid text. A document can show such lines in its own text, so a line counts only when the file has it more often
// than each side (AC-PRG189). An index entry counts only when a commit has it. Returns the first path with a marker, or null.
export const markerLeft = async (wt: Worktree, files: Marked[]): Promise<string | null> => (await withMarkers(wt, files))[0] ?? null;
type Marked = Pick<Conflict, "path" | "task" | "other">;
async function withMarkers(wt: Worktree, all: Marked[]): Promise<string[]> {
  const files = all.filter((f) => statOf(join(wt.repo, ...f.path.split("/")))?.isFile());
  if (!files.length) return [];
  // git-check-attr(1) with -z: "<path> NUL <attribute> NUL <info> NUL".
  const stdin = nul(files.map((f) => f.path));
  // A temp index of HEAD: --source needs git 2.40.
  const tmp = mkdtempSync(join(tmpdir(), "rl-attr-"));
  let out: string[];
  try {
    const extra = { GIT_INDEX_FILE: join(tmp, "index") };
    await wtGit(wt, ["read-tree", "HEAD"], { extra });
    out = (await wtGit(wt, ["check-attr", "--cached", "-z", "--stdin", "conflict-marker-size"], { stdin, extra })).split("\0");
  } finally {
    await removePath(tmp);
  }
  const size = new Map<string, number>();
  for (let k = 0; k + 2 < out.length; k += 3) {
    const n = Number(out[k + 2]);
    size.set(out[k] as string, Number.isSafeInteger(n) && n > 0 ? n : MARKER_SIZE);
  }
  const linesOf = (f: Marked, text: string) => {
    const n = size.get(f.path) ?? MARKER_SIZE;
    const re = new RegExp(`^(?:<{${n},${n + 1}}|\\|{${n},${n + 1}}|>{${n},${n + 1}})(?: |$)`);
    return text.split(/\r?\n/).filter((l) => re.test(l));
  };
  const found = files.flatMap((f) => {
    const lines = linesOf(f, readFileSync(join(wt.repo, ...f.path.split("/")), "utf8"));
    return lines.length ? [{ f, lines }] : [];
  });
  if (!found.length) return [];
  const names = new Map<string, string[]>(found.map(({ f }) => [f.path, []]));
  const held = new Set<string>();
  const other = (await inMerge(wt)) ? ["MERGE_HEAD"] : (await inRebase(wt)) ? ["REBASE_HEAD"] : [];
  for (const rev of ["HEAD", ...other])
    for (const x of (await wtGit(wt, ["ls-tree", "-r", "-z", rev])).split("\0")) {
      const [meta, path] = x.split("\t");
      const oid = meta?.split(" ")[2] as string;
      held.add(oid);
      names.get(path as string)?.push(oid);
    }
  const sidesOf = (f: Marked) => [
    ...(names.get(f.path) as string[]),
    ...[f.task, f.other].flatMap((e) => (e && held.has(e.oid) ? [e.oid] : [])),
  ];
  // git-grep(1) with -z: "<object> NUL <line>". It searches blobs too, and exit 1 is no match.
  const blobs = new Map<string, string>();
  for (const some of chunks([...new Set(found.flatMap(({ f }) => sidesOf(f)))])) {
    const hits = await wtGit(wt, ["grep", "-a", "-z", "-E", "^[<|>]", ...some, "--"]).catch((e) => {
      if (e instanceof GitError && e.message.includes("(exit 1)")) return "";
      throw e;
    });
    for (const m of hits.matchAll(/^([0-9a-f]{40,64})\0(.*)$/gm)) blobs.set(m[1] as string, `${blobs.get(m[1] as string) ?? ""}${m[2]}\n`);
  }
  const times = (list: string[], l: string) => list.filter((x) => x === l).length;
  return found
    .filter(({ f, lines }) => {
      const sides = sidesOf(f).map((oid) => linesOf(f, blobs.get(oid) ?? ""));
      return lines.some((l) => times(lines, l) > Math.max(0, ...sides.map((s) => times(s, l))));
    })
    .map(({ f }) => f.path);
}

// delete-conflicts.md, step 2: per file, because one large file must not hide the change of another one.
const CHANGE_MAX = 10_000;
// spec.md section 6.18.4: context/conflicts.md, untrusted data. It names the sides "base side" and "task side", because a rebase and a
// merge swap ours and theirs. theirs: the commits of the server branch base in "Get their commits" (AC-PRG171). Then the other side is the
// "server side".
export function conflictsFile(o: {
  name: string;
  full: string;
  base: string;
  newBaseHead: string;
  mode: "rebase" | "merge";
  files: Conflict[];
  theirs?: TheirCommitsDto;
}): ContextFile {
  const sides = o.theirs
    ? 'Other people pushed commits to the branch of this task on the server. The app merges them into the task branch. In each conflict, the lines between "<<<<<<<" and "=======" are the task side, and the lines between "=======" and ">>>>>>>" are the server side.'
    : o.mode === "rebase"
      ? 'The app replays the task commits on the newest base. In each conflict, the lines between "<<<<<<<" and "=======" are the base side, and the lines between "=======" and ">>>>>>>" are the task side.'
      : 'The app merges the newest base into the task branch. In each conflict, the lines between "<<<<<<<" and "=======" are the task side, and the lines between "=======" and ">>>>>>>" are the base side.';
  const at = (p: string) => (o.full ? `${o.full}/${p}` : p);
  const side = o.theirs ? "server side" : "base side";
  // The entries tell a delete and a new name. A file that both sides have and that has no markers is binary, or its attributes stop the merge
  // of its lines (gitattributes(5), merge).
  const kind = (f: Conflict) => {
    if (f.marked) return "text with conflict markers";
    if (f.task && f.task.oid === f.other?.oid) return "the same text on both sides, only the file mode differs";
    if (f.task && f.other)
      return `binary: both sides changed it. The file on disk is the version of the ${o.mode === "rebase" ? side : "task side"}`;
    if (f.from && f.task) return `changed or renamed on the task side, deleted on the ${side}`;
    if (f.from && f.other) return `changed or renamed on the ${side}, deleted on the task side`;
    if (f.from) return "renamed: each side gave this file another name";
    return `a new name or a new file of the ${f.task ? "task side" : side}`;
  };
  return {
    name: "conflicts.md",
    text: [
      "# Conflicts",
      "",
      `- Repository: ${o.name} at ./repo${o.full ? `/${o.full}` : ""}`,
      `- ${o.theirs ? "Server branch" : "Base"}: ${o.base} at ${o.newBaseHead}`,
      `- Mode: ${o.mode}`,
      "",
      sides,
      "",
      ...(o.theirs
        ? [
            "## Commits of the server side, newest first",
            "",
            ...o.theirs.newest.map((c) => `- ${c.hash} ${c.author}: ${c.title}`),
            ...(o.theirs.count > o.theirs.newest.length ? [`- and ${o.theirs.count - o.theirs.newest.length} more`] : []),
            "",
          ]
        : []),
      "## Files with conflicts (paths from ./repo)",
      "",
      ...o.files.map((f) => `- ${at(f.path)} (${kind(f)})`),
      "",
      ...o.files.flatMap((f) => {
        if (!f.change) return [];
        const cut = f.change.length > CHANGE_MAX ? ", the first 10,000 characters" : "";
        return [
          `## The change of ${at(f.path)} on the ${f.task ? "task side" : side}${cut}`,
          "",
          ...f.change
            .slice(0, CHANGE_MAX)
            .split(/\r?\n|\r/)
            .map((l) => `    ${l}`),
          "",
        ];
      }),
    ].join("\n"),
  };
}

// ---------- Several repositories ----------

const childPaths = (trees: readonly RepoTree[], t: RepoTree) =>
  new Set(trees.filter((x) => x.row.parent === t.row.id && x.row.role === "submodule").map((x) => x.row.path ?? ""));
const under = (full: string, p: string) => (full ? `${full}/${p}` : p);

// The paths that differ from the index in the stopped repository and its untracked files, each with a hash of its bytes. git can
// leave untracked files at a stop, for example <path>~HEAD after a rename conflict, so the check compares the state around the step.
async function looseFiles(wt: Worktree): Promise<Map<string, string>> {
  const diff = (await wtGit(wt, ["diff", "--name-only", "-z", "--ignore-submodules=all"])).split("\0");
  const added = (await wtGit(wt, ["ls-files", "-z", "--others", "--exclude-standard"])).split("\0");
  const out = new Map<string, string>();
  for (const p of new Set([...diff, ...added])) {
    if (!p) continue;
    const f = join(wt.repo, ...p.split("/"));
    const st = statOf(f);
    out.set(p, !st ? "gone" : st.isFile() ? String(Bun.hash(readFileSync(f))) : st.isSymbolicLink() ? "link" : "other");
  }
  return out;
}

// The state that a resolve step may not change, right before the step: the loose files of the stopped repository and the status of
// every other repository.
export type ResolveSnapshot = { files: Map<string, string>; status: Map<RepoTree, Set<string>> };
export async function resolveSnapshot(trees: readonly RepoTree[], conflict: RepoTree): Promise<ResolveSnapshot> {
  const out: ResolveSnapshot = { files: await looseFiles(conflict.wt as Worktree), status: new Map() };
  for (const t of trees) if (t.wt && t !== conflict) out.status.set(t, new Set((await status(t.wt)).map((e) => e.path)));
  return out;
}

// spec.md section 6.18.4, Path check of a resolve step: each changed path is an unmerged path of this stop. Every other repository
// stays as it was, apart from the gitlinks of its submodules. No file outside repo/, no link, no ignored file, and no changed git link.
export async function resolveProblems(
  trees: readonly RepoTree[],
  conflict: RepoTree,
  paths: readonly string[],
  before: ResolveSnapshot,
  context: ReadonlyMap<string, string | Uint8Array>,
  ignored: IgnoredSnapshot,
): Promise<PathProblem[]> {
  const problems: PathProblem[] = [];
  const allowed = new Set(paths);
  const main = trees.find((x) => x.row.role === "main")?.wt as Worktree;
  for (const t of deepestFirst(trees)) {
    if (!t.wt) {
      if (t.row.access === "none" && trees.find((x) => x.row.id === t.row.parent)?.wt)
        for (const p of noneChanges(trees, t)) problems.push({ path: p, reason: "The step changed a repository without access." });
      continue;
    }
    if (!gitLinkOk(t.wt)) problems.push({ path: under(t.full, ".git"), reason: "The step changed the git link of the worktree." });
    const kids = childPaths(trees, t);
    let changed: string[];
    if (t === conflict) {
      const after = await looseFiles(t.wt);
      changed = [...new Set([...after.keys(), ...before.files.keys()])].filter(
        (p) => !allowed.has(p) && after.get(p) !== before.files.get(p),
      );
      for (const p of paths)
        for (const l of linksOn(t.wt.repo, p)) problems.push({ path: under(t.full, l), reason: "A step may not make links." });
    } else {
      const was = before.status.get(t) ?? new Set<string>();
      changed = (await status(t.wt)).map((e) => e.path).filter((p) => !was.has(p) && !kids.has(p.replace(/\/+$/, "")));
    }
    for (const p of changed) problems.push({ path: under(t.full, p), reason: "The path has no conflict." });
  }
  for (const p of outsideRepo(main, context, addedFolders(trees)))
    problems.push({ path: `../${p}`, reason: "A step may change files only in repo/." });
  for (const p of ignoredChanges(ignored, await ignoredSnapshot(main)))
    problems.push({ path: p, reason: "A step may not write a file that git ignores." });
  return problems;
}

// spec.md section 6.18.4, Abort, and the restart recovery: first the guard of every repository (guardReset), because the abort of a rebase
// also replaces files. Then in each repository, `git rebase --abort` when a rebase runs, else `git merge --abort` when MERGE_HEAD exists, then the reset to <preHead> (resetWorktree), deepest first. A worktree of
// the task branch gets HEAD back on its branch first.
export async function resetToPre(trees: readonly RepoTree[], pre: UpdateDetail["preHeads"], say: Say) {
  const headFor = (t: RepoTree) => pre.find((x) => x.taskRepo === t.row.id);
  for (const t of trees) {
    const p = headFor(t);
    if (t.wt && p) await guardReset(t.wt, p.head, say);
  }
  for (const t of deepestFirst(trees)) {
    const p = headFor(t);
    if (!t.wt || !p) continue;
    if (await inRebase(t.wt)) await wtGit(t.wt, ["rebase", "--abort"]);
    else if (await inMerge(t.wt)) await wtGit(t.wt, ["merge", "--abort"]);
    if (t.wt.branch) await wtGit(t.wt, ["symbolic-ref", "HEAD", `refs/heads/${t.wt.branch}`]);
    await resetWorktree(t.wt, p.head, [], say);
    // The aborted commits can hold a name twice in another case (AC-PRG285). Where one file has both names, the reset deletes it with the
    // name that goes. git-checkout-index(1): without --force, it writes over no file.
    const gone = await wtGit(t.wt, ["ls-files", "-z", "--deleted"]);
    if (gone) await wtGit(t.wt, ["checkout-index", "-z", "--stdin"], { stdin: gone });
  }
}

// The heads of every repository of the part with a worktree, with the base and pinned commits of its row (spec.md section 6.18.3
// step 1). The main repository takes mainBase: the base commit of the part, else task.base_commit. The update sets
// baseChanged, which is of the part.
export async function headsOf(trees: readonly RepoTree[], mainBase: string | null): Promise<UpdateDetail["preHeads"]> {
  const out: UpdateDetail["preHeads"] = [];
  for (const t of trees)
    if (t.wt)
      out.push({
        taskRepo: t.row.id,
        head: await headOf(t.wt),
        baseCommit: t.row.role === "main" ? mainBase : t.row.base_commit,
        pinned: t.row.pinned,
        baseChanged: false,
      });
  return out;
}

// Fetches a missing commit of a submodule from its base branch, then from every branch (spec.md section 6.16.5, Fetch). false: the server
// has no branch with it.
export async function fetchSub(
  dataDir: string,
  task: number,
  trees: readonly RepoTree[],
  t: RepoTree,
  want: string,
  remote: (project: string, repo: string) => Promise<BranchRemote>,
): Promise<boolean> {
  const has = async () =>
    (
      await git([`--git-dir=${t.wt?.cache}`, "rev-parse", "--verify", "--quiet", `${want}^{commit}`], { env: t.wt?.env ?? {} }).catch(
        () => "",
      )
    ).trim() === want;
  const src = sourceOf(
    trees.map((x) => x.row),
    t.row,
  );
  if (!(await has()) && src.project && src.repo && src.base_branch) {
    const r = await remote(src.project, src.repo);
    const ns = `refs/rl/task/${task}/sub`;
    await fetchInto(dataDir, src.project, src.repo, r, [`+refs/heads/${src.base_branch}:${ns}/base`]);
    if (!(await has())) await fetchInto(dataDir, src.project, src.repo, r, [`+refs/heads/*:${ns}/heads/*`]);
  }
  return has();
}

// A submodule without commits of the task follows the gitlink of its parent after the update (its parent first). keep saves a commit by hand before the reset
// (AC-PRG60). source: what moved the gitlink, for the error text. Returns the moved rows with their new commit.
export async function followGitlinks(
  dataDir: string,
  task: number,
  trees: readonly RepoTree[],
  changed: ReadonlySet<number>,
  remote: (project: string, repo: string) => Promise<BranchRemote>,
  keep: (t: RepoTree, commit: string) => Promise<void>,
  say: Say,
  source = "The new base",
): Promise<{ row: TaskRepoRow; commit: string }[]> {
  const moved: { row: TaskRepoRow; commit: string }[] = [];
  for (const t of [...trees].sort((a, b) => a.row.depth - b.row.depth)) {
    if (t.row.role !== "submodule" || !t.wt || changed.has(t.row.id) || !t.row.path) continue;
    const parent = trees.find((x) => x.row.id === t.row.parent);
    if (!parent?.wt) continue;
    const want = await gitlinkAt(parent.wt, "HEAD", t.row.path);
    if (!want || want === (await headOf(t.wt))) continue;
    if (!(await fetchSub(dataDir, task, trees, t, want, remote)))
      throw new UpdateAbort(`${source} of the repository points ${t.full} at a commit that is on no branch of its server.`);
    await refuseWay(t.wt, want, t.full, false, true);
    await keep(t, want);
    await resetWorktree(t.wt, want, [], say);
    moved.push({ row: t.row, commit: want });
  }
  return moved;
}
