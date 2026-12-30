// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md sections 6.20.1, 6.20.5, 6.20.9, and 6.20.13 (WP-ST6, AC-B72, AC-B88, AC-UX1, AC-UX2): a Jira task with
// sub-tasks in the browser. The parent ABC-10 has ABC-11 done, ABC-12 with an open PR, and ABC-13 and ABC-14 to build. The Build form
// preselects the sub-task mode and lists the files of each open sub-task. The plan screen tracks the PR of ABC-12 and skips ABC-11.
// One start select changes, the approval builds ABC-13, and its PR opens. ABC-14 waits for that merge. The sub-task list gives one
// sentence and one actor per row. "Move in Jira" moves the fake status only after its confirm. A sub-task that is new in Jira gets a
// part only after "Add to plan" and the approval of the changed plan (WP-ST7, AC-B87). Runs against serve.ts only.
import { test as base, expect, type Page } from "@playwright/test";
import { APP_PORT, control, E2E_JIRA_TOKEN, E2E_TOKEN, FAKE_URL, JIRA_URL, makeClone, openApp, pickRepo, taskRemote } from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
const NO_COVERAGE = { read: [], skipped: [], unavailable: [], notChecked: [] };
// fixtures/bitbucket/dashboard-reviewer-page.json: the target branch of PR 1001, the default branch of the task repository.
const TARGET = "topic/sample-4";
// docs/plans/review-v2/spec.md section 7.1, AC-UX2: the words that no task screen shows.
const UX2 = /(?<!\.)\b(slices?|stacks?|stacked|gates?|verdicts?|candidates?|phases?|modules?|idem)\b/i;

const part = (n: number, key: string, title: string, file: string) => ({
  n,
  kind: "part",
  title,
  goal: `${title}.`,
  lines: 100 * n,
  acceptance: [{ id: "A1", text: `${file} names ${key}.` }],
  tests: [{ test: `tests/${key.toLowerCase()}.test.ts`, proves: ["A1"] }],
  tasks: [{ id: "T1", title, files: [file], run: [`tests/${key.toLowerCase()}.test.ts`], done: "The test passes." }],
  keys: [key],
  start: "base",
  after: null,
  startReason: n === 1 ? "It needs no other sub-task." : "It changes other files than ABC-13.",
});
const SPEC = {
  title: "Split the cache work",
  size: "small",
  estimate: { parts: 2, lines: 300, files: 4, modules: ["docs"], db: false, api: false, unknowns: [] },
  map: [{ path: "README.md", line: 1, symbol: "", kind: "change", what: "The title line." }],
  change: "Build each open sub-task as its own PR.",
  design: null,
  spec: null,
  parts: [part(1, "ABC-13", "Flush before the write lock", "FLUSH.md"), part(2, "ABC-14", "Measure the lock wait", "WAIT.md")],
  testing: { commands: [{ name: "test", kind: "test", argv: ["bun", "test"] }], services: [], notes: "" },
  flag: null,
  questions: [],
  maxOpen: 2,
  maxOpenReason: "Two sub-tasks can run side by side.",
  coverage: NO_COVERAGE,
};
const FLUSH_TEST = `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
test("FLUSH.md names ABC-13", () => expect(readFileSync("FLUSH.md", "utf8")).toContain("ABC-13"));
`;

const test = base.extend<{ seen: { urls: string[]; logs: string[] } }>({
  seen: [
    async ({ context }, use) => {
      const seen = { urls: [] as string[], logs: [] as string[] };
      context.on("request", (r) => seen.urls.push(r.url()));
      context.on("console", (m) => seen.logs.push(m.text()));
      await control("reset");
      await use(seen);
      // Only the local app gets requests. Bitbucket and Jira get them from the server only.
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
const row = (page: Page, key: string) => page.locator(`[data-subtask="${key}"]`);
// A control route of serve.ts with its answer.
async function ask<T>(action: string, body: unknown): Promise<T> {
  const res = await fetch(`${FAKE_URL}/__control/${action}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${E2E_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`control ${action}: ${res.status}`);
  return (await res.json()) as T;
}
const jiraStatus = (set?: { key: string; category: "new" | "indeterminate" | "done" }) =>
  ask<{ statuses: Record<string, string | null>; transitions: Record<string, string[]> }>("jira-status", set ? { set } : {});
// The text of the Task view without its Details tabs. The tabs show the plan files, which the runner writes.
const screenText = async (page: Page) => (await page.locator('[data-task] > :not([aria-label="Details"])').allInnerTexts()).join("\n");

// The token, the Jira site, the clone, the task settings, and the sub-task scenario with the tracked PR of ABC-12.
async function prepare(page: Page): Promise<{ pr: number }> {
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  expect((await api(page, "PUT", "/api/settings/jira", { baseUrl: JIRA_URL, token: E2E_JIRA_TOKEN })).status).toBe(200);
  const prs = (await api(page, "GET", "/api/prs")).json as { id: number; prId: number }[];
  const prA = prs.find((p) => p.prId === 1001)?.id as number;
  expect((await api(page, "PUT", `/api/prs/${prA}/clone`, { path: await makeClone(1001) })).status).toBe(200);
  const settings = await api(page, "PUT", "/api/repos/PROJ1/sample-repo-2/task-settings", {
    specDir: "specs/{key}/",
    lineBudget: 1000,
    maxOpen: 2,
    approvals: 1,
    commands: [],
    testGlobs: null,
    excludeGlobs: null,
    isolateHome: true,
  });
  expect(settings.status).toBe(200);
  const tracked = await ask<{ pr: number }>("subtasks", { openPr: true });
  expect(tracked.pr).toBeGreaterThan(0);
  await page.reload();
  return tracked;
}

test("a task with sub-tasks: mode choice, plan with a tracked PR, one part built, its PR, the rows, and Move in Jira", async ({ page }) => {
  test.setTimeout(420_000);
  await control("claude", {
    stream: "task",
    interview: { done: true, summary: "Two sub-tasks need code. ABC-12 has a PR.", questions: [], unknowns: [], coverage: NO_COVERAGE },
    spec: SPEC,
    review: { summary: "A small change.", risks: [], questions: [], coverage: NO_COVERAGE, findings: [] },
    seq: {
      "implement:build": [
        {
          writes: [
            { path: "repo/tests/abc-13.test.ts", text: FLUSH_TEST },
            { path: "repo/FLUSH.md", text: "# ABC-13 flushes first\n" },
          ],
          ticks: { path: "*", ids: ["*"] },
        },
      ],
      "implement:fix": [{ writes: [{ path: "repo/FLUSH.md", text: "# ABC-13 flushes first\n" }] }],
    },
  });
  const tracked = await prepare(page);

  // 1. The Build form (AC-B72): the parent has open sub-tasks, so "Build the sub-tasks, one PR each" starts selected. Each open
  // sub-task lists its files with a box.
  await page.getByRole("button", { name: /^Tasks: / }).click();
  await page.getByRole("button", { name: "Build a Jira task" }).click();
  const form = page.getByRole("form", { name: "Build a Jira task" });
  await form.getByLabel("Jira key").fill("ABC-10");
  await pickRepo(form, "PROJ1/sample-repo-2");
  await form.getByRole("button", { name: "Read the task" }).click();
  await expect(form.getByText("ABC-10 has 4 sub-tasks: 2 open, 1 in progress, 1 done.")).toBeVisible();
  await expect(form.getByRole("radio", { name: "Build the sub-tasks, one PR each" })).toBeChecked();
  await expect(form.getByRole("radio", { name: "Build ABC-10 as one task" })).not.toBeChecked();
  for (const key of ["ABC-12", "ABC-13", "ABC-14"])
    await expect(form.getByRole("region", { name: `Files of ${key}` }).getByRole("checkbox", { name: /screenshot\.png/ })).toBeVisible();
  await expect(form.getByRole("region", { name: "Files of ABC-11" })).toHaveCount(0);
  await form.getByRole("button", { name: "Build this task" }).click();
  await expect(page).toHaveURL(/\/tasks\/\d+$/);
  const id = Number(new URL(page.url()).pathname.split("/").pop());

  // 2. The plan screen (spec.md section 6.20.5): one row per sub-task, the tracked PR, the skipped done sub-task, and the starts.
  await expect(status(page)).toHaveText("The plan is ready: 4 sub-tasks, 2 to build, about 300 changed lines.", { timeout: 90_000 });
  await expect(page.getByText("Sub-tasks: 4", { exact: true })).toBeVisible();
  await expect(primary(page)).toHaveCount(1);
  await expect(primary(page)).toHaveText("Approve the plan");
  await expect(page.locator('[data-plan-row="ABC-11"]')).toContainText("Done in Jira. The app skips it.");
  await expect(page.locator('[data-plan-row="ABC-12"]')).toContainText(
    `In review outside the app: PR #${tracked.pr} from feature/ABC-12-event-generator. The app tracks it.`,
  );
  await expect(page.locator('[data-plan-row="ABC-13"]')).toContainText("about 100 lines");
  await expect(page.getByText("proposes 2: Two sub-tasks can run side by side.")).toBeVisible();
  // spec.md section 6.20.6: "Parts that build at once" starts at 2, and its value goes with the approval.
  const builds = page.getByLabel("Parts that build at once");
  await expect(builds).toHaveValue("2");
  await expect(page.getByText("The app builds at most this many parts at the same time. 1 builds one part after the other.")).toBeVisible();
  await builds.fill("1");
  // ABC-14 starts after ABC-13 merges.
  await page.locator("#plan-start-2").selectOption({ label: "After another sub-task merges" });
  await expect(page.getByLabel("After the merge of")).toHaveValue("1");
  // The local remote has a branch "feature", so a "feature/" branch cannot exist there. The prefix of this task is "task/".
  await page.locator("label", { has: page.getByRole("radio", { name: "Other…", exact: true }) }).click();
  await page.getByLabel("Prefix", { exact: true }).fill("task/");
  await expect(page.locator('[data-plan-row="ABC-14"]')).toContainText("Branch: task/ABC-14-measure-the-lock-wait");
  expect(UX2.exec(await screenText(page))).toBeNull();
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();

  // 3. The build of ABC-13. ABC-14 waits for its merge. Nothing went out before the click.
  await expect(status(page)).toHaveText(/^ABC-13 \(\d of 3\) is ready(: [^.]+)?\.$/, { timeout: 180_000 });
  expect(((await api(page, "GET", `/api/tasks/${id}`)).json as { settings: { buildsAtOnce?: number } }).settings.buildsAtOnce).toBe(1);
  await expect(primary(page)).toHaveCount(1);
  await expect(primary(page)).toHaveText("Push and open the PR…");
  await expect(row(page, "ABC-11")).toContainText("Done in Jira.");
  await expect(row(page, "ABC-11")).toContainText("Who acts: No one");
  // The header, the strip, and the part labels count the same 3 PRs. ABC-11 has no part.
  await expect(page.getByText("Sub-tasks: 3 PRs, 1 done in Jira", { exact: true })).toBeVisible();
  await expect(page.getByText("Build sub-tasks (0 of 3)")).toBeVisible();
  await expect(row(page, "ABC-12")).toContainText(`In review outside the app: PR #${tracked.pr}.`);
  await expect(row(page, "ABC-13")).toContainText("Ready. Push it and open its PR.");
  await expect(row(page, "ABC-13")).toContainText("Who acts: You");
  await expect(row(page, "ABC-13")).toContainText("Jira: To Do");
  await expect(row(page, "ABC-14")).toContainText("Waits for ABC-13 to merge.");
  await expect(row(page, "ABC-10")).toContainText("Jira: In Progress");
  expect((await taskRemote()).creates).toEqual([]);
  expect(UX2.exec(await screenText(page))).toBeNull();

  // The Attachments tab (spec.md section 6.20.3): one group per issue with files, the parent first, then the sub-tasks in plan order.
  // ABC-11 is done, so the app read no files of it.
  await page.getByRole("tab", { name: "Attachments" }).click();
  const files = page.getByRole("tabpanel");
  await expect(files.getByRole("heading", { level: 3 })).toHaveText([
    /^ABC-10\s*Split the cache work into sub-tasks\s*\(2\)$/,
    /^ABC-13\s*Flush before the write lock\s*\(2\)$/,
    /^ABC-14\s*Measure the lock wait\s*\(2\)$/,
    /^ABC-12\s*Add the event generator\s*\(2\)$/,
  ]);
  await expect(files.getByRole("region", { name: /^ABC-13/ }).getByRole("checkbox", { name: /screenshot\.png/ })).toBeVisible();

  // A click on a row shows that part above; its state has no primary button.
  await row(page, "ABC-14")
    .getByRole("button", { name: /^ABC-14/ })
    .click();
  await expect(status(page)).toHaveText(/^ABC-14 \(\d of 3\): Waits for ABC-13 to merge\.$/);
  await expect(primary(page)).toHaveCount(0);
  await row(page, "ABC-13")
    .getByRole("button", { name: /^ABC-13/ })
    .click();
  await expect(primary(page)).toHaveText("Push and open the PR…");

  // 4. Open the PR of ABC-13: one confirm, one push, one PR create with the part key in the title.
  await primary(page).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading")).toHaveText(new RegExp(`^Push task/ABC-13-\\S+ and open a PR into ${TARGET}\\?$`));
  await expect(dialog.getByText("ABC-13:", { exact: true })).toBeVisible();
  await expect(dialog.locator("[data-pr-text]")).toHaveAttribute("data-pr-text", "done", { timeout: 60_000 });
  await dialog.getByRole("button", { name: "Push and open PR" }).click();
  await expect(dialog).toBeHidden();
  await expect(row(page, "ABC-13")).toContainText("In review.", { timeout: 30_000 });
  await expect(primary(page)).toHaveCount(1);
  await expect(primary(page)).toHaveText("Go to the PR");
  const after = await taskRemote();
  expect(after.creates).toHaveLength(1);
  expect(String((after.creates[0] as { title?: string }).title)).toMatch(/^ABC-13: Echo title [0-9a-f]{7}$/);
  expect(String((after.creates[0] as { description?: string }).description)).toContain("Parent: ABC-10");

  // 5. "Move in Jira" (spec.md section 6.20.9, AC-B86): the dialog lists the moves. Cancel sends nothing; the confirm sends one move.
  await expect(row(page, "ABC-13")).toContainText("Jira says To Do, but the PR is open.");
  const more = row(page, "ABC-13").getByRole("button", { name: "More for ABC-13" });
  await more.click();
  await page.getByRole("menuitem", { name: "Move in Jira…" }).click();
  const move = page.getByRole("dialog");
  await expect(move.getByRole("heading")).toHaveText("Move ABC-13 in Jira?");
  await expect(move.getByRole("radio", { name: "In Progress" })).toBeVisible();
  await move.getByRole("button", { name: "Cancel" }).click();
  await expect(move).toBeHidden();
  expect((await jiraStatus()).transitions).toEqual({});
  await more.click();
  await page.getByRole("menuitem", { name: "Move in Jira…" }).click();
  await move.getByRole("radio", { name: "In Progress" }).check();
  await move.getByRole("button", { name: "Move in Jira" }).click();
  await expect(move).toBeHidden();
  await expect(row(page, "ABC-13")).toContainText("Jira: In Progress");
  const moved = await jiraStatus();
  expect(moved.transitions).toEqual({ "ABC-13": ["21"] });
  expect(moved.statuses["ABC-13"]).toBe("In Progress");
  await expect(row(page, "ABC-13")).not.toContainText("but the PR is open");

  // "Read Jira again" reads only: a status that a colleague changed shows on the row.
  await jiraStatus({ key: "ABC-14", category: "indeterminate" });
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Read Jira again" }).click();
  await expect(row(page, "ABC-14")).toContainText("Jira: In Progress");
  expect((await jiraStatus()).transitions).toEqual({ "ABC-13": ["21"] });
  const dto = (await api(page, "GET", `/api/tasks/${id}`)).json as { subtasks: { key: string }[] };
  expect(dto.subtasks.map((s) => s.key)).toEqual(["ABC-11", "ABC-12", "ABC-13", "ABC-14"]);

  // 6. "Add to plan" (spec.md section 6.20.14, AC-B87): a colleague adds ABC-17 in Jira. "Read Jira again" shows it. Its part comes
  // only with the approval of the changed plan, and nothing goes to Jira or Bitbucket.
  const probe = {
    ...part(1, "ABC-17", "Add the lock probe", "PROBE.md"),
    start: "merge",
    after: "ABC-13",
    startReason: "It reads the flush.",
  };
  await control("claude", {
    stream: "task",
    interview: { done: true, summary: "One new sub-task.", questions: [], unknowns: [], coverage: NO_COVERAGE },
    spec: { ...SPEC, estimate: { ...SPEC.estimate, parts: 1, lines: 100 }, parts: [probe] },
    review: { summary: "A small change.", risks: [], questions: [], coverage: NO_COVERAGE, findings: [] },
  });
  await ask("subtasks", { add: true });
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Read Jira again" }).click();
  await expect(row(page, "ABC-17")).toContainText("ABC-17 is new in Jira.");
  await row(page, "ABC-17").getByRole("button", { name: "Add to plan: ABC-17" }).click();
  const add = page.getByRole("dialog");
  await expect(add.getByRole("heading")).toHaveText("Add ABC-17 to the plan?");
  await add.getByRole("button", { name: "Add to plan" }).click();
  await expect(status(page)).toHaveText("The changed plan is ready: 1 new sub-task, about 100 changed lines.", { timeout: 90_000 });
  await expect(primary(page)).toHaveCount(1);
  await expect(primary(page)).toHaveText("Approve the changed plan");
  await expect(page.locator('[data-plan-row="ABC-17"]')).toContainText("about 100 lines");
  const parts = async () => ((await api(page, "GET", `/api/tasks/${id}`)).json as { parts: unknown[] }).parts.length;
  expect(await parts()).toBe(3);
  expect(UX2.exec(await screenText(page))).toBeNull();
  await primary(page).click();
  await expect(row(page, "ABC-17")).toContainText("Waits for ABC-13 to merge.");
  expect(await parts()).toBe(4);
  expect((await taskRemote()).creates).toHaveLength(1);
  expect((await jiraStatus()).transitions).toEqual({ "ABC-13": ["21"] });
});

const WAIT_TEST = `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
test("WAIT.md names ABC-14", () => expect(readFileSync("WAIT.md", "utf8")).toContain("ABC-14"));
`;
// An implement result that asks one question with two options.
const asks = (text: string) => ({
  summary: "s",
  done: false,
  tests: [],
  question: {
    text,
    why: "Callers use it.",
    options: [
      { label: "Keep", detail: "No change for callers." },
      { label: "Rename", detail: "Clearer." },
    ],
    recommended: 0,
  },
  specChange: "",
  notes: [],
  coverage: NO_COVERAGE,
});

test("spec.md section 6.25 (AC-B156): two parts that build at once both ask; both rows show, and one submit answers both", async ({
  page,
}) => {
  test.setTimeout(420_000);
  // Each part gets its own runs by the files of its plan. Both build runs start before the first question comes, and ABC-14 asks later.
  const build = (key: string, file: string, testText: string, delayMs: number, question: string) => ({
    when: file,
    seq: {
      "implement:build": [
        { delayMs, implement: asks(question) },
        {
          writes: [
            { path: `repo/tests/${key.toLowerCase()}.test.ts`, text: testText },
            { path: `repo/${file}`, text: `# ${key}\n` },
          ],
          ticks: { path: "*", ids: ["*"] },
        },
      ],
      "implement:fix": [{ writes: [{ path: `repo/${file}`, text: `# ${key}\n` }] }],
    },
  });
  await control("claude", {
    stream: "task",
    interview: { done: true, summary: "Two sub-tasks need code. ABC-12 has a PR.", questions: [], unknowns: [], coverage: NO_COVERAGE },
    spec: SPEC,
    review: { summary: "A small change.", risks: [], questions: [], coverage: NO_COVERAGE, findings: [] },
    match: [
      build("ABC-13", "FLUSH.md", FLUSH_TEST, 4000, "Flush before the write lock?"),
      build("ABC-14", "WAIT.md", WAIT_TEST, 5500, "Measure the wait in ms?"),
    ],
  });
  await prepare(page);
  await page.getByRole("button", { name: /^Tasks: / }).click();
  await page.getByRole("button", { name: "Build a Jira task" }).click();
  const form = page.getByRole("form", { name: "Build a Jira task" });
  await form.getByLabel("Jira key").fill("ABC-10");
  await pickRepo(form, "PROJ1/sample-repo-2");
  await form.getByRole("button", { name: "Read the task" }).click();
  await expect(form.getByRole("radio", { name: "Build the sub-tasks, one PR each" })).toBeChecked();
  await form.getByRole("button", { name: "Build this task" }).click();
  await expect(page).toHaveURL(/\/tasks\/\d+$/);
  const id = Number(new URL(page.url()).pathname.split("/").pop());
  await expect(status(page)).toHaveText("The plan is ready: 4 sub-tasks, 2 to build, about 300 changed lines.", { timeout: 90_000 });
  await expect(page.getByLabel("Parts that build at once")).toHaveValue("2");
  // The tracked PR of ABC-12 is open, so 3 open PRs let ABC-13 and ABC-14 build at the same time.
  await page.getByLabel("Open PRs at once").fill("3");
  await page.locator("label", { has: page.getByRole("radio", { name: "Other…", exact: true }) }).click();
  await page.getByLabel("Prefix", { exact: true }).fill("task/");
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();

  // Both parts ask. The question of ABC-13 holds the task, and the question of ABC-14 waits in its row. Each row names the user.
  await expect(status(page)).toHaveText("Needs you: Claude asks: Flush before the write lock?", { timeout: 180_000 });
  await expect(row(page, "ABC-14")).toContainText("Needs you: Claude asks: Measure the wait in ms?", { timeout: 60_000 });
  for (const key of ["ABC-13", "ABC-14"]) await expect(row(page, key)).toContainText("Who acts: You");
  await expect(primary(page)).toHaveText("Send answers");
  const questions = page.getByRole("form", { name: "Questions" });
  await expect(questions.getByRole("group")).toHaveCount(2);
  await expect(questions.getByRole("group").first()).toContainText(/ABC-13 \(\d of 3\)\s*Flush before the write lock\?/);
  await expect(questions.getByRole("group").last()).toContainText(/ABC-14 \(\d of 3\)\s*Measure the wait in ms\?/);
  await questions
    .getByRole("group")
    .first()
    .getByRole("radio", { name: /^Rename/ })
    .check();
  // AC-PRG304, AC-PRG308: the view of the waiting part has no form. Its main button goes to the part that the user must act on first.
  await row(page, "ABC-14")
    .getByRole("button", { name: /^ABC-14/ })
    .click();
  await expect(status(page)).toHaveText("Needs you: Claude asks: Measure the wait in ms?");
  await expect(page.getByText(/^Act on ABC-13 \(\d of 3\) first\.$/)).toBeVisible();
  await expect(questions).toBeHidden();
  await expect(primary(page)).toHaveText(/^Go to ABC-13 \(\d of 3\)$/);
  await primary(page).click();
  await expect(status(page)).toHaveText("Needs you: Claude asks: Flush before the write lock?");
  await expect(status(page)).toBeFocused();
  // The picked option stays after the way to the other part, and after a reload.
  const rename = questions
    .getByRole("group")
    .first()
    .getByRole("radio", { name: /^Rename/ });
  await expect(rename).toBeChecked();
  await page.reload();
  await expect(rename).toBeChecked({ timeout: 30_000 });
  await primary(page).click();

  // One submit answers both questions. Each part builds again and waits for its PR click.
  await expect(row(page, "ABC-13")).toContainText("Ready. Push it and open its PR.", { timeout: 240_000 });
  await expect(row(page, "ABC-14")).toContainText("Ready. Push it and open its PR.", { timeout: 240_000 });
  const dto = (await api(page, "GET", `/api/tasks/${id}`)).json as {
    queued: number;
    questions: { source: string; answer: { choice: number | null } | null }[];
  };
  expect(dto.queued).toBe(0);
  expect(dto.questions.filter((q) => q.source === "loop").map((q) => q.answer?.choice)).toEqual([1, 0]);
  expect((await taskRemote()).creates).toEqual([]);
  expect(UX2.exec(await screenText(page))).toBeNull();
});

test("two ready parts: each shows its own review points, and Fix all runs in the part on the screen", async ({ page }) => {
  test.setTimeout(420_000);
  const minor = (file: string, body: string, anchorText: string) => ({
    path: file,
    side: "new",
    line: 1,
    lineEnd: null,
    anchorText,
    severity: "minor",
    category: "Maintainability",
    body,
    evidence: `${file}:1 has only the key.`,
    evidenceStatus: "code",
    confidence: "high",
    agent: null,
    trigger: "A reader of the file learns only the key.",
  });
  const review = (findings: unknown[]) => ({ summary: "A small change.", risks: [], questions: [], coverage: NO_COVERAGE, findings });
  const build = (key: string, file: string, testText: string, findings: unknown[]) => ({
    when: file,
    seq: {
      "implement:build": [
        {
          writes: [
            { path: `repo/tests/${key.toLowerCase()}.test.ts`, text: testText },
            { path: `repo/${file}`, text: `# ${key}\n` },
          ],
          ticks: { path: "*", ids: ["*"] },
        },
      ],
      "implement:fix": [{ writes: [{ path: `repo/${file}`, text: `# ${key}\n\nThe fix.\n` }] }],
      review: [{ review: review(findings) }, { review: review([]) }],
    },
  });
  await control("claude", {
    stream: "task",
    interview: { done: true, summary: "Two sub-tasks need code. ABC-12 has a PR.", questions: [], unknowns: [], coverage: NO_COVERAGE },
    spec: SPEC,
    review: review([]),
    match: [
      build("ABC-13", "FLUSH.md", FLUSH_TEST, []),
      build("ABC-14", "WAIT.md", WAIT_TEST, [minor("WAIT.md", "Say what the wait measures.", "# ABC-14")]),
    ],
  });
  await prepare(page);
  await page.getByRole("button", { name: /^Tasks: / }).click();
  await page.getByRole("button", { name: "Build a Jira task" }).click();
  const form = page.getByRole("form", { name: "Build a Jira task" });
  await form.getByLabel("Jira key").fill("ABC-10");
  await pickRepo(form, "PROJ1/sample-repo-2");
  await form.getByRole("button", { name: "Read the task" }).click();
  await form.getByRole("button", { name: "Build this task" }).click();
  await expect(page).toHaveURL(/\/tasks\/\d+$/);
  const id = Number(new URL(page.url()).pathname.split("/").pop());
  await expect(status(page)).toHaveText("The plan is ready: 4 sub-tasks, 2 to build, about 300 changed lines.", { timeout: 90_000 });
  await page.getByLabel("Open PRs at once").fill("3");
  await page.locator("label", { has: page.getByRole("radio", { name: "Other…", exact: true }) }).click();
  await page.getByLabel("Prefix", { exact: true }).fill("task/");
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();
  for (const key of ["ABC-13", "ABC-14"])
    await expect(row(page, key)).toContainText("Ready. Push it and open its PR.", { timeout: 240_000 });

  type Dto = { parts: { id: number; keys: string[]; head: string; points: { path: string }[] }[]; steps: { part: number; kind: string }[] };
  const dto = async () => (await api(page, "GET", `/api/tasks/${id}`)).json as Dto;
  const partOf = (d: Dto, key: string) => d.parts.find((p) => p.keys.includes(key)) as Dto["parts"][number];
  const before = await dto();
  const open = (key: string) =>
    row(page, key)
      .getByRole("button", { name: new RegExp(`^${key}`) })
      .click();
  const points = page.getByText(/^\S+'s own review left 1 point:$/);
  const fix = page.getByRole("button", { name: "Fix the point" });
  await open("ABC-13");
  await expect(status(page)).toHaveText(/^ABC-13 \(\d of 3\) is ready/);
  await expect(points).toHaveCount(0);
  await expect(fix).toHaveCount(0);
  await open("ABC-14");
  await expect(points).toBeVisible();
  await expect(page.getByRole("list", { name: "Points of the own review" })).toContainText("WAIT.md:1");
  const sent = page.waitForRequest((r) => /\/parts\/\d+\/fix$/.test(r.url()) && r.method() === "POST");
  await fix.click();
  expect((await sent).url()).toContain(`/parts/${partOf(before, "ABC-14").id}/fix`);
  await expect.poll(async () => partOf(await dto(), "ABC-14").points.length, { timeout: 180_000 }).toBe(0);
  await expect(row(page, "ABC-14")).toContainText("Ready. Push it and open its PR.", { timeout: 180_000 });
  const after = await dto();
  expect(partOf(after, "ABC-13").head).toBe(partOf(before, "ABC-13").head);
  expect(partOf(after, "ABC-14").head).not.toBe(partOf(before, "ABC-14").head);
  expect(after.steps.filter((s) => s.kind === "fix").map((s) => s.part)).toEqual([partOf(after, "ABC-14").id]);
  await expect(points).toHaveCount(0);

  // AC-PRG292: the PR of the part on the screen opens without its dialog, as with the PR grant. The page goes on to the other part, and
  // its dialog waits for a click. First a page whose parts have two repositories each, then the real server.
  type Row = { part: number; taskRepo: number; repo: string; role: string; remotePr: number | null; state: string };
  type Full = {
    version: number;
    progress: { waits: { kind: string }[] };
    prs: Row[];
    parts: { id: number; keys: string[]; state: string; remotePr: number | null }[];
  };
  const full = async () => (await api(page, "GET", `/api/tasks/${id}`)).json as Full;
  const dialog = page.getByRole("dialog");
  const pressed = page.locator("[data-subtask]", { has: page.locator('[aria-pressed="true"]') });
  const shownKey = async () => (await pressed.getAttribute("data-subtask")) as string;
  let opened: number | null = null;
  // A busy part does not get the page, so both parts wait for their PR first.
  const waits = async () => (await full()).progress.waits.filter((w) => w.kind === "open-pr").length;
  await expect.poll(waits, { timeout: 60_000 }).toBe(2);
  // Each answer to a click or to an automatic request can hold the task.
  const tasks = /\/api\/tasks\/\d+(\/.*)?$/;
  await page.route(tasks, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (route.request().method() === "GET" && !/\/\d+$/.test(pathname)) return route.continue();
    const res = await route.fetch();
    const t = (await res.json()) as Full;
    if (!t.parts) return route.fulfill({ response: res });
    for (const p of t.parts) if (p.id === opened) Object.assign(p, { state: "pr_open", remotePr: 41, prState: "OPEN" });
    t.prs = t.prs.flatMap((r) => {
      const main = r.part === opened ? { ...r, remotePr: 41, state: "open" } : r;
      return [{ ...main, taskRepo: r.taskRepo + 1000, repo: "lib", role: "submodule" }, main];
    });
    await route.fulfill({ response: res, json: t });
  });
  await page.reload();
  await expect(primary(page)).toHaveText("Push and open 2 PRs…");
  const first = await shownKey();
  await primary(page).click();
  await expect(dialog).toContainText("and open 2 PRs?");
  await expect.poll(waits, { timeout: 60_000 }).toBe(2);
  opened = (await full()).parts.find((p) => p.keys.includes(first))?.id as number;
  expect((await api(page, "PUT", `/api/tasks/${id}/note`, { version: (await full()).version, note: "A change." })).status).toBe(200);
  await expect(pressed).not.toHaveAttribute("data-subtask", first);
  await expect(primary(page)).toHaveText("Push and open 2 PRs…");
  await expect(dialog).toHaveCount(0);
  await page.unroute(tasks);

  await page.reload();
  await expect(primary(page)).toHaveText("Push and open the PR…");
  const next = await shownKey();
  await primary(page).click();
  await expect(dialog).toContainText("and open a PR into");
  const part = (await full()).parts.find((p) => p.keys.includes(next))?.id;
  // The version can move while the app reads the base.
  const send = async () =>
    (await api(page, "POST", `/api/tasks/${id}/parts/${part}/pr`, { version: (await full()).version, reviewers: [] })).status;
  await expect.poll(send, { timeout: 60_000 }).toBe(200);
  await expect(pressed).not.toHaveAttribute("data-subtask", next);
  await expect(primary(page)).toHaveText("Push and open the PR…");
  await expect(dialog).toHaveCount(0);
});
