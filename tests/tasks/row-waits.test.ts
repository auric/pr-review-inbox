// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The tables of docs/plans/review-v2/spec.md section 6.12: the row status of the server and the main button of the Task view come from
// the same part waits. Each case writes the stored rows, then reads the list row and the view. A temp database, no forge, no CLI.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listPrs } from "../../src/server/inbox/queries";
import { openDb } from "../../src/server/storage/db";
import { roundRows, roundsDue } from "../../src/server/tasks/gates";
import { claimTaskEvents, noteTaskWaits } from "../../src/server/tasks/notify";
import { partComments } from "../../src/server/tasks/task-pr";
import { rowDto, rowDtos, setBaseMoves, setLowerHow, setPartHold, type TaskRow, taskDto, taskRow } from "../../src/server/tasks/tasks";
import type { TaskDto } from "../../src/shared/dto";
import type { PartKind, PartState, TaskState } from "../../src/shared/task";
import { otherOpen, otherState, type PartFacts, partWait, rowStatus } from "../../src/shared/task-status";
import { partsPlan, subtaskView, taskView } from "../../src/web/tasks/model";

for (const m of ["server/tasks/tasks", "shared/task-status", "web/tasks/model"])
  console.log(`row-waits.test.ts imported from ${Bun.resolveSync(`../../src/${m}`, import.meta.dir)}`);

const ME = "me";
const [HEAD, NEW, BASE] = ["a", "d", "b"].map((x) => x.repeat(40)) as [string, string, string];
const OPTS = { runner: "Claude", forge: "Forge", tracker: "Tracker", now: 10 };

const dirs: string[] = [];
const dbs: Database[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Facts = {
  // Messages of a reviewer, one per thread.
  comments?: number;
  // Accepted reply drafts, and threads of the newest sort that no run sent.
  accepted?: number;
  sorted?: number;
  build?: "failed" | "passed";
  conflicted?: boolean;
  unpushed?: boolean;
  running?: boolean;
  declined?: boolean;
};
type PartSpec = { state: PartState; kind?: PartKind; after?: number; adopted?: boolean; pr?: Facts | null };

// parts: the parts by ord, from 1; the spec part takes ord 0. plan: "parts" builds one PR per part (a large plan with its own approval).
function setup(state: TaskState, plan: "one" | "parts", list: PartSpec[]) {
  const dir = mkdtempSync(join(tmpdir(), "rl-row-waits-"));
  dirs.push(dir);
  const path = join(dir, "db.sqlite");
  const db = openDb(path);
  dbs.push(db);
  const one = <T = { id: number }>(sql: string, o: Record<string, string | number | null> = {}) => db.query(sql).get(o) as T;
  const { id } = one(
    `INSERT INTO task (project, repo, key, title, state, size, target_branch, base_commit, spec_dir, settings_json, created_at, updated_at)
      VALUES ('PROJ', 'repo', 'ABC-1', 'Add a flag', $state, $size, 'main', $base, 'specs/ABC-1/', $settings, 1, 1) RETURNING id`,
    {
      state,
      size: plan === "parts" ? "large" : "small",
      base: BASE,
      settings: JSON.stringify(plan === "parts" ? { planReview: list.some((p) => p.kind === "spec") ? "spec-pr" : "self" } : {}),
    },
  );
  const main = one(
    `INSERT INTO task_repo (task, role, project, repo, depth, access, base_branch, base_commit, created_at)
      VALUES ($id, 'main', 'PROJ', 'repo', 0, 'edit', 'main', $base, 1) RETURNING id`,
    { id, base: BASE },
  ).id;
  let n = 0;
  const pr = (state = "OPEN") =>
    one(
      `INSERT INTO pull_request (project, repo, pr_id, title, author_slug, author_name, my_role, state, source_head, target_head,
        source_branch, target_branch, updated_date, on_dashboard, followed)
      VALUES ('PROJ', 'repo', $n, 'T', 'me', 'Me', 'AUTHOR', $state, $head, $base, 'b', 'main', 1, 1, 1) RETURNING id`,
      { n: ++n, state, head: HEAD, base: BASE },
    ).id;
  const facts = (part: number, pr: number, f: Facts) => {
    const threads = Math.max(f.comments ?? 0, (f.accepted ?? 0) + (f.sorted ?? 0));
    const mine = (i: number) => i > (f.comments ?? 0);
    for (let i = 1; i <= threads; i++) {
      const add = (cid: number, root: number, who: string) =>
        db
          .query(
            `INSERT INTO comment (pr, comment_id, version, root_id, author_slug, text, created_at, updated_at)
              VALUES ($pr, $cid, 0, $root, $who, 'x', $cid, $cid)`,
          )
          .run({ pr, cid, root, who });
      add(100 + i, 100 + i, "ann");
      if (mine(i)) add(200 + i, 100 + i, ME);
    }
    for (const [status, count, from] of [
      ["accepted", f.accepted ?? 0, 0],
      ["new", f.sorted ?? 0, f.accepted ?? 0],
    ] as const) {
      if (!count) continue;
      const run = one(
        `INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, finished_at)
          VALUES ($pr, 'reply', 'general', '', $key, $h, $b, 'completed', 1, 1) RETURNING id`,
        { pr, key: `k${pr}${status}`, h: HEAD, b: BASE },
      ).id;
      for (let i = from + 1; i <= from + count; i++)
        db.query(
          "INSERT INTO review_item (run, kind, payload_json, body, status, thread) VALUES ($run, 'reply', $p, 'Agreed.', $status, $t)",
        ).run({
          run,
          status,
          t: 100 + i,
          p: JSON.stringify({ thread: 100 + i, replyTo: (mine(i) ? 200 : 100) + i, judgement: "valid", group: i }),
        });
    }
    if (f.build) {
      const failed = f.build === "failed" ? 1 : 0;
      const stats = { successful: 1 - failed, inProgress: 0, failed, cancelled: 0, unknown: 0 };
      db.query("INSERT INTO pr_build (pr, head, stats_json, builds_json, read_at) VALUES ($pr, $h, $s, '[]', 1)").run({
        pr,
        h: HEAD,
        s: JSON.stringify(stats),
      });
    }
    if (f.conflicted)
      db.query("INSERT INTO pr_merge_result (pr, merge_result) VALUES ($pr, $m)").run({
        pr,
        m: JSON.stringify({ outcome: "CONFLICTED", current: true }),
      });
    if (f.running)
      db.query(
        `INSERT INTO task_step (task, part, ord, kind, state, started_at)
          VALUES ($id, $part, (SELECT COALESCE(MAX(ord), 0) + 1 FROM task_step WHERE task = $id), 'instruct', 'running', 1)`,
      ).run({ id, part });
  };
  const ids: number[] = [];
  const prs: (number | null)[] = [];
  const branches: string[] = [];
  let ord = 0;
  for (const p of list) {
    const o = p.kind === "spec" ? 0 : ++ord;
    const f = p.pr === undefined ? null : p.pr;
    const link = f ? pr(f.declined ? "DECLINED" : "OPEN") : null;
    const branch = `feature/ABC-1-${o}`;
    const lower = p.after === undefined ? null : p.after;
    const { id: part } = one(
      `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, base_commit, state, head, pushed, pr, remote_pr, adopted, after_part,
          start_mode, created_at, updated_at)
        VALUES ($id, $o, $kind, 'Part', $branch, $target, $base, $state, $head, $pushed, $pr, $remote, $adopted, $after, $start, 1, 1) RETURNING id`,
      {
        id,
        o,
        kind: p.kind ?? (plan === "parts" ? "part" : "single"),
        branch,
        target: lower === null ? "main" : (branches[lower] as string),
        base: BASE,
        state: p.state,
        head: p.state === "planned" ? null : f?.unpushed ? NEW : HEAD,
        pushed: link === null ? null : HEAD,
        pr: link,
        remote: link === null ? null : n,
        adopted: p.adopted ? 1 : 0,
        after: lower === null ? null : (ids[lower] as number),
        start: lower === null ? "base" : "stack",
      },
    );
    ids.push(part);
    prs.push(link);
    branches.push(branch);
    if (f && link !== null) facts(part, link, f);
  }
  const row = () => taskRow(db, id) as TaskRow;
  // The Task view as the routes send it: the comments of each part need the user slug.
  const look = () => {
    const t = row();
    const r = rowDto(db, t, ME);
    const d: TaskDto = {
      ...taskDto(db, t),
      progress: r.progress,
      parts: taskDto(db, t).parts.map((p) => ({ ...p, comments: partComments(db, p, ME) })),
    };
    const v = partsPlan(d) ? subtaskView(d, null, OPTS) : taskView(d, OPTS);
    const s = rowStatus(r);
    // The rule of the table for every state: the row and the view name the same actor, and the header reads the same row.
    expect([s.text, v.needsYou]).toEqual([s.text, s.needsYou]);
    expect(rowStatus(d)).toEqual(s);
    // AC-PRG307: each wait of the user has one main button. A merged task with open checklist steps shows the checklist instead.
    if (v.needsYou && v.screen !== "end") expect([v.status, v.primary?.kind ?? null]).not.toEqual([v.status, null]);
    return [s.text, s.needsYou, v.primary?.kind ?? null];
  };
  // The submodule PROJ/lib with an open PR in the first part. unpushed: its commits are not on the server.
  const lib = (f: Facts) => {
    const part = ids[0] as number;
    const repo = one(
      `INSERT INTO task_repo (task, role, project, repo, parent, path, depth, access, base_branch, base_commit, created_at)
        VALUES ($id, 'submodule', 'PROJ', 'lib', $main, 'lib', 1, 'edit', 'main', $b, 1) RETURNING id`,
      { id, main, b: BASE },
    ).id;
    const link = pr();
    db.query("UPDATE pull_request SET repo = 'lib' WHERE id = $link").run({ link });
    db.query(
      `INSERT INTO task_pr (part, task_repo, branch, base_branch, base_commit, head, pushed, state, pr, remote_pr)
        VALUES ($part, $repo, 'b', 'main', $b, $h, $pushed, 'pr_open', $link, $n)`,
    ).run({ part, repo, b: BASE, h: f.unpushed ? NEW : HEAD, pushed: HEAD, link, n });
    facts(part, link, f);
    return link;
  };
  return { db, path, id, main, ids, prs, pr, one, row, look, lib };
}

const open = (pr: Facts, o: Partial<PartSpec> = {}): PartSpec => ({ state: "pr_open", pr, ...o });

describe("a task with one PR (spec.md section 6.12, the part wait table)", () => {
  const cases: [string, PartSpec, [string, boolean, string | null]][] = [
    ["nothing waits", open({}), ["Waiting for review", false, "go-pr"]],
    ["the build passed", open({ build: "passed" }), ["Waiting for review", false, "go-pr"]],
    ["b: declined", { state: "declined", pr: { declined: true } }, ["Needs you: the PR was declined", true, "go-pr"]],
    ["i: conflicts", open({ conflicted: true }), ["Needs you: conflicts with the base branch", true, "update"]],
    ["i, k: conflicts after a local update", open({ conflicted: true, unpushed: true }), ["Needs you: push the new commits", true, "push"]],
    ["k: commits not pushed", open({ unpushed: true, comments: 2 }), ["Needs you: push the new commits", true, "push"]],
    ["k: with replies", open({ unpushed: true, accepted: 1 }), ["Needs you: push the new commits", true, "push-post"]],
    ["m: replies", open({ accepted: 2, comments: 3 }), ["Needs you: 2 replies to post", true, "post-replies"]],
    ["m: one reply", open({ accepted: 1 }), ["Needs you: 1 reply to post", true, "post-replies"]],
    ["l: sorted", open({ sorted: 2, comments: 2 }), ["Needs you: 2 comment groups", true, "send-comments"]],
    ["l: sorted, before a reply", open({ sorted: 2, accepted: 1 }), ["Needs you: 2 comment groups", true, "send-comments"]],
    ["n: comments", open({ comments: 3, build: "failed" }), ["Needs you: 3 comments", true, "sort-comments"]],
    ["n: one comment", open({ comments: 1 }), ["Needs you: 1 comment", true, "sort-comments"]],
    ["o: build", open({ build: "failed" }), ["Needs you: the PR build failed", true, "find-cause"]],
    [
      "o: build in an approved PR",
      open({ build: "failed" }, { state: "approved" }),
      ["Needs you: the PR build failed", true, "find-cause"],
    ],
    ["p: changes", open({}, { state: "changes_requested" }), ["Needs you: a reviewer asks for changes", true, "tell"]],
    ["p: comments first", open({ comments: 1 }, { state: "changes_requested" }), ["Needs you: 1 comment", true, "sort-comments"]],
    ["a: a step runs", open({ running: true, unpushed: true, comments: 2 }), ["Working on the PR", false, null]],
  ];
  test.each(cases)("%s", (_, p, want) => {
    expect(setup("ready", "one", [p]).look()).toEqual(want);
  });

  test("h: built, no PR yet; g: another base branch comes first", () => {
    const h = setup("implementing", "one", [{ state: "self_reviewed", pr: null }]);
    expect(h.look()).toEqual(["Needs you: push and open the PR", true, "open-pr"]);
    h.db.query("INSERT INTO task_base_change (part, task_repo) VALUES ($part, $id)").run({ part: h.ids[0] as number, id: h.main });
    expect(h.look()).toEqual(["Needs you: update from the base branch", true, "update"]);
  });

  test("j: Claude asked for the newest base, and the base has new commits; without the question the row waits for the review", () => {
    const h = setup("ready", "one", [open({})]);
    setBaseMoves(h.db, h.id, [{ part: h.ids[0] as number, taskRepo: h.main, newCommits: 2 }], 1);
    expect(h.look()).toEqual(["Waiting for review", false, "go-pr"]);
    h.db
      .query("INSERT INTO task_step (task, part, ord, kind, state, detail_json, started_at) VALUES ($id, $p, 1, 'instruct', 'ok', $d, 1)")
      .run({ id: h.id, p: h.ids[0] as number, d: JSON.stringify({ needsBase: { reason: "The parser is only on main." } }) });
    expect(h.look()).toEqual(["Needs you: update from the base branch", true, "update"]);
  });

  test("o: the build of a submodule PR failed, and the build of the main PR passed", () => {
    const h = setup("ready", "one", [open({ build: "passed" })]);
    const lib = h.lib({ build: "failed" });
    expect(h.look()).toEqual(["Needs you: the PR build failed", true, "find-cause"]);
    // A merged PR needs nobody.
    h.db.query("UPDATE task_pr SET state = 'merged', pointer_state = 'merged_commit' WHERE pr = $lib").run({ lib });
    expect(h.look()).toEqual(["Waiting for review", false, "go-pr"]);
  });

  // library-again.md section 4: the base check and the sync cycle read a server only for these rows.
  test("a task with one repository has no row for a round, also with commits after its merge", () => {
    const h = setup("ready", "one", [open({ unpushed: true }, { state: "merged" })]);
    expect([roundRows(h.db, h.id), roundsDue(h.db)]).toEqual([[], []]);
    // The same facts of a library start a round.
    h.lib({});
    h.db.query("UPDATE task_pr SET state = 'merged', pushed = head, head = 'new'").run();
    expect([roundRows(h.db, h.id).length, roundsDue(h.db)]).toEqual([1, [h.id]]);
  });

  test("e, f: a PR of a submodule that did not open, then its merge", () => {
    const h = setup("ready", "one", [open({ comments: 1 })]);
    const part = h.ids[0] as number;
    const lib = h.one(
      `INSERT INTO task_repo (task, role, project, repo, parent, path, depth, access, base_branch, base_commit, created_at)
        VALUES ($id, 'submodule', 'PROJ', 'lib', $main, 'lib', 1, 'edit', 'main', $b, 1) RETURNING id`,
      { id: h.id, main: h.main, b: BASE },
    ).id;
    const add = (repo: number, state: string, remote: number | null) =>
      h.db
        .query(
          `INSERT INTO task_pr (part, task_repo, branch, base_branch, base_commit, head, state, remote_pr, pointer_state)
            VALUES ($part, $repo, 'b', 'main', $b, $h, $state, $remote, $ptr)`,
        )
        .run({ part, repo, b: BASE, h: HEAD, state, remote, ptr: repo === lib ? "task_branch" : null });
    add(lib, "failed", null);
    // The main repository has its row beside the submodule rows (repos.ts prRows).
    expect(h.look()).toEqual(["Needs you: a PR did not open", true, "retry-prs"]);
    h.db.query("UPDATE task_pr SET state = 'merged', remote_pr = 9, pushed = head WHERE part = $part").run({ part });
    expect(h.look()).toEqual(["Needs you: point at the merged submodule", true, "pointer"]);
  });
});

// AC-PRG284: one PR is open and the other one failed. The reason stays, and says when a later step changed its repository.
describe("the reason of a failed PR after a change of the part", () => {
  const OLD = "The last try was before the newest change of this part: The server is down.";
  const WHY = "The server is down.";
  for (const failed of ["main", "submodule"] as const)
    test(`the PR of the ${failed} repository failed`, () => {
      const h = setup("ready", "one", [open({})]);
      h.lib({});
      const part = h.ids[0] as number;
      const lib = h.one("SELECT id FROM task_repo WHERE role = 'submodule'").id;
      if (failed === "main") h.db.query("UPDATE task_part SET pr = NULL, remote_pr = NULL, pushed = NULL WHERE id = $part").run({ part });
      else h.db.query("UPDATE task_pr SET pr = NULL, remote_pr = NULL, pushed = NULL, state = 'failed', error = $e").run({ e: WHY });
      const step = (kind: string, state: string, item: string | null, detail: object) =>
        h.one(
          `INSERT INTO task_step (task, part, ord, kind, state, item, detail_json, started_at)
            VALUES ($id, $part, (SELECT COALESCE(MAX(ord), 0) + 1 FROM task_step), $kind, $state, $item, $d, 1) RETURNING id`,
          { id: h.id, part, kind, state, item, d: JSON.stringify(detail) },
        ).id;
      const name = failed === "main" ? "PROJ/repo" : "PROJ/lib";
      const [own, other] = failed === "main" ? [h.main, lib] : [lib, h.main];
      const update = (taskRepo: number) =>
        step("update", "ok", "U1", { update: { repos: [{ taskRepo, base: "main", mode: "merge", newBaseHead: "x" }], preHeads: [] } });
      const said = () => {
        const v = taskView({ ...taskDto(h.db, h.row()), progress: rowDto(h.db, h.row(), ME).progress }, OPTS);
        return [v.detail, v.primary?.label];
      };
      const again = `Try again for ${name}`;

      step("push", "failed", name, { notes: [WHY] });
      expect(said()).toEqual([WHY, again]);
      // The other repository changed, so the reason is still about the newest state.
      update(other);
      step("commit", "ok", "I1", { notes: [`Commit ${BASE}`] });
      expect(said()).toEqual([WHY, again]);

      const row = update(own);
      expect(said()).toEqual([OLD, again]);
      expect(h.look()).toEqual(["Needs you: a PR did not open", true, "retry-prs"]);
      h.db.query("UPDATE task_step SET detail_json = json_set(detail_json, '$.update.undone', json('true')) WHERE id = $row").run({ row });
      expect(said()).toEqual([WHY, again]);

      // A commit of a send. A new try has its own reason again.
      step("commit", "ok", "I2", { notes: [failed === "main" ? `Commit ${HEAD}` : `Commit ${HEAD} in lib`] });
      expect(said()).toEqual([OLD, again]);
      step("push", "failed", name, { notes: [WHY] });
      expect(said()).toEqual([WHY, again]);
    });
});

describe("a part with a submodule PR and a main PR (build-record.md section 15.6)", () => {
  const cases: [string, Facts, Facts, [string, boolean, string | null]][] = [
    ["nothing waits", {}, {}, ["Waiting for review", false, "go-pr"]],
    ["n: comments only on the submodule PR", { comments: 2 }, {}, ["Needs you: 2 comments", true, "sort-comments"]],
    ["n: comments on both: the sum", { comments: 2 }, { comments: 1 }, ["Needs you: 3 comments", true, "sort-comments"]],
    ["m: replies on one, comments on the other", { accepted: 1 }, { comments: 2 }, ["Needs you: 1 reply to post", true, "post-replies"]],
    ["m: replies on both: the sum", { accepted: 1 }, { accepted: 2 }, ["Needs you: 3 replies to post", true, "post-replies"]],
    ["l: groups on one, comments on the other", { comments: 4 }, { sorted: 2 }, ["Needs you: 2 comment groups", true, "send-comments"]],
    ["l: groups on both: the sum", { sorted: 1 }, { sorted: 2 }, ["Needs you: 3 comment groups", true, "send-comments"]],
    ["k: commits only in the submodule", { unpushed: true }, { comments: 1 }, ["Needs you: push the new commits", true, "push"]],
    ["k: with replies", { unpushed: true }, { accepted: 1 }, ["Needs you: push the new commits", true, "push-post"]],
  ];
  test.each(cases)("%s", (_, lib, main, want) => {
    for (const plan of ["one", "parts"] as const) {
      const h = setup("ready", plan, [open(main)]);
      h.lib(lib);
      expect(h.look()).toEqual(want);
    }
  });

  test("k: a merged submodule PR takes no push, and its comments do not count", () => {
    const h = setup("ready", "one", [open({})]);
    h.lib({ unpushed: true, comments: 1 });
    h.db.query("UPDATE task_pr SET state = 'merged', pointer_state = 'merged_commit'").run();
    expect(h.look()).toEqual(["Waiting for review", false, "go-pr"]);
  });
});

describe("a task with several PRs (spec.md section 6.12, Several parts)", () => {
  test("part 1 waits with comments while part 2 builds", () => {
    const h = setup("implementing", "parts", [open({ comments: 3 }), { state: "implementing" }]);
    expect(h.look()).toEqual(["Needs you: 3 comments", true, "sort-comments"]);
  });

  test("part 1 waits for a review while part 2 builds", () => {
    const h = setup("implementing", "parts", [open({}), { state: "implementing" }]);
    expect(h.look()).toEqual(["Building part 2 of 2", false, null]);
  });

  test("two parts wait: the first one and 1 more", () => {
    const h = setup("ready", "parts", [open({ build: "failed" }), { state: "declined", pr: { declined: true } }]);
    expect(h.look()).toEqual(["Needs you: the PR build failed, and 1 more", true, "find-cause"]);
  });

  test("a part ready for its PR click comes before an earlier part with comments", () => {
    const h = setup("implementing", "parts", [open({ comments: 1 }), { state: "self_reviewed" }]);
    expect(h.look()).toEqual(["Needs you: push and open the PR, and 1 more", true, "open-pr"]);
  });

  test("Claude works on part 1 and part 2 waits for a review; then part 2 gets a comment", () => {
    const h = setup("ready", "parts", [open({ running: true, comments: 2 }), open({})]);
    expect(h.look().slice(0, 2)).toEqual(["Working on the PR", false]);
    const busy = setup("ready", "parts", [open({ running: true, comments: 2 }), open({ comments: 1 })]);
    expect(busy.look()).toEqual(["Needs you: 1 comment", true, "sort-comments"]);
  });

  test("d: the lower part merged; before the base check told how, no part waits", () => {
    const h = setup("ready", "parts", [{ state: "merged", pr: {} }, open({ comments: 1 }, { after: 0 })]);
    h.db.query("UPDATE pull_request SET state = 'MERGED' WHERE id = $id").run({ id: h.prs[0] as number });
    expect(h.look()).toEqual(["Needs you: 1 comment", true, "sort-comments"]);
    setLowerHow(h.db, h.ids[1] as number, "merge");
    expect(h.look()).toEqual(["Needs you: move a part to its new base", true, "move"]);
  });

  test("a part on hold beside a part with comments: the comments wait, and the held part alone waits for no one", () => {
    const hold = (h: ReturnType<typeof setup>) =>
      h.db
        .query("UPDATE task_part SET blocked_json = $b WHERE id = $id")
        .run({ id: h.ids[1] as number, b: JSON.stringify({ kind: "held", step: null, text: "On hold." }) });
    const h = setup("implementing", "parts", [open({ comments: 1 }), { state: "implementing" }]);
    hold(h);
    expect(h.look()).toEqual(["Needs you: 1 comment", true, "sort-comments"]);
    const alone = setup("implementing", "parts", [open({}), { state: "implementing" }]);
    hold(alone);
    expect(alone.look()).toEqual(["On hold", false, "continue-part"]);
  });

  test("a PR outside the app never waits for the user, but its decline does", () => {
    const h = setup("ready", "parts", [open({ comments: 2, build: "failed" }, { adopted: true })]);
    expect(h.look()).toEqual(["Waiting for review", false, "go-pr"]);
    const d = setup("ready", "parts", [{ state: "declined", adopted: true, pr: { declined: true } }, open({})]);
    expect(d.look()).toEqual(["Needs you: the PR was declined", true, "go-pr"]);
  });

  test("the spec part: its comments and its decline wait; its build does not", () => {
    const spec = (pr: Facts, state: PartState = "pr_open") =>
      setup("implementing", "parts", [
        { state, kind: "spec", pr },
        { state: "planned", after: 0 },
      ]);
    expect(spec({ build: "failed" }).look()).toEqual(["Waiting for a review of the plan", false, "go-pr"]);
    expect(spec({ comments: 1 }).look()).toEqual(["Needs you: 1 comment", true, "sort-comments"]);
    expect(spec({}, "changes_requested").look()).toEqual(["Needs you: a reviewer asks for changes", true, "tell"]);
    expect(spec({ declined: true }, "declined").look()).toEqual(["Needs you: the spec PR is declined", true, "drop"]);
  });

  test("a task that builds its sub-tasks: the same waits", () => {
    const h = setup("implementing", "parts", [open({ build: "failed" }), { state: "implementing" }]);
    h.db.query("UPDATE task SET subtasks = 1, size = 'small', settings_json = '{}' WHERE id = $id").run({ id: h.id });
    for (const [i, category] of ["indeterminate", "new"].entries()) {
      const key = `ABC-${i + 2}`;
      h.db.query("UPDATE task_part SET keys_json = $k WHERE id = $id").run({ k: JSON.stringify([key]), id: h.ids[i] as number });
      h.db
        .query("INSERT INTO task_subtask (task, key, ord, summary, category, read_at) VALUES ($id, $key, $i, 'S', $category, 1)")
        .run({ id: h.id, key, i, category });
    }
    expect(h.look()).toEqual(["Needs you: the PR build failed", true, "find-cause"]);
  });
});

// get-commits.md section 5: commits on the task branch of the server that the task does not have. look compares the row and the view.
describe("commits of other people on the task branch", () => {
  const GET = "Needs you: get the new commits of the branch";
  const theirs = (h: ReturnType<typeof setup>, i = 0, repo = h.main) =>
    setBaseMoves(
      h.db,
      h.id,
      [
        {
          part: h.ids[i] as number,
          taskRepo: repo,
          newCommits: 0,
          theirs: { count: 1, newest: [{ hash: NEW, author: "Anna", title: "Fix" }] },
        },
      ],
      1,
    );
  const cases: [string, PartSpec, [string, boolean, string | null]][] = [
    ["nothing to push: no Needs you", open({}), ["Waiting for review", false, "get-commits"]],
    ["a push", open({ unpushed: true, comments: 2 }), [GET, true, "get-commits"]],
    ["a push with replies", open({ unpushed: true, accepted: 1 }), [GET, true, "get-commits"]],
    ["conflicts", open({ conflicted: true }), [GET, true, "get-commits"]],
    ["comments first", open({ comments: 1 }), ["Needs you: 1 comment", true, "sort-comments"]],
    ["a build", open({ build: "failed" }), ["Needs you: the PR build failed", true, "find-cause"]],
    ["a merged part", { state: "merged", pr: {} }, ["Done", false, "close"]],
  ];
  test.each(cases)("%s", (_, p, want) => {
    const h = setup("ready", "one", [p]);
    theirs(h);
    expect(h.look().slice(1)).toEqual(want.slice(1));
    if (p.state !== "merged") expect(h.look()[0]).toBe(want[0]);
  });

  test("before the first PR, in a stack, and for a submodule", () => {
    const one = setup("implementing", "one", [{ state: "self_reviewed", pr: null }]);
    theirs(one);
    expect(one.look()).toEqual([GET, true, "get-commits"]);
    const stack = setup("implementing", "parts", [open({}), open({ unpushed: true })]);
    theirs(stack, 1);
    expect(stack.look()).toEqual([GET, true, "get-commits"]);
    const multi = setup("ready", "one", [open({})]);
    multi.lib({ unpushed: true });
    theirs(multi, 0, multi.one("SELECT id FROM task_repo WHERE role = 'submodule'", {}).id);
    expect(multi.look()).toEqual([GET, true, "get-commits"]);
  });

  // AC-PRG178: the app cannot get these commits, so the row does not ask for that click.
  test("a rewritten branch: the row names the missing commits, and the view offers Check again", () => {
    const LOST = "Needs you: commits of the branch are missing";
    for (const p of [open({ unpushed: true }), open({ conflicted: true })]) {
      const h = setup("ready", "one", [p]);
      const move = { part: h.ids[0] as number, taskRepo: h.main, newCommits: 0, theirs: null, rewrote: "Somebody rewrote the branch." };
      setBaseMoves(h.db, h.id, [move], 1);
      expect(h.look()).toEqual([LOST, true, "check-again"]);
    }
  });

  test("one branch is only new and the other one is rewritten: Check again for both, and the row says so", () => {
    const LOST = "Needs you: commits of the branch are missing";
    for (const plan of ["one", "parts"] as const)
      for (const lost of ["main", "submodule"]) {
        const h = setup("ready", plan, [open({ unpushed: true })]);
        h.lib({ unpushed: true });
        const news = { count: 1, newest: [{ hash: NEW, author: "Anna", title: "Fix" }] };
        const moves = (h.db.query("SELECT id, role FROM task_repo").all() as { id: number; role: string }[]).map((r) => ({
          part: h.ids[0] as number,
          taskRepo: r.id,
          newCommits: 0,
          ...(r.role === lost ? { theirs: null, rewrote: "Somebody rewrote the branch." } : { theirs: news }),
        }));
        setBaseMoves(h.db, h.id, moves, 1);
        expect(h.look()).toEqual([LOST, true, "check-again"]);
      }
  });

  test("the lower part merged and this part has new commits", () => {
    const h = setup("ready", "parts", [{ state: "merged", pr: {} }, open({ unpushed: true }, { after: 0 })]);
    h.db.query("UPDATE pull_request SET state = 'MERGED' WHERE id = $id").run({ id: h.prs[0] as number });
    setLowerHow(h.db, h.ids[1] as number, "merge");
    theirs(h, 1);
    expect(h.look()).toEqual([GET, true, "get-commits"]);
  });
});

// A repository that changes for the first time after the main PR opened (add-repo.md, WAR-4): commits and no PR.
describe("a late repository without a PR", () => {
  type Late = { role?: "submodule" | "added"; state?: string; pushed?: string | null; head?: string; part?: number };
  const late = (h: ReturnType<typeof setup>, repo: string, o: Late = {}) => {
    const added = o.role === "added";
    const { id } = h.one(
      `INSERT INTO task_repo (task, role, project, repo, parent, path, depth, access, base_branch, base_commit, created_at)
        VALUES ($id, $role, 'PROJ', $repo, $parent, $path, $depth, 'edit', 'main', $b, 1) RETURNING id`,
      {
        id: h.id,
        role: o.role ?? "submodule",
        repo,
        parent: added ? null : h.main,
        path: added ? null : repo,
        depth: added ? 0 : 1,
        b: BASE,
      },
    );
    h.db
      .query(
        `INSERT INTO task_pr (part, task_repo, branch, base_branch, base_commit, head, pushed, state)
          VALUES ($part, $repo, 'b', 'main', $b, $head, $pushed, $state)`,
      )
      .run({
        part: h.ids[o.part ?? 0] as number,
        repo: id,
        b: BASE,
        head: o.head ?? NEW,
        pushed: o.pushed ?? null,
        state: o.state ?? "changed",
      });
    return id;
  };
  const label = (h: ReturnType<typeof setup>) => {
    const d = taskDto(h.db, h.row());
    return (partsPlan(d) ? subtaskView(d, null, OPTS) : taskView(d, OPTS)).primary?.label;
  };
  const ONE = ["Needs you: push and open 1 more PR", true, "open-pr"];

  test("a submodule and an added repository: the row and the button name the PR, before the push of the main repository", () => {
    for (const role of ["submodule", "added"] as const)
      for (const plan of ["one", "parts"] as const)
        for (const unpushed of [false, true]) {
          const h = setup("ready", plan, [open({ unpushed, comments: 1, accepted: 1 })]);
          late(h, "lib", { role });
          expect(h.look()).toEqual(ONE);
          expect(label(h)).toBe("Push and open the PR for PROJ/lib…");
        }
  });

  test("a branch that is on the server without its PR waits too; a branch without commits does not", () => {
    const h = setup("ready", "one", [open({})]);
    late(h, "lib", { state: "pushed", pushed: NEW });
    expect(h.look()).toEqual(ONE);
    const none = setup("ready", "one", [open({})]);
    late(none, "lib", { head: BASE, pushed: BASE });
    expect(none.look()).toEqual(["Waiting for review", false, "go-pr"]);
  });

  test("two late repositories: the count; a failed one comes first", () => {
    const h = setup("ready", "one", [open({})]);
    late(h, "lib");
    const tools = late(h, "tools", { role: "added" });
    expect(h.look()).toEqual(["Needs you: push and open 2 more PRs", true, "open-pr"]);
    expect(label(h)).toBe("Push and open 2 PRs…");
    h.db.query("UPDATE task_pr SET state = 'failed', error = 'No.' WHERE task_repo = $tools").run({ tools });
    expect(h.look()).toEqual(["Needs you: a PR did not open", true, "retry-prs"]);
    expect(label(h)).toBe("Try again for PROJ/tools");
    h.db.query("UPDATE task_pr SET state = 'pr_open', remote_pr = 9 WHERE task_repo = $tools").run({ tools });
    expect(h.look()).toEqual(ONE);
  });

  test("a pointer move comes first", () => {
    const h = setup("ready", "one", [open({})]);
    h.lib({});
    late(h, "tools");
    h.db.query("UPDATE task_pr SET state = 'merged', pointer_state = 'task_branch' WHERE pr IS NOT NULL").run();
    expect(h.look()).toEqual(["Needs you: point at the merged submodule", true, "pointer"]);
    h.db.query("UPDATE task_pr SET pointer_state = 'merged_commit' WHERE pr IS NOT NULL").run();
    expect(h.look()).toEqual(ONE);
  });

  test("otherState: the state of another repository from its stored row (add-repo.md section 12.4)", () => {
    const row = {
      role: "submodule",
      id: 1,
      pointer: null,
      state: "changed",
      remotePr: null,
      head: NEW,
      pushed: null,
      same: false,
      again: undefined,
    } as const;
    const cases: [Partial<Record<keyof typeof row, unknown>>, ReturnType<typeof otherState>, boolean][] = [
      [{ head: null }, "none", false],
      [{ same: true }, "none", false],
      [{}, "late", true],
      [{ state: "failed" }, "late", true],
      [{ state: "pushed", pushed: NEW }, "late", true],
      [{ state: "pr_open", remotePr: 9, pushed: HEAD }, "ahead", true],
      [{ state: "failed", remotePr: 9, pushed: HEAD }, "ahead", true],
      [{ state: "pr_open", remotePr: 9, pushed: NEW }, "open", true],
      [{ state: "merged", remotePr: 9, pushed: HEAD }, "merged", false],
      // library-again.md section 3: until the next base check starts the round.
      [{ state: "merged", remotePr: 9, pushed: HEAD, again: true }, "again", true],
      [{ state: "declined", remotePr: 9, pushed: HEAD }, "declined", false],
    ];
    for (const [o, want, on] of cases) {
      const r = { ...row, ...o } as Parameters<typeof otherOpen>[0][number];
      expect([o, otherState(r), otherOpen([r])]).toEqual([o, want, on]);
      expect(otherOpen([{ ...r, role: "added" }])).toBe(on);
      // The merged main row never goes on.
      expect(otherOpen([{ ...r, role: "main" }])).toBe(false);
    }
  });

  test("a push of the main repository waits for the base check only while a submodule has the state again", () => {
    const pr = { pointer: null, path: "lib", same: undefined, project: "PROJ", landed: undefined, error: null } as const;
    const main = {
      ...pr,
      id: null,
      taskRepo: 1,
      role: "main",
      path: null,
      repo: "app",
      state: "pr_open",
      remotePr: 5,
      head: NEW,
      pushed: HEAD,
    };
    const kind = (role: string, again?: true) =>
      partWait({
        id: 1,
        ord: 1,
        kind: "single",
        state: "pr_open",
        adopted: false,
        head: NEW,
        pushed: HEAD,
        prState: "OPEN",
        bases: [],
        busy: false,
        lower: false,
        asked: false,
        build: null,
        prs: [main, { ...pr, id: 1, taskRepo: 2, role, repo: "lib", state: "merged", remotePr: 9, head: NEW, pushed: HEAD, again }],
      } as unknown as PartFacts)?.kind;
    expect([kind("submodule", true), kind("submodule"), kind("added", true)]).toEqual([undefined, "push", "push"]);
  });

  test("after the main PR merged, each other repository waits until its own PR ends; a declined main PR takes no late PR", () => {
    for (const plan of ["one", "parts"] as const)
      for (const role of ["submodule", "added"] as const) {
        const m = setup("ready", plan, [{ state: "merged", pr: { unpushed: true } }]);
        m.db.query("UPDATE pull_request SET state = 'MERGED'").run();
        expect(m.look().slice(0, 2)).toEqual(["Merged", false]);
        // Each state of the other repository: look() proves that the list and the Task view agree, and the sentence names the wait.
        const says = () => {
          const d = taskDto(m.db, m.row());
          return (partsPlan(d) ? subtaskView(d, null, OPTS) : taskView(d, OPTS)).status;
        };
        const tools = late(m, "tools", { role, state: "failed" });
        expect(m.look()).toEqual(ONE);
        expect(says()).toContain("main PR merged. PROJ/tools has commits and no PR yet.");
        expect(label(m)).toBe("Push and open the PR for PROJ/tools…");
        const set = (state: string, pushed = NEW) =>
          m.db
            .query("UPDATE task_pr SET state = $state, pushed = $pushed, remote_pr = 9 WHERE task_repo = $tools")
            .run({ state, pushed, tools });
        set("pr_open", HEAD);
        expect(m.look()).toEqual(["Needs you: push the new commits", true, "push"]);
        expect(says()).toContain("main PR merged. PROJ/tools has new commits that are not on the server yet.");
        set("pr_open");
        expect(m.look()).toEqual(["Waiting for review", false, "go-pr"]);
        expect(says()).toContain("main PR merged. Waiting for the PROJ/tools PR.");
        expect(label(m)).toBe("Go to PROJ/tools #9");
        for (const end of ["merged", "declined"]) {
          set(end);
          expect(m.look().slice(0, 2)).toEqual(["Merged", false]);
          expect(says()).toMatch(end === "merged" ? /all PRs merged\./i : /main PR merged\. The PROJ\/tools PR was declined\.$/);
        }
        m.db.query("UPDATE task_pr SET state = 'changed', head = base_commit, remote_pr = NULL WHERE task_repo = $tools").run({ tools });
        expect(m.look().slice(0, 2)).toEqual(["Merged", false]);
        expect(says()).toMatch(/merged\.$/);
      }
    // The next part builds, and the added repository of the merged part still has its button.
    const next = setup("implementing", "parts", [{ state: "merged", pr: {} }, { state: "implementing" }]);
    late(next, "lib", { role: "added" });
    expect(next.look()).toEqual(ONE);
    const d = setup("ready", "one", [{ state: "declined", pr: { declined: true } }]);
    late(d, "lib");
    expect(d.look()).toEqual(["Needs you: the PR was declined", true, "go-pr"]);
  });

  test("a closed task waits for nothing, and Reopen brings the wait back", () => {
    const h = setup("ready", "one", [open({})]);
    late(h, "lib");
    h.db.query("UPDATE task SET state = 'done', closed_at = 5, closed_from = 'ready' WHERE id = $id").run({ id: h.id });
    expect(h.look().slice(0, 2)).toEqual(["Closed", false]);
    h.db.query("UPDATE task SET state = 'ready', closed_at = NULL, closed_from = NULL WHERE id = $id").run({ id: h.id });
    expect(h.look()).toEqual(ONE);
  });

  test("a part of several: the late repository of part 1 waits while part 2 builds", () => {
    const h = setup("implementing", "parts", [open({}), { state: "implementing" }]);
    late(h, "lib");
    expect(h.look()).toEqual(ONE);
    const step = setup("implementing", "parts", [open({ running: true }), { state: "implementing" }]);
    late(step, "lib");
    expect(step.look()[1]).toBe(false);
  });

  test("the notification: one event for the first late repository, none for the second, and none after the PR opened", () => {
    const h = setup("ready", "one", [open({})]);
    const note = (now: number) => noteTaskWaits(h.db, [h.id], now, { me: ME });
    expect(note(10)).toBe(false);
    late(h, "lib");
    expect(note(11)).toBe(true);
    expect(claimTaskEvents(h.db, 12, ME).map((e) => e.text)).toEqual(["Needs you: push and open 1 more PR"]);
    late(h, "tools");
    expect(note(13)).toBe(false);
    h.db.query("UPDATE task_pr SET state = 'pr_open', remote_pr = 9").run();
    expect(note(14)).toBe(false);
  });

  test("the line on the main PR in the list says the same", () => {
    const h = setup("ready", "one", [open({})]);
    late(h, "lib");
    const row = listPrs(h.db, ME).find((p) => p.id === h.prs[0]);
    expect(row?.taskLine).toMatchObject({ status: ONE[0], needsYou: true });
  });
});

// docs/plans/review-v2/no-main-pr.md: the main repository has no change, so its head is the base commit. The page is package NM2.
describe("a part without a main PR", () => {
  type Row = { state?: string; pr?: boolean; pushed?: string; same?: boolean };
  // rows: the added repositories lib1, lib2. main: the main repository has a commit.
  const waitOf = (state: PartState, rows: Row[], o: { main?: boolean } = {}) => {
    const h = setup(state === "self_reviewed" ? "implementing" : "ready", "one", [{ state, pr: null }]);
    if (!o.main) h.db.query("UPDATE task_part SET head = base_commit").run();
    rows.forEach((r, i) => {
      const { id: repo } = h.one(
        `INSERT INTO task_repo (task, role, project, repo, depth, access, base_branch, base_commit, created_at)
          VALUES ($id, 'added', 'PROJ', $repo, 0, 'edit', 'main', $b, 1) RETURNING id`,
        { id: h.id, repo: `lib${i + 1}`, b: BASE },
      );
      const link = r.pr ? h.pr() : null;
      h.db
        .query(
          `INSERT INTO task_pr (part, task_repo, branch, base_branch, base_commit, head, pushed, state, pr, remote_pr)
            VALUES ($part, $repo, 'b', 'main', $b, $head, $pushed, $state, $link, $n)`,
        )
        .run({
          part: h.ids[0] as number,
          repo,
          b: BASE,
          head: r.same ? BASE : HEAD,
          pushed: r.pushed ?? (r.pr ? HEAD : null),
          state: r.state ?? (r.pr ? "pr_open" : "changed"),
          link,
          n: link === null ? null : i + 7,
        });
    });
    const d = rowDto(h.db, h.row(), ME);
    const w = d.progress.waits[0];
    return { ...h, kind: w?.kind ?? null, text: rowStatus(d).text };
  };

  test("nothing changed: the part waits for a click, and no notice says that it is ready for its PR", () => {
    for (const rows of [[], [{ same: true }]]) {
      const h = waitOf("self_reviewed", rows);
      expect([h.kind, h.text]).toEqual(["no-change", "Needs you: there is no change to push"]);
      noteTaskWaits(h.db, [h.id], 10, { me: ME });
      expect(claimTaskEvents(h.db, 11, ME).map((e) => e.text)).toEqual(["Needs you: there is no change to push"]);
    }
    expect(waitOf("self_reviewed", [{}]).kind).toBe("open-pr");
    expect(waitOf("self_reviewed", [], { main: true }).kind).toBe("open-pr");
  });

  test("the part follows its other repositories: a review, a late one, a failed one, and a push", () => {
    const of = (...a: Parameters<typeof waitOf>) => {
      const h = waitOf(...a);
      return [h.kind, h.text];
    };
    expect(of("pr_open", [{ pr: true }])).toEqual([null, "Waiting for review"]);
    expect(of("pr_open", [{ pr: true }, {}])).toEqual(["late-pr", "Needs you: push and open 1 more PR"]);
    expect(of("pr_open", [{ pr: true }, { state: "failed" }])).toEqual(["open-failed", "Needs you: a PR did not open"]);
    expect(of("pr_open", [{ pr: true, pushed: BASE }])[0]).toBe("push");
    expect(of("declined", [{ pr: true, state: "declined" }])).toEqual(["declined", "Needs you: the PR was declined"]);
    // Rule 7: a commit in the main repository after the PR of lib1 opened.
    expect(of("pr_open", [{ pr: true }], { main: true })).toEqual(["late-pr", "Needs you: push and open 1 more PR"]);
  });

  test("AC-PRG214, AC-PRG218: uncommitted work after the last merge needs the user, and an unchanged main repository waits for no push", () => {
    const h = waitOf("pr_open", [{ pr: true, state: "merged" }]);
    const text = () => rowStatus(rowDto(h.db, h.row(), ME)).text;
    const hold = { kind: "uncommitted" as const, text: "PROJ/repo has changes." };
    setPartHold(h.db, h.ids[0] as number, hold);
    expect(text()).toBe("Needs you: check the folder and the branch of the part");
    expect(taskDto(h.db, h.row()).parts[0]?.hold).toEqual(hold);
    // The app tries again by itself.
    setPartHold(h.db, h.ids[0] as number, { kind: "unread", text: "The app could not read main." });
    expect(text()).toBe("Waiting to check the merge");
    // AC-PRG235: a declined PR merged later, or a reviewer asked for changes before the merge.
    for (const [state, before] of [
      ["declined", "Needs you: the PR was declined"],
      ["changes_requested", "Needs you: a reviewer asks for changes"],
    ] as const) {
      const d = waitOf(state, [{ pr: true, state: "merged" }]);
      const now = () => rowStatus(rowDto(d.db, d.row(), ME)).text;
      expect(now()).toBe(before);
      setPartHold(d.db, d.ids[0] as number, hold);
      expect(now()).toBe("Needs you: check the folder and the branch of the part");
      setPartHold(d.db, d.ids[0] as number, { kind: "unread", text: "The app could not read main." });
      expect(now()).toBe("Waiting to check the merge");
      // AC-PRG241: a hold for commits of a colleague that stays from before the decline.
      setPartHold(d.db, d.ids[0] as number, { kind: "theirs", text: "The branch has commits." });
      expect(now()).toStartWith("Needs you: ");
    }
    setPartHold(h.db, h.ids[0] as number, null);
    expect(taskDto(h.db, h.row()).parts[0]?.hold).toBeUndefined();
    h.db.query("UPDATE task_part SET pushed = $old").run({ old: "c".repeat(40) });
    expect(text()).toBe("Waiting for review");
  });

  test("a failed PR of a changed main repository keeps its failure beside an open library PR", () => {
    const step = (h: { db: Database; id: number; ids: number[] }, detail: object) =>
      h.db
        .query(
          `INSERT INTO task_step (task, part, ord, kind, item, state, detail_json, started_at)
            VALUES ($id, $part, 1, 'push', 'PROJ/repo', 'failed', $d, 1)`,
        )
        .run({ id: h.id, part: h.ids[0] as number, d: JSON.stringify({ notes: ["Refused."], ...detail }) });
    const main = (h: { db: Database; row: () => TaskRow }) => taskDto(h.db, h.row()).prs.find((r) => r.role === "main");
    const real = waitOf("self_reviewed", [{ pr: true }], { main: true });
    step(real, {});
    expect(rowDto(real.db, real.row(), ME).progress.waits[0]?.kind).toBe("open-failed");
    expect(main(real)).toMatchObject({ state: "failed", error: "Refused." });
    expect(main(real)?.same).toBeUndefined();
    // Rule 1: the refusal of an empty PR at this head.
    const empty = waitOf("pr_open", [{ pr: true }], { main: true });
    const landed = { head: HEAD, to: "main", onto: BASE };
    step(empty, { landed });
    expect(rowDto(empty.db, empty.row(), ME).progress.waits).toEqual([]);
    expect(main(empty)).toMatchObject({ state: "changed", error: null, same: true, landed: true });
    // AC-PRG217: the refusal of an older commit, of another target branch, and of a mark that ended is not true any more.
    for (const x of [{ head: "c".repeat(40) }, { to: "release" }, { end: "over" }]) {
      const old = waitOf("pr_open", [{ pr: true }], { main: true });
      step(old, { landed: { ...landed, ...x } });
      expect(rowDto(old.db, old.row(), ME).progress.waits.map((w) => w.kind)).toEqual(["late-pr"]);
      expect(main(old)).toMatchObject({ state: "changed", error: null });
      expect(main(old)?.same).toBeUndefined();
    }
    // Without another repository, the sentence of the refusal is the way on.
    const alone = waitOf("self_reviewed", [], { main: true });
    step(alone, { landed });
    expect(rowDto(alone.db, alone.row(), ME).progress.waits[0]?.kind).toBe("open-pr");
  });
});

describe("the list query", () => {
  test("five tasks take no more queries than one, when no part has comments or several repositories", () => {
    const h = setup("ready", "one", [open({ build: "failed" })]);
    const rows = [h.row()];
    for (let i = 2; i <= 5; i++) {
      const { id } = h.one(
        `INSERT INTO task (project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
          VALUES ('PROJ', 'repo', 'ABC-1' || $i, 'T', 'ready', 'main', 's', 1, 1) RETURNING id`,
        { i },
      );
      h.db
        .query(
          `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, head, pushed, pr, remote_pr, created_at, updated_at)
            VALUES ($id, 1, 'single', 'Part', 'x' || $i, 'main', 'pr_open', $h, $h, $pr, $i, 1, 1)`,
        )
        .run({ id, i, h: HEAD, pr: h.pr() });
      rows.push(taskRow(h.db, id) as TaskRow);
    }
    const query = h.db.query.bind(h.db);
    const count = (list: TaskRow[]) => {
      let n = 0;
      h.db.query = ((sql: string) => {
        n++;
        return query(sql);
      }) as typeof h.db.query;
      const out = rowDtos(h.db, list, ME);
      h.db.query = query as typeof h.db.query;
      return { n, texts: out.map((r) => rowStatus(r).text) };
    };
    const one = count(rows.slice(0, 1));
    const five = count(rows);
    expect(one.texts).toEqual(["Needs you: the PR build failed"]);
    expect(five.texts).toEqual(["Needs you: the PR build failed", ...Array(4).fill("Waiting for review")]);
    expect(five.n).toBe(one.n);
  });
});

describe("the notification of a part wait (spec.md section 6.25.7)", () => {
  const note = (h: { db: Database; id: number }, now: number, db = h.db) => noteTaskWaits(db, [h.id], now, { me: ME });
  const texts = (db: Database, now: number) => claimTaskEvents(db, now, ME).map((e) => e.text);
  const again = (path: string) => {
    const db = openDb(path);
    dbs.push(db);
    return db;
  };
  const comment = (db: Database, pr: number, id: number) =>
    db
      .query(
        "INSERT INTO comment (pr, comment_id, version, root_id, author_slug, text, created_at, updated_at) VALUES ($pr, $id, 0, $id, 'ann', 'x', $id, $id)",
      )
      .run({ pr, id });

  test("one event per change of the reason: more comments give none, a failed build after them gives one", () => {
    const h = setup("ready", "one", [open({})]);
    const pr = h.prs[0] as number;
    expect(note(h, 10)).toBe(false);
    comment(h.db, pr, 101);
    expect(note(h, 11)).toBe(true);
    expect(texts(h.db, 12)).toEqual(["Needs you: 1 comment"]);
    comment(h.db, pr, 102);
    expect(note(h, 13)).toBe(false);
    h.db.query("DELETE FROM comment").run();
    h.db.query("INSERT INTO pr_build (pr, head, stats_json, builds_json, read_at) VALUES ($pr, $h, $s, '[]', 1)").run({
      pr,
      h: HEAD,
      s: JSON.stringify({ successful: 0, inProgress: 0, failed: 1, cancelled: 0, unknown: 0 }),
    });
    expect(note(h, 14)).toBe(true);
    expect(texts(h.db, 15)).toEqual(["Needs you: the PR build failed"]);
    expect(note(h, 16)).toBe(false);
  });

  // task-comments.md section 3.3: Claude works while the sort runs. The wait that a Stop brings back is not new.
  test("a sort of the comments: the row says that Claude works, a Stop gives no event, and its groups give one", () => {
    const h = setup("ready", "one", [open({ comments: 2 })]);
    expect(note(h, 10)).toBe(true);
    texts(h.db, 11);
    const status = (s: string) => h.db.query("UPDATE review_run SET status = $s").run({ s });
    h.db
      .query(
        `INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, status, started_at)
          VALUES ($pr, 'reply', 'general', '', 'k', $h, $h, 'running', 1)`,
      )
      .run({ pr: h.prs[0] as number, h: HEAD });
    expect(h.look()).toEqual(["Working on the PR", false, null]);
    expect(note(h, 12)).toBe(false);
    status("cancelled");
    expect(h.look().slice(0, 2)).toEqual(["Needs you: 2 comments", true]);
    expect(note(h, 13)).toBe(false);
    status("running");
    expect(note(h, 14)).toBe(false);
    status("completed");
    h.db
      .query(
        `INSERT INTO review_item (run, kind, payload_json, body, status, thread)
          SELECT id, 'reply', '{"thread":101,"replyTo":101,"judgement":"valid","group":1}', 'Agreed.', 'new', 101 FROM review_run`,
      )
      .run();
    expect(note(h, 15)).toBe(true);
    expect(texts(h.db, 16)).toEqual(["Needs you: 1 comment group"]);
  });

  test("a comment on the submodule PR gives one event; more comments on either PR give none", () => {
    const h = setup("ready", "one", [open({})]);
    const lib = h.lib({});
    expect(note(h, 10)).toBe(false);
    comment(h.db, lib, 101);
    expect(note(h, 11)).toBe(true);
    expect(texts(h.db, 12)).toEqual(["Needs you: 1 comment"]);
    comment(h.db, lib, 102);
    comment(h.db, h.prs[0] as number, 101);
    expect(note(h, 13)).toBe(false);
    expect(note(h, 14, again(h.path))).toBe(false);
  });

  test("a failed build of a new head gives one more event", () => {
    const h = setup("ready", "one", [open({ build: "failed" })]);
    expect(note(h, 10)).toBe(true);
    h.db.query("UPDATE pr_build SET head = $h").run({ h: NEW });
    h.db.query("UPDATE pull_request SET source_head = $h").run({ h: NEW });
    expect(note(h, 11)).toBe(true);
    expect(note(h, 12)).toBe(false);
  });

  test("a red build that runs again and fails again gives no second event, also after a restart", () => {
    const h = setup("ready", "one", [open({ build: "failed" })]);
    const stats = (o: object) =>
      h.db.query("UPDATE pr_build SET stats_json = $s").run({
        s: JSON.stringify({ successful: 0, inProgress: 0, failed: 0, cancelled: 0, unknown: 0, ...o }),
      });
    expect(note(h, 10)).toBe(true);
    for (const now of [11, 13]) {
      stats({ inProgress: 1 });
      expect(note(h, now)).toBe(false);
      stats({ failed: 1 });
      expect(h.look()[0]).toBe("Needs you: the PR build failed");
      expect(note(h, now + 1, now === 13 ? again(h.path) : h.db)).toBe(false);
    }
  });

  test("after a restart, the same state gives no event, also when one of two waits went before", () => {
    const h = setup("ready", "parts", [open({ comments: 1 }), open({ build: "failed" })]);
    expect(note(h, 10)).toBe(true);
    expect(note(h, 11, again(h.path))).toBe(false);
    h.db.query("DELETE FROM comment").run();
    expect(note(h, 12)).toBe(false);
    expect(note(h, 13, again(h.path))).toBe(false);
  });

  test("a wait that needs a base check gives no second event when the check runs again after a restart", () => {
    const h = setup("ready", "parts", [{ state: "merged", pr: {} }, open({}, { after: 0 })]);
    setLowerHow(h.db, h.ids[1] as number, "merge");
    setBaseMoves(h.db, h.id, [], 1);
    expect(note(h, 10)).toBe(true);
    const db = again(h.path);
    expect(note(h, 11, db)).toBe(false);
    setLowerHow(db, h.ids[1] as number, "merge");
    setBaseMoves(db, h.id, [], 2);
    expect(note(h, 12, db)).toBe(false);
  });

  test("without the PR facts of the caller, a part wait gives no event and keeps the last one", () => {
    const h = setup("ready", "one", [open({ comments: 1 })]);
    expect(noteTaskWaits(h.db, [h.id], 10)).toBe(false);
    expect(note(h, 11)).toBe(true);
    expect(noteTaskWaits(h.db, [h.id], 12)).toBe(false);
    expect(note(h, 13)).toBe(false);
  });

  test("a part ready for its PR gives part_ready only; a comment on part 1 beside it gives its own text", () => {
    const h = setup("implementing", "parts", [open({}), { state: "self_reviewed" }]);
    expect(note(h, 10)).toBe(true);
    expect(texts(h.db, 11)).toEqual(["Part 2 of 2 is ready for its PR."]);
    comment(h.db, h.prs[0] as number, 101);
    expect(note(h, 12)).toBe(true);
    expect(texts(h.db, 13)).toEqual(["Needs you: 1 comment"]);
  });

  test("a wait that ended before the claim gives no notification", () => {
    const h = setup("ready", "one", [open({ comments: 1 })]);
    expect(note(h, 10)).toBe(true);
    h.db.query("DELETE FROM comment").run();
    expect(texts(h.db, 11)).toEqual([]);
  });
});
