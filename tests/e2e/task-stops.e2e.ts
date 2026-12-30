// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/task-stops.md section 2 and AC-PRG303 to AC-PRG308: the card of a stop in the built UI. A small task stops for a
// question, two changes to the plan, and a command to allow. Then two parts wait at the same time, and the focus moves between them.
import { expect, type Page, test } from "@playwright/test";
import { buildTask, control, E2E_JIRA_TOKEN, E2E_TOKEN, FAKE_URL, JIRA_URL, makeClone, openApp, pickRepo, taskPrefix } from "./control";

const NO_COVERAGE = { read: [], skipped: [], unavailable: [], notChecked: [] };
const part = (n: number, keys: string[], title: string, file: string) => ({
  n,
  kind: "part",
  title,
  goal: `${title}.`,
  lines: 5,
  acceptance: [{ id: "A1", text: `${file} changes.` }],
  tests: [{ test: `tests/p${n}.test.ts`, proves: ["A1"] }],
  tasks: [{ id: "T1", title, files: [file], run: [`tests/p${n}.test.ts`], done: "The test passes." }],
  ...(keys.length && { keys, start: "base", after: null, startReason: "It needs no other sub-task." }),
});
const spec = (parts: unknown[]) => ({
  title: "Name the app state in the README",
  size: "small",
  estimate: { parts: parts.length, lines: 5, files: 2, modules: ["docs"], db: false, api: false, unknowns: [] },
  map: [{ path: "README.md", line: 1, symbol: "", kind: "change", what: "The title line." }],
  change: "Add the word works to the title line of the README.",
  design: null,
  spec: null,
  parts,
  testing: { commands: [{ name: "test", kind: "test", argv: ["bun", "test"] }], services: [], notes: "" },
  flag: null,
  questions: [],
  coverage: NO_COVERAGE,
});
const implement = (x: object) => ({
  summary: "s",
  done: false,
  tests: [],
  question: null,
  specChange: "",
  notes: [],
  coverage: NO_COVERAGE,
  ...x,
});
const QUESTION = implement({
  question: {
    text: "Does the title keep the word Sample?",
    why: "Two other pages link to this title.",
    options: [
      { label: "Keep it", detail: "The links stay as they are." },
      { label: "Drop it", detail: "The links need a change." },
    ],
    recommended: 0,
  },
});
const ALLOW = implement({
  allowRequest: [{ pattern: "cmake --build *", command: "cmake --build repo/build", reason: "The step builds the native module." }],
});
const review = { summary: "A small change.", risks: [], questions: [], coverage: NO_COVERAGE, findings: [] };
const status = (page: Page) => page.locator("#task-status");
const card = (page: Page) => page.locator("[data-task-stop]");
const primary = (page: Page) => card(page).locator("[data-primary]");
const api = (page: Page, method: string, path: string, body?: unknown) =>
  page.evaluate(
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
async function connect(page: Page) {
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await control("state", { task: true });
  await api(page, "PUT", "/api/settings/jira", { baseUrl: JIRA_URL, token: E2E_JIRA_TOKEN });
  const prs = (await api(page, "GET", "/api/prs")).json as { id: number; prId: number }[];
  await api(page, "PUT", `/api/prs/${prs.find((p) => p.prId === 1001)?.id}/clone`, { path: await makeClone(1001) });
}
// AC-PRG303: the status, the form, and the main button stand in this order in the card, and the steps come after the card.
async function inOrder(page: Page, form: string) {
  const tops = await page.evaluate(
    (form) =>
      [`#task-status`, `[data-task-stop] ${form}`, "[data-task-stop] [data-primary]", 'ol[aria-label="Steps"]'].map(
        (s) => document.querySelector(s)?.getBoundingClientRect().top ?? null,
      ),
    form,
  );
  expect(tops).not.toContain(null);
  expect(tops).toEqual([...tops].sort((a, b) => Number(a) - Number(b)));
}
const CHANGE = (n: number) => ({
  writes: [
    { path: "repo/README.md", text: "# Sample works\n" },
    { path: "repo/specs/ABC-42/plan.md", text: `# Plan: changed ${n}\n` },
  ],
  implement: implement({ specChange: `Change ${n}: the title stands in README.md.` }),
});

test("one card per stop: a question, a change that you reject, a change that you accept, and a command to allow", async ({ page }) => {
  test.setTimeout(170_000);
  await control("reset");
  await control("claude", {
    stream: "task",
    spec: spec([part(1, [], "README title", "README.md")]),
    review,
    seq: { "implement:build": [{ implement: QUESTION }, CHANGE(1), CHANGE(2), { implement: ALLOW }] },
  });
  await connect(page);
  await page.reload();
  await buildTask(page, "PROJ1/sample-repo-2");
  await expect(primary(page)).toHaveText("Send answers", { timeout: 60_000 });
  await primary(page).click();
  await expect(status(page)).toHaveText(/^The plan is ready/, { timeout: 60_000 });
  await taskPrefix(page);
  await page.locator("[data-primary]").click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();

  // 1. The question. The page has one send button, and the status has the focus.
  await expect(status(page)).toHaveText(/asks: Does the title/, { timeout: 90_000 });
  await inOrder(page, "#task-questions");
  await expect(page.getByRole("button", { name: "Send answers" })).toHaveCount(1);
  await expect(page.locator("[data-task-state]")).toHaveCount(0);
  await expect(status(page)).toBeFocused();
  // The note stays after a reload.
  const note = card(page).getByRole("textbox", { name: "Add a note (optional)" });
  await note.fill("Keep both links.");
  await page.reload();
  await expect(note).toHaveValue("Keep both links.", { timeout: 30_000 });
  await primary(page).click();

  // 2. AC-PRG306: Reject and Accept the change each send at once.
  const change = card(page).getByRole("region", { name: "Change to the plan" });
  await expect(change).toContainText("Change 1", { timeout: 60_000 });
  await inOrder(page, 'section[aria-label="Change to the plan"]');
  await expect(status(page)).toBeFocused();
  await card(page).getByRole("button", { name: "Reject", exact: true }).click();
  await expect(change).toContainText("Change 2", { timeout: 60_000 });
  await expect(primary(page)).toHaveText("Accept the change");
  // AC-PRG316: the changed text stands above the button.
  await expect(change.getByText("Claude changed 1 plan file, 1 line.")).toBeVisible();
  await expect(change.getByRole("figure", { name: "Changes in specs/ABC-42/plan.md" })).toContainText("# Plan: changed 2");
  await primary(page).click();

  // 3. The command to allow. Its form has no button of its own.
  await expect(status(page)).toHaveText(/asks to allow/, { timeout: 60_000 });
  await inOrder(page, "#task-allow");
  await expect(card(page).locator("#task-allow button")).toHaveCount(0);
  await expect(status(page)).toBeFocused();
});

test("the focus on another part hides the form and keeps its choice, and the main button goes to the part that waits", async ({ page }) => {
  test.setTimeout(170_000);
  await control("reset");
  const build = (file: string, seq: object[]) => ({ when: file, seq: { "implement:build": seq } });
  await control("claude", {
    stream: "task",
    interview: { done: true, summary: "Two sub-tasks need code.", questions: [], unknowns: [], coverage: NO_COVERAGE },
    spec: spec([part(1, ["ABC-13"], "Flush before the write lock", "FLUSH.md"), part(2, ["ABC-14"], "Measure the wait", "WAIT.md")]),
    review,
    match: [build("FLUSH.md", [{ delayMs: 3000, implement: ALLOW }]), build("WAIT.md", [{ delayMs: 6000, implement: QUESTION }])],
  });
  await connect(page);
  await fetch(`${FAKE_URL}/__control/subtasks`, {
    method: "POST",
    headers: { Authorization: `Bearer ${E2E_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ openPr: true }),
  });
  await page.reload();
  await page.getByRole("button", { name: /^Tasks: / }).click();
  await page.getByRole("button", { name: "Build a Jira task" }).click();
  const form = page.getByRole("form", { name: "Build a Jira task" });
  await form.getByLabel("Jira key").fill("ABC-10");
  await pickRepo(form, "PROJ1/sample-repo-2");
  await form.getByRole("button", { name: "Read the task" }).click();
  await form.getByRole("button", { name: "Build this task" }).click();
  await expect(status(page)).toHaveText(/^The plan is ready/, { timeout: 90_000 });
  await page.getByLabel("Open PRs at once").fill("3");
  await page.locator("label", { has: page.getByRole("radio", { name: "Other…", exact: true }) }).click();
  await page.getByLabel("Prefix", { exact: true }).fill("task/");
  await page.locator("[data-primary]").click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();
  await expect(status(page)).toHaveText(/asks to allow/, { timeout: 90_000 });
  await expect(page.locator('[data-subtask="ABC-14"]')).toContainText("asks: Does the title", { timeout: 60_000 });
  const refuse = page.locator("#task-allow").getByRole("radio", { name: /^Refuse/ });
  await refuse.check();
  await page
    .locator('[data-subtask="ABC-14"]')
    .getByRole("button", { name: /^ABC-14/ })
    .click();
  await expect(status(page)).toHaveText(/asks: Does the title/);
  await expect(page.locator("#task-allow")).toBeHidden();
  await expect(primary(page)).toHaveText(/^Go to ABC-13/);
  // The click changes this button into the button that sends the form. It must not send the form too.
  let sent = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("/allow")) sent++;
  });
  await primary(page).click();
  await expect(status(page)).toHaveText(/asks to allow/);
  await expect(status(page)).toBeFocused();
  await expect(primary(page)).toHaveText("Continue");
  await expect(refuse).toBeVisible();
  await expect(refuse).toBeChecked();
  expect(sent).toBe(0);
});
