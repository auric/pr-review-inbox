// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/writing-subagents.md AW3a: the "Workflow" select of the Build form. WS-AC8: the form sends the pick, and the Task
// header shows it. WS-AC9: the run log nests the calls of a workflow agent under its Agent call. Runs against serve.ts only: the fake
// Bitbucket, the fake Jira, the fake CLI, and a local git remote.
import { test as base, expect, type Page } from "@playwright/test";
import {
  APP_PORT,
  control,
  E2E_JIRA_TOKEN,
  E2E_TOKEN,
  FAKE_URL,
  JIRA_ISSUE,
  JIRA_URL,
  makeClone,
  openApp,
  pickRepo,
  taskPrefix,
} from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
const REPO = "PROJ1/sample-repo-2";
const NO_COVERAGE = { read: [], skipped: [], unavailable: [], notChecked: [] };
const SPEC = {
  title: "Name the app state in the README",
  size: "small",
  estimate: { parts: 1, lines: 3, files: 2, modules: ["docs"], db: false, api: false, unknowns: [] },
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
      lines: 3,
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
const README = "# Sample works\n";

const test = base.extend<{ seen: { urls: string[]; logs: string[] } }>({
  seen: [
    async ({ context }, use) => {
      const seen = { urls: [] as string[], logs: [] as string[] };
      context.on("request", (r) => seen.urls.push(r.url()));
      context.on("console", (m) => seen.logs.push(m.text()));
      context.on("weberror", (e) => seen.logs.push(e.error().message));
      await control("reset");
      await use(seen);
      // Only the local app gets requests. Bitbucket and Jira get them from the server only.
      expect(seen.urls.filter((u) => !u.startsWith(`${APP}/`))).toEqual([]);
      expect(seen.logs.filter((l) => l.includes(E2E_TOKEN) || l.includes(E2E_JIRA_TOKEN))).toEqual([]);
    },
    { auto: true },
  ],
});

// A call to the app API with the session token of the page, as the page itself sends it.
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

test("the Build form pins Lead and agents, the header shows it, and the run log nests the agent calls under the Agent call", async ({
  page,
}) => {
  test.setTimeout(300_000);
  // Only rl-implementer writes the files. A run without the pinned agents gets no nested call, and its checks stay red.
  await control("claude", {
    stream: "task",
    spec: SPEC,
    review: { summary: "A small change.", risks: [], questions: [], coverage: NO_COVERAGE, findings: [] },
    seq: {
      "implement:build": [
        {
          agents: [
            {
              name: "rl-implementer",
              writes: [
                { path: "repo/tests/readme.test.ts", text: README_TEST },
                { path: "repo/README.md", text: README },
              ],
            },
          ],
          ticks: { path: "*", ids: ["*"] },
        },
      ],
    },
  });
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

  // WS-AC8: the select starts at App steps (R8). The pick changes the help and goes with the request.
  await page.getByRole("button", { name: /^Tasks: / }).click();
  await page.getByRole("button", { name: "Build a Jira task" }).click();
  const form = page.getByRole("form", { name: "Build a Jira task" });
  await form.getByLabel("Jira key").fill(JIRA_ISSUE);
  await pickRepo(form, REPO);
  const picker = form.getByLabel("Workflow");
  await expect(picker).toHaveValue("");
  await expect(picker.locator("option")).toHaveText(["App steps", "Lead and agents"]);
  await expect(picker).toHaveAccessibleDescription(/ builds, fixes, and follows your instructions itself\.$/);
  await picker.selectOption({ label: "Lead and agents" });
  await expect(picker).toHaveAccessibleDescription(/ with agents that write files and run commands\. Most agents use Opus/);
  await form.getByRole("button", { name: "Read the task" }).click();
  await form.getByRole("button", { name: "Build this task" }).click();
  await expect(page).toHaveURL(/\/tasks\/\d+$/);
  await page.locator("[data-task-setup] > summary").click();
  await expect(page.locator("header").getByText("Workflow: Lead and agents", { exact: true })).toBeVisible();
  const taskId = Number(new URL(page.url()).pathname.split("/").pop());
  expect(((await api(page, "GET", `/api/tasks/${taskId}`)).json as { workflow: unknown }).workflow).toBe("Lead and agents");

  // The questions, the plan, and the build with the agent.
  await expect(status(page)).toHaveText(/^\S+ has 2 questions before it writes the plan\.$/, { timeout: 60_000 });
  await page.getByRole("form", { name: "Questions" }).getByRole("button", { name: "Send answers" }).click();
  await expect(status(page)).toHaveText("The plan is ready: small, 1 PR, about 3 changed lines.", { timeout: 60_000 });
  await taskPrefix(page);
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();
  await expect(status(page)).toHaveText(/^Your change is ready(: [^.]+)?\.$/, { timeout: 180_000 });
  // The open fold keeps the workflow after the build.
  await expect(page.locator("header").getByText("Workflow: Lead and agents", { exact: true })).toBeVisible();

  // WS-AC9: the run log of the build run. The Agent row of rl-implementer is an app agent, and its two writes nest under it.
  await page.getByRole("tab", { name: "Log" }).click();
  await page.locator("[data-session] [data-task-item]").last().getByRole("button", { name: "Run log" }).click();
  const agent = page.getByRole("button", { name: /^rl-implementer subagent, done, / });
  await expect(agent).toBeVisible();
  await expect(agent).not.toHaveAccessibleName(/built-in/);
  await expect(agent).not.toHaveAttribute("title");
  const kids = page.locator(`[id="${await agent.getAttribute("aria-controls")}"] > li`);
  await expect(agent).toHaveAttribute("aria-expanded", "false");
  await expect(kids.first()).toBeHidden();
  await agent.click();
  await expect(agent).toHaveAttribute("aria-expanded", "true");
  await expect(kids).toHaveCount(2);
  await expect(kids.nth(0)).toContainText("readme.test.ts");
  await expect(kids.nth(1)).toContainText("README.md");
  await page.keyboard.press("Escape");
});
