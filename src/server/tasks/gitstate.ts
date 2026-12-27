// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/git-deny.md fix F (spec.md section 6.8): the git state of a part around one Claude step. A Bash command can run
// git through `bash -c` (Gate B34), so the app saves the state before the step and puts it back after the step. The files go back before
// any other git call of the app reads them.
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { z } from "zod";
import { log } from "../log";
import { removePathSync } from "../remove";
import { CACHE_FILES, cacheState, exclusive, gitRaw, otherWatches, record, STASH_LOG, watchCache, worktreeNames } from "../review/git";
import { makeGitLink } from "../review/workspace";
import { dropGit, gitSync, headOf, hooksDir, type Say, SEQUENCER, type Worktree, wtGit, wtGitSync } from "./worktree";

// The files of the git folder of a worktree that git reads, besides the index and SEQUENCER.
const ADMIN_FILES = ["HEAD", "commondir", "gitdir", "config.worktree", "info/sparse-checkout"];

// quiet: the file goes back, but a change of it is no item. git status of a step rewrites the index, and a restore removes what a step
// staged past the commit of the app. tree: a file or a folder (SEQUENCER), with bytes from readTree. link: repo/.git, with bytes from
// readLink.
type FileSnap = { path: string; label: string; bytes: Buffer | null; quiet?: boolean; tree?: boolean; link?: boolean };
type CacheSnap = {
  cache: string;
  env: Record<string, string>;
  state: Map<string, string>;
  watch: ReturnType<typeof watchCache>;
};
// One entry of a hooks folder. bytes: the content of a file, or the target of a link.
type HookEntry = { kind: "dir" | "file" | "link" | "other"; mode: number; bytes: Buffer | null };
// The hooks folder of a worktree at the step start, by path under it ("" is the folder itself).
type HookSnap = { wt: Worktree; path: string; entries: Map<string, HookEntry> };
// heads: the HEAD commit of each worktree at the step start.
export type GitSnap = { files: FileSnap[]; caches: CacheSnap[]; heads: { wt: Worktree; head: string }[]; hooks: HookSnap[] };

function read(path: string): Buffer | null {
  try {
    return readFileSync(path);
  } catch {
    return null;
  }
}

// A folder or a link in place of a file goes first. rmSync removes a link, not its target.
function put(path: string, bytes: Buffer | null) {
  removePathSync(path);
  if (bytes === null) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

// A file or a folder as one value: the path under it, the kind, and the bytes of each entry, in name order. A link is an entry of kind
// "other", and the read does not follow it. null: nothing at path.
function readTree(path: string): Buffer | null {
  if (!lstatSync(path, { throwIfNoEntry: false })) return null;
  const out: [string, string, string][] = [];
  const walk = (sub: string) => {
    const p = sub ? join(path, ...sub.split("/")) : path;
    const st = lstatSync(p);
    if (st.isDirectory()) {
      out.push([sub, "dir", ""]);
      for (const n of readdirSync(p).sort()) walk(sub ? `${sub}/${n}` : n);
    } else out.push([sub, st.isFile() ? "file" : "other", st.isFile() ? readFileSync(p).toString("base64") : ""]);
  };
  walk("");
  return Buffer.from(JSON.stringify(out));
}

function putTree(path: string, bytes: Buffer | null) {
  removePathSync(path);
  if (bytes === null) return;
  for (const [sub, kind, b64] of JSON.parse(bytes.toString()) as [string, string, string][]) {
    const p = sub ? join(path, ...sub.split("/")) : path;
    if (kind === "dir") mkdirSync(p, { recursive: true });
    else if (kind === "file") put(p, Buffer.from(b64, "base64"));
  }
}

// fix-setup-checks.md section 3.2: the git link as "link <target>". A file keeps its raw bytes, so the restart snapshot of an older
// version, with the gitdir file, still compares. A folder is one value: no snapshot holds one, and the .git of a user can be large. The
// read never follows the link.
const LINK = "link ";
function readLink(path: string): Buffer | null {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return null;
  if (st.isSymbolicLink()) return Buffer.from(`${LINK}${readlinkSync(path)}`);
  return st.isDirectory() ? Buffer.from("folder") : read(path);
}

// openWorktree leaves the link or, in an older version, the file.
function putLink(path: string, bytes: Buffer | null) {
  const text = bytes?.toString();
  if (!text?.startsWith(LINK)) return put(path, bytes);
  removePathSync(path);
  mkdirSync(dirname(path), { recursive: true });
  makeGitLink(text.slice(LINK.length), path);
}

const readOf = (f: Omit<FileSnap, "bytes">) => (f.link ? readLink(f.path) : f.tree ? readTree(f.path) : read(f.path));
const putOf = (f: Omit<FileSnap, "bytes">) => (f.link ? putLink : f.tree ? putTree : put);
const same = (a: Buffer | null, b: Buffer | null) => (a === null || b === null ? a === b : a.equals(b));
const rel = (wt: Worktree, p: string) => relative(wt.dir, p).replaceAll("\\", "/");

// The entries of <cache>/worktrees that differ from the "worktree <name>" keys of want.
function entryChanges(cache: string, want: Iterable<string>) {
  const was = new Set([...want].filter((k) => k.startsWith("worktree ")).map((k) => k.slice("worktree ".length)));
  const now = new Set(worktreeNames(cache));
  return { now, added: [...now].filter((n) => !was.has(n)), gone: [...was].filter((n) => !now.has(n)) };
}
const entryLabel = (cache: string, n: string, added: boolean) => `${basename(cache)}/worktrees/${n} (${added ? "new" : "deleted"})`;

export const stopGit = (s: Pick<GitSnap, "caches">) => {
  for (const c of s.caches) c.watch.stop();
};

// The files of the snapshot: the empty global config of the app, then the git link and the git folder files of each worktree.
function gitFiles(wts: readonly Worktree[]): Omit<FileSnap, "bytes">[] {
  const out: Omit<FileSnap, "bytes">[] = [];
  const global = wts[0]?.env.GIT_CONFIG_GLOBAL;
  if (global) out.push({ path: global, label: `git/${basename(global)}` });
  for (const wt of wts) {
    const link = join(wt.repo, ".git");
    out.push({ path: link, label: rel(wt, link), link: true });
    const admin = `${basename(wt.cache)}/worktrees/${basename(wt.admin)}`;
    for (const f of ADMIN_FILES) out.push({ path: join(wt.admin, f), label: `${admin}/${f}` });
    for (const f of SEQUENCER) out.push({ path: join(wt.admin, f), label: `${admin}/${f}`, tree: true });
    out.push({ path: join(wt.admin, "index"), label: "index", quiet: true });
  }
  return out;
}

// The state before a step: the refs and CACHE_FILES of each cache, the git link and the git folder files of each worktree, the empty
// global config of the app, and each HEAD commit. Each cache watch starts before its snapshot, so no app git call falls between them.
export async function snapGit(wts: readonly Worktree[]): Promise<GitSnap> {
  const caches: CacheSnap[] = [];
  try {
    for (const wt of wts) {
      if (caches.some((c) => c.cache === wt.cache)) continue;
      caches.push(
        await exclusive(wt.cache, async () => {
          const watch = watchCache(wt.cache, wt.env);
          try {
            return { cache: wt.cache, env: wt.env, watch, state: await cacheState(wt.cache, wt.env) };
          } catch (e) {
            watch.stop();
            throw e;
          }
        }),
      );
    }
    const files: FileSnap[] = gitFiles(wts).map((f) => ({ ...f, bytes: readOf(f) }));
    const heads: GitSnap["heads"] = [];
    for (const wt of wts) heads.push({ wt, head: await headOf(wt) });
    const hooks = wts.map((wt) => ({ wt, path: hooksDir(wt), entries: hookEntries(hooksDir(wt)) }));
    return { files, caches, heads, hooks };
  } catch (e) {
    stopGit({ caches });
    throw e;
  }
}

// The commits in the reflog of refs/stash. b64: a value of cacheState. A line is "<old> <new> <who> <time> <zone>TAB<text>".
const stashesOf = (b64 = "") =>
  Buffer.from(b64, "base64")
    .toString()
    .match(/(?<=^[0-9a-f]{40,64} )[0-9a-f]{40,64}(?= )/gm) ?? [];

// Puts the state of snap back and returns what the step changed, as short labels: file paths, and refs with "(new)" or "(deleted)". The
// expected value of a key is the last one that an app git call gave it during the step, else the one of the snapshot. Throws when the
// state does not come back, for example when the step deleted an object that a ref needs. keep: a commit that the restore takes away gets
// a backup ref of the task first, and refs gets its name (spec.md AC-PRG56). The commit can be of the user. Without its backup ref, the
// ref stays as it is, and the check throws. say gets the new place of a .git folder that took the place of the git link.
export async function checkGit(s: GitSnap, keep?: { task: number; refs: string[] }, say: Say = log): Promise<string[]> {
  const moved: string[] = [];
  // A .git that did not move. The other files go back first, because git reads them.
  let stuck: unknown = null;
  // The commits of a HEAD that named no branch, by cache.
  const loose = new Map<string, string[]>();
  const wants = new Map<string, Map<string, string>>();
  try {
    for (const f of s.files) {
      if (same(readOf(f), f.bytes)) continue;
      if (!f.quiet) moved.push(f.label);
      const at = s.heads.find((h) => join(h.wt.admin, "HEAD") === f.path);
      const hash = at && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.exec(read(f.path)?.toString().trim() ?? "")?.[0];
      if (at && hash) loose.set(at.wt.cache, [...(loose.get(at.wt.cache) ?? []), hash]);
      const own = f.link && s.heads.find((h) => join(h.wt.repo, ".git") === f.path);
      if (own)
        try {
          await dropGit(own.wt, say);
        } catch (e) {
          stuck = e;
          continue;
        }
      putOf(f)(f.path, f.bytes);
    }
    for (const c of s.caches)
      await exclusive(c.cache, async () => {
        const want = new Map(c.state);
        for (const [k, v] of c.watch.app)
          if (v === null) want.delete(k);
          else want.set(k, v);
        wants.set(c.cache, want);
        const before = new Map<string, string>();
        for (const f of CACHE_FILES) {
          const now = read(join(c.cache, f));
          if (now !== null) before.set(`file ${f}`, now.toString("base64"));
          const b = want.get(`file ${f}`);
          // An update of refs/stash changes its reflog, so the reflog comes after the refs.
          if (f === STASH_LOG || now?.toString("base64") === b || (now === null && b === undefined)) continue;
          moved.push(`${basename(c.cache)}/${f}`);
          put(join(c.cache, f), b === undefined ? null : Buffer.from(b, "base64"));
        }
        // A new entry goes. The files of a gone entry are lost, so it fails the restore.
        const failed: string[] = [];
        const e = entryChanges(c.cache, want.keys());
        for (const n of e.now) before.set(`worktree ${n}`, "1");
        for (const n of e.added) {
          moved.push(entryLabel(c.cache, n, true));
          removePathSync(join(c.cache, "worktrees", n));
        }
        for (const n of e.gone) {
          moved.push(entryLabel(c.cache, n, false));
          failed.push(`The worktree entry ${n} is gone.`);
        }
        // git reads the files above, so the refs come only now.
        const refs = await cacheState(c.cache, c.env, false);
        for (const [k, v] of refs) before.set(k, v);
        const lines: string[] = [];
        const raw = (args: string[], stdin = "") => gitRaw([`--git-dir=${c.cache}`, ...args], { env: c.env, stdin });
        const held = [...want].flatMap(([k, v]) => (k.startsWith("ref ") ? [`^${v}`] : []));
        // false: the backup failed.
        const backup = async (hash: string, kind = "head") => {
          if (!keep || (await raw(["cat-file", "-t", hash]).catch(() => "")).trim() !== "commit") return true;
          const ref = `refs/rl/task/${keep.task}/backup/${kind}-${hash.slice(0, 12)}`;
          try {
            if (!(await raw(["rev-list", "-1", "--ignore-missing", "--stdin"], `${[hash, ...held].join("\n")}\n`)).trim()) return true;
            await raw(["update-ref", ref, hash]);
            if (!keep.refs.includes(ref)) keep.refs.push(ref);
            return true;
          } catch (e) {
            failed.push((e as Error).message);
            return false;
          }
        };
        for (const hash of loose.get(c.cache) ?? []) await backup(hash);
        // spec.md AC-PRG192: each stash of the step gets a backup ref, because the next stash list holds only the stashes of the step start.
        const [stash, stashLog] = ["ref refs/stash", `file ${STASH_LOG}`];
        const known = new Set([want.get(stash), ...stashesOf(want.get(stashLog))]);
        let stashed = true;
        for (const h of new Set([...stashesOf(before.get(stashLog)), refs.get(stash) ?? ""]))
          if (h && !known.has(h) && !(await backup(h, "stash"))) stashed = false;
        const relist = stashed && [stash, stashLog].some((k) => before.get(k) !== want.get(k));
        if (before.get(stashLog) !== want.get(stashLog) && refs.get(stash) === want.get(stash)) moved.push("refs/stash");
        for (const k of new Set([...refs.keys(), ...want.keys()])) {
          const now = refs.get(k);
          const was = want.get(k);
          if (!k.startsWith("ref ") || now === was) continue;
          const ref = k.slice("ref ".length);
          moved.push(was === undefined ? `${ref} (new)` : now === undefined ? `${ref} (deleted)` : ref);
          if (k === stash ? !stashed : now !== undefined && !(await backup(now))) continue;
          lines.push(
            was === undefined ? `delete ${ref} ${now}` : now === undefined ? `create ${ref} ${was}` : `update ${ref} ${was} ${now}`,
          );
        }
        // One ref per call, so a ref that cannot come back does not stop the others. --no-deref: a symbolic ref that the step made goes
        // itself, not its target.
        for (const l of lines)
          await gitRaw([`--git-dir=${c.cache}`, "update-ref", "--no-deref", "--stdin"], { env: c.env, stdin: `${l}\n` }).catch((e) =>
            failed.push((e as Error).message),
          );
        const list = want.get(stashLog);
        if (relist) put(join(c.cache, STASH_LOG), list === undefined ? null : Buffer.from(list, "base64"));
        // The steps beside this one count the restore as a change of the app.
        const others = otherWatches(c.cache, c.watch.app);
        if (others.length) {
          const after = await cacheState(c.cache, c.env);
          for (const o of others) record(before, after, o);
        }
        if (failed.length) throw new Error(`The app could not restore the git state of ${basename(c.cache)}: ${failed.join(" ")}`);
      });
  } finally {
    stopGit(s);
  }
  if (stuck) throw stuck;
  // HEAD is at the step start, or where an app git call moved the branch that HEAD names.
  for (const h of s.heads) {
    const ref = /^ref: (\S+)/.exec(read(join(h.wt.admin, "HEAD"))?.toString() ?? "")?.[1];
    const want = (ref && wants.get(h.wt.cache)?.get(`ref ${ref}`)) || h.head;
    const now = await headOf(h.wt);
    if (now !== want)
      throw new Error(`HEAD of ${rel(h.wt, h.wt.repo)} is at ${now.slice(0, 12)}, not at ${want.slice(0, 12)} as the app left it.`);
  }
  return moved;
}

// The entries under path, parents first. lstat: the walk never follows a link.
function hookEntries(path: string): Map<string, HookEntry> {
  const out = new Map<string, HookEntry>();
  const walk = (sub: string) => {
    const p = sub ? join(path, ...sub.split("/")) : path;
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (!st) return;
    const kind = st.isSymbolicLink() ? "link" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other";
    const bytes = kind === "file" ? readFileSync(p) : kind === "link" ? Buffer.from(readlinkSync(p)) : null;
    out.set(sub, { kind, mode: st.mode, bytes });
    if (kind === "dir") for (const n of readdirSync(p).sort()) walk(sub ? `${sub}/${n}` : n);
  };
  walk("");
  return out;
}

const sameEntry = (a: HookEntry | undefined, b: HookEntry | undefined) =>
  a !== undefined && b !== undefined && a.kind === b.kind && a.mode === b.mode && same(a.bytes, b.bytes);

// fix-setup-checks.md section 3.3: puts the hooks folder of each worktree back as it was at the step start, so no hook that the step
// wrote runs for the git of an app-run command. An unchanged file stays, so its mode and time stay too. Returns the changed paths
// through repo/.git, from the part folder.
export function restoreHooks(s: Pick<GitSnap, "hooks">): string[] {
  const out: string[] = [];
  for (const h of s.hooks) {
    const now = hookEntries(h.path);
    const diff = [...new Set([...now.keys(), ...h.entries.keys()])].filter((k) => !sameEntry(now.get(k), h.entries.get(k))).sort();
    const at = (k: string) => (k ? join(h.path, ...k.split("/")) : h.path);
    // Deepest first: each changed entry goes, except a folder that stays a folder. rmSync removes a link, not its target.
    for (const k of [...diff].reverse()) {
      const is = now.get(k);
      if (is && !(is.kind === "dir" && h.entries.get(k)?.kind === "dir")) removePathSync(at(k));
    }
    // Parents first: a missing or changed entry comes back with its mode. A changed folder keeps its entries.
    for (const k of diff) {
      const was = h.entries.get(k);
      if (was?.kind === "dir") mkdirSync(at(k), { recursive: true });
      else if (was?.kind === "file" && was.bytes) writeFileSync(at(k), was.bytes);
      else if (was?.kind === "link" && was.bytes) symlinkSync(was.bytes.toString(), at(k));
      if (was?.kind === "dir" || was?.kind === "file") chmodSync(at(k), was.mode & 0o7777);
    }
    out.push(...diff.map((k) => rel(h.wt, join(h.wt.repo, ".git", "hooks", ...(k ? k.split("/") : [])))));
  }
  return out;
}

// The Log note of restoreHooks, with at most three paths.
export function hooksNote(paths: readonly string[]) {
  const more = paths.length > 3 ? ` and ${paths.length - 3} more` : "";
  return `The app undid the changes of the step in the hooks folder: ${paths.slice(0, 3).join(", ")}${more}.`;
}

// spec.md section 6.8: what a step changed in the git state, as a clause with at most three items. The update of a resolve step puts it
// into its own sentence.
export function movedReason(moved: readonly string[]) {
  const more = moved.length > 3 ? ` and ${moved.length - 3} more` : "";
  return `the git state changed during the step, by Claude or by you: ${moved.slice(0, 3).join(", ")}${more}. The app restored it`;
}
// refs: from checkGit.
export const keptLine = (refs: readonly string[]) => {
  const stashes = refs.filter((r) => r.includes("/backup/stash-"));
  const heads = refs.filter((r) => !stashes.includes(r));
  return [
    heads.length ? ` The app keeps the commit that it took away at ${heads.join(", ")} in its copy of the repository.` : "",
    // git-stash(1): show and apply take any commit that git stash made.
    stashes.length
      ? ` The app keeps each new stash, but not in the list of git stash. To get one back, run "git stash apply <name>" in the folder where you made it. ${stashes.length > 1 ? "The names are" : "The name is"} ${stashes.join(", ")}.`
      : "",
  ].join("");
};

// spec.md section 6.8: the reason of a task whose step changed the git state.
export const movedText = (moved: readonly string[]) => `Needs you: ${movedReason(moved)}.`;

// ---------- The snapshot of a run (docs/plans/review-v2/part-session.md sections 2.5 and 9.5) ----------

// The git state at the start of a run, for the check after an app restart. The check only compares: the app git calls during the run
// left no record, so a restore could undo them. It holds hashes, the refs, the worktree entries, and the HEAD commits, in the order of
// gitFiles and of the worktrees. It holds no bytes, no env, and no path. index: the index entries with their flags
// (`git ls-files -s -v`), without the stat data that a git status rewrites.
export const diskSnap = z.object({
  files: z.array(z.string().nullable()),
  caches: z.array(z.record(z.string(), z.string())),
  heads: z.array(z.string()),
  index: z.array(z.string()),
});
export type DiskSnap = z.infer<typeof diskSnap>;

const INDEX = ["ls-files", "-z", "-s", "-v"];
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const fileHash = (b: Buffer | null) => (b === null ? null : sha(b));
// cacheState holds the bytes of CACHE_FILES in base64.
const hashFiles = (state: ReadonlyMap<string, string>) =>
  Object.fromEntries([...state].map(([k, v]) => [k, k.startsWith("file ") ? sha(v) : v]));
const cachesOf = (wts: readonly Worktree[]) => wts.filter((wt, k) => wts.findIndex((x) => x.cache === wt.cache) === k);

export async function diskSnapOf(s: GitSnap): Promise<DiskSnap> {
  const index: string[] = [];
  for (const h of s.heads) index.push(sha(await wtGit(h.wt, INDEX)));
  return {
    files: s.files.filter((f) => !f.quiet).map((f) => fileHash(f.bytes)),
    caches: s.caches.map((c) => hashFiles(c.state)),
    heads: s.heads.map((h) => h.head),
    index,
  };
}

// What differs from d now, as labels. It blocks, for the restart recovery. The files come first with no git call, so git reads no
// planted config. Throws when git fails.
export function diskDiff(d: DiskSnap, wts: readonly Worktree[]): string[] {
  const files = gitFiles(wts).filter((f) => !f.quiet);
  const caches = cachesOf(wts);
  if (
    files.length !== d.files.length ||
    caches.length !== d.caches.length ||
    d.heads.length !== wts.length ||
    d.index.length !== wts.length
  )
    return ["the snapshot"];
  const out = files.flatMap((f, k) => (fileHash(readOf(f)) === d.files[k] ? [] : [f.label]));
  for (const [k, wt] of caches.entries()) {
    for (const f of CACHE_FILES) {
      const b = read(join(wt.cache, f));
      if ((b === null ? undefined : sha(b.toString("base64"))) !== d.caches[k]?.[`file ${f}`]) out.push(`${basename(wt.cache)}/${f}`);
    }
    const e = entryChanges(wt.cache, Object.keys(d.caches[k] ?? {}));
    out.push(...e.added.map((n) => entryLabel(wt.cache, n, true)), ...e.gone.map((n) => entryLabel(wt.cache, n, false)));
  }
  if (out.length) return out;
  for (const [k, wt] of caches.entries()) {
    const want = new Map(Object.entries(d.caches[k] ?? {}).filter(([key]) => key.startsWith("ref ")));
    const now = new Map<string, string>();
    for (const l of gitSync([`--git-dir=${wt.cache}`, "for-each-ref", "--format=%(objectname) %(refname)"], wt.env).split("\n")) {
      const at = l.indexOf(" ");
      if (at > 0) now.set(`ref ${l.slice(at + 1)}`, l.slice(0, at));
    }
    for (const key of new Set([...want.keys(), ...now.keys()])) {
      const ref = key.slice("ref ".length);
      if (want.get(key) !== now.get(key)) out.push(!want.has(key) ? `${ref} (new)` : !now.has(key) ? `${ref} (deleted)` : ref);
    }
  }
  for (const [k, wt] of wts.entries()) {
    if (wtGitSync(wt, ["rev-parse", "--verify", "HEAD^{commit}"]).trim() !== d.heads[k]) out.push(`HEAD of ${rel(wt, wt.repo)}`);
    if (sha(wtGitSync(wt, INDEX)) !== d.index[k]) out.push(`the index of ${rel(wt, wt.repo)}`);
  }
  return out;
}
