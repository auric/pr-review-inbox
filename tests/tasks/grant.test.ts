// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 6.38, the PR grant "Open the PRs when they are ready": the guards G1 to G16 of tasks/grant.ts and
// the opening without a click. Temp bare remotes, the fake Bitbucket, and the fake CLI. The loop writes the check and review rows. No
// test reaches a forge or starts the real CLI. The route tests are in pr-text.test.ts.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../../src/server/review/git";
import { createGrant } from "../../src/server/tasks/grant";
import { endStep, insertStep, patchStep } from "../../src/server/tasks/implement";
import { NO_POINTS } from "../../src/server/tasks/loop";
import { claimTaskEvents, noteTaskWaits } from "../../src/server/tasks/notify";
import { createPrOpener, EOL_AFTER_CHECKS, STOPPED_OPENING } from "../../src/server/tasks/pr";
import {
  createTaskService,
  grantHoldOf,
  PR_GRANT,
  recoverTasks,
  rowDto,
  setGrantHold,
  setPrGrant,
  taskDto,
} from "../../src/server/tasks/tasks";
import { gitSync, taskDir } from "../../src/server/tasks/worktree";
import { rowStatus } from "../../src/shared/task-status";
import { key, type Reply } from "../support/fake-bitbucket";
import { point, review } from "./loop-fixture";
import * as fixture from "./update-fixture";
import { BRANCH, cleanup, KEY, remoteCommit, SLOW, until } from "./update-fixture";

for (const m of ["tasks/grant", "tasks/pr", "tasks/notify", "tasks/loop", "live"])
  console.log(`grant.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

// The tests of this file run with the grant on, whatever PR_GRANT is.
async function multiTask(o?: Parameters<typeof fixture.multiTask>[0]) {
  const s = await fixture.multiTask(o);
  setPrGrant(s.db, true);
  return s;
}
async function addedTask(o?: Parameters<typeof fixture.addedTask>[0]) {
  const s = await fixture.addedTask(o);
  setPrGrant(s.db, true);
  return s;
}

type S = Awaited<ReturnType<typeof multiTask>> | Awaited<ReturnType<typeof addedTask>>;
type Opener = ReturnType<typeof createPrOpener>;

// The loop runs the checks and the own review of the built part, so its rows are the real ones.
async function reviewed<T extends S>(s: T): Promise<T> {
  s.db.query("UPDATE task_part SET state = 'implementing'").run();
  s.loop.build(s.db, s.task);
  await s.loop.idle(s.task);
  expect([s.part().state, await s.loop.dueWork(s.db, s.task, s.part().id)]).toEqual(["self_reviewed", null]);
  return s;
}

// The wiring of routes.ts. lookup: runs before each read of the server, so also in the pre-flight. matchBase: the line end repair.
function wire(
  s: S,
  o: { lookup?: () => void; matchBase?: () => Promise<void>; openRows?: Opener["openRows"]; opening?: Opener["opening"] } = {},
) {
  const provider = () => {
    o.lookup?.();
    return s.settings.provider();
  };
  const prs = createPrOpener({
    review: s.jobs,
    settings: { ...s.settings, provider },
    live: s.live,
    working: s.loop.running,
    matchBase: o.matchBase ?? s.loop.matchBase,
    syncNow: () => {},
  });
  s.jobs.onStop(() => prs.shutdown());
  const make = () => {
    const g = createGrant({
      review: s.jobs,
      settings: s.settings,
      live: s.live,
      open: () => s.db,
      loop: s.loop,
      prs: { ...prs, ...(o.openRows && { openRows: o.openRows }), ...(o.opening && { opening: o.opening }) },
    });
    s.jobs.onStop(() => g.shutdown());
    return g;
  };
  const grant = make();
  s.live.onTasks((ids) => {
    for (const id of ids) grant.check(id);
  });
  // Until done holds, and then until the grant and its text runs are at rest.
  const rest = async (done?: () => boolean, g = grant) => {
    if (done) await until(done);
    const quiet = () => !s.db.query("SELECT 1 FROM review_run WHERE status = 'running' AND kind = 'describe'").get();
    for (let calm = 0; calm < 3; calm++) {
      // A check that never ends fails the test.
      let ended = false;
      void g.idle(s.task).then(() => {
        ended = true;
      });
      await until(() => ended);
      if (!quiet()) {
        await until(quiet);
        calm = 0;
      }
      await Bun.sleep(30);
    }
  };
  return { prs, grant, make, rest };
}

const setGrant = (s: S, on: boolean) =>
  s.db.query("UPDATE task SET settings_json = json_set(settings_json, '$.autoOpen', json($on))").run({ on: String(on) });
const poke = (s: S) => s.live.broadcast("changed", { tasks: [s.task] });
const creates = (s: S) => s.fake.requests.filter((r) => /^POST \/rest\/api\/1\.0\/projects\/PROJ\/repos\/\w+\/pull-requests$/.test(r));
const opening = (s: S) => s.flow().filter((f) => /^(push|pr):/.test(f));
// The sentence of TaskPartDto.grantHold.
const held = (s: S) => grantHoldOf(s.db, s.part())?.text ?? undefined;
// The words of the Tasks row. The counter counts needsYou.
const words = (s: S) => rowStatus(rowDto(s.db, s.t(), null));
const NEEDS = { text: "Needs you: push and open the PR", needsYou: true };
const OPENS = { text: "Opening the PR", needsYou: false };
const texts = (s: S) => claimTaskEvents(s.db, Date.now(), null).map((e) => e.text);
// The user's click on "Open the PRs". No hold of the grant stops it.
async function click(s: S, w: ReturnType<typeof wire>) {
  const r = await w.prs.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows: allRows(s) });
  await w.prs.idle(s.task);
  expect([r.status, s.part().state, creates(s).length]).toEqual([202, "pr_open", 2]);
}
const events = (db: Database) => db.query("SELECT kind, ref FROM task_event ORDER BY id").all() as { kind: string; ref: string }[];
const remoteHead = (r: { remote: string; env: Record<string, string> }) =>
  git(["--git-dir", r.remote, "rev-parse", "--verify", "-q", `refs/heads/${BRANCH}`], { env: r.env }).then(
    (x) => x.trim(),
    () => null,
  );
const allRows = (s: S) => taskDto(s.db, s.t()).prs.map((r) => ({ taskRepo: r.taskRepo, reviewers: [] as string[] }));

// Records the argv of each git push.
const spyPush = () => {
  const spawn = Bun.spawn;
  const calls: string[][] = [];
  (Bun as { spawn: unknown }).spawn = ((cmd: unknown, o: unknown) => {
    if (Array.isArray(cmd) && cmd[0] === "git" && cmd.includes("push")) calls.push(cmd.map(String));
    return (spawn as (a: unknown, b: unknown) => unknown)(cmd, o);
  }) as unknown;
  return { calls, restore: () => ((Bun as { spawn: unknown }).spawn = spawn) };
};

describe("the PR grant (spec.md section 6.38)", () => {
  test(
    "each guard alone stops the opening, and without it the app opens (AC-PRG4 to AC-PRG12, AC-PRG30, AC-PRG33 to AC-PRG35, AC-PRG39 to AC-PRG42)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const part = s.part().id;
      // The stand-in for the opener: the guard that let the call through.
      const through: string[] = [];
      let now = "";
      const openRows: Opener["openRows"] = async () => {
        through.push(now);
        return { status: 409, error: "The test stops here." } as Awaited<ReturnType<Opener["openRows"]>>;
      };
      let clicked = false;
      const w = wire(s, { openRows, opening: () => clicked });
      const run = (sql: string, args: Record<string, string | number | null> = {}) => {
        s.db.query(sql).run(args);
      };
      const step = (
        kind: "implement" | "push" | "pr" | "instruct" | "question" | "commit",
        state: "running" | "ok" | "failed" | "cancelled",
        detail: Parameters<typeof patchStep>[2] = {},
      ) => patchStep(s.db, insertStep(s.db, { task: s.task, part, kind, item: "x", state }), detail);
      // The part of the detail that the guard reads.
      const ended = (result: "no_change" | "done") =>
        ({ instruct: { text: "Why?", part, blockedBefore: null, result } }) as unknown as Parameters<typeof patchStep>[2];
      const last = (s.db.query("SELECT MAX(id) AS id FROM task_step").get() as { id: number }).id;
      // The row of asks.ts assume.
      const assume = (source: "loop" | "interview", p: number | null) =>
        run(
          `INSERT INTO task_question (task, source, round, ord, text, why, kind, asked_at, state, part, cause)
          VALUES ($t, $source, 1, 1, 'Which color?', 'It shows.', 'choice', 1, 'assumed', $p, 'decision')`,
          { t: s.task, source, p },
        );
      const { base } = s.db.query("SELECT base_commit AS base FROM task_part").get() as { base: string | null };
      const dropSteps = () => run("DELETE FROM task_step WHERE id > $last", { last });
      const gate = s.db.query("SELECT id, detail_json AS d FROM task_step WHERE item = 'checks' ORDER BY id DESC").get() as {
        id: number;
        d: string;
      };
      const setGate = (d: string) => run("UPDATE task_step SET detail_json = $d WHERE id = $id", { id: gate.id, d });
      const reason = JSON.stringify({ kind: "question", step: null, text: "Why?" });
      const text = "UPDATE review_run SET status = $s WHERE id = (SELECT MAX(id) FROM review_run WHERE kind = 'describe')";
      const lib = "UPDATE task_pr SET pushed = $v WHERE part = $p";
      const { head } = s.part();
      const { commands } = s.db.query("SELECT commands_json AS commands FROM repo_task_settings").get() as { commands: string };
      const setup = { id: "s", name: "install", kind: "setup", argv: [process.execPath, "--version"], timeoutSec: 60 };
      // G12: an item of the own review of the main repository.
      const mainRun = `(SELECT id FROM review_run WHERE kind = 'review' AND idem_key LIKE '%:review:${head}:%')`;
      const item = (payload: object, status = "new") =>
        run(`INSERT INTO review_item (run, kind, payload_json, body, status) VALUES (${mainRun}, 'finding', $p, 'x', $status)`, {
          p: JSON.stringify({ ...point("blocker"), ...payload }),
          status,
        });
      const ask = (status: string) =>
        run(`INSERT INTO review_item (run, kind, payload_json, body, status) VALUES (${mainRun}, 'question', $p, 'x', $status)`, {
          p: JSON.stringify({ text: "Must old clients keep working?", why: "The plan does not say." }),
          status,
        });
      const dropItems = () => run("DELETE FROM review_item");
      const lost = join((await s.wt()).repo, "src/gen.ts");
      const write = () => writeFileSync(lost, "export {};\n");
      const checksDue =
        "The checks are not up to date with the newest commit and commands. Click Run the checks again in More, or open the PR.";
      const cut = "The opening stopped before the end. Not pushed: PROJ/lib and PROJ/app. Open the PR to go on.";
      const onServer = "A branch of this part is on the server already. Look at the change, then open the PR.";
      const stopped = "You stopped a request for this part. Send it again, or open the PR.";
      const unsettled = (what: string) => `The own review has a possible ${what} that it could not confirm. Look at it, or open the PR.`;
      const incomplete = "The own review of this part is not complete. Look at the change, then open the PR.";
      // The last value: the sentence of TaskPartDto.grantHold.
      const guards: [string, () => void, () => void, string?][] = [
        ["G1 grant", () => setGrant(s, false), () => setGrant(s, true)],
        ["G1 task state", () => run("UPDATE task SET state = 'ready'"), () => run("UPDATE task SET state = 'implementing'")],
        ["G1 task reason", () => run("UPDATE task SET blocked_json = $r", { r: reason }), () => run("UPDATE task SET blocked_json = NULL")],
        [
          "G1 part reason",
          () => run("UPDATE task_part SET blocked_json = $r", { r: reason }),
          () => run("UPDATE task_part SET blocked_json = NULL"),
        ],
        // A row that failed to open earlier: its wait is "open-failed".
        [
          "G2 wait",
          () => run("UPDATE task_pr SET error = 'It failed.', state = 'failed' WHERE part = $p", { p: part }),
          () => run("UPDATE task_pr SET error = NULL, state = 'changed' WHERE part = $p", { p: part }),
        ],
        ["G3 step", () => step("implement", "running"), dropSteps],
        // jenkins-logs.md section 4: a look at a red build is a wait for its end, and no hold.
        ["G3 look", () => step("question", "running"), dropSteps],
        ["G4 push", () => step("push", "failed", { notes: ["No."] }), dropSteps, cut],
        ["G4 pr", () => step("pr", "failed", { notes: ["No."] }), dropSteps, cut],
        ["G14 cancelled request", () => step("instruct", "cancelled"), dropSteps, stopped],
        ["G14 undone request", () => step("instruct", "ok", { undone: true }), dropSteps, stopped],
        [
          "G14 failed request",
          () => step("instruct", "failed"),
          dropSteps,
          "A request for this part did not finish. Send it again, or open the PR.",
        ],
        ["G5 checks", () => setGate(JSON.stringify({ ...JSON.parse(gate.d), head: "0".repeat(40) })), () => setGate(gate.d), checksDue],
        // The checks stay green at the head, so only the GO check of the loop sees these two.
        [
          "G5 own review",
          () => run("UPDATE task_step SET state = 'cancelled' WHERE kind = 'review'"),
          () => run("UPDATE task_step SET state = 'ok' WHERE kind = 'review'"),
          "The own review of the newest commit did not end. Click Run the checks again in More to start it, or open the PR.",
        ],
        [
          "G5 setup",
          () => run("UPDATE repo_task_settings SET commands_json = $c", { c: JSON.stringify([...JSON.parse(commands), setup]) }),
          () => run("UPDATE repo_task_settings SET commands_json = $c", { c: commands }),
          "The setup is not up to date. Click Run the checks again in More, or open the PR.",
        ],
        // AC-PRG45: HEAD is a commit that the row does not hold.
        [
          "G5 part head",
          () => run("UPDATE task_part SET head = $h", { h: "1".repeat(40) }),
          () => run("UPDATE task_part SET head = $h", { h: head }),
          checksDue,
        ],
        [
          "G14 request without a change",
          () => step("instruct", "ok", ended("no_change")),
          dropSteps,
          "Claude changed no file for your last request. Look at the answer, or open the PR.",
        ],
        [
          "G15 lower PR declined",
          () => {
            run(
              `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
              VALUES ($t, 2, 'single', 'Low', 'feature/low', 'main', 'declined', 1, 1)`,
              { t: s.task },
            );
            run("UPDATE task_part SET base_branch = 'feature/low', after_part = (SELECT id FROM task_part WHERE ord = 2) WHERE id = $p", {
              p: part,
            });
          },
          () => {
            run("UPDATE task_part SET base_branch = 'main', after_part = NULL");
            run("DELETE FROM task_part WHERE ord = 2");
          },
          "The PR of the part below this one was declined. Look at that part first, or open the PR.",
        ],
        [
          "G6 assumed",
          () => assume("loop", part),
          () => run("DELETE FROM task_question"),
          "Claude made a decision during the build. Look at it, then open the PR.",
        ],
        [
          "G7 newer base",
          () => step("implement", "ok", { needsBase: { reason: "It needs the new API." } }),
          dropSteps,
          "Claude asked for a newer base. Update from the base branch, or open the PR.",
        ],
        // AC-PRG48: the update of another part brings no base to this one.
        [
          "G7 update of another part",
          () => {
            step("implement", "ok", { needsBase: { reason: "It needs the new API." } });
            run(
              `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
              VALUES ($t, 2, 'single', 'Two', 'feature/two', 'main', 'pr_open', 1, 1)`,
              { t: s.task },
            );
            const two = (s.db.query("SELECT id FROM task_part WHERE ord = 2").get() as { id: number }).id;
            insertStep(s.db, { task: s.task, part: two, kind: "update", item: "U1", state: "ok" });
          },
          () => {
            dropSteps();
            run("DELETE FROM task_part WHERE ord = 2");
          },
          "Claude asked for a newer base. Update from the base branch, or open the PR.",
        ],
        [
          "G11 moved plan task",
          () =>
            run(
              `INSERT INTO task_external (task, part, ord, kind, title, plan_task, state, created_at)
              VALUES ($t, (SELECT ord FROM task_part), 1, 'manual', 'Set the secret', 'T1.1', 'done', 1)`,
              { t: s.task },
            ),
          () => run("DELETE FROM task_external"),
          "Claude moved a plan task to your checklist. Look at it, then open the PR.",
        ],
        [
          "G16 commit of someone else",
          () => step("commit", "ok", { foreign: ["PROJ/lib"] }),
          dropSteps,
          "Something other than the app changed the commits of PROJ/lib. Look at them, then open the PR.",
        ],
        // The review of the main repository ran at another commit. GO starts no review for it.
        [
          "G12 head without a review",
          () =>
            run(`UPDATE review_run SET idem_key = replace(idem_key, $h, $x) WHERE id = ${mainRun}`, { h: `${head}`, x: "2".repeat(40) }),
          () => run("UPDATE review_run SET idem_key = replace(idem_key, $x, $h)", { h: `${head}`, x: "2".repeat(40) }),
          "No own review covers the newest commit. Look at the change, then open the PR.",
        ],
        [
          "G12 incomplete run",
          () => run("UPDATE review_run SET status = 'incomplete' WHERE kind = 'review'"),
          () => run("UPDATE review_run SET status = 'completed' WHERE kind = 'review'"),
          incomplete,
        ],
        ["G12 no verdict", () => item({ severity: "major" }), dropItems, unsettled("problem")],
        // The stored form of judge.ts capOf: an unsure point is minor, and finderSeverity keeps the severity of the finder.
        [
          "G12 unsure blocker of the finder",
          () => item({ severity: "minor", finderSeverity: "blocker", verify: { verdict: "unsure", severity: "minor" } }),
          dropItems,
          unsettled("blocker"),
        ],
        [
          "G12 unsure major point of the check",
          () => item({ severity: "minor", verify: { verdict: "unsure", severity: "major" } }),
          dropItems,
          unsettled("problem"),
        ],
        [
          "G12 without fixes",
          () => item({ verify: { verdict: "confirmed" }, skipFix: true }),
          dropItems,
          "You went on without fixes for some review points. Look at them, then open the PR.",
        ],
        [
          "G12 open question",
          () => ask("new"),
          dropItems,
          "The own review has an open question. Answer it in Tell Claude, or open the PR.",
        ],
        // The checks saw the file, and it is gone now.
        [
          "G13 file that is gone",
          () => setGate(JSON.stringify({ ...JSON.parse(gate.d), newFiles: ["src/gen.ts", "src/feature.ts"] })),
          () => setGate(gate.d),
          "The checks used a new file that is not in the commit: src/gen.ts. The PR will not have it. If it belongs to the change, tell Claude to add it. If not, open the PR.",
        ],
        // The file came after the last checks.
        [
          "G13 file outside the commit",
          write,
          () => rmSync(lost),
          "The checks used a new file that is not in the commit: src/gen.ts. The PR will not have it. If it belongs to the change, tell Claude to add it. If not, open the PR.",
        ],
        ["G8 main pushed", () => run("UPDATE task_part SET pushed = head"), () => run("UPDATE task_part SET pushed = NULL"), onServer],
        ["G8 submodule pushed", () => run(lib, { v: "0".repeat(40), p: part }), () => run(lib, { v: null, p: part }), onServer],
        [
          "G8 no own commit",
          () => run("UPDATE task_part SET base_commit = head"),
          () => run("UPDATE task_part SET base_commit = $base", { base }),
          "A repository of this part has no change to push. Look at the change, then open the PR.",
        ],
        [
          "G10 no command ran",
          () => {
            const d = JSON.parse(gate.d);
            setGate(JSON.stringify({ ...d, commands: d.commands.map((c: object) => ({ ...c, skipped: true })) }));
          },
          () => setGate(gate.d),
          "No checks ran in PROJ/lib and PROJ/app. Look at the change, then open the PR.",
        ],
      ];
      for (const [name, on, off, hold] of guards) {
        now = name;
        setGrant(s, true);
        on();
        poke(s);
        await w.rest();
        expect([name, held(s)]).toEqual([name, hold]);
        // AC-PRG38: a hold is "Needs you" in the Tasks row, the counter, and the notices.
        if (hold) expect([name, words(s)]).toEqual([name, NEEDS]);
        off();
      }
      expect(through).toEqual([]);

      // Control: without a guard the call goes through. AC-PRG9: a decision of the interview does not count. The same for a minor point
      // without a confirmation, a blocker that the check settled, a blocker or a question that the user settled, a new file of the checks,
      // a request with nothing to fix, a stopped request before a newer one, and a look that ended in any way (AC-JL10).
      assume("interview", null);
      item({ severity: "minor" });
      item({}, "discarded");
      item({ verify: { verdict: "unsure" } }, "discarded");
      item({ verify: { verdict: "unsure" } }, "accepted");
      item({ severity: "minor", verify: { verdict: "unsure", severity: "minor" } });
      item({ demoted: true, verify: { verdict: "refuted", severity: "blocker" } });
      item({ severity: "minor", finderSeverity: "blocker", verify: { verdict: "confirmed", severity: "minor" } });
      ask("discarded");
      ask("accepted");
      step("instruct", "cancelled");
      step("instruct", "ok", ended("no_change"));
      step("instruct", "ok", ended("done"));
      step("instruct", "cancelled", { notes: [NO_POINTS] });
      for (const state of ["ok", "failed", "cancelled"] as const) step("question", state);
      write();
      setGate(JSON.stringify({ ...JSON.parse(gate.d), madeNew: ["src/gen.ts"] }));
      now = "control";
      poke(s);
      await w.rest(() => through.includes("control"));
      expect(through).toContain("control");
      // A refusal without a failed step has its own sentence.
      expect(held(s)).toBe("The app did not open the PR. The test stops here.");

      // G9: a text run of the head works again.
      through.length = 0;
      now = "G9 text run";
      run(text, { s: "running" });
      poke(s);
      await w.grant.idle(s.task);
      expect(through).toEqual([]);
      expect(words(s)).toEqual(OPENS);
      // The end of the grant gives the wait back.
      setGrant(s, false);
      expect(words(s)).toEqual(NEEDS);
      setGrant(s, true);
      run(text, { s: "failed" });

      // G3: the driver of the loop.
      now = "G3 driver";
      const running = s.loop.running;
      s.loop.running = () => true;
      poke(s);
      await w.rest();
      s.loop.running = running;

      // G3: the user's click opens the PRs now.
      now = "G3 click";
      clicked = true;
      poke(s);
      await w.rest();
      clicked = false;

      // AC-PRG8: a follow-up stopped after its commit. The part is self-reviewed, and the checks saw an older commit.
      now = "G5 follow-up";
      await (s as Awaited<ReturnType<typeof multiTask>>).commitMore({ "src/feature.ts": "export const feature = 'works again';\n" });
      expect(s.part().state).toBe("self_reviewed");
      poke(s);
      await w.rest();
      expect(through).toEqual([]);
      expect(opening(s)).toEqual([]);
    },
    SLOW,
  );

  test(
    "without the tick nothing is pushed; with it the app pushes and opens one PR per repository once, the submodule first",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      // AC-PRG14: each repository has its own reviewers, read at the opening.
      for (const [repo, slug] of [
        ["lib", "bob"],
        ["app", "carol"],
      ])
        s.db
          .query(
            `INSERT INTO pull_request (project, repo, pr_id, title, description, author_slug, author_name, my_role, state, updated_date,
              on_dashboard, followed, reviewers_json) VALUES ('PROJ', $repo, 1, 'Old', '', 'u', 'U', 'AUTHOR', 'MERGED', 1, 0, 0, $r)`,
          )
          .run({ repo: repo as string, r: JSON.stringify([{ slug, name: slug, login: slug, status: "UNAPPROVED" }]) });
      const w = wire(s);
      const spy = spyPush();
      try {
        poke(s);
        await w.rest();
        expect([spy.calls.length, creates(s).length, opening(s).length]).toEqual([0, 0, 0]);
        // Without the tick, the part tells that it waits for its PR.
        expect(events(s.db)).toEqual([{ kind: "part_ready", ref: `${s.part().id}@${s.part().head}` }]);
        s.db.query("DELETE FROM task_event").run();

        setGrant(s, true);
        poke(s);
        await w.rest(() => s.part().state === "pr_open");
      } finally {
        spy.restore();
      }
      // The sha of the lease and of the refspec: the commit that the checks saw.
      expect(spy.calls.map((a) => (a.includes(s.m.lib.remote) ? "lib" : "app"))).toEqual(["lib", "app"]);
      for (const a of spy.calls) {
        expect(a).toContain(`--force-with-lease=refs/heads/${BRANCH}:`);
        expect(a.some((x) => x.startsWith("+") || x === "--force" || x === "-f")).toBe(false);
      }
      expect(opening(s)).toEqual(["push:PROJ/lib:ok", "push:PROJ/app:ok", "pr:PROJ/lib:ok", "pr:PROJ/app:ok"]);
      expect(creates(s).map((c) => c.split("/").at(-2))).toEqual(["lib", "app"]);
      expect(await remoteHead(s.m.app)).toBe(s.part().head);
      const sent = [s.m.forges.lib, s.m.forges.app].map((f) => f?.writes[0]?.body.reviewers?.map((r) => r.user.name));
      expect(sent).toEqual([["bob"], ["carol"]]);
      expect([s.t().state, s.part().state]).toEqual(["ready", "pr_open"]);
      // AC-PRG3 and AC-PRG28: one notice for the PR, and none that the part waits for its PR.
      expect(events(s.db)).toEqual([{ kind: "part_ready", ref: `opened|${s.part().id}` }]);
      expect(claimTaskEvents(s.db, Date.now(), null).map((e) => e.text)).toEqual(["The app opened the PR of part 1 of 1."]);

      // Off by default for all later work: a new commit is not pushed, and nothing opens again.
      const head = s.part().head;
      await s.commitMore({ "src/feature.ts": "export const feature = 'works again';\n" });
      poke(s);
      await w.rest();
      expect([await remoteHead(s.m.app), creates(s).length]).toEqual([head, 2]);
    },
    SLOW,
  );

  test(
    "AC-PRG66: while the switch is off, a stored grant opens nothing, also after a restart, and the part waits for the click",
    async () => {
      expect(PR_GRANT).toBe(false);
      const s = await reviewed(await multiTask({ forge: true }));
      const w = wire(s);
      setPrGrant(s.db, false);
      setGrant(s, true);
      poke(s);
      await w.rest();
      const again = w.make();
      again.recover(s.db);
      await w.rest(undefined, again);
      expect([opening(s), creates(s), await remoteHead(s.m.app), held(s), words(s)]).toEqual([[], [], null, undefined, NEEDS]);
      expect(taskDto(s.db, s.t()).settings.autoOpen).toBeUndefined();
      expect(events(s.db).map((e) => e.kind)).toEqual(["part_ready"]);
      // The control: the same task with the switch on.
      setPrGrant(s.db, true);
      poke(s);
      await w.rest(() => s.part().state === "pr_open");
      expect(creates(s)).toHaveLength(2);
    },
    SLOW,
  );

  test(
    "a revoke, a Stop, or another change during the pre-flight pushes nothing and writes no step (AC-PRG15, AC-PRG20)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      let act: (() => { status: number }) | null = null;
      let late: (() => { status: number }) | null = null;
      const w = wire(s, {
        lookup: () => {
          const f = act;
          act = null;
          if (f) expect(f().status).toBe(200);
        },
        matchBase: async () => {
          const f = late;
          late = null;
          if (f) expect(f().status).toBe(200);
        },
      });
      const service = createTaskService({ review: s.jobs, settings: s.settings, live: s.live } as Parameters<typeof createTaskService>[0]);
      const version = () => ({ version: s.t().version });

      setGrant(s, true);
      const locks: boolean[][] = [];
      const look = () => locks.push([w.prs.opening(s.task), w.prs.locks(s.task)]);
      act = () => {
        look();
        return service.endGrant(s.db, s.task, version()) as { status: number };
      };
      poke(s);
      await w.rest(() => act === null);
      expect([act, creates(s), opening(s), await remoteHead(s.m.lib), await remoteHead(s.m.app)]).toEqual([null, [], [], null, null]);
      expect(JSON.parse(s.t().settings_json).autoOpen).toBe(false);

      // A revoke after the pre-flight, during the line end repair.
      setGrant(s, true);
      late = () => {
        look();
        return service.endGrant(s.db, s.task, version()) as { status: number };
      };
      poke(s);
      await w.rest(() => late === null);
      // AC-PRG72: a click of the user goes first in the pre-flight of the grant only.
      expect(locks).toEqual([
        [true, false],
        [true, true],
      ]);
      expect([late, creates(s), opening(s), await remoteHead(s.m.lib)]).toEqual([null, [], [], null]);

      setGrant(s, true);
      act = () => s.loop.stop(s.db, s.task, version()) as { status: number };
      poke(s);
      await w.rest(() => act === null);
      expect([act, s.t().state, creates(s), opening(s), await remoteHead(s.m.lib)]).toEqual([null, "stopped", [], [], null]);

      // The app stops during the pre-flight.
      s.db.query("UPDATE task SET state = 'implementing', stopped_from = NULL").run();
      act = () => {
        void w.grant.shutdown();
        return { status: 200 };
      };
      poke(s);
      await w.rest(() => act === null);
      expect([act, creates(s), opening(s), await remoteHead(s.m.lib)]).toEqual([null, [], [], null]);
    },
    SLOW,
  );

  test(
    "a branch with a foreign commit refuses with a failed push step and no second try; our own commit counts as pushed after a restart",
    async () => {
      const s = await multiTask({ forge: true });
      setGrant(s, true);
      await reviewed(s);
      const w = wire(s);
      const { lib, app } = s.m;
      const ref = (r: typeof lib, args: string[]) => git(["--git-dir", r.remote, "update-ref", ...args], { env: r.env });
      await ref(app, [`refs/heads/${BRANCH}`, app.base]);
      poke(s);
      await w.rest(() => opening(s).includes("push:PROJ/app:failed"));
      expect(opening(s)).toEqual(["push:PROJ/app:failed"]);
      const row = taskDto(s.db, s.t()).prs.find((r) => r.repo === "app");
      expect(row?.error).toContain(BRANCH);
      expect(row?.error).not.toContain("Needs you");
      expect([await remoteHead(app), await remoteHead(lib), creates(s)]).toEqual([app.base, null, []]);
      // AC-PRG28: one notice, and the row has the sentence.
      expect(texts(s)).toEqual(["The app could not open a PR of part 1 of 1."]);
      expect(held(s)).toBeUndefined();
      expect(words(s)).toEqual({ text: "Needs you: a PR did not open", needsYou: true });
      // AC-PRG16: the button is the only way after the one try.
      poke(s);
      await w.rest();
      expect(opening(s)).toHaveLength(1);
      // A restart and the end of the grant add no notice for this head.
      const again = w.make();
      again.recover(s.db);
      await w.rest(undefined, again);
      setGrant(s, false);
      noteTaskWaits(s.db, [s.task], Date.now(), { me: null });
      expect(events(s.db).map((e) => e.ref)).toEqual([`failed|${s.part().id}@${s.part().head}`]);
      setGrant(s, true);

      // The app stopped after the server took both pushes, before it wrote a step.
      s.db.query("DELETE FROM task_step WHERE kind = 'push'").run();
      const heads = Object.fromEntries(taskDto(s.db, s.t()).prs.map((r) => [r.repo, r.head as string]));
      for (const [r, x] of [
        [lib, "lib"],
        [app, "app"],
      ] as const) {
        const tree = x === "lib" ? (await s.tree("lib")).wt : await s.wt();
        await git([`--git-dir=${tree?.admin}`, "push", "-q", "-f", r.remote, `${heads[x]}:refs/heads/${BRANCH}`], { env: r.env });
      }
      await w.grant.shutdown();
      const spy = spyPush();
      const next = w.make();
      try {
        setGrantHold(s.db, s.part().id, null);
        next.recover(s.db);
        await w.rest(() => s.part().state === "pr_open", next);
      } finally {
        spy.restore();
      }
      expect(spy.calls).toEqual([]);
      expect(creates(s)).toHaveLength(2);
      expect(s.part().state).toBe("pr_open");
    },
    SLOW,
  );

  test(
    "a create that the server refuses is one try; the click then opens the PR (AC-PRG16)",
    async () => {
      const s = await multiTask({ forge: true });
      setGrant(s, true);
      await reviewed(s);
      const w = wire(s);
      const url = "/rest/api/1.0/projects/PROJ/repos/app/pull-requests";
      const post = s.fake.routes[key("POST", url)];
      s.fake.routes[key("POST", url)] = { status: 400, body: { errors: [{ message: "No." }] } };
      for (let i = 0; i < 3; i++) {
        poke(s);
        await w.rest(() => opening(s).includes("pr:PROJ/app:failed"));
      }
      expect(creates(s).filter((c) => c.includes("/app/"))).toHaveLength(1);
      expect(opening(s).at(-1)).toBe("pr:PROJ/app:failed");
      // The task waits for the click again.
      expect(texts(s)).toEqual(["The app could not open a PR of part 1 of 1."]);

      if (post) s.fake.routes[key("POST", url)] = post;
      const rows = allRows(s);
      expect((await w.prs.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows })).status).toBe(202);
      await w.prs.idle(s.task);
      expect(s.part().state).toBe("pr_open");
    },
    SLOW,
  );

  test(
    "a line end commit during the opening stops every push; the click pushes it (AC-PRG32)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      let repairs = 0;
      // The stand-in for the repair: it commits once, as loop.matchBase can.
      const matchBase = async () => {
        if (repairs++ === 0)
          await s.commitMore({ "src/feature.ts": "export const feature = 'works'; \n" }, `${KEY}: Match the line endings`);
      };
      const w = wire(s, { matchBase });
      const checked = s.part().head;
      setGrant(s, true);
      for (let i = 0; i < 2; i++) {
        poke(s);
        await w.rest(() => opening(s).includes("push:PROJ/app:failed"));
      }
      expect(s.part().head).not.toBe(checked);
      expect(opening(s)).toEqual(["push:PROJ/app:failed"]);
      expect(taskDto(s.db, s.t()).prs.find((r) => r.repo === "app")?.error).toBe(EOL_AFTER_CHECKS);
      expect(held(s)).toBe(EOL_AFTER_CHECKS);
      expect([await remoteHead(s.m.lib), await remoteHead(s.m.app), creates(s), repairs]).toEqual([null, null, [], 1]);

      const rows = allRows(s);
      expect((await w.prs.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows })).status).toBe(202);
      await w.prs.idle(s.task);
      expect(await remoteHead(s.m.app)).toBe(s.part().head);
      expect(creates(s)).toHaveLength(2);
    },
    SLOW,
  );

  test(
    "a changed added repository has no checks: no push, no step, the reason, and one notice (AC-PRG30, AC-PRG31)",
    async () => {
      const s = await addedTask({ built: true });
      setGrant(s, true);
      await reviewed(s);
      // AC-PRG28: the build ended, and no notice says that the part waits for the user.
      expect(events(s.db)).toEqual([]);
      const w = wire(s);
      for (let i = 0; i < 2; i++) {
        poke(s);
        await w.rest(() => held(s) !== undefined);
      }
      expect([creates(s), opening(s)]).toEqual([[], []]);
      expect(await remoteHead(s.lib)).toBeNull();
      expect(held(s)).toBe("No checks ran in PROJ/lib. Look at the change, then open the PR.");
      expect(grantHoldOf(s.db, { ...s.part(), head: "0".repeat(40) })).toBeNull();
      expect(grantHoldOf(s.db, { ...s.part(), state: "pr_open" })).toBeNull();
      expect(events(s.db)).toEqual([{ kind: "part_ready", ref: `${s.part().id}@${s.part().head}` }]);
    },
    SLOW,
  );

  test(
    "a Stop during the pushes ends the opening, also with a Continue before the next push; the reason survives a restart (AC-PRG36)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const did: number[] = [];
      const real = s.jobs.taskRemote;
      s.jobs.taskRemote = (async (p: string, r: string) => {
        const version = () => ({ version: s.t().version });
        // The push of app reads its remote. The next one is its create.
        if (!did.length && opening(s).includes("push:PROJ/lib:ok"))
          did.push(s.loop.stop(s.db, s.task, version()).status, s.loop.resume(s.db, s.task, version()).status);
        return real(p, r);
      }) as typeof real;
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => did.length === 2 && opening(s).length > 2);
      await s.loop.idle(s.task);
      await w.rest();
      expect(did).toEqual([200, 200]);
      expect([creates(s), opening(s)]).toEqual([[], ["push:PROJ/lib:ok", "push:PROJ/app:ok", "push:PROJ/app:failed"]]);
      expect([s.t().state, s.part().state]).toEqual(["implementing", "self_reviewed"]);
      expect(held(s)).toBe(STOPPED_OPENING);
      const next = w.make();
      setGrantHold(s.db, s.part().id, null);
      next.recover(s.db);
      await w.rest(undefined, next);
      expect(held(s)).toBe(STOPPED_OPENING);
      expect(creates(s)).toEqual([]);
      await click(s, w);
      expect(held(s)).toBeUndefined();
    },
    SLOW,
  );

  test(
    "a Stop before the next push pushes nothing more (AC-PRG36)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      let status = 0;
      // The end of the step of the first push sends a change notice before the second push starts.
      s.live.onTasks(() => {
        if (!status && opening(s).includes("push:PROJ/lib:ok")) status = s.loop.stop(s.db, s.task, { version: s.t().version }).status;
      });
      const w = wire(s);
      const spy = spyPush();
      try {
        setGrant(s, true);
        poke(s);
        await w.rest(() => status !== 0 && opening(s).length > 1);
      } finally {
        spy.restore();
      }
      expect([status, s.t().state, spy.calls.length]).toEqual([200, "stopped", 1]);
      expect([await remoteHead(s.m.app), creates(s)]).toEqual([null, []]);
      expect(opening(s)).toEqual(["push:PROJ/lib:ok", "push:PROJ/app:failed"]);
    },
    SLOW,
  );

  test(
    "a commit during the pushes ends the opening before the first create (AC-PRG36)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const checked = s.part().head;
      let done = false;
      const real = s.jobs.taskRemote;
      s.jobs.taskRemote = (async (p: string, r: string) => {
        if (!done && opening(s).includes("push:PROJ/lib:ok")) {
          done = true;
          await s.commitMore({ "src/feature.ts": "export const feature = 'works again';\n" });
        }
        return real(p, r);
      }) as typeof real;
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => opening(s).length > 2);
      expect(s.part().head).not.toBe(checked);
      expect(await remoteHead(s.m.app)).toBe(checked);
      expect([creates(s), opening(s)]).toEqual([[], ["push:PROJ/lib:ok", "push:PROJ/app:ok", "push:PROJ/app:failed"]]);
      expect(held(s)).toBe(STOPPED_OPENING);
    },
    SLOW,
  );

  test(
    "a file of Claude's Bash that no commit holds stops the opening, also after a restart; the click opens the PR (AC-PRG33)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      writeFileSync(
        join(s.root, "check.ts"),
        `import { existsSync, existsSync } from "node:fs";
        const ok = existsSync("src/gen.ts");
        console.log(ok ? "1 pass" : "FAIL no src/gen.ts");
        process.exit(ok ? 0 : 1);`,
      );
      s.db.run("UPDATE repo_task_settings SET shell_mode = 'unrestricted'");
      const files = [{ path: "repo/src/gen.ts", text: "export {};\n" }];
      const writes = [{ path: "repo/src/feature.ts", text: "import './gen';\nexport const feature = 'works';\n" }];
      s.scenario({ "implement:instruct": [{ bash: [{ command: "bun gen.ts", files }], writes }] });
      const r = s.loop.instruct(s.db, s.task, { version: s.t().version, text: "Generate it." } as Parameters<typeof s.loop.instruct>[2]);
      expect(r.status).toBe(202);
      await s.loop.idle(s.task);
      // The checks were green, and nothing of the loop is left to do.
      expect([s.part().state, await s.loop.dueWork(s.db, s.task, s.part().id)]).toEqual(["self_reviewed", null]);
      const w = wire(s);
      setGrant(s, true);
      const hold =
        "The checks used a new file that is not in the commit: src/gen.ts. The PR will not have it. If it belongs to the change, tell Claude to add it. If not, open the PR.";
      poke(s);
      await w.rest(() => held(s) !== undefined);
      expect([opening(s), held(s)]).toEqual([[], hold]);
      const { folder } = grantHoldOf(s.db, s.part()) ?? {};
      expect(existsSync(join(folder ?? "", "src/gen.ts"))).toBe(true);
      // The checks were green with the file, so its end does not end the hold.
      rmSync(join((await s.wt()).repo, "src/gen.ts"));
      const next = w.make();
      setGrantHold(s.db, s.part().id, null);
      next.recover(s.db);
      await w.rest(() => held(s) !== undefined, next);
      expect([opening(s), held(s)]).toEqual([[], hold]);
      // New checks without the file end it.
      writeFileSync(join(s.root, "check.ts"), 'console.log("1 pass");');
      expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "checks", part: s.part().id }).status).toBe(202);
      await s.loop.idle(s.task);
      await w.rest(() => s.part().state === "pr_open");
      expect(opening(s)).toHaveLength(4);
    },
    SLOW,
  );

  test(
    "an own review whose check step gave no verdict stops the opening and starts no new review (AC-PRG34)",
    async () => {
      const found = [{ review: review([point("blocker")]) }, { review: review([]) }];
      const s = await reviewed(await multiTask({ forge: true, seq: { review: found, verify: [{ verify: { nothing: true } }] } }));
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => held(s) !== undefined);
      expect(opening(s)).toEqual([]);
      expect(held(s)).toBe("The own review has a possible blocker that it could not confirm. Look at it, or open the PR.");
      await click(s, w);
    },
    SLOW,
  );

  test(
    "Go on without these fixes releases the build, not the PR (AC-PRG34)",
    async () => {
      const found = [{ review: review([point("blocker")]) }, { review: review([]) }];
      const s = await multiTask({ forge: true, seq: { review: found } });
      s.db.query("UPDATE task_part SET state = 'implementing'").run();
      s.loop.build(s.db, s.task);
      await s.loop.idle(s.task);
      expect(s.blocked()?.kind).toBe("blocker");
      expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "without" }).status).toBe(200);
      await s.loop.idle(s.task);
      expect([s.part().state, await s.loop.dueWork(s.db, s.task, s.part().id)]).toEqual(["self_reviewed", null]);
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => held(s) !== undefined);
      expect(opening(s)).toEqual([]);
      expect(held(s)).toBe("You went on without fixes for some review points. Look at them, then open the PR.");
      await click(s, w);
    },
    SLOW,
  );

  test(
    "a clean update from the base has no own review at its commit, so the part waits for the click (AC-PRG35)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      await remoteCommit(s.m.app, "main", { "src/other.ts": "export const other = 1;\n" });
      expect((await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
      await s.loop.idle(s.task);
      expect([s.part().state, await s.loop.dueWork(s.db, s.task, s.part().id)]).toEqual(["self_reviewed", null]);
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => held(s) !== undefined);
      expect(opening(s)).toEqual([]);
      expect(held(s)).toBe("No own review covers the newest commit. Look at the change, then open the PR.");
      await click(s, w);
    },
    SLOW,
  );

  test(
    "a failed own review of a submodule runs again after Continue, and a reviewed submodule gets no second review (AC-PRG7)",
    async () => {
      const seq = { review: [{ review: review([]) }, { exitCode: 3, stderr: "boom" }, { review: review([]) }] };
      const s = await multiTask({ forge: true, seq });
      s.db.query("UPDATE task_part SET state = 'implementing'").run();
      s.loop.build(s.db, s.task);
      await s.loop.idle(s.task);
      expect(s.blocked()?.text).toContain("the own review of part 1 failed");
      const reviews = () => s.flow().filter((f) => f.startsWith("review:review:"));
      expect(reviews()).toEqual(["review:review:ok", "review:review:failed"]);
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      const all = ["review:review:ok", "review:review:failed", "review:review:ok"];
      expect([reviews(), s.part().state, await s.loop.dueWork(s.db, s.task, s.part().id)]).toEqual([all, "self_reviewed", null]);
      const lib = s.db.query("SELECT id FROM task_repo WHERE role = 'submodule'").get() as { id: number };
      const last = s.db.query("SELECT idem_key AS k FROM review_run WHERE kind = 'review' ORDER BY id DESC").get() as { k: string };
      expect(last.k).toContain(`:review:${lib.id}:`);

      // A new commit of the main repository leaves the submodule as it is.
      const writes = [{ path: "repo/src/feature.ts", text: "export const feature = 'works again';\n" }];
      s.scenario({ "implement:instruct": [{ writes }], review: [{ review: review([]) }] });
      const r = s.loop.instruct(s.db, s.task, { version: s.t().version, text: "Again." } as Parameters<typeof s.loop.instruct>[2]);
      expect(r.status).toBe(202);
      await s.loop.idle(s.task);
      expect([reviews().length, s.part().state, await s.loop.dueWork(s.db, s.task, s.part().id)]).toEqual([4, "self_reviewed", null]);
    },
    SLOW,
  );

  const HANG = { hang: true };
  const version = (s: S) => ({ version: s.t().version });
  const stop = async (s: S, run = true) => {
    if (run) await until(() => s.db.query("SELECT 1 FROM task_step WHERE state = 'running' AND run IS NOT NULL").get() !== null);
    expect(s.loop.stop(s.db, s.task, version(s)).status).toBe(200);
    await s.loop.idle(s.task);
  };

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
        "The own review of the newest commit did not end. Click Run the checks again in More to start it, or open the PR.",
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
        expect([opening(s), held(s)]).toEqual([[], "No own review covers the newest commit. Look at the change, then open the PR."]);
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

  const tell = async (s: S, text = "Do it.") => {
    expect(s.loop.instruct(s.db, s.task, { ...version(s), text } as Parameters<typeof s.loop.instruct>[2]).status).toBe(202);
    await s.loop.idle(s.task);
  };
  const checksAgain = async (s: S) => {
    expect(s.loop.resume(s.db, s.task, { ...version(s), option: "checks", part: s.part().id }).status).toBe(202);
    await s.loop.idle(s.task);
  };
  type M = Awaited<ReturnType<typeof multiTask>>;
  type W = NonNullable<Awaited<ReturnType<M["tree"]>>["wt"]>;
  const FOREIGN = (repos: string) => `Something other than the app changed the commits of ${repos}. Look at them, then open the PR.`;
  const checkRuns = (s: S) => s.flow().filter((f) => f.startsWith("check:checks:")).length;
  const subRow = (s: S, repo: string) =>
    s.db
      .query(
        "SELECT p.id, p.head, p.pushed, p.error FROM task_pr p JOIN task_repo r ON r.id = p.task_repo WHERE COALESCE(r.repo, r.path) = $repo",
      )
      .get({ repo }) as { id: number; head: string; pushed: string | null; error: string | null } | null;
  // The commit of a submodule that the branch of the main repository on the server points at.
  const pointer = async (s: M, path: string) =>
    (await git(["--git-dir", s.m.app.remote, "ls-tree", `refs/heads/${BRANCH}`, path], { env: s.m.app.env })).trim().split(/\s/)[2];
  const inTree = (w: { repo: string; env: Record<string, string> }, ...args: string[]) =>
    git(["-C", w.repo, "-c", "user.name=Ada Example", "-c", "user.email=ada@example.invalid", ...args], { env: w.env }).then((x) =>
      x.trim(),
    );

  for (const path of ["lib", "other"] as const)
    test(
      `a lock stops the main commit after the commit of the submodule ${path}: the commit gets its row, its review, and its push (AC-PRG45)`,
      async () => {
        const s = await reviewed(await multiTask({ forge: true, other: "late" }));
        const lock = join((await s.wt()).admin, "index.lock");
        const flag = join(s.root, "lock-now");
        writeFileSync(
          join(s.root, "check.ts"),
          `import { existsSync, rmSync, writeFileSync } from "node:fs";
          if (existsSync(${JSON.stringify(flag)})) { rmSync(${JSON.stringify(flag)}); writeFileSync(${JSON.stringify(lock)}, ""); }
          console.log("1 pass");`,
        );
        writeFileSync(flag, "");
        s.scenario({ "implement:instruct": [{ writes: [{ path: `repo/${path}/${path}.c`, text: "int changed = 3;\n" }] }] });
        await tell(s);
        expect(s.blocked()).not.toBeNull();
        rmSync(lock);
        s.loop.resume(s.db, s.task, version(s));
        await s.loop.idle(s.task);
        expect(await s.loop.dueWork(s.db, s.task, s.part().id)).toBe("checks");
        await checksAgain(s);
        const head = await inTree((await s.tree(path)).wt as NonNullable<Awaited<ReturnType<M["tree"]>>["wt"]>, "rev-parse", "HEAD");
        expect([subRow(s, path)?.head, await s.loop.dueWork(s.db, s.task, s.part().id)]).toEqual([head, null]);
        expect(s.db.query("SELECT 1 FROM review_run WHERE kind = 'review' AND idem_key LIKE $k").get({ k: `%${head}%` })).not.toBeNull();
        const w = wire(s);
        setGrant(s, true);
        poke(s);
        await w.rest(() => s.part().state === "pr_open" || held(s) !== undefined);
        expect([held(s), await pointer(s, path)]).toEqual([undefined, head]);
        expect(await remoteHead(path === "lib" ? s.m.lib : (s.other as NonNullable<M["other"]>))).toBe(head);
      },
      SLOW,
    );

  test(
    "a hand commit in a submodule goes through one run of the checks, and gets its row, its review, and its pointer; the opening waits for the click (AC-PRG45, AC-PRG50)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const lib = (await s.tree("lib")).wt as NonNullable<Awaited<ReturnType<M["tree"]>>["wt"]>;
      writeFileSync(join(lib.repo, "lib.c"), "int lib = 77;\n");
      await inTree(lib, "commit", "-q", "-am", "by hand");
      const head = await inTree(lib, "rev-parse", "HEAD");
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => held(s) !== undefined);
      expect([opening(s), held(s)]).toEqual([
        [],
        "The checks are not up to date with the newest commit and commands. Click Run the checks again in More, or open the PR.",
      ]);
      const runs = checkRuns(s);
      await checksAgain(s);
      await w.rest(() => held(s) === FOREIGN("PROJ/lib"));
      expect([opening(s), checkRuns(s)]).toEqual([[], runs + 1]);
      await click(s, w);
      expect([subRow(s, "lib")?.head, await pointer(s, "lib"), await remoteHead(s.m.lib)]).toEqual([head, head, head]);
      expect(s.db.query("SELECT 1 FROM review_run WHERE kind = 'review' AND idem_key LIKE $k").get({ k: `%${head}%` })).not.toBeNull();
    },
    SLOW,
  );

  test(
    "a hand commit in an added repository gets its row and one own review, and the reviewed main repository gets no second one (AC-PRG45)",
    async () => {
      const s = await reviewed(await addedTask({ built: true }));
      const lib = (await s.trees()).find((x) => x.row.id === s.libRow)?.wt as NonNullable<Awaited<ReturnType<M["tree"]>>["wt"]>;
      writeFileSync(join(lib.repo, "lib.c"), "int lib = 77;\n");
      await inTree(lib, "commit", "-q", "-am", "by hand");
      const reviews = () => s.flow().filter((f) => f === "review:review:ok").length;
      const before = reviews();
      const old = subRow(s, "lib") as { id: number; head: string };
      const done = [await inTree(lib, "rev-parse", "HEAD"), before + 1, null];
      const now = async () => [subRow(s, "lib")?.head, reviews(), await s.loop.dueWork(s.db, s.task, s.part().id)];
      await checksAgain(s);
      expect(await now()).toEqual(done);
      // The row is lost after the reviews of both heads. No review is left to start, so GO ends.
      s.db.query("UPDATE task_pr SET head = $head WHERE id = $id").run({ head: old.head, id: old.id });
      await checksAgain(s);
      expect(await now()).toEqual(done);
    },
    SLOW,
  );

  const foreignOf = (s: S) =>
    s
      .steps()
      .filter((x) => x.kind === "commit")
      .at(-1)?.detail.foreign;

  test(
    "each way to change a commit by hand marks its repository, also after an app restart, and only the click opens the PRs (AC-PRG50)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      // Only the app committed until now.
      expect(s.steps().flatMap((x) => x.detail.foreign)).toEqual([]);
      const wt = await s.wt();
      const old = await inTree(wt, "rev-parse", "HEAD");
      const merge = async () => {
        const side = await inTree(wt, "commit-tree", `${old}^{tree}`, "-p", `${old}^`, "-m", "side");
        await inTree(wt, "merge", "-q", "--no-ff", "-m", "by hand", side);
      };
      for (const [name, change] of [
        ["commit", () => inTree(wt, "commit", "-q", "--allow-empty", "-m", "by hand")],
        ["amend", () => inTree(wt, "commit", "-q", "--amend", "--allow-empty", "-m", "by hand 2")],
        ["reset", () => inTree(wt, "reset", "-q", "--hard", old)],
        ["merge", merge],
        ["rebase", () => inTree(wt, "rebase", "-q", "--force-rebase", `${old}^`)],
      ] as const) {
        await change();
        const head = await inTree(wt, "rev-parse", "HEAD");
        await checksAgain(s);
        expect([name, foreignOf(s), s.part().head]).toEqual([name, ["PROJ/app"], head]);
      }
      // A commit of the app on top of it changes nothing.
      const writes = [{ path: "repo/src/feature.ts", text: "export const feature = 'works again';\n" }];
      s.scenario({ "implement:instruct": [{ writes }], review: [{ review: review([]) }] });
      await tell(s);
      expect([foreignOf(s), s.part().state]).toEqual([[], "self_reviewed"]);
      setGrant(s, true);
      const w = wire(s);
      const next = w.make();
      next.recover(s.db);
      await w.rest(() => held(s) !== undefined, next);
      expect([opening(s), held(s)]).toEqual([[], FOREIGN("PROJ/app")]);
      await click(s, w);
    },
    SLOW,
  );

  // The check command commits by hand in repo at the runs that the file "at" names. The commit is not empty, so the checks can judge it.
  const committing = async (s: M, repo: "app" | "lib", at: "first" | "always", text: string) => {
    const wt = repo === "app" ? await s.wt() : ((await s.tree("lib")).wt as W);
    const file = join(wt.repo, repo === "app" ? "src/app.ts" : "lib.c");
    const n = join(s.root, "count");
    writeFileSync(n, "0");
    const g = ["git", "-C", wt.repo, "-c", "user.name=Ada", "-c", "user.email=ada@example.invalid", "commit", "-q", "-am", "by hand"];
    writeFileSync(
      join(s.root, "check.ts"),
      `import { readFileSync, writeFileSync } from "node:fs";
      const [f, n] = ${JSON.stringify([file, n])};
      const bad = readFileSync(f, "utf8").includes("BROKEN");
      const k = Number(readFileSync(n, "utf8")) + 1;
      writeFileSync(n, String(k));
      if (${at === "always" ? "true" : "k === 1"}) {
        writeFileSync(f, ${JSON.stringify(text)} + k + "\\n");
        const r = Bun.spawnSync(${JSON.stringify(g)});
        if (r.exitCode) throw new Error(r.stderr.toString());
      }
      console.log(bad ? "FAIL broken" : "1 pass");
      process.exit(bad ? 1 : 0);`,
    );
    return { wt, runs: () => Number(readFileSync(n, "utf8")) };
  };

  for (const repo of ["app", "lib"] as const)
    test(
      `a hand commit in ${repo} during the checks gets its own run of the checks; a green one waits for the click, and a red one reaches no server (AC-PRG51)`,
      async () => {
        for (const text of ["GOOD", "BROKEN"]) {
          const s = await reviewed(await multiTask({ forge: true }));
          const c = await committing(s, repo, "first", text);
          await checksAgain(s);
          const head = await inTree(c.wt, "rev-parse", "HEAD");
          expect([text, c.runs()]).toEqual([text, 2]);
          const w = wire(s);
          setGrant(s, true);
          if (text === "BROKEN") {
            expect(
              s
                .flow()
                .filter((f) => f.startsWith("check:checks:"))
                .at(-1),
            ).toBe("check:checks:failed");
            expect(s.blocked()?.kind).toBe("red");
            poke(s);
            await w.rest();
            const r = await w.prs.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows: allRows(s) });
            expect([r.status, opening(s), await remoteHead(s.m.app), await remoteHead(s.m.lib)]).toEqual([409, [], null, null]);
            continue;
          }
          expect([s.blocked(), await s.loop.dueWork(s.db, s.task, s.part().id)]).toEqual([null, null]);
          poke(s);
          await w.rest(() => held(s) !== undefined);
          expect([opening(s), held(s)]).toEqual([[], FOREIGN(`PROJ/${repo}`)]);
          await click(s, w);
          expect(await remoteHead(repo === "app" ? s.m.app : s.m.lib)).toBe(head);
        }
      },
      SLOW,
    );

  test(
    "a check command that commits each time runs two times per go, and the part waits with its sentence (AC-PRG51)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const c = await committing(s, "app", "always", "GOOD");
      for (const runs of [2, 4]) {
        if (runs === 2) await checksAgain(s);
        else {
          expect(s.loop.resume(s.db, s.task, version(s)).status).toBe(200);
          await s.loop.idle(s.task);
        }
        expect([c.runs(), s.blocked()?.text]).toEqual([
          runs,
          "Needs you: the commits of PROJ/app changed during the checks, two times. The checks did not see the newest commit. Make sure that no check command commits, then click Continue.",
        ]);
      }
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest();
      expect([opening(s), await remoteHead(s.m.app)]).toEqual([[], null]);
    },
    SLOW,
  );

  test(
    "a hand merge that moves a submodule pointer stops before the commit takes it back; after a checkout in the folder it goes on (AC-PRG52)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true, other: "late" }));
      const other = s.other as NonNullable<M["other"]>;
      const next = await remoteCommit(other, "main", { "other.c": "int other = 2;\n" });
      const t = await remoteCommit(s.m.app, "main", { other: { gitlink: next } });
      const wt = await s.wt();
      await git([`--git-dir=${wt.cache}`, "fetch", "-q", s.m.app.remote, t], { env: wt.env });
      await inTree(wt, "merge", "-q", "-m", "merge main by hand", t);
      const merged = await inTree(wt, "rev-parse", "HEAD");
      const runs = checkRuns(s);
      await checksAgain(s);
      expect([s.blocked()?.text, checkRuns(s)]).toEqual([
        `Needs you: PROJ/app points at commit ${next.slice(0, 12)} of other, but the folder other does not hold that commit. The app did not take the pointer back. Merge that commit in the folder other, or commit the pointer that you want in PROJ/app. Then click Continue.`,
        runs,
      ]);
      expect([await inTree(wt, "rev-parse", "HEAD"), await inTree(wt, "rev-parse", "HEAD:other")]).toEqual([merged, next]);
      const tree = (await s.tree("other")).wt as W;
      await git([`--git-dir=${tree.cache}`, "fetch", "-q", other.remote, next], { env: tree.env });
      await inTree(tree, "merge", "-q", "--ff-only", next);
      expect(s.loop.resume(s.db, s.task, version(s)).status).toBe(200);
      await s.loop.idle(s.task);
      expect([s.blocked(), s.part().state, await inTree(wt, "rev-parse", "HEAD:other")]).toEqual([null, "self_reviewed", next]);
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => held(s) !== undefined);
      expect([opening(s), held(s)?.startsWith("Something other than the app changed the commits of PROJ/")]).toEqual([[], true]);
      await click(s, w);
      expect(await pointer(s, "other")).toBe(next);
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

  for (const how of ["bump", "drop"] as const)
    test(
      `a submodule ${how === "bump" ? "at a newer commit of its base branch" : "back at its base commit"} gets no push and no PR, and the click opens the main PR (AC-PRG55)`,
      async () => {
        const s = await reviewed(await multiTask({ forge: true, other: "late" }));
        const other = s.other as NonNullable<M["other"]>;
        const [name, r] = how === "bump" ? (["other", other] as const) : (["lib", s.m.lib] as const);
        const tree = (await s.tree(name)).wt as W;
        const next = how === "bump" ? await remoteCommit(r, "main", { "other.c": "int other = 9;\n" }) : r.base;
        if (how === "bump") await git([`--git-dir=${tree.cache}`, "fetch", "-q", r.remote, next], { env: tree.env });
        await inTree(tree, "reset", "-q", "--hard", next);
        await checksAgain(s);
        expect([subRow(s, name), await s.loop.dueWork(s.db, s.task, s.part().id)]).toEqual([null, null]);
        expect(s.steps().flatMap((x) => x.detail.notes)).toContain(
          `Commit ${next} in ${name}. Its base branch holds it, so it gets no PR.`,
        );
        const w = wire(s);
        setGrant(s, true);
        poke(s);
        await w.rest(() => held(s) !== undefined);
        expect([opening(s), held(s)]).toEqual([[], FOREIGN(`PROJ/${name}`)]);
        expect((await w.prs.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows: allRows(s) })).status).toBe(202);
        await w.prs.idle(s.task);
        expect([s.part().state, await pointer(s, name), await remoteHead(r)]).toEqual(["pr_open", next, null]);
        expect(creates(s)).toHaveLength(how === "bump" ? 2 : 1);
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

  // The row of the submodule as it was before its commit: the write of the row was lost.
  const lostRow = async (s: M, text: string) => {
    const old = subRow(s, "lib") as { id: number; head: string };
    await s.commitMore({ "lib/lib.c": text });
    const { head } = subRow(s, "lib") as { head: string };
    s.db.query("UPDATE task_pr SET head = $head WHERE id = $id").run(old && { head: old.head, id: old.id });
    return { old: old.head, head };
  };
  const NOWHERE = (head: string) =>
    `Nothing was pushed. PROJ/app points at commit ${head.slice(0, 12)} of PROJ/lib, which is not on the server. Click Run the checks again in More, then try again. If this comes back, push that commit to a branch of PROJ/lib.`;

  test(
    "the user's click and a later push send nothing while a submodule pointer names a commit that is on no server (AC-PRG46)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const w = wire(s);
      const first = await lostRow(s, "int lib = 3;\n");
      const go = async () => {
        const r = await w.prs.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows: allRows(s) });
        await w.prs.idle(s.task);
        return r.status;
      };
      const spy = spyPush();
      expect(await go()).toBe(202);
      spy.restore();
      expect([spy.calls, creates(s), await remoteHead(s.m.app), await remoteHead(s.m.lib)]).toEqual([[], [], null, null]);
      expect(s.steps().at(-1)).toMatchObject({ kind: "push", state: "failed", item: "PROJ/app", detail: { notes: [NOWHERE(first.head)] } });
      // The advice of the sentence repairs it.
      await checksAgain(s);
      expect(subRow(s, "lib")?.head).toBe(first.head);
      await click(s, w);
      expect([await pointer(s, "lib"), await remoteHead(s.m.lib)]).toEqual([first.head, first.head]);

      const { head: app } = s.part();
      const next = await lostRow(s, "int lib = 4;\n");
      const late = await w.prs.pushNow(s.db, s.task, s.part().id, version(s));
      expect([late.status, (late as { error?: string }).error]).toEqual([409, NOWHERE(next.head)]);
      expect([await remoteHead(s.m.app), await remoteHead(s.m.lib)]).toEqual([app, next.old]);
      // The commit on a branch of the server is the other way out.
      const lib = (await s.tree("lib")).wt as NonNullable<Awaited<ReturnType<M["tree"]>>["wt"]>;
      await git([`--git-dir=${lib.cache}`, "push", "-q", s.m.lib.remote, `${next.head}:refs/heads/by-hand`], { env: lib.env });
      expect((await w.prs.pushNow(s.db, s.task, s.part().id, version(s))).status).toBe(202);
      expect(await pointer(s, "lib")).toBe(next.head);
    },
    SLOW,
  );

  test(
    "the route of one PR does not push the main repository before its changed submodule (AC-PRG46)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const r = await wire(s).prs.open(s.db, s.task, s.part().id, { ...version(s), reviewers: [] });
      expect([r.status, (r as { error?: string }).error]).toEqual([409, "PROJ/app waits, because PROJ/lib is not on the server yet."]);
      expect(await remoteHead(s.m.app)).toBeNull();
    },
    SLOW,
  );

  test(
    "an update of the base that brings a new pointer does not stop the click (AC-PRG46)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true, other: "late" }));
      const next = await remoteCommit(s.other as NonNullable<M["other"]>, "main", { "other.c": "int other = 2;\n" });
      await remoteCommit(s.m.app, "main", { other: { gitlink: next } });
      expect((await s.loop.update(s.db, s.task, s.part().id, version(s))).status).toBe(202);
      await s.loop.idle(s.task);
      await click(s, wire(s));
      expect(await pointer(s, "other")).toBe(next);
    },
    SLOW,
  );

  for (const known of [true, false])
    test(
      `a pointer of a read-only nested submodule ${known ? "to a commit on its server opens" : "to a commit on no server stops the click"} (AC-PRG46)`,
      async () => {
        const s = await multiTask({ forge: true });
        const deep = (await s.tree("lib/deep")).wt as NonNullable<Awaited<ReturnType<M["tree"]>>["wt"]>;
        const lib = (await s.tree("lib")).wt as typeof deep;
        const at = known ? await remoteCommit({ remote: s.m.deep.remote, env: s.m.app.env }, "main", { "deep.txt": "deep 2\n" }) : "";
        if (known) await git([`--git-dir=${deep.cache}`, "fetch", "-q", s.m.deep.remote, at], { env: deep.env });
        else {
          writeFileSync(join(deep.repo, "deep.txt"), "deep by hand\n");
          await inTree(deep, "commit", "-q", "-am", "by hand");
        }
        if (known) await inTree(deep, "checkout", "-q", "--detach", at);
        const head = await inTree(deep, "rev-parse", "HEAD");
        // The user moves only the pointer, in both parents.
        await inTree(lib, "update-index", "--cacheinfo", `160000,${head},deep`);
        await inTree(lib, "commit", "-q", "-m", "by hand");
        await reviewed(s);
        const w = wire(s);
        if (known) return click(s, w);
        await w.prs.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows: allRows(s) });
        await w.prs.idle(s.task);
        expect([await remoteHead(s.m.app), await remoteHead(s.m.lib), creates(s)]).toEqual([null, null, []]);
        expect(s.steps().at(-1)?.detail.notes?.[0]).toStartWith(
          `Nothing was pushed. PROJ/lib points at commit ${head.slice(0, 12)} of PROJ/deep,`,
        );
      },
      SLOW,
    );

  test(
    "Run the checks again repairs a lost row of the main repository (AC-PRG45)",
    async () => {
      const s = await multiTask({ forge: true });
      const old = s.part().head;
      await s.commitMore({ "src/feature.ts": "export const feature = 'works better';\n" });
      const { head } = s.part();
      await reviewed(s);
      s.db.query("UPDATE task_part SET head = $old").run({ old });
      expect(await s.loop.dueWork(s.db, s.task, s.part().id)).toBe("checks");
      await checksAgain(s);
      expect([s.part().head, await s.loop.dueWork(s.db, s.task, s.part().id)]).toEqual([head, null]);
    },
    SLOW,
  );

  for (const by of ["setup", "check"] as const)
    test(
      `a file that a ${by} command made and Claude changed is not in the commit, so it stops the opening (AC-PRG47)`,
      async () => {
        const s = await multiTask({ forge: true });
        const file = by === "setup" ? "conf.json" : "src/gen.ts";
        if (by === "check") await s.commitMore({ [file]: "export const v = 1;\n" });
        const flag = join(s.root, "once");
        writeFileSync(flag, "");
        const make = `import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
          if (existsSync(${JSON.stringify(flag)})) { rmSync(${JSON.stringify(flag)}); writeFileSync(${JSON.stringify(file)}, "one\\n"); }`;
        const need = `const ok = !readFileSync("src/feature.ts", "utf8").includes("two") || readFileSync(${JSON.stringify(file)}, "utf8").includes("two");
          console.log(ok ? "1 pass" : "FAIL no two"); process.exit(ok ? 0 : 1);`;
        writeFileSync(join(s.root, "make.ts"), make);
        writeFileSync(join(s.root, "check.ts"), by === "check" ? `${make}\n${need}` : `import { readFileSync } from "node:fs";\n${need}`);
        if (by === "setup") {
          const { c } = s.db.query("SELECT commands_json AS c FROM repo_task_settings").get() as { c: string };
          const setup = { id: "s", name: "install", kind: "setup", argv: [process.execPath, join(s.root, "make.ts")], timeoutSec: 60 };
          s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({ c: JSON.stringify([setup, ...JSON.parse(c)]) });
        }
        await reviewed(s);
        s.db.run("UPDATE repo_task_settings SET shell_mode = 'unrestricted'");
        const files = [{ path: `repo/${file}`, text: "two\n" }];
        const feature = { path: "repo/src/feature.ts", text: "export const feature = 'works two';\n" };
        const run = by === "setup" ? { writes: [...files, feature] } : { bash: [{ command: "bun gen.ts", files }], writes: [feature] };
        s.scenario({ "implement:instruct": [run] });
        await tell(s);
        expect([s.part().state, s.blocked()]).toEqual(["self_reviewed", null]);
        const w = wire(s);
        setGrant(s, true);
        poke(s);
        await w.rest(() => held(s) !== undefined);
        const hold = `The checks used a new file that is not in the commit: ${file}. The PR will not have it. If it belongs to the change, tell Claude to add it. If not, open the PR.`;
        expect([opening(s), held(s)]).toEqual([[], hold]);
        // A new run of the checks does not forget it.
        await checksAgain(s);
        await w.rest();
        expect([opening(s), held(s)]).toEqual([[], hold]);
      },
      SLOW,
    );

  test(
    "a request that changes no file holds the opening until a newer one does (AC-PRG48)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const w = wire(s);
      s.scenario({ "implement:instruct": [{}] });
      const input = { ...version(s), text: "Use blue." } as Parameters<typeof s.loop.instruct>[2];
      expect(s.loop.instruct(s.db, s.task, input).status).toBe(202);
      setGrant(s, true);
      await s.loop.idle(s.task);
      await w.rest(() => held(s) !== undefined);
      expect([opening(s), held(s)]).toEqual([[], "Claude changed no file for your last request. Look at the answer, or open the PR."]);
      const writes = [{ path: "repo/src/feature.ts", text: "export const feature = 'works in blue';\n" }];
      s.scenario({ "implement:instruct": [{ writes }], review: [{ review: review([]) }] });
      await tell(s, "Use blue now.");
      await w.rest(() => s.part().state === "pr_open");
      expect(creates(s)).toHaveLength(2);
    },
    SLOW,
  );

  // A commit of a colleague on the task branch of a remote. It blocks, so no step of the app runs in between.
  const colleague = (r: { remote: string; env: Record<string, string> }) => {
    const g = (...args: string[]) => gitSync(["--git-dir", r.remote, ...args], r.env).trim();
    const ref = `refs/heads/${BRANCH}`;
    const commit = g("commit-tree", `${ref}^{tree}`, "-p", ref, "-m", "A colleague");
    g("update-ref", ref, commit);
    return commit;
  };
  const rowOf = (s: S, repo: string) => taskDto(s.db, s.t()).prs.find((r) => r.repo === repo);
  // Runs f once, when the create of a repository comes to the server, before the server makes the PR.
  const atCreate = (s: S, repo: string, f: () => void) => {
    const url = key("POST", `/rest/api/1.0/projects/PROJ/repos/${repo}/pull-requests`);
    const post = s.fake.routes[url] as (req: Request) => Promise<Reply>;
    s.fake.routes[url] = async (req) => {
      s.fake.routes[url] = post;
      f();
      return post(req);
    };
  };
  const HOLDS = (repo: string) =>
    `The branch ${BRANCH} of PROJ/${repo} is not at the commit that the app pushed. Look at the branch, then open the PR.`;
  const OTHER = (repo: string) =>
    `PR #101 of PROJ/${repo} is not at the commit that the app pushed. Look at its commits before you merge it.`;

  for (const at of ["lib", "app"] as const)
    test(
      `a push of a colleague to ${at} before its create: no PR of it, and the row says why; the click opens it (AC-PRG68, AC-PRG69)`,
      async () => {
        const s = await multiTask({ forge: true });
        setGrant(s, true);
        await reviewed(s);
        let foreign = "";
        // The opener reads the provider after the last push, before the first create.
        const lookup = () => {
          if (at === "lib" && !foreign && opening(s).includes("push:PROJ/app:ok")) foreign = colleague(s.m.lib);
        };
        if (at === "app")
          atCreate(s, "lib", () => {
            foreign = colleague(s.m.app);
          });
        const w = wire(s, { lookup });
        poke(s);
        await w.rest(() => opening(s).includes(`push:PROJ/${at}:failed`) || s.part().state === "pr_open");
        const pushes = ["push:PROJ/lib:ok", "push:PROJ/app:ok"];
        expect(opening(s)).toEqual([...pushes, ...(at === "app" ? ["pr:PROJ/lib:ok"] : []), `push:PROJ/${at}:failed`]);
        expect([foreign.length, s.part().state, rowOf(s, at)?.error]).toEqual([40, "self_reviewed", HOLDS(at)]);
        expect(texts(s)).toEqual(["The app could not open a PR of part 1 of 1."]);
        // One try, also after a restart.
        const sent = creates(s).length;
        const next = w.make();
        next.recover(s.db);
        await w.rest(undefined, next);
        expect(creates(s)).toHaveLength(sent);

        await click(s, w);
        expect([rowOf(s, "lib")?.otherHead, rowOf(s, "app")?.otherHead]).toEqual(
          at === "lib" ? [OTHER("lib"), undefined] : [undefined, OTHER("app")],
        );
        expect(await remoteHead(s.m[at])).toBe(foreign);
        // AC-PRG78: the sync stores the commit of the open PR. The line ends at the pushed commit and comes back with another one.
        const line = (commit: string | null) => {
          s.db.query("UPDATE pull_request SET source_head = $commit WHERE repo = $repo").run({ commit, repo: at });
          return rowOf(s, at)?.otherHead;
        };
        expect([line(foreign), line(rowOf(s, at)?.pushed ?? null), line(foreign)]).toEqual([OTHER(at), undefined, OTHER(at)]);
      },
      SLOW,
    );

  test(
    "a push of a colleague during the create: the PR stays, and the part says it until the app pushes again (AC-PRG69)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      let foreign = "";
      atCreate(s, "lib", () => {
        foreign = colleague(s.m.lib);
      });
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => s.part().state === "pr_open");
      expect([rowOf(s, "lib")?.otherHead, rowOf(s, "app")?.otherHead]).toEqual([OTHER("lib"), undefined]);
      expect(s.steps().find((x) => x.kind === "pr" && x.item === "PROJ/lib")?.detail.notes).toContain(OTHER("lib"));
      expect([creates(s).length, await remoteHead(s.m.lib)]).toEqual([2, foreign]);
      expect([...(s.m.forges.lib?.prs.values() ?? [])].map((p) => p.state)).toEqual(["OPEN"]);
      const push = insertStep(s.db, { task: s.task, part: s.part().id, kind: "push", item: "PROJ/lib" }, Date.now());
      endStep(s.db, push, "failed", { notes: ["No."] }, Date.now());
      expect(rowOf(s, "lib")?.otherHead).toBe(OTHER("lib"));
      endStep(s.db, push, "ok", {}, Date.now());
      expect(rowOf(s, "lib")?.otherHead).toBeUndefined();
    },
    SLOW,
  );

  test(
    "Continue on a branch: the grant waits, and the click tells about a commit of a colleague (AC-PRG11, AC-PRG69)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const { app } = s.m;
      await git(["--git-dir", app.remote, "update-ref", `refs/heads/${BRANCH}`, app.base], { env: app.env });
      s.db.query("UPDATE task_part SET pushed = $c").run({ c: app.base });
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => held(s) !== undefined);
      expect([opening(s), held(s)]).toEqual([[], "A branch of this part is on the server already. Look at the change, then open the PR."]);
      atCreate(s, "app", () => colleague(app));
      await click(s, w);
      expect([rowOf(s, "lib")?.otherHead, rowOf(s, "app")?.otherHead]).toEqual([undefined, OTHER("app")]);
    },
    SLOW,
  );

  test(
    "the app cannot read the branch before a create: it waits for the click, and the click needs no such read (AC-PRG68)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const real = s.jobs.taskRemote;
      let down = 0;
      const w = wire(s);
      s.jobs.taskRemote = (async (p: string, r: string) => {
        if (opening(s).at(-1) !== "push:PROJ/app:ok") return real(p, r);
        down++;
        throw new Error("The server is down.");
      }) as typeof real;
      setGrant(s, true);
      poke(s);
      await w.rest(() => opening(s).includes("push:PROJ/lib:failed") || s.part().state === "pr_open");
      expect(opening(s)).toEqual(["push:PROJ/lib:ok", "push:PROJ/app:ok", "push:PROJ/lib:failed"]);
      expect([creates(s).length, down, rowOf(s, "lib")?.error]).toEqual([
        0,
        1,
        `The app could not read the branch ${BRANCH} of PROJ/lib on the server. Open the PR to go on.`,
      ]);
      // The pre-flight of the click reads both branches. Each later read fails.
      let reads = 0;
      s.jobs.taskRemote = (async (p: string, r: string) => {
        if (++reads > 2) throw new Error("The server is down.");
        return real(p, r);
      }) as typeof real;
      await click(s, w);
      expect(reads).toBe(2);
    },
    SLOW,
  );

  test(
    "an app end after the server took a push: the reason does not say that the branch is not there (AC-PRG42)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      // tasks.ts recoverTasks ends a cut step as failed, without a note.
      const cut = (kind: "push" | "pr") =>
        endStep(s.db, insertStep(s.db, { task: s.task, part: s.part().id, kind, item: "PROJ/lib" }, Date.now()), "failed", {}, Date.now());
      cut("push");
      const w = wire(s);
      setGrant(s, true);
      w.grant.recover(s.db);
      await w.rest(() => held(s) !== undefined);
      const start = "The opening stopped before the end.";
      const end = "Not pushed: PROJ/app. Open the PR to go on.";
      expect(held(s)).toBe(`${start} Push not confirmed: PROJ/lib. ${end}`);
      s.db.query("UPDATE task_pr SET pushed = head, state = 'pushed'").run();
      cut("pr");
      w.grant.recover(s.db);
      await w.rest();
      expect(held(s)).toBe(`${start} Branch pushed, PR not confirmed: PROJ/lib. ${end}`);
    },
    SLOW,
  );

  // The server moves main to a commit without history, so no commit of the task is on it.
  const resetMain = (r: { remote: string; env: Record<string, string> }) => {
    const g = (...args: string[]) => gitSync(["--git-dir", r.remote, ...args], r.env).trim();
    g("update-ref", "refs/heads/main", g("commit-tree", "refs/heads/main^{tree}", "-m", "Another history"));
  };
  const OFF = (repo: string) =>
    `The change in PROJ/${repo} starts from a commit that the branch main on the server does not have. The PR would show commits that are not part of the change. Look at the branch, then open the PR.`;

  for (const at of ["lib", "app"] as const)
    test(
      `the start commit of ${at} is not on its target branch: nothing goes out, and the click opens the PRs (AC-PRG74)`,
      async () => {
        const s = await multiTask({ forge: true });
        setGrant(s, true);
        await reviewed(s);
        resetMain(s.m[at]);
        const w = wire(s);
        poke(s);
        await w.rest(() => opening(s).length > 0);
        expect([opening(s), rowOf(s, at)?.error, creates(s)]).toEqual([[`push:PROJ/${at}:failed`], OFF(at), []]);
        expect([await remoteHead(s.m.lib), await remoteHead(s.m.app), s.part().state]).toEqual([null, null, "self_reviewed"]);
        expect(texts(s)).toEqual(["The app could not open a PR of part 1 of 1."]);
        await click(s, w);
      },
      SLOW,
    );

  test(
    "a target branch that only has new commits stops no opening, and a target that changes before the create does (AC-PRG74)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      await remoteCommit(s.m.lib, "main", { "new.c": "int more;\n" });
      await remoteCommit(s.m.app, "main", { "new.txt": "more\n" });
      atCreate(s, "lib", () => resetMain(s.m.app));
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => opening(s).includes("push:PROJ/app:failed") || s.part().state === "pr_open");
      expect(opening(s)).toEqual(["push:PROJ/lib:ok", "push:PROJ/app:ok", "pr:PROJ/lib:ok", "push:PROJ/app:failed"]);
      expect(rowOf(s, "app")?.error).toBe(OFF("app"));
    },
    SLOW,
  );

  test(
    "the app cannot read the target branch: nothing goes out (AC-PRG74)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const real = s.jobs.taskRemote;
      // The pre-flight reads the provider, and then each repository once.
      let reads = 0;
      const w = wire(s, {
        lookup: () => {
          reads = 0;
        },
      });
      s.jobs.taskRemote = (async (p: string, r: string) => {
        if (++reads > 2 && !opening(s).length) throw new Error("The server is down.");
        return real(p, r);
      }) as typeof real;
      setGrant(s, true);
      poke(s);
      await w.rest(() => opening(s).length > 0);
      expect([opening(s), await remoteHead(s.m.lib), rowOf(s, "lib")?.error]).toEqual([
        ["push:PROJ/lib:failed"],
        null,
        "The app could not read the branch main of PROJ/lib on the server. Open the PR to go on.",
      ]);
      await click(s, w);
    },
    SLOW,
  );

  test(
    "a PR that somebody else opened on the branch: the grant changes nothing in it (AC-PRG75)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const url = key("POST", "/rest/api/1.0/projects/PROJ/repos/lib/pull-requests");
      const post = s.fake.routes[url] as (req: Request) => Promise<Reply>;
      s.fake.routes[url] = async (req) => {
        s.fake.routes[url] = post;
        const body = { ...(await req.clone().json()), title: "Mine", description: "Written by a person." };
        await post(new Request(req.url, { method: "POST", body: JSON.stringify(body) }));
        return post(req);
      };
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => s.part().state === "pr_open");
      const { lib, app } = s.m.forges;
      expect(lib?.writes.filter((x) => x.method === "PUT")).toEqual([]);
      expect([...(lib?.prs.values() ?? [])].map((x) => [x.title, x.description])).toEqual([["Mine", "Written by a person."]]);
      expect(app?.prs.get(101)?.description).toContain("Related PRs:\n- [PROJ/lib #101]");
    },
    SLOW,
  );

  test(
    "somebody deleted the pushed branch: the grant waits, and the click pushes it again as a new branch (AC-PRG77)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      let gone = false;
      const lookup = () => {
        if (gone || !opening(s).includes("push:PROJ/app:ok")) return;
        gone = true;
        gitSync(["--git-dir", s.m.lib.remote, "update-ref", "-d", `refs/heads/${BRANCH}`], s.m.lib.env);
      };
      const w = wire(s, { lookup });
      setGrant(s, true);
      poke(s);
      await w.rest(() => opening(s).includes("push:PROJ/lib:failed") || s.part().state === "pr_open");
      expect([creates(s), rowOf(s, "lib")?.error, await remoteHead(s.m.lib)]).toEqual([[], HOLDS("lib"), null]);
      const spy = spyPush();
      await click(s, w).finally(spy.restore);
      const row = rowOf(s, "lib");
      expect([row?.state, row?.pushed, await remoteHead(s.m.lib)]).toEqual(["pr_open", row?.head, row?.head]);
      expect(spy.calls).toHaveLength(1);
      expect(spy.calls[0]).toContain(`--force-with-lease=refs/heads/${BRANCH}:`);
    },
    SLOW,
  );
});
