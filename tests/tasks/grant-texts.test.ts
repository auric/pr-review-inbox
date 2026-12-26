// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The texts of the PR grant (docs/plans/review-v2/spec.md section 6.38): the mark of a PR that the app opened by itself and its notice
// (AC-PRG122), and the reasons that name the cause of an incomplete, failed, or stopped own review (AC-PRG123) and the decisions (AC-PRG124).
import { afterEach, expect, test } from "bun:test";
import { createGrant } from "../../src/server/tasks/grant";
import { claimTaskEvents } from "../../src/server/tasks/notify";
import { createPrOpener } from "../../src/server/tasks/pr";
import { grantHoldOf, setPrGrant, taskDto } from "../../src/server/tasks/tasks";
import { cleanup, multiTask, NO_COVERAGE, SLOW, until } from "./update-fixture";

console.log(`grant-texts.test.ts imported from ${Bun.resolveSync("../../src/server/tasks/grant", import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

type S = Awaited<ReturnType<typeof multiTask>>;

// A part whose checks and own review ran, with the grant on, and the wiring of routes.ts.
async function reviewed() {
  const s = await multiTask({ forge: true });
  setPrGrant(s.db, true);
  s.db.query("UPDATE task SET settings_json = json_set(settings_json, '$.autoOpen', json('true'))").run();
  s.db.query("UPDATE task_part SET state = 'implementing'").run();
  s.loop.build(s.db, s.task);
  await s.loop.idle(s.task);
  expect(s.part().state).toBe("self_reviewed");
  let broken: string | null = null;
  const prs = createPrOpener({
    review: s.jobs,
    settings: {
      ...s.settings,
      provider: async () => {
        const p = await s.settings.provider();
        return (
          p && {
            ...p,
            createPullRequest: (project: string, repo: string, input: Parameters<typeof p.createPullRequest>[2]) =>
              repo === broken ? Promise.reject(new Error("The server is down.")) : p.createPullRequest(project, repo, input),
          }
        );
      },
    },
    live: s.live,
    working: s.loop.running,
    matchBase: s.loop.matchBase,
    syncNow: () => {},
  });
  const grant = createGrant({ review: s.jobs, settings: s.settings, live: s.live, open: () => s.db, loop: s.loop, prs });
  s.jobs.onStop(() => prs.shutdown());
  s.jobs.onStop(() => grant.shutdown());
  s.live.onTasks((ids) => {
    for (const id of ids) grant.check(id);
  });
  return { s, prs, breakCreate: (repo: string | null) => (broken = repo), poke: () => s.live.broadcast("changed", { tasks: [s.task] }) };
}

const marked = (s: S) => taskDto(s.db, s.t()).prs.flatMap((r) => (r.appOpened ? [r.repo] : []));
const texts = (s: S) => claimTaskEvents(s.db, Date.now(), null).map((e) => e.text);
const seen = (s: S, repo: string, at: number | null) =>
  s.db.query("UPDATE pull_request SET seen_at = $at WHERE repo = $repo").run({ repo, at });

test(
  "AC-PRG122: a PR that the app opened by itself keeps its mark until the user opens the PR, and the notice says to read the texts",
  async () => {
    const { s, poke } = await reviewed();
    expect(marked(s)).toEqual([]);
    poke();
    await until(() => marked(s).length > 0);
    expect(marked(s)).toEqual(["lib", "app"]);
    expect(texts(s)).toEqual(["The app opened the 2 PRs of part 1 of 1. Read their texts."]);
    // A visit from before the opening does not count.
    seen(s, "lib", 1);
    expect(marked(s)).toEqual(["lib", "app"]);
    seen(s, "lib", Date.now());
    expect(marked(s)).toEqual(["app"]);
    s.db.query("UPDATE task_part SET state = 'merged'").run();
    expect(marked(s)).toEqual([]);
  },
  SLOW,
);

test(
  "AC-PRG122: after an opening that failed for one PR, only the PR that the app opened has the mark, and never the one of the click",
  async () => {
    const { s, prs, poke, breakCreate } = await reviewed();
    breakCreate("app");
    poke();
    await until(() => marked(s).length > 0);
    expect(marked(s)).toEqual(["lib"]);
    breakCreate(null);
    const rows = taskDto(s.db, s.t()).prs.map((r) => ({ taskRepo: r.taskRepo, reviewers: [] as string[] }));
    expect((await prs.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows })).status).toBe(202);
    await prs.idle(s.task);
    expect([s.part().state, marked(s)]).toEqual(["pr_open", ["lib"]]);
  },
  SLOW,
);

test(
  "AC-PRG123 and AC-PRG124: the reason names the cause of the own review and the number of the decisions",
  async () => {
    const { s, poke } = await reviewed();
    const why = async (change: () => void) => {
      s.db.query("UPDATE review_run SET status = 'incomplete' WHERE kind = 'review'").run();
      change();
      const before = grantHoldOf(s.db, s.part());
      poke();
      await until(() => grantHoldOf(s.db, s.part()) !== before);
      return grantHoldOf(s.db, s.part())?.text;
    };
    const coverage = (skipped: string[], unavailable: string[], o: object = {}) =>
      s.db.query("UPDATE review_run SET summary_json = json_patch(COALESCE(summary_json, '{}'), $s) WHERE kind = 'review'").run({
        s: JSON.stringify({ coverage: { ...NO_COVERAGE, skipped, unavailable }, ...o }),
      });
    const start = "The own review of this part is not complete.";
    const end = "Look at the change, then open the PR.";
    // The two reviews name the same server once.
    const down = "MCP server team-wiki: failed";
    expect(await why(() => coverage(["Some file is generated."], [down]))).toBe(`${start} ${down}. ${end}`);
    expect(
      await why(() => coverage([], [], { verify: { unchecked: 2, failed: { kind: "max_turns", text: "It reached its turn cap." } } })),
    ).toBe(`${start} Its check did not finish. It reached its turn cap. ${end}`);
    // A cause that the app cannot name.
    expect(await why(() => coverage(["A finding was too long."], [], { verify: null }))).toBe(`${start} ${end}`);

    const asks = (n: number) => {
      s.db.query("DELETE FROM task_question").run();
      for (let i = 1; i <= n; i++)
        s.db
          .query(
            `INSERT INTO task_question (task, source, round, ord, text, why, kind, asked_at, state, part, cause)
            VALUES ($t, 'loop', 1, $i, 'Which color?', 'It shows.', 'choice', 1, 'assumed', $p, 'decision')`,
          )
          .run({ t: s.task, i, p: s.part().id });
    };
    expect(await why(() => asks(1))).toBe("Claude made a decision during the build. Look at it, then open the PR.");
    expect(await why(() => asks(2))).toBe("Claude made 2 decisions during the build. Look at them, then open the PR.");
    asks(0);

    // The user went on after a second failure (AC-PRG43).
    const steps = "UPDATE task_step SET state = $state WHERE kind = 'review'";
    const ended = (state: string, times: number) => {
      s.db
        .query("UPDATE review_run SET status = $state, error_text = 'The CLI ended with exit code 3' WHERE kind = 'review'")
        .run({ state });
      s.db.query(steps).run({ state });
      for (let i = 1; i < times; i++)
        s.db
          .query(
            `INSERT INTO task_step (task, ord, part, kind, item, state, run, detail_json, started_at, ended_at)
            SELECT task, ord + (SELECT MAX(ord) FROM task_step), part, kind, item, state, run, detail_json, started_at, ended_at FROM task_step WHERE kind = 'review'`,
          )
          .run();
    };
    expect(await why(() => ended("failed", 2))).toBe(
      "The own review of PROJ/lib failed. The CLI ended with exit code 3. Look at the change, then open the PR.",
    );
    expect(await why(() => ended("cancelled", 1))).toBe(
      "The own review of the newest commit was stopped. Click Run the checks again in More to start it, or open the PR.",
    );
  },
  SLOW,
);
