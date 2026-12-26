// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 6.18.4, Copy: the files of the user that "Update from <base>" and its Undo move or would replace.
// Temp bare remotes, the fake CLI, and a bun script as the test command. The update pushes nothing.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../../src/server/review/git";
import { checkGit, snapGit } from "../../src/server/tasks/gitstate";
import { insertStep, pathCheck, treeCheck, undoStep, undoTrees } from "../../src/server/tasks/implement";
import { taskDto } from "../../src/server/tasks/tasks";
import { commitStep, gitlinkAt, resetWorktree, saveOutside, status, type Worktree, wtGit } from "../../src/server/tasks/worktree";
import { patchText, sendOf, shownView } from "../../src/web/tasks/model";
import { readRecords } from "../support/fake-claude";
import { builtTask, cleanup, headOf, multiTask, remoteCommit, SLOW, until, WHO, write } from "./update-fixture";

for (const m of ["tasks/loop", "tasks/update", "tasks/worktree"])
  console.log(`update-files.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

type S = Pick<Awaited<ReturnType<typeof builtTask>>, "loop" | "db" | "task" | "part" | "t" | "wt" | "steps" | "blocked">;
const update = async (s: S) => {
  expect((await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
  await s.loop.idle(s.task);
  return s.steps().findLast((x) => x.kind === "update");
};
const undo = async (s: S) => (await s.loop.undoUpdate(s.db, s.task, s.part().id, { version: s.t().version })).status;
const page = (s: S) => shownView(taskDto(s.db, s.t()), s.part().id, { runner: "Claude", forge: "Bitbucket", tracker: "Jira", now: 1 }).view;
const detail = (s: S) => page(s).detail ?? "";
// A click on a button that the page shows now.
async function click(s: S, label: string) {
  const v = page(s);
  const all = [v.primary, ...v.more].flatMap((a) => a ?? []);
  const of = all.find((a) => a.label === label);
  expect(all.map((a) => a.label)).toContain(label);
  const act = of && sendOf(of.kind, s.part().id);
  const version = s.t().version;
  const r =
    act?.kind === "stop"
      ? s.loop.stop(s.db, s.task, { version })
      : act?.kind === "resume"
        ? s.loop.resume(s.db, s.task, { version, option: act.option, part: act.part })
        : null;
  expect([label, r && (r.status === 200 || r.status === 202)]).toEqual([label, true]);
  await s.loop.idle(s.task);
}
const read = (w: Worktree, p: string) => (existsSync(join(w.repo, p)) ? readFileSync(join(w.repo, p), "utf8") : null);
// Runs the command of the page as a user whose git changes line ends. Returns the patch files of the sentences.
const COMMAND = /git -C "([^"]+)" -c core\.autocrlf=false apply --whitespace=nowarn "([^"]+)" brings them back\./g;
// merge: with --3way, as the help on the page says, and git can end with a conflict.
async function bringBack(text: string, merge = false) {
  const files: string[] = [];
  for (const [, repo, patch] of text.matchAll(COMMAND) as Iterable<[string, string, string]>) {
    const user = { ...process.env, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.autocrlf", GIT_CONFIG_VALUE_0: "true" };
    const args = ["git", "-C", repo, "-c", "core.autocrlf=false", "apply", ...(merge ? ["--3way"] : []), "--whitespace=nowarn", patch];
    const p = Bun.spawnSync(args, { env: user, timeout: 30_000 });
    if (!merge) expect(p.stderr.toString()).toBe("");
    files.push(patch);
  }
  return files;
}
// The check command also writes these files, and a first update runs it.
async function checksThatWrite(s: Awaited<ReturnType<typeof builtTask>>, files: Record<string, string>) {
  const check = join(s.root, "check.ts");
  const lines = Object.entries(files).map(([p, x]) => `require("node:fs").writeFileSync(${JSON.stringify(p)}, ${JSON.stringify(x)});`);
  writeFileSync(check, `${lines.join("\n")}\n${readFileSync(check, "utf8")}`);
  await remoteCommit(s.r, "main", { "src/first.ts": "export const first = 1;\n" });
  expect((await update(s))?.detail.update?.result).toBe("green");
}

test(
  "the update moves the uncommitted files into a patch, the page says so on the update step, and the command brings them back",
  async () => {
    const s = await builtTask();
    const w = await s.wt();
    await remoteCommit(s.r, "main", { "src/other.ts": "export const other = 1;\n" });
    // No file moved, so the page says nothing.
    expect((await update(s))?.detail.update?.result).toBe("green");
    expect(detail(s)).not.toContain("patch");

    await remoteCommit(s.r, "main", { "src/more.ts": "export const more = 1;\n" });
    const mine = { "README.md": "by hand  \r\n", "src/mine.ts": "export const mine = 1;\r\n", "notes/a b.txt": "no line end" };
    await write(w, mine);
    writeFileSync(join(w.repo, "pic.bin"), Buffer.from([0, 1, 2, 255, 0]));
    const row = await update(s);
    expect(await status(w)).toEqual([]);
    expect(row?.detail.notes.join(" ")).toContain("The app moved the uncommitted files into a patch");
    expect(detail(s)).toContain("The app moved the uncommitted files into a patch, and git -C ");
    expect(await bringBack(detail(s))).toHaveLength(1);
    for (const [p, text] of Object.entries(mine)) expect([p, read(w, p)]).toEqual([p, text]);
    expect([...readFileSync(join(w.repo, "pic.bin"))]).toEqual([0, 1, 2, 255, 0]);
    // git-apply(1) without --index: the files are not staged, and staged files would block the pointer move.
    expect((await status(w)).every((e) => e.xy === "??" || e.xy === " M")).toBe(true);
  },
  SLOW,
);

test(
  "a stopped update says where the files are: the files from before it, and a file that came while Claude resolved a conflict",
  async () => {
    const resolved = { path: "repo/src/feature.ts", text: "export const feature = 'works';\nexport const base = 'base';\n" };
    const late = { path: "repo/late.txt", text: "late\n" };
    const s = await builtTask({ seq: { "implement:resolve": [{ writes: [resolved, late] }] } });
    const [w, head] = [await s.wt(), s.part().head];
    await remoteCommit(s.r, "main", { "src/feature.ts": "export const feature = 'base';\n" });
    await write(w, { "early.txt": "early\n" });
    expect((await update(s))?.detail.update?.result).toBe("aborted");
    expect(s.blocked()?.text).toBe(
      "The update from main stopped: late.txt changed while Claude resolved the conflicts, and it has no conflict. The branch is as it was.",
    );
    expect([await headOf(w), await status(w)]).toEqual([head, []]);
    // The unmerged file is in a patch of its own, so the other patch fits the old head.
    expect(await bringBack(detail(s))).toHaveLength(2);
    expect([read(w, "early.txt"), read(w, "late.txt")]).toEqual(["early\n", "late\n"]);
    expect((await status(w)).map((e) => e.path)).toEqual(["early.txt", "late.txt"]);
  },
  SLOW,
);

test(
  "the files of a check go into a patch of their own, also when nothing changed them after the check",
  async () => {
    const s = await builtTask();
    const w = await s.wt();
    await checksThatWrite(s, { "gen.cfg": "generated\n", "same.cfg": "not edited\n", "README.md": "from the check\n" });
    await write(w, { "gen.cfg": "generated\nmy line\n", "README.md": "from the check\nmy readme\n", "mine.txt": "mine\n" });
    await remoteCommit(s.r, "main", { "src/other.ts": "export const other = 1;\n" });
    const row = await update(s);
    expect(row?.detail.update?.result).toBe("green");
    const dir = join(w.dir, "..", "patches");
    expect(
      readdirSync(dir)
        .map((f) => readFileSync(join(dir, f), "utf8"))
        .join(""),
    ).toContain("+my line");
    const own = /in the patch "([^"]+)"\./.exec(detail(s))?.[1] as string;
    const patch = readFileSync(own, "utf8");
    expect([patch.includes("+my line"), patch.includes("+my readme"), patch.includes("not edited"), patch.includes("mine.txt")]).toEqual([
      true,
      true,
      true,
      false,
    ]);
    // The checks of the update wrote their files again, and the command still brings the other files back.
    expect(read(w, "gen.cfg")).toBe("generated\n");
    expect(await bringBack(detail(s))).toHaveLength(1);
    expect(read(w, "mine.txt")).toBe("mine\n");

    // Undo keeps such an edit too.
    rmSync(join(w.repo, "mine.txt"));
    await write(w, { "gen.cfg": "generated\nafter the update\n" });
    expect(await undo(s)).toBe(200);
    const last = [...detail(s).matchAll(/in the patch "([^"]+)"\./g)].at(-1)?.[1] as string;
    expect(readFileSync(last, "utf8")).toContain("+after the update");
  },
  SLOW,
);

test(
  "a git repository of its own that a check made moves to the patches folder before the update, its Undo, and its abort remove it",
  async () => {
    const s = await builtTask();
    const w = await s.wt();
    // Makes the repository <folder>/nested with one commit, when it is absent.
    const nest = join(s.root, "nest.ts");
    writeFileSync(
      nest,
      `import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = join(process.argv[2], "nested");
if (!existsSync(dir)) {
  mkdirSync(dir);
  writeFileSync(join(dir, "a.txt"), "from the check\\n");
  const id = ["-c", "user.name=Ada", "-c", "user.email=ada@example.invalid"];
  for (const a of [["init", "-q"], ["add", "a.txt"], [...id, "commit", "-q", "-m", "made"]])
    if (Bun.spawnSync(["git", "-C", dir, ...a]).exitCode !== 0) process.exit(1);
}
`,
    );
    const check = join(s.root, "check.ts");
    const run = `if (Bun.spawnSync([process.execPath, ${JSON.stringify(nest)}, "."]).exitCode !== 0) process.exit(1);`;
    writeFileSync(check, `${readFileSync(check, "utf8").replace("process.exit(ok", () => `${run}\nprocess.exit(ok`)}`);
    await remoteCommit(s.r, "main", { "src/first.ts": "export const first = 1;\n" });
    expect((await update(s))?.detail.update?.result).toBe("green");
    expect((await status(w)).map((e) => e.path)).toEqual(["nested/"]);
    // The newest sentence on the folder, which the page shows, and the file in the moved folder.
    const moved = () => {
      const text =
        s
          .steps()
          .findLast((x) => x.kind === "update")
          ?.detail.aside.at(-1) ?? "";
      expect(detail(s)).toContain(text);
      const to = /^The app moved nested\/ to (\S+) in the patches folder, because it is a git repository of its own\.$/.exec(text);
      const dir = join(w.dir, "..", "patches", to?.[1] ?? "none", "nested");
      return [existsSync(join(dir, ".git")), existsSync(join(dir, "a.txt")) && readFileSync(join(dir, "a.txt"), "utf8")];
    };

    await write(w, { "nested/a.txt": "my edit\n" });
    await remoteCommit(s.r, "main", { "src/other.ts": "export const other = 1;\n" });
    expect((await update(s))?.detail.update?.result).toBe("green");
    expect(moved()).toEqual([true, "my edit\n"]);

    // The checks of the update made the folder again.
    await write(w, { "nested/a.txt": "after the update\n" });
    expect(await undo(s)).toBe(200);
    expect(moved()).toEqual([true, "after the update\n"]);

    const resolved = { path: "repo/src/feature.ts", text: "export const feature = 'works';\nexport const base = 'base';\n" };
    const bash = [{ command: "make", run: [[process.execPath, nest, "repo"]] }];
    s.scenario({ "implement:resolve": [{ writes: [resolved], bash }] });
    await remoteCommit(s.r, "main", { "src/feature.ts": "export const feature = 'base';\n" });
    expect((await update(s))?.detail.update?.result).toBe("aborted");
    expect(await status(w)).toEqual([]);
    expect(moved()).toEqual([true, "from the check\n"]);
  },
  SLOW,
);

for (const pushed of [false, true])
  test(
    `the update stops before it replaces a file that git ignores: ${pushed ? "merge" : "rebase"}`,
    async () => {
      const s = await builtTask({ commits: [{ ".gitignore": "*.local\n" }] });
      await remoteCommit(s.r, "main", { "conf/a.txt": "base\n" });
      expect((await update(s))?.detail.update?.result).toBe("green");
      if (pushed) s.db.query("UPDATE task_part SET pushed = head").run();
      const [w, head] = [await s.wt(), s.part().head];
      const ignored = { "a.local": "my a\n", "conf/mine.local": "my conf\n", "dir.local": "my dir\n", "free.local": "my free\n" };
      await write(w, ignored);
      // A new file, a folder of a file, and a folder that becomes a file.
      await remoteCommit(s.r, "main", { "a.local": "base\n", "dir.local/x.txt": "base\n", "conf/a.txt": null, conf: "base\n" });
      expect((await update(s))?.detail.update?.result).toBe("aborted");
      expect(s.blocked()?.text).toBe(
        `The update from main stopped: The main repository has files that no commit holds, and the update would replace them: a.local, conf/mine.local, dir.local. Move them out of the folder ${w.repo}, then try again. The branch is as it was.`,
      );
      expect(await headOf(w)).toBe(head);
      for (const [p, text] of Object.entries(ignored)) expect([p, read(w, p)]).toEqual([p, text]);
      for (const p of ["a.local", "conf/mine.local", "dir.local"]) rmSync(join(w.repo, p));
      expect((await update(s))?.detail.update?.result).toBe("green");
      expect([read(w, "a.local"), read(w, "conf"), read(w, "free.local")]).toEqual(["base\n", "base\n", "my free\n"]);
    },
    SLOW,
  );

test(
  "a merge goes on when an ignored file has the name of a file that only the task branch deleted",
  async () => {
    const s = await builtTask({ commits: [{ ".gitignore": "README.md\n" }] });
    const w = await s.wt();
    await wtGit(w, ["rm", "-q", "README.md"]);
    await git(["-C", w.repo, "-c", "user.name=Ada", "-c", "user.email=ada@example.invalid", "commit", "-q", "-m", "drop"], { env: w.env });
    s.db.query("UPDATE task_part SET head = $h, pushed = $h").run({ h: await headOf(w) });
    await write(w, { "README.md": "my readme\n" });
    await remoteCommit(s.r, "main", { "src/other.ts": "export const other = 1;\n" });
    expect((await update(s))?.detail.update?.result).toBe("green");
    expect(read(w, "README.md")).toBe("my readme\n");
  },
  SLOW,
);

test(
  "the update stops before the reset of a submodule replaces a file that git ignores there",
  async () => {
    const s = await multiTask({});
    const env = s.m.app.env;
    const w = await s.wt();
    const deep = (await s.tree("lib/deep")).wt as Worktree;
    const at = await headOf(deep);
    const exclude = (await wtGit(deep, ["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"])).trim();
    mkdirSync(join(exclude, ".."), { recursive: true });
    writeFileSync(exclude, "*.local\n");
    await write(deep, { "a.local": "my a\n" });
    const next = await remoteCommit({ remote: s.m.deep.remote, env }, "main", { "a.local": "server\n" });
    await remoteCommit({ remote: s.m.lib.remote, env }, "main", { deep: { gitlink: next } });
    expect((await update(s))?.detail.update?.result).toBe("aborted");
    expect(s.blocked()?.text).toContain(
      `lib/deep has files that no commit holds, and the update would replace them: a.local. Move them out of the folder ${deep.repo}, then try again. The branch is as it was.`,
    );
    expect([await headOf(deep), read(deep, "a.local"), await headOf(w)]).toEqual([at, "my a\n", s.part().head]);
  },
  SLOW,
);

test(
  "Undo saves an ignored file that the old head tracks, and --3way brings back an edit of a file that the base changed too",
  async () => {
    const s = await builtTask();
    const w = await s.wt();
    await remoteCommit(s.r, "main", { "README.md": null, ".gitignore": "README.md\n", "src/app.ts": "export const app = 'base';\n" });
    await write(w, { "src/app.ts": "export const app = 'mine';\n" });
    expect((await update(s))?.detail.update?.result).toBe("green");
    expect(detail(s)).toContain(
      "If git refuses a patch, add --3way after apply, and solve each conflict that git marks. Then run git restore --staged . in that folder.",
    );
    expect(await bringBack(detail(s), true)).toHaveLength(1);
    expect(read(w, "src/app.ts")).toContain("'mine'");
    expect(read(w, "src/app.ts")).toContain("'base'");
    await wtGit(w, ["reset", "-q", "--hard"]);

    await write(w, { "README.md": "my ignored readme\n" });
    expect(await undo(s)).toBe(200);
    expect(read(w, "README.md")).not.toContain("my ignored");
    const files = await bringBack(detail(s), true);
    expect(files).toHaveLength(2);
    expect(read(w, "README.md")).toContain("my ignored readme");
  },
  SLOW,
);

test(
  "a rebase stops before it replays a commit that adds a file with the name of an ignored file, also when a later commit removes it",
  async () => {
    const s = await builtTask({ commits: [{ "tool.cfg": "one\n" }, { "tool.cfg": null, ".gitignore": "*.cfg\n" }] });
    const [w, head] = [await s.wt(), s.part().head];
    await write(w, { "tool.cfg": "mine\n" });
    await remoteCommit(s.r, "main", { "src/other.ts": "export const other = 1;\n" });
    expect((await update(s))?.detail.update?.result).toBe("aborted");
    expect(s.blocked()?.text).toBe(
      `The update from main stopped: The main repository has files that git does not track, and the update would replace them: tool.cfg. Move them out of the folder ${w.repo}, then try again. The branch is as it was.`,
    );
    expect([await headOf(w), read(w, "tool.cfg")]).toEqual([head, "mine\n"]);
    rmSync(join(w.repo, "tool.cfg"));
    expect((await update(s))?.detail.update?.result).toBe("green");
  },
  SLOW,
);

test(
  "a rebase stops before it goes on when an ignored file came into its way while Claude resolved a conflict",
  async () => {
    const resolved = { path: "repo/src/feature.ts", text: "export const feature = 'works';\nexport const base = 'base';\n" };
    const late = { path: "repo/tool.cfg", text: "mine\n" };
    const s = await builtTask({
      commits: [{ "tool.cfg": "one\n" }, { "tool.cfg": null }],
      seq: { "implement:resolve": [{ writes: [resolved, late] }] },
    });
    const w = await s.wt();
    await remoteCommit(s.r, "main", { "src/feature.ts": "export const feature = 'base';\n", ".gitignore": "*.cfg\n" });
    expect((await update(s))?.detail.update?.result).toBe("aborted");
    expect(s.blocked()?.text).toContain("tool.cfg");
    const saved = read(w, "tool.cfg") ?? [...detail(s).matchAll(COMMAND)].map((m) => readFileSync(m[2] as string, "utf8")).join("");
    expect(saved).toContain("mine");
  },
  SLOW,
);

test(
  "Undo saves a file of the user that the setup found in the folder",
  async () => {
    const s = await builtTask();
    const w = await s.wt();
    const list = JSON.parse((s.db.query("SELECT commands_json AS c FROM repo_task_settings").get() as { c: string }).c) as {
      argv: string[];
    }[];
    const setup = { id: "s", name: "setup", kind: "setup", argv: ["git", "--version"], timeoutSec: 60 };
    s.db.query("UPDATE task SET commands_json = $c WHERE id = $id").run({ id: s.task, c: JSON.stringify([setup, ...list]) });
    await write(w, { "mine.txt": "mine\n" });
    await click(s, "Run setup again");
    expect(read(w, "mine.txt")).toBe("mine\n");
    await remoteCommit(s.r, "main", { "src/other.ts": "export const other = 1;\n" });
    expect((await update(s))?.detail.update?.result).toBe("green");
    // The mark of the setup names the file, so it goes into the patch of the setup files.
    const saved = () => [...detail(s).matchAll(/"([^"]+\.patch)"/g)].map((m) => readFileSync(m[1] as string, "utf8")).join("");
    expect(saved()).toContain("+mine\n");
    await write(w, { "mine.txt": "mine 2\n" });
    await click(s, "Run setup again");
    expect(await undo(s)).toBe(200);
    expect(saved()).toContain("+mine 2\n");
  },
  SLOW,
);

test(
  "Stop of Tell Claude saves the user's edit of a file that a check wrote",
  async () => {
    const s = await builtTask();
    const w = await s.wt();
    await checksThatWrite(s, { "gen.cfg": "generated\n", "same.cfg": "not edited\n" });
    await write(w, { "gen.cfg": "generated\nmy line\n" });
    s.scenario({ "implement:instruct": [{ hang: true, writes: [{ path: "repo/new.ts", text: "export {};\n" }] }] });
    expect(s.loop.instruct(s.db, s.task, { version: s.t().version, text: "Add a file." }).status).toBe(202);
    await until(() => existsSync(join(w.repo, "new.ts")));
    expect(s.loop.stop(s.db, s.task, { version: s.t().version }).status).toBe(200);
    await s.loop.idle(s.task);
    const dir = join(w.dir, "..", "patches");
    const all = (existsSync(dir) ? readdirSync(dir) : []).map((f) => readFileSync(join(dir, f), "utf8")).join("");
    expect(`${read(w, "gen.cfg")}${all}`).toContain("my line");
    expect(all).toContain("not edited");
    expect(detail(s)).toContain("The app saved the files that changed while the setup or the checks ran in the patch");
  },
  SLOW,
);

test(
  "Stop with only a large file: the page names its folder, and the Log does not say that the copy failed",
  async () => {
    const s = await builtTask();
    const w = await s.wt();
    s.scenario({ "implement:instruct": [{ hang: true }] });
    expect(s.loop.instruct(s.db, s.task, { version: s.t().version, text: "Add a file." }).status).toBe(202);
    await until(() => readRecords<{ childPid?: number }>(join(s.root, "calls.jsonl")).some((x) => x.childPid));
    writeFileSync(join(w.repo, "capture.bin"), Buffer.alloc(51 * 2 ** 20));
    expect(s.loop.stop(s.db, s.task, { version: s.t().version }).status).toBe(200);
    await s.loop.idle(s.task);
    const [files] = readdirSync(join(w.dir, "..", "patches"));
    expect(files).toEndWith(".files");
    expect(detail(s)).toContain(`The app moved capture.bin to the folder "${join(w.dir, "..", "patches", files as string)}"`);
    const patch = s.steps().find((x) => x.detail.patch)?.detail.patch as string;
    expect(patchText(patch, false).lead).toBe("No patch holds the changes of this step.");
  },
  SLOW,
);

test(
  "Update and Undo with a link in the place of a tracked folder change no file in its target, also with equal files",
  async () => {
    const s = await builtTask();
    const w = await s.wt();
    const own = join(w.dir, "..", "own");
    const files = Object.fromEntries(readdirSync(join(w.repo, "src")).map((f) => [f, read(w, `src/${f}`) as string]));
    const link = () => {
      rmSync(join(w.repo, "src"), { recursive: true });
      symlinkSync(own, join(w.repo, "src"), "junction");
    };
    const same = () => expect(Object.fromEntries(readdirSync(own).map((f) => [f, readFileSync(join(own, f), "utf8")]))).toEqual(files);
    mkdirSync(own);
    for (const [f, text] of Object.entries(files)) writeFileSync(join(own, f), text);
    link();
    await remoteCommit(s.r, "main", { "src/app.ts": "// base\n", "src/base.ts": "export {};\n" });
    expect((await update(s))?.detail.update?.result).toBe("green");
    same();
    expect(read(w, "src/base.ts")).toBe("export {};\n");
    expect(detail(s)).toContain(`The app removed the link src from the folder "${w.repo}"`);
    link();
    expect(await undo(s)).toBe(200);
    same();
    expect(read(w, "src/base.ts")).toBe(null);
    expect(read(w, "src/app.ts")).toBe(files["app.ts"] as string);
  },
  SLOW,
);

test(
  "work in a submodule only: the page names its patch and no empty one",
  async () => {
    const s = await multiTask({});
    const w = await s.wt();
    await write(w, { "lib/mine.txt": "mine\n" });
    await remoteCommit({ remote: s.m.app.remote, env: s.m.app.env }, "main", { "src/other.ts": "export const other = 1;\n" });
    expect((await update(s))?.detail.update?.result).toBe("green");
    const files = await bringBack(detail(s));
    expect(files.map((f) => readFileSync(f, "utf8").includes("mine.txt"))).toEqual([true]);
    expect(readdirSync(join(w.dir, "..", "patches"))).toHaveLength(1);
    expect(read(w, "lib/mine.txt")).toBe("mine\n");
  },
  SLOW,
);

test(
  "Start this part again saves the work of the user and the files of the checks",
  async () => {
    const s = await builtTask();
    const w = await s.wt();
    await checksThatWrite(s, { "gen.cfg": "written while the check ran\n" });
    await write(w, { "README.md": "by hand\n", "mine.txt": "mine\n" });
    const r = await s.loop.restart(s.db, s.task, s.part().id, { version: s.t().version });
    expect(r.status).toBe(200);
    await s.loop.idle(s.task);
    const dir = join(w.dir, "..", "patches");
    const all = readdirSync(dir)
      .map((f) => readFileSync(join(dir, f), "utf8"))
      .join("");
    for (const text of ["+by hand", "+mine", "+written while the check ran"]) expect(all).toContain(text);
  },
  SLOW,
);

test(
  "the base removes a submodule: the work in it is in a patch, and its ignored file stays",
  async () => {
    const s = await multiTask({});
    const env = s.m.app.env;
    const deep = (await s.tree("lib/deep")).wt as Worktree;
    const exclude = (await wtGit(deep, ["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"])).trim();
    mkdirSync(join(exclude, ".."), { recursive: true });
    writeFileSync(exclude, "*.local\n");
    await write(deep, { "a.local": "my a\n", "mine.txt": "mine\n" });
    await remoteCommit({ remote: s.m.lib.remote, env }, "main", { deep: null });
    expect((await update(s))?.detail.update?.result).toBe("green");
    expect(await gitlinkAt((await s.tree("lib")).wt as Worktree, "HEAD", "deep")).toBe(null);
    expect([read(deep, "mine.txt"), read(deep, "a.local")]).toEqual([null, "my a\n"]);
    expect(await bringBack(detail(s))).toHaveLength(1);
    expect(read(deep, "mine.txt")).toBe("mine\n");
  },
  SLOW,
);

test.if(process.platform === "win32")(
  "the update stops before it replaces an ignored file whose name differs only in letter case",
  async () => {
    const s = await builtTask({ commits: [{ ".gitignore": "*.local\n" }] });
    const w = await s.wt();
    await write(w, { "Notes.local": "mine\n" });
    await remoteCommit(s.r, "main", { "notes.local": "base\n" });
    expect((await update(s))?.detail.update?.result).toBe("aborted");
    expect(read(w, "Notes.local")).toBe("mine\n");
  },
  SLOW,
);

for (const holds of [true, false])
  test(
    `a reset to a commit without a submodule ${holds ? "moves the folder with an ignored file aside" : "removes a folder that holds nothing"}`,
    async () => {
      const s = await multiTask({});
      const lib = (await s.tree("lib")).wt as Worktree;
      const deep = (await s.tree("lib/deep")).wt as Worktree;
      const at = await headOf(lib);
      if (holds) {
        const exclude = (await wtGit(deep, ["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"])).trim();
        mkdirSync(join(exclude, ".."), { recursive: true });
        writeFileSync(exclude, "*.local\n");
        await write(deep, { "a.local": "my a\n" });
      }
      const extra = {
        GIT_INDEX_FILE: join(s.root, "own.index"),
        ...{
          GIT_AUTHOR_NAME: "Ada",
          GIT_AUTHOR_EMAIL: "a@example.invalid",
          GIT_COMMITTER_NAME: "Ada",
          GIT_COMMITTER_EMAIL: "a@example.invalid",
        },
      };
      await wtGit(lib, ["read-tree", at], { extra });
      await wtGit(lib, ["update-index", "--force-remove", "deep"], { extra });
      const tree = (await wtGit(lib, ["write-tree"], { extra })).trim();
      const next = (await wtGit(lib, ["commit-tree", tree, "-p", at, "-m", "drop deep"], { extra })).trim();
      const said: string[] = [];
      await resetWorktree(lib, next, [], (n) => said.push(n));
      expect(existsSync(deep.repo)).toBe(false);
      expect(await status(lib)).toEqual([]);
      const to = /^The app moved deep to (\S+) in the patches folder, because it has files that no commit holds\.$/.exec(said.join())?.[1];
      if (!holds) expect(said).toEqual([]);
      else expect(readFileSync(join(lib.dir, "..", "patches", to ?? "none", "deep", "a.local"), "utf8")).toBe("my a\n");
    },
    SLOW,
  );

// The text of a stopped update names only buttons that the page has in that state, and they bring the next update to its end.
for (const [state, kind, next, clicks] of [
  [
    "implementing",
    "test",
    'Click "Stop" in More, then "Continue", then "Run the checks again" in More.',
    ["Stop", "Continue", "Run the checks again"],
  ],
  ["ready", "test", 'Click "Leave it" in More, then "Run the checks again" in More.', ["Leave it", "Run the checks again"]],
  [
    "implementing",
    "setup",
    'Click "Stop" in More, then "Continue", then "Run setup again" in More.',
    ["Stop", "Continue", "Run setup again"],
  ],
  [
    "ready",
    null,
    'Click "Leave it" in More, then add a check command with "Commands of this task" in More, then click "Run the checks again" in More.',
    ["Leave it", "Commands of this task", "Run the checks again"],
  ],
] as const)
  test(
    `a stopped update names the buttons that the page has: ${state}, ${kind ?? "no"} command`,
    async () => {
      const s = await multiTask({ other: "late" });
      const commands = [{ id: "c", name: "c", kind: kind ?? "test", argv: [process.execPath, join(s.root, "check.ts")], timeoutSec: 60 }];
      const list = JSON.stringify(kind ? commands : []);
      s.db.query("UPDATE task SET state = $state, commands_json = $list").run({ state, list });
      insertStep(s.db, { task: s.task, part: s.part().id, kind: "check", item: "checks", state: "ok" });
      const other = (await s.tree("other")).wt as Worktree;
      await write(other, { "other.c": "int other = 9;\n" });
      const head = await commitStep(other, "by hand", WHO, ["other.c"]);
      await remoteCommit(s.m.app, "main", { "README.md": "new readme\n" });
      expect((await update(s))?.state).toBe("failed");
      expect(page(s).status).toBe(
        `The update from main stopped: other has a commit that the task does not have yet. ${next} Then update again. The branch is as it was.`,
      );
      for (const label of clicks)
        if (label === "Commands of this task") {
          expect(page(s).more.map((a) => a.label)).toContain(label);
          const r = s.loop.saveCommands(s.db, s.task, { version: s.t().version, commands: commands as never, defaults: false });
          expect(r.status).toBe(200);
        } else await click(s, label);
      expect([(await update(s))?.detail.update?.result, s.t().state, s.blocked()]).toEqual(["green", state, null]);
      expect(await headOf(other)).toBe(head as string);
    },
    SLOW,
  );

// The files of the user beside repo/, and links and a .git that the user made (AC-PRG141 to AC-PRG145).
const gitAt = (dir: string, ...args: string[]) => {
  const p = Bun.spawnSync(
    ["git", "-C", dir, "-c", "core.autocrlf=false", "-c", "user.name=Ada", "-c", "user.email=ada@example.invalid", ...args],
    { timeout: 30_000 },
  );
  expect([args[0], p.exitCode, p.stderr.toString()]).toEqual([args[0], 0, ""]);
  return p.stdout.toString().trim();
};
const patchesOf = (w: Worktree) => join(w.dir, "..", "patches");

test(
  "AC-PRG141: files and a copy of the folder beside repo/ move to the patches folder in one piece, and the page names the place and not Claude as the one who made them",
  async () => {
    const s = await builtTask({ seq: { "implement:instruct": [{ writes: [{ path: "repo/new.ts", text: "export {};\n" }] }] } });
    const w = await s.wt();
    writeFileSync(join(w.dir, "notes.txt"), "my notes\n");
    const copy = join(w.dir, "repo - Copy", "node_modules", "pkg");
    mkdirSync(copy, { recursive: true });
    for (const n of ["a", "b", "c"]) writeFileSync(join(copy, `${n}.js`), `${n}\n`);
    // An empty folder is no file of anyone.
    mkdirSync(join(w.dir, "empty", "sub"), { recursive: true });
    s.loop.instruct(s.db, s.task, { version: s.t().version, text: "Add a file." });
    await s.loop.idle(s.task);
    const step = s.steps().at(-1);
    const files = join(patchesOf(w), `${step?.id}.files`);
    expect(s.blocked()).toMatchObject({
      kind: "denied_path",
      cause: "path",
      text: "Needs you: Claude or you changed ../notes.txt, ../repo - Copy/, outside the folder repo. The app moved them to the patches folder and kept the other work.",
    });
    // A copy of a large repository gives one problem.
    expect(step?.detail.deniedPaths).toEqual(["../notes.txt", "../repo - Copy/"]);
    expect(detail(s)).toContain(`The app moved notes.txt, repo - Copy/ from the folder "${w.dir}" to the folder "${files}".`);
    expect(readFileSync(join(files, "notes.txt"), "utf8")).toBe("my notes\n");
    expect(readdirSync(join(files, "repo - Copy", "node_modules", "pkg")).sort()).toEqual(["a.js", "b.js", "c.js"]);
    expect([existsSync(join(w.dir, "notes.txt")), existsSync(join(w.dir, "repo - Copy")), existsSync(join(w.dir, "empty"))]).toEqual([
      false,
      false,
      true,
    ]);
    expect(read(w, "new.ts")).toBe("export {};\n");

    // The full reset: a problem that the first check did not list, and a second file of the user with the same name.
    const o = { allow: [], context: new Map<string, string>(), skip: ["context"] };
    writeFileSync(join(w.dir, "notes.txt"), "more notes\n");
    const check = await pathCheck(w, o);
    expect(check.outside).toEqual(["notes.txt"]);
    writeFileSync(join(w.dir, "other.txt"), "other\n");
    const u = await undoStep(w, await headOf(w), check, join(patchesOf(w), "90.patch"), o);
    expect([u.full, existsSync(join(w.dir, "other.txt")), await status(w)]).toEqual([true, false, []]);
    expect(readFileSync(join(patchesOf(w), "90.files", "notes.txt"), "utf8")).toBe("more notes\n");
    expect(readFileSync(join(patchesOf(w), "90.1.files", "other.txt"), "utf8")).toBe("other\n");
    expect(u.moved?.filter((n) => n.startsWith("The app moved "))).toHaveLength(2);

    // A move that fails deletes nothing, beside repo/ and in it.
    writeFileSync(join(w.dir, "notes.txt"), "kept\n");
    await write(w, { "src/mine.ts": "mine\n", "AGENTS.md": "late\n" });
    const bad = await pathCheck(w, o);
    writeFileSync(join(w.dir, "blocked"), "");
    await expect(saveOutside(w, join(w.dir, "blocked", "91.patch"), ["notes.txt"], () => {})).rejects.toThrow("The app could not move ");
    const err = (await undoStep(w, await headOf(w), bad, join(w.dir, "blocked", "91.patch"), o).catch((e) => e)) as Error;
    expect(err).toBeInstanceOf(Error);
    expect([readFileSync(join(w.dir, "notes.txt"), "utf8"), read(w, "src/mine.ts"), read(w, "AGENTS.md")]).toEqual([
      "kept\n",
      "mine\n",
      "late\n",
    ]);
  },
  SLOW,
);

test(
  "AC-PRG143: a link in the place of the parent folder of a submodule without access goes, and the clone in its target stays as it is",
  async () => {
    const multi = { extraLinks: { "ext/foo": "2".repeat(40) }, extraModules: { "ext/foo": "https://git.example.invalid/ext/foo.git" } };
    const s = await multiTask({ multi });
    const w = await s.wt();
    const own = join(s.root, "own-clone", "ext");
    mkdirSync(join(own, "foo"), { recursive: true });
    gitAt(join(own, "foo"), "init", "-q");
    writeFileSync(join(own, "foo", "foo.c"), "committed\n");
    gitAt(join(own, "foo"), "add", "-A");
    gitAt(join(own, "foo"), "commit", "-qm", "not pushed");
    writeFileSync(join(own, "foo", "foo.c"), "my work\n");
    const link = () => {
      rmSync(join(w.repo, "ext"), { recursive: true });
      symlinkSync(own, join(w.repo, "ext"), "junction");
    };
    const stays = async (text: string) => {
      expect([readFileSync(join(own, "foo", "foo.c"), "utf8"), existsSync(join(own, "foo", ".git", "HEAD"))]).toEqual(["my work\n", true]);
      expect(text).toContain("The app removed the link ext from the folder ");
      expect(text).toContain(`It points to "${own}`);
      expect([readdirSync(join(w.repo, "ext", "foo")), await status(w)]).toEqual([[], []]);
    };
    await remoteCommit({ remote: s.m.app.remote, env: s.m.app.env }, "main", { "src/other.ts": "export const other = 1;\n" });
    link();
    expect((await update(s))?.detail.update?.result).toBe("green");
    await stays(detail(s));
    // The link came during a run of Claude.
    const trees = await s.trees();
    link();
    const tc = await treeCheck(trees, { allow: [] });
    const u = await undoTrees(trees, tc, await headOf(w), join(patchesOf(w), "92.patch"), { allow: [] });
    expect(tc.locked?.path).toBe("ext/foo");
    await stays(u.moved?.join(" ") ?? "");
  },
  SLOW,
);

test(
  "AC-PRG144: a .git folder of the user in the place of the git link moves to the patches folder with its commits, before an update and after a run",
  async () => {
    const s = await builtTask();
    const w = await s.wt();
    const link = join(w.repo, ".git");
    const own = () => {
      rmSync(link);
      gitAt(w.repo, "init", "-q");
      writeFileSync(join(w.repo, "README.md"), "mine 1\n");
      gitAt(w.repo, "add", "README.md");
      gitAt(w.repo, "commit", "-qm", "mine 1");
      return gitAt(w.repo, "rev-parse", "HEAD");
    };
    const has = (text: string, commit: string) => {
      const at = /The app moved the \.git folder of "[^"]+" to "([^"]+)"/.exec(text)?.[1] as string;
      expect(gitAt(at, "cat-file", "-t", commit)).toBe("commit");
      return at;
    };
    const one = own();
    await remoteCommit(s.r, "main", { "src/other.ts": "export const other = 1;\n" });
    expect((await update(s))?.detail.update?.result).toBe("green");
    const first = has(detail(s), one);
    const snap = await snapGit([w]);
    const two = own();
    const said: string[] = [];
    expect(await checkGit(snap, undefined, (n) => said.push(n))).toEqual(["repo/.git"]);
    expect(has(said.join(" "), two)).not.toBe(first);
    expect(read(w, "README.md")).toBe("mine 1\n");
  },
  SLOW,
);

test(
  "AC-PRG145: the undo of a link in the place of a tracked folder brings back all files of that folder, so no commit deletes them",
  async () => {
    const s = await builtTask();
    const w = await s.wt();
    const own = join(s.root, "own-src");
    const names = readdirSync(join(w.repo, "src"));
    expect(names.length).toBeGreaterThan(1);
    renameSync(join(w.repo, "src"), own);
    symlinkSync(own, join(w.repo, "src"), "junction");
    writeFileSync(join(own, "app.ts"), "my edit\n");
    await write(w, { "kept.ts": "export {};\n" });
    const check = await pathCheck(w, { allow: [] });
    expect(check.problems.map((p) => p.path)).toEqual(["src"]);
    const u = await undoStep(w, await headOf(w), check, join(patchesOf(w), "93.patch"), { allow: [] });
    expect(u.full).toBe(false);
    expect(await status(w)).toEqual([{ xy: "??", path: "kept.ts" }]);
    expect(readdirSync(join(w.repo, "src"))).toEqual(names);
    expect(readFileSync(join(own, "app.ts"), "utf8")).toBe("my edit\n");
    expect(u.moved?.join(" ")).toContain("The app removed the link src from the folder ");
  },
  SLOW,
);
