// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The helpers of get-commits.test.ts and get-commits-repos.test.ts: a task branch that is on the server, and the click "Get their commits".
import { git } from "../../src/server/review/git";
import { cachePath, gitSetup, longPath } from "../../src/server/review/workspace";
import { taskDto } from "../../src/server/tasks/tasks";
import { headOf, type Worktree, wtGit } from "../../src/server/tasks/worktree";
import { BRANCH, builtTask, KEY, multiTask, WHO, write } from "./update-fixture";

type S = Awaited<ReturnType<typeof builtTask>>;
type M = Awaited<ReturnType<typeof multiTask>>;
type Any = Pick<S, "loop" | "db" | "task" | "part" | "t">;
type Remote = { remote: string; env: Record<string, string> };

export const NOTHING = "The server has no commit of this branch that the task can get";
export const land = (dataDir: string, r: Remote, repo: string, commit: string) =>
  git(
    [
      `--git-dir=${cachePath(longPath(dataDir), { project: "PROJ", repo, id: 1 })}`,
      "push",
      "-q",
      r.remote,
      `+${commit}:refs/heads/${BRANCH}`,
    ],
    { env: gitSetup(longPath(dataDir)).env },
  );
// The branch of the part is on the server at its head.
export async function pushedTask(o: Parameters<typeof builtTask>[0] = {}) {
  const s = await builtTask(o);
  await land(s.dataDir, s.r, "repo", s.part().head);
  s.db.query("UPDATE task_part SET pushed = head").run();
  return s;
}
export async function pushedMulti(o: Parameters<typeof multiTask>[0] = {}) {
  const s = await multiTask(o);
  await land(s.dataDir, s.m.lib, "lib", lib(s).head);
  await land(s.dataDir, s.m.app, "app", s.part().head);
  s.db.query("UPDATE task_pr SET pushed = head").run();
  s.db.query("UPDATE task_part SET pushed = head").run();
  return s;
}
export const lib = (s: M) =>
  s.db.query("SELECT p.* FROM task_pr p JOIN task_repo r ON r.id = p.task_repo WHERE r.path = 'lib'").get() as {
    head: string;
    pushed: string;
    base_commit: string;
    pointer_state: string | null;
  };
export const libTree = async (s: M) => (await s.tree("lib")).wt as Worktree;
export const version = (s: Pick<S, "t">) => ({ version: s.t().version });
export const get = async (s: Any) => {
  const r = await s.loop.update(s.db, s.task, s.part().id, version(s), "branch");
  await s.loop.idle(s.task);
  return "error" in r ? [r.status, r.error] : [r.status];
};
export const offers = (s: Pick<S, "db" | "t">) => taskDto(s.db, s.t()).bases.map((b) => b.theirs?.count ?? 0);
export const updates = (s: Pick<S, "steps">) => s.steps().filter((x) => x.kind === "update");
export const kinds = (s: Pick<S, "steps">) => s.steps().map((x) => `${x.kind}:${x.state}`);
export const refused = (why: string) => `The app did not get the commits of ${BRANCH}: ${why}. The branch is as it was.`;
// The same line of src/feature.ts on both sides, and a result with the intent of both.
export const MINE = { "src/feature.ts": "export const feature = 'works for me';\n" };
export const THEIRS = { "src/feature.ts": "export const feature = 'their feature';\n" };
export const BOTH = { path: "repo/src/feature.ts", text: "export const feature = 'works for me';\nexport const more = 'their feature';\n" };
export const byHand = (repo: string, commit: string) =>
  `To merge by hand, run git merge ${commit.slice(0, 12)} in the folder ${repo}, solve the conflicts, and commit. Then click "Stop" in More, then "Continue", then "Run the checks again" in More`;
export const commitHand = async (w: Worktree, files: Record<string, string | null>, message = "by hand") => {
  await write(w, files);
  await wtGit(w, ["add", "-A"]);
  await wtGit(w, ["-c", `user.name=${WHO.name}`, "-c", `user.email=${WHO.email}`, "commit", "-q", "-m", message]);
  return headOf(w);
};
export const commitMine = async (s: S, files: Record<string, string | null>) => {
  const head = await commitHand(await s.wt(), files, `${KEY}: mine`);
  s.db.query("UPDATE task_part SET head = $head").run({ head });
  return head;
};
export const spyGit = () => {
  const spawn = Bun.spawn;
  const calls: string[][] = [];
  (Bun as { spawn: unknown }).spawn = ((cmd: unknown, o: unknown) => {
    if (Array.isArray(cmd) && cmd[0] === "git") calls.push(cmd.map(String));
    return (spawn as (a: unknown, b: unknown) => unknown)(cmd, o);
  }) as unknown;
  return { calls, restore: () => ((Bun as { spawn: unknown }).spawn = spawn) };
};
