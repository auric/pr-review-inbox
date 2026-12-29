// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The PR grant in the browser (docs/plans/review-v2/spec.md section 6.38, pr-grant.md). The tick at the plan approval opens the PR without
// a click, and without the tick the PR waits for the click. A commit of another person on the branch hands the PR back to the user. The stop works while the app writes the PR text. Runs against serve.ts only:
// the fake Bitbucket, the fake Jira, the fake CLI, and a local git remote. tests/tasks/grant-*.test.ts cover the server.
import { execFileSync } from "node:child_process";
import { test as base, expect, type Page } from "@playwright/test";
import {
  APP_PORT,
  buildTask,
  type ClaudeScenario,
  control,
  E2E_JIRA_TOKEN,
  E2E_TOKEN,
  FAKE_URL,
  JIRA_URL,
  makeClone,
  openApp,
  taskPrefix,
  taskRemote,
} from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
const REPO = "PROJ1/sample-repo-2";
const NO_COVERAGE = { read: [], skipped: [], unavailable: [], notChecked: [] };
const SPEC = {
  title: "Name the app state in the README",
  size: "small",
  estimate: { parts: 1, lines: 5, files: 2, modules: ["docs"], db: false, api: false, unknowns: [] },
  map: [{ path: "README.md", line: 1, symbol: "", kind: "change", what: "The title line." }],
  change: "Add the word works to the title line of the README.",
  design: null,
  spec: null,
  parts: [
    {
      n: 1,
      kind: "part",
      title: "README title",
      goal: "The README title says that the app works.",
      lines: 5,
      acceptance: [{ id: "A1", text: "The README title contains works." }],
      tests: [{ test: "tests/readme.test.ts", proves: ["A1"] }],
      tasks: [
        {
          id: "T1",
          title: "Change the README title",
          files: ["README.md"],
          run: ["tests/readme.test.ts"],
          done: "The README test passes.",
        },
      ],
    },
  ],
  external: [],
  testing: { commands: [{ name: "test", kind: "test", argv: ["bun", "test"] }], services: [], notes: "", allow: [] },
  flag: null,
  questions: [],
  coverage: NO_COVERAGE,
};
const README_TEST = `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
test("the README title says that the app works", () => expect(readFileSync("README.md", "utf8")).toContain("works"));
`;
const RESULT = { summary: "Done.", done: true, tests: [], question: null, specChange: "", notes: [], coverage: NO_COVERAGE };
const claude = (o: { hold?: true; findings?: unknown[] } = {}) =>
  ({
    stream: "task",
    spec: SPEC,
    review: { summary: "A small change.", risks: [], questions: [], coverage: NO_COVERAGE, findings: o.findings ?? [] },
    ...(o.hold && { bySchema: { describe: { hang: true } } }),
    seq: {
      "implement:build": [
        {
          writes: [
            { path: "repo/tests/readme.test.ts", text: README_TEST },
            { path: "repo/README.md", text: "# Sample works\n" },
          ],
          ticks: { path: "*", ids: ["*"] },
          implement: { ...RESULT, asks: [], assumptions: [] },
        },
      ],
    },
  }) satisfies ClaudeScenario;

const test = base.extend<{ seen: { urls: string[]; logs: string[] } }>({
  seen: [
    async ({ context }, use) => {
      const seen = { urls: [] as string[], logs: [] as string[] };
      context.on("request", (r) => seen.urls.push(r.url()));
      context.on("console", (m) => seen.logs.push(m.text()));
      context.on("weberror", (e) => seen.logs.push(e.error().message));
      await control("reset");
      await use(seen);
      expect(seen.urls.filter((u) => !u.startsWith(`${APP}/`))).toEqual([]);
      expect(seen.logs.filter((l) => l.includes(E2E_TOKEN) || l.includes(E2E_JIRA_TOKEN))).toEqual([]);
    },
    { auto: true },
  ],
});

async function api(page: Page, method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
  return page.evaluate(
    async ({ method, path, body }) => {
      const headers = {
        "X-RL-Session": document.querySelector<HTMLMetaElement>('meta[name="rl-session"]')?.content ?? "",
        "Content-Type": "application/json",
      };
      const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, json: await res.json().catch(() => null) };
    },
    { method, path, body },
  );
}

const status = (page: Page) => page.locator("#task-status");
const primary = (page: Page) => page.locator("[data-primary]");
const tick = (page: Page) => page.getByRole("checkbox", { name: "Open the PRs when they are ready" });
const stop = (page: Page) => page.getByRole("button", { name: "Stop opening PRs by itself" });

async function toPlan(page: Page, scenario: ClaudeScenario): Promise<void> {
  await control("claude", scenario);
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await control("state", { task: true });
  expect((await api(page, "PUT", "/api/settings/jira", { baseUrl: JIRA_URL, token: E2E_JIRA_TOKEN })).status).toBe(200);
  const prs = (await api(page, "GET", "/api/prs")).json as { id: number; prId: number }[];
  const prA = prs.find((p) => p.prId === 1001)?.id as number;
  expect((await api(page, "PUT", `/api/prs/${prA}/clone`, { path: await makeClone(1001) })).status).toBe(200);
  await page.reload();
  await buildTask(page, REPO);
  await expect(status(page)).toHaveText(/^\S+ has 2 questions before it writes the plan\.$/, { timeout: 60_000 });
  await page.getByRole("form", { name: "Questions" }).getByRole("button", { name: "Send answers" }).click();
  await expect(status(page)).toHaveText("The plan is ready: small, 1 PR, about 5 changed lines.", { timeout: 60_000 });
  await taskPrefix(page);
}

// The tick is off each time. The plan request carries it.
async function approve(page: Page, on = true): Promise<void> {
  await expect(tick(page)).not.toBeChecked();
  await expect(page.locator("[data-plan-grant]")).toContainText("A PR can go out with a text that you did not read.");
  if (on) await tick(page).check();
  const sent = page.waitForRequest((r) => r.method() === "POST" && /\/api\/tasks\/\d+\/plan$/.test(r.url()));
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();
  expect((await sent).postDataJSON()).toMatchObject({ autoOpen: on });
}

test("without the tick, no PR opens and the button waits for the click", async ({ page }) => {
  test.setTimeout(420_000);
  await toPlan(page, claude());
  const branch = ((await page.locator("#task-branch").textContent()) ?? "").trim();
  await approve(page, false);
  await expect(primary(page)).toHaveText("Push and open the PR…", { timeout: 240_000 });
  await expect(page.locator("[data-task-grant]")).toHaveCount(0);
  // A later look of the app opens nothing either.
  await page.waitForTimeout(5000);
  await page.reload();
  await expect(primary(page)).toHaveText("Push and open the PR…");
  const remote = await taskRemote();
  expect([remote.creates, remote.updates[branch]]).toEqual([[], undefined]);
});

test("the tick opens the PR without a click", async ({ page }) => {
  test.setTimeout(420_000);
  const minor = {
    path: "README.md",
    side: "new",
    line: 1,
    lineEnd: null,
    anchorText: "# Sample works",
    severity: "minor",
    category: "Maintainability",
    body: "Say what works.",
    evidence: "README.md:1 has only the title.",
    evidenceStatus: "code",
    confidence: "high",
    agent: null,
    trigger: "A reader of the file learns only the title.",
  };
  await toPlan(page, claude({ findings: [minor] }));
  await approve(page);
  await expect(page.locator("[data-task-grant]")).toContainText("The app opens the PR by itself when your change is ready.");
  await expect(status(page)).toHaveText("Waiting for the review of your PR.", { timeout: 240_000 });
  expect((await taskRemote()).creates).toHaveLength(1);
  // Nothing is left to open, so the stop is gone.
  await expect(stop(page)).toHaveCount(0);
  // AC-PRG122: the link opens the PR in My PRs, and the visit ends the line.
  const opened = page.locator("[data-app-opened]");
  await expect(opened).toContainText("The app opened this PR. Read its text:");
  const task = page.url();
  await opened.getByRole("link").click();
  await expect(page).not.toHaveURL(task);
  await expect(page.getByRole("heading", { level: 2 }).first()).toBeVisible();
  await page.goto(task);
  await expect(status(page)).toHaveText("Waiting for the review of your PR. Nothing to do.");
  await expect(opened).toHaveCount(0);
  // AC-PRG295 and AC-PRG296: the minor point stays to read beside the open PR.
  const fold = page.locator("[data-left-points]");
  await fold.getByText(/^1 point of \S+'s own review$/).click();
  await expect(fold.getByRole("list", { name: "Points of the own review" })).toContainText("README.md:1");
  await expect(fold.getByText("Say what works.")).toBeVisible();
  await expect(fold.getByText(/To fix it, tell \S+\.$/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Fix the point" })).toHaveCount(0);
});

test("another commit on the branch: the reason, the normal button, no PR, and no second try", async ({ page }) => {
  test.setTimeout(420_000);
  await toPlan(page, claude());
  const branch = ((await page.locator("#task-branch").textContent()) ?? "").trim();
  await approve(page);
  // The build runs now, so the plan approval did not see this branch.
  const clone = await makeClone(1001);
  execFileSync("git", ["push", "origin", `HEAD:refs/heads/${branch}`], { cwd: clone, stdio: "ignore" });
  await expect(page.getByText(/^The app could not open this PR: ./)).toBeVisible({ timeout: 240_000 });
  await expect(primary(page)).toHaveText("Push and open the PR…");
  await expect(stop(page)).toHaveCount(0);
  const remote = await taskRemote();
  expect([remote.creates, remote.updates[branch]?.length]).toEqual([[], 1]);
});

test("the stop works while the app writes the PR text, and the button comes back", async ({ page }) => {
  test.setTimeout(420_000);
  await toPlan(page, claude({ hold: true }));
  await approve(page);
  await expect(status(page)).toHaveText(/The app opens its PR by itself\.$/, { timeout: 240_000 });
  await expect(primary(page)).toHaveCount(0);
  await expect(page.locator("[data-task-grant]")).toHaveText("Stop opening PRs by itself");
  await stop(page).click();
  await expect(primary(page)).toHaveText("Push and open the PR…");
  await expect(stop(page)).toHaveCount(0);
  // AC-UX10: the focus moves to the new primary button.
  await expect(primary(page)).toBeFocused();
  expect((await taskRemote()).creates).toEqual([]);

  // What the page shows for a part that the own review holds (AC-PRG41, AC-PRG43, and AC-PRG44). grant-stops.test.ts covers the server.
  const text = "The own review has a possible blocker that it could not confirm. Look at it, or open the PR.";
  await page.route(/\/api\/tasks\/\d+(\/[a-z-]+)?$/, async (route) => {
    const res = await route.fetch();
    const t = await res.json().catch(() => null);
    if (!t?.parts?.[0]) return route.fulfill({ response: res });
    Object.assign(t.settings, { autoOpen: true });
    Object.assign(t.parts[0], {
      grantHold: text,
      grantProblems: ["The lock can stay after an error."],
      grantQuestions: ["Which limit is right?"],
      grantFolder: "/data/part-1/repo",
      points: [{ id: 1, severity: "minor", path: "README.md", line: 1, text: "An error between the two calls keeps the lock." }],
    });
    for (const r of t.prs) r.noReview = true;
    await route.fulfill({ response: res, json: t });
  });
  await page.reload();
  await expect(page.getByText(text, { exact: true })).toBeVisible();
  await expect(page.locator("[data-grant-folder]")).toContainText("/data/part-1/repo");
  await expect(page.getByRole("button", { name: "Copy the folder path" })).toBeVisible();
  const open = page.getByRole("list", { name: "What the own review left open" });
  await expect(open.getByRole("listitem")).toHaveText([/^Problem.*The lock can stay/, /^Question.*Which limit/]);
  await page.getByRole("button", { name: "Show the points of the own review" }).click();
  await expect(page.locator("#own-points")).toBeFocused();
  await primary(page).click();
  await expect(page.getByRole("dialog")).toContainText("No complete own review ran at this commit.");
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
