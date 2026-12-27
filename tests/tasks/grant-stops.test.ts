// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 6.38, the PR grant: a Stop, an app end, a failed own review, and Start this part again.
// Temp bare remotes, the fake Bitbucket, and the fake CLI. The loop writes the check and review rows.
// No test reaches a forge or starts the real CLI. The route tests are in pr-text.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../../src/server/review/git";
import { endStep, insertStep, patchStep } from "../../src/server/tasks/implement";
import { startPrText } from "../../src/server/tasks/pr-text";
import { grantHoldOf, recoverTasks, setGrantHold, taskDto } from "../../src/server/tasks/tasks";
import { taskDir } from "../../src/server/tasks/worktree";
import {
  checksAgain,
  click,
  creates,
  held,
  inTree,
  type M,
  multiTask,
  NEEDS,
  opening,
  poke,
  remoteHead,
  reviewed,
  setGrant,
  stop,
  subRow,
  version,
  type W,
  wire,
  words,
} from "./grant-fixture";
import { point, review } from "./loop-fixture";
import { BRANCH, cleanup, remoteCommit, SLOW, until } from "./update-fixture";

for (const m of ["tasks/grant", "tasks/pr", "tasks/notify", "tasks/loop", "live"])
  console.log(`grant-stops.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

describe("the PR grant (spec.md section 6.38)", () => {
  const HANG = { hang: true };

  test(
    "Change on a decision and Stop: the decision is an assumption again, and no PR opens until a newer request (AC-PRG39)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const options = JSON.stringify([
        { label: "Red", detail: "r" },
        { label: "Blue", detail: "b" },
      ]);
      s.db
        .query(
          `INSERT INTO task_question (task, source, round, ord, text, why, kind, options_json, recommended, asked_at, state, part, cause)
          VALUES ($t, 'loop', 1, 1, 'Which color?', 'It shows.', 'choice', $o, 0, 1, 'assumed', $p, 'decision')`,
        )
        .run({ t: s.task, p: s.part().id, o: options });
      const w = wire(s);
      setGrant(s, true);
      const ask = () => s.db.query("SELECT id, state, answer_json, answered_at FROM task_question").get() as Record<string, unknown>;
      const before = ask();
      const change = () => s.loop.changeAsk(s.db, s.task, before.id as number, { ...version(s), action: "change", option: 1 }).status;
      s.scenario({ "implement:instruct": [HANG] });
      expect(change()).toBe(202);
      expect(ask().state).toBe("overridden");
      await stop(s);
      expect(ask()).toEqual(before);
      await w.rest(() => held(s) !== undefined);
      const hold = "You stopped a request for this part. Send it again, or open the PR.";
      expect([opening(s), held(s), words(s)]).toEqual([[], hold, NEEDS]);
      // The same after a restart.
      const next = w.make();
      setGrantHold(s.db, s.part().id, null);
      next.recover(s.db);
      await w.rest(() => held(s) !== undefined, next);
      expect([opening(s), held(s)]).toEqual([[], hold]);
      // The request goes again and ends, so the opening goes on.
      const writes = [{ path: "repo/src/feature.ts", text: "export const feature = 'works in blue';\n" }];
      s.scenario({ "implement:instruct": [{ writes }], review: [{ review: review([]) }] });
      expect(change()).toBe(202);
      await s.loop.idle(s.task);
      await w.rest(() => s.part().state === "pr_open");
      expect([ask().state, creates(s).length]).toEqual(["overridden", 2]);
    },
    SLOW,
  );

  for (const at of ["run", "checks"] as const)
    test(
      `Tell Claude while the app prepares the opening, then Stop of the ${at}: no PR opens; the click opens it (AC-PRG39)`,
      async () => {
        const s = await reviewed(await multiTask({ forge: true }));
        const w = wire(s);
        const writes = [{ path: "repo/src/feature.ts", text: "export const feature = 'works in blue';\n" }];
        s.scenario({ "implement:instruct": [at === "run" ? HANG : { writes }] });
        if (at === "checks") writeFileSync(join(s.root, "check.ts"), "await Bun.sleep(300_000);");
        const input = { ...version(s), text: "Use blue." } as Parameters<typeof s.loop.instruct>[2];
        expect(s.loop.instruct(s.db, s.task, input).status).toBe(202);
        setGrant(s, true);
        poke(s);
        if (at === "checks") await until(() => s.steps().some((x) => x.kind === "check" && x.state === "running"));
        await stop(s, at === "run");
        await w.rest(() => held(s) !== undefined);
        expect([opening(s), held(s)]).toEqual([[], "You stopped a request for this part. Send it again, or open the PR."]);
        await click(s, w);
      },
      SLOW,
    );

  test(
    "a Stop of the build ends a waiting change of a decision, so the decision is an assumption again (AC-PRG39)",
    async () => {
      const s = await multiTask({ forge: true });
      s.db
        .query(
          `INSERT INTO task_question (task, source, round, ord, text, why, kind, answer_json, answered_at, asked_at, state, part, cause)
          VALUES ($t, 'loop', 1, 1, 'Which color?', 'It shows.', 'choice', '{"choice":1,"text":""}', 2, 1, 'overridden', $p, 'decision')`,
        )
        .run({ t: s.task, p: s.part().id });
      const { id } = s.db.query("SELECT id FROM task_question").get() as { id: number };
      const row = insertStep(s.db, { task: s.task, part: s.part().id, kind: "instruct", item: "I1", state: "waiting" }, Date.now());
      patchStep(s.db, row, { asks: [id] });
      s.db.query("UPDATE task SET state = 'implementing'").run();
      expect(s.loop.stop(s.db, s.task, version(s)).status).toBe(200);
      expect(s.db.query("SELECT state, answer_json, answered_at FROM task_question").get()).toEqual({
        state: "assumed",
        answer_json: null,
        answered_at: null,
      });
      expect(s.steps().at(-1)?.state).toBe("cancelled");
    },
    SLOW,
  );

  test(
    "a Stop during the own review after the commit: the reason names the click, and that click ends the wait (AC-PRG42)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const w = wire(s);
      setGrant(s, true);
      const writes = [{ path: "repo/src/feature.ts", text: "export const feature = 'works again';\n" }];
      s.scenario({ "implement:instruct": [{ writes }], review: [HANG] });
      const input = { ...version(s), text: "Again." } as Parameters<typeof s.loop.instruct>[2];
      expect(s.loop.instruct(s.db, s.task, input).status).toBe(202);
      await until(() => s.steps().some((x) => x.kind === "review" && x.state === "running"));
      await stop(s);
      await w.rest(() => held(s) !== undefined);
      expect([opening(s), held(s)]).toEqual([
        [],
        "The own review of the newest commit was stopped. Click Run the checks again in More to start it, or open the PR.",
      ]);
      s.scenario({ review: [{ review: review([]) }] });
      expect(s.loop.resume(s.db, s.task, { ...version(s), option: "checks", part: s.part().id }).status).toBe(202);
      await s.loop.idle(s.task);
      await w.rest(() => s.part().state === "pr_open");
      expect(creates(s)).toHaveLength(2);
    },
    SLOW,
  );

  for (const [verdict, question, sentence, open] of [
    [
      "question",
      "Must old clients keep working?",
      "The own review has an open question. Answer it in Tell Claude, or open the PR.",
      { questions: ["Must old clients keep working?"] },
    ],
    [
      "unsure",
      "",
      "The own review has a possible blocker that it could not confirm. Look at it, or open the PR.",
      { problems: ["A blocker point in the feature."] },
    ],
  ] as const)
    test(
      `a blocker with the verdict ${verdict} of the check step holds the opening, and the reason brings its text (AC-PRG41, AC-PRG44)`,
      async () => {
        const v = { candidate: 1, verdict, severity: "blocker", reason: "The plan does not say.", evidence: "src/feature.ts:1" };
        const verify = {
          verdicts: [{ ...v, duplicateOf: null, question }],
          coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
        };
        const seq = { review: [{ review: review([point("blocker")]) }, { review: review([]) }], verify: [{ verify }] };
        const s = await reviewed(await multiTask({ forge: true, seq }));
        const w = wire(s);
        setGrant(s, true);
        poke(s);
        await w.rest(() => held(s) !== undefined);
        expect([opening(s), held(s)]).toEqual([[], sentence]);
        const { questions, problems } = grantHoldOf(s.db, s.part()) ?? {};
        expect({ ...(questions && { questions }), ...(problems && { problems }) }).toEqual(open as object);
        await click(s, w);
      },
      SLOW,
    );

  // read: the check of the grant that the work by hand ends. The work comes between it and dueWork, in either sequence.
  for (const [what, read] of [
    ["commits a new file", "leftFiles"],
    ["merges a backup ref", "offCommits"],
  ] as const)
    test(
      `the user ${what} between two reads of the grant: nothing goes out (AC-PRG265)`,
      async () => {
        const s = await reviewed(await multiTask({ forge: true }));
        const w = wire(s);
        // The PR texts are ready, so no text run brings a second check before the opening.
        const deps = { review: s.jobs, settings: s.settings, live: s.live };
        for (const r of taskDto(s.db, s.t()).prs) await startPrText(s.db, deps, s.task, s.part().id, false, r.taskRepo);
        await w.rest();
        const wt = await s.wt();
        writeFileSync(join(wt.repo, "src/late.ts"), "export {};\n");
        const commit = async () => {
          await inTree(wt, "add", "src/late.ts");
          await inTree(wt, "commit", "-q", "-m", "By hand");
        };
        let ref = "";
        if (read === "offCommits") {
          await commit();
          const by = await inTree(wt, "rev-parse", "HEAD");
          ref = `refs/rl/task/${s.task}/backup/off-1-${by.slice(0, 12)}`;
          await inTree(wt, "update-ref", ref, by);
          await inTree(wt, "reset", "-q", "--hard", "HEAD~1");
        }
        const seen = new Set<string>();
        const between = <A extends unknown[], R>(name: string, real: (...a: A) => Promise<R>) => {
          return async (...a: A) => {
            const first = !seen.size;
            const r = await real(...a);
            seen.add(name);
            if (first) await (ref ? inTree(wt, "merge", "-q", ref) : commit());
            return r;
          };
        };
        s.loop.dueWork = between("dueWork", s.loop.dueWork);
        Object.assign(s.loop, { [read]: between(read, s.loop[read] as (...a: Parameters<typeof s.loop.dueWork>) => Promise<unknown>) });
        setGrant(s, true);
        poke(s);
        await w.rest(() => held(s) !== undefined || opening(s).length > 0);
        expect([seen.size, opening(s), creates(s)]).toEqual([2, [], []]);
        // The next check names the click that records the commit.
        poke(s);
        await w.rest();
        expect(held(s)).toStartWith("The checks are not up to date with the newest commit and commands.");
      },
      SLOW,
    );

  test(
    "after a restart between the two pushes the reason names the state of each repository (AC-PRG42)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const row = insertStep(s.db, { task: s.task, part: s.part().id, kind: "push", item: "PROJ/lib" }, Date.now());
      endStep(s.db, row, "ok", {}, Date.now());
      const set = (sql: string) => s.db.query(`UPDATE task_pr SET ${sql} WHERE part = $p`).run({ p: s.part().id });
      set("pushed = head, state = 'pushed'");
      const w = wire(s);
      setGrant(s, true);
      w.grant.recover(s.db);
      await w.rest(() => held(s) !== undefined);
      const start = "The opening stopped before the end.";
      expect(held(s)).toBe(`${start} Branch pushed, no PR: PROJ/lib. Not pushed: PROJ/app. Open the PR to go on.`);
      expect([opening(s), words(s)]).toEqual([["push:PROJ/lib:ok"], NEEDS]);
      set("remote_pr = 7, state = 'pr_open'");
      w.grant.recover(s.db);
      await w.rest();
      expect(held(s)).toBe(`${start} PR open: PROJ/lib. Not pushed: PROJ/app. Open the PR to go on.`);
    },
    SLOW,
  );

  test(
    "after a second failed own review of a repository at one commit, Continue goes on without it; a cancelled one does not count (AC-PRG43)",
    async () => {
      const bad = { exitCode: 3, stderr: "boom" };
      for (const [name, seq] of [
        ["PROJ/lib", [{ review: review([]) }, bad, HANG, bad]],
        ["PROJ/app", [bad, bad, { review: review([]) }]],
      ] as const) {
        const s = await multiTask({ forge: true, seq: { review: [...seq] } });
        s.db.query("UPDATE task_part SET state = 'implementing'").run();
        s.loop.build(s.db, s.task);
        await s.loop.idle(s.task);
        const failed = () => s.flow().filter((f) => f === "review:review:failed").length;
        const first = s.blocked()?.text;
        expect([failed(), first?.startsWith("Needs you: the own review of part 1 failed. ")]).toEqual([1, true]);
        const resume = () => expect(s.loop.resume(s.db, s.task, version(s)).status).toBe(200);
        resume();
        if (name === "PROJ/lib") {
          // The hanging CLI took its entry of seq.
          await until(() => readFileSync(join(s.root, "calls.jsonl"), "utf8").includes("childPid"));
          await stop(s);
          expect(s.flow().at(-1)).toBe("review:review:cancelled");
          resume();
        }
        await s.loop.idle(s.task);
        expect([failed(), s.part().state]).toEqual([2, "implementing"]);
        expect(s.blocked()?.text).toStartWith("Needs you: the own review of part 1 failed again at the same commit. ");
        expect(s.blocked()?.text).toEndWith(` Continue goes on without a complete own review of ${name}.`);
        resume();
        await s.loop.idle(s.task);
        // No third review of this repository. The other one has its review.
        expect([failed(), s.blocked(), s.part().state]).toEqual([2, null, "self_reviewed"]);
        expect(s.flow().filter((f) => f === "review:review:ok")).toHaveLength(1);
        expect(await s.loop.dueWork(s.db, s.task, s.part().id)).toBeNull();
        expect(taskDto(s.db, s.t()).prs.flatMap((r) => (r.noReview ? [`${r.project}/${r.repo}`] : []))).toEqual([name]);
        const w = wire(s);
        setGrant(s, true);
        poke(s);
        await w.rest(() => held(s) !== undefined);
        expect([opening(s), held(s)]).toEqual([
          [],
          `The own review of ${name} failed. The result has no structured output. Look at the change, then open the PR.`,
        ]);
      }
    },
    SLOW,
  );

  test(
    "a failed own review that never reached Claude is no failure that lets Continue go on without a review (AC-PRG43)",
    async () => {
      const bad = { exitCode: 3, stderr: "boom" };
      const s = await multiTask({ forge: true, seq: { review: [bad, bad] } });
      s.db.query("UPDATE task_part SET state = 'implementing'").run();
      s.loop.build(s.db, s.task);
      await s.loop.idle(s.task);
      // The kind of a run whose folder the app could not prepare (jobs.ts).
      s.db.query("UPDATE review_run SET error_kind = 'workspace' WHERE kind = 'review'").run();
      expect(s.loop.resume(s.db, s.task, version(s)).status).toBe(200);
      await s.loop.idle(s.task);
      expect(s.blocked()?.text).toStartWith("Needs you: the own review of part 1 failed. ");
    },
    SLOW,
  );

  for (const how of ["rebase", "detached"] as const)
    test(
      `the grant check leaves a ${how === "rebase" ? "paused rebase" : "detached checkout"} of the user as it is and holds; after its end the PRs open (AC-PRG54)`,
      async () => {
        const s = await reviewed(await multiTask({ forge: true }));
        const wt = await s.wt();
        if (how === "rebase") {
          const t = await remoteCommit(s.m.app, "main", { "src/feature.ts": "conflict\n" });
          await git([`--git-dir=${wt.cache}`, "fetch", "-q", s.m.app.remote, t], { env: wt.env });
          await inTree(wt, "rebase", t).catch(() => "");
        } else await inTree(wt, "checkout", "-q", "--detach");
        const file = join(wt.repo, "src", "feature.ts");
        writeFileSync(file, "half resolved by hand\n");
        const paused = () => existsSync(join(wt.admin, "rebase-merge"));
        const state = async () => [
          await inTree(wt, "status"),
          paused(),
          readFileSync(file, "utf8"),
          s.steps().flatMap((x) => x.detail.notes),
        ];
        const before = await state();
        expect(before.slice(1, 3)).toEqual([how === "rebase", "half resolved by hand\n"]);
        const w = wire(s);
        setGrant(s, true);
        poke(s);
        await w.rest(() => held(s) !== undefined);
        expect([opening(s), held(s)]).toEqual([
          [],
          `The folder of PROJ/app is not on the branch ${BRANCH}. End your work there, then click Run the checks again in More, or open the PR.`,
        ]);
        expect(await state()).toEqual(before);
        if (how === "rebase") await inTree(wt, "rebase", "--abort");
        else await inTree(wt, "checkout", "-q", "-f", BRANCH);
        poke(s);
        await w.rest(() => s.part().state === "pr_open");
        expect(creates(s)).toHaveLength(2);
      },
      SLOW,
    );

  test(
    "a task without a check command: the hold names a click that the server takes, and that click ends the hold (AC-PRG257)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const commands = (c: object[]) => s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({ c: JSON.stringify(c) });
      const w = wire(s);
      setGrant(s, true);
      const holds = async (text: string) => {
        poke(s);
        await w.rest(() => held(s) === text);
      };
      commands([]);
      await holds(
        "The checks are not up to date with the newest commit and commands. Add a check command with Commands of this task in More, then click Run the checks again in More, or open the PR.",
      );
      commands([{ id: "s", name: "install", kind: "setup", argv: [process.execPath, "--version"], timeoutSec: 60 }]);
      await holds("The setup is not up to date. Click Run setup again in More, or open the PR.");
      const again = (option: "checks" | "setup") => s.loop.resume(s.db, s.task, { ...version(s), option, part: s.part().id });
      expect(again("checks")).toMatchObject({ status: 409, error: "This task has no check command." });
      expect(again("setup").status).toBe(202);
      await s.loop.idle(s.task);
      await w.rest(() => held(s) === "No checks ran in PROJ/lib and PROJ/app. Look at the change, then open the PR.");
      expect(opening(s)).toEqual([]);
    },
    SLOW,
  );

  for (const how of ["click", "merge", "pick", "delete"] as const)
    test(
      `a commit on a detached HEAD that is only in a backup ref: the grant holds, and ${how} ends as AC-PRG258 says`,
      async () => {
        const s = await reviewed(await multiTask({ forge: true }));
        const wt = await s.wt();
        await inTree(wt, "switch", "-q", "--detach");
        writeFileSync(join(wt.repo, "src", "hand.ts"), "export const hand = 1;\n");
        await inTree(wt, "add", "src/hand.ts");
        await inTree(wt, "commit", "-qm", "By hand");
        const by = (await inTree(wt, "rev-parse", "HEAD")).trim();
        // The click puts the folder back on its branch.
        await checksAgain(s);
        const ref = `refs/rl/task/${s.task}/backup/off-1-${by.slice(0, 12)}`;
        const w = wire(s);
        setGrant(s, true);
        poke(s);
        await w.rest(() => held(s) !== undefined || s.part().state === "pr_open");
        const text = `The folder of PROJ/app was not on its branch, and its commits are at ${ref} now. To keep them, run git -C "${wt.repo}" merge ${ref}. After that, click Run the checks again in More. To go on without them, open the PR.`;
        expect([opening(s), held(s)]).toEqual([[], text]);
        if (how === "click") return click(s, w);
        if (how === "delete") {
          await inTree(wt, "update-ref", "-d", ref);
          poke(s);
          await w.rest(() => s.part().state === "pr_open");
          expect(creates(s)).toHaveLength(2);
          return;
        }
        await inTree(wt, ...(how === "merge" ? ["merge", "-q", ref] : ["cherry-pick", "--no-ff", "-x", ref]));
        await checksAgain(s);
        // G16 comes first, because the app did not make this commit. After a cherry-pick, the ref counts as before (AC-PRG245).
        const foreign = "Something other than the app changed the commits of PROJ/app. Look at them, then open the PR.";
        await w.rest(() => held(s) === foreign);
        await click(s, w);
        expect(creates(s)).toHaveLength(2);
      },
      SLOW,
    );

  // Runs "Start this part again" while git fails from the reset number n on. n counts the resets to a start commit, and then the first
  // reset on the way back. That is where the app ends: no later command of it runs.
  async function dies(s: M, n: number) {
    const heads = [s.part().head, subRow(s, "lib")?.head as string];
    const spawn = Bun.spawn;
    let resets = 0;
    let dead = false;
    (Bun as { spawn: unknown }).spawn = ((cmd: unknown, o: unknown) => {
      const args = Array.isArray(cmd) && cmd[0] === "git" ? cmd.map(String) : [];
      if (args.includes("reset") && ++resets === n) dead = true;
      if (dead && args.length) throw new Error("The app ended.");
      return (spawn as (a: unknown, b: unknown) => unknown)(cmd, o);
    }) as unknown;
    // The rows never come: the app ends before the transaction.
    s.db.run(
      "CREATE TEMP TRIGGER ends BEFORE INSERT ON main.task_step WHEN NEW.kind = 'commit' AND NEW.item = 'restart' BEGIN SELECT RAISE(ABORT, 'ends'); END",
    );
    const r = await s.loop.restart(s.db, s.task, s.part().id, version(s)).finally(() => ((Bun as { spawn: unknown }).spawn = spawn));
    s.db.run("DROP TRIGGER ends");
    expect([r.status, dead]).toEqual([409, true]);
    // The state of the row when nothing after the reset ran.
    const row = s.steps().at(-1) as { id: number; kind: string; item: string | null };
    expect([row.kind, row.item]).toEqual(["update", "restart"]);
    s.db
      .query(
        "UPDATE task_step SET state = 'running', ended_at = NULL, detail_json = json_set(detail_json, '$.update.result', NULL, '$.notes', json('[]')) WHERE id = $id",
      )
      .run({ id: row.id });
    return heads;
  }

  for (const [n, name] of [
    [1, "before the first reset"],
    [2, "after the reset of the submodule"],
    [3, "after both resets, before the rows"],
  ] as const)
    test(
      `an app end in Start this part again ${name}: the next start puts the commits back (AC-PRG53)`,
      async () => {
        const s = await reviewed(await multiTask({ forge: true }));
        const heads = await dies(s, n);
        const now = async () => [
          await inTree(await s.wt(), "rev-parse", "HEAD"),
          await inTree((await s.tree("lib")).wt as W, "rev-parse", "HEAD"),
        ];
        const at = await now();
        expect([at[1] === heads[1], at[0] === heads[0]]).toEqual([n < 2, n < 3]);
        recoverTasks(s.db, Date.now(), s.dataDir);
        expect(s.blocked()).toMatchObject({ kind: "error", cause: "restart" });
        expect(s.steps().at(-1)?.detail.notes).toEqual(["The app stopped during Start this part again. The part keeps its commits."]);
        expect(s.loop.resume(s.db, s.task, version(s)).status).toBe(200);
        await s.loop.idle(s.task);
        expect([await now(), [s.part().head, subRow(s, "lib")?.head], s.part().state]).toEqual([heads, heads, "self_reviewed"]);
        // Only the app committed, so the grant still opens the PRs.
        const w = wire(s);
        setGrant(s, true);
        poke(s);
        await w.rest(() => s.part().state === "pr_open" || held(s) !== undefined);
        expect([held(s), await remoteHead(s.m.app), await remoteHead(s.m.lib)]).toEqual([undefined, ...heads]);
      },
      SLOW,
    );

  test(
    "Start this part again leaves no guard row, and a refused one keeps the commits and names the patch of the work (AC-PRG53, AC-PRG58)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const wt = await s.wt();
      const heads = [s.part().head, subRow(s, "lib")?.head as string];
      writeFileSync(join(wt.repo, "src/app.ts"), "UNCOMMITTED\n");
      const spawn = Bun.spawn;
      // A push of the part comes between the check and the rows.
      (Bun as { spawn: unknown }).spawn = ((cmd: unknown, o: unknown) => {
        if (Array.isArray(cmd) && cmd.includes("reset") && cmd.includes(s.m.app.base)) s.db.run("UPDATE task_part SET pushed = head");
        return (spawn as (a: unknown, b: unknown) => unknown)(cmd, o);
      }) as unknown;
      const r = await s.loop.restart(s.db, s.task, s.part().id, version(s)).finally(() => ((Bun as { spawn: unknown }).spawn = spawn));
      s.db.run("UPDATE task_part SET pushed = NULL");
      expect(r.status).toBe(409);
      const patch = /The work that was not committed is in the patch (\S+\.patch)\.$/.exec((r as { error: string }).error)?.[1] as string;
      expect(readFileSync(join(taskDir(s.dataDir, s.db, s.task), "patches", patch), "utf8")).toContain("UNCOMMITTED");
      expect([await inTree(wt, "rev-parse", "HEAD"), await inTree((await s.tree("lib")).wt as W, "rev-parse", "HEAD")]).toEqual(heads);
      expect(s.flow().filter((f) => f.startsWith("update:"))).toEqual([]);
      expect((await s.loop.restart(s.db, s.task, s.part().id, version(s))).status).toBe(200);
      expect(s.flow().filter((f) => f.startsWith("update:"))).toEqual([]);
      await s.loop.stop(s.db, s.task, version(s));
      await s.loop.idle(s.task);
    },
    SLOW,
  );
});
