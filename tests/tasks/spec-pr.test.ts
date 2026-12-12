// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec-pr-path.md section 5, SP-1 tests 1 to 12 (AC-SP1 to AC-SP10): a medium or large plan for a spec PR builds a
// spec part (ord 0) that commits the plan, and code parts that stack on it. Temp bare remotes, the fake Bitbucket, and the fake CLI. No test
// starts the real CLI or reaches a forge or Jira. Each push and PR write runs only on a route call, which stands for the user's click.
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
import { cachePath, gitSetup, longPath } from "../../src/server/review/workspace";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import { createSyncEngine } from "../../src/server/sync/engine";
import { createLoop } from "../../src/server/tasks/loop";
import { claimTaskEvents, noteTaskWaits, specApprovedText, specReadyText } from "../../src/server/tasks/notify";
import { renderDocs, toPlan } from "../../src/server/tasks/plan";
import { createPrOpener } from "../../src/server/tasks/pr";
import { specParts } from "../../src/server/tasks/subtasks";
import { liveTaskPart } from "../../src/server/tasks/task-pr";
import { advancePart, SPEC_SEND, type TaskRow, taskDto, taskRow } from "../../src/server/tasks/tasks";
import { commitStep, openWorktree } from "../../src/server/tasks/worktree";
import type { ApiError, TaskDto } from "../../src/shared/dto";
import { branchName, specResult } from "../../src/shared/task";
import { FAKE_TOKEN, FAKE_USER, forgeMerge, repoWrites, startFakeBitbucket } from "../support/fake-bitbucket";
import { echoSpec, readRecords } from "../support/fake-claude";
import { claudeStream, fakeRunner, stubListTools } from "../support/review-fixture";
import { taskCache, taskRemote } from "./fixture";
import { cleanup as fixtureCleanup, multiTask, remoteCommit, KEY as TU_KEY, WHO, write } from "./update-fixture";

for (const m of ["tasks/tasks", "tasks/loop", "tasks/pr", "tasks/subtasks", "tasks/schedule", "tasks/gates", "tasks/notify"])
  console.log(`spec-pr.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
const SLOW = 240_000;
const KEY = "ABC-10";
const TITLE = "Speed up the cache";
const PORT = 7317;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const SESSION = "s".repeat(64);
const HEADERS = { host: `127.0.0.1:${PORT}`, origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" };
const NAMES = ["one", "two", "three"];
const NO_COVERAGE = { read: [], skipped: [], unavailable: [], notChecked: [] };
const CLEAN = { summary: "Fine.", risks: [], questions: [], coverage: NO_COVERAGE, findings: [] };
const REPO_MAX_OPEN = 4;
const SPEC_BRANCH = branchName("feature/", KEY, { kind: "spec" });
const MEDIUM_BRANCH = branchName("feature/", KEY, { kind: "small", title: TITLE });
const BRANCHES = NAMES.map((name, i) => branchName("feature/", KEY, { kind: "part", n: i + 1, title: `Part ${name}` }));
const [B1, B2, B3] = BRANCHES as [string, string, string];
const PLAN = `${KEY} (plan)`;
// spec-pr-path.md section 4.2: the plan files of each level after PS9.
const LEVEL_FILES = {
  medium: [`specs/${KEY}/brief.md`],
  large: [`specs/${KEY}/design.md`, `specs/${KEY}/spec.md`, `specs/${KEY}/tasks.md`],
};

// The approved test command: green when each tests/<name>.test.ts has a src/<name>.ts that holds "works".
const CHECK = `import { existsSync, readdirSync, readFileSync } from "node:fs";
const tests = existsSync("tests") ? readdirSync("tests").filter((f) => f.endsWith(".test.ts")) : [];
const bad = tests.filter((f) => {
  const src = "src/" + f.slice(0, -".test.ts".length) + ".ts";
  return !existsSync(src) || !readFileSync(src, "utf8").includes("works");
});
console.log(bad.length ? "FAIL " + bad.join(", ") : tests.length + " pass");
process.exit(bad.length ? 1 : 0);
`;

const planPart = (n: number, name: string) => ({
  n,
  kind: "part",
  title: `Part ${name}`,
  goal: `The ${name} works.`,
  lines: 20,
  acceptance: [{ id: "A1", text: `The ${name} works.` }],
  tests: [{ test: `tests/${name}.test.ts`, proves: ["A1"] }],
  tasks: [{ id: "T1", title: `Write ${name}`, files: [`src/${name}.ts`], run: [`tests/${name}.test.ts`], done: "The test passes." }],
});
const SPEC = specResult.parse({
  ...echoSpec(),
  title: TITLE,
  map: NAMES.map((name) => ({ path: `src/${name}.ts`, line: null, symbol: "", kind: "change", what: `The ${name}.` })),
  parts: NAMES.map((name, i) => planPart(i + 1, name)),
});

const dirs: string[] = [];
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
  await fixtureCleanup();
});

const until = async (f: () => Promise<boolean>, ms = 120_000) => {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) throw new Error("Timed out.");
    await Bun.sleep(50);
  }
};

// The argv of each process that the app spawns while a test runs.
function spySpawn() {
  const spawn = Bun.spawn;
  const calls: string[][] = [];
  (Bun as { spawn: unknown }).spawn = ((cmd: unknown, o: unknown) => {
    if (Array.isArray(cmd)) calls.push(cmd.map(String));
    return (spawn as (a: unknown, b: unknown) => unknown)(cmd, o);
  }) as unknown;
  cleanup.unshift(() => {
    (Bun as { spawn: unknown }).spawn = spawn;
  });
  return calls;
}

// ---------- The plan approval and the spec part build through the app routes ----------

// A task ABC-10 in spec_draft with a plan of three parts. maxOpen: the repository max_open.
// budget: the repository line budget.
async function planned(o: { size: "medium" | "large"; maxOpen?: number; budget?: number }) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-sp1-")));
  dirs.push(root);
  const r = await taskRemote(root);
  const runner = fakeRunner(root);
  const file = (path: string, text: string) => ({ path: `repo/${path}`, text });
  runner.write({
    fixture: claudeStream(root, "sp1", "claude-synthetic/review-flat.jsonl"),
    seq: {
      "implement:build": NAMES.map((n) => ({
        writes: [file(`tests/${n}.test.ts`, `test("${n}", () => {});\n`), file(`src/${n}.ts`, `export const ${n} = "todo";\n`)],
        ticks: { path: "*", ids: ["*"] },
      })),
      "implement:fix": NAMES.map((n) => ({ writes: [file(`src/${n}.ts`, `export const ${n} = "works";\n`)] })),
      review: [{ review: CLEAN }],
    },
  });
  const spawned = spySpawn();
  const fake = startFakeBitbucket();
  const w = repoWrites(fake, "PROJ", "repo");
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
    claudeConfigDir: join(root, "no-claude-config"),
  });
  const db = review.open() as Database;
  const sync = createSyncEngine({ settings, live });
  sync.syncNow = async () => {};
  // The task part hook of the sync: the test calls it as a sync of the PR rows would.
  let synced: ((prs: number[]) => Promise<void> | void) | null = null;
  const onTaskPrs = sync.onTaskPrs.bind(sync);
  sync.onTaskPrs = (fn) => {
    synced = fn;
    onTaskPrs(fn);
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
  await git(["-C", clone, "config", "user.name", WHO.name], { env: r.env });
  await git(["-C", clone, "config", "user.email", WHO.email], { env: r.env });
  db.query("INSERT INTO repo_clone (project, repo, path, updated_at) VALUES ('PROJ', 'repo', $path, 0)").run({ path: clone });
  writeFileSync(join(root, "check.ts"), CHECK);
  writeFileSync(join(root, "setup.ts"), "process.exit(0);\n");
  const commands = [{ id: "t", name: "test", kind: "test", argv: [process.execPath, join(root, "check.ts")], timeoutSec: 60 }];
  db.query(
    `INSERT INTO repo_task_settings (project, repo, commands_json, line_budget, max_open, warned_at, updated_at)
    VALUES ('PROJ', 'repo', $commands, $budget, $max, 1, 1)`,
  ).run({ commands: JSON.stringify(commands), max: o.maxOpen ?? REPO_MAX_OPEN, budget: o.budget ?? 400 });
  const plan = toPlan(SPEC, base, [false, false, false], []);
  const docs = { ...renderDocs(KEY, TITLE, o.size, plan), version: 1, parsed: plan, approved: false };
  const task = (
    db
      .query(
        `INSERT INTO task (project, repo, key, title, state, size, size_by, target_branch, base_commit, spec_dir, docs_json, estimate_json,
          created_at, updated_at)
        VALUES ('PROJ', 'repo', $key, $title, 'spec_draft', $size, 'claude', 'main', $base, $dir, $docs, $estimate, 1, 1)
        RETURNING id`,
      )
      .get({
        key: KEY,
        title: TITLE,
        size: o.size,
        base,
        dir: `specs/${KEY}/`,
        docs: JSON.stringify(docs),
        estimate: JSON.stringify(plan.estimate),
      }) as { id: number }
  ).id;
  const json = async <T>(path: string, body?: unknown) => {
    const res = await app.request(`${ORIGIN}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: HEADERS,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as T };
  };
  const get = async () => (await json<TaskDto>(`/api/tasks/${task}`)).body;
  const approve = async (body: Record<string, unknown>) =>
    json<TaskDto & ApiError>(`/api/tasks/${task}/plan`, { version: (await get()).version, commands: ["t"], prefix: "feature/", ...body });
  const settle = async () => {
    await until(async () => {
      const t = await get();
      return !t.working && !t.steps.some((s) => s.state === "running" || s.state === "waiting");
    });
    return get();
  };
  const post = async (path: string, body: Record<string, unknown> = {}) =>
    json<TaskDto & ApiError>(`/api/tasks/${task}${path}`, { version: (await get()).version, ...body });
  const remote = async (args: string[]) => (await git(["--git-dir", r.remote, ...args], { env: r.env })).trim();
  const cache = cachePath(longPath(dataDir), { project: "PROJ", repo: "repo", id: task });
  const cacheGit = async (args: string[]) => (await git([`--git-dir=${cache}`, ...args], { env: gitSetup(longPath(dataDir)).env })).trim();
  // The files and subjects of the commits from..to in the task cache.
  const changed = async (from: string, to: string) => (await cacheGit(["diff", "--name-only", from, to])).split("\n");
  const subjects = async (from: string, to: string) => (await cacheGit(["log", "--reverse", "--format=%s", `${from}..${to}`])).split("\n");
  const claudeRuns = () => readRecords<{ argv?: string[] }>(join(root, "calls.jsonl")).filter((c) => c.argv?.includes("-p")).length;
  const commandRuns = () => spawned.filter((a) => a.some((x) => x.endsWith("check.ts") || x.endsWith("setup.ts"))).length;
  // The sync of a PR row: its head, its reviewers as [name, status] pairs, its state, and a failed build of the head.
  const prRow = (pr: number, head: string, o2: { reviewers?: [string, string][]; state?: string; failed?: boolean }) => {
    const json2 = JSON.stringify((o2.reviewers ?? []).map(([name, status]) => ({ slug: name.toLowerCase(), name, login: null, status })));
    db.query("UPDATE pull_request SET reviewers_json = $json, state = $state, source_head = $head WHERE id = $id").run({
      id: pr,
      json: json2,
      state: o2.state ?? "OPEN",
      head,
    });
    if (o2.failed)
      db.query("INSERT OR REPLACE INTO pr_build (pr, head, stats_json, builds_json, read_at) VALUES ($pr, $head, $stats, NULL, 1)").run({
        pr,
        head,
        stats: JSON.stringify({ successful: 0, inProgress: 0, failed: 1, cancelled: 0, unknown: 0 }),
      });
  };
  const sync1 = async (pr: number, head: string, o2: { reviewers?: [string, string][]; state?: string; failed?: boolean }) => {
    prRow(pr, head, o2);
    await (synced as NonNullable<typeof synced>)([pr]);
  };
  const steps = (t: TaskDto, part: number) => t.steps.filter((x) => x.part === part).map((x) => `${x.kind}:${x.item ?? "-"}:${x.state}`);
  return {
    root,
    r,
    db,
    w,
    base,
    task,
    json,
    get,
    approve,
    settle,
    post,
    remote,
    cacheGit,
    changed,
    subjects,
    claudeRuns,
    commandRuns,
    prRow,
    sync1,
    steps,
  };
}

const partOf = (t: TaskDto, ord: number) => t.parts.find((p) => p.ord === ord) as TaskDto["parts"][number];

describe("the approval of a plan for a spec PR (spec-pr-path.md section 4.1)", () => {
  test(
    "test 1, AC-SP3: medium spec-pr writes the spec part and one code part on the spec branch; nothing goes to Bitbucket",
    async () => {
      const s = await planned({ size: "medium" });
      const ok = await s.approve({ size: "medium", review: "spec-pr" });
      expect([ok.status, ok.body.state, ok.body.plan?.approved]).toEqual([200, "implementing", true]);
      expect([ok.body.settings.planReview, ok.body.settings.maxOpen]).toEqual(["spec-pr", REPO_MAX_OPEN]);
      const spec = partOf(ok.body, 0);
      expect(ok.body.parts.map((p) => [p.ord, p.kind, p.keys, p.branch, p.baseBranch, p.start, p.after, p.specDir, p.state])).toEqual([
        [0, "spec", [], SPEC_BRANCH, "main", "base", null, null, "planned"],
        [1, "single", [], MEDIUM_BRANCH, SPEC_BRANCH, "stack", spec.id, null, "planned"],
      ]);
      expect(s.w.writes).toEqual([]);
    },
    SLOW,
  );

  test(
    "test 2, AC-SP4: large spec-pr writes the spec part and the stack; part 1 is on the spec part, part k on part k-1",
    async () => {
      const s = await planned({ size: "large" });
      const ok = await s.approve({ size: "large", review: "spec-pr" });
      expect([ok.status, ok.body.state, ok.body.settings.planReview, ok.body.settings.maxOpen]).toEqual([
        200,
        "implementing",
        "spec-pr",
        REPO_MAX_OPEN,
      ]);
      const [spec, one, two] = ok.body.parts.map((p) => p.id) as [number, number, number, number];
      expect(ok.body.parts.map((p) => [p.ord, p.kind, p.branch, p.baseBranch, p.start, p.after, p.specDir, p.state])).toEqual([
        [0, "spec", SPEC_BRANCH, "main", "base", null, null, "planned"],
        [1, "single", B1, SPEC_BRANCH, "stack", spec, `specs/${KEY}/part-1/`, "planned"],
        [2, "single", B2, B1, "stack", one, `specs/${KEY}/part-2/`, "planned"],
        [3, "single", B3, B2, "stack", two, `specs/${KEY}/part-3/`, "planned"],
      ]);
      expect(s.w.writes).toEqual([]);
    },
    SLOW,
  );

  test(
    "test 9, AC-SP2: review with small gives 400; medium without review builds one single part with the self review",
    async () => {
      const s = await planned({ size: "medium" });
      expect(await s.approve({ size: "small", review: "spec-pr" })).toMatchObject({
        status: 400,
        body: { error: "Only a medium or large plan takes a plan review choice." },
      });
      const ok = await s.approve({ size: "medium" });
      expect([ok.status, ok.body.state, ok.body.settings.planReview]).toEqual([200, "implementing", "self"]);
      const built = await s.settle();
      expect(built.parts.map((p) => [p.ord, p.kind, p.branch, p.baseBranch])).toEqual([[1, "single", MEDIUM_BRANCH, "main"]]);
      expect(s.w.writes).toEqual([]);
    },
    SLOW,
  );

  // spec-pr-path.md section 4.8: a large plan approved for a spec PR before SP-1 waits in spec_draft with no part rows.
  test(
    "an old large plan for a spec PR in spec_draft gets the spec part and the stack at its next approval",
    async () => {
      const s = await planned({ size: "large" });
      s.db
        .query(
          `UPDATE task SET settings_json = '{"planReview":"spec-pr","branchPrefix":"feature/"}',
            docs_json = json_set(docs_json, '$.approved', json('true')) WHERE id = $id`,
        )
        .run({ id: s.task });
      const before = await s.get();
      expect([before.state, before.plan?.approved, before.parts]).toEqual(["spec_draft", true, []]);
      const ok = await s.approve({ size: "large" });
      expect([ok.status, ok.body.state, ok.body.settings.planReview]).toEqual([200, "implementing", "spec-pr"]);
      expect(ok.body.parts.map((p) => [p.ord, p.kind])).toEqual([
        [0, "spec"],
        [1, "single"],
        [2, "single"],
        [3, "single"],
      ]);
    },
    SLOW,
  );
});

describe("the spec part build (spec-pr-path.md section 4.2)", () => {
  for (const size of ["medium", "large"] as const)
    test(
      `test 3, AC-SP5: the ${size} spec part commits only the plan files, with no Claude run and no command, and gives one ready notice`,
      async () => {
        // A line budget of 1 puts the large plan over the budget. The medium size rule needs the default budget.
        const s = await planned({ size, budget: size === "large" ? 1 : 400 });
        expect((await s.approve({ size, review: "spec-pr" })).status).toBe(200);
        const built = await s.settle();
        const spec = partOf(built, 0);
        expect([spec.state, spec.head === null, partOf(built, 1).state]).toEqual(["self_reviewed", false, "planned"]);
        // The plan commit gets no size note and no note about missing test files.
        expect(built.steps.filter((x) => x.part === spec.id).map((x) => [x.kind, x.item, x.state, x.detail.notes])).toEqual([
          ["commit", "plan", "ok", [`Commit ${spec.head}`]],
        ]);
        expect(partOf(built, 1).wait).toBe(`Waits for a review of ${PLAN}.`);
        expect((await s.changed(s.base, spec.head as string)).sort()).toEqual(LEVEL_FILES[size]);
        expect(await s.subjects(s.base, spec.head as string)).toEqual([`${PLAN}: Add the plan`]);
        // Each plan file holds the approved text of the task.
        const docs = (built.docs ?? {}) as Record<string, string | undefined>;
        for (const f of LEVEL_FILES[size]) {
          const name = (f.split("/").at(-1) as string).replace(/\.md$/, "");
          expect(await s.cacheGit(["show", `${spec.head}:${f}`])).toBe((docs[name] as string).trimEnd());
        }
        expect([s.claudeRuns(), s.commandRuns(), s.w.writes.length]).toEqual([0, 0, 0]);
        // The app notes the wait when the part changes. A second note adds nothing.
        expect(noteTaskWaits(s.db, [s.task], Date.now())).toBe(false);
        expect(claimTaskEvents(s.db, Date.now()).map((e) => [e.kind, e.text])).toEqual([["part_ready", specReadyText(KEY)]]);
      },
      SLOW,
    );

  test(
    "test 3: the spec part builds with no test command; the code part waits for the spec review",
    async () => {
      const s = await planned({ size: "large" });
      expect((await s.approve({ size: "large", review: "spec-pr", commands: [] })).status).toBe(200);
      const built = await s.settle();
      expect([built.blocked, partOf(built, 0).state, partOf(built, 1).state]).toEqual([null, "self_reviewed", "planned"]);
    },
    SLOW,
  );
});

describe("the spec PR and the start of code part 1 (spec-pr-path.md sections 4.3 and 4.4)", () => {
  test(
    "test 4, AC-SP6, AC-SP8: Open the spec PR pushes once; Start now builds part 1 on the pushed spec head, and its PR targets the spec branch",
    async () => {
      const s = await planned({ size: "large" });
      expect((await s.approve({ size: "large", review: "spec-pr" })).status).toBe(200);
      const built = await s.settle();
      const spec = partOf(built, 0);
      const opened = await s.post(`/parts/${spec.id}/pr`, { reviewers: [] });
      expect([opened.status, opened.body.state]).toEqual([200, "implementing"]);
      const specPr = s.w.prs.get(partOf(opened.body, 0).remotePr as number);
      expect([specPr?.fromRef.id, specPr?.toRef.id, specPr?.title]).toEqual([
        `refs/heads/${SPEC_BRANCH}`,
        "refs/heads/main",
        `${PLAN}: ${TITLE}`,
      ]);
      expect(specPr?.description).toContain(`${PLAN}: this PR · ${KEY} (1 of 3): next, builds on this PR`);
      expect(specPr?.description).toContain(`Please keep this branch until ${KEY} (1 of 3) moves to the new target.`);
      expect(s.w.writes).toHaveLength(1);
      const pushed = partOf(opened.body, 0).pushed as string;
      expect(pushed).toBe(spec.head as string);
      // A PR run of the spec PR reads the plan files of the task (task-pr.ts liveTaskPart).
      expect(liveTaskPart(s.db, partOf(opened.body, 0).pr as number)?.plan).toEqual(LEVEL_FILES.large);

      // Part 1 waits for the review of the spec PR. Start now overrides the wait.
      const one = partOf(opened.body, 1);
      expect(one.wait).toBe(`Waits for a review of ${PLAN}.`);
      expect((await s.post(`/parts/${one.id}/start`, { override: true })).status).toBe(202);
      const two = await s.settle();
      expect(two.parts.map((p) => [p.ord, p.state])).toEqual([
        [0, "pr_open"],
        [1, "self_reviewed"],
        [2, "planned"],
        [3, "planned"],
      ]);
      const base1 = s.db.query("SELECT base_commit FROM task_part WHERE id = $id").get({ id: one.id }) as { base_commit: string };
      expect([partOf(two, 1).baseBranch, base1.base_commit]).toEqual([SPEC_BRANCH, pushed]);
      // A part of a large plan takes the card of its slice, so it commits no plan file.
      expect((await s.changed(pushed, partOf(two, 1).head as string)).filter((f) => f.startsWith("specs/"))).toEqual([]);
      const pr1 = await s.post(`/parts/${one.id}/pr`, { reviewers: [] });
      expect(pr1.status).toBe(200);
      expect(s.w.prs.get(partOf(pr1.body, 1).remotePr as number)?.toRef.id).toBe(`refs/heads/${SPEC_BRANCH}`);
      expect(s.w.writes).toHaveLength(2);
      expect(liveTaskPart(s.db, partOf(pr1.body, 1).pr as number)?.plan).toEqual([]);
    },
    SLOW,
  );

  test(
    "test 4, AC-SP6: the medium code part builds on the spec head with the full brief, and its PR targets the spec branch",
    async () => {
      const s = await planned({ size: "medium" });
      expect((await s.approve({ size: "medium", review: "spec-pr" })).status).toBe(200);
      const built = await s.settle();
      const opened = await s.post(`/parts/${partOf(built, 0).id}/pr`, { reviewers: [] });
      const spec = partOf(opened.body, 0);
      const specPr = s.w.prs.get(spec.remotePr as number);
      expect([specPr?.toRef.id, specPr?.title]).toEqual(["refs/heads/main", `${PLAN}: ${TITLE}`]);
      expect(specPr?.description).toContain(`The plan: specs/${KEY}/brief.md`);
      expect(specPr?.description).toContain(`Please keep this branch until ${KEY} moves to the new target.`);
      expect(liveTaskPart(s.db, spec.pr as number)?.plan).toEqual(LEVEL_FILES.medium);

      const one = partOf(opened.body, 1);
      expect((await s.post(`/parts/${one.id}/start`, { override: true })).status).toBe(202);
      const two = await s.settle();
      const code = partOf(two, 1);
      expect([code.state, code.baseBranch]).toEqual(["self_reviewed", SPEC_BRANCH]);
      // The spec branch holds brief.md, so the code part does not add the plan. Its commits only tick the task lines of the brief.
      expect(await s.subjects(spec.pushed as string, code.head as string)).not.toContain(`${KEY}: Add the plan`);
      const brief = await s.cacheGit(["diff", "-U0", spec.pushed as string, code.head as string, "--", LEVEL_FILES.medium[0] as string]);
      const lines = brief.split("\n").filter((l) => /^[-+](?![-+])/.test(l));
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.filter((l) => !/^[-+]### \[( |x)\] T\d+\.\d+ /.test(l))).toEqual([]);
      const pr1 = await s.post(`/parts/${one.id}/pr`, { reviewers: [] });
      expect(pr1.status).toBe(200);
      const codePr = s.w.prs.get(partOf(pr1.body, 1).remotePr as number);
      expect([codePr?.toRef.id, codePr?.title]).toEqual([`refs/heads/${SPEC_BRANCH}`, `${KEY}: ${TITLE}`]);
      // The text of a medium PR: the goal and the acceptance of each part, the brief link, and the part list.
      expect(codePr?.description).toContain("Part 1: The one works.");
      expect(codePr?.description).toContain(`The plan: specs/${KEY}/brief.md`);
      expect(codePr?.description).toContain(`${PLAN}: #${spec.remotePr} (in review) · ${KEY}: this PR`);
      expect(liveTaskPart(s.db, partOf(pr1.body, 1).pr as number)?.plan).toEqual(LEVEL_FILES.medium);
    },
    SLOW,
  );

  test(
    "test 5, AC-SP7, AC-SP8: NEEDS_WORK fails the spec gate; one approval passes it with a failed build; part 1 starts with one spec_approved notice",
    async () => {
      const s = await planned({ size: "large" });
      expect((await s.approve({ size: "large", review: "spec-pr" })).status).toBe(200);
      const built = await s.settle();
      const spec = partOf(built, 0);
      const opened = await s.post(`/parts/${spec.id}/pr`, { reviewers: [] });
      const pr = partOf(opened.body, 0).pr as number;
      const pushed = partOf(opened.body, 0).pushed as string;
      noteTaskWaits(s.db, [s.task], Date.now());
      claimTaskEvents(s.db, Date.now());

      await s.sync1(pr, pushed, {
        reviewers: [
          ["Anna", "APPROVED"],
          ["Ben", "NEEDS_WORK"],
        ],
        failed: true,
      });
      const asks = await s.get();
      expect([partOf(asks, 0).state, partOf(asks, 0).gate, partOf(asks, 1).state, partOf(asks, 1).wait]).toEqual([
        "changes_requested",
        { pass: false, why: "Ben asks for changes." },
        "planned",
        `Waits for a review of ${PLAN}.`,
      ]);

      await s.sync1(pr, pushed, { reviewers: [["Anna", "APPROVED"]], failed: true });
      const after = await s.settle();
      expect([partOf(after, 0).state, partOf(after, 0).gate]).toEqual(["approved", { pass: true, why: "Approved." }]);
      expect(partOf(after, 1).state).toBe("self_reviewed");
      const base1 = s.db.query("SELECT base_commit FROM task_part WHERE id = $id").get({ id: partOf(after, 1).id }) as {
        base_commit: string;
      };
      expect([partOf(after, 1).baseBranch, base1.base_commit]).toEqual([SPEC_BRANCH, pushed]);
      noteTaskWaits(s.db, [s.task], Date.now());
      noteTaskWaits(s.db, [s.task], Date.now());
      expect(
        claimTaskEvents(s.db, Date.now())
          .filter((e) => e.kind === "spec_approved")
          .map((e) => e.text),
      ).toEqual([specApprovedText(KEY)]);
    },
    SLOW,
  );

  test(
    "test 6, AC-SP7: with maxOpen 1, the open spec PR does not block code part 1",
    async () => {
      const s = await planned({ size: "large", maxOpen: 1 });
      expect((await s.approve({ size: "large", review: "spec-pr" })).body.settings.maxOpen).toBe(1);
      const built = await s.settle();
      const opened = await s.post(`/parts/${partOf(built, 0).id}/pr`, { reviewers: [] });
      const one = partOf(opened.body, 1);
      expect(one.wait).toBe(`Waits for a review of ${PLAN}.`);
      expect((await s.post(`/parts/${one.id}/start`, { override: true })).status).toBe(202);
      expect(partOf(await s.settle(), 1).state).toBe("self_reviewed");
    },
    SLOW,
  );
});

describe("Skip and Drop of the spec part (spec-pr-path.md section 4.4)", () => {
  test(
    "test 8, AC-SP10: a Skip of the built medium spec part moves the code part to the target, and the code part commits the plan files",
    async () => {
      const s = await planned({ size: "medium" });
      expect((await s.approve({ size: "medium", review: "spec-pr" })).status).toBe(200);
      const built = await s.settle();
      const [spec, one] = [partOf(built, 0), partOf(built, 1)];
      expect((await s.post(`/parts/${spec.id}/skip`)).status).toBe(200);
      const after = await s.settle();
      expect([partOf(after, 0).state, partOf(after, 1).after, partOf(after, 1).baseBranch]).toEqual(["abandoned", null, "main"]);
      const code = partOf(after, 1);
      expect(code.state).toBe("self_reviewed");
      const base1 = s.db.query("SELECT base_commit FROM task_part WHERE id = $id").get({ id: one.id }) as { base_commit: string };
      expect(base1.base_commit).toBe(s.base);
      const files = await s.changed(s.base, code.head as string);
      expect(files.filter((f) => f.startsWith("specs/"))).toEqual(LEVEL_FILES.medium);
      expect((await s.subjects(s.base, code.head as string))[0]).toBe(`${KEY}: Add the plan`);
      // The control of the spy: the code part runs the test command.
      expect(s.commandRuns()).toBeGreaterThan(0);
      expect(s.w.writes).toEqual([]);
    },
    SLOW,
  );

  test(
    "test 8, AC-SP10: a Drop of the declined large spec part moves part 1 to the target, and part 1 starts from it",
    async () => {
      const s = await planned({ size: "large" });
      expect((await s.approve({ size: "large", review: "spec-pr" })).status).toBe(200);
      const built = await s.settle();
      const spec = partOf(built, 0);
      const opened = await s.post(`/parts/${spec.id}/pr`, { reviewers: [] });
      await s.sync1(partOf(opened.body, 0).pr as number, partOf(opened.body, 0).pushed as string, { state: "DECLINED" });
      const declined = await s.get();
      expect([partOf(declined, 0).state, partOf(declined, 1).wait]).toEqual(["declined", `Waits for ${PLAN}, which is declined.`]);
      expect((await s.post(`/parts/${spec.id}/drop`)).status).toBe(200);
      const after = await s.settle();
      const one = partOf(after, 1);
      expect([partOf(after, 0).state, one.after, one.baseBranch, one.state]).toEqual(["abandoned", null, "main", "self_reviewed"]);
      const base1 = s.db.query("SELECT base_commit FROM task_part WHERE id = $id").get({ id: one.id }) as { base_commit: string };
      expect(base1.base_commit).toBe(s.base);
      expect(s.w.writes).toHaveLength(1);
    },
    SLOW,
  );
});

describe("an update and a send on the spec part (spec-pr-path.md sections 3.4 and 5)", () => {
  test(
    "test 11: an update of the spec part from the target runs no setup, no command, and no Claude run",
    async () => {
      const s = await planned({ size: "large" });
      expect((await s.approve({ size: "large", review: "spec-pr" })).status).toBe(200);
      const built = await s.settle();
      const spec = partOf(built, 0);
      const setup = { id: "s", name: "setup", kind: "setup", argv: [process.execPath, join(s.root, "setup.ts")], timeoutSec: 60 };
      const test1 = { id: "t", name: "test", kind: "test", argv: [process.execPath, join(s.root, "check.ts")], timeoutSec: 60 };
      s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({ c: JSON.stringify([setup, test1]) });
      await remoteCommit(s.r, "main", { "dev1.txt": "d1\n" }, "Develop one");
      const res = await s.post(`/parts/${spec.id}/update`);
      expect(res.status).toBe(202);
      const after = await s.settle();
      expect(s.steps(after, spec.id).filter((x) => !x.startsWith("commit:plan"))).toEqual(["update:U1:ok"]);
      expect(partOf(after, 0).state).toBe("self_reviewed");
      expect([s.claudeRuns(), s.commandRuns()]).toEqual([0, 0]);
      expect(await s.cacheGit(["show", `${partOf(after, 0).head}:dev1.txt`])).toBe("d1");
    },
    SLOW,
  );

  test(
    "test 12: Tell Claude, Send to Claude, and Let Claude fix the build give 409 for the spec part",
    async () => {
      const s = await planned({ size: "large" });
      expect((await s.approve({ size: "large", review: "spec-pr" })).status).toBe(200);
      const built = await s.settle();
      const spec = partOf(built, 0);
      expect(await s.post("/instructions", { part: spec.id, text: "Rename the parts." })).toMatchObject({
        status: 409,
        body: { error: SPEC_SEND },
      });
      // Without a part, the focus is the spec part, which waits for its PR.
      expect(await s.post("/instructions", { text: "Rename the parts." })).toMatchObject({ status: 409, body: { error: SPEC_SEND } });
      const opened = await s.post(`/parts/${spec.id}/pr`, { reviewers: [] });
      const pr = partOf(opened.body, 0).pr as number;
      expect(await s.post(`/parts/${spec.id}/comments`, { threads: [1] })).toMatchObject({ status: 409, body: { error: SPEC_SEND } });
      s.prRow(pr, partOf(opened.body, 0).pushed as string, { failed: true });
      expect(await s.post(`/parts/${spec.id}/ci`, { log: "error: the build failed" })).toMatchObject({
        status: 409,
        body: { error: SPEC_SEND },
      });
      expect([s.claudeRuns(), s.w.writes.length]).toEqual([0, 1]);
    },
    SLOW,
  );
});

// ---------- Several repositories (spec-pr-path.md Q6) ----------

describe("a medium plan for a spec PR with a submodule (spec-pr-path.md section 10, Q6)", () => {
  test(
    "test 10: the spec part changes only the main repository; the main code PR targets the spec branch, the submodule PR its base",
    async () => {
      // update-fixture.ts multiTask: PROJ/app with the submodule PROJ/lib at lib/, and one built part with a commit in app and in lib.
      const s = await multiTask({ forge: true });
      const specBranch = branchName("feature/", TU_KEY, { kind: "spec" });
      const settings = { branchPrefix: "feature/", existing: "continue", planReview: "spec-pr", maxOpen: 3 };
      s.db.query("UPDATE task SET size = 'medium', settings_json = $s WHERE id = $id").run({ id: s.task, s: JSON.stringify(settings) });
      const code = s.part().id;
      const spec = (
        s.db
          .query(
            `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, start_mode, created_at, updated_at)
            VALUES ($task, 0, 'spec', 'Add the feature', $branch, 'main', 'planned', 'base', 1, 1) RETURNING id`,
          )
          .get({ task: s.task, branch: specBranch }) as { id: number }
      ).id;
      s.db
        .query("UPDATE task_part SET after_part = $spec, start_mode = 'stack', base_branch = $branch WHERE id = $id")
        .run({ id: code, spec, branch: specBranch });

      // The scheduler starts the spec part. It commits the plan file in app and writes no PR row of lib.
      const calls = readRecords<{ argv?: string[] }>(join(s.root, "calls.jsonl")).length;
      s.loop.build(s.db, s.task);
      await s.loop.idle(s.task);
      const row = () =>
        s.db.query("SELECT state, head, pushed, base_commit FROM task_part WHERE id = $id").get({ id: spec }) as {
          state: string;
          head: string | null;
          pushed: string | null;
        };
      expect([row().state, row().head === null]).toEqual(["self_reviewed", false]);
      expect(s.db.query("SELECT COUNT(*) AS n FROM task_pr WHERE part = $part").get({ part: spec })).toEqual({ n: 0 });
      const dataDir = longPath(s.dataDir);
      const appCache = cachePath(dataDir, { project: "PROJ", repo: "app", id: s.task });
      const diff = await git([`--git-dir=${appCache}`, "diff", "--name-only", s.base, row().head as string], {
        env: gitSetup(dataDir).env,
      });
      expect(diff.trim().split("\n")).toEqual([`specs/${TU_KEY}/plan.md`]);
      expect(readRecords<{ argv?: string[] }>(join(s.root, "calls.jsonl")).length).toBe(calls);

      // "Open the spec PR" pushes app only.
      const prs = createPrOpener({ review: s.jobs, settings: s.settings, live: s.live, working: s.loop.running, syncNow: () => {} });
      cleanup.unshift(() => prs.shutdown());
      const t = () => taskRow(s.db, s.task) as TaskRow;
      expect((await prs.open(s.db, s.task, spec, { version: t().version, reviewers: [] })).status).toBe(200);
      const app = s.m.forges.app as NonNullable<typeof s.m.forges.app>;
      const lib = s.m.forges.lib as NonNullable<typeof s.m.forges.lib>;
      const specPr = [...app.prs.values()].find((x) => x.fromRef.id === `refs/heads/${specBranch}`);
      expect(specPr?.toRef.id).toBe("refs/heads/main");
      expect(lib.writes).toEqual([]);

      // The code part stands on the pushed spec head. The fixture commit of the code part sits on the app base, so the test sets only the
      // base of the part row; the stack start itself is tests 4 and 5.
      s.db.query("UPDATE task_part SET base_commit = $base WHERE id = $id").run({ id: code, base: row().pushed });
      // The changed repositories of the code part: lib by its PR row, and app.
      const repos = s.db
        .query(`SELECT task_repo AS id FROM task_pr WHERE part = $part
          UNION ALL SELECT id FROM task_repo WHERE task = $task AND role = 'main'`)
        .all({ part: code, task: s.task }) as { id: number }[];
      const rows = repos.map((r) => ({ taskRepo: r.id, reviewers: [] as string[] }));
      expect(await prs.openRows(s.db, s.task, code, { version: t().version, rows })).toMatchObject({ status: 202 });
      await prs.idle(s.task);
      const libPr = [...lib.prs.values()].at(-1);
      const appPr = [...app.prs.values()].find((x) => x.fromRef.id !== `refs/heads/${specBranch}`);
      expect([libPr?.toRef.id, appPr?.toRef.id]).toEqual(["refs/heads/main", `refs/heads/${specBranch}`]);
    },
    SLOW,
  );
});

// ---------- Merges of the spec PR on stored part rows ----------

// A task ABC-10 with a large plan for a spec PR: the spec part built and open into main, part 1 built on the spec head and open into the
// spec branch, parts 2 and 3 planned.
async function specStacked() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-sp1s-")));
  dirs.push(root);
  const r = await taskRemote(root);
  const runner = fakeRunner(root);
  runner.write({ fixture: claudeStream(root, "sp1s", "claude-synthetic/review-flat.jsonl"), seq: { review: [{ review: CLEAN }] } });
  const fake = startFakeBitbucket();
  const w = repoWrites(fake, "PROJ", "repo");
  const dataDir = join(root, "data");
  writeConfig(dataDir, { baseUrl: fake.url, userSlug: FAKE_USER, notifications: false, taskPlanCheck: false });
  const secrets = createSecrets(null);
  await secrets.set(FAKE_TOKEN);
  const settings = createSettings({ dir: dataDir, secrets, jiraSecrets: createSecrets(null, "jira-token") });
  const live = createLive();
  const jobs = createReviewJobs({
    settings,
    live,
    dataDir,
    runnerCommand: runner.command,
    repoRemote: async () => ({ url: r.remote, config: [] }),
    listTools: stubListTools,
    claudeConfigDir: join(root, "no-claude-config"),
  });
  const db = jobs.open() as Database;
  const loop = createLoop({ review: jobs, settings, live });
  jobs.onStop(() => loop.shutdown());
  const prs = createPrOpener({ review: jobs, settings, live, working: loop.running, syncNow: () => {} });
  cleanup.push(async () => {
    await prs.shutdown();
    await jobs.stop();
    fake.stop();
    db.close();
  });
  const { base } = await taskCache(dataDir, r.remote);
  const clone = join(root, "clone");
  await git(["init", "-q", clone], { env: r.env });
  await git(["-C", clone, "config", "user.name", WHO.name], { env: r.env });
  await git(["-C", clone, "config", "user.email", WHO.email], { env: r.env });
  db.query("INSERT INTO repo_clone (project, repo, path, updated_at) VALUES ('PROJ', 'repo', $path, 0)").run({ path: clone });
  writeFileSync(join(root, "check.ts"), CHECK);
  const commands = [{ id: "t", name: "test", kind: "test", argv: [process.execPath, join(root, "check.ts")], timeoutSec: 60 }];
  db.query(
    `INSERT INTO repo_task_settings (project, repo, commands_json, line_budget, warned_at, updated_at)
    VALUES ('PROJ', 'repo', $commands, 400, 1, 1)`,
  ).run({ commands: JSON.stringify(commands) });
  const plan = toPlan(SPEC, base, [false, false, false], []);
  const docs = { ...renderDocs(KEY, TITLE, "large", plan), version: 1, parsed: plan, approved: true };
  const taskSettings = { branchPrefix: "feature/", existing: "continue", maxOpen: 3, planReview: "spec-pr" };
  const task = (
    db
      .query(
        `INSERT INTO task (project, repo, key, title, state, size, size_by, target_branch, base_commit, spec_dir, docs_json, estimate_json,
          settings_json, created_at, updated_at)
        VALUES ('PROJ', 'repo', $key, $title, 'implementing', 'large', 'claude', 'main', $base, $dir, $docs, $estimate, $settings, 1, 1)
        RETURNING id`,
      )
      .get({
        key: KEY,
        title: TITLE,
        base,
        dir: `specs/${KEY}/`,
        docs: JSON.stringify(docs),
        estimate: JSON.stringify(plan.estimate),
        settings: JSON.stringify(taskSettings),
      }) as { id: number }
  ).id;
  const rows = specParts({ key: KEY, title: TITLE, target_branch: "main", spec_dir: `specs/${KEY}/` }, SPEC.parts, "feature/", "large");
  const ids = new Map<number, number>();
  for (const p of rows)
    ids.set(
      p.n as number,
      (
        db
          .query(
            `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, keys_json, start_mode, after_part, spec_dir,
              created_at, updated_at)
            VALUES ($task, $ord, $kind, $title, $branch, $base, 'planned', '[]', $start, $after, $dir, 1, 1) RETURNING id`,
          )
          .get({
            task,
            ord: p.n,
            kind: p.kind,
            title: p.title,
            branch: p.branch,
            base: p.base,
            start: p.start,
            after: p.after === null ? null : (ids.get(Number(p.after)) as number),
            dir: p.specDir,
          }) as { id: number }
      ).id,
    );
  const [pS, p1] = [ids.get(0), ids.get(1)] as [number, number];
  const t = () => taskRow(db, task) as TaskRow;
  const part = (id: number) =>
    db.query("SELECT * FROM task_part WHERE id = $id").get({ id }) as {
      state: string;
      base_branch: string;
      base_commit: string | null;
      head: string | null;
      pushed: string | null;
      pr: number | null;
      remote_pr: number | null;
    };
  const wt = (ord: number, branch: string, from: string) =>
    openWorktree({ dataDir, db, project: "PROJ", repo: "repo", task, ord, branch, base: from });
  const built = (id: number, head: string, commit: string) =>
    db.query("UPDATE task_part SET head = $head, base_commit = $commit, state = 'self_reviewed' WHERE id = $id").run({ id, head, commit });
  const open = async (id: number) => {
    const res = await prs.open(db, task, id, { version: t().version, reviewers: [] });
    if (res.status !== 200) throw new Error(`The PR of part ${id} did not open: ${JSON.stringify(res)}`);
  };
  // The spec part commits the plan files. Part 1 adds src/a.txt on top of the spec head.
  const ws = await wt(0, SPEC_BRANCH, base);
  await write(ws, Object.fromEntries(LEVEL_FILES.large.map((f) => [f, `${f}\n`])));
  const specHead = (await commitStep(ws, `${PLAN}: Add the plan`, WHO, LEVEL_FILES.large)) as string;
  built(pS, specHead, base);
  await open(pS);
  const w1 = await wt(1, B1, specHead);
  await write(w1, { "src/a.txt": "a\n" });
  const oneHead = (await commitStep(w1, `${KEY} (part 1 of 3): Add a`, WHO, ["src/a.txt"])) as string;
  built(p1, oneHead, specHead);
  await open(p1);
  const cache = cachePath(longPath(dataDir), { project: "PROJ", repo: "repo", id: task });
  const cacheGit = async (args: string[]) => (await git([`--git-dir=${cache}`, ...args], { env: gitSetup(longPath(dataDir)).env })).trim();
  const dto = () => taskDto(db, t());
  const flow = () =>
    (
      db.query("SELECT kind, item, state FROM task_step WHERE task = $id ORDER BY id").all({ id: task }) as {
        kind: string;
        item: string;
        state: string;
      }[]
    )
      .filter((s) => !["push", "pr", "retarget"].includes(s.kind))
      .map((s) => `${s.kind}:${s.item ?? "-"}:${s.state}`);
  const v = () => ({ version: t().version });
  const prOf = (id: number) => w.prs.get(part(id).remote_pr as number);
  const lowerOfPart = (id: number) => dto().parts.find((p) => p.id === id)?.lower ?? null;
  const merged = (how: "part" | "pr") => {
    if (how === "pr") db.query("UPDATE pull_request SET state = 'MERGED' WHERE id = $id").run({ id: part(pS).pr });
    else {
      const res = advancePart(db, { task, version: t().version, part: pS }, { type: "MERGED" });
      if (res.status !== 200) throw new Error(res.error);
    }
  };
  const mergeSpec = async (m: { squash: boolean }) => {
    const res = await forgeMerge(r, { target: "main", source: SPEC_BRANCH, ...m });
    w.merge(part(pS).remote_pr as number, { activity: res.commit, parents: res.parents });
    return res;
  };
  return { r, db, w, loop, prs, task, pS, p1, specHead, oneHead, part, flow, v, prOf, lowerOfPart, merged, mergeSpec, cacheGit };
}

// AC-SA10: no push argv has a force flag or a "+" refspec, and each push after the first push of a branch leases the commit of the push
// before it.
function noForce(pushes: string[][], before: Map<string, string>) {
  const last = new Map(before);
  for (const a of pushes) {
    expect(a.filter((x) => x === "--force" || x === "-f" || x.startsWith("--force-if-includes") || x === "--mirror")).toEqual([]);
    const refspec = a.at(-1) as string;
    expect(refspec.startsWith("+")).toBe(false);
    const [commit, ref] = refspec.split(":") as [string, string];
    const branch = ref.replace(/^refs\/heads\//, "");
    expect(a).toContain(`--force-with-lease=refs/heads/${branch}:${last.get(branch) ?? ""}`);
    last.set(branch, commit);
  }
}

describe("merges of the spec PR (spec-pr-path.md section 4.6)", () => {
  test(
    "test 7, AC-SP9: a merge commit of the spec PR gives one PUT of part 1 to main and no git merge",
    async () => {
      const s = await specStacked();
      expect(s.prOf(s.p1)?.toRef.id).toBe(`refs/heads/${SPEC_BRANCH}`);
      await s.mergeSpec({ squash: false });
      s.merged("pr");
      await s.loop.checkBases(s.db, s.task);
      expect(s.lowerOfPart(s.p1)).toEqual({ key: PLAN, how: "merge" });
      const writes = s.w.writes.length;
      const calls = spySpawn();
      expect((await s.prs.move(s.db, s.task, s.p1, s.v())).status).toBe(202);
      expect(s.w.writes.slice(writes).map((x) => [x.method, x.body.toRef?.id])).toEqual([["PUT", "refs/heads/main"]]);
      expect(calls.filter((a) => a[0] === "git" && (a.includes("merge") || a.includes("push") || a.includes("rebase")))).toEqual([]);
      expect([s.part(s.p1).base_branch, s.part(s.p1).base_commit]).toEqual(["main", s.specHead]);
    },
    SLOW,
  );

  test(
    "test 7, AC-SP9: a squash of the spec PR gives the three merges; no push after the first push has a force flag or a + refspec",
    async () => {
      const s = await specStacked();
      const d1 = await remoteCommit(s.r, "main", { "dev1.txt": "d1\n" }, "Develop one");
      const sq = await s.mergeSpec({ squash: true });
      const m1 = await remoteCommit(s.r, "main", { "dev2.txt": "d2\n" }, "Develop two");
      s.merged("part");
      await s.loop.checkBases(s.db, s.task);
      expect(s.lowerOfPart(s.p1)).toEqual({ key: PLAN, how: "squash" });
      const calls = spySpawn();
      expect((await s.loop.update(s.db, s.task, s.p1, s.v())).status).toBe(202);
      await s.loop.idle(s.task);
      expect(s.flow()).toEqual(["update:U1:ok", "check:U1:ok"]);
      const merges = calls.filter((a) => a[0] === "git" && a.includes("merge") && a.includes("--no-ff"));
      expect(merges.map((a) => [a.includes("ours"), a.at(-1)])).toEqual([
        [false, d1],
        [true, sq.commit],
        [false, m1],
      ]);
      const head = s.part(s.p1).head as string;
      expect((await s.cacheGit(["diff", "--name-only", `${m1}...${head}`])).split("\n")).toEqual(["src/a.txt"]);
      expect((await s.prs.move(s.db, s.task, s.p1, { ...s.v(), push: true })).status).toBe(202);
      expect(s.prOf(s.p1)?.toRef.id).toBe("refs/heads/main");
      expect([s.part(s.p1).base_branch, s.part(s.p1).pushed]).toEqual(["main", head]);
      const pushes = calls.filter((a) => a[0] === "git" && a[1]?.startsWith("--git-dir=") && a[2] === "push");
      noForce(pushes, new Map([[B1, s.oneHead]]));
    },
    SLOW,
  );
});
