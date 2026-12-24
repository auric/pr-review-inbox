// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 6.38, the PR grant "Open the PRs when they are ready": the guards G1 to G10 of tasks/grant.ts and
// the opening without a click. Temp bare remotes, the fake Bitbucket, and the fake CLI. The loop writes the check and review rows. No
// test reaches a forge or starts the real CLI. The route tests are in pr-text.test.ts.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { git } from "../../src/server/review/git";
import { createGrant } from "../../src/server/tasks/grant";
import { insertStep, patchStep } from "../../src/server/tasks/implement";
import { claimTaskEvents } from "../../src/server/tasks/notify";
import { createPrOpener, EOL_AFTER_CHECKS } from "../../src/server/tasks/pr";
import { createTaskService, taskDto } from "../../src/server/tasks/tasks";
import { key } from "../support/fake-bitbucket";
import { addedTask, BRANCH, cleanup, KEY, multiTask, SLOW, until } from "./update-fixture";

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
    "each guard alone stops the opening, and without it the app opens (AC-PRG4 to AC-PRG12, AC-PRG30)",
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
      const guards: [string, () => void, () => void][] = [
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
        ["G6 assumed", () => assume("loop", part), () => run("DELETE FROM task_question")],
        ["G7 newer base", () => step("implement", "ok", { needsBase: { reason: "It needs the new API." } }), dropSteps],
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
        ],
      ];
      for (const [name, on, off] of guards) {
        now = name;
        setGrant(s, true);
        on();
        poke(s);
        await w.rest();
        if (name.startsWith("G10")) expect(w.grant.noChecks(part, s.part().head)).toEqual(["PROJ/lib", "PROJ/app"]);
        off();
      }
      expect(through).toEqual([]);

      // Control: without a guard the call goes through, and no reason stays. AC-PRG9: a decision of the interview does not count.
      assume("interview", null);
      now = "control";
      poke(s);
      await w.rest(() => through.includes("control"));
      expect(through).toContain("control");
      expect(w.grant.noChecks(part, s.part().head)).toEqual([]);

      // G9: a text run of the head works again.
      through.length = 0;
      now = "G9 text run";
      run(text, { s: "running" });
      poke(s);
      await w.grant.idle(s.task);
      expect(through).toEqual([]);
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
      const s = await reviewed(await multiTask({ forge: true }));
      const w = wire(s);
      const { lib, app } = s.m;
      const ref = (r: typeof lib, args: string[]) => git(["--git-dir", r.remote, "update-ref", ...args], { env: r.env });
      await ref(app, [`refs/heads/${BRANCH}`, app.base]);
      setGrant(s, true);
      poke(s);
      await w.rest(() => opening(s).includes("push:PROJ/app:failed"));
      expect(opening(s)).toEqual(["push:PROJ/app:failed"]);
      const row = taskDto(s.db, s.t()).prs.find((r) => r.repo === "app");
      expect(row?.error).toContain(BRANCH);
      expect(row?.error).not.toContain("Needs you");
      expect([await remoteHead(app), await remoteHead(lib), creates(s)]).toEqual([app.base, null, []]);
      // AC-PRG28: the part waits for the user again, and the failed opening has its own notice.
      expect(events(s.db).map((e) => e.ref.replace(/@\d{13}$/, ""))).toEqual([
        `${s.part().id}@${s.part().head}`,
        `pr|${s.part().id}:open-failed`,
      ]);
      // AC-PRG16: the button is the only way after the one try.
      poke(s);
      await w.rest();
      expect(opening(s)).toHaveLength(1);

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
      const s = await reviewed(await multiTask({ forge: true }));
      const w = wire(s);
      const url = "/rest/api/1.0/projects/PROJ/repos/app/pull-requests";
      const post = s.fake.routes[key("POST", url)];
      s.fake.routes[key("POST", url)] = { status: 400, body: { errors: [{ message: "No." }] } };
      setGrant(s, true);
      for (let i = 0; i < 3; i++) {
        poke(s);
        await w.rest(() => opening(s).includes("pr:PROJ/app:failed"));
      }
      expect(creates(s).filter((c) => c.includes("/app/"))).toHaveLength(1);
      expect(opening(s).at(-1)).toBe("pr:PROJ/app:failed");
      // The task waits for the click again.
      expect(events(s.db).map((e) => e.ref)).toContain(`${s.part().id}@${s.part().head}`);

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
        await w.rest(() => w.grant.noChecks(s.part().id, s.part().head).length > 0);
      }
      expect([creates(s), opening(s)]).toEqual([[], []]);
      expect(await remoteHead(s.lib)).toBeNull();
      expect(w.grant.noChecks(s.part().id, s.part().head)).toEqual(["PROJ/lib"]);
      expect(w.grant.noChecks(s.part().id, "0".repeat(40))).toEqual([]);
      expect(events(s.db)).toEqual([{ kind: "part_ready", ref: `${s.part().id}@${s.part().head}` }]);
    },
    SLOW,
  );
});
