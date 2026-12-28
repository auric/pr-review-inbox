// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md AC-PRG269 to AC-PRG271: no own review of a repository without a change. Temp bare remotes, the fake
// Bitbucket, and the fake CLI. No test reaches a forge or starts the real CLI.
import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "../../src/server/app";
import { renderLevel, toPlan } from "../../src/server/tasks/plan";
import type { ApiError, TaskDto } from "../../src/shared/dto";
import { addedTask, creates, multiTask, reviewed, type S, setGrant } from "./grant-fixture";
import { review } from "./loop-fixture";
import { cleanup, implement, KEY, SLOW, SPEC } from "./update-fixture";

console.log(`empty-review.test.ts imported from ${Bun.resolveSync("../../src/server/tasks/loop", import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

const LIB = { path: "repos/PROJ/lib/lib.c", text: "int lib = 2;\n" };
// The text of repos-fixture.ts.
const LIB_BASE = "int lib;\n";
const LATE = { "src/late.ts": "export const late = 1;\n" };
const SAME = "A repository of this part has no change to push. Look at the change, then open the PR.";

// The review runs of the part in their order: the critic or the own review, its repository, and its end.
const runs = (s: { db: S["db"] }) =>
  (
    s.db
      .query(
        `SELECT s.item, s.state, COALESCE(t.repo, 'app') AS repo FROM task_step s JOIN review_run r ON r.id = s.run
        LEFT JOIN task_repo t ON t.role <> 'main' AND r.idem_key LIKE '%:' || s.item || ':' || t.id || ':%'
        WHERE s.kind = 'review' ORDER BY s.id`,
      )
      .all() as { item: string; state: string; repo: string }[]
  ).map((r) => `${r.item} ${r.repo} ${r.state}`);

// A small task whose plan is only a card, so the plan makes no commit in main. Claude's build run writes these files.
async function build(writes: { path: string; text: string }[], reviews = [{ review: review([]) }] as object[]) {
  const s = await addedTask({
    seq: { "implement:build": [{ writes, ticks: { path: "*", ids: ["*"] }, implement: implement() }], review: reviews },
  });
  const parsed = toPlan(SPEC, s.appRepo.base, [false], []);
  const docs = { ...renderLevel(KEY, "Add the feature", "card", parsed, "small"), version: 1, parsed, approved: true };
  s.db.query("UPDATE task SET docs_json = $docs WHERE id = $task").run({ task: s.task, docs: JSON.stringify(docs) });
  writeFileSync(join(s.root, "check.ts"), "process.exit(0);\n");
  s.loop.build(s.db, s.task);
  await s.loop.idle(s.task);
  return s;
}

// The app routes on the data of the fixture, with the PR grant on. A second call stands for the app after a restart.
function routes(s: S) {
  setGrant(s, true);
  const sync = { syncNow: async () => {}, onTaskPrs: () => {} };
  const app = createApp({ port: 7317, token: "s", live: s.live, settings: s.settings, review: s.jobs, sync } as unknown as Parameters<
    typeof createApp
  >[0]);
  const url = `http://127.0.0.1:7317/api/tasks/${s.task}`;
  const headers = { host: "127.0.0.1:7317", origin: "http://127.0.0.1:7317", "x-rl-session": "s", "content-type": "application/json" };
  const get = async () => (await (await app.request(url, { headers })).json()) as TaskDto;
  const post = async (path: string, body: object) => {
    const r = await app.request(url + path, { method: "POST", headers, body: JSON.stringify({ version: (await get()).version, ...body }) });
    return { status: r.status, body: (await r.json()) as TaskDto & ApiError };
  };
  const when = async (f: (t: TaskDto) => boolean) => {
    const end = Date.now() + 100_000;
    for (;;) {
      const t = await get();
      if (!t.working && f(t)) return t;
      if (Date.now() > end) throw new Error(`Timed out: ${JSON.stringify(t.parts)}`);
      await Bun.sleep(50);
    }
  };
  const hold = async (text: string) => {
    s.live.broadcast("changed", { tasks: [s.task] });
    await when((t) => t.parts[0]?.grantHold === text);
  };
  // "Run the checks again", which also runs an own review that is due.
  const again = async () => {
    expect((await post("/resume", { option: "checks", part: s.part().id })).status).toBe(202);
    await when(() => true);
  };
  const open = async () => {
    const rows = (await get()).prs.map((r) => ({ taskRepo: r.taskRepo, reviewers: [] }));
    expect((await post(`/parts/${s.part().id}/prs`, { rows })).status).toBe(202);
    await when((t) => t.parts[0]?.state === "pr_open");
    return creates(s).map((c) => c.split("/").at(-2));
  };
  return { get, when, hold, again, open };
}

describe("the own review of a repository without a change", () => {
  test(
    "AC-PRG269: the build changed only the added repository, so only that repository gets a review",
    async () => {
      const s = await build([LIB]);
      expect([s.blocked(), s.part().state]).toEqual([null, "self_reviewed"]);
      expect(s.part().head).toBe(s.appRepo.base);
      // Each review run is a call of the CLI.
      expect([runs(s), s.runCalls().filter((c) => s.modeOf(c) === "review").length]).toEqual([["review lib ok"], 1]);
      expect(await s.loop.dueWork(s.db, s.task, s.part().id)).toBeNull();
    },
    SLOW,
  );

  test(
    "AC-PRG269: a submodule change moves the pointer of main, so both get their own review",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      expect(runs(s)).toEqual(["review app ok", "review lib ok"]);
    },
    SLOW,
  );

  test(
    "AC-PRG269: the build changed nothing in any repository, so no review runs",
    async () => {
      const s = await build([]);
      expect([s.blocked(), s.part().state]).toEqual([null, "self_reviewed"]);
      expect(runs(s)).toEqual([]);
    },
    SLOW,
  );

  test(
    "AC-PRG270: the grant holds a part whose main has no change, also after a restart, and the click opens the PR of lib",
    async () => {
      const s = await build([LIB]);
      for (let i = 0; i < 2; i++) await routes(s).hold(SAME);
      expect([creates(s), runs(s)]).toEqual([[], ["review lib ok"]]);
      const { again, hold, open } = routes(s);
      await again();
      await hold(SAME);
      expect([creates(s), runs(s)]).toEqual([[], ["review lib ok"]]);
      expect(await open()).toEqual(["lib"]);
    },
    SLOW,
  );

  test(
    "AC-PRG269, AC-PRG270: commits of main that cancel each other out get no review and hold the grant; the next change gets its review",
    async () => {
      const s = await build([LIB]);
      await s.commitMore({ app: LATE });
      await s.commitMore({ app: { "src/late.ts": null } });
      expect(s.part().head).not.toBe(s.appRepo.base);
      const { again, hold } = routes(s);
      await again();
      await hold(SAME);
      expect([creates(s), runs(s)]).toEqual([[], ["review lib ok"]]);

      await s.commitMore({ app: LATE });
      await again();
      // The app runs no checks in an added repository (AC-PRG30).
      await hold("No checks ran in PROJ/lib. Look at the change, then open the PR.");
      expect(runs(s)).toEqual(["review lib ok", "review app ok"]);
    },
    SLOW,
  );

  test(
    "AC-PRG270: after a part whose main commits cancel out, the click opens the PR of lib only",
    async () => {
      const s = await build([LIB]);
      await s.commitMore({ app: LATE });
      await s.commitMore({ app: { "src/late.ts": null } });
      const { again, open } = routes(s);
      await again();
      expect(await open()).toEqual(["lib"]);
    },
    SLOW,
  );

  test(
    "AC-PRG270: a submodule whose commits cancel each other out holds the grant, and its next change opens both PRs",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      await s.commitMore({ "lib/lib.c": LIB_BASE });
      const { again, hold, when } = routes(s);
      await again();
      await hold(SAME);
      expect([creates(s), runs(s)]).toEqual([[], ["review app ok", "review lib ok", "review app ok"]]);

      await s.commitMore({ "lib/lib.c": "int lib = 3;\n" });
      await again();
      await when((t) => t.parts[0]?.state === "pr_open");
      expect(creates(s).map((c) => c.split("/").at(-2))).toEqual(["lib", "app"]);
      expect(runs(s).slice(3)).toEqual(["review app ok", "review lib ok"]);
    },
    SLOW,
  );
});
