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
import { commitPointer, fetchSub } from "./update";
import {
  contentHash,
  copyNotes,
  freePatch,
  gitlinkAt,
  headOf,
  keepSub,
  openRepoTrees,
  openWorktree,
  patchFile,
  type RepoTree,
  readMadeMark,
  refusePaused,
  resetWorktree,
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
// not: this branch does not count.
export async function onServer(
  dataDir: string,
  task: number,
  sub: { id: number; project: string; repo: string },
  remote: BranchRemote,
  commit: string,
  not?: string,
): Promise<boolean> {
  const ns = `refs/rl/task/${task}/server/${sub.id}`;
  const specs = ["heads", "tags"].map((x) => `+refs/${x}/*:${ns}/${x}/*`);
  const cache = await fetchInto(dataDir, sub.project, sub.repo, remote, specs, {}, true);
  const { env } = gitSetup(longPath(dataDir));
  // A commit that the cache does not have fails here, and the fetch would have brought it.
  const refs = await git([`--git-dir=${cache}`, "for-each-ref", "--format=%(refname)", `--contains=${commit}`, ns], { env }).catch(
    () => "",
  );
  return refs.split("\n").some((r) => r && r !== `${ns}/heads/${not}`);
}

// spec.md AC-PRG70: the pointer of the parent never goes back. It runs after pointerTarget, which gave target. A pointer that holds target
// stays when the server has it. The task branch does not count for that, because the forge can delete it after the merge. A pointer that
// only the task branch has goes to the newest base commit that it holds. kept: the pointer stays.
export async function notBehind(
  dataDir: string,
  task: number,
  main: { project: string; repo: string },
  path: string,
  branch: string,
  sub: { id: number; project: string; repo: string },
  remote: BranchRemote,
  target: string,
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
  const elsewhere = await onServer(dataDir, task, sub, remote, at, branch);
  if (!(await holds(at))) return { commit: target };
  if (elsewhere) return { commit: at, kept: true };
  const name = `${sub.project}/${sub.repo}`;
  if (!(await onServer(dataDir, task, sub, remote, at)))
    return {
      error: `${main.project}/${main.repo} points ${path} at ${at.slice(0, 12)}, which already holds the merged commit. No branch or tag of ${name} on the server has it. Push that commit to ${name}, then try again.`,
    };
  const base = await run(sub, ["merge-base", at, pointerRef(task, sub.id)]);
  return { commit: (await holds(base)) ? base : target };
}

export const POINTER_LEAVE_SHOWN = 20;

// The commits that a move of the submodule branch would drop, after pointerTarget fetched the base: they are not on the base branch and not
// in source, the head of the merged PR. After a squash merge only source names the merged commits. A source that the cache does not have
// adds no exclusion. to: the commit that the branch moves to.
export async function leaveOf(
  dataDir: string,
  task: number,
  sub: { id: number; project: string; repo: string },
  branch: string,
  source: string,
  to?: string,
): Promise<PointerLeave> {
  const { env } = gitSetup(longPath(dataDir));
  const run = (args: string[]) =>
    git([`--git-dir=${cachePath(longPath(dataDir), { project: sub.project, repo: sub.repo, id: task })}`, ...args], { env }).then((x) =>
      x.trim(),
    );
  const head = await run(["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]);
  const has = HASH.test(source) && (await run(["rev-parse", "--verify", "--quiet", `${source}^{commit}`]).catch(() => "")) !== "";
  const range = [head, `^${pointerRef(task, sub.id)}`, ...(has ? [`^${source}`] : []), ...(to ? [`^${to}`] : [])];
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

// Each file of a worktree that git does not track, also when git ignores it.
const others = async (wt: Worktree) => (await wtGit(wt, ["ls-files", "-z", "--others"])).split("\0").filter(Boolean);

// The untracked paths on disk that a move of the files of wt from one commit to another would replace. `git reset --hard` replaces them
// without a word, also the files that git ignores, and the files in a folder that becomes a file. A path that differs only in case from a
// path that goes away can be the same file.
export async function inTheWay(wt: Worktree, from: string, to: string): Promise<string[]> {
  const out = (await wtGit(wt, ["diff-tree", "-r", "-z", "--no-renames", "--name-status", from, to])).split("\0");
  const paths = (kind: string) => out.flatMap((p, k) => (k % 2 && out[k - 1] === kind ? [p] : []));
  const gone = paths("D").map((p) => p.toLowerCase());
  const found = new Set<string>();
  let loose: string[] | null = null;
  for (const p of paths("A"))
    for (let end = p.indexOf("/"); ; end = p.indexOf("/", end + 1)) {
      const at = end < 0 ? p : p.slice(0, end);
      const st = lstatSync(join(wt.repo, ...at.split("/")), { throwIfNoEntry: false });
      if (!st) break;
      const low = at.toLowerCase();
      if (st.isDirectory()) {
        if (end >= 0) continue;
        loose ??= await others(wt);
        for (const f of loose) if (f.toLowerCase().startsWith(`${low}/`)) found.add(f);
      } else if (!gone.some((g) => g === low || g.startsWith(`${low}/`))) found.add(at);
      break;
    }
  return [...found];
}

// The task has commits in a submodule for this part.
const HAS_COMMITS = "SELECT 1 FROM task_pr WHERE part = $part AND task_repo = $repo AND head <> base_commit";

type TaskRef = Parameters<typeof taskRepos>[1] & { key: string; base_commit: string | null };

// The files of a repository move from one commit to another. to null: the merged commit has no submodule at its path.
type Move = { t: RepoTree & { wt: Worktree }; from: string; to: string | null };

// Commits the gitlink of the submodule at commit in the parent worktree with "<KEY>: point <path> at the merged commit", unless the
// parent already points there, and moves the submodule branch from its checked head to commit. The submodules inside it follow, apart from
// one with commits of the task. step: the row that names the patch. notes: gets a sentence for each thing that the move saved, also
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
  // removes it in the submodule, after a copy of each file that something changed since then. Each other untracked file stays there.
  const made = madeSet(i.db, part.id, main, { untracked: true });
  const lib = tree.wt;
  const { cache, env } = lib;
  const ref = (args: string[]) => locked(cache, () => git([`--git-dir=${cache}`, "update-ref", ...args], { env }));
  // spec.md AC-PRG73: an app stop can come between the move of the branch and the end of the move. This ref then names the old head. The
  // index still has the tree of that head when the files did not follow.
  const cut = `refs/rl/task/${t.id}/backup/moving-${i.sub.id}`;
  const before = (await wtGit(lib, ["rev-parse", "--verify", "--quiet", `${cut}^{commit}`]).catch(() => "")).trim();
  const behind =
    HASH.test(before) &&
    before !== i.from &&
    (await wtGit(lib, ["diff-index", "--cached", "--quiet", before]).then(
      () => true,
      () => false,
    ));
  const first: Move = { t: { ...tree, wt: lib }, from: behind ? before : i.from, to: i.commit };
  // spec.md AC-PRG71: the submodules inside it.
  const moves = [first];
  for (const x of trees) {
    const up = moves.find((m) => m.t.row.id === x.row.parent);
    if (!up || !x.wt || x.row.role !== "submodule" || i.db.query(HAS_COMMITS).get({ part: part.id, repo: x.row.id })) continue;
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
  const { at: hashes, changed } = readMadeMark(main);
  const saves: { t: Move["t"]; paths: string[] }[] = [];
  for (const m of new Set([first, ...moving])) {
    const { full, wt } = m.t;
    const isMade = (p: string) => made.has(`${full}/${p}`);
    // git-status(1): the second letter compares the files with the index, which still has the tree of the old head.
    const tracked = (await trackedStatus(wt))
      .filter((e) => !links.has(`${full}/${e.path}`) && !(behind && m === first && e.xy[1] === " "))
      .map((e) => e.path);
    const lost = tracked.filter((p) => !isMade(p));
    if (lost.length)
      return {
        error: `${full} has changes that are not committed, and the move would lose them: ${listOf(lost)}. Commit or undo them in the folder ${wt.repo}, then try again.`,
      };
    if (m.from === m.to) continue;
    const all = m.to ? await inTheWay(wt, m.from, m.to) : await others(wt);
    const way = all.filter((p) => !isMade(p));
    if (way.length)
      return {
        error: `${full} has files that no commit holds, and the merged commit would replace them: ${listOf(way)}. Move them out of the folder ${wt.repo}, then try again.`,
      };
    const loose = (await status(wt)).filter((e) => e.xy === "??").map((e) => e.path);
    // AC-PRG47: the mark has the content of each command-made file at the end of the commands. An equal file needs no copy.
    const same = (p: string) =>
      !changed.includes(p) && hashes[p] !== undefined && hashes[p] === contentHash(join(main.repo, ...p.split("/")));
    const paths = [...new Set([...tracked, ...loose, ...all])].filter((p) => isMade(p) && !same(`${full}/${p}`));
    if (paths.length) saves.push({ t: m.t, paths });
  }
  if (moving.length) {
    const file = freePatch(patchFile(i.dataDir, i.db, t.id, i.step), trees);
    for (const x of saves) i.notes.push(...copyNotes(await saveTree(x.t.wt, treePatch(file, x.t), x.paths, true)));
    await ref([cut, first.from]);
    // A driver can commit after the check of the click. git-update-ref(1): the old value makes the move fail then.
    if (
      i.from !== i.commit &&
      !(await ref([`refs/heads/${part.branch}`, i.commit, i.from]).then(
        () => true,
        () => false,
      ))
    ) {
      await ref(["-d", cut]);
      return { error: `${part.branch} of ${path} changed after the check. Try again.` };
    }
    if (behind) i.notes.push(`The app finished a move of ${path} that an app stop cut. The old head was ${before}.`);
    for (const m of moving) if (m !== first) i.notes.push(...(await keepSub(m.t, m.to ?? m.t.row.pinned ?? m.from)));
    const gone = new Set(moving.flatMap((m) => (m.to ? [] : [`${m.t.full}/`])));
    // Only the files of the first one follow. Its branch stays at its head, so the reset drops no commit.
    for (const { t: x, to } of moving)
      if (to)
        await resetWorktree(x.wt, x.row.id === tree.row.id ? await headOf(x.wt) : to, [], (p) => {
          const at = `${x.full}/${p}`;
          return !made.has(at) && !gone.has(at);
        });
    await ref(["-d", cut]);
  }
  await commitPointer(main, path, i.commit, `${t.key}: point ${path} at the merged commit`, i.who);
  const followed = moves.flatMap(({ t: x, to }) =>
    to && x.row.id !== tree.row.id && to !== x.row.pinned ? [{ id: x.row.id, commit: to }] : [],
  );
  return { head: await headOf(main), followed };
}
