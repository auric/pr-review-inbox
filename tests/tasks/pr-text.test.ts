// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 6.12, the PR text of a task part: the open-PR dialog starts a describe run on a snapshot of the
// part head. The run has no task step and moves no task state. Its result stays per part and head. The server keeps the key prefix and
// adds the app lines once. The fake CLI and a fake forge only; no test starts the real CLI or reaches a real forge.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/server/app";
import { writeConfig } from "../../src/server/config";
import { createLive } from "../../src/server/live";
import { AI_MARK } from "../../src/server/publish/plan";
import { DESCRIBE_RULES, TASK_DESCRIBE_RULES } from "../../src/server/review/catalog";
import { git } from "../../src/server/review/git";
import { saveTitleFormat } from "../../src/server/review/instructions";
import { createReviewJobs } from "../../src/server/review/jobs";
import { SQL as RUN_SQL } from "../../src/server/review/run-rows";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import { openDb } from "../../src/server/storage/db";
import { createSyncEngine } from "../../src/server/sync/engine";
import { renderDocs, toPlan } from "../../src/server/tasks/plan";
import { keepTaskLines, ownParts, type TextParts } from "../../src/server/tasks/pr";
import { recoverTasks, taskRow } from "../../src/server/tasks/tasks";
import type { TaskDto, TaskPrTextDto } from "../../src/shared/dto";
import { fillTitle } from "../../src/shared/pr-title";
import { MAX_PR_TITLE } from "../../src/shared/review";
import { specResult } from "../../src/shared/task";
import { FAKE_TOKEN, FAKE_USER, repoWrites, startFakeBitbucket } from "../support/fake-bitbucket";
import { callKey, echoSpec, type FakeScenario, readRecords } from "../support/fake-claude";
import { claudeStream, fakeRunner, stubListTools } from "../support/review-fixture";
import { taskCache, taskRemote } from "./fixture";

for (const m of ["tasks/pr", "tasks/pr-text", "tasks/tasks", "review/jobs", "review/catalog"])
  console.log(`pr-text.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
const SLOW = 240_000;
const KEY = "ABC-1";
const PORT = 7317;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const SESSION = "s".repeat(64);
const HEADERS = { host: `127.0.0.1:${PORT}`, origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" };
const NO_COVERAGE = { read: [], skipped: [], unavailable: [], notChecked: [] };
const TAIL = `The plan: specs/${KEY}/brief.md`;

describe("ownParts (spec.md section 6.12)", () => {
  const card: TextParts = {
    prefix: "ABC-13 (part 2 of 2)",
    head: "ABC-13 (part 2 of 2): {title}",
    name: "Flush",
    body: "Goal.\n",
    tail: "Tasks:\n- T1.1 Write it",
  };

  test("the template stays without own text, and the prefix stays with it", () => {
    expect(ownParts(card, ["ABC-13", "ABC-10"], {})).toEqual(card);
    expect(ownParts(card, ["ABC-13"], { title: "Flush in two steps" }).name).toBe("Flush in two steps");
  });

  test("a leading copy of the prefix or of a whole key leaves the title; a longer key stays", () => {
    const name = (title: string) => ownParts(card, ["ABC-13", "ABC-10"], { title }).name;
    expect(name("ABC-13 (part 2 of 2): Flush once")).toBe("Flush once");
    expect(name("ABC-13: Flush once")).toBe("Flush once");
    expect(name("ABC-10 - Flush once")).toBe("Flush once");
    expect(name("[ABC-13] Flush once")).toBe("Flush once");
    expect(name("ABC-130 is not this key")).toBe("ABC-130 is not this key");
    expect(name("UTF-8: keep it")).toBe("UTF-8: keep it");
    // An empty title after the strip keeps the template title.
    expect(name("ABC-13:")).toBe("Flush");
    expect(name("   ")).toBe("Flush");
  });

  test("the title fits MAX_PR_TITLE with its prefix", () => {
    const p = ownParts(card, [], { title: "x".repeat(400) });
    expect(fillTitle(p.head, p.name)).toHaveLength(MAX_PR_TITLE);
  });

  test("the description loses the app lines, the related section, and the mark; empty leaves the app lines only", () => {
    const text = `${AI_MARK}What changed.\n\nTasks:\n- T1.1 Write it\nMore.\n\nRelated PRs:\n- lib #4`;
    expect(ownParts(card, [], { description: text }).body).toBe("What changed.\n\nMore.\n");
    const ownLine = text.replace(AI_MARK, `${AI_MARK.trimEnd()}\n\n`);
    expect(ownParts(card, [], { description: ownLine }).body).toBe("What changed.\n\nMore.\n");
    expect(ownParts(card, [], { description: "\n\nTasks:\n" }).body).toBe("");
  });
});

test("the task rules keep the shared describe lines and drop the lines about the current PR text", () => {
  for (const i of [4, 5, 9, 10, 11, 12, 13]) expect(TASK_DESCRIBE_RULES).toContain(DESCRIBE_RULES[i] as string);
  // User decision 2026-12-14: the PR text of a task part also follows the pull request rules of the project instructions first.
  const text = TASK_DESCRIBE_RULES.join("\n");
  expect(text).toContain("Follow the pull request rules of the project instructions when they give a format or a length");
  expect(text.indexOf("Follow the pull request rules")).toBeLessThan(text.indexOf("Else write the description as Markdown"));
  expect(text).toContain("When you cannot confirm a fact, leave it out or mark it as not confirmed.");
  expect(TASK_DESCRIBE_RULES.join("\n")).not.toContain("current description");
  expect(TASK_DESCRIBE_RULES.join("\n")).toContain("Do not start it with the task key.");
});

test("a running describe run does not mark its task as working at a restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "rl-prtext-recover-"));
  const db: Database = openDb(join(dir, "tasks.sqlite"));
  try {
    const task = (key: string, kind: string) => {
      const id = (
        db
          .query(`INSERT INTO task (project, repo, key, title, state, size, target_branch, spec_dir, created_at, updated_at)
            VALUES ('P', 'r', $key, 'T', 'interview', 'small', 'main', 'specs/K/', 1, 1) RETURNING id`)
          .get({ key }) as { id: number }
      ).id;
      db.query(`INSERT INTO review_run (task, kind, profile, note, idem_key, source_head, target_head, status, started_at)
        VALUES ($id, $kind, 'general', '', $key, '', '', 'running', 1)`).run({ id, kind, key });
      return id;
    };
    const described = task("R-1", "describe");
    // Control: a running step run stops the task.
    const interviewed = task("R-2", "interview");
    // The order of the restart recovery (jobs.ts open): the tasks first, then every running run ends.
    recoverTasks(db, 2);
    db.query(RUN_SQL.recover).run({ text: "The app stopped during the run.", now: 2 });
    expect([taskRow(db, described)?.state, taskRow(db, interviewed)?.state]).toEqual(["interview", "stopped"]);
    // The describe run ends, so "Try again" can start a new run at the same head.
    expect(db.query("SELECT status FROM review_run WHERE task = $id").get({ id: described })).toEqual({ status: "failed" });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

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
const CHECK = `import { existsSync, readFileSync } from "node:fs";
const ok = !existsSync("tests/feature.test.ts") || (existsSync("src/feature.ts") && readFileSync("src/feature.ts", "utf8").includes("works"));
console.log(ok ? "1 pass" : "FAIL: src/feature.ts does not work yet");
process.exit(ok ? 0 : 1);
`;
const TEST_FILE = { path: "repo/tests/feature.test.ts", text: "test('feature works', () => {});\n" };
const WORKS = { path: "repo/src/feature.ts", text: "export const feature = 'works';\n" };
const CLEAN = { summary: "Small.", risks: [], questions: [], coverage: { ...NO_COVERAGE, read: ["src/feature.ts"] }, findings: [] };
// The text of Claude, with a copy of the key and of the app line, as a run can give them.
const WRITTEN = {
  title: `${KEY}: Add the feature flag`,
  description: `## What changed and why\n\nThe feature works now.\n\n${TAIL}\n\n## How to test\n\nRun tests/feature.test.ts.\n\n## Risks\n\nNone found.`,
  coverage: NO_COVERAGE,
};

const dirs: string[] = [];
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

const until = async (f: () => Promise<boolean>, ms = 120_000) => {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) throw new Error("Timed out.");
    await Bun.sleep(50);
  }
};

// A medium task whose one part is built and self-reviewed. describe: the fields of the describe runs, in order. autoOpen: the tick "Open
// the PRs when they are ready" of the approval (spec.md section 6.38), so the app can open the PR before this resolves. prGrant: false is
// the app as it ships (tasks.ts PR_GRANT).
async function built(describe: Partial<FakeScenario>[], autoOpen?: boolean, prGrant = true) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-prtext-")));
  dirs.push(root);
  const r = await taskRemote(root);
  const runner = fakeRunner(root);
  runner.write({
    fixture: claudeStream(root, "prtext", "claude-synthetic/review-flat.jsonl"),
    seq: {
      "implement:build": [{ writes: [TEST_FILE, WORKS], ticks: { path: "*", ids: ["*"] } }],
      review: [{ review: CLEAN }],
      describe,
    },
  });
  const fake = startFakeBitbucket();
  const writes = repoWrites(fake, "PROJ", "repo");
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
    ...(prGrant && { prGrant }),
  });
  const db = review.open() as Database;
  const sync = createSyncEngine({ settings, live });
  sync.syncNow = async () => {};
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
    VALUES ('PROJ', 'repo', $commands, 400, 1, 1)`,
  ).run({ commands: JSON.stringify(commands) });
  const plan = toPlan(SPEC, base, [false], []);
  const docs = { ...renderDocs(KEY, "Add the feature", "medium", plan), version: 1, parsed: plan, approved: false };
  const now = Date.now();
  const task = (
    db
      .query(
        `INSERT INTO task (project, repo, key, title, state, size, size_by, target_branch, base_commit, spec_dir, docs_json, estimate_json,
          created_at, updated_at)
        VALUES ('PROJ', 'repo', $key, 'Add the feature', 'spec_draft', 'medium', 'claude', 'main', $base, $dir, $docs, $estimate, $now,
          $now) RETURNING id`,
      )
      .get({ key: KEY, base, dir: `specs/${KEY}/`, docs: JSON.stringify(docs), estimate: JSON.stringify(plan.estimate), now }) as {
      id: number;
    }
  ).id;
  const json = async <T>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST") => {
    const res = await app.request(`${ORIGIN}${path}`, {
      method,
      headers: HEADERS,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as T };
  };
  const get = async () => (await json<TaskDto>(`/api/tasks/${task}`)).body;
  const ok = await json<TaskDto>(`/api/tasks/${task}/plan`, { version: (await get()).version, size: "medium", commands: ["t"], autoOpen });
  expect([ok.status, ok.body.state]).toEqual([200, "implementing"]);
  await until(async () => {
    const t = await get();
    return !t.working && !t.steps.some((s) => s.state === "running" || s.state === "waiting");
  });
  const t = await get();
  const part = t.parts[0] as TaskDto["parts"][number];
  if (!autoOpen) expect(part.state).toBe("self_reviewed");
  const path = `/api/tasks/${task}/parts/${part.id}/describe`;
  const text = async () => (await json<TaskPrTextDto>(path)).body;
  const runs = () =>
    db.query("SELECT id, status FROM review_run WHERE task = $task AND kind = 'describe' ORDER BY id").all({ task }) as {
      id: number;
      status: string;
    }[];
  // A hang run also writes a { childPid } record without argv.
  const calls = () =>
    readRecords<{ argv?: string[]; stdin: string; context?: Record<string, string> }>(join(root, "calls.jsonl")).filter(
      (c) => Array.isArray(c.argv) && callKey(c.argv, c.stdin) === "describe",
    );
  return { db, task, part, path, json, get, text, runs, calls, writes };
}

describe("the PR text run of a task part (spec.md section 6.12)", () => {
  test(
    "the dialog run writes the text once per head; the create keeps the key prefix and adds the app line once",
    async () => {
      const s = await built([{ taskDescribe: WRITTEN }, { taskDescribe: { ...WRITTEN, title: `${KEY}: Add the new flag` } }]);
      const before = await s.get();
      const first = await s.text();
      expect(first).toMatchObject({ head: s.part.head, prefix: KEY, title: "Add the feature", proposal: null });
      expect(first.description).toContain("Acceptance:\n- A1.1 ");
      expect(first.description).not.toContain(TAIL);

      const started = await s.json<TaskPrTextDto>(s.path, { again: false });
      expect([started.status, started.body.proposal?.state]).toEqual([202, "running"]);
      await until(async () => (await s.text()).proposal?.state === "done");
      const done = (await s.text()).proposal;
      expect(done).toMatchObject({
        state: "done",
        title: "Add the feature flag",
        description: WRITTEN.description.replace(`${TAIL}\n`, ""),
      });
      // The run read the snapshot of the part with task.md and pr.md, and it had no pull request.
      const call = s.calls()[0];
      expect(s.calls()).toHaveLength(1);
      expect(call?.stdin).toContain("- Pull request: none yet.");
      expect(call?.context?.["task.md"]).toContain("# The plan of the task");
      expect(call?.context?.["pr.md"]).toMatch(new RegExp(`^# ${KEY}$`, "m"));
      expect(call?.context?.["pr.md"]).toContain("## Goal\n\n- The feature works.\n");
      // No template text goes to the run, so it cannot copy it.
      expect(call?.context?.["pr.md"]).not.toContain("Acceptance:");
      expect(call?.context?.["pr.md"]).toContain("This change has no pull request yet.");

      // The next open gives the same run.
      const again = await s.json<TaskPrTextDto>(s.path, { again: false });
      expect([again.status, again.body.proposal]).toEqual([200, done]);
      expect(s.runs()).toHaveLength(1);
      // "Write the text again" after a done run starts a new run, and the dialog reads its text.
      const rewrite = await s.json<TaskPrTextDto>(s.path, { again: true });
      expect([rewrite.status, rewrite.body.proposal?.state]).toEqual([202, "running"]);
      await until(async () => (await s.text()).proposal?.state === "done");
      expect((await s.text()).proposal).toMatchObject({ state: "done", title: "Add the new flag" });
      expect(s.runs().map((x) => x.status)).toEqual(["completed", "completed"]);
      // The run has no step and moves no task state.
      const after = await s.get();
      expect([after.state, after.version, after.steps.length]).toEqual([before.state, before.version, before.steps.length]);

      // The input caps hold before any push.
      const url = `/api/tasks/${s.task}/parts/${s.part.id}/pr`;
      for (const title of ["x".repeat(MAX_PR_TITLE + 1), "  "])
        expect((await s.json(url, { version: after.version, reviewers: [], title })).status).toBe(400);
      expect(s.writes.writes).toHaveLength(0);

      const own = {
        title: `${KEY}: ${done?.state === "done" ? done.title : ""}`,
        description: done?.state === "done" ? done.description : "",
      };
      const r = await s.json<TaskDto>(url, { version: after.version, reviewers: [], ...own });
      expect([r.status, r.body.state]).toEqual([200, "ready"]);
      expect(s.writes.writes).toHaveLength(1);
      const body = s.writes.writes[0]?.body as { title: string; description: string };
      expect(body.title).toBe(`${KEY}: Add the feature flag`);
      expect(body.description).toBe(`${AI_MARK.trimEnd()}\n\n${own.description}\n\n${TAIL}`);
      // Write description on the PR later keeps one copy of the app line.
      const pr = (s.db.query("SELECT pr FROM task_part WHERE id = $id").get({ id: s.part.id }) as { pr: number }).pr;
      const kept = keepTaskLines(s.db, pr, body.description, body.description);
      expect(kept.split(TAIL)).toHaveLength(2);
      expect(kept).toBe(body.description);
      // A text with the old "🤖 text" mark gets one mark on its own line.
      const old = `${AI_MARK}${own.description}\n\n${TAIL}`;
      expect(keepTaskLines(s.db, pr, old, old)).toBe(body.description);

      // A new head has no text yet.
      s.db.query("UPDATE task_part SET head = $head WHERE id = $id").run({ id: s.part.id, head: "0".repeat(40) });
      expect((await s.text()).proposal).toBeNull();
    },
    SLOW,
  );

  test(
    "a failed run keeps the template until Try again; the PR opens while a run works and keeps the template without a text",
    async () => {
      const s = await built([{ taskDescribe: { title: "" } }, { hang: true }]);
      expect((await s.json<TaskPrTextDto>(s.path, { again: false })).status).toBe(202);
      await until(async () => (await s.text()).proposal?.state === "failed");
      const failed = await s.text();
      expect(failed.proposal?.state === "failed" && failed.proposal.error.length > 0).toBe(true);
      expect(failed.title).toBe("Add the feature");
      // Without again, the failed run stays.
      expect((await s.json<TaskPrTextDto>(s.path, { again: false })).body.proposal).toEqual(failed.proposal);
      expect(s.runs()).toHaveLength(1);
      // Try again starts a second run.
      const second = await s.json<TaskPrTextDto>(s.path, { again: true });
      expect([second.status, second.body.proposal?.state]).toEqual([202, "running"]);
      await until(async () => s.calls().length === 2);
      // again while a run works gives that run.
      expect((await s.json<TaskPrTextDto>(s.path, { again: true })).status).toBe(200);
      expect(s.runs()).toHaveLength(2);

      const t = await s.get();
      const r = await s.json<TaskDto>(`/api/tasks/${s.task}/parts/${s.part.id}/pr`, { version: t.version, reviewers: [] });
      expect([r.status, r.body.state]).toEqual([200, "ready"]);
      const body = s.writes.writes[0]?.body as { title: string; description: string };
      expect(body.title).toBe(`${KEY}: Add the feature`);
      expect(body.description).toContain("Acceptance:\n- A1.1 ");
      expect(body.description.split(TAIL)).toHaveLength(2);
      expect(s.runs().map((x) => x.status)).toEqual(["failed", "running"]);
    },
    SLOW,
  );
});

describe("the PR grant of the approval (spec.md section 6.38)", () => {
  const grantOf = (s: Awaited<ReturnType<typeof built>>) =>
    (s.db.query("SELECT json_extract(settings_json, '$.autoOpen') AS v FROM task WHERE id = $id").get({ id: s.task }) as { v: number }).v;
  const opened = (s: Awaited<ReturnType<typeof built>>) => until(async () => (await s.get()).parts[0]?.state === "pr_open");

  test(
    "AC-PRG1, AC-PRG13, AC-PRG29: the app opens the PR with Claude's text as the dialog does; the next task starts with the last choice",
    async () => {
      const s = await built([{ taskDescribe: WRITTEN }], true);
      await opened(s);
      expect(s.writes.writes.map((w) => w.method)).toEqual(["POST"]);
      expect([grantOf(s), (await s.get()).state]).toEqual([1, "ready"]);

      const hand = await built([{ taskDescribe: WRITTEN }]);
      expect(grantOf(hand)).toBe(0);
      expect(hand.writes.writes).toHaveLength(0);
      await hand.json(hand.path, { again: false });
      await until(async () => (await hand.text()).proposal?.state === "done");
      const p = (await hand.text()).proposal;
      const own = p?.state === "done" ? { title: p.title, description: p.description } : {};
      const url = `/api/tasks/${hand.task}/parts/${hand.part.id}/pr`;
      expect((await hand.json(url, { version: (await hand.get()).version, reviewers: [], ...own })).status).toBe(200);
      expect(s.writes.writes[0]?.body).toEqual(hand.writes.writes[0]?.body);
      expect(s.writes.writes[0]?.body).toMatchObject({ title: `${KEY}: Add the feature flag` });

      for (const [x, on] of [
        [s, true],
        [hand, false],
      ] as const) {
        const { id } = x.db
          .query(
            `INSERT INTO task (project, repo, key, title, state, size, size_by, target_branch, base_commit, spec_dir, docs_json, estimate_json,
              created_at, updated_at) SELECT project, repo, 'ABC-2', title, 'spec_draft', size, size_by, target_branch, base_commit, spec_dir,
              docs_json, estimate_json, 1, 1 FROM task WHERE id = $id RETURNING id`,
          )
          .get({ id: x.task }) as { id: number };
        const t = (await x.json<TaskDto>(`/api/tasks/${id}`)).body;
        expect(t.plan?.grant).toEqual({ on, reviewers: [{ project: "PROJ", repo: "repo", logins: [] }] });
      }
    },
    SLOW,
  );

  test(
    "AC-PRG13: after a failed text run the PR gets the plan text",
    async () => {
      const s = await built([{ taskDescribe: { title: "" } }], true);
      await opened(s);
      const body = s.writes.writes[0]?.body as { title: string; description: string };
      expect(body.title).toBe(`${KEY}: Add the feature`);
      expect(body.description).toContain("Acceptance:\n- A1.1 ");
      expect(s.runs().map((r) => r.status)).toEqual(["failed"]);
    },
    SLOW,
  );

  test(
    "AC-PRG20: the end of the grant while the text run works opens nothing and gives the notice that the part waits",
    async () => {
      const s = await built([{ hang: true }], true);
      await until(async () => s.runs()[0]?.status === "running");
      const notices = () => (s.db.query("SELECT kind FROM task_event").all() as { kind: string }[]).map((e) => e.kind);
      // AC-PRG28: the app still prepares the PR.
      expect(notices()).toEqual([]);
      const url = `/api/tasks/${s.task}/auto-open`;
      const { version } = await s.get();
      expect((await s.json(url, { version: version - 1 }, "DELETE")).status).toBe(409);
      expect(grantOf(s)).toBe(1);
      const r = await s.json<TaskDto>(url, { version }, "DELETE");
      expect([r.status, r.body.settings.autoOpen, r.body.version > version]).toEqual([200, false, true]);
      expect((await s.json<TaskDto>(url, { version: r.body.version }, "DELETE")).body.version).toBe(r.body.version);
      expect(notices()).toEqual(["part_ready"]);
      expect(s.writes.writes).toHaveLength(0);
      expect((await s.get()).parts[0]?.state).toBe("self_reviewed");
    },
    SLOW,
  );

  test(
    "AC-PRG65, AC-PRG66: without the switch, the page gets no tick, the approval refuses it, and a stored grant opens nothing",
    async () => {
      const s = await built([], undefined, false);
      expect(grantOf(s)).toBeNull();
      const draft = s.db
        .query(
          `INSERT INTO task (project, repo, key, title, state, size, size_by, target_branch, base_commit, spec_dir, docs_json, estimate_json,
            created_at, updated_at) SELECT project, repo, 'ABC-2', title, 'spec_draft', size, size_by, target_branch, base_commit, spec_dir,
            docs_json, estimate_json, 1, 1 FROM task WHERE id = $id RETURNING id, version`,
        )
        .get({ id: s.task }) as { id: number; version: number };
      expect((await s.json<TaskDto>(`/api/tasks/${draft.id}`)).body.plan?.grant).toBeNull();
      const input = { version: draft.version, size: "medium", commands: ["t"], autoOpen: true };
      expect(await s.json(`/api/tasks/${draft.id}/plan`, input)).toEqual({
        status: 400,
        body: { error: "This version of the app does not open PRs by itself. Reload the page, then approve the plan again." },
      });
      expect(s.db.query("SELECT state, settings_json AS s FROM task WHERE id = $id").get({ id: draft.id })).toEqual({
        state: "spec_draft",
        s: "{}",
      });

      s.db.query("UPDATE task SET settings_json = json_set(settings_json, '$.autoOpen', json('true')) WHERE id = $id").run({ id: s.task });
      const t = await s.json<TaskDto>(`/api/tasks/${s.task}/note`, { version: (await s.get()).version, note: "Go on." }, "PUT");
      expect([t.status, "autoOpen" in t.body.settings]).toEqual([200, false]);
      await Bun.sleep(1000);
      const now = await s.get();
      expect([now.parts[0]?.state, now.parts[0]?.grantHold, now.progress.waits.map((w) => [w.kind, w.auto])]).toEqual([
        "self_reviewed",
        undefined,
        [["open-pr", undefined]],
      ]);
      expect([s.writes.writes.length, s.runs().length]).toEqual([0, 0]);
    },
    SLOW,
  );

  test(
    "AC-PRG31: a part without a check that ran stays with the user, and the task says why",
    async () => {
      const s = await built([]);
      s.db
        .query(
          `UPDATE task_step SET detail_json = json_set(detail_json, '$.commands[0].skipped', json('true'))
          WHERE kind = 'check' AND item = 'checks'`,
        )
        .run();
      s.db.query("UPDATE task SET settings_json = json_set(settings_json, '$.autoOpen', json('true'))").run();
      expect((await s.json(`/api/tasks/${s.task}/note`, { version: (await s.get()).version, note: "Go on." }, "PUT")).status).toBe(200);
      const named = async () => (await s.get()).parts[0]?.grantHold;
      await until(async () => !!(await named()));
      expect(await named()).toBe("No checks ran in PROJ/repo. Look at the change, then open the PR.");
      expect([s.writes.writes.length, s.runs().length]).toEqual([0, 0]);
      expect((await s.get()).steps.filter((x) => x.kind === "push" || x.kind === "pr")).toEqual([]);
      // Without the grant, the text has no use.
      await s.json(`/api/tasks/${s.task}/auto-open`, { version: (await s.get()).version }, "DELETE");
      expect((await s.get()).parts[0]).not.toHaveProperty("grantHold");
    },
    SLOW,
  );
});

describe("the PR title format of the repository (Settings > Project instructions)", () => {
  test(
    "the dialog and the create use the detected form, then the set format; a key copy of the text goes",
    async () => {
      const s = await built([]);
      for (const n of [1, 2, 3])
        s.db
          .query(
            `INSERT INTO pull_request (project, repo, pr_id, title, description, author_slug, author_name, my_role, state, updated_date,
              on_dashboard, followed) VALUES ('PROJ', 'repo', $n, $title, '', 'asmith', 'Alex Smith', 'REVIEWER', 'MERGED', 1, 0, 0)`,
          )
          .run({ n: 900 + n, title: `[ABC-${n}] Earlier change ${n}` });
      expect(await s.text()).toMatchObject({ before: `[${KEY}] `, after: "", title: "Add the feature" });
      saveTitleFormat(s.db, { project: "PROJ", repo: "repo" }, "{title} ({key})");
      expect(await s.text()).toMatchObject({ before: "", after: ` (${KEY})` });
      const t = await s.get();
      const url = `/api/tasks/${s.task}/parts/${s.part.id}/pr`;
      const r = await s.json<TaskDto>(url, { version: t.version, reviewers: [], title: `[${KEY}] Flag it` });
      expect(r.status).toBe(200);
      expect((s.writes.writes[0]?.body as { title: string } | undefined)?.title).toBe(`Flag it (${KEY})`);
    },
    SLOW,
  );
});
