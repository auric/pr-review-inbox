// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md sections 6.18.3 to 6.18.5 (WP-TU1, AC-B58 to AC-B65): "Update from <base>" of a built small task part.
// Temp bare remotes, the fake CLI, and a bun script as the test command. The update pushes nothing.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createApp } from "../../src/server/app";
import { git } from "../../src/server/review/git";
import { cachePath, gitSetup, longPath } from "../../src/server/review/workspace";
import { endStep, insertStep } from "../../src/server/tasks/implement";
import { pushTaskBranch } from "../../src/server/tasks/push";
import { recoverTasks, taskDto, UPDATE_RESTART } from "../../src/server/tasks/tasks";
import { fetchBase, inMerge, inRebase, markerLeft } from "../../src/server/tasks/update";
import {
  commitStep,
  gitlinkAt,
  readSetupMark,
  setupHash,
  status,
  type Worktree,
  writeMadeMark,
  writeSetupMark,
  wtGit,
} from "../../src/server/tasks/worktree";
import { MERGE_CONFLICTED, RESOLVE_STOPS } from "../../src/shared/task";
import { readRecords } from "../support/fake-claude";
import {
  BRANCH,
  builtTask,
  CLEAN,
  cleanup,
  headOf,
  implement,
  KEY,
  multiTask,
  remoteCommit,
  SLOW,
  until,
  WHO,
  write,
} from "./update-fixture";

for (const m of ["tasks/loop", "tasks/update", "tasks/tasks", "tasks/implement"])
  console.log(`update.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

const RESOLVED = { path: "repo/src/feature.ts", text: "export const feature = 'works';\nexport const base = 'base';\n" };
const BASE_FEATURE = { "src/feature.ts": "export const feature = 'base';\n" };

type S = Awaited<ReturnType<typeof builtTask>>;
const update = async (s: Pick<S, "loop" | "db" | "task" | "part" | "t">) => {
  const r = await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version });
  await s.loop.idle(s.task);
  return r;
};
// part-session.md section 9.3.3: the sends of the phase helper from index from on, as "<event>><to>".
const order = (s: Pick<S, "phases">, from = 0) => s.phases.slice(from).map((p) => `${p.event}>${p.to}`);
const UPDATED = ["UPDATE>updating", "CLEAN>checking"];
const RESOLVED_ONCE = ["UPDATE>updating", "CONFLICT>resolving", "RUN_DONE>updating", "CLEAN>checking"];
const parents = async (s: Pick<S, "log">) => (await s.log()).map((l) => l.split("|")[1]?.split(" ").length);
const spyGit = () => {
  const spawn = Bun.spawn;
  const calls: string[][] = [];
  (Bun as { spawn: unknown }).spawn = ((cmd: unknown, o: unknown) => {
    if (Array.isArray(cmd) && cmd[0] === "git") calls.push(cmd.map(String));
    return (spawn as (a: unknown, b: unknown) => unknown)(cmd, o);
  }) as unknown;
  return { calls, restore: () => ((Bun as { spawn: unknown }).spawn = spawn) };
};
const pushArgs = (s: S, commit: string, lease: string | null) => {
  const dataDir = longPath(s.dataDir);
  return {
    cache: cachePath(dataDir, { project: "PROJ", repo: "repo", id: s.task }),
    emptyGlobal: gitSetup(dataDir).empty,
    url: s.r.remote,
    config: [] as [string, string][],
    commit,
    branch: BRANCH,
    lease,
    task: { key: KEY, prefix: "feature/", branches: [BRANCH], target: s.t().target_branch },
  };
};

describe("Update from the base branch (spec.md section 6.18.3)", () => {
  test(
    "fix-setup-checks.md section 4.2: the reset at the update start drops a setup mark with changed paths, so setup runs before the checks",
    async () => {
      const s = await builtTask();
      const script = join(s.root, "setup.ts");
      const lines = [
        'import { appendFileSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        'appendFileSync(join(import.meta.dir, "setups.log"), "run\\n");',
        'writeFileSync("README.md", "configured\\n");',
      ];
      writeFileSync(script, `${lines.join("\n")}\n`);
      const configure = { id: "s", name: "configure", kind: "setup", argv: [process.execPath, script], timeoutSec: 60 };
      const commands = [
        configure,
        { id: "t", name: "test", kind: "test", argv: [process.execPath, join(s.root, "check.ts")], timeoutSec: 60 },
      ];
      s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({ c: JSON.stringify(commands) });
      // The state after a green setup that rewrote the tracked README.md: the file, the mark, and the setup row with made.
      const w = await s.wt();
      await write(w, { "README.md": "configured\n" });
      writeSetupMark(w, { hash: setupHash([configure]), files: [], changed: ["README.md"] });
      const row = insertStep(s.db, { task: s.task, part: s.part().id, kind: "check", item: "setup", state: "running" });
      endStep(s.db, row, "ok", { made: ["README.md"] });
      await remoteCommit(s.r, "main", { "src/other.ts": "export const other = 1;\n" });
      const from = s.phases.length;
      expect((await update(s)).status).toBe(202);
      expect(s.flow()).toEqual(["check:setup:ok", "update:U1:ok", "check:setup:ok", "check:U1:ok"]);
      expect(order(s, from)).toEqual([...UPDATED, "CHECKS_GREEN>idle"]);
      expect(readFileSync(join(s.root, "setups.log"), "utf8").split("\n").filter(Boolean)).toHaveLength(1);
      expect(readSetupMark(w)?.changed).toEqual(["README.md"]);
      expect(readFileSync(join(w.repo, "README.md"), "utf8")).toBe("configured\n");
      expect(s.blocked()).toBeNull();
    },
    SLOW,
  );

  test(
    "fix-setup-checks.md section 4.2: the reset at the update start removes a venv that the mark does not name, so setup runs before the checks",
    async () => {
      const s = await builtTask();
      const script = join(s.root, "setup.ts");
      writeFileSync(
        script,
        'import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";\nimport { join } from "node:path";\nappendFileSync(join(import.meta.dir, "setups.log"), "run\\n");\nmkdirSync(".venv", { recursive: true });\nwriteFileSync(".venv/tool.txt", "made by setup\\n");\n',
      );
      const check = join(s.root, "venv-check.ts");
      writeFileSync(check, 'import { existsSync } from "node:fs";\nprocess.exit(existsSync(".venv/tool.txt") ? 0 : 1);\n');
      const venv = { id: "s", name: "venv", kind: "setup", argv: [process.execPath, script], timeoutSec: 60 };
      const commands = [venv, { id: "t", name: "test", kind: "test", argv: [process.execPath, check], timeoutSec: 60 }];
      s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({ c: JSON.stringify(commands) });
      // The user's mark: a setup run again lost the venv of an earlier run, so the list is empty and not complete.
      const w = await s.wt();
      await write(w, { ".venv/tool.txt": "made by setup\n" });
      writeSetupMark(w, { hash: setupHash([venv]), files: [], changed: [] });
      await remoteCommit(s.r, "main", { "src/other.ts": "export const other = 1;\n" });
      expect((await update(s)).status).toBe(202);
      expect(s.flow()).toEqual(["update:U1:ok", "check:setup:ok", "check:U1:ok"]);
      expect(readFileSync(join(s.root, "setups.log"), "utf8").split("\n").filter(Boolean)).toHaveLength(1);
      expect(readSetupMark(w)).toMatchObject({ files: [".venv/tool.txt"], complete: true });
      expect(s.blocked()).toBeNull();
    },
    SLOW,
  );

  // The user's stop: the mark has an empty list that is not complete, and the venv is gone. The setup copies bun to TOOL, a path that
  // git does not ignore, and the check runs check.ts with TOOL. No Claude run starts on these stops.
  const TOOL = process.platform === "win32" ? ".venv/bin/tool.exe" : ".venv/bin/tool";
  const venvStop = async () => {
    const s = await builtTask();
    const script = join(s.root, "setup.ts");
    writeFileSync(
      script,
      `import { appendFileSync, copyFileSync, mkdirSync } from "node:fs";\nimport { join } from "node:path";\nappendFileSync(join(import.meta.dir, "setups.log"), "run\\n");\nmkdirSync(".venv/bin", { recursive: true });\ncopyFileSync(process.execPath, ${JSON.stringify(TOOL)});\n`,
    );
    const venv = { id: "s", name: "venv", kind: "setup", argv: [process.execPath, script], timeoutSec: 60 };
    const commands = [venv, { id: "t", name: "test", kind: "test", argv: [TOOL, join(s.root, "check.ts")], timeoutSec: 60 }];
    s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({ c: JSON.stringify(commands) });
    const w = await s.wt();
    writeSetupMark(w, { hash: setupHash([venv]), files: [], changed: [] });
    await remoteCommit(s.r, "main", { "src/other.ts": "export const other = 1;\n" });
    expect((await update(s)).status).toBe(202);
    expect(s.flow()).toEqual(["update:U1:ok", "check:U1:failed"]);
    expect(s.blocked()).toMatchObject({ kind: "red", cause: "update", text: "Needs you: the tests fail after the update from main." });
    const row = s.steps().at(-1);
    expect(row?.detail.commands[0]?.notRun).toBe(`Not found: ${TOOL}`);
    const setups = () =>
      existsSync(join(s.root, "setups.log")) ? readFileSync(join(s.root, "setups.log"), "utf8").split("\n").filter(Boolean).length : 0;
    return { s, w, setups };
  };

  test(
    "a red update check with a command that setup makes and that is not found: Continue stops at check_env with no Claude run",
    async () => {
      const { s, setups } = await venvStop();
      // Continue runs the checks again. The command still does not start, so the part waits with check_env and no fix run.
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(s.blocked()).toMatchObject({ kind: "red", cause: "check_env" });
      expect(s.flow().slice(-1)).toEqual(["check:checks:failed"]);
      expect([setups(), s.runCalls().length]).toEqual([0, 0]);
    },
    SLOW,
  );

  test(
    "Run the checks again on red update checks runs the checks once more and starts no fix run",
    async () => {
      const s = await builtTask();
      // A baseline row of another setup list, so the part runs no baseline and no red_before stop comes first. Continue would start
      // the fix runs here.
      endStep(s.db, insertStep(s.db, { task: s.task, part: s.part().id, kind: "check", item: "base", state: "running" }), "ok", {});
      await remoteCommit(s.r, "main", { "README.md": "new readme\n" });
      s.mode("red");
      expect((await update(s)).status).toBe(202);
      expect(s.blocked()).toMatchObject({ kind: "red", cause: "update" });
      expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "checks" }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(s.blocked()).toMatchObject({
        kind: "red",
        cause: "checks",
        text: expect.stringContaining("still red after the checks ran again"),
      });
      expect(s.flow().slice(-1)).toEqual(["check:checks:failed"]);
      expect(s.runCalls()).toEqual([]);
    },
    SLOW,
  );

  test(
    "skip-check.md C13: Skip for this part on red update checks runs the checks once more, and the next update uses the skip too",
    async () => {
      const s = await builtTask();
      endStep(s.db, insertStep(s.db, { task: s.task, part: s.part().id, kind: "check", item: "base", state: "running" }), "ok", {});
      await remoteCommit(s.r, "main", { "README.md": "new readme\n" });
      s.mode("red");
      expect((await update(s)).status).toBe(202);
      const b = s.blocked();
      expect(b).toMatchObject({ kind: "red", cause: "update" });
      const input = { version: s.t().version, step: b?.step ?? 0, command: "t", skip: true };
      expect(s.loop.skipCheck(s.db, s.task, s.part().id, input).status).toBe(202);
      await s.loop.idle(s.task);
      expect([s.blocked(), s.flow().filter((f) => f.startsWith("check:checks"))]).toEqual([null, ["check:checks:ok"]]);
      expect(s.runCalls().filter((c) => c.stdin.includes("- Mode: fix"))).toEqual([]);
      await remoteCommit(s.r, "main", { "README.md": "newer readme\n" });
      expect((await update(s)).status).toBe(202);
      expect([s.blocked(), s.flow().at(-1)]).toEqual([null, "check:U2:ok"]);
    },
    SLOW,
  );

  test(
    "Run setup again on a red update check with a command that setup makes and that is not found: setup runs, then the checks, no Claude run",
    async () => {
      const { s, w, setups } = await venvStop();
      // The stop of a part from before this rule has the same rows, so the option reads the failure from the check row.
      expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "setup", part: s.part().id }).status).toBe(202);
      await s.loop.idle(s.task);
      expect(setups()).toBe(1);
      // The part has no baseline row yet, so GO runs it after setup.
      expect(s.flow()).toEqual(["update:U1:ok", "check:U1:failed", "check:setup:ok", "check:base:ok", "check:checks:ok"]);
      expect(s.blocked()).toBeNull();
      expect(readSetupMark(w)?.files).toEqual([TOOL]);
      expect(s.runCalls()).toEqual([]);
    },
    SLOW,
  );

  test(
    "AC-B58, AC-B59: the picked release/2.1 base, fetched by name; before the first push a rebase with no merge commit",
    async () => {
      const s = await builtTask({ base: "release/2.1" });
      const none = await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version });
      expect([none.status, (none as { error: string }).error]).toEqual([409, "release/2.1 has no new commits."]);
      const head = s.part().head;
      const n = await remoteCommit(s.r, "release/2.1", { "README.md": "release readme\n" });
      const spy = spyGit();
      let r: Awaited<ReturnType<typeof update>>;
      try {
        r = await update(s);
      } finally {
        spy.restore();
      }
      expect(r.status).toBe(202);
      const fetches = spy.calls.filter((a) => a.includes("fetch"));
      expect(fetches.some((a) => a.some((x) => x.startsWith("+refs/heads/release/2.1:refs/rl/task/")))).toBe(true);
      expect(fetches.some((a) => a.some((x) => x.includes("refs/heads/main")))).toBe(false);
      expect(spy.calls.some((a) => a.includes("rebase") && a.includes("--onto") && a.includes(n))).toBe(true);
      expect(spy.calls.some((a) => a.includes("push") || a.includes("merge"))).toBe(false);
      expect(s.flow()).toEqual(["update:U1:ok", "check:U1:ok"]);
      // AC-B355: a clean update. No resolve ran, so no own review.
      expect(order(s)).toEqual([...UPDATED, "CHECKS_GREEN>idle"]);
      expect(s.steps()[0]?.detail.update).toMatchObject({
        result: "green",
        repos: [{ base: "release/2.1", mode: "rebase", newBaseHead: n }],
        preHeads: [{ head }],
      });
      expect(s.t().base_commit).toBe(n);
      expect((await parents(s)).every((p) => p === 1)).toBe(true);
      expect((await s.log())[0]).toEndWith(`|${n}`);
      expect(s.part().head).not.toBe(head);
      expect(s.part().pushed).toBeNull();
      expect(s.blocked()).toBeNull();
      expect(taskDto(s.db, s.t()).bases[0]?.newCommits).toBe(0);
    },
    SLOW,
  );

  test(
    "AC-B59: after the first push a merge commit, and the next normal push passes the fast-forward check with no force",
    async () => {
      const s = await builtTask();
      const head = s.part().head;
      expect((await pushTaskBranch(pushArgs(s, head, null))).status).toBe("pushed");
      s.db.query("UPDATE task_part SET pushed = $h WHERE id = $id").run({ h: head, id: s.part().id });
      const n = await remoteCommit(s.r, "main", { "README.md": "new readme\n" });
      expect((await update(s)).status).toBe(202);
      expect(s.steps()[0]?.detail.update?.repos).toEqual([{ taskRepo: expect.any(Number), base: "main", mode: "merge", newBaseHead: n }]);
      const top = (await s.log())[0] as string;
      expect(top).toStartWith(`${KEY}: merge main into ${BRANCH}|${head} ${n}`);
      expect(s.t().base_commit).toBe(n);
      // The merge commit holds the pushed commit, so the push needs no force.
      expect(await pushTaskBranch(pushArgs(s, s.part().head, head))).toEqual({ status: "pushed" });
    },
    SLOW,
  );

  test(
    "AC-B60, AC-B61: a conflict starts a resolve step with conflicts.md; a clean resolve continues, runs the checks and the own review",
    async () => {
      const s = await builtTask({ seq: { "implement:resolve": [{ writes: [RESOLVED] }] } });
      const n = await remoteCommit(s.r, "main", BASE_FEATURE);
      expect((await update(s)).status).toBe(202);
      expect(s.flow()).toEqual(["update:U1:ok", "resolve:U1:ok", "check:U1:ok", "review:review:ok"]);
      // AC-B355, AC-B357: CONFLICT and RUN_DONE around the resolve run, then the own review through GO.
      expect(order(s)).toEqual([...RESOLVED_ONCE, "CHECKS_GREEN>idle", "GO>reviewing", "CLEAN>idle"]);
      const call = s.runCalls().find((c) => s.modeOf(c) === "resolve");
      const conflicts = call?.context["conflicts.md"] ?? "";
      expect(conflicts).toStartWith("# UNTRUSTED DATA");
      expect(conflicts).toContain("- src/feature.ts");
      expect(conflicts).toContain("- Mode: rebase");
      expect(conflicts).toContain("are the base side");
      expect(conflicts).toContain("are the task side");
      expect(call?.stdin).toContain("Edit only those files. Remove every conflict marker.");
      expect(call?.context["step.md"]).toContain("- Mode: resolve");
      const resolve = s.steps().find((x) => x.kind === "resolve");
      expect(resolve?.detail.resolve).toEqual({ taskRepo: expect.any(Number), paths: ["src/feature.ts"] });
      expect(resolve?.detail.patch).toBe(`${resolve?.id}.patch`);
      expect(s.steps()[0]?.detail.update).toMatchObject({ result: "green", resolved: true, stops: 1 });
      expect(s.t().base_commit).toBe(n);
      expect((await parents(s)).every((p) => p === 1)).toBe(true);
      expect(s.part().lines).toBeGreaterThan(0);
      expect(s.blocked()).toBeNull();
    },
    SLOW,
  );

  test(
    "AC-B60: an edit without a conflict, a remaining marker, and a question each abort, reset to the preHead, and say so",
    async () => {
      const markers = { path: "repo/src/feature.ts", text: "<<<<<<< HEAD\nworks\n=======\nbase\n>>>>>>> x\n" };
      const q = { text: "Which side wins?", why: "Both change the line.", options: [], recommended: null };
      const s = await builtTask({
        seq: {
          "implement:resolve": [
            { writes: [RESOLVED, { path: "repo/README.md", text: "changed\n" }] },
            { writes: [markers] },
            { implement: implement({ question: q }) },
          ],
        },
      });
      const head = s.part().head;
      const base = s.t().base_commit;
      await remoteCommit(s.r, "main", BASE_FEATURE);
      const reasons: string[] = [];
      for (let k = 0; k < 3; k++) {
        const at = s.phases.length;
        // part-session.md section 9.4: Continue on the reason update runs the update again, as "Try again" does.
        if (k === 1) {
          expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
          await s.loop.idle(s.task);
        } else expect((await update(s)).status).toBe(202);
        // AC-B355: an abort sends WAIT from the phase of the step.
        expect(order(s, at)).toEqual(["UPDATE>updating", "CONFLICT>resolving", "WAIT>idle"]);
        const b = s.blocked();
        expect(b?.kind).toBe("update");
        reasons.push(b?.text ?? "");
        const w = await s.wt();
        expect([await headOf(w), await inRebase(w), await inMerge(w)]).toEqual([head, false, false]);
        expect((await wtGit(w, ["symbolic-ref", "HEAD"])).trim()).toBe(`refs/heads/${BRANCH}`);
        expect(await status(w)).toEqual([]);
        expect([s.part().head, s.t().base_commit]).toEqual([head, base]);
      }
      expect(reasons).toEqual([
        "The update from main stopped: README.md changed while Claude resolved the conflicts, and it has no conflict. The branch is as it was.",
        "The update from main stopped: conflict markers remain in src/feature.ts. The branch is as it was.",
        "The update from main stopped: Claude could not resolve src/feature.ts: Which side wins? The branch is as it was.",
      ]);
      const updates = s.steps().filter((x) => x.kind === "update");
      expect(updates.map((x) => [x.state, x.detail.update?.result])).toEqual([
        ["failed", "aborted"],
        ["failed", "aborted"],
        ["failed", "aborted"],
      ]);
      // The changes of each resolve step stay as a patch.
      const resolves = s.steps().filter((x) => x.kind === "resolve");
      expect(resolves.map((x) => x.detail.patch)).toEqual(resolves.map((x) => `${x.id}.patch`));
    },
    SLOW,
  );

  test(
    `more than RESOLVE_STOPS (${RESOLVE_STOPS}) conflict stops in one repository abort the update`,
    async () => {
      const commits = Array.from({ length: RESOLVE_STOPS }, (_, i) => ({ "src/feature.ts": `export const feature = 'works ${i + 2}';\n` }));
      const s = await builtTask({ commits, seq: { "implement:resolve": [{ writes: [RESOLVED] }] } });
      const head = s.part().head;
      await remoteCommit(s.r, "main", BASE_FEATURE);
      expect((await update(s)).status).toBe(202);
      expect(s.blocked()?.text).toBe(
        `The update from main stopped: more than ${RESOLVE_STOPS} conflict stops in PROJ/repo. The branch is as it was.`,
      );
      expect(s.steps().filter((x) => x.kind === "resolve")).toHaveLength(RESOLVE_STOPS);
      expect(await headOf(await s.wt())).toBe(head);
    },
    SLOW * 2,
  );

  test(
    "AC-B65: red checks after an update block with Undo; Undo restores the heads and base_commit; after a push, Undo returns 409",
    async () => {
      const s = await builtTask();
      const head = s.part().head;
      const base = s.t().base_commit;
      const n = await remoteCommit(s.r, "main", { "README.md": "new readme\n" });
      s.mode("red");
      expect((await update(s)).status).toBe(202);
      // AC-B356: CHECKS_RED with afterUpdate gives red/update.
      expect(order(s)).toEqual([...UPDATED, "CHECKS_RED>idle"]);
      expect(s.blocked()).toMatchObject({ kind: "red", cause: "update", text: "Needs you: the tests fail after the update from main." });
      expect(s.steps()[0]?.detail.update?.result).toBe("red");
      expect(s.t().base_commit).toBe(n);
      expect(taskDto(s.db, s.t()).canUndoUpdate).toBe(true);
      // No fix step runs after red checks of an update (Q56).
      expect(s.runCalls()).toEqual([]);
      const undo = await s.loop.undoUpdate(s.db, s.task, s.part().id, { version: s.t().version });
      expect(undo.status).toBe(200);
      expect([s.part().head, s.t().base_commit, s.blocked()]).toEqual([head, base, null]);
      expect(await headOf(await s.wt())).toBe(head);
      expect(s.steps()[0]?.detail.update?.undone).toBe(true);
      expect(taskDto(s.db, s.t()).canUndoUpdate).toBe(false);
      s.mode("feature");
      expect((await update(s)).status).toBe(202);
      expect(taskDto(s.db, s.t()).canUndoUpdate).toBe(true);
      s.db
        .query("INSERT INTO task_step (task, part, kind, state, ord, started_at) VALUES ($t, $p, 'push', 'ok', 99, 1)")
        .run({ t: s.task, p: s.part().id });
      const late = await s.loop.undoUpdate(s.db, s.task, s.part().id, { version: s.t().version });
      expect([late.status, (late as { error: string }).error]).toEqual([
        409,
        "The update is on the server now. Undo works only before the next push.",
      ]);
    },
    SLOW,
  );

  test(
    "ps4-plan.md WP-4: Start again refuses a part while Undo of its update works on it",
    async () => {
      const s = await builtTask();
      await remoteCommit(s.r, "main", { "README.md": "new readme\n" });
      s.mode("red");
      expect((await update(s)).status).toBe(202);
      const undo = s.loop.undoUpdate(s.db, s.task, s.part().id, { version: s.t().version });
      const again = await s.loop.restart(s.db, s.task, s.part().id, { version: s.t().version });
      expect([again.status, (again as { error?: string }).error]).toEqual([409, "Hold part 1 first."]);
      expect((await undo).status).toBe(200);
    },
    SLOW,
  );

  test(
    "Start again takes a read-only nested submodule back to its locked commit, its parent first, and keeps its commit (AC-PRG49)",
    async () => {
      const s = await multiTask({});
      s.scenario({ review: [{ review: CLEAN }], "implement:build": [{ hang: true }] });
      const env = s.m.app.env;
      const deep2 = await remoteCommit({ remote: s.m.deep.remote, env }, "main", { "deep.txt": "deep 2\n" });
      await remoteCommit({ remote: s.m.lib.remote, env }, "main", { deep: { gitlink: deep2 } });
      expect((await update(s)).status).toBe(202);
      const deep = async () => (await s.tree("lib/deep")).wt as Worktree;
      expect(await headOf(await deep())).toBe(deep2);
      expect((await s.loop.restart(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(200);
      const lib = (await s.tree("lib")).wt as Worktree;
      expect([await headOf(await deep()), await status(lib)]).toEqual([(await gitlinkAt(lib, "HEAD", "deep")) as string, []]);
      const w = await deep();
      const kept = await git([`--git-dir=${w.cache}`, "for-each-ref", `--contains=${deep2}`, "refs/rl/task"], { env: w.env });
      expect(kept).toContain("/backup/");
      expect(s.loop.stop(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
    },
    SLOW,
  );

  test(
    "a push that comes during Start again refuses it, and each repository keeps its commits (AC-PRG49)",
    async () => {
      const s = await multiTask({});
      const heads = async () => Promise.all((await s.trees()).flatMap((t) => (t.wt ? [headOf(t.wt)] : [])));
      const before = await heads();
      const r = s.loop.restart(s.db, s.task, s.part().id, { version: s.t().version });
      s.db.run("UPDATE task_part SET pushed = head");
      expect((await r).status).toBe(409);
      expect(await heads()).toEqual(before);
    },
    SLOW,
  );

  test(
    "an update leaves a submodule commit that no row holds, and says so (AC-PRG45)",
    async () => {
      const s = await multiTask({ other: "late" });
      const other = (await s.tree("other")).wt as Worktree;
      await write(other, { "other.c": "int other = 9;\n" });
      const head = (await commitStep(other, "by hand", WHO, ["other.c"])) as string;
      await remoteCommit(s.m.app, "main", { "README.md": "new readme\n" });
      expect((await update(s)).status).toBe(202);
      expect(s.blocked()?.text).toContain(
        'other has a commit that the task does not have yet. Click "Stop" in More, then "Continue", then "Run the checks again" in More. Then update again',
      );
      expect(await headOf(other)).toBe(head);
    },
    SLOW,
  );

  test(
    "AC-B64: a restart during an update aborts the merge and resets each repository to its preHead",
    async () => {
      const s = await builtTask();
      const head = s.part().head;
      const n = await remoteCommit(s.r, "main", BASE_FEATURE);
      const w = await s.wt();
      await git([`--git-dir=${w.cache}`, "fetch", "-q", s.r.remote, `+refs/heads/main:refs/rl/test/main`], { env: w.env });
      const ids = { GIT_COMMITTER_NAME: WHO.name, GIT_COMMITTER_EMAIL: WHO.email, GIT_EDITOR: "true" };
      // A merge keeps HEAD on the branch, so only the recovery can end it.
      await wtGit(w, ["merge", "--no-ff", "-m", "m", n], { extra: ids }).catch(() => "");
      expect(await inMerge(w)).toBe(true);
      const detail = {
        update: {
          repos: [{ taskRepo: 0, base: "main", mode: "merge", newBaseHead: n }],
          preHeads: [{ taskRepo: 0, head, baseCommit: s.base, pinned: null }],
        },
      };
      const step = (
        s.db
          .query(`INSERT INTO task_step (task, part, kind, state, ord, item, detail_json, started_at)
            VALUES ($t, $p, 'update', 'running', 1, 'U1', $d, 1) RETURNING id`)
          .get({ t: s.task, p: s.part().id, d: JSON.stringify(detail) }) as { id: number }
      ).id;
      const state = s.t().state;
      recoverTasks(s.db, Date.now());
      // part-session.md section 9.5: the reason update, not a stop.
      expect([s.t().state, s.blocked()]).toEqual([state, { kind: "update", step, text: UPDATE_RESTART }]);
      s.loop.recover(s.db);
      await s.loop.idle(s.task);
      const after = await s.wt();
      expect([await inMerge(after), await inRebase(after), await headOf(after)]).toEqual([false, false, head]);
      expect(await status(after)).toEqual([]);
      expect((await wtGit(after, ["symbolic-ref", "HEAD"])).trim()).toBe(`refs/heads/${BRANCH}`);
      const row = s.steps().find((x) => x.id === step);
      expect(row?.state).toBe("failed");
      expect(row?.detail.update).toMatchObject({ result: "restart", recovered: true });
      expect(row?.detail.notes).toContain("The app stopped during the update.");
    },
    SLOW,
  );
});

// spec.md section 6.18.4, Copy: the app saves what a reset of an update drops, or it does not reset.
describe("Resets of an update keep the work (spec.md section 6.18.4, Copy)", () => {
  const patches = (w: Worktree) => join(w.dir, "..", "patches");
  const headRef = async (s: S, commit: string) => {
    const ref = `refs/rl/task/${s.task}/backup/head-${commit.slice(0, 12)}`;
    const w = await s.wt();
    return [
      ref,
      (await git([`--git-dir=${w.cache}`, "rev-parse", "--verify", "--quiet", ref], { env: w.env }).catch(() => "")).trim(),
    ] as const;
  };

  test(
    "Undo the update saves the uncommitted files and the head of the update, and names both; with no copy it changes nothing",
    async () => {
      const s = await builtTask();
      const head = s.part().head;
      const base = s.t().base_commit;
      const n = await remoteCommit(s.r, "main", { "README.md": "new readme\n" });
      s.mode("red");
      expect((await update(s)).status).toBe(202);
      const w = await s.wt();
      const updated = await headOf(w);
      // The user repairs the red checks by hand, then clicks Undo.
      await write(w, { "src/feature.ts": "export const feature = 'by hand';\n", "src/mine.ts": "export const mine = 1;\n" });
      const dir = patches(w);
      writeFileSync(dir, "not a folder\n");
      const undo = () => s.loop.undoUpdate(s.db, s.task, s.part().id, { version: s.t().version });
      const no = await undo();
      expect(no.status).toBe(409);
      expect((no as { error: string }).error).toStartWith(
        "The app could not undo the update: The app could not save a copy of the work that is not committed, so it did not reset the files.",
      );
      expect((await status(w)).map((e) => e.path)).toEqual(["src/feature.ts", "src/mine.ts"]);
      expect([await headOf(w), s.t().base_commit, taskDto(s.db, s.t()).canUndoUpdate]).toEqual([updated, n, true]);
      rmSync(dir);
      expect((await undo()).status).toBe(200);
      expect([await headOf(w), s.t().base_commit, await status(w)]).toEqual([head, base, []]);
      const row = s.steps()[0];
      const patch = readFileSync(join(dir, `${row?.id}.patch`), "utf8");
      expect(patch).toContain("+export const feature = 'by hand';");
      expect(patch).toContain("+export const mine = 1;");
      const [ref, kept] = await headRef(s, updated);
      expect(kept).toBe(updated);
      expect(row?.detail.notes).toEqual([
        `The work that was not committed is in the patch ${row?.id}.patch.`,
        `The old head is at ${ref}.`,
      ]);
    },
    SLOW,
  );

  // An update row that the last stop cut in its git phase.
  const cutUpdate = (s: S, head: string) =>
    (
      s.db
        .query(`INSERT INTO task_step (task, part, kind, state, ord, item, detail_json, started_at)
          VALUES ($t, $p, 'update', 'running', 1, 'U1', $d, 1) RETURNING id`)
        .get({
          t: s.task,
          p: s.part().id,
          d: JSON.stringify({ update: { repos: [], preHeads: [{ taskRepo: 0, head, baseCommit: s.base, pinned: null }] } }),
        }) as { id: number }
    ).id;

  test(
    "the recovery after a restart saves the files and the commits first; with no copy it resets nothing, says so, and Continue tries again",
    async () => {
      const s = await builtTask();
      const head = s.part().head;
      const w = await s.wt();
      await write(w, { "src/more.ts": "export const more = 1;\n" });
      const late = (await commitStep(w, "by hand", WHO, ["src/more.ts"])) as string;
      await write(w, { "README.md": "by hand\n" });
      const step = cutUpdate(s, head);
      const dir = patches(w);
      writeFileSync(dir, "not a folder\n");
      recoverTasks(s.db, Date.now());
      s.loop.recover(s.db);
      await s.loop.idle(s.task);
      const row = () => s.steps().find((x) => x.id === step);
      expect([await headOf(w), (await status(w)).map((e) => e.path)]).toEqual([late, ["README.md"]]);
      expect(row()?.detail.update).toMatchObject({ result: "restart", recovered: false });
      const b = s.blocked();
      expect([b?.kind, b?.step]).toEqual(["update", step]);
      expect(b?.text).toContain("The app could not save a copy of the work that is not committed, so it did not reset the files.");
      expect(b?.text).toEndWith('Click "Try again".');
      // Continue while the fault stays: the same reason, no loop, and no lost file.
      const go = async () => {
        expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
        await s.loop.idle(s.task);
      };
      await go();
      expect(s.blocked()?.text).toEndWith('Click "Try again".');
      expect([await headOf(w), (await status(w)).map((e) => e.path)]).toEqual([late, ["README.md"]]);
      rmSync(dir);
      await remoteCommit(s.r, "main", { "src/other.ts": "export const other = 1;\n" });
      await go();
      expect(row()?.detail.update).toMatchObject({ recovered: true });
      expect(readFileSync(join(dir, `${step}.patch`), "utf8")).toContain("+by hand");
      const [ref, kept] = await headRef(s, late);
      expect(kept).toBe(late);
      expect(row()?.detail.notes).toEqual(
        expect.arrayContaining([`The work that was not committed is in the patch ${step}.patch.`, `The old head is at ${ref}.`]),
      );
      // The update of that Continue ran on the old heads.
      expect(s.blocked()).toBeNull();
      expect(s.steps().at(-1)?.kind).toBe("check");
      expect(await status(w)).toEqual([]);
      expect(await wtGit(w, ["log", "--format=%s"])).not.toContain("by hand");
    },
    SLOW,
  );

  test(
    "an abort that cannot save its copy keeps the paused rebase and the edits; Continue then saves them and updates again",
    async () => {
      const half = { path: "repo/src/feature.ts", text: "export const feature = 'half resolved';\n" };
      const q = { text: "Which side wins?", why: "Both change the line.", options: [], recommended: null };
      const s = await builtTask({
        seq: { "implement:resolve": [{ writes: [half], implement: implement({ question: q }) }, { writes: [RESOLVED] }] },
      });
      await remoteCommit(s.r, "main", BASE_FEATURE);
      const w = await s.wt();
      const dir = patches(w);
      writeFileSync(dir, "not a folder\n");
      expect((await update(s)).status).toBe(202);
      const text = s.blocked()?.text ?? "";
      expect(text).toStartWith(
        "The update from main stopped: Claude could not resolve src/feature.ts: Which side wins? The app could not save a copy",
      );
      expect(text).toEndWith('Click "Try again".');
      expect([await inRebase(w), readFileSync(join(w.repo, "src", "feature.ts"), "utf8")]).toEqual([true, half.text]);
      const first = s.steps().find((x) => x.kind === "update");
      expect(first?.detail.update).toMatchObject({ result: "restart", recovered: false });
      rmSync(dir);
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(s.blocked()).toBeNull();
      const row = s.steps().find((x) => x.id === first?.id);
      expect(row?.detail.update).toMatchObject({ recovered: true });
      const named = row?.detail.notes.join("\n").match(/is in the patch (\S+)\.$/m)?.[1] as string;
      expect(readFileSync(join(dir, named), "utf8")).toContain("half resolved");
      expect([await inRebase(w), await status(w)]).toEqual([false, []]);
      expect(readFileSync(join(w.repo, "src", "feature.ts"), "utf8")).toBe(RESOLVED.text);
    },
    SLOW,
  );

  test(
    "a restart during the checks of an update restores the old base with the old head",
    async () => {
      const s = await builtTask();
      const before = [s.part().head, s.t().base_commit];
      await remoteCommit(s.r, "main", { "README.md": "new readme\n" });
      s.mode("red");
      expect((await update(s)).status).toBe(202);
      const u = s.steps().find((x) => x.kind === "update");
      expect(u?.detail.update?.postHeads).toHaveLength(1);
      expect(s.t().base_commit).not.toBe(before[1] as string);
      // The app stopped before the checks ended.
      s.db
        .query(
          "UPDATE task_step SET state = 'running', ended_at = NULL, detail_json = json_set(detail_json, '$.update.result', NULL) WHERE id = $id",
        )
        .run({ id: u?.id as number });
      s.db.query("UPDATE task SET blocked_json = NULL").run();
      recoverTasks(s.db, Date.now());
      s.loop.recover(s.db);
      await s.loop.idle(s.task);
      const w = await s.wt();
      expect([s.part().head, s.t().base_commit, await headOf(w)]).toEqual([...before, before[0] as string]);
      expect(s.blocked()?.text).toBe(UPDATE_RESTART);
    },
    SLOW,
  );

  test(
    "the recovery of a cut rebase keeps the resolved text; the files of the commands get their own patch, and a second recovery does nothing",
    async () => {
      const s = await builtTask();
      const head = s.part().head;
      const n = await remoteCommit(s.r, "main", BASE_FEATURE);
      const w = await s.wt();
      await git([`--git-dir=${w.cache}`, "fetch", "-q", s.r.remote, "+refs/heads/main:refs/rl/test/main"], { env: w.env });
      const ids = { GIT_COMMITTER_NAME: WHO.name, GIT_COMMITTER_EMAIL: WHO.email, GIT_EDITOR: "true" };
      await wtGit(w, ["rebase", "--onto", n, s.base, BRANCH], { extra: ids }).catch(() => "");
      expect(await inRebase(w)).toBe(true);
      await write(w, { "src/feature.ts": "export const feature = 'half resolved';\n" });
      const step = cutUpdate(s, head);
      const dir = patches(w);
      const recover = async () => {
        s.loop.recover(s.db);
        await s.loop.idle(s.task);
      };
      recoverTasks(s.db, Date.now());
      await recover();
      const after = await s.wt();
      expect([await inRebase(after), await headOf(after), await status(after)]).toEqual([false, head, []]);
      expect((await wtGit(after, ["symbolic-ref", "HEAD"])).trim()).toBe(`refs/heads/${BRANCH}`);
      const files = readdirSync(dir);
      expect(files).toHaveLength(1);
      expect(readFileSync(join(dir, files[0] as string), "utf8")).toContain("half resolved");
      expect(
        s
          .steps()
          .find((x) => x.id === step)
          ?.detail.notes.join("\n"),
      ).toContain(`is in the patch ${files[0]}.`);
      await recover();
      expect(readdirSync(dir)).toEqual(files);
      // A second cut update with setup files and check files only.
      writeSetupMark(after, { hash: "h", files: [".venv/site.py"] });
      const check = insertStep(s.db, { task: s.task, part: s.part().id, kind: "check", item: "base", state: "ok" });
      endStep(s.db, check, "ok", { madeNew: ["out/stamp.txt"] });
      const own = { ".venv/site.py": "# venv\n", "out/stamp.txt": "1\n" };
      await write(after, own);
      // The mark of the commands (loop.ts markMade) names the same content, which the user can have written.
      const at = Object.entries(own).map(([p, x]) => [p, Bun.hash(x).toString(36)]);
      writeMadeMark(after, { at: Object.fromEntries(at), changed: [] });
      const second = cutUpdate(s, head);
      recoverTasks(s.db, Date.now());
      await recover();
      expect(s.steps().find((x) => x.id === second)?.detail.update).toMatchObject({ recovered: true });
      const made = readdirSync(dir).filter((f) => !files.includes(f));
      expect(made).toHaveLength(1);
      expect(readFileSync(join(dir, made[0] as string), "utf8")).toContain("+# venv");
      expect(await status(after)).toEqual([]);
    },
    SLOW,
  );
});

// ps4-plan.md WP-5 (AC-B355 to AC-B357): the update and its resolve runs in the phase machine.
describe("Update and resolve in the phase machine (ps4-plan.md WP-5)", () => {
  // The resolve keeps the conflict but loses "works", so the checks go red.
  const BROKEN = { path: "repo/src/feature.ts", text: "export const feature = 'broken';\nexport const base = 'base';\n" };

  test(
    "AC-B355: a Stop during a resolve run sends STOPPED, and the update aborts with the branch as it was",
    async () => {
      const s = await builtTask({ seq: { "implement:resolve": [{ hang: true, writes: [RESOLVED] }] } });
      const head = s.part().head;
      await remoteCommit(s.r, "main", BASE_FEATURE);
      expect((await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
      await until(() => readRecords<{ childPid?: number }>(join(s.root, "calls.jsonl")).some((x) => x.childPid));
      expect(s.loop.stop(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(order(s)).toEqual(["UPDATE>updating", "CONFLICT>resolving", "STOPPED>idle"]);
      expect([s.t().state, s.blocked()]).toEqual([
        "implementing",
        expect.objectContaining({ kind: "update", text: "The update from main stopped: you stopped it. The branch is as it was." }),
      ]);
      expect(await headOf(await s.wt())).toBe(head);
    },
    SLOW,
  );

  test(
    "AC-B356 (Q-SM6): red checks after an update wait with red/update; Continue starts the fix runs with tries from 0, in implementing and in ready",
    async () => {
      for (const state of ["implementing", "ready"] as const) {
        const s = await builtTask({ seq: { "implement:resolve": [{ writes: [BROKEN] }], "implement:fix": [{ writes: [RESOLVED] }] } });
        s.db.query("UPDATE task SET state = $state WHERE id = $id").run({ state, id: s.task });
        await remoteCommit(s.r, "main", BASE_FEATURE);
        expect((await update(s)).status).toBe(202);
        expect([state, order(s)]).toEqual([state, [...RESOLVED_ONCE, "CHECKS_RED>idle"]]);
        expect([state, s.blocked()]).toEqual([state, expect.objectContaining({ kind: "red", cause: "update" })]);
        // Q56: no fix run before the click, and no own review after red checks.
        expect(s.runCalls().map((c) => s.modeOf(c))).toEqual(["resolve"]);
        const at = s.phases.length;
        expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
        await s.loop.idle(s.task);
        const after = order(s, at);
        expect([state, after.slice(after.indexOf("GO>checking"))]).toEqual([
          state,
          ["GO>checking", "CHECKS_RED>fixing", "RUN_DONE>checking", "CHECKS_GREEN>idle", "GO>reviewing", "CLEAN>idle"],
        ]);
        expect([state, s.t().state, s.blocked()]).toEqual([state, state, null]);
        expect(s.runCalls().filter((c) => s.modeOf(c) === "fix")).toHaveLength(1);
        await cleanup();
      }
    },
    SLOW * 2,
  );

  test(
    "AC-B357: a green update with a resolve run makes the own review due through GO, after the restart mark and after an app restart; a failed own review gives error/run",
    async () => {
      const s = await builtTask();
      const empty = join(s.root, "empty.jsonl");
      writeFileSync(empty, "");
      s.scenario({ "implement:resolve": [{ writes: [RESOLVED] }], review: [{ fixture: empty, exitCode: 1 }, { review: CLEAN }] });
      // ps4-plan.md section 1 item 5: the guards read only the rows after the restart mark.
      insertStep(s.db, { task: s.task, part: s.part().id, kind: "commit", item: "restart", state: "ok" });
      await remoteCommit(s.r, "main", BASE_FEATURE);
      expect((await update(s)).status).toBe(202);
      expect(order(s)).toEqual([...RESOLVED_ONCE, "CHECKS_GREEN>idle", "GO>reviewing", "WAIT>idle"]);
      const own = s.steps().find((x) => x.kind === "review");
      expect([own?.state, s.blocked()]).toEqual(["failed", expect.objectContaining({ kind: "error", cause: "run", step: own?.id })]);
      expect(s.steps().find((x) => x.kind === "update")?.detail.update).toMatchObject({ result: "green", resolved: true });
      // An app restart keeps the reason. Continue runs the own review through GO.
      recoverTasks(s.db, Date.now());
      s.loop.recover(s.db);
      await s.loop.idle(s.task);
      expect(s.blocked()?.kind).toBe("error");
      const at = s.phases.length;
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(order(s, at).filter((x) => x.startsWith("GO>"))).toContain("GO>reviewing");
      expect(order(s, at).slice(-2)).toEqual(["GO>reviewing", "CLEAN>idle"]);
      expect([
        s.blocked(),
        s
          .steps()
          .filter((x) => x.kind === "review")
          .map((x) => x.state),
      ]).toEqual([null, ["failed", "ok"]]);
    },
    SLOW,
  );

  // part-session.md section 9.4, reason update: Continue runs the update again. The first reason halted the build of part 2, and no
  // other driver takes it up, so the update driver builds on after a green update, as the follow-up driver does (AC-B345).
  test(
    "Continue on the reason update of a built part: after a green update, the halted build of part 2 goes on",
    async () => {
      const s = await builtTask({ seq: { "implement:build": [{ hang: true }] } });
      const p1 = s.part().id;
      s.db
        .query(`INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
          VALUES ($task, 2, 'part', 'Add the flag', 'feature/TU-1-add-the-flag', 'main', 'implementing', 1, 1)`)
        .run({ task: s.task });
      const row = insertStep(s.db, { task: s.task, part: p1, kind: "update", item: "U1", state: "failed" });
      const stopped = { kind: "update", step: row, text: "The update from main stopped: you stopped it. The branch is as it was." };
      s.db.query("UPDATE task SET blocked_json = $b WHERE id = $id").run({ id: s.task, b: JSON.stringify(stopped) });
      await remoteCommit(s.r, "main", { "README.md": "new readme\n" });
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      const builds = () => s.runCalls().filter((c) => s.modeOf(c) === "build");
      await until(() => builds().length > 0 || !s.loop.running(s.task));
      expect(s.steps().find((x) => x.item === "U2")?.detail.update?.result).toBe("green");
      expect(builds().map((c) => basename(c.cwd))).toEqual(["part-2"]);
      expect(s.loop.stop(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
    },
    SLOW,
  );
});

describe("several repositories (spec.md section 6.18.3, AC-B63)", () => {
  const holds = (w: Worktree, a: string, b: string) =>
    git([`--git-dir=${w.cache}`, "merge-base", "--is-ancestor", a, b], { env: w.env }).then(
      () => true,
      () => false,
    );

  test(
    "each repository updates from its own base, the submodule first, and the parent gitlink points at the new submodule head",
    async () => {
      const s = await multiTask({ appBase: "release/2.1" });
      const nLib = await remoteCommit(s.m.lib, "main", { "lib.h": "int more;\n" });
      const nApp = await remoteCommit(s.m.app, "release/2.1", { "README.md": "app 2\n" });
      const spy = spyGit();
      try {
        expect((await update(s)).status).toBe(202);
      } finally {
        spy.restore();
      }
      expect(s.blocked()).toBeNull();
      const d = s.steps().find((x) => x.kind === "update")?.detail.update;
      expect(d?.repos.map((x) => [x.base, x.mode, x.newBaseHead])).toEqual([
        ["main", "rebase", nLib],
        ["release/2.1", "rebase", nApp],
      ]);
      const rebases = spy.calls.filter((a) => a.includes("rebase") && a.includes("--onto"));
      expect(rebases.map((a) => (a.includes(nLib) ? "lib" : a.includes(nApp) ? "app" : "?"))).toEqual(["lib", "app"]);
      const lib = (await s.tree("lib")).wt as Worktree;
      const libNow = await headOf(lib);
      expect(await holds(lib, nLib, libNow)).toBe(true);
      expect(await gitlinkAt(await s.wt(), "HEAD", "lib")).toBe(libNow);
      expect((await s.log())[0]).toStartWith(`${KEY}: point lib at the updated task branch|`);
      expect(s.t().base_commit).toBe(nApp);
      const row = s.db.query("SELECT id, base_commit FROM task_repo WHERE task = $t AND path = 'lib'").get({ t: s.task }) as {
        id: number;
        base_commit: string;
      };
      expect(row.base_commit).toBe(nLib);
      expect(s.db.query("SELECT head, base_commit FROM task_pr WHERE task_repo = $r").get({ r: row.id })).toEqual({
        head: libNow,
        base_commit: nLib,
      });
      expect(taskDto(s.db, s.t()).bases.map((b) => [b.branch, b.newCommits])).toEqual([
        ["main", 0],
        ["release/2.1", 0],
      ]);
    },
    SLOW,
  );

  test(
    "a gitlink conflict resolves to the new submodule head only when the new parent base points at an ancestor; else every repository resets",
    async () => {
      const s = await multiTask();
      const appPre = s.part().head;
      const libPre = await headOf((await s.tree("lib")).wt as Worktree);
      const nLib = await remoteCommit(s.m.lib, "main", { "lib.h": "int more;\n" });
      // A lib commit on another branch, which the task branch never holds.
      await git(["--git-dir", s.m.lib.remote, "update-ref", "refs/heads/side", s.m.lib.base], { env: s.m.lib.env });
      const side = await remoteCommit(s.m.lib, "side", { "side.c": "int side;\n" });
      await remoteCommit(s.m.app, "main", { lib: { gitlink: side } });
      expect((await update(s)).status).toBe(202);
      expect(s.blocked()?.text).toBe(
        "The update from main stopped: The new main of PROJ/app points lib at a commit that the PROJ/lib task branch does not contain. The branch is as it was.",
      );
      expect([s.part().head, await headOf(await s.wt()), await headOf((await s.tree("lib")).wt as Worktree)]).toEqual([
        appPre,
        appPre,
        libPre,
      ]);
      // Try again after the parent base points lib at the new lib base head: the app resolves the gitlink, Claude gets no step.
      await remoteCommit(s.m.app, "main", { lib: { gitlink: nLib } });
      expect((await update(s)).status).toBe(202);
      expect(s.blocked()).toBeNull();
      expect(s.runCalls().filter((c) => s.modeOf(c) === "resolve")).toEqual([]);
      const lib = (await s.tree("lib")).wt as Worktree;
      const libNow = await headOf(lib);
      expect(await holds(lib, nLib, libNow)).toBe(true);
      expect(await gitlinkAt(await s.wt(), "HEAD", "lib")).toBe(libNow);
      expect(
        s
          .steps()
          .filter((x) => x.kind === "update")
          .map((x) => x.detail.update?.result),
      ).toEqual(["aborted", "green"]);
    },
    SLOW,
  );
});

describe("When the app suggests the update (spec.md section 6.18.5)", () => {
  test(
    "AC-B62: a synced task PR with mergeResult CONFLICTED and current true is conflicted; current false is not",
    async () => {
      const s = await builtTask();
      const pr = (
        s.db.query("INSERT INTO pull_request (project, repo, pr_id, state) VALUES ('PROJ', 'repo', 5, 'OPEN') RETURNING id").get() as {
          id: number;
        }
      ).id;
      const result = (outcome: string, current: boolean) =>
        s.db
          .query("INSERT OR REPLACE INTO pr_merge_result (pr, merge_result) VALUES ($pr, $m)")
          .run({ pr, m: JSON.stringify({ outcome, current }) });
      s.db.query("UPDATE task_part SET pr = $pr, state = 'pr_open' WHERE id = $id").run({ pr, id: s.part().id });
      s.db.query("UPDATE task SET state = 'ready' WHERE id = $id").run({ id: s.task });
      expect(taskDto(s.db, s.t()).bases[0]?.conflicted).toBe(false);
      result(MERGE_CONFLICTED, true);
      expect(taskDto(s.db, s.t()).bases[0]?.conflicted).toBe(true);
      result(MERGE_CONFLICTED, false);
      expect(taskDto(s.db, s.t()).bases[0]?.conflicted).toBe(false);
      result("CLEAN", true);
      expect(taskDto(s.db, s.t()).bases[0]?.conflicted).toBe(false);
    },
    SLOW,
  );

  test(
    "the marker check finds start, base, and end markers at the marker size, and accepts a lone ======= line",
    async () => {
      const s = await builtTask();
      const w = await s.wt();
      await write(w, {
        "a.txt": "x\n<<<<<<< HEAD\ny\n",
        "b.txt": "Title\n=======\ntext\n",
        "c.txt": "||||||| base\n",
        "d.txt": ">>>>>>>\n",
      });
      expect(await markerLeft(w, [{ path: "b.txt" }])).toBeNull();
      expect(await markerLeft(w, [{ path: "b.txt" }, { path: "a.txt" }])).toBe("a.txt");
      expect(await markerLeft(w, [{ path: "c.txt" }])).toBe("c.txt");
      expect(await markerLeft(w, [{ path: "d.txt" }])).toBe("d.txt");
      // git-merge(1): conflict-marker-size sets the marker length. Seven characters are no marker then. AC-PRG204: at size 7, eight are a
      // marker and nine are none.
      await write(w, { ".gitattributes": "e.txt conflict-marker-size=10\n" });
      await commitStep(w, "attributes", WHO, [".gitattributes"]);
      await write(w, { "e.txt": "<<<<<<< HEAD\n", "f.txt": "<<<<<<<<< HEAD\n" });
      expect(await markerLeft(w, [{ path: "e.txt" }, { path: "f.txt" }])).toBeNull();
      await write(w, { "f.txt": "<<<<<<<< HEAD\n" });
      expect(await markerLeft(w, [{ path: "f.txt" }])).toBe("f.txt");
      await write(w, { "e.txt": "<<<<<<<<<< HEAD\n" });
      expect(await markerLeft(w, [{ path: "e.txt" }])).toBe("e.txt");
      expect(await markerLeft(w, [{ path: "gone.txt" }])).toBeNull();
      expect(existsSync(join(w.repo, "gone.txt"))).toBe(false);
    },
    SLOW,
  );
});

describe("Pick a base branch after commits (spec.md section 6.16.7)", () => {
  // develop moves one commit past main, and the part moves onto it. Then develop goes away on the server, so the build blocks.
  const goneDevelop = async () => {
    const s = await builtTask({ base: "develop" });
    const old = await remoteCommit(s.r, "develop", { "develop.txt": "old base\n" }, "develop only");
    expect((await update(s)).status).toBe(202);
    expect(s.t().base_commit).toBe(old);
    await git(["--git-dir", s.r.remote, "update-ref", "-d", "refs/heads/develop"], { env: s.r.env });
    s.loop.build(s.db, s.task);
    await s.loop.idle(s.task);
    expect(s.blocked()?.base).toEqual({ taskRepo: 0, branch: "develop" });
    const pick = (branch: string) => s.loop.base(s.db, s.task, { version: s.t().version, taskRepo: 0, branch });
    return { s, old, pick };
  };

  test(
    "a picked base behind the old one: the update rebases from the old base commit, so the branch keeps no commit of the old base",
    async () => {
      const { s, old, pick } = await goneDevelop();
      expect((await pick("main")).status).toBe(200);
      await s.loop.idle(s.task);
      expect([s.t().target_branch, s.t().base_commit, s.blocked()]).toEqual(["main", old, null]);
      const before = taskDto(s.db, s.t());
      expect(before.bases).toEqual([{ taskRepo: expect.any(Number), branch: "main", newCommits: 0, conflicted: false, changed: true }]);
      expect((await update(s)).status).toBe(202);
      expect(s.steps().findLast((x) => x.kind === "update")?.detail.update).toMatchObject({
        result: "green",
        repos: [{ base: "main", mode: "rebase", newBaseHead: s.base }],
      });
      expect(s.t().base_commit).toBe(s.base);
      const w = await s.wt();
      const hasOld = await git([`--git-dir=${w.admin}`, "merge-base", "--is-ancestor", old, "HEAD"], { env: w.env }).then(
        () => true,
        () => false,
      );
      expect(hasOld).toBe(false);
      expect((await git([`--git-dir=${w.admin}`, "ls-tree", "HEAD", "develop.txt"], { env: w.env })).trim()).toBe("");
      expect(await s.log()).toEqual([`${KEY}: Add the plan|${s.base}`]);
      expect(taskDto(s.db, s.t()).bases.every((b) => !b.changed)).toBe(true);
      expect(s.db.query("SELECT * FROM task_base_change").all()).toEqual([]);
    },
    SLOW,
  );

  test(
    "AC-WAR38: an update from a base branch that is gone names the branch and the way out, and the branch stays",
    async () => {
      const { s, pick } = await goneDevelop();
      const gone = (b: string) => `${b} no longer exists in PROJ/repo. Create ${b} on the server again, then try again.`;
      s.db.query("UPDATE task SET blocked_json = NULL").run();
      expect(await update(s)).toMatchObject({ status: 409, error: gone("develop") });
      s.loop.build(s.db, s.task);
      await s.loop.idle(s.task);
      expect((await pick("main")).status).toBe(200);
      await s.loop.idle(s.task);
      const head = s.part().head;
      await git(["--git-dir", s.r.remote, "update-ref", "-d", "refs/heads/main"], { env: s.r.env });
      expect((await update(s)).status).toBe(202);
      expect([s.blocked()?.text, s.part().head]).toEqual([`The update from main stopped: ${gone("main")} The branch is as it was.`, head]);
    },
    SLOW,
  );

  test(
    "AC-PRG184: a branch with a merge commit does not move to the picked base by itself, and the way by hand works",
    async () => {
      const { s, old, pick } = await goneDevelop();
      expect((await pick("main")).status).toBe(200);
      await s.loop.idle(s.task);
      const w = await s.wt();
      const ids = ["-c", `user.name=${WHO.name}`, "-c", `user.email=${WHO.email}`];
      const side = (await wtGit(w, [...ids, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "side"])).trim();
      await wtGit(w, [...ids, "merge", "-q", "--no-ff", "-m", "Merge side", side]);
      const head = await headOf(w);
      s.db.query("UPDATE task_part SET head = $head").run({ head });
      expect((await update(s)).status).toBe(202);
      const go = `--onto ${s.base.slice(0, 12)} ${old.slice(0, 12)}`;
      expect(s.blocked()?.text).toContain(
        `Run git rebase ${go} in the folder ${w.repo}. Make the edits of each merge commit again, and commit them. Then click`,
      );
      expect(await headOf(w)).toBe(head);
      await wtGit(w, [...ids, "rebase", "-q", ...go.split(" ")]);
      s.loop.stop(s.db, s.task, { version: s.t().version });
      await s.loop.idle(s.task);
      s.loop.resume(s.db, s.task, { version: s.t().version });
      await s.loop.idle(s.task);
      s.loop.resume(s.db, s.task, { version: s.t().version, option: "checks", part: s.part().id });
      await s.loop.idle(s.task);
      expect((await update(s)).status).toBe(202);
      expect([s.blocked(), s.t().base_commit, existsSync(join(w.repo, "develop.txt"))]).toEqual([null, s.base, false]);
      expect((await wtGit(w, ["rev-list", "--count", "--merges", `${s.base}..HEAD`])).trim()).toBe("0");
    },
    SLOW,
  );

  test(
    "both Open the PR routes answer 409 with the update sentence while the base change waits for its update",
    async () => {
      const { s, pick } = await goneDevelop();
      expect((await pick("main")).status).toBe(200);
      await s.loop.idle(s.task);
      const SESSION = "s".repeat(64);
      const ORIGIN = "http://127.0.0.1:7317";
      const app = createApp({ port: 7317, token: SESSION, live: s.live, settings: s.settings, review: s.jobs });
      const call = async (path: string, body: unknown) => {
        const res = await app.request(`${ORIGIN}${path}`, {
          method: "POST",
          headers: { host: "127.0.0.1:7317", origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        return { status: res.status, error: ((await res.json()) as { error?: string }).error };
      };
      const sentence = "The base branch is now main. Update from it first, so the PR has only your commits.";
      const main = taskDto(s.db, s.t()).bases[0]?.taskRepo as number;
      const part = s.part().id;
      expect(await call(`/api/tasks/${s.task}/parts/${part}/pr`, { version: s.t().version, reviewers: [] })).toEqual({
        status: 409,
        error: sentence,
      });
      expect(
        await call(`/api/tasks/${s.task}/parts/${part}/prs`, { version: s.t().version, rows: [{ taskRepo: main, reviewers: [] }] }),
      ).toEqual({ status: 409, error: sentence });
      // Nothing went to the temp remote. After the update, the refusal goes, and the route pushes there.
      expect(s.part().pushed).toBeNull();
      expect((await update(s)).status).toBe(202);
      expect((await call(`/api/tasks/${s.task}/parts/${part}/pr`, { version: s.t().version, reviewers: [] })).error).not.toBe(sentence);
      expect(s.part().pushed).toBe(s.part().head);
    },
    SLOW,
  );

  test(
    "a push, a Continue lease, or a PR of the repository refuses Pick a base branch",
    async () => {
      const { s, pick } = await goneDevelop();
      const refused = (what: string) =>
        `${what} uses the base branch develop, so the task cannot take another one. Create develop on the server again, then click "Try again" in More.`;
      const id = s.part().id;
      s.db.query("UPDATE task_part SET pushed = head WHERE id = $id").run({ id });
      expect(await pick("main")).toMatchObject({
        status: 409,
        error: refused(`The branch ${taskDto(s.db, s.t()).parts[0]?.branch} of PROJ/repo is on the server and`),
      });
      s.db.query("UPDATE task_part SET pushed = NULL, remote_pr = 5 WHERE id = $id").run({ id });
      expect(await pick("main")).toMatchObject({ status: 409, error: refused("PR #5 of PROJ/repo") });
      s.db.query("UPDATE task_part SET remote_pr = NULL WHERE id = $id").run({ id });
      expect(s.t().target_branch).toBe("develop");
      expect((await pick("main")).status).toBe(200);
      await s.loop.idle(s.task);
      // The task is not blocked now, so a second pick has no reason to answer.
      expect(await pick("main")).toMatchObject({ status: 409, error: "The base branch changes only before the build." });
    },
    SLOW,
  );
});

test(
  "AC-PRG86: the fetch of another base branch of the same repository does not change the head that a base check reads",
  async () => {
    const s = await builtTask();
    await git(["--git-dir", s.r.remote, "update-ref", "refs/heads/other", s.base], { env: s.r.env });
    const main = await remoteCommit(s.r, "main", { "m.txt": "m\n" });
    const other = await remoteCommit(s.r, "other", { "o.txt": "o\n" });
    const fetch = (base: string) =>
      fetchBase(s.dataDir, s.task, { row: { id: 1 }, project: "PROJ", repo: "repo", base } as Parameters<typeof fetchBase>[2], {
        url: s.r.remote,
        config: [],
      });
    const spawn = Bun.spawn;
    let second: [string[], { env?: Record<string, string> }] | null = null;
    let between = false;
    (Bun as { spawn: unknown }).spawn = ((cmd: string[], o: { env?: Record<string, string> }) => {
      if (cmd.includes("fetch") && cmd.some((a) => a.startsWith("+refs/heads/other:"))) second = [cmd, o];
      // The other fetch ends between the fetch of main and the read of its ref.
      if (between && second && cmd.includes("rev-parse")) Bun.spawnSync(second[0], { env: second[1].env, timeout: 30_000 });
      return (spawn as (a: unknown, b: unknown) => unknown)(cmd, o);
    }) as unknown;
    try {
      expect(await fetch("other")).toBe(other);
      between = true;
      expect(await fetch("main")).toBe(main);
    } finally {
      (Bun as { spawn: unknown }).spawn = spawn;
    }
  },
  SLOW,
);
