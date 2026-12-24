// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 6.38, the PR grant "Open the PRs when they are ready": the guards G1 to G13 of tasks/grant.ts and
// the opening without a click. Temp bare remotes, the fake Bitbucket, and the fake CLI. The loop writes the check and review rows. No
// test reaches a forge or starts the real CLI. The route tests are in pr-text.test.ts.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../../src/server/review/git";
import { createGrant } from "../../src/server/tasks/grant";
import { insertStep, patchStep } from "../../src/server/tasks/implement";
import { claimTaskEvents, noteTaskWaits } from "../../src/server/tasks/notify";
import { createPrOpener, EOL_AFTER_CHECKS, STOPPED_OPENING } from "../../src/server/tasks/pr";
import { createTaskService, grantHoldOf, rowDto, setGrantHold, taskDto } from "../../src/server/tasks/tasks";
import { rowStatus } from "../../src/shared/task-status";
import { key } from "../support/fake-bitbucket";
import { point, review } from "./loop-fixture";
import { addedTask, BRANCH, cleanup, KEY, multiTask, remoteCommit, SLOW, until } from "./update-fixture";

for (const m of ["tasks/grant", "tasks/pr", "tasks/notify", "tasks/loop", "live"])
  console.log(`grant.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

type S = Awaited<ReturnType<typeof multiTask>> | Awaited<ReturnType<typeof addedTask>>;
type Opener = ReturnType<typeof createPrOpener>;

// The loop runs the checks and the own review of the built part, so its rows are the real ones.
async function reviewed<T extends S>(s: T): Promise<T> {
  s.db.query("UPDATE task_part SET state = 'implementing'").run();
  s.loop.build(s.db, s.task);
  await s.loop.idle(s.task);
  expect([s.part().state, await s.loop.hasWork(s.db, s.task, s.part().id)]).toEqual(["self_reviewed", false]);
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
    "each guard alone stops the opening, and without it the app opens (AC-PRG4 to AC-PRG12, AC-PRG30, AC-PRG33 to AC-PRG35)",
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
      const step = (kind: "implement" | "push" | "pr", state: "running" | "ok" | "failed", detail: Parameters<typeof patchStep>[2] = {}) =>
        patchStep(s.db, insertStep(s.db, { task: s.task, part, kind, item: "x", state }), detail);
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
      const dropItems = () => run("DELETE FROM review_item");
      const lost = join((await s.wt()).repo, "src/gen.ts");
      const write = () => writeFileSync(lost, "export {};\n");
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
        ["G4 push", () => step("push", "failed", { notes: ["No."] }), dropSteps],
        ["G4 pr", () => step("pr", "failed", { notes: ["No."] }), dropSteps],
        ["G5 checks", () => setGate(JSON.stringify({ ...JSON.parse(gate.d), head: "0".repeat(40) })), () => setGate(gate.d)],
        // The checks stay green at the head, so only the GO check of the loop sees these two.
        [
          "G5 own review",
          () => run("UPDATE task_step SET state = 'cancelled' WHERE kind = 'review'"),
          () => run("UPDATE task_step SET state = 'ok' WHERE kind = 'review'"),
        ],
        [
          "G5 setup",
          () => run("UPDATE repo_task_settings SET commands_json = $c", { c: JSON.stringify([...JSON.parse(commands), setup]) }),
          () => run("UPDATE repo_task_settings SET commands_json = $c", { c: commands }),
        ],
        // The last checks saw another commit than the one that the push would send.
        [
          "G5 part head",
          () => run("UPDATE task_part SET head = $h", { h: "1".repeat(40) }),
          () => run("UPDATE task_part SET head = $h", { h: head }),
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
        ["G12 no verdict", () => item({ severity: "major" }), dropItems, incomplete],
        [
          "G12 without fixes",
          () => item({ verify: { verdict: "confirmed" }, skipFix: true }),
          dropItems,
          "You went on without fixes for some review points. Look at them, then open the PR.",
        ],
        [
          "G13 file outside the commit",
          write,
          () => rmSync(lost),
          "The checks used a new file that is not in the commit: src/gen.ts. Look at it, then open the PR.",
        ],
        ["G8 main pushed", () => run("UPDATE task_part SET pushed = head"), () => run("UPDATE task_part SET pushed = NULL")],
        ["G8 submodule pushed", () => run(lib, { v: "0".repeat(40), p: part }), () => run(lib, { v: null, p: part })],
        [
          "G8 no own commit",
          () => run("UPDATE task_part SET base_commit = head"),
          () => run("UPDATE task_part SET base_commit = $base", { base }),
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

      // Control: without a guard the call goes through, and no reason stays. AC-PRG9: a decision of the interview does not count. The same
      // for a minor point without a verdict, a blocker that the user discarded, and a new file of the checks.
      assume("interview", null);
      item({ severity: "minor" });
      item({}, "discarded");
      write();
      setGate(JSON.stringify({ ...JSON.parse(gate.d), madeNew: ["src/gen.ts"] }));
      now = "control";
      poke(s);
      await w.rest(() => through.includes("control"));
      expect(through).toContain("control");
      expect(held(s)).toBeUndefined();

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
      act = () => service.endGrant(s.db, s.task, version()) as { status: number };
      poke(s);
      await w.rest(() => act === null);
      expect([act, creates(s), opening(s), await remoteHead(s.m.lib), await remoteHead(s.m.app)]).toEqual([null, [], [], null, null]);
      expect(JSON.parse(s.t().settings_json).autoOpen).toBe(false);

      // A revoke after the pre-flight, during the line end repair.
      setGrant(s, true);
      late = () => service.endGrant(s.db, s.task, version()) as { status: number };
      poke(s);
      await w.rest(() => late === null);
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
        `import { existsSync } from "node:fs";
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
      expect([s.part().state, await s.loop.hasWork(s.db, s.task, s.part().id)]).toEqual(["self_reviewed", false]);
      const w = wire(s);
      setGrant(s, true);
      const hold = "The checks used a new file that is not in the commit: src/gen.ts. Look at it, then open the PR.";
      poke(s);
      await w.rest(() => held(s) !== undefined);
      expect([opening(s), held(s)]).toEqual([[], hold]);
      const next = w.make();
      setGrantHold(s.db, s.part().id, null);
      next.recover(s.db);
      await w.rest(() => held(s) !== undefined, next);
      expect([opening(s), held(s)]).toEqual([[], hold]);
      await click(s, w);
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
      expect(held(s)).toBe("The own review of this part is not complete. Look at the change, then open the PR.");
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
      expect([s.part().state, await s.loop.hasWork(s.db, s.task, s.part().id)]).toEqual(["self_reviewed", false]);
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
      expect([s.part().state, await s.loop.hasWork(s.db, s.task, s.part().id)]).toEqual(["self_reviewed", false]);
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
      expect([reviews(), s.part().state, await s.loop.hasWork(s.db, s.task, s.part().id)]).toEqual([all, "self_reviewed", false]);
      const lib = s.db.query("SELECT id FROM task_repo WHERE role = 'submodule'").get() as { id: number };
      const last = s.db.query("SELECT idem_key AS k FROM review_run WHERE kind = 'review' ORDER BY id DESC").get() as { k: string };
      expect(last.k).toContain(`:review:${lib.id}:`);

      // A new commit of the main repository leaves the submodule as it is.
      const writes = [{ path: "repo/src/feature.ts", text: "export const feature = 'works again';\n" }];
      s.scenario({ "implement:instruct": [{ writes }], review: [{ review: review([]) }] });
      const r = s.loop.instruct(s.db, s.task, { version: s.t().version, text: "Again." } as Parameters<typeof s.loop.instruct>[2]);
      expect(r.status).toBe(202);
      await s.loop.idle(s.task);
      expect([reviews().length, s.part().state, await s.loop.hasWork(s.db, s.task, s.part().id)]).toEqual([4, "self_reviewed", false]);
    },
    SLOW,
  );
});
