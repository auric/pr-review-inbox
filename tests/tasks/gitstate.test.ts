// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/git-deny.md fix F (spec.md section 6.8, AC-B177): the check after a step tells the git calls of the app from
// the changes of Claude, also with two steps on one cache. "Claude" here is git that runs past the app's git(), as a Bash command does.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { git } from "../../src/server/review/git";
import { checkGit, diskDiff, diskSnapOf, keptLine, restoreHooks, snapGit, stopGit } from "../../src/server/tasks/gitstate";
import { clearHooks, gitLinkOk, headOf, hooksDir, openWorktree, status } from "../../src/server/tasks/worktree";
import { taskCache, taskRemote } from "./fixture";

for (const m of ["tasks/gitstate", "review/git"])
  console.log(`gitstate.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

const SLOW = 60_000;
const dirs: string[] = [];
const dbs: Database[] = [];
afterEach(() => {
  for (const d of dbs.splice(0)) d.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

async function setup() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-fix-f-")));
  dirs.push(root);
  const r = await taskRemote(root);
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  const db = new Database(join(dataDir, "db-test.sqlite"));
  dbs.push(db);
  const { cache, base } = await taskCache(dataDir, r.remote);
  const open = (ord: number) =>
    openWorktree({ dataDir, db, project: "PROJ", repo: "repo", task: 1, ord, branch: `feature/K-1-part-${ord}`, base });
  const a = await open(1);
  const b = await open(2);
  // The git of the app: git() with its record. Claude: git past git(), with no record.
  const app = (args: string[]) => git([`--git-dir=${cache}`, ...args], { env: a.env });
  const claude = (args: string[]) => {
    const p = Bun.spawnSync(["git", `--git-dir=${cache}`, ...args], { env: a.env, stdout: "pipe", stderr: "pipe" });
    if (p.exitCode !== 0) throw new Error(p.stderr.toString());
    return p.stdout.toString().trim();
  };
  const at = (ref: string) => claude(["rev-parse", "--verify", "-q", ref]);
  const tree = claude(["rev-parse", `${base}^{tree}`]);
  const planted = claude(["-c", "user.name=p", "-c", "user.email=p@example.invalid", "commit-tree", tree, "-p", base, "-m", "planted"]);
  // The user in the folder of part 1.
  const own = (args: string[]) => {
    const p = Bun.spawnSync(["git", "-C", a.repo, "-c", "user.name=Ada", "-c", "user.email=ada@example.invalid", ...args], {
      env: a.env,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (p.exitCode !== 0) throw new Error(p.stderr.toString());
    return p.stdout.toString().trim();
  };
  return { cache, base, a, b, open, app, claude, at, planted, root, own };
}

describe("fix F: who changed a ref during the step", () => {
  test(
    "AC-B177: a ref that the app's git moves during the step passes; the same move past git() is restored",
    async () => {
      const s = await setup();
      const snap = await snapGit([s.a]);
      await s.app(["update-ref", "refs/heads/feature/K-1-part-2", s.planted]);
      expect(await checkGit(snap)).toEqual([]);
      expect(s.at("refs/heads/feature/K-1-part-2")).toBe(s.planted);
      await s.app(["update-ref", "refs/heads/feature/K-1-part-2", s.base]);

      const again = await snapGit([s.a]);
      s.claude(["update-ref", "refs/heads/feature/K-1-part-2", s.planted]);
      expect(await checkGit(again)).toEqual(["refs/heads/feature/K-1-part-2"]);
      expect(s.at("refs/heads/feature/K-1-part-2")).toBe(s.base);
    },
    SLOW,
  );

  test(
    "two steps on one cache: the restore of the first counts as a change of the app for the second, so the second never puts the planted ref back",
    async () => {
      const s = await setup();
      const first = await snapGit([s.a]);
      s.claude(["update-ref", "refs/heads/feature/K-1-part-2", s.planted]);
      // The second step starts after the plant, so its snapshot holds the planted commit.
      const second = await snapGit([s.b]);
      expect(await checkGit(first)).toEqual(["refs/heads/feature/K-1-part-2"]);
      expect(s.at("refs/heads/feature/K-1-part-2")).toBe(s.base);
      expect(await checkGit(second)).toEqual([]);
      expect(s.at("refs/heads/feature/K-1-part-2")).toBe(s.base);
    },
    SLOW,
  );

  test(
    "a ref, a config key, and a worktree entry that Claude changes while the app only reads are changes of Claude",
    async () => {
      const s = await setup();
      const real = Bun.spawn;
      const other = "refs/heads/feature/K-1-part-2";
      // Claude acts between the first look of the app at the cache and the end of its read.
      const beside = async (cmd: string, act: () => void, call: () => Promise<unknown>) => {
        let acted = 0;
        const spy = (...a: Parameters<typeof Bun.spawn>) => {
          if ((a[0] as unknown as string[]).includes(cmd)) {
            acted++;
            act();
          }
          return real(...a);
        };
        Bun.spawn = spy as typeof Bun.spawn;
        try {
          await call();
        } finally {
          Bun.spawn = real;
        }
        expect(acted).toBe(1);
      };

      const ref = await snapGit([s.a]);
      await beside(
        "status",
        () => s.claude(["update-ref", other, s.planted]),
        () => status(s.a),
      );
      expect(await checkGit(ref)).toEqual([other]);
      expect(s.at(other)).toBe(s.base);

      const config = await snapGit([s.a]);
      await beside(
        "rev-parse",
        () => s.claude(["config", "core.hooksPath", "planted-hooks"]),
        () => headOf(s.a),
      );
      expect(await checkGit(config)).toEqual(["repo.git/config"]);

      const entry = await snapGit([s.a]);
      await beside(
        "log",
        () => mkdirSync(join(s.cache, "worktrees", "planted")),
        () => s.app(["log", "-1", s.base]),
      );
      expect(await checkGit(entry)).toEqual(["repo.git/worktrees/planted (new)"]);
      expect(existsSync(join(s.cache, "worktrees", "planted"))).toBe(false);
    },
    SLOW,
  );

  test(
    "a write of the app beside its own reads, and a read command that writes a file with --output, are changes of the app",
    async () => {
      const s = await setup();
      const snap = await snapGit([s.a]);
      const exclude = join(s.cache, "info", "exclude");
      await Promise.all([
        status(s.a),
        s.app(["update-ref", "refs/heads/feature/K-1-part-2", s.planted]),
        headOf(s.b),
        s.app(["for-each-ref"]),
      ]);
      await s.app(["diff", `--output=${exclude}`, s.base, s.planted]);
      expect(existsSync(exclude)).toBe(true);
      expect(await checkGit(snap)).toEqual([]);
      expect(s.at("refs/heads/feature/K-1-part-2")).toBe(s.planted);
    },
    SLOW,
  );

  test(
    "planted cache config and a planted commondir go back as files before git reads the refs, which a commondir would point elsewhere",
    async () => {
      const s = await setup();
      const snap = await snapGit([s.a, s.b]);
      s.claude(["config", "core.hooksPath", "planted-hooks"]);
      s.claude(["update-ref", "-d", "refs/rl/task/1/base"]);
      writeFileSync(join(s.cache, "commondir"), "../elsewhere.git\n");
      const moved = await checkGit(snap);
      expect(moved).toEqual(["repo.git/config", "repo.git/commondir", "refs/rl/task/1/base (deleted)"]);
      expect(existsSync(join(s.cache, "commondir"))).toBe(false);
      expect(s.at("refs/rl/task/1/base")).toBe(s.base);
      expect(() => s.claude(["config", "--file", join(s.cache, "config"), "--get", "core.hooksPath"])).toThrow();
    },
    SLOW,
  );
});

// fix-setup-checks.md sections 3.2 and 3.3: the repo/.git link is git state, and the hooks folder of each part goes back after a step
// with no item.
describe("AC-PRG56: a commit that the restore takes away", () => {
  test(
    "a commit on the branch, on a detached HEAD, and on a new branch gets a backup ref of the task; a commit that a ref still holds gets none",
    async () => {
      const s = await setup();
      const { own } = s;
      const by = (how: string) => {
        if (how === "detached") own(["checkout", "-q", "--detach"]);
        if (how === "new branch") own(["checkout", "-q", "-b", "mine"]);
        own(["commit", "-q", "--allow-empty", "-m", `by hand: ${how}`]);
        return own(["rev-parse", "HEAD"]);
      };
      for (const how of ["branch", "detached", "new branch"]) {
        const snap = await snapGit([s.a]);
        const mine = by(how);
        const refs: string[] = [];
        expect(await checkGit(snap, { task: 7, refs })).not.toEqual([]);
        const ref = `refs/rl/task/7/backup/head-${mine.slice(0, 12)}`;
        expect([how, refs, s.at(ref), own(["rev-parse", "HEAD"])]).toEqual([how, [ref], mine, s.base]);
        expect(own(["symbolic-ref", "HEAD"])).toBe("refs/heads/feature/K-1-part-1");
      }
      // Another ref holds the commit after the restore.
      s.claude(["update-ref", "refs/heads/keeper", s.planted]);
      const snap = await snapGit([s.a]);
      s.claude(["update-ref", "refs/heads/feature/K-1-part-2", s.planted]);
      const refs: string[] = [];
      expect(await checkGit(snap, { task: 7, refs })).toEqual(["refs/heads/feature/K-1-part-2"]);
      expect(refs).toEqual([]);
    },
    SLOW,
  );
});

describe("AC-PRG192: git stash of the user during a step", () => {
  test(
    "each new stash gets a backup ref that git stash apply takes, and the stash list of the step start comes back after a push, a pop, a drop, and a clear",
    async () => {
      const s = await setup();
      const file = join(s.a.repo, "mine.txt");
      const push = (text: string) => {
        writeFileSync(file, text);
        s.own(["stash", "push", "-q", "-u", "-m", text]);
        return s.own(["rev-parse", "stash@{0}"]);
      };
      const list = () => s.own(["stash", "list", "--format=%H"]).split("\n").filter(Boolean);
      const step = async (f: () => string[]) => {
        const snap = await snapGit([s.a]);
        const beside = await snapGit([s.b]);
        const made = f();
        const refs: string[] = [];
        const moved = await checkGit(snap, { task: 7, refs });
        expect(await checkGit(beside)).toEqual([]);
        const want = made.map((h) => `refs/rl/task/7/backup/stash-${h.slice(0, 12)}`);
        expect([refs.toSorted(), want.map(s.at)]).toEqual([want.toSorted(), made]);
        expect(keptLine(refs)).toBe(
          refs.length
            ? ` The app keeps each new stash, but not in the list of git stash. To get one back, run "git stash apply <name>" in the folder where you made it. ${refs.length > 1 ? "The names are" : "The name is"} ${refs.join(", ")}.`
            : "",
        );
        return moved;
      };

      // No stash at the step start: two new ones.
      let first = "";
      const two = () => {
        first = push("one");
        return [first, push("two")];
      };
      expect(await step(two)).toEqual(["refs/stash (new)"]);
      expect(list()).toEqual([]);
      s.own(["stash", "apply", "-q", `refs/rl/task/7/backup/stash-${first.slice(0, 12)}`]);
      expect(readFileSync(file, "utf8")).toBe("one");
      rmSync(file);

      // Two stashes at the step start.
      const old = [push("old one"), push("old two")].reverse();
      expect(await step(() => [push("three"), push("four")])).toEqual(["refs/stash"]);
      expect(list()).toEqual(old);
      const pop = () => {
        s.own(["stash", "pop", "-q"]);
        rmSync(file);
        return [];
      };
      const drop = (n: number) => () => {
        s.own(["stash", "drop", "-q", `stash@{${n}}`]);
        return [];
      };
      const clear = () => {
        s.own(["stash", "clear"]);
        return [];
      };
      for (const [f, moved] of [
        [pop, "refs/stash"],
        [drop(0), "refs/stash"],
        [drop(1), "refs/stash"],
        [clear, "refs/stash (deleted)"],
      ] as const) {
        expect(await step(f)).toEqual([moved]);
        expect(list()).toEqual(old);
      }
      // The user drops both, and the new one is the only one left.
      expect(await step(() => [...clear(), push("five")])).toEqual(["refs/stash"]);
      expect(list()).toEqual(old);
    },
    SLOW,
  );
});

describe("the git link and the hooks folder of a part", () => {
  test(
    "a link elsewhere is an item and the link comes back; restoreHooks removes a new hook, restores a changed or deleted one with its mode, and keeps an unchanged one",
    async () => {
      const s = await setup();
      const link = join(s.a.repo, ".git");
      const victim = join(s.root, "victim");
      mkdirSync(victim);
      writeFileSync(join(victim, "keep.txt"), "keep\n");
      const hooks = hooksDir(s.a);
      writeFileSync(join(hooks, "commit-msg"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      writeFileSync(join(hooks, "pre-push"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      mkdirSync(join(hooks, "_"));
      writeFileSync(join(hooks, "_", "h"), "lib\n");
      const mode = lstatSync(join(hooks, "commit-msg")).mode;
      const old = new Date("2020-01-01T00:00:00Z");
      utimesSync(join(hooks, "_", "h"), old, old);
      const snap = await snapGit([s.a]);
      rmSync(link);
      symlinkSync(victim, link, "junction");
      writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\nexit 1\n");
      writeFileSync(join(hooks, "commit-msg"), "#!/bin/sh\nexit 1\n");
      chmodSync(join(hooks, "commit-msg"), 0o644);
      rmSync(join(hooks, "pre-push"));
      expect(await checkGit(snap)).toEqual(["repo/.git"]);
      expect(gitLinkOk(s.a)).toBe(true);
      expect(readFileSync(join(victim, "keep.txt"), "utf8")).toBe("keep\n");
      expect(restoreHooks(snap)).toEqual(["repo/.git/hooks/commit-msg", "repo/.git/hooks/pre-commit", "repo/.git/hooks/pre-push"]);
      expect(readdirSync(hooks).sort()).toEqual(["_", "commit-msg", "pre-push"]);
      expect(readFileSync(join(hooks, "commit-msg"), "utf8")).toBe("#!/bin/sh\nexit 0\n");
      expect(lstatSync(join(hooks, "commit-msg")).mode).toBe(mode);
      expect(readFileSync(join(hooks, "pre-push"), "utf8")).toBe("#!/bin/sh\nexit 0\n");
      expect(lstatSync(join(hooks, "_", "h")).mtimeMs).toBe(old.getTime());
      expect(restoreHooks(snap)).toEqual([]);
      // The folder itself replaced with a link: the link goes without its target, and the folder comes back.
      rmSync(hooks, { recursive: true, force: true });
      symlinkSync(victim, hooks, "junction");
      expect(restoreHooks(snap)).toEqual([
        "repo/.git/hooks",
        "repo/.git/hooks/_",
        "repo/.git/hooks/_/h",
        "repo/.git/hooks/commit-msg",
        "repo/.git/hooks/pre-push",
      ]);
      expect(lstatSync(hooks).isSymbolicLink()).toBe(false);
      expect(readdirSync(hooks).sort()).toEqual(["_", "commit-msg", "pre-push"]);
      expect(readFileSync(join(victim, "keep.txt"), "utf8")).toBe("keep\n");
      // The other part has its own hooks folder, and the restart recovery of part 1 leaves it as it is.
      expect(hooksDir(s.b)).not.toBe(hooks);
      expect(readdirSync(hooksDir(s.b))).toEqual([]);
      writeFileSync(join(hooksDir(s.b), "pre-commit"), "b\n");
      expect(clearHooks(join(s.root, "data"), s.a.dir).sort()).toEqual([
        "repo/.git/hooks/_",
        "repo/.git/hooks/commit-msg",
        "repo/.git/hooks/pre-push",
      ]);
      expect(readdirSync(hooks)).toEqual([]);
      expect(readdirSync(hooksDir(s.b))).toEqual(["pre-commit"]);
      // A link in place of the folder goes without its target.
      rmSync(hooks, { recursive: true, force: true });
      symlinkSync(victim, hooks, "junction");
      expect(clearHooks(join(s.root, "data"), s.a.dir)).toEqual(["repo/.git/hooks"]);
      expect(lstatSync(hooks).isDirectory() && !lstatSync(hooks).isSymbolicLink()).toBe(true);
      expect(readFileSync(join(victim, "keep.txt"), "utf8")).toBe("keep\n");
    },
    SLOW,
  );
});

// AC-B323: the files of a paused git operation in the worktree git folder, info/exclude of the cache, and the entries of
// <cache>/worktrees. git commit with MERGE_HEAD makes a merge commit, info/exclude hides files from git status, and a new entry is a
// worktree that the app does not know.
describe("AC-B323: sequencer files, info/exclude, and worktree entries", () => {
  test(
    "a planted MERGE_HEAD, rebase-merge/, info/exclude line, and worktree entry are items, and each goes back",
    async () => {
      const s = await setup();
      const admin = `${basename(s.cache)}/worktrees/${basename(s.a.admin)}`;
      // The app makes its cache with no template, so info/exclude is absent.
      expect(existsSync(join(s.cache, "info", "exclude"))).toBe(false);
      const snap = await snapGit([s.a]);
      writeFileSync(join(s.a.admin, "MERGE_HEAD"), `${s.planted}\n`);
      mkdirSync(join(s.a.admin, "rebase-merge"));
      writeFileSync(join(s.a.admin, "rebase-merge", "onto"), `${s.planted}\n`);
      mkdirSync(join(s.cache, "info"), { recursive: true });
      writeFileSync(join(s.cache, "info", "exclude"), "*\n");
      s.claude(["worktree", "add", "--detach", join(s.root, "planted-wt"), s.base]);
      const moved = await checkGit(snap);
      expect(moved).toEqual([
        `${admin}/MERGE_HEAD`,
        `${admin}/rebase-merge`,
        `${basename(s.cache)}/info/exclude`,
        `${basename(s.cache)}/worktrees/planted-wt (new)`,
      ]);
      expect(existsSync(join(s.a.admin, "MERGE_HEAD"))).toBe(false);
      expect(existsSync(join(s.a.admin, "rebase-merge"))).toBe(false);
      expect(existsSync(join(s.cache, "info", "exclude"))).toBe(false);
      expect(readdirSync(join(s.cache, "worktrees")).sort()).toEqual([basename(s.a.admin), basename(s.b.admin)].sort());
    },
    SLOW,
  );

  test(
    "a paused operation of the app stays as it was: a changed file in rebase-merge/ and a deleted MERGE_HEAD come back",
    async () => {
      const s = await setup();
      mkdirSync(join(s.a.admin, "rebase-merge", "sub"), { recursive: true });
      writeFileSync(join(s.a.admin, "rebase-merge", "onto"), `${s.base}\n`);
      writeFileSync(join(s.a.admin, "rebase-merge", "sub", "done"), "pick 1\n");
      writeFileSync(join(s.a.admin, "MERGE_HEAD"), `${s.base}\n`);
      const snap = await snapGit([s.a]);
      expect(await checkGit(snap)).toEqual([]);
      const again = await snapGit([s.a]);
      writeFileSync(join(s.a.admin, "rebase-merge", "onto"), `${s.planted}\n`);
      rmSync(join(s.a.admin, "MERGE_HEAD"));
      const admin = `${basename(s.cache)}/worktrees/${basename(s.a.admin)}`;
      expect(await checkGit(again)).toEqual([`${admin}/MERGE_HEAD`, `${admin}/rebase-merge`]);
      expect(readFileSync(join(s.a.admin, "rebase-merge", "onto"), "utf8")).toBe(`${s.base}\n`);
      expect(readFileSync(join(s.a.admin, "rebase-merge", "sub", "done"), "utf8")).toBe("pick 1\n");
      expect(readFileSync(join(s.a.admin, "MERGE_HEAD"), "utf8")).toBe(`${s.base}\n`);
    },
    SLOW,
  );

  test(
    "a worktree that the app adds during the step is no item; one that Claude deletes fails the restore",
    async () => {
      const s = await setup();
      const snap = await snapGit([s.a]);
      const c = await s.open(3);
      expect(await checkGit(snap)).toEqual([]);
      expect(existsSync(c.admin)).toBe(true);
      const again = await snapGit([s.a]);
      rmSync(s.b.admin, { recursive: true, force: true });
      await expect(checkGit(again)).rejects.toThrow(`The worktree entry ${basename(s.b.admin)} is gone.`);
    },
    SLOW,
  );

  test(
    "the restart check sees the same changes",
    async () => {
      const s = await setup();
      const snap = await snapGit([s.a]);
      const d = await diskSnapOf(snap);
      stopGit(snap);
      expect(diskDiff(d, [s.a])).toEqual([]);
      writeFileSync(join(s.a.admin, "MERGE_HEAD"), `${s.planted}\n`);
      mkdirSync(join(s.cache, "info"), { recursive: true });
      writeFileSync(join(s.cache, "info", "exclude"), "*\n");
      s.claude(["worktree", "add", "--detach", join(s.root, "planted-wt"), s.base]);
      const admin = `${basename(s.cache)}/worktrees/${basename(s.a.admin)}`;
      expect(diskDiff(d, [s.a])).toEqual([
        `${admin}/MERGE_HEAD`,
        `${basename(s.cache)}/info/exclude`,
        `${basename(s.cache)}/worktrees/planted-wt (new)`,
      ]);
    },
    SLOW,
  );
});
