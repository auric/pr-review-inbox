// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/task-builder-v2.md sections 7.3 and 11.3 (TB-5a): the decisions of Claude in the browser. The build run decides a detail
// itself and goes on. The Task view lists it with its reason, and nothing waits for the user. Change sends one Tell Claude run with the
// new answer. Runs against serve.ts only: the fake Bitbucket, the fake Jira, the fake CLI, and a local git remote.
// tests/tasks/asks.test.ts covers the server.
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
  runStdin,
} from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
const REPO = "PROJ1/sample-repo-2";
const NO_COVERAGE = { read: [], skipped: [], unavailable: [], notChecked: [] };
const LEVEL = "Which log level does the README test use?";
const DEFAULT = "The title keeps its old case.";
const DEFAULT_WHY = "The task names only the new word.";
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
        implement: {
          ...RESULT,
          asks: [
            {
              decision: LEVEL,
              why: "The task does not say.",
              options: [
                { label: "info", effect: "Logs each call." },
                { label: "debug", effect: "Logs only in debug mode." },
              ],
              recommended: 0,
              blocking: false,
            },
          ],
          assumptions: [{ text: DEFAULT, why: DEFAULT_WHY, instead: "Write the title in capitals." }],
        },
      },
    ],
    "implement:instruct": [{ implement: { ...RESULT, summary: "The title stays as it is. No file changed." } }],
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
const list = (page: Page) => page.locator("section[aria-labelledby='task-assumptions']");
const item = (page: Page, text: string) => list(page).getByRole("listitem").filter({ hasText: text });

test("Decisions Claude made: the build goes on, nothing waits, and Change sends one Tell Claude run", async ({ page }) => {
  test.setTimeout(600_000);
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

  // 1. The build decides two details itself. It does not wait, and the Task view lists both.
  await buildTask(page, REPO);
  await expect(status(page)).toHaveText(/^\S+ has 2 questions before it writes the plan\.$/, { timeout: 60_000 });
  await page.getByRole("form", { name: "Questions" }).getByRole("button", { name: "Send answers" }).click();
  await expect(status(page)).toHaveText("The plan is ready: small, 1 PR, about 5 changed lines.", { timeout: 60_000 });
  const bugfix = page.getByRole("radio", { name: "bugfix/", exact: true });
  await page.locator("label", { has: bugfix }).click();
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();
  await expect(status(page)).toHaveText(/^Your change is ready(: [^.]+)?\.$/, { timeout: 240_000 });
  await expect(list(page).getByRole("heading")).toHaveText("Decisions Claude made");
  await expect(list(page)).toContainText("Claude chose these to keep going. Nothing waits for you. Change one if you disagree.");
  await expect(item(page, LEVEL)).toContainText("Claude took: info. Logs each call.");
  await expect(item(page, LEVEL)).toContainText("Why: The task does not say.");
  await expect(item(page, DEFAULT)).toContainText(`Why: ${DEFAULT_WHY}`);
  await expect(item(page, DEFAULT)).toContainText("Instead: Write the title in capitals.");
  // 2. No decision asks for a confirm. Each one has Change only.
  await expect(list(page).getByRole("button")).toHaveText(["Change", "Change"]);

  // 3. Change needs another option or a note, then sends one Tell Claude run.
  await item(page, DEFAULT)
    .getByRole("button", { name: `Change "${DEFAULT}"` })
    .click();
  const form = item(page, DEFAULT).getByRole("group", { name: `Change: ${DEFAULT}` });
  await expect(form.getByRole("radio", { name: "Instead" })).toBeChecked();
  await form.getByLabel("Add a note (optional)").fill("Only the first word.");
  await form.getByRole("button", { name: "Send to Claude" }).click();
  await expect(item(page, DEFAULT)).toContainText("Changed");
  await expect(item(page, DEFAULT)).toContainText("Your change: Instead. Write the title in capitals. Only the first word.");
  await expect(item(page, LEVEL).getByRole("button", { name: `Change "${LEVEL}"` })).toBeEnabled();
  await expect
    .poll(async () => (await runStdin()) ?? "", { timeout: 120_000 })
    .toContain(`The user changed your decision: ${DEFAULT}\nThe user picked: Instead. Write the title in capitals.`);
  await expect(status(page)).toHaveText(/^Your change is ready(: [^.]+)?\.$/, { timeout: 120_000 });
});
