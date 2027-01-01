// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 6.8 (WP-B3): the task worktree from the cache with sparse checkout and its config, the branch
// names, the reuse and the rebuild, the reset with links and nested repositories, the patch, and the commit without hooks. Temp git
// repositories only. The user's clone is a temp clone that no call touches.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve, toNamespacedPath } from "node:path";
import { git, gitEnv } from "../../src/server/review/git";
import { gitSetup, locked, pruneWorkspaces, pruneWorktrees } from "../../src/server/review/workspace";
import { checkEnv } from "../../src/server/tasks/checks";
import { checkGit, snapGit } from "../../src/server/tasks/gitstate";
import { changedLines } from "../../src/server/tasks/loop";
import { inTheReplay, moveFiles } from "../../src/server/tasks/move";
import { shellEnv } from "../../src/server/tasks/shell";
import { commitPointer, continueUpdate, mergeInto, type SideNotes, stageResolved, startUpdate } from "../../src/server/tasks/update";
import {
  backNote,
  branchName,
  clearHooks,
  commitStep,
  contentHash,
  freeBranch,
  gitFileOk,
  gitLinkOk,
  gitlinkAt,
  gitSync,
  headOf,
  hooksDir,
  inside,
  keepModules,
  linksOn,
  madeNote,
  moveWorktree,
  newFiles,
  oneParent,
  openWorktree,
  partDir,
  readSetupMark,
  removeWorktree,
  resetWorktree,
  restorePaths,
  SEQUENCER,
  SPARSE,
  savePatch,
  savePatchSync,
  saveTree,
  setupHash,
  setupMark,
  slug,
  statOf,
  status,
  statusSync,
  tasksRoot,
  type Worktree,
  writeMadeMark,
  writeSetupMark,
  wtGit,
} from "../../src/server/tasks/worktree";
import { commitOnMain, HIDDEN, IDENTITY, SHOWN, taskCache, taskRemote } from "./fixture";

console.log(`worktree.test.ts imported from ${Bun.resolveSync("../../src/server/tasks/worktree", import.meta.dir)}`);

const SLOW = 60_000;
const WHO = { name: "Ada Example", email: "ada@example.invalid" };
const dirs: string[] = [];
const dbs: Database[] = [];
afterEach(() => {
  for (const d of dbs.splice(0)) d.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

// files: extra files on main before the cache, byte for byte.
async function setup(files?: Record<string, string>) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-wpb3-wt-")));
  dirs.push(root);
  const r = await taskRemote(root);
  if (files) await commitOnMain(r.remote, root, files);
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  const db = new Database(join(dataDir, "db-test.sqlite"));
  dbs.push(db);
  const { cache, base } = await taskCache(dataDir, r.remote);
  // The user's clone: the app never runs git in it during a task.
  const clone = join(root, "clone");
  await git(["clone", "-q", r.remote, clone], { env: r.env });
  const open = (branch = "feature/K-1-thing", ord = 1) =>
    openWorktree({ dataDir, db, project: "PROJ", repo: "repo", task: 1, ord, branch, base });
  return { root, dataDir, db, cache, base, clone, open, r };
}

// The clone state that a task must keep: HEAD, the status, and the file list.
async function cloneState(clone: string, env: Record<string, string>) {
  return [
    await git(["-C", clone, "rev-parse", "HEAD"], { env }),
    await git(["-C", clone, "status", "--porcelain=v1", "--untracked-files=all", "--ignored"], { env }),
    await git(["-C", clone, "ls-files", "-s"], { env }),
  ].join("\n");
}

describe("task worktree", () => {
  test(
    "sparse checkout hides each pattern, sets the worktree config, and a commit keeps the hidden files",
    async () => {
      const s = await setup();
      const before = await cloneState(s.clone, s.r.env);
      const wt = await s.open();
      // The folder layout of design.md section 5.5, under the data folder and never in the clone.
      expect(wt.repo).toBe(join(partDir(s.dataDir, s.db, 1, 1), "repo"));
      expect(inside(tasksRoot(s.dataDir), wt.repo)).toBe(true);
      expect(inside(s.clone, wt.dir)).toBe(false);
      for (const p of HIDDEN) expect(existsSync(join(wt.repo, p))).toBe(false);
      for (const p of SHOWN) expect(existsSync(join(wt.repo, p))).toBe(true);
      expect((await status(wt)).length).toBe(0);
      expect((await wtGit(wt, ["sparse-checkout", "list"])).trim().split("\n")).toEqual(SPARSE);
      expect((await wtGit(wt, ["symbolic-ref", "HEAD"])).trim()).toBe("refs/heads/feature/K-1-thing");
      // A hook in the shared cache folder would run for every worktree without the empty core.hooksPath.
      mkdirSync(join(s.cache, "hooks"), { recursive: true });
      const marker = join(s.root, "hook-ran.txt");
      for (const h of ["pre-commit", "commit-msg", "post-commit"])
        writeFileSync(join(s.cache, "hooks", h), `#!/bin/sh\necho ${h} >> "${marker.replaceAll("\\", "/")}"\n`, { mode: 0o755 });
      writeFileSync(join(wt.repo, "src", "app.ts"), "changed\n");
      const commit = await commitStep(wt, "K-1 T1.1: Change the app\n", WHO, []);
      expect(commit).toBe(await headOf(wt));
      expect(existsSync(marker)).toBe(false);
      const cfg = async (k: string) => (await wtGit(wt, ["config", "--worktree", "--get", k])).trim();
      expect(await cfg("core.symlinks")).toBe("false");
      expect(await cfg("core.autocrlf")).toBe("false");
      expect(await cfg("core.hooksPath")).toBe(hooksDir(wt));
      const show = (await wtGit(wt, ["show", "-s", "--format=%an|%ae|%cn|%ce|%s|%P", "HEAD"])).trim();
      expect(show).toBe(`${WHO.name}|${WHO.email}|${WHO.name}|${WHO.email}|K-1 T1.1: Change the app|${s.base}`);
      const tree = async (rev: string) => (await wtGit(wt, ["ls-tree", "-r", rev])).trim().split("\n");
      const changed = (await wtGit(wt, ["diff", "--name-only", s.base, "HEAD"])).trim().split("\n");
      expect(changed).toEqual(["src/app.ts"]);
      const hidden = (t: string[]) => t.filter((l) => HIDDEN.some((p) => l.endsWith(`\t${p}`)));
      expect(hidden(await tree("HEAD"))).toEqual(hidden(await tree(s.base)));
      expect(hidden(await tree("HEAD")).length).toBe(HIDDEN.length);
      // Nothing to commit gives null.
      expect(await commitStep(wt, "K-1: nothing", WHO, [])).toBeNull();
      expect(await cloneState(s.clone, s.r.env)).toBe(before);
    },
    SLOW,
  );

  test(
    "an open worktree is reused, and a deleted folder is made again from the branch",
    async () => {
      const s = await setup();
      const wt = await s.open();
      writeFileSync(join(wt.repo, "README.md"), "v2\n");
      const head = await commitStep(wt, "K-1 T1.1: v2", WHO, []);
      writeFileSync(join(wt.repo, "notes.txt"), "work in progress\n");
      const again = await s.open();
      expect(again.admin).toBe(wt.admin);
      expect(existsSync(join(wt.repo, "notes.txt"))).toBe(true);
      // fix-setup-checks.md section 6.5: a file in place of the repo/.git link is written again on open.
      rmSync(join(wt.repo, ".git"));
      writeFileSync(join(wt.repo, ".git"), `gitdir: ${s.clone.replaceAll("\\", "/")}/.git\n`);
      const fixed = await s.open();
      expect(gitLinkOk(fixed)).toBe(true);
      // A link elsewhere goes without its target.
      rmSync(join(wt.repo, ".git"));
      symlinkSync(join(s.clone, ".git"), join(wt.repo, ".git"), "junction");
      await s.open();
      expect(gitLinkOk(wt)).toBe(true);
      expect(existsSync(join(s.clone, ".git", "HEAD"))).toBe(true);
      rmSync(wt.dir, { recursive: true, force: true, maxRetries: 3 });
      // AC-PRG373: a prune keeps the entry, and the open replaces it.
      await pruneWorktrees(s.cache, wt.env);
      expect(existsSync(wt.admin)).toBe(true);
      const made = await s.open();
      expect(readdirSync(join(s.cache, "worktrees"))).toEqual([basename(made.admin)]);
      expect(existsSync(join(made.admin, "locked"))).toBe(true);
      expect(await headOf(made)).toBe(head as string);
      expect(readFileSync(join(made.repo, "README.md"), "utf8")).toBe("v2\n");
      for (const p of HIDDEN) expect(existsSync(join(made.repo, p))).toBe(false);
      const list = async () =>
        (await git([`--git-dir=${s.cache}`, "worktree", "list", "--porcelain"], { env: s.r.env })).match(/^worktree /gm);
      expect((await list())?.length).toBe(2);
      // Cleanup: the part folder and its worktree entry go, the branch stays in the cache.
      await removeWorktree(made);
      expect(existsSync(made.dir)).toBe(false);
      expect((await list())?.length).toBe(1);
      expect((await git([`--git-dir=${s.cache}`, "rev-parse", "refs/heads/feature/K-1-thing"], { env: s.r.env })).trim()).toBe(
        head as string,
      );
    },
    SLOW,
  );

  test(
    "the reset removes links without their targets, nested repositories, and new files, and the patch keeps the changes",
    async () => {
      const s = await setup();
      const wt = await s.open();
      const last = await headOf(wt);
      const victim = join(s.root, "victim");
      mkdirSync(victim);
      writeFileSync(join(victim, "keep.txt"), "keep\n");
      symlinkSync(victim, join(wt.repo, "src", "link"), "junction");
      mkdirSync(join(wt.repo, "nested"));
      await git(["init", "-q", join(wt.repo, "nested")], { env: s.r.env });
      writeFileSync(join(wt.repo, "nested", "f.txt"), "f\n");
      writeFileSync(join(wt.repo, "README.md"), "changed\n");
      writeFileSync(join(wt.repo, "src", "new.ts"), "export const x = 1;\n");
      mkdirSync(join(wt.repo, ".claude"));
      writeFileSync(join(wt.repo, ".claude", "settings.json"), '{"hooks":{}}\n');
      writeFileSync(join(wt.repo, "CLAUDE.md"), "planted\n");
      const entries = await status(wt);
      const paths = entries.map((e) => e.path);
      expect(paths).toEqual(expect.arrayContaining(["README.md", "src/new.ts", ".claude/settings.json", "CLAUDE.md", "nested/"]));
      const links = paths.flatMap((p) => linksOn(wt.repo, p));
      expect(links).toContain("src/link");
      const file = join(s.root, "patches", "7.patch");
      expect(await savePatch(wt, file, paths)).toBe(file);
      const patch = readFileSync(file, "utf8");
      for (const p of ["README.md", "src/new.ts", ".claude/settings.json", "CLAUDE.md"])
        expect(patch).toContain(`diff --git a/${p} b/${p}`);
      expect(patch).not.toContain("src/link");
      expect(patch).not.toContain("keep.txt");
      // No hidden file shows as deleted.
      expect(patch).not.toContain("deleted file mode");
      await resetWorktree(wt, last, links);
      expect(await status(wt)).toEqual([]);
      expect(await headOf(wt)).toBe(last);
      expect(existsSync(join(wt.repo, "src", "link"))).toBe(false);
      expect(existsSync(join(wt.repo, "nested"))).toBe(false);
      expect(existsSync(join(wt.repo, "CLAUDE.md"))).toBe(false);
      expect(readFileSync(join(victim, "keep.txt"), "utf8")).toBe("keep\n");
      expect(lstatSync(victim).isDirectory()).toBe(true);
    },
    SLOW,
  );

  test(
    "the patch keeps a racily clean file: same size, same mtime as the index",
    async () => {
      const s = await setup();
      const wt = await s.open();
      // A test cannot set ctime. Git for Windows stores the birth time as ctime, so Linux gets the same stat match here.
      await wtGit(wt, ["config", "--worktree", "core.trustctime", "false"]);
      const file = join(wt.repo, "README.md");
      const text = readFileSync(file, "utf8");
      const t = Math.floor(Date.now() / 1000) - 100;
      utimesSync(file, t, t);
      await wtGit(wt, ["update-index", "-q", "--refresh"]);
      utimesSync(join(wt.admin, "index"), t, t);
      writeFileSync(
        file,
        text.replace(/[^\n]/, (c) => (c === "x" ? "y" : "x")),
      );
      utimesSync(file, t, t);
      const out = join(s.root, "patches", "racy.patch");
      expect(await savePatch(wt, out, ["README.md"])).toBe(out);
      expect(readFileSync(out, "utf8")).toContain("diff --git a/README.md b/README.md");
      expect(savePatchSync(wt, out, ["README.md"])).toBe(out);
      expect(readFileSync(out, "utf8")).toContain("diff --git a/README.md b/README.md");
    },
    SLOW,
  );

  test(
    "the patch that blocks holds a staged delete, a plain delete, and a file that is ignored now, and it applies",
    async () => {
      const s = await setup({ "src/bin.dat": "a\0b\n", "src/old.txt": "old\n" });
      const wt = await s.open();
      await wtGit(wt, ["rm", "-q", "src/bin.dat"]);
      rmSync(join(wt.repo, "src", "old.txt"));
      writeFileSync(join(wt.repo, "README.md"), "changed\n");
      writeFileSync(join(wt.repo, ".gitignore"), "*.log\n");
      writeFileSync(join(wt.repo, "run.log"), "log\n");
      const before = await status(wt);
      const paths = ["src/bin.dat", "src/old.txt", "README.md", ".gitignore", "run.log"];
      const [one, two] = [join(s.root, "patches", "sync.patch"), join(s.root, "patches", "async.patch")];
      expect(savePatchSync(wt, one, paths)).toBe(one);
      // The index of the worktree does not change.
      expect(await status(wt)).toEqual(before);
      expect(await savePatch(wt, two, paths)).toBe(two);
      expect(readFileSync(one, "utf8")).toBe(readFileSync(two, "utf8"));
      // Only deletes: no path is on the disk.
      const gone = join(s.root, "patches", "gone.patch");
      expect(savePatchSync(wt, gone, ["src/bin.dat"])).toBe(gone);
      expect(readFileSync(gone, "utf8")).toContain("deleted file mode");

      await resetWorktree(wt, s.base);
      rmSync(join(wt.repo, "run.log"));
      expect(existsSync(join(wt.repo, "src", "bin.dat"))).toBe(true);
      await wtGit(wt, ["apply", one]);
      expect(existsSync(join(wt.repo, "src", "bin.dat"))).toBe(false);
      expect(existsSync(join(wt.repo, "src", "old.txt"))).toBe(false);
      expect(readFileSync(join(wt.repo, "README.md"), "utf8")).toBe("changed\n");
      expect(readFileSync(join(wt.repo, "run.log"), "utf8")).toBe("log\n");
    },
    SLOW,
  );

  test("a git command that fails without a text says so, and one with a text keeps it", async () => {
    const s = await setup();
    const env = s.r.env;
    const quiet = ["-C", s.clone, "rev-parse", "-q", "--verify", "no-such-ref"];
    const loud = ["-C", s.clone, "rev-parse", "--verify", "no-such-ref"];
    const said = async (f: () => unknown) => {
      try {
        await f();
      } catch (e) {
        return (e as Error).message;
      }
    };
    for (const run of [(a: string[]) => git(a, { env }), (a: string[]) => gitSync(a, env)]) {
      expect(await said(() => run(quiet))).toMatch(/^git \S+ failed \(exit 1\)\. Git gave no reason\.$/);
      expect(await said(() => run(loud))).toMatch(/^git \S+ failed \(exit 128\): fatal: Needed a single revision$/);
    }
  });

  test(
    "the git folder has an empty objects folder, and an open adds it to an old layout",
    async () => {
      const s = await setup();
      const wt = await s.open();
      const objects = join(wt.admin, "objects");
      expect(lstatSync(objects).isDirectory()).toBe(true);
      rmSync(objects, { recursive: true });
      const again = await s.open();
      expect(lstatSync(objects).isDirectory()).toBe(true);
      expect(readdirSync(objects)).toEqual([]);
      expect(await headOf(again)).toBe(s.base);
      expect((await git(["-C", wt.repo, "rev-parse", "HEAD"], { env: s.r.env })).trim()).toBe(s.base);
      expect(await status(again)).toEqual([]);
      // Plain git with the worktree index sees the skip-worktree bits, so the hidden files do not show.
      const { GIT_INDEX_FILE: scratch, ...own } = s.r.env;
      expect(scratch).toBeTruthy();
      expect(await git(["-C", wt.repo, "status", "--porcelain"], { env: own })).toBe("");
      expect(await git(["-C", wt.repo, "describe", "--always", "--dirty"], { env: own })).not.toContain("-dirty");
      // Control: the fixture scratch index has no skip-worktree bits, so the hidden files show as deleted, and nothing else.
      const plain = (await git(["-C", wt.repo, "status", "--porcelain"], { env: s.r.env })).trimEnd().split("\n");
      expect(plain.sort()).toEqual(HIDDEN.map((p) => ` D ${p}`).sort());
      // GitPython is optional. The test installs nothing.
      const py = Bun.which("python") ?? Bun.which("python3");
      const probe = py && Bun.spawnSync([py, "-c", "import git"], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;
      if (!py || !probe) return console.log("GitPython check skipped: no python with the git module");
      const r = Bun.spawnSync([py, "-c", "import git,sys; print(git.Repo(sys.argv[1]).head.commit.hexsha)", wt.repo], {
        env: { ...process.env, ...s.r.env },
      });
      expect(r.stderr.toString()).toBe("");
      expect(r.stdout.toString().trim()).toBe(s.base);
    },
    SLOW,
  );
});

// spec.md section 6.8, Copy: an open that puts a folder back on its branch drops no file and no commit without a copy.
describe("an open of a folder that is not on its branch", () => {
  const list = (s: Awaited<ReturnType<typeof setup>>) => join(partDir(s.dataDir, s.db, 1, 1), "..", "patches");

  test(
    "the uncommitted files go to a patch and the head to a ref; ignored files stay; with no copy the open refuses and changes nothing",
    async () => {
      const s = await setup();
      const wt = await s.open();
      writeFileSync(join(wt.repo, "README.md"), "v2\n");
      const head = await commitStep(wt, "K-1: v2", WHO, []);
      await wtGit(wt, ["checkout", "-q", "-b", "mine"]);
      writeFileSync(join(wt.repo, "src", "app.ts"), "on my branch\n");
      const mine = (await commitStep(wt, "mine", WHO, [])) as string;
      writeFileSync(join(wt.repo, "README.md"), "not committed\n");
      writeFileSync(join(wt.repo, "notes.txt"), "work in progress\n");
      mkdirSync(join(wt.repo, "ignored"));
      writeFileSync(join(wt.repo, "ignored", "local.env"), "A=1\n");
      writeFileSync(list(s), "not a folder\n");
      const failed = await s.open().catch((e) => e as Error);
      expect((failed as Error).message).toStartWith("The app could not save a copy of the work that is not committed");
      expect((failed as Error).message).toContain(wt.repo);
      expect((await status(wt)).map((e) => e.path)).toEqual(["README.md", "notes.txt"]);
      expect(await headOf(wt)).toBe(mine);
      rmSync(list(s));
      const again = await s.open();
      expect([await headOf(again), await status(again)]).toEqual([head as string, []]);
      expect((await wtGit(again, ["symbolic-ref", "HEAD"])).trim()).toBe("refs/heads/feature/K-1-thing");
      const patch = readFileSync(join(list(s), "part-1.patch"), "utf8");
      expect(patch).toContain("+not committed");
      expect(patch).toContain("+work in progress");
      expect((await wtGit(again, ["rev-parse", `refs/rl/task/1/backup/off-1-${mine.slice(0, 12)}`])).trim()).toBe(mine);
      expect(readFileSync(join(again.repo, "ignored", "local.env"), "utf8")).toBe("A=1\n");
    },
    SLOW,
  );

  test(
    "a paused rebase with a staged delete ends, and a folder whose git data is gone moves aside as a whole",
    async () => {
      const s = await setup();
      const wt = await s.open();
      writeFileSync(join(wt.repo, "src", "app.ts"), "task\n");
      const head = await commitStep(wt, "K-1: task", WHO, []);
      await wtGit(wt, ["checkout", "-q", "--detach", s.base]);
      writeFileSync(join(wt.repo, "src", "app.ts"), "base\n");
      rmSync(join(wt.repo, "README.md"));
      const onto = await commitStep(wt, "base", WHO, []);
      await wtGit(wt, ["checkout", "-q", "feature/K-1-thing"]);
      const extra = { GIT_COMMITTER_NAME: WHO.name, GIT_COMMITTER_EMAIL: WHO.email, GIT_EDITOR: "true" };
      await wtGit(wt, ["rebase", "--onto", onto as string, s.base], { extra }).catch(() => "");
      await wtGit(wt, ["rm", "-q", "sub/code.ts"]);
      expect(existsSync(join(wt.admin, "rebase-merge"))).toBe(true);
      const again = await s.open();
      expect(existsSync(join(again.admin, "rebase-merge"))).toBe(false);
      expect([await headOf(again), await status(again)]).toEqual([head as string, []]);
      const patch = readFileSync(join(list(s), "part-1.patch"), "utf8");
      expect(patch).toContain("diff --git a/src/app.ts b/src/app.ts");
      expect(patch).toContain("diff --git a/sub/code.ts b/sub/code.ts");
      // The user moved the data folder, so no entry of the cache names this folder.
      writeFileSync(join(again.repo, "notes.txt"), "work in progress\n");
      rmSync(join(again.repo, ".git"));
      rmSync(again.admin, { recursive: true, force: true });
      const made = await s.open();
      expect([await headOf(made), await status(made)]).toEqual([head as string, []]);
      expect(readFileSync(join(list(s), "part-1.1.files", "notes.txt"), "utf8")).toBe("work in progress\n");
    },
    SLOW,
  );
});

describe("commit and setup mark (spec.md section 6.7)", () => {
  test(
    "commitStep stages tracked edits, deletes, and only the listed new files; newFiles shows a folder that is new as a whole once",
    async () => {
      const s = await setup();
      const wt = await s.open();
      const put = (p: string) => {
        mkdirSync(join(wt.repo, p, ".."), { recursive: true });
        writeFileSync(join(wt.repo, p), "x\n");
      };
      writeFileSync(join(wt.repo, "src", "app.ts"), "changed\n");
      rmSync(join(wt.repo, "README.md"));
      for (const p of ["src/new.ts", "gen/a.ts", "gen/b.bin", ".venv/bin/python", ".venv/lib/x.py", "build/out.bin", "notes.txt"]) put(p);
      const f = await newFiles(wt, ["src/new.ts", "gen/a.ts", "missing.ts"]);
      expect(f).toEqual({
        add: ["gen/a.ts", "src/new.ts"],
        left: [".venv/bin/python", ".venv/lib/x.py", "build/out.bin", "gen/b.bin", "notes.txt"],
        shown: [".venv/", "build/", "gen/b.bin", "notes.txt"],
      });
      // Windows file systems ignore case, so a Write target in another case still names the file.
      if (process.platform === "win32") expect((await newFiles(wt, ["SRC/NEW.TS"])).add).toEqual(["src/new.ts"]);
      await commitStep(wt, "K-1 T1.1: Add new", WHO, f.add);
      expect((await wtGit(wt, ["show", "--name-status", "--format=", "HEAD"])).trim().split("\n")).toEqual([
        "D\tREADME.md",
        "A\tgen/a.ts",
        "M\tsrc/app.ts",
        "A\tsrc/new.ts",
      ]);
      expect((await status(wt)).map((e) => `${e.xy} ${e.path}`)).toEqual(f.left.map((p) => `?? ${p}`));
    },
    SLOW,
  );

  test(
    "AC-B200: an old setup mark goes when a reset removes any path; a new mark goes only when a path that setup made is gone",
    async () => {
      const s = await setup();
      const wt = await s.open();
      const last = await headOf(wt);
      const hash = setupHash([{ argv: ["python", "-m", "venv", ".venv"], timeoutSec: 600 }]);
      // The plain hash from before WP-R1a.
      writeFileSync(setupMark(wt), hash);
      expect(readSetupMark(wt)).toEqual({ hash, files: null });
      writeFileSync(join(wt.repo, "README.md"), "changed\n");
      await resetWorktree(wt, last);
      expect(existsSync(setupMark(wt))).toBe(true);
      writeFileSync(join(wt.repo, "new.txt"), "x\n");
      await resetWorktree(wt, last);
      expect(existsSync(setupMark(wt))).toBe(false);
      // The form {hash, files, complete}: a removed file that setup did not make keeps a complete mark.
      writeSetupMark(wt, { hash, files: [], complete: true });
      writeFileSync(join(wt.repo, "claude.txt"), "x\n");
      await resetWorktree(wt, last);
      expect(readSetupMark(wt)).toEqual({ hash, files: [], complete: true });
      expect(existsSync(join(wt.repo, "claude.txt"))).toBe(false);
      // A removed file that setup made deletes the mark.
      mkdirSync(join(wt.repo, "gen"), { recursive: true });
      writeFileSync(join(wt.repo, "gen", "out.txt"), "made by setup\n");
      writeSetupMark(wt, { hash, files: ["gen/out.txt"] });
      await resetWorktree(wt, last);
      expect(existsSync(setupMark(wt))).toBe(false);
      // A mark that does not parse counts as absent.
      writeFileSync(setupMark(wt), "{");
      expect(readSetupMark(wt)).toBeNull();
      // The hash covers argv, timeout, and order.
      const a = { argv: ["a"], timeoutSec: 60 };
      const b = { argv: ["b"], timeoutSec: 60 };
      expect(setupHash([a, b])).not.toBe(setupHash([b, a]));
      expect(setupHash([a])).not.toBe(setupHash([{ ...a, timeoutSec: 61 }]));
      expect(setupHash([a])).toBe(setupHash([{ ...a }]));
    },
    SLOW,
  );

  test(
    "fix-setup-checks.md section 4.2: an empty files list that is not complete goes when the reset removes a path, and stays when it removes none",
    async () => {
      const s = await setup();
      const wt = await s.open();
      const last = await headOf(wt);
      const hash = setupHash([{ argv: ["python", "-m", "venv", ".venv"], timeoutSec: 600 }]);
      writeSetupMark(wt, { hash, files: [], changed: [] });
      await resetWorktree(wt, last);
      expect(readSetupMark(wt)).toEqual({ hash, files: [], changed: [] });
      // A venv of an earlier setup run that the mark does not name, as after an interrupted run.
      mkdirSync(join(wt.repo, ".venv", "Scripts"), { recursive: true });
      writeFileSync(join(wt.repo, ".venv", "pyvenv.cfg"), "home = x\n");
      writeFileSync(join(wt.repo, ".venv", "Scripts", "python.exe"), "x");
      await resetWorktree(wt, last);
      expect(existsSync(join(wt.repo, ".venv"))).toBe(false);
      expect(readSetupMark(wt)).toBeNull();
    },
    SLOW,
  );

  test(
    "fix-setup-checks.md section 4.2: a setup mark with changed tracked paths goes with any reset; an empty changed list keeps the mark",
    async () => {
      const s = await setup();
      const wt = await s.open();
      const last = await headOf(wt);
      const hash = setupHash([{ argv: ["make", "configure"], timeoutSec: 600 }]);
      writeSetupMark(wt, { hash, files: [], changed: [] });
      await resetWorktree(wt, last);
      expect(readSetupMark(wt)).toEqual({ hash, files: [], changed: [] });
      writeFileSync(join(wt.repo, "README.md"), "stamp 1\n");
      writeSetupMark(wt, { hash, files: [], changed: ["README.md"] });
      expect(readSetupMark(wt)?.changed).toEqual(["README.md"]);
      await resetWorktree(wt, last);
      expect(existsSync(setupMark(wt))).toBe(false);
      expect(readFileSync(join(wt.repo, "README.md"), "utf8")).not.toBe("stamp 1\n");
    },
    SLOW,
  );

  test(
    "fix-setup-checks.md section 4.2: commitStep keepOut leaves a tracked change and a delete on disk and out of the commit, byte for byte",
    async () => {
      const s = await setup();
      const wt = await s.open();
      // CRLF in a file that HEAD holds with LF: the line end match must not touch a kept file.
      const stamp = "// built 1\r\n// at 2\r\n";
      writeFileSync(join(wt.repo, "README.md"), stamp);
      rmSync(join(wt.repo, ".gitignore"));
      expect(await commitStep(wt, "K-1: kept only", WHO, [], true, ["README.md", ".gitignore"])).toBeNull();
      writeFileSync(join(wt.repo, "src", "app.ts"), "changed\n");
      rmSync(join(wt.repo, "sub", "code.ts"));
      expect(await commitStep(wt, "K-1 T1.1: Change", WHO, [], true, ["README.md", ".gitignore"])).not.toBeNull();
      expect((await wtGit(wt, ["show", "--name-status", "--format=", "HEAD"])).trim().split("\n")).toEqual([
        "M\tsrc/app.ts",
        "D\tsub/code.ts",
      ]);
      expect(readFileSync(join(wt.repo, "README.md"), "utf8")).toBe(stamp);
      expect(existsSync(join(wt.repo, ".gitignore"))).toBe(false);
      expect((await status(wt)).map((e) => `${e.xy} ${e.path}`)).toEqual([" D .gitignore", " M README.md"]);
    },
    SLOW,
  );
});

describe("line endings (spec.md section 6.7, AC-B170)", () => {
  const FILES = {
    "lf.txt": "a\nb\nc\n",
    "crlf.txt": "a\r\nb\r\nc\r\n",
    "mixed.txt": "a\r\nb\nc\r\n",
    "bin.dat": "a\0b\nc\n",
    ".gitattributes": "*.cpp text=auto eol=crlf\n*.bat -text\n",
  };
  const blob = (wt: Worktree, rev: string, p: string) => wtGit(wt, ["cat-file", "blob", `${rev}:${p}`]);
  const disk = (wt: Worktree, p: string) => readFileSync(join(wt.repo, p), "latin1");

  test(
    "a file that differs from HEAD only in line ends commits nothing",
    async () => {
      const s = await setup(FILES);
      const wt = await s.open();
      writeFileSync(join(wt.repo, "lf.txt"), "a\r\nb\r\nc\r\n");
      writeFileSync(join(wt.repo, "crlf.txt"), "a\nb\nc\n");
      expect(await commitStep(wt, "K-1 T1.1: Write", WHO, [])).toBeNull();
      expect(disk(wt, "lf.txt")).toBe(FILES["lf.txt"]);
      expect(disk(wt, "crlf.txt")).toBe(FILES["crlf.txt"]);
      expect(await status(wt)).toEqual([]);
    },
    SLOW,
  );

  test(
    "a real edit in other line ends changes one line and keeps the line ends of HEAD",
    async () => {
      const s = await setup(FILES);
      const wt = await s.open();
      writeFileSync(join(wt.repo, "lf.txt"), "a\r\nB\r\nc\r\n");
      writeFileSync(join(wt.repo, "crlf.txt"), "a\nB\nc\n");
      expect(await commitStep(wt, "K-1 T1.1: Edit", WHO, [])).toBe(await headOf(wt));
      expect((await wtGit(wt, ["diff", "--numstat", s.base, "HEAD"])).trim().split("\n")).toEqual(["1\t1\tcrlf.txt", "1\t1\tlf.txt"]);
      expect(await blob(wt, "HEAD", "lf.txt")).toBe("a\nB\nc\n");
      expect(await blob(wt, "HEAD", "crlf.txt")).toBe("a\r\nB\r\nc\r\n");
    },
    SLOW,
  );

  test(
    "a new file follows .gitattributes, and binary files and files with mixed line ends at HEAD stay as written",
    async () => {
      const s = await setup(FILES);
      const wt = await s.open();
      mkdirSync(join(wt.repo, "src", "eol"), { recursive: true });
      for (const p of ["src/eol/a.cpp", "run.bat", "notes.md"]) writeFileSync(join(wt.repo, p), "x\r\ny\r\n");
      writeFileSync(join(wt.repo, "bin.dat"), "a\0b\r\nc\r\n");
      writeFileSync(join(wt.repo, "mixed.txt"), "a\r\nb\r\nc\r\nd\n");
      await commitStep(wt, "K-1 T1.1: Add", WHO, ["src/eol/a.cpp", "run.bat", "notes.md"]);
      // text=auto: git stores a text file with LF. eol=crlf changes only the checkout.
      expect(await blob(wt, "HEAD", "src/eol/a.cpp")).toBe("x\ny\n");
      expect(await blob(wt, "HEAD", "run.bat")).toBe("x\r\ny\r\n");
      expect(await blob(wt, "HEAD", "notes.md")).toBe("x\r\ny\r\n");
      expect(await blob(wt, "HEAD", "bin.dat")).toBe("a\0b\r\nc\r\n");
      expect(await blob(wt, "HEAD", "mixed.txt")).toBe("a\r\nb\r\nc\r\nd\n");
    },
    SLOW,
  );

  test(
    "the size count leaves out a change of line ends only",
    async () => {
      const s = await setup(FILES);
      const wt = await s.open();
      // A commit from before the line end rule: git commits the files as written.
      writeFileSync(join(wt.repo, "lf.txt"), "a\r\nb\r\nc\r\n");
      writeFileSync(join(wt.repo, "crlf.txt"), "a\nB\nc\n");
      await wtGit(wt, ["add", "-u"]);
      await wtGit(wt, ["commit", "-q", "-m", "old"], { extra: IDENTITY });
      expect(await changedLines(wt, s.base, await headOf(wt), [])).toEqual({ files: 1, added: 1, removed: 1, lines: 2 });
    },
    SLOW,
  );

  test(
    "a resolved conflict keeps the line ends of HEAD",
    async () => {
      const s = await setup(FILES);
      const wt = await s.open();
      // The other side of the merge: base with line 2 of lf.txt changed.
      const extra = { ...IDENTITY, GIT_INDEX_FILE: join(s.root, "side.index") };
      await wtGit(wt, ["read-tree", s.base], { extra });
      const oid = (await wtGit(wt, ["hash-object", "-w", "--no-filters", "--stdin"], { stdin: "a\nS\nc\n" })).trim();
      await wtGit(wt, ["update-index", "--cacheinfo", `100644,${oid},lf.txt`], { extra });
      const tree = (await wtGit(wt, ["write-tree"], { extra })).trim();
      const side = (await wtGit(wt, ["commit-tree", tree, "-p", s.base, "-m", "side"], { extra })).trim();
      writeFileSync(join(wt.repo, "lf.txt"), "a\nX\nc\n");
      await commitStep(wt, "K-1 T1.1: Edit", WHO, []);
      const stop = await mergeInto(wt, { head: side, message: "K-1: merge", full: "" }, WHO);
      expect(stop?.files).toMatchObject([{ path: "lf.txt", marked: true }]);
      writeFileSync(join(wt.repo, "lf.txt"), "a\r\nY\r\nc\r\n");
      const notes: SideNotes = new Map();
      await stageResolved(wt, stop?.files ?? [], "main", (p) => p, [], notes);
      expect(notes.size).toBe(0);
      expect(await continueUpdate(wt, "merge", "", new Map(), WHO, s.base)).toBeNull();
      expect(await blob(wt, "HEAD", "lf.txt")).toBe("a\nY\nc\n");
    },
    SLOW,
  );
});

describe("branch names", () => {
  test("follow the spec forms and the slug rule", () => {
    expect(slug("Flush the cache — before the WRITE lock!")).toBe("flush-the-cache-before-the-write-lock");
    // spec.md section 6.16.2: no length cut in the slug. tests/tasks/branch.test.ts covers the cap of the whole name.
    expect(slug("x".repeat(50)).length).toBe(50);
    expect(branchName("feature/", "PROJ-12", { kind: "spec" })).toBe("feature/PROJ-12-spec");
    expect(branchName("feature/", "PROJ-12", { kind: "small", title: "Add a flag" })).toBe("feature/PROJ-12-add-a-flag");
    expect(branchName("feature/", "PROJ-12", { kind: "part", n: 2, title: "Store rows" })).toBe("feature/PROJ-12-2-store-rows");
    expect(branchName("feature/", "PROJ-12", { kind: "small", title: "Додати прапор" })).toBe("feature/PROJ-12-task");
    expect(branchName("", "PROJ-12", { kind: "part", n: 3, title: "" })).toBe("PROJ-12-3-part");
  });

  test(
    "a name that the remote or the cache has gets the next free suffix",
    async () => {
      const s = await setup();
      const remote = { url: s.r.remote, config: [] as [string, string][] };
      expect(await freeBranch(s.dataDir, s.cache, remote, "feature/K-1-thing")).toBe("feature/K-1-thing");
      await s.r.g(["update-ref", "refs/heads/feature/K-1-thing", s.base]);
      await s.r.g(["update-ref", "refs/heads/feature/K-1-thing-2", s.base]);
      expect(await freeBranch(s.dataDir, s.cache, remote, "feature/K-1-thing")).toBe("feature/K-1-thing-3");
      await git([`--git-dir=${s.cache}`, "branch", "feature/K-1-thing-3", s.base], { env: gitEnv(join(s.root, "empty.gitconfig")) });
      expect(await freeBranch(s.dataDir, s.cache, remote, "feature/K-1-thing")).toBe("feature/K-1-thing-4");
      await expect(freeBranch(s.dataDir, s.cache, remote, "feature/K-1 bad")).rejects.toThrow("not a valid branch name");
    },
    SLOW,
  );
});

describe("the commit and the recovery git calls", () => {
  test(
    "AC-B324: a planted MERGE_HEAD or another file of a paused git operation stops the commit, and HEAD stays",
    async () => {
      const s = await setup();
      const wt = await s.open();
      const tree = (await wtGit(wt, ["rev-parse", `${s.base}^{tree}`])).trim();
      const id = ["-c", "user.name=p", "-c", "user.email=p@example.invalid"];
      const other = (await wtGit(wt, [...id, "commit-tree", tree, "-p", s.base, "-m", "other"])).trim();
      writeFileSync(join(wt.repo, "src", "app.ts"), "changed\n");
      for (const f of SEQUENCER) {
        const p = join(wt.admin, f);
        if (f.startsWith("rebase-") || f === "sequencer") mkdirSync(p);
        else writeFileSync(p, `${other}\n`);
        await expect(commitStep(wt, "K-1 T1.1: Change the app", WHO, [])).rejects.toThrow(`paused git operation (${f})`);
        expect(await headOf(wt)).toBe(s.base);
        rmSync(p, { recursive: true, force: true });
      }
      const made = await commitStep(wt, "K-1 T1.1: Change the app", WHO, []);
      expect((await wtGit(wt, ["show", "-s", "--format=%P", made as string])).trim()).toBe(s.base);
    },
    SLOW,
  );

  test(
    "a paused git operation stops the pointer commit before the index changes; the pointer commit has one parent",
    async () => {
      const s = await setup();
      const wt = await s.open();
      const tree = (await wtGit(wt, ["rev-parse", `${s.base}^{tree}`])).trim();
      const id = ["-c", "user.name=p", "-c", "user.email=p@example.invalid"];
      const other = (await wtGit(wt, [...id, "commit-tree", tree, "-p", s.base, "-m", "other"])).trim();
      // A gitlink at lib, as a submodule of the parent has.
      await wtGit(wt, ["update-index", "--add", "--cacheinfo", `160000,${s.base},lib`]);
      await wtGit(wt, [...id, "commit", "-q", "--no-verify", "-m", "add lib"]);
      const before = await headOf(wt);
      for (const f of SEQUENCER) {
        const p = join(wt.admin, f);
        if (f.startsWith("rebase-") || f === "sequencer") mkdirSync(p);
        else writeFileSync(p, `${other}\n`);
        await expect(commitPointer(wt, "lib", other, "K-1: point lib", WHO, "Go.")).rejects.toThrow(`paused git operation (${f})`);
        expect(await headOf(wt)).toBe(before);
        expect((await wtGit(wt, ["diff", "--cached", "--name-only"])).trim()).toBe("");
        rmSync(p, { recursive: true, force: true });
      }
      const made = (await commitPointer(wt, "lib", other, "K-1: point lib", WHO, "Go.")) as string;
      expect(await headOf(wt)).toBe(made);
      expect((await wtGit(wt, ["show", "-s", "--format=%P", made])).trim()).toBe(before);
      expect(await gitlinkAt(wt, "HEAD", "lib")).toBe(other);
      expect(await commitPointer(wt, "lib", other, "K-1: point lib", WHO, "Go.")).toBeNull();
    },
    SLOW,
  );

  test(
    "AC-B330: a commit with a second parent or another parent goes back, and the index keeps the work",
    async () => {
      const s = await setup();
      const wt = await s.open();
      const id = ["-c", "user.name=p", "-c", "user.email=p@example.invalid"];
      writeFileSync(join(wt.repo, "src", "app.ts"), "changed\n");
      await wtGit(wt, ["add", "-u"]);
      const tree = (await wtGit(wt, ["write-tree"])).trim();
      const other = (await wtGit(wt, [...id, "commit-tree", tree, "-m", "other"])).trim();
      for (const parents of [
        ["-p", s.base, "-p", other],
        ["-p", other],
      ]) {
        const made = (await wtGit(wt, [...id, "commit-tree", tree, ...parents, "-m", "made"])).trim();
        await wtGit(wt, ["update-ref", "HEAD", made, s.base]);
        await expect(oneParent(wt, s.base, made)).rejects.toThrow(`The app undid its commit ${made.slice(0, 12)}`);
        expect(await headOf(wt)).toBe(s.base);
        expect((await wtGit(wt, ["diff", "--cached", "--name-only"])).trim()).toBe("src/app.ts");
      }
      const one = (await wtGit(wt, [...id, "commit-tree", tree, "-p", s.base, "-m", "one"])).trim();
      await wtGit(wt, ["update-ref", "HEAD", one, s.base]);
      await oneParent(wt, s.base, one);
      expect(await headOf(wt)).toBe(one);
    },
    SLOW,
  );

  test(
    "AC-B329: git status of the app in a worktree, blocking or not, does not refresh and write the index",
    async () => {
      const s = await setup();
      const wt = await s.open();
      const index = join(wt.admin, "index");
      // The same bytes with an older time: git status would write the new stat data of the entry.
      const old = new Date("2020-01-01T00:00:00Z");
      utimesSync(join(wt.repo, "README.md"), old, old);
      const before = readFileSync(index);
      expect(statusSync(wt)).toEqual([]);
      expect(await status(wt)).toEqual([]);
      expect(readFileSync(index).equals(before)).toBe(true);
      // Control: git status without GIT_OPTIONAL_LOCKS=0 writes the index.
      await git([`--git-dir=${wt.admin}`, `--work-tree=${wt.repo}`, "status", "--porcelain"], { env: wt.env, cwd: wt.repo });
      expect(readFileSync(index).equals(before)).toBe(false);
    },
    SLOW,
  );
});

// docs/plans/review-v2/fix-setup-checks.md section 3.6, gate G-FS1: repo/.git is a link to the worktree git folder. The project tools run
// plain `git -C repo` with no --git-dir, as a build in a normal clone does. implement.test.ts checks item 9 with a Claude step.
describe("gate G-FS1: the repo/.git link (fix-setup-checks.md section 3.6)", () => {
  // A hook that appends its name to marker.
  const hookAt = (root: string, marker: string) => {
    const src = join(root, "hook-src");
    writeFileSync(src, `#!/bin/sh\necho pre-commit >> "${marker.replaceAll("\\", "/")}"\n`, { mode: 0o755 });
    return src;
  };
  const plainGit = (env: Record<string, string>, repo: string, args: string[]) => {
    const p = Bun.spawnSync(["git", "-C", repo, ...args], { env, stdout: "pipe", stderr: "pipe" });
    return { code: p.exitCode, out: p.stdout.toString().trim(), err: p.stderr.toString().trim() };
  };
  const same = (a: string, b: string) => {
    const n = (p: string) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));
    return n(a) === n(b);
  };
  // The env of an app-run command (checks.ts checkEnv with Isolate home) and of a Bash command of a Claude step (shell.ts shellEnv).
  const envs = (root: string) => {
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const run = { ...checkEnv(home), ...IDENTITY };
    const shellGlobal = join(root, "shell.gitconfig");
    writeFileSync(shellGlobal, "");
    const bash = { ...shellEnv(checkEnv(home), { mode: "any", bashTimeoutSec: 60 }, shellGlobal), ...IDENTITY };
    return { run, bash };
  };
  const logged = async <T>(f: () => Promise<T>) => {
    const lines: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")));
    try {
      return { value: await f(), lines };
    } finally {
      spy.mockRestore();
    }
  };

  test(
    "items 1 to 5 and 8: git through the link finds the branch, the hooks folder of the part, and the worktree entry; a hook runs only for app-run git",
    async () => {
      const s = await setup();
      const wt = await s.open();
      const { run, bash } = envs(s.root);
      const link = join(wt.repo, ".git");
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
      expect(gitLinkOk(wt)).toBe(true);
      // Item 1, with the absolute commondir.
      expect(readFileSync(join(wt.admin, "commondir"), "utf8")).toBe(`${s.cache.replaceAll("\\", "/")}\n`);
      expect(plainGit(run, wt.repo, ["rev-parse", "HEAD"])).toMatchObject({ code: 0, out: await headOf(wt) });
      expect(plainGit(run, wt.repo, ["symbolic-ref", "HEAD"]).out).toBe("refs/heads/feature/K-1-thing");
      expect(same(plainGit(run, wt.repo, ["rev-parse", "--git-common-dir"]).out, s.cache)).toBe(true);
      // Item 2.
      expect(plainGit(run, wt.repo, ["status", "--porcelain"])).toMatchObject({ code: 0, out: "" });
      expect(plainGit(run, wt.repo, ["describe", "--always", "--dirty"]).out).toMatch(/^[0-9a-f]{7,}$/);
      writeFileSync(join(wt.repo, "README.md"), "dirty\n");
      expect(plainGit(run, wt.repo, ["describe", "--always", "--dirty"]).out).toMatch(/^[0-9a-f]{7,}-dirty$/);
      // Item 3.
      const hooks = plainGit(run, wt.repo, ["rev-parse", "--git-path", "hooks"]);
      expect(hooks.code).toBe(0);
      expect(same(hooks.out, hooksDir(wt))).toBe(true);
      expect(same(join(wt.admin, "hooks"), hooksDir(wt))).toBe(true);
      // Item 8: a plain copy, as the configure step of the reported project does it.
      const marker = join(s.root, "hook-ran.txt");
      copyFileSync(hookAt(s.root, marker), join(link, "hooks", "pre-commit"));
      expect(existsSync(join(hooksDir(wt), "pre-commit"))).toBe(true);
      // Item 4: no hook on an app commit, nor on a commit of Bash git.
      expect(await commitStep(wt, "K-1 T1.1: app commit", WHO, [])).toBe(await headOf(wt));
      expect(existsSync(marker)).toBe(false);
      writeFileSync(join(wt.repo, "README.md"), "bash\n");
      expect(plainGit(bash, wt.repo, ["commit", "-q", "-a", "-m", "bash commit"])).toMatchObject({ code: 0 });
      expect(existsSync(marker)).toBe(false);
      // Control: the same hook runs for a commit of an app-run command, as in a normal clone.
      writeFileSync(join(wt.repo, "README.md"), "run\n");
      expect(plainGit(run, wt.repo, ["commit", "-q", "-a", "-m", "run commit"])).toMatchObject({ code: 0 });
      expect(readFileSync(marker, "utf8").trim()).toBe("pre-commit");
      expect(plainGit(run, wt.repo, ["status", "--porcelain"]).out).toBe("");
      // Item 5: the cache lists the worktree, and prune keeps its entry.
      const list = await git([`--git-dir=${s.cache}`, "worktree", "list", "--porcelain"], { env: s.r.env });
      expect(list.split("\n").some((l) => l.startsWith("worktree ") && same(l.slice("worktree ".length), wt.repo))).toBe(true);
      await git([`--git-dir=${s.cache}`, "worktree", "prune"], { env: s.r.env });
      expect(existsSync(join(wt.admin, "HEAD"))).toBe(true);
      const again = await s.open();
      expect(again.admin).toBe(wt.admin);
      expect(await headOf(again)).toBe(plainGit(run, wt.repo, ["rev-parse", "HEAD"]).out);
    },
    SLOW,
  );

  test(
    "item 6: the delete of the part folder removes the link and keeps the git folder until the prune",
    async () => {
      const s = await setup();
      const wt = await s.open();
      const head = await headOf(wt);
      await rm(wt.dir, { recursive: true, force: true, maxRetries: 3 });
      expect(lstatSync(join(wt.repo, ".git"), { throwIfNoEntry: false })).toBeUndefined();
      for (const f of ["HEAD", "index", "commondir", "gitdir", "config.worktree"]) expect(existsSync(join(wt.admin, f))).toBe(true);
      expect(existsSync(hooksDir(wt))).toBe(true);
      await removeWorktree(wt);
      expect(existsSync(wt.admin)).toBe(false);
      expect((await git([`--git-dir=${s.cache}`, "rev-parse", "refs/heads/feature/K-1-thing"], { env: s.r.env })).trim()).toBe(head);
    },
    SLOW,
  );

  test(
    "item 7: the git state check restores a link that a step replaced with a file or a folder",
    async () => {
      const s = await setup();
      const wt = await s.open();
      const link = join(wt.repo, ".git");
      for (const plant of [
        () => writeFileSync(link, `gitdir: ${s.clone.replaceAll("\\", "/")}/.git\n`),
        () => {
          mkdirSync(join(link, "refs"), { recursive: true });
          writeFileSync(join(link, "HEAD"), "ref: refs/heads/main\n");
        },
      ]) {
        const snap = await snapGit([wt]);
        rmSync(link);
        plant();
        expect(await checkGit(snap)).toEqual(["repo/.git"]);
        expect(gitLinkOk(wt)).toBe(true);
        expect(existsSync(join(wt.admin, "HEAD"))).toBe(true);
      }
    },
    SLOW,
  );

  test(
    "section 3.5: an old part with a gitdir file and the shared hooks folder moves to the link on open, with no checkout change",
    async () => {
      const s = await setup();
      const wt = await s.open();
      // The layout of the older version: a gitdir file, the relative commondir that git writes, and the shared hooks folder.
      const shared = join(s.dataDir, "git", "no-hooks");
      rmSync(shared, { force: true });
      mkdirSync(shared);
      writeFileSync(join(shared, "pre-commit"), "#!/bin/sh\nexit 1\n");
      await wtGit(wt, ["config", "--worktree", "core.hooksPath", shared]);
      rmSync(join(wt.repo, ".git"));
      writeFileSync(join(wt.repo, ".git"), `gitdir: ${wt.admin.replaceAll("\\", "/")}\n`);
      writeFileSync(join(wt.admin, "commondir"), "../..\n");
      expect(gitFileOk(wt)).toBe(true);
      expect(gitLinkOk(wt)).toBe(false);
      // Work and build output that the move must keep.
      writeFileSync(join(wt.repo, "README.md"), "work\n");
      mkdirSync(join(wt.repo, "ignored"));
      writeFileSync(join(wt.repo, "ignored", "out.o"), "obj\n");
      const index = readFileSync(join(wt.admin, "index"));
      const first = await logged(() => s.open());
      const moved = first.value;
      expect(moved.admin).toBe(wt.admin);
      expect(gitLinkOk(moved)).toBe(true);
      expect(readFileSync(join(wt.admin, "commondir"), "utf8")).toBe(`${s.cache.replaceAll("\\", "/")}\n`);
      expect((await wtGit(moved, ["config", "--worktree", "--get", "core.hooksPath"])).trim()).toBe(hooksDir(moved));
      expect(readFileSync(join(moved.repo, "README.md"), "utf8")).toBe("work\n");
      expect(readFileSync(join(moved.repo, "ignored", "out.o"), "utf8")).toBe("obj\n");
      expect(readFileSync(join(wt.admin, "index")).equals(index)).toBe(true);
      // The shared folder is an empty file now, and the log names what it held.
      expect(lstatSync(shared).isFile()).toBe(true);
      expect(readFileSync(shared, "utf8")).toBe("");
      expect(first.lines).toContain(`Removed the old shared hooks folder ${shared}. It held: pre-commit.`);
      // A second open logs nothing about it.
      const second = await logged(() => s.open());
      expect(second.lines.filter((l) => l.includes("hooks folder"))).toEqual([]);
      expect(readdirSync(hooksDir(moved))).toEqual([]);
    },
    SLOW,
  );

  test(
    "the first prune of the app waits for the lock of the cache, so it keeps the git data of a part whose .git is not made yet",
    async () => {
      const s = await setup();
      const other = await setup();
      const { env } = gitSetup(s.dataDir);
      const repo = join(s.root, "new", "repo");
      let pruned: Promise<void> = Promise.resolve();
      await locked(s.cache, async () => {
        await git([`--git-dir=${s.cache}`, "worktree", "add", "--no-checkout", "--detach", repo, s.base], { env });
        const file = readFileSync(join(repo, ".git"));
        rmSync(join(repo, ".git"));
        pruned = pruneWorkspaces(s.dataDir);
        // Without the lock, the first prune ends before two later ones of another data folder.
        for (let k = 0; k < 2; k++) await pruneWorkspaces(other.dataDir);
        writeFileSync(join(repo, ".git"), file);
      });
      await pruned;
      expect(readdirSync(join(s.cache, "worktrees"))).toEqual(["repo"]);
      expect((await git(["-C", repo, "rev-parse", "HEAD"], { env })).trim()).toBe(s.base);
    },
    SLOW,
  );

  test(
    "section 6.5: restorePaths and resetWorktree write the link again, and a link elsewhere goes without its target",
    async () => {
      const s = await setup();
      const wt = await s.open();
      const link = join(wt.repo, ".git");
      const victim = join(s.root, "victim");
      mkdirSync(victim);
      writeFileSync(join(victim, "keep.txt"), "keep\n");
      // Missing.
      rmSync(link);
      await restorePaths(wt, [".git"]);
      expect(gitLinkOk(wt)).toBe(true);
      // A link elsewhere.
      rmSync(link);
      symlinkSync(victim, link, "junction");
      await resetWorktree(wt, s.base);
      expect(gitLinkOk(wt)).toBe(true);
      expect(readFileSync(join(victim, "keep.txt"), "utf8")).toBe("keep\n");
      // A folder.
      rmSync(link);
      mkdirSync(join(link, "hooks"), { recursive: true });
      writeFileSync(join(link, "hooks", "pre-commit"), "x\n");
      await restorePaths(wt, [".git"]);
      expect(gitLinkOk(wt)).toBe(true);
      expect(readdirSync(hooksDir(wt))).toEqual([]);
      // A missing config.worktree does not stop the open, and the hooks path comes back.
      rmSync(join(wt.admin, "config.worktree"));
      const again = await s.open();
      expect(again.admin).toBe(wt.admin);
      expect((await wtGit(again, ["config", "--worktree", "--get", "core.hooksPath"])).trim()).toBe(hooksDir(again));
    },
    SLOW,
  );
});

// spec.md AC-PRG146. git writes the index at the end of a checkout, so a git that ends early leaves a part of the files and no index.
describe("the git data of a folder that is away (keep-worktrees.md)", () => {
  type S = Awaited<ReturnType<typeof setup>>;
  // The prune of the app, and the ones that a user or the maintenance of git runs.
  async function prunes(s: S, wt: Worktree) {
    await pruneWorktrees(s.cache, wt.env);
    const c = (args: string[]) => git([`--git-dir=${s.cache}`, ...args], { env: s.r.env });
    await c(["worktree", "prune", "--expire=now"]);
    await c(["-c", "gc.worktreePruneExpire=now", "gc", "-q"]);
  }
  const ID = { GIT_AUTHOR_NAME: WHO.name, GIT_AUTHOR_EMAIL: WHO.email, GIT_COMMITTER_NAME: WHO.name, GIT_COMMITTER_EMAIL: WHO.email };
  // A rebase that stops at its failed command, then a commit that is on no branch. Returns that commit.
  async function pausedRebase(wt: Worktree) {
    writeFileSync(join(wt.repo, "README.md"), "v2\n");
    await commitStep(wt, "K-1 T1.1: v2", WHO, []);
    await git(["-C", wt.repo, "rebase", "-x", "false", "HEAD~1"], { env: { ...wt.env, ...ID } }).catch(() => {});
    expect(existsSync(join(wt.admin, "rebase-merge"))).toBe(true);
    writeFileSync(join(wt.repo, "loose.txt"), "loose\n");
    await wtGit(wt, ["add", "loose.txt"]);
    await wtGit(wt, ["commit", "-qm", "In the rebase"], { extra: ID });
    return headOf(wt);
  }
  const stage = async (wt: Worktree, text: string) => {
    writeFileSync(join(wt.repo, "README.md"), text);
    await wtGit(wt, ["add", "README.md"]);
  };

  test(
    "AC-PRG370: staged content, a submodule commit, and a paused rebase survive each prune while the folder is away",
    async () => {
      const s = await setup();
      const a = await s.open();
      const b = await s.open("feature/K-1-two", 2);
      await stage(a, "staged\n");
      const sub = join(a.repo, "sub");
      mkdirSync(join(a.admin, "modules"));
      const inSub = (args: string[]) => git(["-C", sub, ...args], { env: { ...a.env, ...ID } });
      await git(["init", "-q", `--separate-git-dir=${join(a.admin, "modules", "sub")}`, sub], { env: a.env });
      await inSub(["commit", "-q", "--allow-empty", "-m", "own commit"]);
      const own = await inSub(["rev-parse", "HEAD"]);
      const loose = await pausedRebase(b);
      const index = readFileSync(join(a.admin, "index"));
      for (const wt of [a, b]) renameSync(wt.dir, `${wt.dir}-away`);
      await prunes(s, a);
      for (const wt of [a, b]) renameSync(`${wt.dir}-away`, wt.dir);
      expect(readFileSync(join(a.admin, "index")).equals(index)).toBe(true);
      expect(await inSub(["rev-parse", "HEAD"])).toBe(own);
      expect([await headOf(b), existsSync(join(b.admin, "rebase-merge"))]).toEqual([loose, true]);
      expect((await s.open()).admin).toBe(a.admin);
      expect(await wtGit(a, ["show", ":README.md"])).toBe("staged\n");
      expect(existsSync(join(a.dir, "..", "patches"))).toBe(false);
    },
    SLOW,
  );

  test(
    "AC-PRG371: each prune keeps an entry with no index",
    async () => {
      const s = await setup();
      const wt = await s.open();
      rmSync(join(wt.admin, "index"));
      renameSync(wt.dir, join(s.root, "away"));
      await prunes(s, wt);
      expect(existsSync(join(wt.admin, "HEAD"))).toBe(true);
    },
    SLOW,
  );

  test(
    "AC-PRG372: an entry of an older version gets its mark at the next prune, also without its link, and at the next open",
    async () => {
      const s = await setup();
      const wt = await s.open();
      const mark = join(wt.admin, "locked");
      for (const f of [() => s.open(), () => pruneWorktrees(s.cache, wt.env), () => pruneWorktrees(s.cache, wt.env)]) {
        rmSync(mark);
        await f();
        expect(existsSync(mark)).toBe(true);
        rmSync(join(wt.repo, ".git"), { force: true });
      }
      expect((await s.open()).admin).toBe(wt.admin);
    },
    SLOW,
  );

  test(
    "AC-PRG378: a part takes a branch that a folder of the same task had, when that folder is gone",
    async () => {
      const s = await setup();
      const wt = await s.open();
      rmSync(wt.dir, { recursive: true, force: true, maxRetries: 3 });
      const next = await s.open("feature/K-1-thing", 2);
      expect((await wtGit(next, ["symbolic-ref", "HEAD"])).trim()).toBe("refs/heads/feature/K-1-thing");
      expect(existsSync(join(wt.admin, "index"))).toBe(true);
    },
    SLOW,
  );

  // The notes of an open also go to the log, and this database has no step.
  async function reopened(open: () => Promise<Worktree>) {
    const lines: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((...x: unknown[]) => void lines.push(x.map(String).join(" ")));
    try {
      return { wt: await open(), log: lines.join("\n") };
    } finally {
      spy.mockRestore();
    }
  }
  test(
    "AC-PRG379: the open that makes a folder again saves the staged content and the commit of a paused rebase first",
    async () => {
      const s = await setup();
      const old = await s.open();
      const loose = await pausedRebase(old);
      await stage(old, "staged\n");
      rmSync(old.dir, { recursive: true, force: true, maxRetries: 3 });
      const { wt, log } = await reopened(s.open);
      const [, patch] = /apply --whitespace=nowarn "([^"]+)" brings them back\./.exec(log) as unknown as [string, string];
      const [, ref] = /are at (refs\/rl\/task\/1\/backup\/\S+)\. /.exec(log) as unknown as [string, string];
      expect((await wtGit(wt, ["rev-parse", ref])).trim()).toBe(loose);
      expect((await wtGit(wt, ["symbolic-ref", "HEAD"])).trim()).toBe("refs/heads/feature/K-1-thing");
      expect(await status(wt)).toEqual([]);
      await wtGit(wt, ["apply", "--whitespace=nowarn", patch]);
      expect(readFileSync(join(wt.repo, "README.md"), "utf8")).toBe("staged\n");
      // Nothing is staged: no patch and no note.
      rmSync(wt.dir, { recursive: true, force: true, maxRetries: 3 });
      expect((await reopened(s.open)).log).toBe("");
      expect(readdirSync(join(wt.dir, "..", "patches"))).toEqual([basename(patch)]);
    },
    SLOW,
  );

  test(
    "AC-PRG379: a save that fails does not stop the open, and the note says so",
    async () => {
      const s = await setup();
      const old = await s.open();
      rmSync(old.dir, { recursive: true, force: true, maxRetries: 3 });
      writeFileSync(join(old.admin, "index"), "no index\n");
      const { wt, log } = await reopened(s.open);
      expect(log).toContain("The app could not save the content that was staged there: ");
      expect(await status(wt)).toEqual([]);
    },
    SLOW,
  );

  // A new branch reads the task of each holder, and a note goes to a step.
  const tables = (db: Database) => {
    db.run("CREATE TABLE task (id INTEGER, key TEXT, state TEXT)");
    db.run("CREATE TABLE task_part (id INTEGER, task INTEGER, ord INTEGER)");
    db.run("CREATE TABLE task_step (id INTEGER, task INTEGER, part INTEGER, state TEXT, detail_json TEXT)");
    db.run("INSERT INTO task VALUES (1, 'K-1', 'implementing')");
  };
  const attached = async (wt: Worktree) => (await wtGit(wt, ["symbolic-ref", "HEAD"])).trim();
  const THING = "refs/heads/feature/K-1-thing";
  const drop = (wt: Worktree) => rmSync(wt.dir, { recursive: true, force: true, maxRetries: 3 });
  // The folder at dir moves to <root>/big, and a junction or a symbolic link stays in its place.
  const behindLink = (s: S, dir: string) => {
    const to = join(s.root, "big");
    renameSync(dir, to);
    symlinkSync(to, dir, "junction");
  };

  test(
    "AC-PRG380: after a move of the data folder a part opens again, and the note names the old git data",
    async () => {
      const s = await setup();
      // Windows moves no folder with an open database in it.
      const db = new Database(join(s.root, "db-test.sqlite"));
      dbs.push(db);
      tables(db);
      const open = (dataDir: string, branch = "feature/K-1-thing", ord = 1) =>
        openWorktree({ dataDir, db, project: "PROJ", repo: "repo", task: 1, ord, branch, base: s.base });
      const old = await open(s.dataDir);
      await open(s.dataDir, "feature/K-1-two", 2);
      await stage(old, "staged\n");
      s.db.close();
      const to = join(s.root, "data2");
      renameSync(s.dataDir, to);
      const admin = join(to, "git", "PROJ", "repo.git", "worktrees", "repo");
      const index = readFileSync(join(admin, "index"));
      // An entry with no hooks folder is no worktree of a task, so it keeps its branch.
      renameSync(join(admin, "hooks"), join(s.root, "hooks"));
      await expect(open(to)).rejects.toThrow("no task made that folder");
      renameSync(join(s.root, "hooks"), join(admin, "hooks"));
      const { wt, log } = await reopened(() => open(to));
      expect([await attached(wt), await status(wt)]).toEqual([THING, []]);
      expect(log).toContain(
        `The folder ${old.repo} is not there now, and the app cannot tell which task had it. The app could not take over the content that was staged there. It is still in the git data of that folder: ${admin}.`,
      );
      expect(log).not.toContain("had that branch");
      expect(readFileSync(join(admin, "index")).equals(index)).toBe(true);
      const again = await reopened(() => open(to));
      expect([again.wt.admin, again.log]).toEqual([wt.admin, ""]);
      // Nothing is staged, so there is nothing to name.
      renameSync(to, join(s.root, "data3"));
      const third = await reopened(() => open(join(s.root, "data3")));
      expect([await attached(third.wt), third.log.includes("could not take over")]).toEqual([THING, false]);
      // The old entries of other parts stop no part.
      renameSync(join(s.root, "data3"), to);
      for (const [branch, ord] of [
        ["feature/K-1-new", 3],
        ["feature/K-1-two", 2],
      ] as const)
        expect(await attached(await open(to, branch, ord))).toBe(`refs/heads/${branch}`);
    },
    SLOW,
  );

  test(
    "AC-PRG381: with a tasks folder that is a link, a part opens again after the app removed it",
    async () => {
      const s = await setup();
      tables(s.db);
      mkdirSync(join(s.root, "big"));
      symlinkSync(join(s.root, "big"), join(s.dataDir, "tasks"), "junction");
      const wt = await s.open();
      // A Claude step starts only in this folder (jobs.ts), and its path there is the real one.
      expect(inside(tasksRoot(s.dataDir), realpathSync.native(wt.dir))).toBe(true);
      writeFileSync(join(wt.admin, "hooks", "post-commit"), "");
      expect(clearHooks(s.dataDir, wt.dir)).toEqual(["repo/.git/hooks/post-commit"]);
      expect((await s.open()).admin).toBe(wt.admin);
      await removeWorktree(wt);
      expect(existsSync(wt.admin)).toBe(false);
      expect(await attached(await s.open())).toBe(THING);
    },
    SLOW,
  );

  test.each(["the tasks folder", "the task folder"])(
    "AC-PRG382: %s moves and leaves a link: the part keeps its git data, and opens again after the folder is gone",
    async (what) => {
      const s = await setup();
      tables(s.db);
      const wt = await s.open();
      await stage(wt, "staged\n");
      // The data of a submodule as `git submodule update` leaves it.
      const [sub, data] = [join(wt.repo, "sub"), join(wt.admin, "modules", "sub")];
      mkdirSync(join(wt.admin, "modules"));
      await git(["init", "-q", `--separate-git-dir=${data}`, sub], { env: wt.env });
      await git(["config", "--file", join(data, "config"), "core.worktree", relative(data, sub).replaceAll("\\", "/")], { env: wt.env });
      behindLink(s, what === "the tasks folder" ? join(s.dataDir, "tasks") : join(wt.dir, ".."));
      const next = await s.open();
      expect([next.admin, await wtGit(next, ["show", ":README.md"])]).toEqual([wt.admin, "staged\n"]);
      await keepModules(next, () => {});
      expect(statOf(join(next.repo, "sub", ".git"))?.isDirectory()).toBe(true);
      drop(next);
      const { wt: last, log } = await reopened(s.open);
      expect([await attached(last), await status(last)]).toEqual([THING, []]);
      expect(log).toContain("brings them back.");
      expect(log).not.toContain("had that branch");
      // git wrote the real path now. The app knows that the folder is one of this task, so the next open of part 1 takes the content over.
      await stage(last, "staged\n");
      drop(last);
      const two = await reopened(() => s.open("feature/K-1-thing", 2));
      expect([await attached(two.wt), two.log]).toEqual([THING, ""]);
      await removeWorktree(two.wt);
      expect(existsSync(two.wt.admin)).toBe(false);
    },
    SLOW,
  );

  test(
    "AC-PRG383: a repo folder that is empty counts as gone, so another part takes its branch",
    async () => {
      const s = await setup();
      const wt = await s.open();
      drop(wt);
      mkdirSync(wt.repo, { recursive: true });
      expect(await attached(await s.open("feature/K-1-thing", 2))).toBe(THING);
    },
    SLOW,
  );

  test.each([
    ["an empty HEAD", "HEAD", 1],
    ["a HEAD.lock", "HEAD.lock", 2],
  ] as const)(
    "AC-PRG384: a paused rebase with %s and a folder that is gone does not stop an open",
    async (_, file, ord) => {
      const s = await setup();
      const old = await s.open();
      await pausedRebase(old);
      await stage(old, "staged\n");
      const index = readFileSync(join(old.admin, "index"));
      drop(old);
      writeFileSync(join(old.admin, file), "");
      const { wt, log } = await reopened(() => s.open("feature/K-1-thing", ord));
      expect([await attached(wt), await status(wt)]).toEqual([THING, []]);
      if (ord === 1) expect(log).toContain("brings them back.");
      else expect(readFileSync(join(old.admin, "index")).equals(index)).toBe(true);
    },
    SLOW,
  );

  test(
    "AC-PRG385: a note names the stash when the open ends a paused rebase that had put changes aside",
    async () => {
      const s = await setup();
      tables(s.db);
      const old = await s.open();
      writeFileSync(join(old.repo, "new.txt"), "new\n");
      await commitStep(old, "K-1 T1.1: new", WHO, ["new.txt"]);
      writeFileSync(join(old.repo, "README.md"), "aside\n");
      await git(["-C", old.repo, "rebase", "--autostash", "-x", "false", "HEAD~1"], { env: { ...old.env, ...ID } }).catch(() => {});
      expect(existsSync(join(old.admin, "rebase-merge", "autostash"))).toBe(true);
      drop(old);
      const { wt, log } = await reopened(s.open);
      const [, hash] = /They are in the git stash now\. To get them, run git stash apply (\w+) in/.exec(log) as unknown as [string, string];
      await wtGit(wt, ["stash", "apply", hash], { extra: ID });
      expect(readFileSync(join(wt.repo, "README.md"), "utf8")).toBe("aside\n");
      expect(log).not.toContain("had that branch");
    },
    SLOW,
  );

  // By hand: README.md is changed, and the operation stops at a conflict in new.txt. The user stages the resolution.
  const conflict = async (wt: Worktree, how: string[], detach = false) => {
    const hand = (...args: string[]) => git(["-C", wt.repo, ...args], { env: { ...wt.env, ...ID } });
    writeFileSync(join(wt.repo, "new.txt"), "mine\n");
    await commitStep(wt, "K-1 T1.1: new", WHO, ["new.txt"]);
    await hand("checkout", "-q", "--detach", "HEAD~1");
    writeFileSync(join(wt.repo, "new.txt"), "theirs\n");
    await hand("add", "new.txt");
    await hand("commit", "-qm", "theirs");
    const theirs = (await hand("rev-parse", "HEAD")).trim();
    await hand("checkout", "-q", "feature/K-1-thing");
    if (detach) await hand("checkout", "-q", "--detach");
    writeFileSync(join(wt.repo, "README.md"), "aside\n");
    await expect(hand(...how, "--autostash", theirs)).rejects.toThrow();
    writeFileSync(join(wt.repo, "new.txt"), "resolved\n");
    await hand("add", "new.txt");
    expect(readFileSync(join(wt.repo, "README.md"), "utf8")).not.toBe("aside\n");
  };
  const ASIDE = /had put changes aside\. They are in the git stash now\. To get them, run git stash apply (\w+) in a task folder/;
  // The command of the note gives the changes back in wt.
  const comesBack = async (wt: Worktree, said: string) => {
    const [, commit] = ASIDE.exec(said) as unknown as [string, string];
    await wtGit(wt, ["stash", "apply", commit], { extra: ID });
    expect(readFileSync(join(wt.repo, "README.md"), "utf8")).toBe("aside\n");
  };

  test.each([
    ["rebase", ["rebase"], false],
    ["merge on a detached HEAD", ["merge"], true],
  ] as const)(
    "AC-PRG387: a folder goes back on its branch after a paused %s: the note names the changes that git put aside, and the patch has the resolution",
    async (_, how, detach) => {
      const s = await setup();
      const old = await s.open();
      await conflict(old, [...how], detach);
      const { wt, log } = await reopened(s.open);
      expect([wt.admin, await attached(wt), await status(wt)]).toEqual([old.admin, THING, []]);
      expect(readFileSync(join(wt.dir, "..", "patches", "part-1.patch"), "utf8")).toContain("+resolved\n");
      await comesBack(wt, log);
    },
    SLOW,
  );

  test(
    "AC-PRG388: a reset, a move of the folder, and an open after the folder is gone name the changes that a paused merge had put aside",
    async () => {
      const s = await setup();
      let wt = await s.open();
      const said: string[] = [];
      const say = (n: string) => void said.push(n);
      await conflict(wt, ["merge"]);
      await resetWorktree(wt, s.base, [], say);
      await comesBack(wt, said.splice(0).join("\n"));
      await resetWorktree(wt, s.base, [], say);
      said.length = 0;
      await conflict(wt, ["merge"]);
      // A submodule that goes with a reset has the cache of its parent here (subOf).
      await moveWorktree(wt, [{ ...wt, cache: join(s.root, "parent.git") }], join(wt.dir, "..", "patches", "1.patch"), say);
      wt = await s.open();
      await comesBack(wt, said.join("\n"));
      await resetWorktree(wt, s.base);
      await conflict(wt, ["merge"]);
      drop(wt);
      const next = await reopened(s.open);
      await comesBack(next.wt, next.log);
    },
    SLOW,
  );

  test(
    "AC-PRG386: the note names the files with a merge conflict, which the patch leaves out",
    async () => {
      const s = await setup();
      const old = await s.open();
      const blob = (await wtGit(old, ["rev-parse", "HEAD:README.md"])).trim();
      const conflict = `0 ${"0".repeat(40)}\tREADME.md\n${[1, 2, 3].map((n) => `100644 ${blob} ${n}\tREADME.md\n`).join("")}`;
      const left = "The app did not save README.md, because a merge conflict was open there.";
      await wtGit(old, ["update-index", "--index-info"], { stdin: conflict });
      drop(old);
      const only = await reopened(s.open);
      expect(only.log).toContain(`so the app made it again. ${left}`);
      writeFileSync(join(only.wt.repo, "good.txt"), "good\n");
      await wtGit(only.wt, ["add", "good.txt"]);
      await wtGit(only.wt, ["update-index", "--index-info"], { stdin: conflict });
      drop(only.wt);
      expect((await reopened(s.open)).log).toContain(`brings them back. ${left}`);
    },
    SLOW,
  );
});

describe("a first checkout that ended early (AC-PRG146)", () => {
  async function cutOpen() {
    const s = await setup();
    const spawn = Bun.spawn;
    let cut = 0;
    (Bun as { spawn: unknown }).spawn = (cmd: string[], opts: unknown) =>
      (spawn as (a: unknown, b: unknown) => unknown)(
        cmd.at(-2) === "checkout" && cmd.at(-1) === "-q" && ++cut === 1 ? ["git", "no-such-command"] : cmd,
        opts,
      );
    await s
      .open()
      .then(
        () => expect("no error").toBe(""),
        () => {},
      )
      .finally(() => ((Bun as { spawn: unknown }).spawn = spawn));
    expect(cut).toBe(1);
    const dir = partDir(s.dataDir, s.db, 1, 1);
    const admin = join(s.cache, "worktrees", "repo");
    // What the killed git leaves.
    writeFileSync(join(admin, "index.lock"), "");
    writeFileSync(join(dir, "repo", "README.md"), await git([`--git-dir=${s.cache}`, "show", `${s.base}:README.md`], { env: s.r.env }));
    expect(existsSync(join(admin, "index"))).toBe(false);
    return { ...s, repo: join(dir, "repo"), patches: join(dir, "..", "patches") };
  }
  const whole = async (s: Awaited<ReturnType<typeof cutOpen>>) => {
    const wt = await s.open();
    expect(await status(wt)).toEqual([]);
    for (const p of SHOWN) expect([p, existsSync(join(wt.repo, p))]).toEqual([p, true]);
  };

  test(
    "the next open makes the folder again, with no copy when it holds only files of the branch",
    async () => {
      const s = await cutOpen();
      const look = {
        dataDir: s.dataDir,
        db: s.db,
        project: "PROJ",
        repo: "repo",
        task: 1,
        ord: 1,
        branch: "feature/K-1-thing",
        base: s.base,
      };
      await expect(openWorktree({ ...look, look: true })).rejects.toThrow("is not on the branch");
      await whole(s);
      expect(existsSync(s.patches)).toBe(false);
    },
    SLOW,
  );

  test(
    "a file that the branch does not have moves to the patches folder first, also one that git ignores",
    async () => {
      for (const p of ["mine.txt", "ignored/mine.txt", "README.md"]) {
        const s = await cutOpen();
        mkdirSync(join(s.repo, p, ".."), { recursive: true });
        writeFileSync(join(s.repo, p), "mine\n");
        await whole(s);
        expect([p, readFileSync(join(s.patches, "part-1.files", p), "utf8")]).toEqual([p, "mine\n"]);
      }
    },
    SLOW,
  );
});

describe("the guard of a reset (spec.md section 6.8, Guard)", () => {
  const CP1251 = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x0a]);
  const bytes = (wt: Worktree, p: string) => readFileSync(join(wt.repo, p));
  // The command of the Task view, with --3way.
  const apply = (wt: Worktree, patch: string) =>
    git(["-C", wt.repo, "-c", "core.autocrlf=false", "apply", "--3way", "--whitespace=nowarn", patch], { env: wt.env });
  const patches = (wt: Worktree) => {
    const dir = join(resolve(wt.dir, ".."), "patches");
    return existsSync(dir) ? readdirSync(dir).map((f) => join(dir, f)) : [];
  };
  const commit = (wt: Worktree, text: string, created: string[] = []) => commitStep(wt, `K-1: ${text}`, WHO, created) as Promise<string>;

  test(
    "a patch keeps each byte of a text that is not UTF-8",
    async () => {
      const s = await setup();
      const wt = await s.open();
      for (const save of [savePatch, savePatchSync]) {
        writeFileSync(join(wt.repo, "README.md"), CP1251);
        writeFileSync(join(wt.repo, "new.txt"), CP1251);
        const patch = (await save(wt, join(s.root, `${save.name}.patch`), ["README.md", "new.txt"])) as string;
        await resetWorktree(wt, s.base);
        await apply(wt, patch);
        for (const p of ["README.md", "new.txt"]) expect(bytes(wt, p).equals(CP1251)).toBe(true);
        await resetWorktree(wt, s.base);
      }
    },
    SLOW,
  );

  test(
    "a reset saves the changes that nobody saved, once, and a file that another commit starts to ignore stays",
    async () => {
      const s = await setup();
      const wt = await s.open();
      writeFileSync(join(wt.repo, ".gitignore"), "*.key\n");
      const old = await commit(wt, "ignore", [".gitignore"]);
      writeFileSync(join(wt.repo, "my.key"), "secret\n");
      writeFileSync(join(wt.repo, ".gitignore"), "# nothing\n");
      writeFileSync(join(wt.repo, "README.md"), "mine\n");
      // The reset target does not ignore *.key, so git clean after the reset would delete my.key.
      writeFileSync(join(wt.repo, ".gitignore"), "*.key\n");
      const said: string[] = [];
      await resetWorktree(wt, s.base, [], (n) => said.push(n));
      expect(String(bytes(wt, "my.key"))).toBe("secret\n");
      expect(said).toHaveLength(1);
      expect(patches(wt)).toHaveLength(1);
      await apply(wt, patches(wt)[0] as string);
      expect(String(bytes(wt, "README.md"))).toBe("mine\n");

      // A caller that saved the work gets no second patch.
      said.length = 0;
      await savePatch(wt, join(wt.dir, "..", "patches", "own.patch"), ["README.md", "my.key"]);
      await resetWorktree(wt, old, [], (n) => said.push(n));
      expect(said).toEqual([]);
      expect(patches(wt)).toHaveLength(2);
    },
    SLOW,
  );

  test(
    "a file that changed while the commands ran gets a copy in its own patch, with its own sentence",
    async () => {
      const s = await setup();
      const wt = await s.open();
      writeFileSync(join(wt.repo, "stamp.txt"), "stamp\n");
      writeFileSync(join(wt.repo, "mine.txt"), "mine\n");
      writeMadeMark(wt, { at: { "stamp.txt": contentHash(join(wt.repo, "stamp.txt")) }, changed: [] });
      const said: string[] = [];
      await resetWorktree(wt, s.base, [], (n) => said.push(n));
      const [mine, made] = patches(wt).sort((a, b) => a.length - b.length) as [string, string];
      expect(said).toEqual([backNote(wt, mine), madeNote(made)]);
      expect(readFileSync(mine, "utf8")).not.toContain("stamp.txt");
      await apply(wt, made);
      expect(String(bytes(wt, "stamp.txt"))).toBe("stamp\n");
    },
    SLOW,
  );

  test(
    "a cut patch stops the reset: no file goes, and the cut patch goes",
    async () => {
      const s = await setup();
      const wt = await s.open();
      const bin = Buffer.from(Array.from({ length: 9000 }, (_, k) => (k * 7919) % 256));
      writeFileSync(join(wt.repo, "a.bin"), bin);
      writeFileSync(join(wt.repo, "b.txt"), CP1251);
      writeFileSync(join(wt.repo, "c.txt"), "one\ntwo\n");
      const real = Bun.spawn;
      // A full disk: git diff --output ends with exit 0 and a short file.
      for (const part of [0, 0.3, 0.9, "b.txt", "c.txt"] as const) {
        const spy = spyOn(Bun, "spawn").mockImplementation(((cmd: string[], o: object) => {
          const p = real(cmd, o as never);
          const file = cmd.find((a) => a.startsWith("--output="))?.slice(9);
          if (!file) return p;
          const exited = p.exited.then((code) => {
            const text = readFileSync(file);
            const at = typeof part === "number" ? Math.floor(text.length * part) : text.indexOf(`diff --git a/${part}`);
            truncateSync(file, at);
            return code;
          });
          return new Proxy(p, {
            get: (t, k) =>
              k === "exited" ? exited : typeof t[k as never] === "function" ? (t[k as never] as () => void).bind(t) : t[k as never],
          });
        }) as never);
        const error = await resetWorktree(wt, s.base).catch((e) => e.message);
        spy.mockRestore();
        expect(error).toStartWith("The app could not save a copy");
        expect(bytes(wt, "a.bin").equals(bin)).toBe(true);
        expect(bytes(wt, "b.txt").equals(CP1251)).toBe(true);
        expect(patches(wt)).toEqual([]);
      }
      await resetWorktree(wt, s.base);
      await apply(wt, patches(wt)[0] as string);
      expect(bytes(wt, "a.bin").equals(bin)).toBe(true);
    },
    SLOW,
  );

  test(
    "a large file goes to the .files folder, and the small files stay in the patch",
    async () => {
      const s = await setup();
      const wt = await s.open();
      const big = Buffer.alloc(51 * 2 ** 20, "0123456789abcde\n");
      writeFileSync(join(wt.repo, "dump.bin"), big);
      writeFileSync(join(wt.repo, "src", "app.ts"), big);
      writeFileSync(join(wt.repo, "small.txt"), "small\n");
      const said: string[] = [];
      await resetWorktree(wt, s.base, [], (n) => said.push(n));
      const [files, patch] = patches(wt).sort() as [string, string];
      expect(files).toEndWith(".files");
      expect(statSync(patch).size).toBeLessThan(1000);
      expect(said.slice(1)).toEqual([
        `The app moved dump.bin to the folder "${files}", because the file is too large for a patch.`,
        `The app copied src/app.ts to the folder "${files}", because the file is too large for a patch.`,
      ]);
      for (const p of ["dump.bin", "src/app.ts"]) expect(readFileSync(join(files, p)).equals(big)).toBe(true);
      expect(existsSync(join(wt.repo, "dump.bin"))).toBe(false);
      expect(String(bytes(wt, "src/app.ts"))).toBe("src/app.ts\n");
      await apply(wt, patch);
      expect(String(bytes(wt, "small.txt"))).toBe("small\n");
    },
    SLOW,
  );

  test(
    "a file that becomes a folder, and a folder that becomes a file, come back",
    async () => {
      const s = await setup();
      const wt = await s.open();
      rmSync(join(wt.repo, "README.md"));
      mkdirSync(join(wt.repo, "README.md"));
      writeFileSync(join(wt.repo, "README.md", "in.txt"), "in\n");
      rmSync(join(wt.repo, "src"), { recursive: true });
      writeFileSync(join(wt.repo, "src"), "file\n");
      await resetWorktree(wt, s.base);
      expect(String(bytes(wt, "src/app.ts"))).toBe("src/app.ts\n");
      expect(patches(wt)).toHaveLength(1);
      await apply(wt, patches(wt)[0] as string);
      expect(String(bytes(wt, "README.md/in.txt"))).toBe("in\n");
      expect(String(bytes(wt, "src"))).toBe("file\n");
    },
    SLOW,
  );

  test(
    "a patch with a file that the app hides comes back with --3way, with the other files",
    async () => {
      const s = await setup();
      const wt = await s.open();
      writeFileSync(join(wt.repo, "AGENTS.md"), "mine\n");
      writeFileSync(join(wt.repo, "README.md"), "mine\n");
      await resetWorktree(wt, s.base);
      expect(existsSync(join(wt.repo, "AGENTS.md"))).toBe(false);
      await apply(wt, patches(wt)[0] as string);
      for (const p of ["AGENTS.md", "README.md"]) expect(String(bytes(wt, p))).toBe("mine\n");
    },
    SLOW,
  );

  test(
    "a patch outside the patches folder of the task is no copy, so the reset saves the file",
    async () => {
      const s = await setup();
      const wt = await s.open();
      writeFileSync(join(wt.repo, "README.md"), "mine\n");
      // As the continue diff of a run (loop.ts), which deletes its folder.
      const tmp = join(s.root, "rl-continue");
      await savePatch(wt, join(tmp, "1.patch"), ["README.md"]);
      rmSync(tmp, { recursive: true, force: true });
      await resetWorktree(wt, s.base);
      expect(patches(wt)).toHaveLength(1);
      await apply(wt, patches(wt)[0] as string);
      expect(String(bytes(wt, "README.md"))).toBe("mine\n");
    },
    SLOW,
  );

  test(
    "a reset saves an ignored file that the other commit tracks",
    async () => {
      const s = await setup();
      const wt = await s.open();
      writeFileSync(join(wt.repo, "notes.cfg"), "tracked\n");
      const old = await commit(wt, "track", ["notes.cfg"]);
      rmSync(join(wt.repo, "notes.cfg"));
      writeFileSync(join(wt.repo, ".gitignore"), "*.cfg\n");
      await commit(wt, "ignore", [".gitignore"]);
      writeFileSync(join(wt.repo, "notes.cfg"), CP1251);
      const said: string[] = [];
      await resetWorktree(wt, old, [], (n) => said.push(n));
      expect(String(bytes(wt, "notes.cfg"))).toBe("tracked\n");
      expect(said.join()).toContain(patches(wt)[0] as string);
      const back = await git(["-C", wt.repo, "apply", "--numstat", patches(wt)[0] as string], { env: wt.env });
      expect(back).toContain("notes.cfg");
      await wtGit(wt, ["reset", "-q", "--hard", s.base]);
      await apply(wt, patches(wt)[0] as string);
      expect(bytes(wt, "notes.cfg").equals(CP1251)).toBe(true);
    },
    SLOW,
  );

  test.each(["--assume-unchanged", "--skip-worktree"])(
    "a reset saves an edit under git update-index %s",
    async (flag) => {
      const s = await setup();
      const wt = await s.open();
      await wtGit(wt, ["update-index", flag, "README.md"]);
      writeFileSync(join(wt.repo, "README.md"), "hidden edit\n");
      await resetWorktree(wt, s.base);
      expect(patches(wt)).toHaveLength(1);
      await apply(wt, patches(wt)[0] as string);
      expect(String(bytes(wt, "README.md"))).toBe("hidden edit\n");
    },
    SLOW,
  );

  test(
    "a reset saves staged content that the disk does not have",
    async () => {
      const s = await setup();
      const wt = await s.open();
      writeFileSync(join(wt.repo, "README.md"), "staged\n");
      writeFileSync(join(wt.repo, "gone.txt"), "staged only\n");
      await wtGit(wt, ["add", "README.md", "gone.txt"]);
      writeFileSync(join(wt.repo, "README.md"), "disk\n");
      rmSync(join(wt.repo, "gone.txt"));
      const said: string[] = [];
      await resetWorktree(wt, s.base, [], (n) => said.push(n));
      expect(said).toHaveLength(2);
      expect(said[1]).toContain("the staged content of README.md, gone.txt");
      const file = /in the patch "([^"]+)"/.exec(said[1] as string)?.[1] as string;
      await apply(wt, file);
      expect(String(bytes(wt, "README.md"))).toBe("staged\n");
      expect(String(bytes(wt, "gone.txt"))).toBe("staged only\n");
    },
    SLOW,
  );

  test(
    "a failed copy stops the reset, and the files stay",
    async () => {
      const s = await setup();
      const wt = await s.open();
      writeFileSync(join(wt.repo, "README.md"), "mine\n");
      writeFileSync(join(resolve(wt.dir, ".."), "patches"), "a file in the way");
      await expect(resetWorktree(wt, s.base)).rejects.toThrow("could not save a copy");
      expect(String(bytes(wt, "README.md"))).toBe("mine\n");
    },
    SLOW,
  );

  // A folder outside the worktree with the names of tracked files, and a link to it. A junction on Windows.
  function outside(root: string, files: Record<string, string>, at: string) {
    const dir = join(root, "outside");
    mkdirSync(dir);
    for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
    rmSync(at, { recursive: true });
    symlinkSync(dir, at, "junction");
    return {
      dir,
      same: () => expect(Object.fromEntries(readdirSync(dir).map((f) => [f, readFileSync(join(dir, f), "utf8")]))).toEqual(files),
    };
  }

  test.each([
    ["src", { "app.ts": "mine\n", "own.txt": "own\n" }],
    ["src", { "app.ts": "src/app.ts\n" }],
    ["README.md", { "own.txt": "own\n" }],
  ])(
    "a reset removes the link in the place of %s, and no file in its target changes",
    async (at, files) => {
      const s = await setup();
      const wt = await s.open();
      writeFileSync(join(wt.repo, "src", "app.ts"), "two\n");
      writeFileSync(join(wt.repo, "README.md"), "two\n");
      const next = await commit(wt, "two");
      await resetWorktree(wt, s.base);
      const out = outside(s.root, files as Record<string, string>, join(wt.repo, at));
      const said: string[] = [];
      await resetWorktree(wt, next, [], (n) => said.push(n));
      out.same();
      expect(said).toEqual([
        `The app removed the link ${at} from the folder "${wt.repo}", because git tracks files at its place. It points to "${out.dir}", and the files there stay.`,
      ]);
      expect(linksOn(wt.repo, "src/app.ts")).toEqual([]);
      expect(String(bytes(wt, "src/app.ts")) + bytes(wt, "README.md")).toBe("two\ntwo\n");
      expect(patches(wt)).toEqual([]);
    },
    SLOW,
  );

  test(
    "a merge, a rebase, and a move of the files stop at a link in the place of a tracked folder",
    async () => {
      const s = await setup();
      const wt = await s.open();
      writeFileSync(join(wt.repo, "src", "app.ts"), "two\n");
      const next = await commit(wt, "two");
      await resetWorktree(wt, s.base);
      const files = { "app.ts": "src/app.ts\n" };
      const out = outside(s.root, files, join(wt.repo, "src"));
      const o = { newBaseHead: next, baseCommit: s.base, key: "K-1", base: "main", full: "" };
      await expect(startUpdate(wt, { ...o, mode: "merge" }, WHO)).rejects.toThrow("in its target: src");
      await expect(startUpdate(wt, { ...o, mode: "rebase" }, WHO)).rejects.toThrow("in its target: src");
      await expect(moveFiles(wt, s.base, next)).rejects.toThrow("src");
      out.same();
      expect(await headOf(wt)).toBe(s.base);
    },
    SLOW,
  );

  test(
    "a link in the place of the worktree folder goes, and the git folder of its target stays",
    async () => {
      const s = await setup();
      const wt = await s.open();
      const own = join(s.root, "own");
      await git(["clone", "-q", s.clone, own], { env: s.r.env });
      const files = await cloneState(own, s.r.env);
      for (const open of [true, false]) {
        rmSync(wt.repo, { recursive: true });
        symlinkSync(own, wt.repo, "junction");
        if (open) await s.open();
        else await resetWorktree(wt, s.base);
        expect(patches(wt)).toEqual([]);
        expect(await cloneState(own, s.r.env)).toBe(files);
        expect(linksOn(wt.dir, "repo")).toEqual([]);
        expect(gitLinkOk(await s.open())).toBe(true);
        expect(await status(wt)).toEqual([]);
        expect(String(bytes(wt, "src/app.ts"))).toBe("src/app.ts\n");
      }
    },
    SLOW,
  );

  test(
    "an open fills a worktree folder that is empty, as after a checkout of its parent",
    async () => {
      const s = await setup();
      const wt = await s.open();
      rmSync(wt.repo, { recursive: true });
      mkdirSync(wt.repo);
      expect(await status(await s.open())).toEqual([]);
      expect(String(bytes(wt, "src/app.ts"))).toBe("src/app.ts\n");
    },
    SLOW,
  );

  test(
    "a reset saves an ignored file in a folder that took the place of a tracked file",
    async () => {
      const s = await setup();
      const wt = await s.open();
      writeFileSync(join(wt.repo, ".gitignore"), "*.log\n");
      const head = await commit(wt, "ignore", [".gitignore"]);
      rmSync(join(wt.repo, "README.md"));
      mkdirSync(join(wt.repo, "README.md"));
      writeFileSync(join(wt.repo, "README.md", "run.log"), CP1251);
      await resetWorktree(wt, head);
      expect(statSync(join(wt.repo, "README.md")).isFile()).toBe(true);
      expect(patches(wt)).toHaveLength(1);
      await apply(wt, patches(wt)[0] as string);
      expect(bytes(wt, "README.md/run.log").equals(CP1251)).toBe(true);
    },
    SLOW,
  );

  test(
    "a large file that cannot move names the file that moved before it",
    async () => {
      const s = await setup();
      const wt = await s.open();
      for (const [f, n] of [
        ["a.bin", 200],
        ["b.bin", 300],
      ] as const)
        writeFileSync(join(wt.repo, f), "x".repeat(n));
      const file = join(wt.dir, "..", "patches", "1.patch");
      const files = file.replace(".patch", ".files");
      mkdirSync(join(files, "b.bin", "full"), { recursive: true });
      const e = await saveTree(wt, file, ["a.bin", "b.bin"], false, 100).catch((x) => x.message);
      expect(e).toContain(`The app moved a.bin to the folder "${files}", because the file is too large for a patch.`);
      expect(e).toStartWith("The app could not save a copy");
      expect(existsSync(join(files, "a.bin"))).toBe(true);
      expect(existsSync(join(wt.repo, "b.bin"))).toBe(true);
    },
    SLOW,
  );

  test(
    "a patch leaves out the delete of a large file, and it counts the old size of a changed file",
    async () => {
      const s = await setup();
      const wt = await s.open();
      for (const f of ["gone.bin", "small.bin"]) writeFileSync(join(wt.repo, f), "x".repeat(500));
      const head = await commit(wt, "bin", ["gone.bin", "small.bin"]);
      rmSync(join(wt.repo, "gone.bin"));
      writeFileSync(join(wt.repo, "small.bin"), "y\n");
      writeFileSync(join(wt.repo, "README.md"), "mine\n");
      const file = join(wt.dir, "..", "patches", "1.patch");
      const files = file.replace(".patch", ".files");
      const c = await saveTree(wt, file, ["gone.bin", "small.bin", "README.md"], false, 400);
      expect(c.moved).toEqual([
        `The app copied small.bin to the folder "${files}", because the file is too large for a patch.`,
        "No patch holds the delete of gone.bin, because the file is too large for a patch.",
      ]);
      expect(readdirSync(files)).toEqual(["small.bin"]);
      expect(readFileSync(file, "utf8").match(/^diff --git.*/gm)).toEqual(["diff --git a/README.md b/README.md"]);
      await resetWorktree(wt, head);
      expect(bytes(wt, "gone.bin").length).toBe(500);
    },
    SLOW,
  );

  test(
    "a reset saves a file with the intent to add beside a file that is staged in part",
    async () => {
      const s = await setup();
      const wt = await s.open();
      writeFileSync(join(wt.repo, "new.ts"), CP1251);
      await wtGit(wt, ["add", "-N", "new.ts"]);
      writeFileSync(join(wt.repo, "src", "app.ts"), "staged\n");
      await wtGit(wt, ["add", "src/app.ts"]);
      writeFileSync(join(wt.repo, "src", "app.ts"), "staged\nmore\n");
      const said: string[] = [];
      await resetWorktree(wt, s.base, [], (n) => said.push(n));
      expect(existsSync(join(wt.repo, "new.ts"))).toBe(false);
      expect(said).toHaveLength(2);
      const [work, staged] = said.map((n) => /"([^"]+\.patch)"/.exec(n)?.[1] as string) as [string, string];
      await apply(wt, work);
      expect(bytes(wt, "new.ts").equals(CP1251)).toBe(true);
      expect(String(bytes(wt, "src/app.ts"))).toBe("staged\nmore\n");
      await resetWorktree(wt, s.base);
      await apply(wt, staged);
      expect(String(bytes(wt, "src/app.ts"))).toBe("staged\n");
    },
    SLOW,
  );

  test.skipIf(process.platform !== "win32")(
    "a file with a reserved Windows name moves to the .files folder",
    async () => {
      const s = await setup();
      const wt = await s.open();
      // fs.writeFile opens the device for a bare name, so the names come through a rename.
      for (const f of ["nul", "Aux.txt", "src/COM1.txt", "console.txt"]) {
        writeFileSync(join(wt.repo, "tmp"), `${f}\n`);
        renameSync(join(wt.repo, "tmp"), toNamespacedPath(join(wt.repo, f)));
      }
      const said: string[] = [];
      await resetWorktree(wt, s.base, [], (n) => said.push(n));
      const [files, patch] = patches(wt).sort() as [string, string];
      expect(said).toEqual([
        backNote(wt, patch),
        `The app moved Aux.txt, nul, src/COM1.txt to the folder "${files}", because git cannot read a file with a reserved Windows name.`,
      ]);
      for (const f of ["nul", "Aux.txt", "src/COM1.txt"]) expect(readFileSync(toNamespacedPath(join(files, f)), "utf8")).toBe(`${f}\n`);
      expect(readFileSync(patch, "utf8")).toContain("console.txt");
      expect(await status(wt)).toEqual([]);
    },
    SLOW,
  );

  test("statOf gives undefined for a path below a file", async () => {
    const root = mkdtempSync(join(tmpdir(), "rl-wpb3-wt-"));
    dirs.push(root);
    writeFileSync(join(root, "a"), "file\n");
    expect(statOf(join(root, "a", "b"))).toBeUndefined();
  });

  test(
    "inTheReplay names the ignored file of a commit that a later one removes",
    async () => {
      const s = await setup();
      const wt = await s.open();
      writeFileSync(join(wt.repo, "tool.cfg"), "one\n");
      await commit(wt, "add", ["tool.cfg"]);
      rmSync(join(wt.repo, "tool.cfg"));
      writeFileSync(join(wt.repo, ".gitignore"), "*.cfg\n");
      await commit(wt, "remove", [".gitignore"]);
      expect(await inTheReplay(wt, s.base)).toEqual([]);
      writeFileSync(join(wt.repo, "tool.cfg"), "mine\n");
      expect(await inTheReplay(wt, s.base)).toEqual(["tool.cfg"]);
    },
    SLOW,
  );
});
