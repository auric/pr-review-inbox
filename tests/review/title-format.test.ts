// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The PR title format of a repository: PUT /api/repos/:project/:repo/title-format, the format in GET /api/instructions, the detection from
// stored PR titles, and the task PR title that the server builds with it. The fake CLI only. No test reaches a forge.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/server/app";
import { writeConfig } from "../../src/server/config";
import { createLive } from "../../src/server/live";
import { saveTitleFormat, titleFormatOf } from "../../src/server/review/instructions";
import { createReviewJobs } from "../../src/server/review/jobs";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import type { Plan } from "../../src/server/tasks/plan";
import { ownParts, prText, type TextParts } from "../../src/server/tasks/pr";
import type { InstructionRepoDto } from "../../src/shared/dto";
import { MAX_PR_TITLE } from "../../src/shared/review";
import { FAKE_TOKEN, FAKE_USER, startFakeBitbucket } from "../support/fake-bitbucket";
import { fakeRunner, stubListTools } from "../support/review-fixture";

for (const m of ["review/fix-routes", "review/instructions", "tasks/pr"])
  console.log(`title-format.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
const PORT = 7317;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const SESSION = "s".repeat(64);
const HEADERS = { host: `127.0.0.1:${PORT}`, origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" };
const K = { project: "PROJ", repo: "app" };

const dirs: string[] = [];
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

async function setup() {
  const root = mkdtempSync(join(tmpdir(), "rl-titlefmt-"));
  dirs.push(root);
  const fake = startFakeBitbucket();
  const dir = join(root, "data");
  writeConfig(dir, { baseUrl: fake.url, userSlug: FAKE_USER, notifications: false });
  const secrets = createSecrets(null);
  await secrets.set(FAKE_TOKEN);
  const settings = createSettings({ dir, secrets });
  const live = createLive();
  const review = createReviewJobs({ settings, live, dataDir: dir, runnerCommand: fakeRunner(root).command, listTools: stubListTools });
  const db = review.open() as Database;
  const app = createApp({ port: PORT, token: SESSION, live, settings, review });
  cleanup.unshift(async () => {
    await review.stop();
    fake.stop();
    db.close();
  });
  let n = 0;
  const pr = (title: string) =>
    (
      db
        .query(
          `INSERT INTO pull_request (project, repo, pr_id, title, description, author_slug, author_name, my_role, state, updated_date,
            on_dashboard, followed) VALUES ('PROJ', 'app', $n, $title, '', 'asmith', 'Alex Smith', 'REVIEWER', 'OPEN', 1000, 1, 1) RETURNING id`,
        )
        .get({ n: ++n, title }) as { id: number }
    ).id;
  const json = async <T>(path: string, body?: unknown) => {
    const res = await app.request(`${ORIGIN}${path}`, {
      method: body === undefined ? "GET" : "PUT",
      headers: HEADERS,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as T };
  };
  return { db, pr, json };
}

const plan = { parts: [{ n: 1, goal: "The export works.", acceptance: [], tests: [], tasks: [] }] } as unknown as Plan;
const task = { key: "ABC-42", title: "Add the export", spec_dir: "specs/ABC-42/" };

describe("the PR title format of a repository", () => {
  test("the route checks the format, stores it, and GET /api/instructions shows it with the detected form", async () => {
    const s = await setup();
    s.pr("Bump the version");
    const url = "/api/repos/PROJ/app/title-format";
    for (const format of ["{title}", "[{key}]", "{key} {title} {title}", `{key} {title}${"x".repeat(100)}`])
      expect((await s.json(url, { format })).status).toBe(400);
    expect((await s.json("/api/repos/PROJ/none/title-format", { format: "" })).status).toBe(404);
    expect(await s.json(url, { format: " [{key}] {title} " })).toEqual({ status: 200, body: { format: "[{key}] {title}" } });
    const row = (await s.json<InstructionRepoDto[]>("/api/instructions")).body.find((r) => r.repo === "app");
    expect(row).toMatchObject({ titleFormat: "[{key}] {title}", titleDetected: "{key}: {title}" });
    expect(titleFormatOf(s.db, K)).toBe("[{key}] {title}");
    // An instructions save keeps the format.
    expect((await s.json("/api/repos/PROJ/app/instructions", { target: false, local: [], extra: "x" })).status).toBe(200);
    expect(titleFormatOf(s.db, K)).toBe("[{key}] {title}");
    expect((await s.json(url, { format: "" })).body).toEqual({ format: "" });
  });

  test("an empty format takes the form of recent PR titles; the app's own task PRs do not count", async () => {
    const s = await setup();
    expect(titleFormatOf(s.db, K)).toBe("{key}: {title}");
    for (const t of ["[ABC-1] One", "[ABC-2] Two", "[ABC-3] Three", "Fix the build"]) s.pr(t);
    expect(titleFormatOf(s.db, K)).toBe("[{key}] {title}");
    // Four app PRs in the old form would outvote the three, so they must not count.
    const own = ["ABC-5: Five", "ABC-6: Six", "ABC-7: Seven", "ABC-8: Eight"].map(s.pr);
    expect(titleFormatOf(s.db, K)).toBe("{key}: {title}");
    s.db.exec(
      `INSERT INTO task (id, project, repo, key, title, state, size, target_branch, spec_dir, created_at, updated_at)
        VALUES (900, 'PROJ', 'app', 'ABC-5', 'T', 'implementing', 'medium', 'main', 'specs/ABC-5/', 0, 0)`,
    );
    for (const [i, id] of own.entries())
      s.db
        .query(
          `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, pr, created_at, updated_at)
            VALUES (900, $ord, 'part', 'T', $branch, 'main', 'pr_open', $pr, 0, 0)`,
        )
        .run({ ord: i + 1, branch: `task/ABC-5-${i}`, pr: id });
    expect(titleFormatOf(s.db, K)).toBe("[{key}] {title}");
    // A set format wins over the detection.
    saveTitleFormat(s.db, K, "{key} - {title}");
    expect(titleFormatOf(s.db, K)).toBe("{key} - {title}");
  });

  test("the server builds the task PR title in the format and strips a key copy of Claude", () => {
    expect(prText(task, plan, false, "brief").title).toBe("ABC-42: Add the export");
    expect(prText(task, plan, false, "brief", "[{key}] {title}").title).toBe("[ABC-42] Add the export");
    const parts: TextParts = { prefix: "ABC-42", head: "[ABC-42] {title}", name: "Add the export", body: "", tail: "" };
    for (const title of ["[ABC-42] Add a CSV export", "ABC-42: Add a CSV export", "ABC-42 - Add a CSV export", "ABC-42 Add a CSV export"])
      expect(ownParts(parts, ["ABC-42"], { title }).name).toBe("Add a CSV export");
    const long = ownParts(parts, [], { title: "x".repeat(400) }).name;
    expect(`[ABC-42] ${long}`).toHaveLength(MAX_PR_TITLE);
  });
});
