// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md sections 6.1, 6.7, 6.9, 6.11, and 6.12 (WP-B5): the routes that the Task view adds. "Open the PR" pushes
// the part branch to a temp bare remote and creates one PR at the fake Bitbucket, only on its click. Close, "Change the limit", "Fix the
// small points too", the part diff, and the log of a task run. The fake CLI writes the files; a bun script stands in for
// the approved test command. No test starts the real CLI, reaches a forge, or touches the user's clone or data folder.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/server/app";
import { writeConfig } from "../../src/server/config";
import { createLive } from "../../src/server/live";
import { git } from "../../src/server/review/git";
import { createReviewJobs } from "../../src/server/review/jobs";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import { createSyncEngine } from "../../src/server/sync/engine";
import { insertStep } from "../../src/server/tasks/implement";
import { renderDocs, toPlan } from "../../src/server/tasks/plan";
import { REOPEN_MERGED, REOPEN_OTHER, TASK_CHANGED } from "../../src/server/tasks/tasks";
import type { ApiError, RunDetail, TaskConflict, TaskDiffDto, TaskDto } from "../../src/shared/dto";
import { specResult, staleText, TASK_STATE_TEXT, type TaskBlocked } from "../../src/shared/task";
import { FAKE_TOKEN, FAKE_USER, key, repoWrites, startFakeBitbucket } from "../support/fake-bitbucket";
import { echoSpec, type FakeScenario } from "../support/fake-claude";
import { claudeStream, fakeRunner, stubListTools } from "../support/review-fixture";
import { taskCache, taskRemote } from "./fixture";

for (const m of ["tasks/routes", "tasks/pr", "tasks/loop", "tasks/tasks", "review/jobs"])
  console.log(`ui-routes.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
const SLOW = 180_000;
// push.ts takes a Jira key with at least two letters before the dash.
const KEY = "ABC-1";
const PORT = 7317;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const SESSION = "s".repeat(64);
const HEADERS = { host: `127.0.0.1:${PORT}`, origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" };

// The approved test command: src/feature.ts must hold "works" once the test file exists. The part base has no test file, so its checks
// pass (spec.md section 6.7, Baseline).
const CHECK = `import { existsSync, readFileSync } from "node:fs";
const ok = !existsSync("tests/feature.test.ts") || (existsSync("src/feature.ts") && readFileSync("src/feature.ts", "utf8").includes("works"));
console.log(ok ? "1 pass" : "FAIL: src/feature.ts does not work yet");
process.exit(ok ? 0 : 1);
`;

const SPEC = specResult.parse({
  ...echoSpec(),
  title: "Add the feature",
  map: [{ path: "src/app.ts", line: 1, symbol: "", kind: "change", what: "The app." }],
  parts: [
    {
      n: 1,
      kind: "part",
      title: "Feature",
      goal: "The feature works.",
      lines: 20,
      acceptance: [{ id: "A1", text: "The feature works." }],
      tests: [{ test: "tests/feature.test.ts", proves: ["A1"] }],
      tasks: [
        { id: "T1", title: "Write the feature", files: ["src/feature.ts"], run: ["tests/feature.test.ts"], done: "The test passes." },
      ],
    },
  ],
});

const TEST_FILE = { path: "repo/tests/feature.test.ts", text: "test('feature works', () => {});\n" };
const TODO = { path: "repo/src/feature.ts", text: "export const feature = 'todo';\n" };
const WORKS = { path: "repo/src/feature.ts", text: "export const feature = 'works';\n" };
const POINTS_FIXED = { path: "repo/src/feature.ts", text: "export const feature = 'works';\n// Named.\n" };
const reviewOf = (findings: unknown[]) => ({
  summary: "The feature is small.",
  risks: [],
  questions: [],
  coverage: { read: ["src/feature.ts"], skipped: [], unavailable: [], notChecked: [] },
  findings,
});
const MINOR = {
  path: "src/feature.ts",
  side: "new",
  line: 1,
  lineEnd: null,
  anchorText: "export const feature = 'works';",
  severity: "minor",
  category: "Maintainability",
  body: "Name the value after what it holds.",
  evidence: "`feature` holds a fixed string.",
  evidenceStatus: "code",
  confidence: "high",
  agent: null,
  trigger: "A reader of `feature` cannot tell what it holds.",
};

const dirs: string[] = [];
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

const until = async (f: () => boolean | Promise<boolean>, ms = 120_000) => {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) throw new Error("Timed out.");
    await Bun.sleep(50);
  }
};

async function setup(o: { seq?: FakeScenario["seq"]; budget?: number } = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-wpb5-")));
  dirs.push(root);
  const r = await taskRemote(root);
  const runner = fakeRunner(root);
  const stream = claudeStream(root, "ui", "claude-synthetic/review-flat.jsonl");
  runner.write({
    fixture: stream,
    seq: {
      "implement:build": [{ writes: [TEST_FILE, TODO], ticks: { path: "*", ids: ["*"] } }],
      "implement:fix": [{ writes: [WORKS] }],
      review: [{ review: reviewOf([]) }],
      ...o.seq,
    },
  });
  const fake = startFakeBitbucket();
  const writes = repoWrites(fake, "PROJ", "repo", { remote: r });
  const dataDir = join(root, "data");
  writeConfig(dataDir, { baseUrl: fake.url, userSlug: FAKE_USER, notifications: false, taskPlanCheck: false });
  const secrets = createSecrets(null);
  await secrets.set(FAKE_TOKEN);
  const settings = createSettings({ dir: dataDir, secrets, jiraSecrets: createSecrets(null, "jira-token") });
  const live = createLive();
  const review = createReviewJobs({
    settings,
    live,
    dataDir,
    runnerCommand: runner.command,
    repoRemote: async () => ({ url: r.remote, config: [] }),
    listTools: stubListTools,
  });
  const db = review.open() as Database;
  // The sync after "Open the PR" only counts here. tests/sync covers the sync itself.
  const sync = createSyncEngine({ settings, live });
  let syncs = 0;
  sync.syncNow = async () => {
    syncs++;
  };
  const app = createApp({ port: PORT, token: SESSION, live, settings, review, sync });
  cleanup.unshift(async () => {
    await review.stop();
    fake.stop();
    db.close();
  });
  const { base } = await taskCache(dataDir, r.remote);
  const clone = join(root, "clone");
  await git(["init", "-q", clone], { env: r.env });
  await git(["-C", clone, "config", "user.name", "Ada Example"], { env: r.env });
  await git(["-C", clone, "config", "user.email", "ada@example.invalid"], { env: r.env });
  db.query("INSERT INTO repo_clone (project, repo, path, updated_at) VALUES ('PROJ', 'repo', $path, 0)").run({ path: clone });
  writeFileSync(join(root, "check.ts"), CHECK);
  const commands = [{ id: "t", name: "test", kind: "test", argv: [process.execPath, join(root, "check.ts")], timeoutSec: 60 }];
  db.query(
    `INSERT INTO repo_task_settings (project, repo, commands_json, line_budget, warned_at, updated_at)
    VALUES ('PROJ', 'repo', $commands, $budget, 1, 1)`,
  ).run({ commands: JSON.stringify(commands), budget: o.budget ?? 400 });
  // My newest PR in the repository names the default reviewers of the open-PR confirm.
  db.query(
    `INSERT INTO pull_request (project, repo, pr_id, title, author_slug, author_name, my_role, state, updated_date, on_dashboard, followed,
      reviewers_json) VALUES ('PROJ', 'repo', 9, 'Older', $me, 'Me', 'AUTHOR', 'OPEN', 1, 1, 1, $reviewers)`,
  ).run({ me: FAKE_USER, reviewers: JSON.stringify([{ slug: "asmith", name: "Anna Smith", login: "asmith", status: "UNAPPROVED" }]) });
  // A stopped task of an approved small plan. Resume starts its build through the routes, as after a restart.
  const plan = toPlan(SPEC, base, [false], []);
  const docs = { ...renderDocs(KEY, "Add the feature", "small", plan), version: 1, parsed: plan, approved: true };
  const now = Date.now();
  const task = (
    db
      .query(
        `INSERT INTO task (project, repo, key, title, state, stopped_from, size, size_by, target_branch, base_commit, spec_dir, docs_json,
          estimate_json, created_at, updated_at)
        VALUES ('PROJ', 'repo', $key, 'Add the feature', 'stopped', 'implementing', 'small', 'claude', 'main', $base, $dir, $docs, $estimate,
          $now, $now) RETURNING id`,
      )
      .get({ key: KEY, base, dir: `specs/${KEY}/`, docs: JSON.stringify(docs), estimate: JSON.stringify(plan.estimate), now }) as {
      id: number;
    }
  ).id;
  const json = async <T>(path: string, init: { method?: string; body?: unknown } = {}) => {
    const res = await app.request(`${ORIGIN}${path}`, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: HEADERS,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    return { status: res.status, body: (await res.json()) as T };
  };
  const get = async () => (await json<TaskDto>(`/api/tasks/${task}`)).body;
  const post = async <T = TaskDto>(path: string, body: Record<string, unknown> = {}) =>
    json<T>(`/api/tasks/${task}${path}`, { body: { version: (await get()).version, ...body } });
  // Waits until the build loop rests: no driver and no running step.
  const settle = async () => {
    await until(async () => {
      const t = await get();
      return !t.working && !t.steps.some((s) => s.state === "running" || s.state === "waiting");
    });
    return get();
  };
  const flow = (t: TaskDto) => [...t.steps].reverse().map((s) => `${s.kind}:${s.item ?? "-"}:${s.state}`);
  const remoteHead = (branch: string) =>
    git(["--git-dir", r.remote, "rev-parse", "--verify", "-q", `refs/heads/${branch}`], { env: r.env }).then(
      (x) => x.trim(),
      () => null,
    );
  // A commit of somebody else on top of the branch on the server.
  const colleague = async (branch: string) => {
    const g = (...args: string[]) => git(["--git-dir", r.remote, ...args], { env: r.env }).then((x) => x.trim());
    const commit = await g("commit-tree", `refs/heads/${branch}^{tree}`, "-p", `refs/heads/${branch}`, "-m", "A colleague");
    await g("update-ref", `refs/heads/${branch}`, commit);
    return commit;
  };
  const build = async () => {
    expect((await post("/resume")).status).toBe(200);
    return settle();
  };
  return { db, task, json, get, post, settle, flow, build, writes, remoteHead, colleague, syncs: () => syncs, fake };
}

describe("Open the PR (spec.md sections 6.8, 6.9, and 6.12)", () => {
  test(
    "AC-B5: nothing pushes before the click; the click pushes the part branch once and creates one PR; a second click gets the same PR",
    async () => {
      const s = await setup();
      const ready = await s.build();
      const part = ready.parts[0] as TaskDto["parts"][number];
      expect([ready.state, part.state, ready.blocked]).toEqual(["implementing", "self_reviewed", null]);
      expect(ready.reviewers).toEqual(["asmith"]);
      // Nothing reached the remote or the server before the click.
      expect(await s.remoteHead(part.branch)).toBeNull();
      expect(s.writes.writes).toEqual([]);

      const r = await s.post(`/parts/${part.id}/pr`, { reviewers: ["asmith", FAKE_USER] });
      expect(r.status).toBe(200);
      expect(r.body.state).toBe("ready");
      const after = r.body.parts[0] as TaskDto["parts"][number];
      expect(after).toMatchObject({ state: "pr_open", remotePr: 101, pushed: part.head });
      expect(await s.remoteHead(part.branch)).toBe(part.head as string);
      expect(await s.remoteHead("main")).not.toBe(part.head as string);
      expect(s.writes.writes.map((w) => `${w.method} ${w.path}`)).toEqual(["POST /rest/api/1.0/projects/PROJ/repos/repo/pull-requests"]);
      const body = s.writes.writes[0]?.body;
      expect(body).toMatchObject({
        title: `${KEY}: Add the feature`,
        fromRef: { id: `refs/heads/${part.branch}` },
        toRef: { id: "refs/heads/main" },
        reviewers: [{ user: { name: "asmith" } }, { user: { name: FAKE_USER } }],
      });
      expect(body?.description).toStartWith("🤖\n\nThe feature works.");
      expect(body?.description).toContain("- A1.1 The feature works.");
      // part-session.md section 2.19: the description of a small PR is the card, with the task list at its end.
      expect(body?.description).toContain("- T1.1 Write the feature");
      expect(body?.description).toContain("Tasks:\n- T1.1 ");
      expect(body?.description).not.toContain("The plan: ");
      // The task follows its PR, so the sync reads it; the dropped reviewer is in the step notes.
      const row = s.db.query("SELECT id, followed FROM pull_request WHERE pr_id = 101").get() as { id: number; followed: number };
      expect([after.pr, row.followed]).toEqual([row.id, 1]);
      // The posted description was written for the pushed head.
      expect(s.db.query("SELECT head, ask FROM pr_description WHERE pr = $id").get({ id: row.id })).toEqual({ head: part.head, ask: null });
      expect(s.syncs()).toBe(1);
      const prStep = r.body.steps.find((x) => x.kind === "pr");
      expect(prStep?.detail.notes).toEqual(["Opened PR #101 into main.", `Bitbucket did not add these reviewers: ${FAKE_USER}.`]);
      expect(s.flow(r.body).slice(-2)).toEqual([`push:${part.branch}:ok`, `pr:${part.branch}:ok`]);

      // spec.md section 6.14: a second click gets the same part with its PR. No second push, no second create.
      const again = await s.json<TaskDto>(`/api/tasks/${s.task}/parts/${part.id}/pr`, { body: { version: 0, reviewers: [] } });
      expect([again.status, again.body.parts[0]?.remotePr]).toEqual([200, 101]);
      expect(s.writes.writes).toHaveLength(1);
      expect(again.body.steps.filter((x) => x.kind === "push")).toHaveLength(1);

      // Close ends a ready task. The branch and the PR stay.
      const closed = await s.post("/close");
      expect([closed.status, closed.body.state, typeof closed.body.closedAt]).toEqual([200, "done", "number"]);
      expect(await s.remoteHead(part.branch)).toBe(part.head as string);
    },
    SLOW,
  );

  test(
    "a create that Bitbucket refuses ends its step with one sentence; the retry pushes with the lease and creates the PR",
    async () => {
      const s = await setup();
      const ready = await s.build();
      const part = ready.parts[0] as TaskDto["parts"][number];
      const create = key("POST", "/rest/api/1.0/projects/PROJ/repos/repo/pull-requests");
      const real = s.fake.routes[create];
      s.fake.routes[create] = { status: 403, body: { errors: [{ message: "Forbidden" }] } };
      const r = await s.post<ApiError>(`/parts/${part.id}/pr`, { reviewers: [] });
      expect(r.status).toBe(502);
      expect(r.body.error).toBe(
        "The token cannot create pull requests in PROJ/repo. Give it Repository write in Bitbucket, then try again.",
      );
      const t = await s.get();
      expect([t.state, t.parts[0]?.state, t.parts[0]?.pushed]).toEqual(["implementing", "self_reviewed", part.head]);
      expect(t.steps.some((x) => x.state === "running")).toBe(false);
      s.fake.routes[create] = real as NonNullable<typeof real>;
      const retry = await s.post(`/parts/${part.id}/pr`, { reviewers: [] });
      expect([retry.status, retry.body.state]).toEqual([200, "ready"]);
    },
    SLOW,
  );

  test(
    "AC-PRG250: a colleague pushed after the push of the app: the click opens no PR, and after Get their commits it does",
    async () => {
      const s = await setup();
      const ready = await s.build();
      const part = ready.parts[0] as TaskDto["parts"][number];
      const create = key("POST", "/rest/api/1.0/projects/PROJ/repos/repo/pull-requests");
      const real = s.fake.routes[create];
      s.fake.routes[create] = { status: 403, body: { errors: [{ message: "Forbidden" }] } };
      expect((await s.post(`/parts/${part.id}/pr`, { reviewers: [] })).status).toBe(502);
      s.fake.routes[create] = real as NonNullable<typeof real>;
      const foreign = await s.colleague(part.branch);
      const no = await s.post<TaskConflict>(`/parts/${part.id}/pr`, { reviewers: [] });
      expect([no.status, no.body.error, no.body.task.state]).toEqual([409, staleText(part.branch), "implementing"]);
      expect([await s.remoteHead(part.branch), no.body.task.parts[0]?.remotePr]).toEqual([foreign, null]);
      // The refusal starts the base check, which offers the commits.
      await until(async () => (await s.get()).bases[0]?.theirs?.count === 1);
      expect((await s.post(`/parts/${part.id}/their-commits`)).status).toBe(202);
      await s.settle();
      const r = await s.post(`/parts/${part.id}/pr`, { reviewers: [] });
      expect([r.status, r.body.state, r.body.prs.map((x) => x.otherHead)]).toEqual([200, "ready", [undefined]]);
      expect(await s.remoteHead(part.branch)).toBe(r.body.parts[0]?.head as string);
    },
    SLOW,
  );

  test(
    "AC-PRG69: a colleague pushes during the create of a click: the PR stays, and one line says it",
    async () => {
      const s = await setup();
      const part = (await s.build()).parts[0] as TaskDto["parts"][number];
      const create = key("POST", "/rest/api/1.0/projects/PROJ/repos/repo/pull-requests");
      const real = s.fake.routes[create] as (req: Request) => Promise<{ status: number; body: unknown }>;
      let foreign = "";
      s.fake.routes[create] = async (req) => {
        foreign = await s.colleague(part.branch);
        return real(req);
      };
      const r = await s.post(`/parts/${part.id}/pr`, { reviewers: [] });
      expect([r.status, r.body.state, await s.remoteHead(part.branch)]).toEqual([200, "ready", foreign]);
      const line = "PR #101 of PROJ/repo is not at the commit that the app pushed. Look at its commits before you merge it.";
      expect(r.body.prs.map((x) => x.otherHead)).toEqual([line]);
    },
    SLOW,
  );

  test("a version that the page did not see gets 409 with the current task", async () => {
    const s = await setup();
    const r = await s.json<TaskConflict>(`/api/tasks/${s.task}/close`, { body: { version: 999 } });
    expect([r.status, r.body.task.id]).toEqual([409, s.task]);
  });
});

describe("close (spec.md section 6.12)", () => {
  test("a stopped task closes; a building task needs Stop first", async () => {
    const s = await setup();
    const closed = await s.post("/close");
    expect([closed.status, closed.body.state, closed.body.closedAt !== null]).toEqual([200, "done", true]);
    expect((await s.post("/close")).status).toBe(200);
  });

  // spec.md section 6.35: Undo of Close and "Reopen the task" use the same route.
  test(
    "AC-B473: Reopen gives back the stopped state, stopped_from, and the reason; Resume works again; an old version gets 409",
    async () => {
      const s = await setup();
      const reason: TaskBlocked = { kind: "error", step: null, text: "The app restarted.", cause: "restart" };
      s.db.query("UPDATE task SET blocked_json = $b WHERE id = $id").run({ b: JSON.stringify(reason), id: s.task });
      // A second Close of the closed task keeps the reason and closed_from.
      expect((await s.post("/close")).status).toBe(200);
      const closed = await s.post("/close");
      expect([closed.status, closed.body.state, closed.body.closedFrom, closed.body.stoppedFrom]).toEqual([
        200,
        "done",
        "stopped",
        "implementing",
      ]);
      const old = await s.json<TaskConflict>(`/api/tasks/${s.task}/reopen`, { body: { version: closed.body.version - 1 } });
      expect([old.status, old.body.error, old.body.task.state]).toEqual([409, TASK_CHANGED, "done"]);
      const back = await s.post("/reopen");
      expect([back.status, back.body.state, back.body.stoppedFrom, back.body.closedAt, back.body.closedFrom]).toEqual([
        200,
        "stopped",
        "implementing",
        null,
        null,
      ]);
      expect(back.body.blocked).toEqual(reason);
      const again = await s.post<TaskConflict>("/reopen");
      expect([again.status, again.body.error]).toEqual([409, TASK_STATE_TEXT.stopped]);
      // Resume of a build: loop.resume takes stopped_from implementing again.
      expect((await s.build()).state).toBe("implementing");
    },
    SLOW,
  );

  // ux-audit-2026-12-22.md finding 10: the web sends Stop and then Close for a finished task in implementing.
  test(
    "Stop and Close of a finished task keep its commits: after Reopen and Continue, its PR opens with the same head",
    async () => {
      const s = await setup();
      const part = (await s.build()).parts[0] as TaskDto["parts"][number];
      expect([part.state, part.pushed]).toEqual(["self_reviewed", null]);
      expect((await s.post("/stop")).body.state).toBe("stopped");
      const closed = await s.post("/close");
      expect([closed.status, closed.body.state, closed.body.closedFrom]).toEqual([200, "done", "stopped"]);
      expect((await s.post("/reopen")).body.state).toBe("stopped");
      const again = (await s.build()).parts[0] as TaskDto["parts"][number];
      expect([again.state, again.head]).toEqual(["self_reviewed", part.head]);
      expect((await s.post(`/parts/${part.id}/pr`, { reviewers: [] })).body.state).toBe("ready");
      expect(await s.remoteHead(part.branch)).toBe(part.head as string);
    },
    SLOW,
  );

  test(
    "AC-B474: Reopen of a closed ready task syncs its part PR: a PR that merged while the task was closed ends the task as done",
    async () => {
      const s = await setup();
      const part = (await s.build()).parts[0] as TaskDto["parts"][number];
      expect((await s.post(`/parts/${part.id}/pr`, { reviewers: [] })).body.state).toBe("ready");
      const closed = await s.post("/close");
      expect([closed.body.state, closed.body.closedFrom]).toEqual(["done", "ready"]);
      // The sync skips a done task, so only the pull_request row knows of the merge.
      s.db.query("UPDATE pull_request SET state = 'MERGED' WHERE id = $id").run({ id: closed.body.parts[0]?.pr ?? 0 });
      const back = await s.post("/reopen");
      expect([back.status, back.body.state, back.body.parts[0]?.state, back.body.closedAt, back.body.closedFrom]).toEqual([
        200,
        "done",
        "merged",
        null,
        null,
      ]);
      expect((await s.post<TaskConflict>("/reopen")).body.error).toBe(REOPEN_MERGED);
    },
    SLOW,
  );

  test(
    "AC-B473: Reopen refuses a task whose PRs merged, also after a Close of it",
    async () => {
      const s = await setup();
      s.db.query("UPDATE task SET state = 'done', stopped_from = NULL WHERE id = $id").run({ id: s.task });
      const merged = await s.post<TaskConflict>("/reopen");
      expect([merged.status, merged.body.error]).toEqual([409, REOPEN_MERGED]);
      // A Close of a merged task keeps closed_from null.
      expect((await s.post("/close")).body.closedFrom).toBeNull();
      expect((await s.post<TaskConflict>("/reopen")).body.error).toBe(REOPEN_MERGED);
    },
    SLOW,
  );

  test(
    "AC-B473: Reopen refuses a task whose key has another open task",
    async () => {
      const t = await setup();
      expect((await t.post("/close")).status).toBe(200);
      t.db
        .query(`INSERT INTO task (project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
        VALUES ('PROJ', 'repo', $key, 'Again', 'interview', 'main', 'specs/x/', 1, 1)`)
        .run({ key: KEY });
      const other = await t.post<TaskConflict>("/reopen");
      expect([other.status, other.body.error, other.body.task.state]).toEqual([409, REOPEN_OTHER(KEY), "done"]);
    },
    SLOW,
  );

  test(
    "a building task refuses Close with the reason",
    async () => {
      const s = await setup({ budget: 5 });
      await s.build();
      const r = await s.post<TaskConflict>("/close");
      expect([r.status, r.body.error]).toEqual([409, "Stop the build first, then close the task."]);
    },
    SLOW,
  );
});

describe("the line limit (spec.md section 6.1)", () => {
  test(
    "AC-B302: a part over the line limit gets a note and no stop; the keep form of /limit is gone (400)",
    async () => {
      const s = await setup({ budget: 5 });
      const done = await s.build();
      expect([done.blocked, done.parts[0]?.state]).toEqual([null, "self_reviewed"]);
      const keep = await s.post<TaskConflict>("/limit", { keep: true });
      expect([keep.status, keep.body.error]).toEqual([400, "Give the task version and a line limit."]);
    },
    SLOW,
  );

  // ps5-plan.md D1 (AC-B377): "Change the limit" posts lineBudget only. It needs no size reason, keeps every reason, and starts nothing.
  test(
    "AC-B377: /limit with lineBudget works with no reason and with a reason in implementing and ready; it keeps the reason and starts nothing",
    async () => {
      const s = await setup({ budget: 5 });
      await s.build();
      const steps = (await s.get()).steps.length;
      const r = await s.post("/limit", { lineBudget: 900 });
      expect([r.status, r.body.settings.lineBudget, r.body.blocked, r.body.working]).toEqual([200, 900, null, false]);
      const red: TaskBlocked = { kind: "red", cause: "checks", step: null, text: "Needs you: the checks stay red." };
      for (const state of ["implementing", "ready"]) {
        s.db
          .query("UPDATE task SET state = $state, blocked_json = $b, version = version + 1 WHERE id = $id")
          .run({ id: s.task, state, b: JSON.stringify(red) });
        const x = await s.post("/limit", { lineBudget: 700 });
        expect([state, x.status, x.body.settings.lineBudget, x.body.blocked, x.body.working]).toEqual([state, 200, 700, red, false]);
      }
      expect((await s.get()).steps.length).toBe(steps);
      s.db.query("UPDATE task SET state = 'stopped', stopped_from = 'implementing' WHERE id = $id").run({ id: s.task });
      const stopped = await s.post<TaskConflict>("/limit", { lineBudget: 600 });
      expect([stopped.status, stopped.body.error]).toEqual([409, "The task is stopped."]);
      expect((await s.post<ApiError>("/limit", { lineBudget: 0 })).status).toBe(400);
    },
    SLOW,
  );
});

describe("the small points, the diff, and the run log", () => {
  test(
    "Fix the small points too: one fix step with the listed points, the checks, one commit, and the own review; the part stays ready",
    async () => {
      const s = await setup({
        seq: {
          "implement:fix": [{ writes: [WORKS] }, { writes: [POINTS_FIXED] }],
          review: [{ review: reviewOf([MINOR]) }, { review: reviewOf([]) }],
        },
      });
      const ready = await s.build();
      const part = ready.parts[0] as TaskDto["parts"][number];
      expect(ready.parts[0]?.points.map((p) => [p.severity, p.path, p.line, p.text])).toEqual([
        ["minor", "src/feature.ts", 1, "Name the value after what it holds."],
      ]);
      // AC-B340: a point that the user discarded is no open point.
      const item = ready.parts[0]?.points[0]?.id as number;
      s.db.query("UPDATE review_item SET status = 'discarded' WHERE id = $id").run({ id: item });
      expect((await s.get()).parts[0]?.points).toEqual([]);
      s.db.query("UPDATE review_item SET status = 'new' WHERE id = $id").run({ id: item });
      // A newer critic row with no finding is no own review, so the points of the own review stay.
      const critic = s.db
        .query(`INSERT INTO review_run (task, kind, profile, note, idem_key, source_head, target_head, status, started_at)
          VALUES ($task, 'review', 'general', '', 'critic', '', '', 'completed', 1) RETURNING id`)
        .get({ task: s.task }) as { id: number };
      const row = insertStep(s.db, { task: s.task, part: part.id, kind: "review", item: "critic", run: critic.id, state: "ok" });
      expect((await s.get()).parts[0]?.points.map((p) => p.id)).toEqual([item]);
      s.db.query("DELETE FROM task_step WHERE id = $id").run({ id: row });
      s.db.query("DELETE FROM review_run WHERE id = $id").run({ id: critic.id });
      const r = await s.post(`/parts/${part.id}/fix`);
      expect(r.status).toBe(202);
      const done = await s.settle();
      // ps4-plan.md AC-B341: the commit of the fix gets the own review, which finds no point now.
      expect(s.flow(done).slice(-4)).toEqual(["fix:points:ok", "check:checks:ok", "commit:points:ok", "review:review:ok"]);
      expect([done.parts[0]?.state, done.parts[0]?.points, done.blocked]).toEqual(["self_reviewed", [], null]);
      expect(done.parts[0]?.head).not.toBe(part.head);
      // The part diff of the Diff tab shows the fix.
      const diff = await s.json<TaskDiffDto>(`/api/tasks/${s.task}/parts/${part.id}/diff`);
      expect(diff.status).toBe(200);
      const file = diff.body.files.find((f) => f.path === "src/feature.ts");
      expect(file?.rows.map((x) => x.text)).toContain("// Named.");
      expect(diff.body.files.map((f) => f.path)).not.toContain(`specs/${KEY}/plan.md`);
      // A second fix of the same points is refused: no point waits.
      expect((await s.post<TaskConflict>(`/parts/${part.id}/fix`)).body.error).toBe("No point waits for a fix.");
      // The run log of the own review: the task route serves it, the PR route does not.
      const run = done.steps.find((x) => x.kind === "review")?.run as number;
      const log = await s.json<RunDetail>(`/api/tasks/${s.task}/runs/${run}`);
      expect(log.status).toBe(200);
      expect(log.body.run).toMatchObject({ kind: "review", pr: null });
      expect((await s.json<ApiError>(`/api/runs/${run}`)).status).toBe(404);
      expect((await s.json<ApiError>(`/api/tasks/${s.task + 1}/runs/${run}`)).status).toBe(404);
    },
    SLOW,
  );
});
