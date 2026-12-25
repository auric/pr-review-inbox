// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// "Point <parent> at the merged commit" (docs/plans/review-v2/spec.md section 6.16.8, Pointer after a submodule merge): the check that
// the fetched base branch of the submodule holds the merge commit, and the gitlink commit in the parent worktree. pr.ts reads the merge
// commit before and pushes the parent after. All of it runs only on the user's click.
import type { Database } from "bun:sqlite";
import type { PointerLeave } from "../../shared/dto";
import { git } from "../review/git";
import { type BranchRemote, cachePath, fetchInto, gitSetup, locked, longPath } from "../review/workspace";
import { madeSet, repoLabel, unrecorded } from "./implement";
import { fullPath, type TaskRepoRow, taskRepos } from "./repos";
import { commitPointer } from "./update";
import { headOf, openRepoTrees, openWorktree, resetWorktree, status } from "./worktree";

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
  // fix-setup-checks.md section 4.2: the command-made set with the new files of the checks stays out of commits, so it does not count as
  // a change. The pointer commit takes only the gitlink of the index. The submodule reset below removes them in the submodule.
  const made = madeSet(i.db, part.id, main, { untracked: true });
  for (const w of [main, tree.wt])
    if (
      (await status(w)).some(
        (e) => (w !== main || e.path.replace(/\/+$/, "") !== path) && !made.has(w === main ? e.path : `${tree.full}/${e.path}`),
      )
    )
      return { error: `${w === main ? `${t.project}/${t.repo}` : path} has changes that are not committed.` };
  if (i.from !== i.commit) {
    const { cache, env } = tree.wt;
    // A driver can commit after the check of the click. git-update-ref(1): the old value makes the move fail then.
    const moved = await locked(cache, () =>
      git([`--git-dir=${cache}`, "update-ref", `refs/heads/${part.branch}`, i.commit, i.from], { env }).then(
        () => true,
        () => false,
      ),
    );
    if (!moved) return { error: `${part.branch} of ${path} changed after the check. Try again.` };
    // Only the files follow. The branch stays at its head, so the reset drops no commit.
    await resetWorktree(tree.wt, await headOf(tree.wt));
  }
  await commitPointer(main, path, i.commit, `${t.key}: point ${path} at the merged commit`, i.who);
  return { head: await headOf(main) };
}
