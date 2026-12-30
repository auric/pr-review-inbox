// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/get-commits.md section 5 (GC3, AC-PRG113, AC-PRG114): "Get their commits" in the browser. The PR of a small task is
// open and has a new commit of the task. A colleague pushes to the task branch, so the server refuses the push and the button shows without a
// reload. One click gets the commits, and the push then works. A second push of the colleague breaks the test, and "Leave their commits out"
// brings the offer back. Runs against serve.ts only.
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
  taskBase,
  taskRemote,
} from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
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
  testing: { commands: [{ name: "test", kind: "test", argv: ["bun", "test"] }], services: [], notes: "" },
  flag: null,
  questions: [],
  coverage: NO_COVERAGE,
};
const README_TEST = `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
test("the README title says that the app works", () => expect(readFileSync("README.md", "utf8")).toContain("works"));
`;
const ASK = "Say in the title that it works well.";
const WELL = { writes: [{ path: "repo/README.md", text: "# Sample works well\n" }] };
const CLAUDE = {
  stream: "task",
  spec: SPEC,
  review: { summary: "A small change.", risks: [], questions: [], coverage: NO_COVERAGE, findings: [] },
  seq: {
    "implement:build": [
      {
        writes: [
          { path: "repo/tests/readme.test.ts", text: README_TEST },
          { path: "repo/README.md", text: "# Sample works\n" },
        ],
        ticks: { path: "*", ids: ["*"] },
      },
    ],
    "implement:instruct": [WELL],
  },
} satisfies ClaudeScenario;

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
const more = async (page: Page, item: string) => {
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: item }).click();
};
test("a refused push shows the commits of a colleague; one click gets them, and the undo leaves them out", async ({ page }) => {
  await control("claude", CLAUDE);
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

  // 1. Build with the form of the Tasks view, the recommended answers, and the plan on the release base with the "task/" prefix.
  await buildTask(page, "PROJ1/sample-repo-2");
  await expect(status(page)).toHaveText(/^\S+ has 2 questions before it writes the plan\.$/, { timeout: 60_000 });
  await page.getByRole("form", { name: "Questions" }).getByRole("button", { name: "Send answers" }).click();
  await expect(status(page)).toHaveText("The plan is ready: small, 1 PR, about 5 changed lines.", { timeout: 60_000 });
  await page.locator("label", { has: page.getByRole("radio", { name: "Other…", exact: true }) }).click();
  await page.getByLabel("Prefix", { exact: true }).fill("task/");
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();
  await expect(status(page)).toHaveText(/^Your change is ready(: [^.]+)?\.$/, { timeout: 180_000 });
  await primary(page).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Push and open PR" }).click();
  await expect(dialog).toBeHidden();
  await expect(primary(page)).toHaveText("Go to the PR");
  const branch = Object.keys((await taskRemote()).heads).find((b) => b.startsWith("task/ABC-42-")) as string;

  // The task gets a commit of its own, and then the colleague pushes.
  const box = page.getByRole("form", { name: /^Tell \S+$/ });
  await box.getByRole("textbox").fill(ASK);
  await box.getByRole("textbox").press("Control+Enter");
  await expect(primary(page)).toHaveText(`Push to ${branch}`, { timeout: 180_000 });
  const hand = await taskBase({ move: { branch, files: { "notes.md": "By hand.\n" } } });

  // The refusal alone brings the button. The page did not reload.
  await page.evaluate(() => document.body.setAttribute("data-same-page", ""));
  await primary(page).click();
  const one = `${branch} has 1 commit on the server that this task does not have.`;
  await expect(status(page)).toHaveText(one, { timeout: 60_000 });
  await expect(page.locator("body[data-same-page]")).toHaveCount(1);
  expect((await taskRemote()).heads[branch]).toBe(hand as string);
  await expect(primary(page)).toHaveCount(1);
  await expect(primary(page)).toHaveText("Get their commits");
  const list = page.getByRole("list", { name: "Commits on the server" });
  await expect(list.getByRole("listitem")).toHaveText(["e2e: Change notes.md"]);

  // One click with the keyboard starts it, with no dialog. The Log and Stop show while it works.
  await primary(page).press("Enter");
  await expect(primary(page)).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  await expect(list).toHaveCount(0);
  await page.getByRole("button", { name: "More actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Stop" })).toBeVisible();
  await expect(page.locator("[role='menu']:focus-within")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(primary(page)).toHaveText(`Push to ${branch}`, { timeout: 180_000 });
  await page.getByRole("tab", { name: "Log" }).click();
  await expect(page.getByText(`Got the new commits of ${branch}.`)).toBeVisible();
  // The action pushes nothing. The next push works.
  expect((await taskRemote()).heads[branch]).toBe(hand as string);
  await primary(page).click();
  await expect(primary(page)).toHaveText("Go to the PR", { timeout: 60_000 });
  const pushed = (await taskRemote()).heads[branch];
  expect(pushed).not.toBe(hand);

  // The next push of the colleague breaks the test. The task has nothing to push, so the user finds the commits with the base check.
  await taskBase({ move: { branch, files: { "README.md": "# Broken\n" } } });
  const id = new URL(page.url()).pathname.split("/").pop();
  expect((await api(page, "POST", `/api/tasks/${id}/base-check`)).status).toBe(200);
  await expect(status(page)).toHaveText(`Waiting for the review of your PR. ${one}`, { timeout: 60_000 });
  await expect(primary(page)).toHaveText("Get their commits");
  await primary(page).click();
  await expect(status(page)).toHaveText(`Needs you: the tests fail with the new commits of ${branch}.`, { timeout: 180_000 });
  await more(page, "Leave their commits out");
  await expect(status(page)).toHaveText(`Waiting for the review of your PR. ${one}`, { timeout: 60_000 });
  await expect(page.getByText(`The new commits of ${branch} are out of the task again.`)).toBeVisible();
});
