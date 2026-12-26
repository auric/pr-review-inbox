// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 6.18.4, Copy: the files of the user that "Update from <base>" and its Undo move or would replace.
// Temp bare remotes, the fake CLI, and a bun script as the test command. The update pushes nothing.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../../src/server/review/git";
import { taskDto } from "../../src/server/tasks/tasks";
import { status, type Worktree, wtGit } from "../../src/server/tasks/worktree";
import { shownView } from "../../src/web/tasks/model";
import { builtTask, cleanup, headOf, multiTask, remoteCommit, SLOW, write } from "./update-fixture";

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
const detail = (s: S) =>
  shownView(taskDto(s.db, s.t()), s.part().id, { runner: "Claude", forge: "Bitbucket", tracker: "Jira", now: 1 }).view.detail ?? "";
const read = (w: Worktree, p: string) => (existsSync(join(w.repo, p)) ? readFileSync(join(w.repo, p), "utf8") : null);
// Runs the command of the page as a user whose git changes line ends. Returns the patch files of the sentences.
const COMMAND = /git -C "([^"]+)" -c core\.autocrlf=false apply --whitespace=nowarn "([^"]+)" brings them back\./g;
async function bringBack(text: string) {
  const files: string[] = [];
  for (const [, repo, patch] of text.matchAll(COMMAND) as Iterable<[string, string, string]>) {
    const user = { ...process.env, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.autocrlf", GIT_CONFIG_VALUE_0: "true" };
    const args = ["git", "-C", repo, "-c", "core.autocrlf=false", "apply", "--whitespace=nowarn", patch];
    const p = Bun.spawnSync(args, { env: user, timeout: 30_000 });
    expect(p.stderr.toString()).toBe("");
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
  "a file of a check that the user edited goes into a patch of its own, and a file that the check wrote does not",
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
      false,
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
