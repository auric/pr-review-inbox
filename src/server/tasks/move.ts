// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The move of a submodule worktree of a part to another commit (docs/plans/review-v2/spec.md section 6.16.8, AC-PRG92). The files move
// first and the branch after them. A ref names the new commit until the move ends. openRepoTrees calls settleMove, so no run and no
// commit of the app starts on files between two commits.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../review/git";
import { locked, WorkspaceError } from "../review/workspace";
import { gitLinkOk, gitlinkAt, headOf, linksInPlace, type RepoTree, statOf, type Worktree, wtGit } from "./worktree";

const HASH = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const SHOWN = 3;
const shownOf = (paths: readonly string[]) =>
  `${paths.slice(0, SHOWN).join(", ")}${paths.length > SHOWN ? `, and ${paths.length - SHOWN} more` : ""}`;

// Files that no commit of the move holds stop it. pointer.ts already refused two names that differ only in case (splitWay).
class InTheWay extends WorkspaceError {
  constructor(readonly paths: string[]) {
    super(`Files are in the way: ${paths.join(", ")}`);
  }
}

type Entry = { mode: string; oid: string };
const equal = (a: Entry | null | undefined, b: Entry | null | undefined) => (a?.oid ?? null) === (b?.oid ?? null) && a?.mode === b?.mode;
const list = (out: string) => out.split("\0").filter(Boolean);

// git-diff-tree(1), raw format with -z: ":<mode> <mode> <oid> <oid> <status>" NUL "<path>" NUL. Mode 000000: the side has no file.
export async function changedPaths(wt: Worktree, from: string, to: string): Promise<Map<string, { from: Entry | null; to: Entry | null }>> {
  const out = list(await wtGit(wt, ["diff-tree", "-r", "-z", "--no-renames", "--no-abbrev", from, to]));
  const side = (mode: string, oid: string) => (/^0+$/.test(mode) ? null : { mode, oid });
  const map = new Map<string, { from: Entry | null; to: Entry | null }>();
  for (let k = 0; k + 1 < out.length; k += 2) {
    const [m1, m2, o1, o2] = (out[k] as string).slice(1).split(" ") as [string, string, string, string];
    map.set(out[k + 1] as string, { from: side(m1, o1), to: side(m2, o2) });
  }
  return map;
}

const stat = (wt: Worktree, p: string) => statOf(join(wt.repo, ...p.split("/")));

// true: the regular file on disk is the blob of entry. The app caches turn off the line end conversion ("* -text"). A path with another
// conversion never matches, which only refuses more.
function isBlob(wt: Worktree, p: string, entry: Entry | null): boolean {
  if (!entry?.mode.startsWith("100") || !stat(wt, p)?.isFile()) return false;
  const data = readFileSync(join(wt.repo, ...p.split("/")));
  const sum = createHash(entry.oid.length === 64 ? "sha256" : "sha1");
  return sum.update(`blob ${data.length}\0`).update(data).digest("hex") === entry.oid;
}

// Each file of a worktree that git does not track, also when git ignores it.
export const others = async (wt: Worktree) => list(await wtGit(wt, ["ls-files", "-z", "--others"]));

// The paths on disk whose loss loses nothing: the commit to holds the same file, or has no file there and none is on disk.
export async function heldBy(wt: Worktree, from: string, to: string): Promise<(p: string) => boolean> {
  const diff = await changedPaths(wt, from, to);
  return (p) => {
    const d = diff.get(p);
    return !!d && (isBlob(wt, p, d.to) || (!d.to && !stat(wt, p)));
  };
}

export type Twin = readonly [string, string];
const ignoresCase = async (wt: Worktree) =>
  (await wtGit(wt, ["config", "--type=bool", "--default=false", "core.ignorecase"])).trim() === "true";
const fold = (x: string) => x.normalize("NFD").toUpperCase().toLowerCase();
// AC-PRG285: each of these paths with another name of the index that differs only in case, when the disk has one file for both. The disk
// decides about the letters, because each file system folds case in its own way.
export async function caseTwins(wt: Worktree, paths: readonly string[]): Promise<Twin[]> {
  if (!paths.length || !(await ignoresCase(wt))) return [];
  const id = (p: string) => {
    const st = lstatSync(join(wt.repo, ...p.split("/")), { bigint: true, throwIfNoEntry: false });
    return st && `${st.dev}:${st.ino}`;
  };
  return namesakes(paths, await wtGit(wt, ["ls-files", "-z"])).filter(([a, b]) => id(a) === id(b));
}
// all: names with a NUL after each. One fold call for all of them, because a call for each name is slow in a large repository. No case rule
// changes a NUL.
function namesakes(paths: readonly string[], all: string): Twin[] {
  const names = all.split("\0");
  // Both names of a pair can be in paths.
  const own = Map.groupBy(new Set(paths), fold);
  return fold(all)
    .split("\0")
    .flatMap((x, k) => {
      const p = names[k];
      return p ? (own.get(x) ?? []).filter((mine) => mine !== p).map((mine) => [mine, p] as const) : [];
    });
}

// AC-PRG302: a name that the commits after base have and the branch does not, with a name of onto that differs only in case. A rebase
// would write both names on its way. The later commit that drops the first one then deletes the file of the second one from the disk.
export async function replayTwin(wt: Worktree, base: string, onto: string): Promise<Twin | null> {
  if (!(await ignoresCase(wt))) return null;
  const tree = (rev: string) => wtGit(wt, ["ls-tree", "-r", "-z", "--name-only", rev]);
  const now = new Set(list(await tree("HEAD")));
  const seen = list(await wtGit(wt, ["log", "-z", "--format=", "--name-only", "--no-renames", `${base}..HEAD`, `^${onto}`, "--"]));
  return (
    namesakes(
      seen.filter((p) => !now.has(p)),
      await tree(onto),
    )[0] ?? null
  );
}

// AC-PRG285: the reason and the way out for two names that differ only in case. A merge by hand is no way out: git commits both names, and
// the disk keeps one text. own: the name that only the branch has. null: the new commits have both. point: this submodule only follows a
// pointer. shell: the runs of Claude can move a file. again: a send
// that changed files clears the reason, so "Try again" can be gone. This sentence names the next click.
export function twinText(
  full: string,
  twin: Twin,
  o: { own?: string | null; point?: boolean; repo?: string; shell?: boolean; again?: string } = {},
): string {
  const at = (p: string) => (full ? `${full}/${p}` : p);
  const names = `${twin.toSorted().map(at).join(" and ")} differ only in upper and lower case, and this disk can hold only one of them.`;
  if (!o.own)
    return `${names} Rename one of them in a new commit on the server${o.point ? `, point ${full} at that commit` : ""}, then try again`;
  const hand = `un git mv in the folder ${o.repo} and commit`;
  return `${names} Give ${at(o.own)} another name in this task, with more than a change of upper and lower case. ${o.shell ? `Tell Claude to rename it, or r${hand}` : `R${hand}`}. ${o.again}`;
}

// AC-PRG300: the paths of inTheWay that really have no commit. twin: a path that is a tracked file of the branch under another name.
export async function splitWay(wt: Worktree, way: string[]): Promise<{ loose: string[]; twin: Twin | null }> {
  const twins = await caseTwins(wt, way);
  return { loose: way.filter((p) => !twins.some(([x]) => x === p)), twin: twins[0] ?? null };
}

// The untracked paths on disk that a move of the files of wt from one commit to another would replace. git replaces some of them without a
// word: the files that git ignores, and the files in a folder that becomes a file. A path that differs only in case from a path that goes
// away can be the same file. A file that the new commit holds is not in the way.
export async function inTheWay(wt: Worktree, from: string, to: string): Promise<string[]> {
  const diff = await changedPaths(wt, from, to);
  const gone = [...diff].filter(([, d]) => !d.to).map(([p]) => p.toLowerCase());
  const added = [...diff].filter(([p, d]) => !d.from && !isBlob(wt, p, d.to)).map(([p]) => p);
  return blocking(wt, added, (at) => gone.some((g) => g === at.toLowerCase() || g.startsWith(`${at.toLowerCase()}/`)));
}

// The untracked paths on disk that a rebase onto another commit would replace or delete: it writes each path of the commits after base
// again, also a path that a later one of them removes. A file with the same content also goes, so it counts.
export async function inTheReplay(wt: Worktree, base: string): Promise<string[]> {
  const lower = (p: string) => (process.platform === "linux" ? p : p.toLowerCase());
  const args = ["log", "-z", "--format=", "--name-only", "--no-renames", `${base}..refs/heads/${wt.branch}`, "--"];
  const tracked = new Set(list(await wtGit(wt, ["ls-files", "-z"])).map(lower));
  const paths = new Set(list(await wtGit(wt, args)).filter((p) => !tracked.has(lower(p))));
  return blocking(wt, paths, (at) => tracked.has(lower(at)));
}

// The untracked paths on disk in the way of new files at paths. goes: the file at a path on the way is not untracked, or it goes itself.
async function blocking(wt: Worktree, paths: Iterable<string>, goes: (at: string) => boolean): Promise<string[]> {
  const found = new Set<string>();
  let loose: string[] | null = null;
  for (const p of paths)
    for (let end = p.indexOf("/"); ; end = p.indexOf("/", end + 1)) {
      const at = end < 0 ? p : p.slice(0, end);
      const st = stat(wt, at);
      if (!st) break;
      if (st.isDirectory()) {
        if (end >= 0) continue;
        loose ??= await others(wt);
        for (const f of loose) if (f.toLowerCase().startsWith(`${at.toLowerCase()}/`)) found.add(f);
      } else if (!goes(at)) found.add(at);
      break;
    }
  return [...found];
}

// Moves the files and the index of wt from one commit to another. HEAD stays. A cut move can have left each path at either commit, so the
// index first gets the state of the disk. `git read-tree -m -u` then refuses each changed file and each untracked file in its way that git
// does not ignore, before it writes one. It throws InTheWay for a file that no commit holds.
export async function moveFiles(wt: Worktree, from: string, to: string) {
  const diff = await changedPaths(wt, from, to);
  const index = new Map<string, Entry & { hidden: boolean }>();
  // git-ls-files(1) -t -s -z: "<tag> <mode> <oid> <stage>" TAB "<path>" NUL. S: skip-worktree, so the file is not on disk.
  for (const r of list(await wtGit(wt, ["ls-files", "-t", "-s", "-z"]))) {
    const [tag, mode, oid] = r.slice(0, r.indexOf("\t")).split(" ") as [string, string, string];
    index.set(r.slice(r.indexOf("\t") + 1), { mode, oid, hidden: tag === "S" });
  }
  const changed = new Set(list(await wtGit(wt, ["diff-files", "--name-only", "-z"])));
  const fix: string[] = [];
  const lost: string[] = [];
  // Two paths that differ only in case can be one file, so the disk does not tell which one is there.
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const p of diff.keys()) (seen.has(p.toLowerCase()) ? twice : seen).add(p.toLowerCase());
  for (const [p, d] of diff) {
    const now = index.get(p);
    const st = stat(wt, p);
    const set = (e: Entry | null) => {
      if (!equal(now, e)) fix.push(e ? `${e.mode} ${e.oid}\t${p}` : `0 ${"0".repeat((d.from ?? (d.to as Entry)).oid.length)}\t${p}`);
    };
    if (now?.hidden && !st) continue;
    if (!st) set(d.from);
    else if (st.isDirectory() || twice.has(p.toLowerCase()) || (now && !changed.has(p) && (equal(now, d.from) || equal(now, d.to))))
      continue;
    else if (isBlob(wt, p, d.to)) set(d.to);
    else if (isBlob(wt, p, d.from)) set(d.from);
    // inTheWay below knows the paths that only the new commit has.
    else if (now || d.from) lost.push(p);
  }
  const way = [...new Set([...(await linksInPlace(wt, diff.keys())), ...lost, ...(await inTheWay(wt, from, to))])];
  if (way.length) throw new InTheWay(way);
  if (fix.length) await wtGit(wt, ["update-index", "-z", "--index-info"], { stdin: `${fix.join("\0")}\0` });
  // read-tree compares only the stat data, so a file with a new time needs the refresh. It exits 1 for a changed file.
  await wtGit(wt, ["update-index", "-q", "--refresh"]).catch(() => {});
  // git 2.56 with sparse checkout: read-tree writes over an untracked file and exits 0 ("will not overwrite with sparse update"). Without
  // it, read-tree refuses that file, and the reapply hides the denied files again.
  await wtGit(wt, ["read-tree", "-m", "-u", "--no-sparse-checkout", from, to]);
  await wtGit(wt, ["sparse-checkout", "reapply"]);
}

// The files that stopped a move before its first change, else none.
const wayOf = (e: unknown): string[] => {
  if (e instanceof InTheWay) return e.paths;
  const p = /'([^']+)' (?:not uptodate|would be (?:overwritten|removed))/.exec((e as Error).message)?.[1];
  return p ? [p] : [];
};

// What the user can do about a failed git command that writes files or the index. unpack-trees.c and entry.c name the file in quotes.
export function moveText(e: unknown, full: string, repo = ""): string {
  const text = (e as Error).message;
  const lock = /Unable to create '([^']+\.lock)': File exists/.exec(text)?.[1];
  if (lock)
    return `A git command that ended early, or one that still runs, left the lock file ${lock}. When no git command runs in ${full}, delete that file, then try again.`;
  const open = /unable to (?:unlink old|create file|write file) '?([^':\n]+)'?/.exec(text)?.[1];
  if (open) return `The app could not replace ${open} in ${full}. Close each program that uses that file, then try again.`;
  const way = wayOf(e);
  if (way.length)
    return `${full} has files that no commit holds, and the move would replace them: ${shownOf(way)}. Move them out of the folder ${repo}, then try again.`;
  return text;
}

const movingRef = (t: RepoTree) => `refs/rl/task/${t.row.task}/backup/moving-${t.row.id}`;
const setRef = (wt: Worktree, args: string[]) =>
  locked(wt.cache, () => git([`--git-dir=${wt.cache}`, "update-ref", ...args], { env: wt.env }));
// The git folders of the worktrees that this process moves now.
const running = new Set<string>();

// Moves the read-only submodules under t to the commits that HEAD of their parent names. The caller fetched the commits, and it kept each
// commit by hand.
async function follow(trees: readonly RepoTree[], t: RepoTree & { wt: Worktree }) {
  for (const x of trees) {
    if (x.row.parent !== t.row.id || !x.wt || x.row.role !== "submodule" || x.row.access === "edit" || !gitLinkOk(x.wt)) continue;
    const to = await gitlinkAt(t.wt, "HEAD", x.row.path as string);
    const from = await headOf(x.wt);
    if (to && to !== from) {
      await moveFiles(x.wt, from, to).catch((e) => {
        throw new WorkspaceError(moveText(e, x.full, (x.wt as Worktree).repo));
      });
      await wtGit(x.wt, ["update-ref", "--no-deref", "HEAD", to, from]);
    }
    await follow(trees, { ...x, wt: x.wt });
  }
}

// Moves the submodule t to a commit: the files, then its branch by compare-and-swap from the checked head, then the submodules under it.
// before: runs after the ref, for the parts of the move that only the caller knows. false: the branch is not at from any more. After a
// throw or false the files go back to HEAD, when nothing stops that.
export async function moveTree(
  trees: readonly RepoTree[],
  t: RepoTree & { wt: Worktree },
  from: string,
  to: string,
  before: () => Promise<void>,
): Promise<boolean> {
  const { wt } = t;
  const back = () => settle(trees, t).catch(() => {});
  running.add(wt.admin);
  try {
    await setRef(wt, [movingRef(t), to]);
    await before();
    await moveFiles(wt, from, to).catch(async (e) => {
      if (wayOf(e).length) await setRef(wt, ["-d", movingRef(t)]);
      throw new WorkspaceError(moveText(e, t.full, wt.repo));
    });
    const moved =
      from === to ||
      (await setRef(wt, [`refs/heads/${wt.branch}`, to, from]).then(
        () => true,
        () => false,
      ));
    if (!moved) {
      await back();
      return false;
    }
    await follow(trees, t);
    await setRef(wt, ["-d", movingRef(t)]);
    return true;
  } catch (e) {
    await back();
    throw e;
  } finally {
    running.delete(wt.admin);
  }
}

// Ends a move that a stop or a failure cut. HEAD tells the truth: each file at the commit of the ref goes to HEAD.
async function settle(trees: readonly RepoTree[], t: RepoTree & { wt: Worktree }) {
  const at = (await wtGit(t.wt, ["rev-parse", "--verify", "--quiet", `${movingRef(t)}^{commit}`]).catch(() => "")).trim();
  if (!HASH.test(at)) return;
  const head = await headOf(t.wt);
  await moveFiles(t.wt, at, head).catch((e) => {
    throw new WorkspaceError(moveText(e, t.full, t.wt.repo));
  });
  if (at === head) await follow(trees, t);
  await setRef(t.wt, ["-d", movingRef(t)]);
}

// Each open of the worktrees of a part ends a cut move first, or throws a sentence that names what stops it. look: the call changes
// nothing, so it only throws, with this sentence on what the user does.
export async function settleMoves(trees: readonly RepoTree[], look?: string) {
  for (const t of trees) {
    if (!t.wt || t.row.role !== "submodule" || t.row.access !== "edit") continue;
    if (running.has(t.wt.admin))
      throw new WorkspaceError(`The app moves ${t.full} to another commit now. Wait until it is done, then try again.`);
    if (!look) await settle(trees, { ...t, wt: t.wt });
    else if ((await wtGit(t.wt, ["rev-parse", "--verify", "--quiet", movingRef(t)]).catch(() => "")).trim())
      throw new WorkspaceError(`The app did not end a move of ${t.full} to another commit. ${look}`);
  }
}
