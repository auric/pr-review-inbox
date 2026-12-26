// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The setup of the PR grant tests grant-*.test.ts (docs/plans/review-v2/spec.md section 6.38): a built part with real check and review
// rows, the wiring of routes.ts, and the reads of the fake Bitbucket and the remotes.
import type { Database } from "bun:sqlite";
import { expect } from "bun:test";
import { git } from "../../src/server/review/git";
import { createGrant } from "../../src/server/tasks/grant";
import { claimTaskEvents } from "../../src/server/tasks/notify";
import { createPrOpener } from "../../src/server/tasks/pr";
import { grantHoldOf, rowDto, setPrGrant, taskDto } from "../../src/server/tasks/tasks";
import { rowStatus } from "../../src/shared/task-status";
import * as fixture from "./update-fixture";
import { BRANCH, until } from "./update-fixture";

// The tests of the grant-*.test.ts files run with the grant on, whatever PR_GRANT is.
export async function multiTask(o?: Parameters<typeof fixture.multiTask>[0]) {
  const s = await fixture.multiTask(o);
  setPrGrant(s.db, true);
  return s;
}
export async function addedTask(o?: Parameters<typeof fixture.addedTask>[0]) {
  const s = await fixture.addedTask(o);
  setPrGrant(s.db, true);
  return s;
}

export type S = Awaited<ReturnType<typeof multiTask>> | Awaited<ReturnType<typeof addedTask>>;
export type Opener = ReturnType<typeof createPrOpener>;

// The loop runs the checks and the own review of the built part, so its rows are the real ones.
export async function reviewed<T extends S>(s: T): Promise<T> {
  s.db.query("UPDATE task_part SET state = 'implementing'").run();
  s.loop.build(s.db, s.task);
  await s.loop.idle(s.task);
  expect([s.part().state, await s.loop.dueWork(s.db, s.task, s.part().id)]).toEqual(["self_reviewed", null]);
  return s;
}

// The wiring of routes.ts. lookup: runs before each read of the server, so also in the pre-flight. matchBase: the line end repair.
export function wire(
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

export const setGrant = (s: S, on: boolean) =>
  s.db.query("UPDATE task SET settings_json = json_set(settings_json, '$.autoOpen', json($on))").run({ on: String(on) });
export const poke = (s: S) => s.live.broadcast("changed", { tasks: [s.task] });
export const creates = (s: S) =>
  s.fake.requests.filter((r) => /^POST \/rest\/api\/1\.0\/projects\/PROJ\/repos\/\w+\/pull-requests$/.test(r));
export const opening = (s: S) => s.flow().filter((f) => /^(push|pr):/.test(f));
// The sentence of TaskPartDto.grantHold.
export const held = (s: S) => grantHoldOf(s.db, s.part())?.text ?? undefined;
// The words of the Tasks row. The counter counts needsYou.
export const words = (s: S) => rowStatus(rowDto(s.db, s.t(), null));
export const NEEDS = { text: "Needs you: push and open the PR", needsYou: true };
export const OPENS = { text: "Opening the PR", needsYou: false };
export const texts = (s: S) => claimTaskEvents(s.db, Date.now(), null).map((e) => e.text);
// The user's click on "Open the PRs". No hold of the grant stops it.
export async function click(s: S, w: ReturnType<typeof wire>) {
  const r = await w.prs.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows: allRows(s) });
  await w.prs.idle(s.task);
  expect([r.status, s.part().state, creates(s).length]).toEqual([202, "pr_open", 2]);
}
export const events = (db: Database) => db.query("SELECT kind, ref FROM task_event ORDER BY id").all() as { kind: string; ref: string }[];
export const remoteHead = (r: { remote: string; env: Record<string, string> }) =>
  git(["--git-dir", r.remote, "rev-parse", "--verify", "-q", `refs/heads/${BRANCH}`], { env: r.env }).then(
    (x) => x.trim(),
    () => null,
  );
export const allRows = (s: S) => taskDto(s.db, s.t()).prs.map((r) => ({ taskRepo: r.taskRepo, reviewers: [] as string[] }));

// Records the argv of each git push.
export const spyPush = () => {
  const spawn = Bun.spawn;
  const calls: string[][] = [];
  (Bun as { spawn: unknown }).spawn = ((cmd: unknown, o: unknown) => {
    if (Array.isArray(cmd) && cmd[0] === "git" && cmd.includes("push")) calls.push(cmd.map(String));
    return (spawn as (a: unknown, b: unknown) => unknown)(cmd, o);
  }) as unknown;
  return { calls, restore: () => ((Bun as { spawn: unknown }).spawn = spawn) };
};
export const version = (s: S) => ({ version: s.t().version });
export const stop = async (s: S, run = true) => {
  if (run) await until(() => s.db.query("SELECT 1 FROM task_step WHERE state = 'running' AND run IS NOT NULL").get() !== null);
  expect(s.loop.stop(s.db, s.task, version(s)).status).toBe(200);
  await s.loop.idle(s.task);
};
export const tell = async (s: S, text = "Do it.") => {
  expect(s.loop.instruct(s.db, s.task, { ...version(s), text } as Parameters<typeof s.loop.instruct>[2]).status).toBe(202);
  await s.loop.idle(s.task);
};
export const checksAgain = async (s: S) => {
  expect(s.loop.resume(s.db, s.task, { ...version(s), option: "checks", part: s.part().id }).status).toBe(202);
  await s.loop.idle(s.task);
};
export type M = Awaited<ReturnType<typeof multiTask>>;
export type W = NonNullable<Awaited<ReturnType<M["tree"]>>["wt"]>;
export const FOREIGN = (repos: string) => `Something other than the app changed the commits of ${repos}. Look at them, then open the PR.`;
export const subRow = (s: S, repo: string) =>
  s.db
    .query(
      "SELECT p.id, p.head, p.pushed, p.error FROM task_pr p JOIN task_repo r ON r.id = p.task_repo WHERE COALESCE(r.repo, r.path) = $repo",
    )
    .get({ repo }) as { id: number; head: string; pushed: string | null; error: string | null } | null;
// The commit of a submodule that the branch of the main repository on the server points at.
export const pointer = async (s: M, path: string) =>
  (await git(["--git-dir", s.m.app.remote, "ls-tree", `refs/heads/${BRANCH}`, path], { env: s.m.app.env })).trim().split(/\s/)[2];
export const inTree = (w: { repo: string; env: Record<string, string> }, ...args: string[]) =>
  git(["-C", w.repo, "-c", "user.name=Ada Example", "-c", "user.email=ada@example.invalid", ...args], { env: w.env }).then((x) => x.trim());
