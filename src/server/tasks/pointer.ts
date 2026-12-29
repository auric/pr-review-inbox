// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// "Point <parent> at the merged commit" (docs/plans/review-v2/spec.md section 6.16.8, Pointer after a submodule merge): the check that
// the fetched base branch of the submodule holds the merge commit, and the gitlink commit in the parent worktree. pr.ts reads the merge
// commit before and pushes the parent after. All of it runs only on the user's click.
import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { PointerLeave } from "../../shared/dto";
import { removePath } from "../remove";
import { git } from "../review/git";
import { type BranchRemote, cachePath, fetchInto, gitSetup, locked, longPath } from "../review/workspace";
import { listOf, madeSet, patchStep, recordGo, repoLabel, stepDetailOf, unrecorded } from "./implement";
import { heldBy, inTheWay, moveText, moveTree, others, splitWay, twinText } from "./move";
import { fullPath, type Start, type TaskRepoRow, taskRepos } from "./repos";
import { BranchGone, commitPointer, fetchBranch, fetchSub, landedIn } from "./update";
import {
  copyNotes,
  dropLinks,
  freePatch,
  gitlinkAt,
  headOf,
  keepModules,
  keepSub,
  madeNote,
  openRepoTrees,
  openWorktree,
  patchFile,
  type RepoTree,
  refusePaused,
  removeUnder,
  restorePaths,
  saveTree,
  status,
  trackedStatus,
  treePatch,
  type Worktree,
  wtGit,
} from "./worktree";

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
  const cache = await fetchBranch(dataDir, sub, sub.base, ref, remote).catch((e) => {
    if (e instanceof BranchGone) return { error: e.message };
    throw e;
  });
  if (typeof cache !== "string") return cache;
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
  return holds
    ? { commit }
    : {
        error: `The merge commit ${commit.slice(0, 12)} is not on ${sub.base} of ${name}, for example because somebody rewrote ${sub.base}. Merge that commit into ${sub.base}, then try again.`,
      };
}

// true: a branch or a tag on the server of the submodule holds the commit. The fetch prunes, so a deleted branch does not count.
// not: these branches do not count.
export async function onServer(
  dataDir: string,
  task: number,
  sub: { id: number; project: string; repo: string },
  remote: BranchRemote,
  commit: string,
  not: readonly string[] = [],
): Promise<boolean> {
  const ns = `refs/rl/task/${task}/server/${sub.id}`;
  const specs = ["heads", "tags"].map((x) => `+refs/${x}/*:${ns}/${x}/*`);
  const cache = await fetchInto(dataDir, sub.project, sub.repo, remote, specs, {}, true);
  const { env } = gitSetup(longPath(dataDir));
  // A commit that the cache does not have fails here, and the fetch would have brought it.
  const refs = await git([`--git-dir=${cache}`, "for-each-ref", "--format=%(refname)", `--contains=${commit}`, ns], { env }).catch(
    () => "",
  );
  return refs.split("\n").some((r) => r && !not.some((b) => r === `${ns}/heads/${b}`));
}

// The branches on the server of the submodule, as the last onServer fetched them.
export async function serverHeads(dataDir: string, task: number, sub: { id: number; project: string; repo: string }): Promise<string[]> {
  const ns = `refs/rl/task/${task}/server/${sub.id}/heads/`;
  const cache = cachePath(longPath(dataDir), { project: sub.project, repo: sub.repo, id: task });
  const out = await git([`--git-dir=${cache}`, "for-each-ref", "--format=%(refname)", ns], { env: gitSetup(longPath(dataDir)).env });
  return out
    .split("\n")
    .filter(Boolean)
    .map((r) => r.slice(ns.length));
}

// spec.md AC-PRG70: the pointer of the parent never goes back. It runs after pointerTarget, which gave target. A pointer that holds target
// stays when the server has it. The task branch does not count for that, because the forge can delete it after the merge. A pointer that
// only the task branch has goes to the newest base commit that it holds. kept: the pointer stays. settled (library-again.md section 4): a base
// check found the changes of this head in the base branch as other commits. The pointer then goes to the head of the base branch.
export async function notBehind(
  dataDir: string,
  task: number,
  main: { project: string; repo: string },
  path: string,
  branch: string,
  sub: { id: number; project: string; repo: string },
  remote: BranchRemote,
  target: string,
  settled: { head: string; starts: readonly Start[] } | null,
): Promise<{ commit: string; kept?: true } | { error: string }> {
  const { env } = gitSetup(longPath(dataDir));
  const run = (r: { project: string; repo: string }, args: string[]) =>
    git([`--git-dir=${cachePath(longPath(dataDir), { project: r.project, repo: r.repo, id: task })}`, ...args], { env }).then((x) =>
      x.trim(),
    );
  const ok = (args: string[]) =>
    run(sub, args).then(
      () => true,
      () => false,
    );
  const at = /^160000 commit (\S+)/.exec(await run(main, ["ls-tree", `refs/heads/${branch}`, "--", path]))?.[1];
  if (!at || at === target) return { commit: target };
  const holds = (commit: string) => ok(["merge-base", "--is-ancestor", target, commit]);
  if ((await ok(["cat-file", "-e", `${at}^{commit}`])) && !(await holds(at))) return { commit: target };
  // The fetch also brings a pointer by hand that the cache does not have.
  const elsewhere = await onServer(dataDir, task, sub, remote, at, [branch]);
  if (!(await holds(at))) return { commit: target };
  if (elsewhere) return { commit: at, kept: true };
  const name = `${sub.project}/${sub.repo}`;
  if (!(await onServer(dataDir, task, sub, remote, at))) {
    if (settled?.head === at) {
      const cache = cachePath(longPath(dataDir), { project: sub.project, repo: sub.repo, id: task });
      const tip = await run(sub, ["rev-parse", pointerRef(task, sub.id)]);
      if ((await landedIn(dataDir, cache, target, at, tip, settled.starts, true).catch(() => "no")) === "yes") return { commit: tip };
    }
    return {
      error: `${main.project}/${main.repo} points ${path} at ${at.slice(0, 12)}, which already holds the merged commit. No branch or tag of ${name} on the server has it. Push that commit to ${name}, then try again.`,
    };
  }
  const base = await run(sub, ["merge-base", at, pointerRef(task, sub.id)]);
  return { commit: (await holds(base)) ? base : target };
}

export const POINTER_LEAVE_SHOWN = 20;

// The commits that a move of the submodule branch would drop, after pointerTarget fetched the base: they are not on the base branch and not
// in source, the head of the merged PR. After a squash merge only source names the merged commits. A source that the cache does not have
// adds no exclusion. to: the commit that the branch moves to. merges: the merges of the base branch that hold no edit of their own, which count
// and commits do not have. Git proves it: the tree of the merge is the clean merge of its two parents. Any doubt keeps the commit in count.
export async function leaveOf(
  dataDir: string,
  task: number,
  sub: { id: number; project: string; repo: string },
  branch: string,
  source: string,
  to?: string,
): Promise<PointerLeave & { merges: number }> {
  const { env } = gitSetup(longPath(dataDir));
  const run = (args: string[]) =>
    git([`--git-dir=${cachePath(longPath(dataDir), { project: sub.project, repo: sub.repo, id: task })}`, ...args], { env }).then((x) =>
      x.trim(),
    );
  const head = await run(["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]);
  const has = HASH.test(source) && (await run(["rev-parse", "--verify", "--quiet", `${source}^{commit}`]).catch(() => "")) !== "";
  const range = [head, `^${pointerRef(task, sub.id)}`, ...(has ? [`^${source}`] : []), ...(to ? [`^${to}`] : [])];
  const lines = async (args: string[]) => (await run(args)).split("\n").filter(Boolean);
  const total = Number(await run(["rev-list", "--count", ...range]));
  const pairs = total ? await lines(["rev-list", "--parents", "--min-parents=2", "--max-parents=2", ...range]) : [];
  const own = new Set(pairs.length ? await lines(["rev-list", head, `^${pointerRef(task, sub.id)}`]) : []);
  const merges = new Set<string>();
  for (const [merge, first, second] of pairs.map((l) => l.split(" ") as [string, string, string])) {
    if (own.has(second)) continue;
    // git-merge-tree(1): it fails on a conflict, and a git before 2.38 has no --write-tree.
    const clean = await run(["merge-tree", "--write-tree", "--no-messages", first, second]).catch(() => "");
    if (clean && clean === (await run(["rev-parse", `${merge}^{tree}`]))) merges.add(merge);
  }
  const count = total - merges.size;
  const out = count ? await lines(["log", `--max-count=${POINTER_LEAVE_SHOWN + merges.size}`, "--format=%H %s", ...range]) : [];
  const commits = out
    .map((l) => ({ hash: l.slice(0, l.indexOf(" ")), subject: l.slice(l.indexOf(" ") + 1) }))
    .filter((c) => !merges.has(c.hash))
    .slice(0, POINTER_LEAVE_SHOWN);
  return { head, count, commits, merges: merges.size };
}

// Keeps head under an own ref in the app copy of the submodule. The name has the hash, so a second try writes the same ref.
export async function keepLeft(dataDir: string, task: number, sub: { project: string; repo: string }, head: string): Promise<string> {
  const ref = `refs/rl/task/${task}/backup/pointer-${head.slice(0, 12)}`;
  const cache = cachePath(longPath(dataDir), { ...sub, id: task });
  await locked(cache, () => git([`--git-dir=${cache}`, "update-ref", ref, head], { env: gitSetup(longPath(dataDir)).env }));
  return ref;
}

const emptyTree = async (wt: Worktree) => (await wtGit(wt, ["hash-object", "-t", "tree", "--stdin"], { stdin: "" })).trim();

type TaskRef = Parameters<typeof taskRepos>[1] & { key: string; base_commit: string | null };

// The files of a repository move from one commit to another. to null: the merged commit has no submodule at its path.
type Move = { t: RepoTree & { wt: Worktree }; from: string; to: string | null };

// Commits the gitlink of the submodule at commit in the parent worktree with "<KEY>: point <path> at the merged commit", unless the
// parent already points there, and moves the submodule from its checked head to commit (move.ts). The submodules inside it follow, apart
// from an editable one. step: the row that names the patch. notes: gets a sentence for each thing that the move saved, also
// before a throw. Returns the parent head and the new commits of the submodules that followed.
export async function commitGitlink(i: {
  dataDir: string;
  db: Database;
  t: TaskRef;
  part: { id: number; ord: number; branch: string };
  sub: TaskRepoRow;
  from: string;
  commit: string;
  who: { name: string; email: string };
  step: number;
  notes: string[];
  remote: (project: string, repo: string) => Promise<BranchRemote>;
}): Promise<{ head: string; followed: { id: number; commit: string }[] } | { error: string }> {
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
  // The pointer commit has this parent. A commit by hand after the check below does not get in.
  const checked = await headOf(main);
  // spec.md AC-PRG57: the push of the parent would send a commit that no check saw. A commit in this submodule is not sent: the click showed
  // the commits that the move leaves out.
  const other = (await unrecorded(i.db, part.id, trees)).filter((x) => x.row.id !== i.sub.id);
  if (other.length)
    return {
      error: `${other.map((x) => repoLabel(x.row)).join(" and ")} has a commit that the app did not check. ${recordGo(i.db, t.id)}`,
    };
  // spec.md AC-PRG67: the pointer commit takes the index of the parent, so only a staged change is in its way. git-status(1): the first
  // letter is the state of the index.
  refusePaused(main);
  const staged = (await trackedStatus(main)).filter((e) => e.xy[0] !== " " && e.path !== path).map((e) => e.path);
  if (staged.length)
    return {
      error: `${t.project}/${t.repo} has staged changes, and the pointer commit would take them: ${listOf(staged)}. Unstage them with git -C "${main.repo}" restore --staged . and then try again.`,
    };
  // fix-setup-checks.md section 4.2: the command-made set with the new files of the checks does not count as a change. The move removes it
  // in the submodule after a copy. Each other untracked file stays there.
  const made = madeSet(i.db, part.id, main, { untracked: true });
  const first: Move = { t: { ...tree, wt: tree.wt }, from: i.from, to: i.commit };
  // spec.md AC-PRG71: the submodules inside it.
  const moves = [first];
  for (const x of trees) {
    const up = moves.find((m) => m.t.row.id === x.row.parent);
    if (!up || !x.wt || x.row.role !== "submodule" || x.row.access === "edit") continue;
    const to = up.to && (await gitlinkAt(up.t.wt, up.to, x.row.path as string));
    const from = await headOf(x.wt);
    if (to && to !== from && !(await fetchSub(i.dataDir, t.id, trees, x, to, i.remote)))
      return {
        error: `The merged commit points ${x.full} at ${to.slice(0, 12)}, which is on no branch of its server. Push that commit there, then try again.`,
      };
    moves.push({ t: { ...x, wt: x.wt }, from, to });
  }
  const moving = moves.filter((m) => m.from !== m.to);
  const links = new Set(moving.map((m) => m.t.full));
  // The command-made paths of each repository, which the move removes after a copy.
  const drops: { t: Move["t"]; paths: string[] }[] = [];
  for (const m of new Set([first, ...moving])) {
    const { full, wt } = m.t;
    const isMade = (p: string) => made.has(`${full}/${p}`);
    if (m.from !== m.to)
      await dropLinks(wt, (n) => {
        i.notes.push(n);
        patchStep(i.db, i.step, { aside: [...stepDetailOf(i.db, i.step).aside, n] });
      });
    const held = m.to ? await heldBy(wt, m.from, m.to) : (p: string) => !existsSync(join(wt.repo, ...p.split("/")));
    const tracked = (await trackedStatus(wt)).filter((e) => !links.has(`${full}/${e.path}`)).map((e) => e.path);
    const lost = tracked.filter((p) => !isMade(p) && !held(p));
    if (lost.length)
      return {
        error: `${full} has changes that are not committed, and the move would lose them: ${listOf(lost)}. Commit or undo them in the folder ${wt.repo}, then try again.`,
      };
    if (m.from === m.to) continue;
    const all = m.to ? await inTheWay(wt, m.from, m.to) : await others(wt);
    const { loose: way, twin } = await splitWay(
      wt,
      all.filter((p) => !isMade(p)),
    );
    if (way.length)
      return {
        error: `${full} has files that no commit holds, and the merged commit would replace them: ${listOf(way)}. Move them out of the folder ${wt.repo}, then try again.`,
      };
    if (twin) return { error: `${twinText(full, twin, { point: true })}.` };
    const loose = (await status(wt)).filter((e) => e.xy === "??").map((e) => e.path);
    drops.push({ t: m.t, paths: [...new Set([...tracked, ...loose, ...all])].filter(isMade) });
  }
  if (moving.length) {
    const file = freePatch(patchFile(i.dataDir, i.db, t.id, i.step), trees);
    for (const x of drops) {
      if (!x.paths.length) continue;
      const c = await saveTree(x.t.wt, treePatch(file, x.t), x.paths, true);
      i.notes.push(...copyNotes(c));
      const { aside } = stepDetailOf(i.db, i.step);
      patchStep(i.db, i.step, { aside: [...aside, ...(c.patch ? [madeNote(c.patch)] : []), ...c.moved] });
    }
    for (const m of moving) if (m !== first) i.notes.push(...(await keepSub(m.t, m.to ?? m.t.row.pinned ?? m.from)));
    const moved = await moveTree(trees, first.t, i.from, i.commit, async () => {
      for (const x of drops) await restorePaths(x.t.wt, x.paths);
      // The deepest first. The files of the merged commit cannot take the folder while it is a worktree. A file that no commit holds stays,
      // and it stops the move of the parent.
      for (const { t: x, from, to } of moving.toReversed()) {
        if (to) continue;
        await keepModules(x.wt, (n) => {
          i.notes.push(n);
          patchStep(i.db, i.step, { aside: [...stepDetailOf(i.db, i.step).aside, n] });
        });
        await wtGit(x.wt, ["read-tree", "-m", "-u", from, await emptyTree(x.wt)]).catch((e) => {
          throw new Error(moveText(e, x.full, x.wt.repo));
        });
        // openWorktree finds an entry by its folder, also without the link. A prune would make the link again while files stay in the folder.
        await locked(x.wt.cache, async () => {
          await removeUnder(x.wt.repo, ".git");
          await removePath(x.wt.admin);
        });
      }
    });
    if (!moved) return { error: `${part.branch} of ${path} changed after the check. Try again.` };
  }
  const head = await commitPointer(
    main,
    path,
    i.commit,
    `${t.key}: point ${path} at the merged commit`,
    i.who,
    recordGo(i.db, t.id),
    checked,
  );
  const followed = moves.flatMap(({ t: x, to }) =>
    to && x.row.id !== tree.row.id && to !== x.row.pinned ? [{ id: x.row.id, commit: to }] : [],
  );
  return { head: head ?? checked, followed };
}
