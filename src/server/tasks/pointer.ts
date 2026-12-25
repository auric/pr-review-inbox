// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// "Point <parent> at the merged commit" (docs/plans/review-v2/spec.md section 6.16.8, Pointer after a submodule merge): the check that
// the fetched base branch of the submodule holds the merge commit, and the gitlink commit in the parent worktree. pr.ts reads the merge
// commit before and pushes the parent after. All of it runs only on the user's click.
import type { Database } from "bun:sqlite";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { PointerLeave } from "../../shared/dto";
import { git } from "../review/git";
import { type BranchRemote, cachePath, fetchInto, gitSetup, locked, longPath } from "../review/workspace";
import { listOf, madeSet, repoLabel, unrecorded } from "./implement";
import { fullPath, type TaskRepoRow, taskRepos } from "./repos";
import { commitPointer } from "./update";
import { headOf, openRepoTrees, openWorktree, refusePaused, resetWorktree, status, trackedStatus, type Worktree, wtGit } from "./worktree";

const HASH = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

export const noMergeText = (parent: string, base: string, sub: string) =>
  `Bitbucket did not name the merge commit. Point ${parent} at the newest ${base} commit of ${sub}?`;

// The fetched head of the base branch of a submodule.
const pointerRef = (task: number, sub: number) => `refs/rl/task/${task}/pointer/${sub}`;

// Fetches the base branch of the submodule into its cache and returns its head. commit: the merge commit, which the base must hold
// (`git merge-base --is-ancestor`). null: the newest base commit, which the user confirmed.
export async function pointerTarget(
  dataDir: string,
  task: number,
  sub: { id: number; project: string; repo: string; base: string },
  remote: BranchRemote,
  commit: string | null,
): Promise<{ commit: string } | { error: string }> {
  const ref = pointerRef(task, sub.id);
  const cache = await fetchInto(dataDir, sub.project, sub.repo, remote, [`+refs/heads/${sub.base}:${ref}`]);
  const { env } = gitSetup(longPath(dataDir));
  const head = (await git([`--git-dir=${cache}`, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { env }).catch(() => "")).trim();
  const name = `${sub.project}/${sub.repo}`;
  if (!HASH.test(head)) return { error: `${sub.base} no longer exists in ${name}.` };
  if (commit === null) return { commit: head };
  if (!HASH.test(commit)) return { error: `Bitbucket named an invalid merge commit: ${commit}` };
  const holds = await git([`--git-dir=${cache}`, "merge-base", "--is-ancestor", commit, head], { env }).then(
    () => true,
    () => false,
  );
  return holds ? { commit } : { error: `The merge commit ${commit.slice(0, 12)} is not on ${sub.base} of ${name}.` };
}

// true: a branch or a tag on the server of the submodule holds the commit. The fetch prunes, so a deleted branch does not count.
export async function onServer(
  dataDir: string,
  task: number,
  sub: { id: number; project: string; repo: string },
  remote: BranchRemote,
  commit: string,
): Promise<boolean> {
  const ns = `refs/rl/task/${task}/server/${sub.id}`;
  const specs = ["heads", "tags"].map((x) => `+refs/${x}/*:${ns}/${x}/*`);
  const cache = await fetchInto(dataDir, sub.project, sub.repo, remote, specs, {}, true);
  const { env } = gitSetup(longPath(dataDir));
  // A commit that the cache does not have fails here, and the fetch would have brought it.
  const refs = await git([`--git-dir=${cache}`, "for-each-ref", "--count=1", `--contains=${commit}`, ns], { env }).catch(() => "");
  return refs.trim() !== "";
}

export const POINTER_LEAVE_SHOWN = 20;

// The commits that a move of the submodule branch would drop, after pointerTarget fetched the base: they are not on the base branch and not
// in source, the head of the merged PR. After a squash merge only source names the merged commits. A source that the cache does not have
// adds no exclusion.
export async function leaveOf(
  dataDir: string,
  task: number,
  sub: { id: number; project: string; repo: string },
  branch: string,
  source: string,
): Promise<PointerLeave> {
  const { env } = gitSetup(longPath(dataDir));
  const run = (args: string[]) =>
    git([`--git-dir=${cachePath(longPath(dataDir), { project: sub.project, repo: sub.repo, id: task })}`, ...args], { env }).then((x) =>
      x.trim(),
    );
  const head = await run(["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]);
  const has = HASH.test(source) && (await run(["rev-parse", "--verify", "--quiet", `${source}^{commit}`]).catch(() => "")) !== "";
  const range = [head, `^${pointerRef(task, sub.id)}`, ...(has ? [`^${source}`] : [])];
  const count = Number(await run(["rev-list", "--count", ...range]));
  const out = count ? await run(["log", `--max-count=${POINTER_LEAVE_SHOWN}`, "--format=%H %s", ...range]) : "";
  const commits = out
    .split("\n")
    .filter(Boolean)
    .map((l) => ({ hash: l.slice(0, l.indexOf(" ")), subject: l.slice(l.indexOf(" ") + 1) }));
  return { head, count, commits };
}

// Keeps head under an own ref in the app copy of the submodule. The name has the hash, so a second try writes the same ref.
export async function keepLeft(dataDir: string, task: number, sub: { project: string; repo: string }, head: string): Promise<string> {
  const ref = `refs/rl/task/${task}/backup/pointer-${head.slice(0, 12)}`;
  const cache = cachePath(longPath(dataDir), { ...sub, id: task });
  await locked(cache, () => git([`--git-dir=${cache}`, "update-ref", ref, head], { env: gitSetup(longPath(dataDir)).env }));
  return ref;
}

// The untracked paths on disk that a move of the files of wt from one commit to another would replace. `git reset --hard` replaces them
// without a word, also the files that git ignores. A path that differs only in case from a path that goes away can be the same file.
async function inTheWay(wt: Worktree, from: string, to: string): Promise<string[]> {
  const out = (await wtGit(wt, ["diff-tree", "-r", "-z", "--no-renames", "--name-status", from, to])).split("\0");
  const paths = (kind: string) => out.flatMap((p, k) => (k % 2 && out[k - 1] === kind ? [p] : []));
  const gone = paths("D").map((p) => p.toLowerCase());
  const found = new Set<string>();
  for (const p of paths("A"))
    for (let end = p.indexOf("/"); ; end = p.indexOf("/", end + 1)) {
      const at = end < 0 ? p : p.slice(0, end);
      const st = lstatSync(join(wt.repo, ...at.split("/")), { throwIfNoEntry: false });
      if (!st) break;
      if (end >= 0 && st.isDirectory()) continue;
      const low = at.toLowerCase();
      if (!gone.some((g) => g === low || g.startsWith(`${low}/`))) found.add(at);
      break;
    }
  return [...found];
}

type TaskRef = Parameters<typeof taskRepos>[1] & { key: string; base_commit: string | null };

// Commits the gitlink of the submodule at commit in the parent worktree with "<KEY>: point <path> at the merged commit", unless the
// parent already points there, and moves the submodule branch from its checked head to commit. Returns the parent head.
export async function commitGitlink(i: {
  dataDir: string;
  db: Database;
  t: TaskRef;
  part: { id: number; ord: number; branch: string };
  sub: TaskRepoRow;
  from: string;
  commit: string;
  who: { name: string; email: string };
}): Promise<{ head: string } | { error: string }> {
  const { t, part } = i;
  if (!t.base_commit) return { error: "The task has no approved plan." };
  const main = await openWorktree({
    dataDir: i.dataDir,
    db: i.db,
    project: t.project,
    repo: t.repo,
    task: t.id,
    ord: part.ord,
    branch: part.branch,
    base: t.base_commit,
  });
  const rows = taskRepos(i.db, t);
  const trees = await openRepoTrees({ dataDir: i.dataDir, db: i.db, task: t.id, ord: part.ord, branch: part.branch, main, rows });
  const tree = trees.find((x) => x.row.id === i.sub.id);
  const path = fullPath(rows, i.sub);
  if (!tree?.wt || i.sub.parent !== rows.find((r) => r.role === "main")?.id)
    return { error: `${path} is not an editable submodule of ${t.project}/${t.repo}.` };
  // spec.md AC-PRG57: the push of the parent would send a commit that no check saw. A commit in this submodule is not sent: the click showed
  // the commits that the move leaves out.
  const other = (await unrecorded(i.db, part.id, trees)).filter((x) => x.row.id !== i.sub.id);
  if (other.length)
    return {
      error: `${other.map((x) => repoLabel(x.row)).join(" and ")} has a commit that the app did not check. Click Run the checks again in More, then try again.`,
    };
  // spec.md AC-PRG67: the pointer commit takes the index of the parent, so only a staged change is in its way. git-status(1): the first
  // letter is the state of the index.
  refusePaused(main);
  const staged = (await trackedStatus(main)).filter((e) => e.xy[0] !== " " && e.path !== path).map((e) => e.path);
  if (staged.length)
    return {
      error: `${t.project}/${t.repo} has staged changes, and the pointer commit would take them: ${listOf(staged)}. Unstage them with git restore --staged in the folder ${main.repo}, then try again.`,
    };
  // fix-setup-checks.md section 4.2: the command-made set with the new files of the checks does not count as a change. The reset below
  // removes it in the submodule. Each other untracked file stays there.
  const made = madeSet(i.db, part.id, main, { untracked: true });
  const notMade = (p: string) => !made.has(`${tree.full}/${p}`);
  const lost = (await trackedStatus(tree.wt)).map((e) => e.path).filter(notMade);
  if (lost.length)
    return {
      error: `${path} has changes that are not committed, and the move would lose them: ${listOf(lost)}. Commit or undo them in the folder ${tree.wt.repo}, then try again.`,
    };
  if (i.from !== i.commit) {
    const { cache, env } = tree.wt;
    const keep = new Set((await status(tree.wt)).filter((e) => e.xy === "??" && notMade(e.path)).map((e) => e.path));
    const way = (await inTheWay(tree.wt, i.from, i.commit)).filter(notMade);
    if (way.length)
      return {
        error: `${path} has files that no commit holds, and the merged commit would replace them: ${listOf(way)}. Move them out of the folder ${tree.wt.repo}, then try again.`,
      };
    // A driver can commit after the check of the click. git-update-ref(1): the old value makes the move fail then.
    const moved = await locked(cache, () =>
      git([`--git-dir=${cache}`, "update-ref", `refs/heads/${part.branch}`, i.commit, i.from], { env }).then(
        () => true,
        () => false,
      ),
    );
    if (!moved) return { error: `${part.branch} of ${path} changed after the check. Try again.` };
    // Only the files follow. The branch stays at its head, so the reset drops no commit.
    await resetWorktree(tree.wt, await headOf(tree.wt), [], keep);
  }
  await commitPointer(main, path, i.commit, `${t.key}: point ${path} at the merged commit`, i.who);
  return { head: await headOf(main) };
}
