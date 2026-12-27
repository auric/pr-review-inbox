// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/build-record.md section 15 (BR5): the comments of each PR of a task part. The rows are the rows of a task from
// before BR5: one part, a task_pr row with its PR, and the main PR. Temp bare remotes, the fake Bitbucket, and the fake CLI. No test
// reaches a forge or starts the real CLI.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { blockedDrafts } from "../../src/server/publish/outbox";
import { currentDrafts } from "../../src/server/review/drafts";
import { git } from "../../src/server/review/git";
import { toItemDto } from "../../src/server/review/run-rows";
import { createPrOpener } from "../../src/server/tasks/pr";
import { buildRecord } from "../../src/server/tasks/record";
import { partComments } from "../../src/server/tasks/task-pr";
import { taskDto } from "../../src/server/tasks/tasks";
import { shortHash } from "../../src/shared/outcome";
import type { ReplyPayload } from "../../src/shared/review";
import { addedTask, BRANCH, type Call, cleanup, implement, multiTask, SLOW } from "./update-fixture";

for (const m of ["tasks/loop", "tasks/task-pr", "tasks/implement", "review/context-files"])
  console.log(`comments-prs.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

type S = Awaited<ReturnType<typeof multiTask>> | Awaited<ReturnType<typeof addedTask>>;
type Point = { id: number; verdict: "fixed" | "pushback"; reason: string; cite?: string };
const points = (...p: Point[]) =>
  implement({ points: p.map((x) => ({ why: x.verdict === "pushback" ? "invalid" : null, cite: "", ...x })) });

// Opens the PRs of the built part on the fake server, as the user did before BR5.
async function opened(s: S) {
  const op = createPrOpener({
    review: s.jobs,
    settings: s.settings,
    live: s.live,
    working: s.loop.running,
    syncNow: () => {},
    syncWaitMs: 50,
  });
  const t = taskDto(s.db, s.t());
  const rows = t.prs.map((r) => ({ taskRepo: r.taskRepo, reviewers: [] as string[] }));
  expect((await op.openRows(s.db, s.task, s.part().id, { version: t.version, rows })).status).toBe(202);
  await op.idle(s.task);
  const prs = taskDto(s.db, s.t()).prs;
  const pr = (repo: string) => prs.find((r) => r.repo === repo)?.pr as number;
  // The first sync of each PR stores its state and heads.
  for (const r of prs)
    s.db
      .query(
        "UPDATE pull_request SET source_head = $s, target_head = $t, meta_head = $s || ':' || $t, my_role = 'AUTHOR', state = 'OPEN' WHERE id = $id",
      )
      .run({ id: r.pr, s: r.pushed, t: "b".repeat(40) });
  return { op, lib: pr("lib"), app: pr("app") };
}

const comment = (s: S, pr: number, id: number) =>
  s.db
    .query(
      `INSERT INTO comment (pr, comment_id, version, parent_id, root_id, author_slug, author_name, text, thread_resolved, created_at,
        updated_at) VALUES ($pr, $id, 0, NULL, $id, 'alex', 'Alex', $text, 0, $id, $id)`,
    )
    .run({ pr, id, text: `Comment ${id} on PR row ${pr}.` });

// A reply run of the PR that sorted these threads: each one valid, in its own group from 1.
function sorted(s: S, pr: number, threads: number[]) {
  const run = (
    s.db
      .query(
        `INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, finished_at)
        SELECT id, 'reply', 'general', '', 'k' || $pr, source_head, target_head, 'completed', 1, 1 FROM pull_request WHERE id = $pr RETURNING id`,
      )
      .get({ pr }) as { id: number }
  ).id;
  threads.forEach((thread, i) => {
    const body = `Agreed on ${thread}.`;
    const payload: ReplyPayload = {
      thread,
      action: "reply",
      body,
      reason: "r",
      evidenceStatus: "code",
      judgement: "valid",
      group: i + 1,
      replyTo: thread,
      origin: "reply",
    };
    s.db
      .query("INSERT INTO review_item (run, kind, payload_json, body, status, thread) VALUES ($run, 'reply', $p, $body, 'new', $thread)")
      .run({ run, p: JSON.stringify(payload), body, thread });
  });
  return run;
}

const send = (s: S, prs: { pr: number; threads: number[] }[]) =>
  s.loop.comments(s.db, s.task, s.part().id, { version: s.t().version, prs });
const list = (s: S) => partComments(s.db, { id: s.part().id }, "jdoe");
const draft = (s: S, pr: number, thread: number) => {
  const r = currentDrafts(s.db, pr).get(thread);
  return r ? { body: r.body, item: toItemDto(r), payload: JSON.parse(r.payload_json) as ReplyPayload } : null;
};
const blocked = async (s: S, pr: number, thread: number) =>
  (await blockedDrafts(s.db, pr, [draft(s, pr, thread)?.item as NonNullable<ReturnType<typeof draft>>["item"]])).map((x) => x.reason);
const subHead = (s: S) => (s.db.query("SELECT head FROM task_pr WHERE part = $p").get({ p: s.part().id }) as { head: string }).head;
const comments = (s: S) => s.steps().find((x) => x.kind === "instruct")?.detail.instruct?.comments;
const CHANGED = "The comments changed. Check the groups, then send them again.";
const run = (s: S) => s.runCalls().find((c) => s.modeOf(c) === "comments") as Call;
const synced = (s: S, pr: number, hash: string) =>
  s.db.query("INSERT INTO pr_commit (pr, hash, ord, message, author_name, ts) VALUES ($pr, $hash, 0, 'm', 'Me', 1)").run({ pr, hash });

describe("the comments of a submodule PR and a main PR", () => {
  test(
    "both PRs list, one comment run fixes both, each draft names the commit of its PR, and a failed push posts nothing",
    async () => {
      const s = await multiTask({
        forge: true,
        seq: {
          "implement:comments": [
            {
              writes: [{ path: "repo/lib/lib.c", text: "int lib = 3;\n" }],
              implement: points(
                { id: 101, verdict: "fixed", reason: "Raised the value." },
                { id: 102, verdict: "pushback", reason: "The name follows the plan.", cite: "lib.c:1" },
                { id: 103, verdict: "fixed", reason: "The library now has the value." },
              ),
            },
          ],
        },
      });
      const h = await opened(s);
      // The comment 101 is on both PRs.
      for (const id of [101, 102]) comment(s, h.lib, id);
      comment(s, h.app, 101);

      // AC-B515: the submodule PR has its own entry, before the main PR.
      const libRun = sorted(s, h.lib, [101, 102]);
      expect(list(s)?.map((c) => [c.pr, `${c.project}/${c.repo}`, c.fresh, c.groups.length])).toEqual([
        [h.lib, "PROJ/lib", [], 2],
        [h.app, "PROJ/app", [101], 0],
      ]);
      // AC-B522: a comment after the sort is new. A new message in a sorted thread moves only that thread. The other group stays.
      comment(s, h.lib, 105);
      s.db
        .query(
          `INSERT INTO comment (pr, comment_id, version, parent_id, root_id, author_slug, author_name, text, thread_resolved, created_at,
            updated_at) VALUES ($pr, 106, 0, 101, 101, 'alex', 'Alex', 'And the name?', 0, 106, 106)`,
        )
        .run({ pr: h.lib });
      const late = list(s)?.[0];
      expect([late?.fresh, late?.groups.map((g) => g.threads.map((t) => t.thread))]).toEqual([[101, 105], [[102]]]);
      // Your own answer closes the thread. A draft that answers it shows the newest message of another person.
      s.db
        .query(
          `INSERT INTO comment (pr, comment_id, version, parent_id, root_id, author_slug, author_name, text, thread_resolved, created_at,
            updated_at) VALUES ($pr, 107, 0, 101, 101, 'jdoe', 'Me', 'I look at it.', 0, 107, 107)`,
        )
        .run({ pr: h.lib });
      const closed = list(s)?.[0];
      expect([closed?.fresh, closed?.groups.map((g) => g.threads.map((t) => t.thread))]).toEqual([[105], [[102]]]);
      const answers = (to: number) =>
        s.db
          .query("UPDATE review_item SET payload_json = json_set(payload_json, '$.replyTo', $to) WHERE run = $run AND thread = 101")
          .run({ to, run: libRun });
      answers(107);
      expect(list(s)?.[0]?.groups.map((g) => g.threads[0]?.comment)).toEqual([
        { author: "Alex", text: "And the name?" },
        { author: "Alex", text: `Comment 102 on PR row ${h.lib}.` },
      ]);
      answers(101);
      s.db.query("DELETE FROM comment WHERE pr = $pr AND comment_id IN (105, 106, 107)").run({ pr: h.lib });
      // Before the main PR opens, the list shows the submodule PR, and a send still needs a part in review.
      s.db.query("UPDATE task_part SET pr = NULL, state = 'self_reviewed' WHERE id = $id").run({ id: s.part().id });
      expect(list(s)?.map((c) => [c.pr, c.groups.length])).toEqual([[h.lib, 2]]);
      expect(send(s, [{ pr: h.lib, threads: [101] }]).status).toBe(409);
      s.db.query("UPDATE task_part SET pr = $pr, state = 'pr_open' WHERE id = $id").run({ pr: h.app, id: s.part().id });
      // Only a thread with a draft can go.
      const no = (r: ReturnType<typeof send>) => [r.status, (r as { error: string }).error];
      expect(no(send(s, [{ pr: h.app, threads: [101] }]))).toEqual([409, CHANGED]);
      expect(no(send(s, [{ pr: h.lib, threads: [104] }]))).toEqual([409, CHANGED]);
      expect(no(send(s, [{ pr: 9999, threads: [101] }]))[0]).toBe(409);
      expect(s.steps().some((x) => x.kind === "instruct")).toBe(false);

      const appRun = sorted(s, h.app, [101]);
      const before = { app: s.part().head, lib: subHead(s) };
      expect(
        send(s, [
          { pr: h.lib, threads: [101, 102] },
          { pr: h.app, threads: [101] },
        ]).status,
      ).toBe(202);
      await s.loop.idle(s.task);

      // AC-B516: comments.md names the PR of each thread and its folder, and the second 101 has a free number.
      const file = run(s).context["comments.md"] as string;
      const at = (x: string) => {
        expect(file.split(x).length).toBe(2);
        return file.indexOf(x);
      };
      const order = [
        at("# PR #101 in PROJ/lib\n\nThe files of this PR are in ./repo/lib.\n"),
        at("### Thread 101 "),
        at("### Thread 102 "),
        at("# PR #101 in PROJ/app\n\nThe files of this PR are in ./repo.\n"),
        at("### Thread 103 "),
      ];
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(file).toContain(`Comment 101 on PR row ${h.app}.`);

      const k = comments(s);
      expect(k).toMatchObject({ pr: h.lib, run: libRun, more: [{ pr: h.app, run: appRun }], drafted: true });
      expect(k?.verdicts?.map((v) => [v.pr ?? h.lib, v.thread, v.verdict, v.citeFound])).toEqual([
        [h.lib, 101, "fixed", false],
        [h.lib, 102, "cannot", true],
        [h.app, 101, "fixed", false],
      ]);

      // AC-B517: the submodule draft names the submodule commit, the main draft names the pin commit.
      const after = { app: s.part().head, lib: subHead(s) };
      expect([after.app === before.app, after.lib === before.lib]).toEqual([false, false]);
      const libDraft = draft(s, h.lib, 101);
      const appDraft = draft(s, h.app, 101);
      expect(libDraft?.body).toBe(`Agreed on 101.\n\nFixed in ${shortHash(after.lib)}: Raised the value.`);
      expect(libDraft?.payload.fix).toEqual({ id: null, commit: after.lib, replaced: [expect.any(Number)] });
      expect(appDraft?.body).toBe(`Agreed on 101.\n\nFixed in ${shortHash(after.app)}: The library now has the value.`);
      expect(appDraft?.payload.fix).toEqual({ id: null, commit: after.app, replaced: [expect.any(Number)] });
      expect(draft(s, h.lib, 102)?.body).toBe("Agreed on 102.");
      expect(draft(s, h.app, 102)).toBeNull();
      // Each fixed thread has its final reply, the other one comes back, and the record names the PR of each verdict.
      expect(list(s)?.map((c) => c.groups.map((g) => g.threads.map((t) => t.state)))).toEqual([[["choose"], ["ready"]], [["ready"]]]);
      expect(list(s)?.[0]?.groups[0]?.threads[0]).toMatchObject({ thread: 102, back: "cannot", backReason: "The name follows the plan." });
      const record = buildRecord(s.db, s.part().id).text;
      expect(record).toContain("PR #101 of PROJ/lib, thread 102");
      expect(record).toContain("PR #101, thread 101");

      // AC-B518: the push of lib fails, so the push of app does not run, and no draft can post.
      s.db.query("UPDATE review_item SET status = 'accepted' WHERE run IN ($a, $b) AND status = 'new'").run({ a: libRun, b: appRun });
      const hook = (repo: "lib" | "app", code: number) => {
        const dir = join(s.m[repo].remote, "hooks");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "pre-receive"), `#!/bin/sh\nexit ${code}\n`);
        chmodSync(join(dir, "pre-receive"), 0o755);
      };
      const remote = (repo: "lib" | "app") =>
        git(["--git-dir", s.m[repo].remote, "rev-parse", `refs/heads/${BRANCH}`], { env: s.m[repo].env }).then((x) => x.trim());
      const push = () => h.op.pushNow(s.db, s.task, s.part().id, { version: s.t().version });
      hook("lib", 1);
      expect((await push()).status).toBe(502);
      expect([await remote("lib"), await remote("app")]).toEqual([before.lib, before.app]);
      expect([await blocked(s, h.lib, 101), await blocked(s, h.app, 101)]).toEqual([["unpushed"], ["unpushed"]]);
      // The push of app fails after lib: only the lib reply can post, after the server shows the commit.
      hook("lib", 0);
      hook("app", 1);
      expect((await push()).status).toBe(502);
      expect([await remote("lib"), await remote("app")]).toEqual([after.lib, before.app]);
      expect(await blocked(s, h.lib, 101)).toEqual(["unpushed"]);
      synced(s, h.lib, after.lib);
      expect([await blocked(s, h.lib, 101), await blocked(s, h.app, 101)]).toEqual([[], ["unpushed"]]);
      hook("app", 0);
      expect((await push()).status).toBe(202);
      synced(s, h.app, after.app);
      expect(await blocked(s, h.app, 101)).toEqual([]);

      // Section 15.1: a merged submodule PR leaves the list.
      s.db.query("UPDATE pull_request SET state = 'MERGED' WHERE id = $id").run({ id: h.lib });
      expect(list(s)?.map((c) => c.pr)).toEqual([h.app]);
    },
    SLOW * 2,
  );

  test(
    "a comment of the main PR that only an added repository fixes names that commit, and waits for the PR that holds it",
    async () => {
      const s = await addedTask({
        built: true,
        seq: {
          "implement:comments": [
            {
              writes: [{ path: "repos/PROJ/lib/lib.c", text: "int lib = 3;\n" }],
              implement: points({ id: 101, verdict: "fixed", reason: "The library has it.", cite: "repos/PROJ/lib/lib.c:1" }),
            },
          ],
        },
      });
      const h = await opened(s);
      comment(s, h.app, 101);
      const sort = sorted(s, h.app, [101]);
      const head = s.part().head;
      expect(send(s, [{ pr: h.app, threads: [101] }]).status).toBe(202);
      await s.loop.idle(s.task);
      expect(s.part().head).toBe(head);
      const commit = subHead(s);
      const d = draft(s, h.app, 101);
      expect(d?.body).toBe(`Agreed on 101.\n\nFixed in ${shortHash(commit)} of PROJ/lib: The library has it.`);
      expect(d?.payload.fix).toMatchObject({ id: null, commit, pr: h.lib });
      s.db.query("UPDATE review_item SET status = 'accepted' WHERE run = $run AND status = 'new'").run({ run: sort });
      // A commit of the main PR does not free the reply.
      synced(s, h.app, commit);
      expect(await blocked(s, h.app, 101)).toEqual(["unpushed"]);
      synced(s, h.lib, commit);
      expect(await blocked(s, h.app, 101)).toEqual([]);
    },
    SLOW,
  );

  test(
    "AC-PRG209: without a main PR, the comments of an added repository list, go to Claude, push, and post",
    async () => {
      const s = await addedTask({
        built: "lib",
        seq: {
          "implement:comments": [
            {
              writes: [{ path: "repos/PROJ/lib/lib.c", text: "int lib = 3;\n" }],
              implement: points({ id: 101, verdict: "fixed", reason: "Raised the value." }),
            },
          ],
        },
      });
      const h = await opened(s);
      expect([s.part().state, h.app]).toEqual(["pr_open", null as unknown as number]);
      comment(s, h.lib, 101);
      expect(list(s)?.map((c) => [`${c.project}/${c.repo}`, c.fresh])).toEqual([["PROJ/lib", [101]]]);
      const sort = sorted(s, h.lib, [101]);
      const head = s.part().head;
      expect(send(s, [{ pr: h.lib, threads: [101] }]).status).toBe(202);
      await s.loop.idle(s.task);
      expect([s.part().head, s.part().pushed]).toEqual([head, null]);
      const commit = subHead(s);
      expect(draft(s, h.lib, 101)?.body).toBe(`Agreed on 101.\n\nFixed in ${shortHash(commit)}: Raised the value.`);
      s.db.query("UPDATE review_item SET status = 'accepted' WHERE run = $run AND status = 'new'").run({ run: sort });
      expect(await blocked(s, h.lib, 101)).toEqual(["unpushed"]);
      expect((await h.op.pushNow(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
      expect((await git(["--git-dir", s.lib.remote, "rev-parse", `refs/heads/${BRANCH}`], { env: s.lib.env })).trim()).toBe(commit);
      expect(s.part().pushed).toBeNull();
      synced(s, h.lib, commit);
      expect(await blocked(s, h.lib, 101)).toEqual([]);
    },
    SLOW,
  );
});
