// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/add-repo.md section 2 in the UI: the build of a PROJ1/app task asks for PROJ1/client. A refused add keeps the
// sentence of the server at the form. "Add the repository" lets the next run change both, and one click opens both PRs. "Go on without it"
// finishes the task without it. A message on the open PR can ask too. Runs against serve.ts only: the fake Bitbucket, the fake Jira, the fake CLI, and temp git remotes.
import { test as base, expect, type Page } from "@playwright/test";
import {
  APP_PORT,
  type ClaudeScenario,
  control,
  E2E_JIRA_TOKEN,
  E2E_TOKEN,
  FAKE_URL,
  JIRA_ISSUE,
  JIRA_URL,
  openApp,
  taskRepos,
} from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
const NO_COVERAGE = { read: [], skipped: [], unavailable: [], notChecked: [] };
const MAIN = "PROJ1/app";
const ASKED = "PROJ1/client";
// serve.ts gives no repository GET for it, so the server refuses the add.
const GONE = "PROJ1/sample-repo-2";
const WHY = "The <b>client</b> of the app reads the value.";

const SPEC = {
  title: "Set the app value",
  size: "small",
  estimate: { parts: 1, lines: 6, files: 2, modules: ["src"], db: false, api: false, unknowns: [] },
  map: [{ path: "src/app.ts", line: 1, symbol: "app", kind: "change", what: "The app value." }],
  change: "Set the app value to 2.",
  design: null,
  spec: null,
  parts: [
    {
      n: 1,
      kind: "part",
      title: "App value",
      goal: "app.ts sets the value 2.",
      lines: 6,
      acceptance: [{ id: "A1", text: "app.ts sets the value 2." }],
      tests: [{ test: "tests/app.test.ts", proves: ["A1"] }],
      tasks: [{ id: "T1", title: "Set the app value", files: ["src/app.ts"], run: ["tests/app.test.ts"], done: "The app test passes." }],
    },
  ],
  testing: { commands: [{ name: "test", kind: "test", argv: ["bun", "test"] }], services: [], notes: "" },
  flag: null,
  questions: [],
  coverage: NO_COVERAGE,
};
const WRITES = [
  {
    path: "repo/tests/app.test.ts",
    text: `import { expect, test } from "bun:test";\nimport { app } from "../src/app";\ntest("app is 2", () => expect(app).toBe(2));\n`,
  },
  { path: "repo/src/app.ts", text: "export const app = 2;\n" },
];
const ASKS = {
  implement: {
    summary: "The change also needs the client.",
    done: false,
    tests: [],
    question: null,
    specChange: "",
    needsRepo: { repo: ASKED, why: WHY },
    notes: [],
    coverage: NO_COVERAGE,
  },
};

const test = base.extend<{ guard: undefined }>({
  guard: [
    async ({ context }, use) => {
      const urls: string[] = [];
      context.on("request", (r) => urls.push(r.url()));
      await control("reset");
      await use(undefined);
      // Only the local app gets requests.
      expect(urls.filter((u) => !u.startsWith(`${APP}/`))).toEqual([]);
    },
    { auto: true },
  ],
});

// A call to the app API with the session token of the page, as the page itself sends it.
async function api(page: Page, method: string, path: string, body: unknown): Promise<{ status: number; json: unknown }> {
  return page.evaluate(
    async ({ method, path, body }) => {
      const headers = {
        "X-RL-Session": document.querySelector<HTMLMetaElement>('meta[name="rl-session"]')?.content ?? "",
        "Content-Type": "application/json",
      };
      const res = await fetch(path, { method, headers, body: JSON.stringify(body) });
      return { status: res.status, json: await res.json().catch(() => null) };
    },
    { method, path, body },
  );
}

const status = (page: Page) => page.locator("#task-status");
const form = (page: Page) => page.getByRole("form", { name: /needs another repository$/ });

// Approves the plan of a small task of PROJ1/app. seq: the runs of the build and after it.
async function build(page: Page, seq: ClaudeScenario["seq"], spec = SPEC) {
  await control("claude", {
    stream: "task",
    spec,
    review: { summary: "A small change.", risks: [], questions: [], coverage: NO_COVERAGE, findings: [] },
    seq,
  });
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  expect((await api(page, "PUT", "/api/settings/jira", { baseUrl: JIRA_URL, token: E2E_JIRA_TOKEN })).status).toBe(200);
  await taskRepos({ clone: true, client: true });
  const created = await api(page, "POST", "/api/tasks", { project: "PROJ1", repo: "app", key: JIRA_ISSUE });
  expect(created.status).toBe(201);
  await openApp(page, `/tasks/${(created.json as { id: number }).id}`);
  await expect(status(page)).toHaveText(/ has 2 questions before it writes the plan\.$/, { timeout: 60_000 });
  await page.getByRole("form", { name: "Questions" }).getByRole("button", { name: "Send answers" }).click();
  await expect(status(page)).toHaveText(/^The plan is ready: small/, { timeout: 60_000 });
  await page.locator("[data-primary]").click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();
}
// The first run asks, and the second one does the rest.
const TICKS = { path: "*", ids: ["*"] };
async function toRequest(page: Page, second: Record<string, unknown>, spec = SPEC) {
  await build(page, { "implement:build": [ASKS, { ticks: TICKS, ...second }] }, spec);
  await asks(page);
}
const asks = (page: Page) =>
  expect(status(page)).toHaveText(new RegExp(`^Needs you: .+ needs another repository: ${ASKED}\\.$`), { timeout: 120_000 });

test("Add the repository: the filled form, a refused add, the add, and both PRs", async ({ page }) => {
  test.setTimeout(300_000);
  await toRequest(page, { writes: [...WRITES, { path: `repos/${ASKED}/client.txt`, text: "app = 2\n" }] });
  const f = form(page);
  // The reason is text, not HTML.
  await expect(f).toContainText(WHY);
  await expect(f.getByRole("combobox", { name: "Repository" })).toHaveValue(ASKED);
  await expect(f.getByRole("combobox", { name: `Base branch of ${ASKED}` })).not.toHaveValue("");
  await expect(f).toContainText(`No checks run in this repository, only in ${MAIN}.`);
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.setViewportSize({ width: 1280, height: 900 });

  // A refused add: the error stays after a look at another list, and an edit of the form clears it.
  const add = page.getByRole("button", { name: "Add the repository" });
  const pick = async (name: string) => {
    await f.getByRole("combobox", { name: "Repository" }).fill(name);
    await page.getByRole("option", { name }).click();
  };
  const refused = f.getByRole("alert").filter({ hasText: `Bitbucket has no repository ${GONE}, or your token cannot see it.` });
  await pick(GONE);
  await add.click();
  await expect(refused).toBeVisible();
  await page.getByRole("button", { name: /^Reviewing: / }).click();
  await expect(f).toBeHidden();
  await page.goBack();
  await expect(refused).toBeVisible();
  await expect(f.getByRole("combobox", { name: "Repository" })).toHaveValue(GONE);
  await pick(ASKED);
  await expect(refused).toHaveCount(0);

  await add.focus();
  await page.keyboard.press("Enter");
  await expect(f).toHaveCount(0, { timeout: 60_000 });
  await expect(status(page)).toHaveText(/^Your change in 2 repositories is ready/, { timeout: 180_000 });
  await page.getByRole("tab", { name: "Log" }).click();
  await expect(page.locator('[data-repo-ask="added"]')).toContainText(`asked for ${ASKED}. You added it.`);
  await page.getByRole("button", { name: "Push and open 2 PRs…" }).click();
  const dialog = page.getByRole("dialog");
  const row = (name: string) => dialog.locator(`[data-pr-row="${name}"]`);
  await expect(row(ASKED)).toContainText("No checks ran in this repository.");
  await expect(row(MAIN)).not.toContainText("No checks ran in this repository.");
  // Nothing goes to the server before the push.
  expect((await taskRepos()).creates).toEqual([]);
  for (const name of [ASKED, MAIN]) await expect(row(name).locator('[data-pr-text="done"]')).toBeVisible({ timeout: 60_000 });
  await dialog.getByRole("button", { name: "Push and open 2 PRs", exact: true }).click();
  await expect.poll(async () => (await taskRepos()).creates.length, { timeout: 60_000 }).toBe(2);
  await expect(status(page)).not.toHaveText(/ is ready/, { timeout: 60_000 });
});

test("Go on without it: one click, and the task ends with the main repository only", async ({ page }) => {
  test.setTimeout(300_000);
  await toRequest(page, { writes: WRITES });
  await page.getByRole("button", { name: "Go on without it" }).click();
  await expect(form(page)).toHaveCount(0);
  await expect(status(page)).toHaveText(/^Your change is ready/, { timeout: 180_000 });
  await page.getByRole("tab", { name: "Log" }).click();
  await expect(page.locator('[data-repo-ask="refused"]')).toContainText(`asked for ${ASKED}. You went on without it.`);
});

test("A message on the open PR asks: the form and the list in a ready task, the add, and the PR of the new repository", async ({
  page,
}) => {
  test.setTimeout(420_000);
  const client = { writes: [{ path: `repos/${ASKED}/client.txt`, text: "app = 2\n" }] };
  await build(page, { "implement:build": [{ writes: WRITES, ticks: TICKS }], "implement:instruct": [ASKS, client] });
  await expect(status(page)).toHaveText(/^Your change is ready/, { timeout: 180_000 });
  await page.locator("[data-primary]").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Push and open PR" }).click();
  await expect.poll(async () => (await taskRepos()).creates.length, { timeout: 60_000 }).toBe(1);
  await expect(dialog).toHaveCount(0, { timeout: 60_000 });

  const tell = page.getByRole("form", { name: /^Tell \S+$/ });
  await tell.getByRole("textbox", { name: /^Tell \S+$/ }).fill("Change the client too.");
  await tell.getByRole("button", { name: "Send" }).click();
  await asks(page);
  await expect(form(page).getByRole("combobox", { name: "Repository" })).toHaveValue(ASKED);
  await expect(page.getByText(/^Needs you: \S+ asks for another repository$/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Go on without it" })).toBeVisible();
  await page.getByRole("button", { name: "Add the repository" }).click();
  await expect(form(page)).toHaveCount(0, { timeout: 60_000 });
  await page.getByRole("button", { name: `Push and open the PR for ${ASKED}…` }).click({ timeout: 180_000 });
  await expect(dialog.locator(`[data-pr-row="${ASKED}"]`)).toContainText("No checks ran in this repository.");
  expect((await taskRepos()).creates).toHaveLength(1);
  await dialog.getByRole("button", { name: /^Push and open/ }).click();
  await expect.poll(async () => (await taskRepos()).creates.length, { timeout: 60_000 }).toBe(2);
});

// no-main-pr.md: the change is in the added repository only.
test("Only the added repository changed: one row, one PR, no branch in the main repository, and the merge ends the task", async ({
  page,
}) => {
  test.setTimeout(300_000);
  // The main repository has no test file, so `bun test` would fail there.
  const spec = { ...SPEC, testing: { ...SPEC.testing, commands: [{ name: "test", kind: "test", argv: ["bun", "--version"] }] } };
  await toRequest(page, { writes: [{ path: `repos/${ASKED}/client.txt`, text: "app = 2\n" }] }, spec);
  const before = (await taskRepos()).heads.app;
  await page.getByRole("button", { name: "Add the repository" }).click();
  await expect(status(page)).toHaveText(/^Your change is ready/, { timeout: 180_000 });
  await expect(page.getByText(`${MAIN} has no change, so it gets no PR.`)).toBeVisible();
  await page.getByRole("button", { name: `Push and open the PR for ${ASKED}…` }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("[data-pr-row]")).toHaveCount(1);
  await expect(dialog.locator(`[data-pr-row="${ASKED}"] [data-pr-text="done"]`)).toBeVisible({ timeout: 60_000 });
  await dialog.getByRole("button", { name: "Push and open 1 PR", exact: true }).click();
  await expect(dialog).toHaveCount(0, { timeout: 60_000 });
  await expect(status(page)).toHaveText(/^Waiting for /, { timeout: 60_000 });
  await expect(page.locator("[data-primary]")).toHaveText("Go to the PR");
  const list = page.getByRole("list", { name: "Pull requests of the task" });
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list).toContainText(ASKED);
  const after = await taskRepos();
  expect(after.creates).toHaveLength(1);
  expect(after.heads.app).toEqual(before);

  await control("task-pr-merge");
  await expect(status(page)).toHaveText("Done. All PRs merged.", { timeout: 60_000 });
});
