// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md sections 6.12, 6.16, and 7.2 (WP-B5, WP-BR2): the small task walkthrough in the browser. Build with
// the form of the Tasks view, the questions with the recommended answers, the plan approval with the "Branch type" chips, "Other…", the base
// picker with its confirm, and the first-use warning, the build with a size note over the line limit, "Open the PR" with its
// confirm, Close with Undo and "Reopen the task" (spec.md section 6.35), and a second task of the same key that continues on the existing branch. The Build form with its attachment boxes
// and the policy question, and the Attachments tab (spec.md section 6.17). Then Settings, Repository commands and rules. Runs against serve.ts
// only: the fake Bitbucket, the fake Jira, the fake CLI, and a local git remote. The approved test command is "bun test" in the task
// worktree.
import { readFileSync } from "node:fs";
import { test as base, expect, type Page } from "@playwright/test";
import {
  APP_PORT,
  buildTask,
  control,
  E2E_JIRA_TOKEN,
  E2E_TOKEN,
  FAKE_URL,
  JIRA_ISSUE,
  JIRA_URL,
  jiraRequests,
  makeClone,
  openApp,
  pickRepo,
  runFiles,
  taskPrefix,
  taskRemote,
} from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
// fixtures/jira/issue.json: the summary of ABC-42 is the task title.
const TITLE = "Flush the cache before the write lock";
const NO_COVERAGE = { read: [], skipped: [], unavailable: [], notChecked: [] };
// The line limit of the repository in this test. The plan estimate is under it, and the change of the branch is over it. The card
// is no file of the branch (part-session.md section 2.19).
const LIMIT = 4;
// fixtures/bitbucket/dashboard-reviewer-page.json: the target branch of PR 1001. serve.ts gives the local remote this branch, and the
// fake Bitbucket names it the default branch of the repository.
const TARGET = "topic/sample-4";
// The base that the test picks: main of the local remote, at the same commit as TARGET (tests/support/review-fixture.ts).
const BASE = "main";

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
// task-builder-v2.md section 7.6: a file that the build run leaves in ./out for the user.
const OUT_REPORT = "# Build report";
const MINOR = {
  path: "README.md",
  side: "new",
  line: 1,
  lineEnd: null,
  anchorText: "# Sample works",
  severity: "minor",
  category: "Maintainability",
  body: "Say what works in the title.",
  evidence: "README.md:1 says only works.",
  evidenceStatus: "code",
  confidence: "high",
  agent: null,
  trigger: "A reader of the README cannot tell what works.",
};

type Note = { title: string; body?: string; tag?: string };
type Win = { __notes: Note[] };

const test = base.extend<{ seen: { urls: string[]; logs: string[] } }>({
  seen: [
    async ({ context }, use) => {
      // Headless Chromium denies notifications. A recorder replaces the Notification API.
      await context.grantPermissions(["notifications"]);
      await context.addInitScript(() => {
        const w = window as unknown as Win;
        w.__notes = [];
        class Recorder {
          static permission = "granted";
          static requestPermission = async () => "granted";
          onclick: (() => void) | null = null;
          constructor(title: string, opts: NotificationOptions = {}) {
            w.__notes.push({ title, body: opts.body, tag: opts.tag });
          }
          close() {}
        }
        Object.defineProperty(window, "Notification", { value: Recorder, configurable: true, writable: true });
      });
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

const notes = (page: Page) => page.evaluate(() => [...(window as unknown as Win).__notes]);
const status = (page: Page) => page.locator("#task-status");
const primary = (page: Page) => page.locator("[data-primary]");
// A "Branch type" chip of the plan screen: a native radio with the prefix as its name.
const chip = (page: Page, name: string) => page.getByRole("radio", { name, exact: true });

test("a small task: the Build form, questions, plan with the branch and the warning, a size note over the line limit, Open the PR, Close, and Continue", async ({
  page,
  context,
}) => {
  test.setTimeout(420_000);
  await control("claude", {
    stream: "task",
    spec: SPEC,
    review: { summary: "A small change.", risks: [], questions: [], coverage: NO_COVERAGE, findings: [MINOR] },
    seq: {
      "implement:build": [
        {
          writes: [
            { path: "repo/tests/readme.test.ts", text: README_TEST },
            { path: "repo/README.md", text: README },
            { path: "out/report.md", text: OUT_REPORT },
          ],
          ticks: { path: "*", ids: ["*"] },
        },
      ],
      "implement:fix": [{ writes: [{ path: "repo/README.md", text: README }] }],
    },
  });
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await control("state", { task: true });
  // ux-audit-2026-12-22.md finding 20: the Build form names the missing Jira setup before the first field, and its button opens it.
  await page.getByRole("button", { name: /^Tasks: / }).click();
  await page.getByRole("button", { name: "Build a Jira task" }).click();
  await expect(page.locator("[data-tracker-note]")).toContainText("Jira is not set up");
  await page.getByRole("button", { name: "Set up Jira" }).click();
  await expect(page.locator("#tracker-url")).toBeFocused();
  // Setup that the user does once: Jira, the clone with the git identity of the commits, and a low line limit for this test.
  expect((await api(page, "PUT", "/api/settings/jira", { baseUrl: JIRA_URL, token: E2E_JIRA_TOKEN })).status).toBe(200);
  const prs = (await api(page, "GET", "/api/prs")).json as { id: number; prId: number }[];
  const prA = prs.find((p) => p.prId === 1001)?.id as number;
  expect((await api(page, "PUT", `/api/prs/${prA}/clone`, { path: await makeClone(1001) })).status).toBe(200);
  // The local remote has a branch "feature", so a "feature/" branch cannot exist there (git refs are paths). Step 3 changes the
  // prefix of this task to "task/" on the plan screen.
  const limit = await api(page, "PUT", "/api/repos/PROJ1/sample-repo-2/task-settings", {
    specDir: "specs/{key}/",
    lineBudget: LIMIT,
    maxOpen: 2,
    approvals: 1,
    commands: [],
    testGlobs: null,
    excludeGlobs: null,
    isolateHome: true,
  });
  expect(limit.status).toBe(200);
  const baseUrl = ((await api(page, "GET", "/api/settings")).json as { baseUrl: string }).baseUrl;
  expect((await api(page, "PUT", "/api/settings", { baseUrl, notifications: true })).status).toBe(200);
  await page.reload();

  // 1. Build with the form of the Tasks view, then the Task view.
  await buildTask(page, "PROJ1/sample-repo-2");
  await expect(page).toHaveURL(/\/tasks\/\d+$/);
  await expect(page.getByRole("heading", { level: 2, name: TITLE })).toBeVisible();
  await expect(page.locator('[aria-current="step"]')).toHaveText("Questions");

  // 2. The questions as a form: the recommended option is preselected and marked. Send answers.
  await expect(status(page)).toHaveText(/^\S+ has 2 questions before it writes the plan\.$/, { timeout: 60_000 });
  await expect(primary(page)).toHaveCount(1);
  await expect(primary(page)).toHaveText("Send answers");
  // Finding 14: a task that needs the user counts in the tab title.
  await expect(page).toHaveTitle(/^\(\d+\) PR Review Inbox$/);
  const form = page.getByRole("form", { name: "Questions" });
  await expect(form.getByRole("radio", { name: /Keep it/ })).toBeChecked();
  await expect(form.getByText("Recommended", { exact: true })).toBeVisible();
  await expect(form.getByText("Why it matters: Echo: it changes the tests.")).toBeVisible();
  // Copy as Markdown puts the open questions on the clipboard for another session.
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: APP });
  await form.getByRole("button", { name: "Copy as Markdown" }).click();
  await expect(form.getByRole("button", { name: "Copied" })).toBeVisible();
  const md = (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n");
  expect(md).toMatch(/^# Open questions: \S+ /);
  expect(md).toContain("Why it matters: Echo: it changes the tests.");
  expect(md).toMatch(/^1\. Keep it.* \(recommended\)$/m);
  // Save .md downloads the same text as a file named after the key.
  const saved = page.waitForEvent("download");
  await form.getByRole("button", { name: "Save .md" }).click();
  const file = await saved;
  expect(file.suggestedFilename()).toBe("ABC-42-questions.md");
  expect(readFileSync((await file.path()) as string, "utf8")).toBe(md);
  // AC-PRG305: More has "Use the recommended answers", and the page has one send button.
  await page.getByRole("button", { name: "More actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Use the recommended answers" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Send answers" })).toHaveCount(1);
  // The Tasks row has its state words. The card does not repeat them. Round 1 has no answered question, so the Log tab shows.
  await expect(page.locator("[data-task-state]")).toHaveCount(0);
  await expect(page.locator("#rows [aria-current]")).toContainText("Needs you: answer the questions");
  await expect(page.getByRole("tab", { name: "Log" })).toHaveAttribute("aria-selected", "true");
  // The primary sends the form.
  await primary(page).click();

  // 3. The plan: the size, the commands, and the warning of the first build in this repository.
  await expect(status(page)).toHaveText("The plan is ready: small, 1 PR, about 3 changed lines.", { timeout: 60_000 });
  await expect(page.locator('[aria-current="step"]')).toHaveText("Plan");
  await expect(primary(page)).toHaveText("Approve the plan");
  // "Ask Claude again" stands beside it for each size. Cancel closes its form, and the typed text stays for the next open.
  const again = page.getByRole("button", { name: /^Ask \S+ again$/ });
  await again.click();
  await expect(page.locator("#plan-again")).toBeFocused();
  await page.locator("#plan-again").fill("Use one test file.");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await again.click();
  await expect(page.locator("#plan-again")).toHaveValue("Use one test file.");
  await page.locator("#plan-again").fill("");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("radio", { name: /^Small: one PR/ })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /bun test/ })).toBeChecked();
  // The "Branch type" chips start at the first prefix of Settings > Tasks (spec.md section 6.16.1). The arrow keys move over the chips,
  // and the planned name follows at once. "Other…" takes a free prefix with the same rule, and Enter in its field does not approve.
  const planned = page.locator("#task-branch");
  await expect(chip(page, "feature/")).toBeChecked();
  await expect(planned).toHaveText("feature/ABC-42-flush-the-cache-before-the-write-lock");
  await chip(page, "feature/").focus();
  await page.keyboard.press("ArrowRight");
  await expect(chip(page, "bugfix/")).toBeChecked();
  await expect(planned).toHaveText("bugfix/ABC-42-flush-the-cache-before-the-write-lock");
  await page.locator("label", { has: chip(page, "Other…") }).click();
  const prefix = page.getByLabel("Prefix", { exact: true });
  await prefix.fill("bad..");
  await expect(page.getByRole("alert").filter({ hasText: "Invalid branch prefix." })).toBeVisible();
  await expect(planned).toHaveCount(0);
  await prefix.fill("task/");
  await expect(planned).toHaveText("task/ABC-42-flush-the-cache-before-the-write-lock");
  await prefix.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(primary(page)).toHaveCount(1);
  // The name is free on the server, so no existing-branch choice shows.
  await expect(page.getByText("already exists on the server.")).toHaveCount(0);
  // The repository settings keep no prefix (spec.md section 6.16.1).
  expect((await api(page, "GET", "/api/repos/PROJ1/sample-repo-2/task-settings")).json).not.toHaveProperty("branchPrefix");

  // The base picker (spec.md section 6.16.3): the branch search of the fake Bitbucket with the default mark and the no-match sentence.
  // A pick asks one confirm, because the plan exists. Cancel keeps the base.
  const base = page.getByRole("combobox", { name: "Base branch" });
  await expect(base).toHaveValue(TARGET);
  await expect(page.getByText("(default)", { exact: true })).toBeVisible();
  await base.click();
  const options = page.getByRole("listbox", { name: "Branches" }).getByRole("option");
  await expect(options.filter({ hasText: TARGET })).toContainText("(default)");
  await base.fill("zzz");
  await expect(page.getByText("No branch matches “zzz”.")).toBeVisible();
  await base.fill("mai");
  await expect(options).toHaveText(["main"]);
  await base.press("Enter");
  const confirm = page.getByRole("dialog");
  await expect(confirm.getByRole("heading")).toHaveText(`The plan was written on ${TARGET}. Write it again on ${BASE}?`);
  await expect(confirm.getByText("The plan starts again. Your answers stay.")).toBeVisible();
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  await expect(base).toBeFocused();
  await expect(base).toHaveValue(TARGET);
  // The pick with the mouse and "Write the plan again": the plan runs again on main (202). The answers and the branch type stay.
  await base.click();
  await base.fill(BASE);
  await options.filter({ hasText: /^main$/ }).click();
  await confirm.getByRole("button", { name: "Write the plan again" }).click();
  await expect(confirm).toBeHidden();
  await expect(page.getByText(`PROJ1/sample-repo-2 into ${BASE}`)).toBeVisible();
  await expect(status(page)).toHaveText("The plan is ready: small, 1 PR, about 3 changed lines.", { timeout: 60_000 });
  await expect(planned).toHaveText("task/ABC-42-flush-the-cache-before-the-write-lock");
  await expect(base).toHaveValue(BASE);
  const taskId = Number(new URL(page.url()).pathname.split("/").pop());
  const replanned = (await api(page, "GET", `/api/tasks/${taskId}`)).json as { questions: { answer: unknown }[] };
  expect(replanned.questions.length).toBe(2);
  expect(replanned.questions.every((q) => q.answer !== null)).toBe(true);
  // One confirm names each command. Cancel sends nothing.
  await primary(page).click();
  await expect(page.getByRole("dialog")).toContainText("The app will run these commands in a copy of the repository:");
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(status(page)).toHaveText("The plan is ready: small, 1 PR, about 3 changed lines.");
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();

  // 4. The build goes over the line limit and does not stop. The Log commit row gets the size note (part-session.md section 2.6 item 7).
  await expect(page.locator('[aria-current="step"]')).toHaveText("Build", { timeout: 60_000 });

  // 5. The change is ready and checked. The small point of the own review is listed. Nothing went out before the click.
  await expect(status(page)).toHaveText(/^Your change is ready(: [^.]+)?\.$/, { timeout: 180_000 });
  await expect(primary(page)).toHaveText("Push and open the PR…");
  await expect(primary(page)).toBeFocused();
  await expect(page.getByText("Say what works in the title.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Fix the point" })).toBeVisible();
  // AC-B242: the part that waits for its PR gives one note of its own, and no "open the PR" wait note.
  await expect
    .poll(async () => (await notes(page)).filter((n) => n.body === "Part 1 of 1 is ready for its PR."), { timeout: 30_000 })
    .toEqual([
      { title: `${JIRA_ISSUE}: ${TITLE}`, body: "Part 1 of 1 is ready for its PR.", tag: expect.stringMatching(/^task-\d+-\d+$/) },
    ]);
  expect((await notes(page)).filter((n) => n.body === "Needs you: push and open the PR")).toEqual([]);
  const before = await taskRemote();
  expect(Object.keys(before.heads).filter((b) => b.startsWith("task/"))).toEqual([]);
  expect(before.creates).toEqual([]);

  // ux-audit-2026-12-22.md finding 10: a built task can end before its PR. The confirm says that its work is not on the server.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Finish the task" }).click();
  const closing = page.getByRole("dialog", { name: `Finish ${JIRA_ISSUE}?` });
  await expect(closing).toContainText(/ is not on the server\. It stays on this computer\./);
  await closing.getByRole("button", { name: "Cancel" }).click();
  await expect(closing).toBeHidden();
  await expect(primary(page)).toHaveText("Push and open the PR…");
  await expect(page.locator("body")).not.toBeFocused();

  // The Log tab holds the checks with their output, and the Diff tab the change.
  await page.getByRole("tab", { name: "Log" }).click();
  await expect(page.getByRole("tabpanel").getByText("bun test").first()).toBeVisible();
  await expect(
    page
      .getByRole("tabpanel")
      .getByText(new RegExp(`This PR has \\d+ changed lines, over your ${LIMIT} limit\\.`))
      .first(),
  ).toBeVisible();
  // The build run left out/report.md. Its Log row lists it, and Download gives the same bytes.
  const outList = page.getByRole("tabpanel").getByRole("list", { name: /^Files from / });
  await expect(outList.getByRole("listitem")).toHaveCount(1);
  await expect(outList.getByRole("listitem")).toContainText("report.md");
  const got = page.waitForEvent("download");
  await outList.getByRole("link", { name: "Download report.md" }).click();
  const outFile = await got;
  expect(outFile.suggestedFilename()).toBe("report.md");
  expect(readFileSync((await outFile.path()) as string, "utf8")).toBe(OUT_REPORT);
  await page.getByRole("tab", { name: "Diff" }).click();
  await expect(page.getByRole("tabpanel").getByText("README.md", { exact: true })).toBeVisible();

  // 6. Open the PR: one confirm, one push to the task branch, and one PR create. spec.md section 6.12: the open starts the run that
  // writes the PR text from the change. The user edits its text, and the create keeps the key prefix and adds the app lines once.
  await primary(page).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading")).toHaveText(/^Push task\/ABC-42-\S+ and open a PR into main\?$/);
  await expect(dialog.getByText(`${JIRA_ISSUE}:`, { exact: true })).toBeVisible();
  const prTitle = dialog.getByRole("textbox", { name: "Title" });
  const prText = dialog.getByRole("textbox", { name: "Description (Markdown)" });
  await expect(dialog.locator("[data-pr-text]")).toHaveAttribute("data-pr-text", "done", { timeout: 60_000 });
  await expect(prTitle).toHaveValue(/^Echo title [0-9a-f]{7}$/);
  await expect(prText).toHaveValue(/^## What changed and why\n\nEcho: the change\./);
  // A done run also offers a new run, so changed rules reach the text.
  await expect(dialog.getByRole("button", { name: "Write the text again" })).toBeEnabled();
  await prTitle.fill(`${JIRA_ISSUE}: Name the state in the README`);
  // The description grows with its text. The dialog body is the only scroll region, and the footer button stays in view.
  await prText.fill(Array.from({ length: 80 }, (_, i) => `Line ${i} ${"word ".repeat(40)}`).join("\n"));
  expect(await prText.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  expect(await dialog.locator("[data-dialog-body]").evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  expect(await dialog.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  await expect(dialog.getByRole("button", { name: "Push and open PR" })).toBeInViewport();
  await prText.fill("## What changed and why\n\nThe README names the state.");
  await expect(dialog.getByRole("button", { name: /^Use the text of / })).toBeVisible();
  await dialog.getByRole("button", { name: "Push and open PR" }).click();
  await expect(dialog).toBeHidden();
  await expect(status(page)).toHaveText("Waiting for the review of your PR. Nothing to do.");
  await expect(primary(page)).toHaveText("Go to the PR");
  const after = await taskRemote();
  const branch = Object.keys(after.heads).find((b) => b.startsWith("task/ABC-42-")) as string;
  expect(branch).toBeTruthy();
  expect(after.heads[BASE]).toBe(before.heads[BASE]);
  expect(after.creates).toHaveLength(1);
  expect(after.creates[0]).toMatchObject({
    title: `${JIRA_ISSUE}: Name the state in the README`,
    fromRef: { id: `refs/heads/${branch}` },
    toRef: { id: `refs/heads/${BASE}` },
  });
  const created = String((after.creates[0] as { description?: unknown }).description);
  expect(created).toMatch(/^🤖\n\n## What changed and why\n\nThe README names the state\.\n\nTasks:\n/);
  expect(created.split("Tasks:")).toHaveLength(2);

  // 7. Finish the task. The branch and the PR stay. spec.md section 6.35 (AC-B475): the toast offers Undo, F6 and Tab reach it, and Undo
  // and "Reopen the task" give back the state before.
  const waiting = "Waiting for the review of your PR. Nothing to do.";
  const finish = async () => {
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Finish the task" }).click();
    await expect(closing).toContainText(/PR #\d+ stays open on Bitbucket\. The app no longer follows it\./);
    await closing.getByRole("button", { name: "Finish the task" }).click();
    await expect(status(page)).toHaveText("Finished. The branches and PRs stay as they are.");
    await expect(primary(page)).toBeFocused();
  };
  await finish();
  await expect(page.getByText(`${JIRA_ISSUE} finished`)).toBeVisible();
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  await page.keyboard.press("F6");
  for (let i = 0; i < 5 && !(await undo.evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(undo).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(status(page)).toHaveText(waiting);
  await expect(primary(page)).toHaveText("Go to the PR");
  await finish();
  await expect(primary(page)).toHaveText("Reopen the task");
  await primary(page).click();
  await expect(status(page)).toHaveText(waiting);
  await finish();
  await expect(primary(page)).toHaveText("Reopen the task");
  expect((await taskRemote()).heads[branch]).toBe(after.heads[branch]);
  expect((await taskRemote()).creates).toHaveLength(1);

  // The Tasks view lists the task with its status.
  await page.getByRole("button", { name: /^Tasks: / }).click();
  await expect(page.locator("[data-row]", { hasText: TITLE })).toContainText("Finished");

  // 8. A second task with the same key (spec.md section 6.16.4). Its base starts at the last pick of the repository. With "task/", the
  // branch of the first task exists on the server: "Continue on" starts selected, and the approval sends the choice.
  const second = await api(page, "POST", "/api/tasks", { project: "PROJ1", repo: "sample-repo-2", key: JIRA_ISSUE });
  expect(second.status).toBe(201);
  await openApp(page, `/tasks/${(second.json as { id: number }).id}`);
  await expect(status(page)).toHaveText(/^\S+ has 2 questions before it writes the plan\.$/, { timeout: 60_000 });
  await page.locator("[data-task-stop]").getByRole("button", { name: "Send answers" }).click();
  await expect(status(page)).toHaveText("The plan is ready: small, 1 PR, about 3 changed lines.", { timeout: 60_000 });
  await expect(base).toHaveValue(BASE);
  await expect(chip(page, "feature/")).toBeChecked();
  await expect(page.getByText("already exists on the server.")).toHaveCount(0);
  await page.locator("label", { has: chip(page, "Other…") }).click();
  await prefix.fill("task/");
  await expect(page.getByText(`${branch} already exists on the server.`)).toBeVisible();
  const keep = page.getByRole("radio", { name: `Continue on ${branch}` });
  await expect(keep).toBeChecked();
  await expect(page.getByText("Build on top of its commits. The app never overwrites them.")).toBeVisible();
  await page.getByRole("radio", { name: `Start a new branch (${branch}-2)` }).check();
  await keep.check();
  const sent = page.waitForRequest((r) => r.method() === "POST" && /\/api\/tasks\/\d+\/plan$/.test(r.url()));
  await primary(page).click();
  expect((await sent).postDataJSON()).toMatchObject({ prefix: "task/", existing: "continue" });
  await expect(page.locator('[aria-current="step"]')).toHaveText("Build", { timeout: 60_000 });
  // The folder of the first task had the branch (spec.md AC-PRG318). The build goes on, and the Log names that folder.
  await page.getByRole("tab", { name: "Log" }).click();
  await expect(page.getByText(`This task continues on ${branch}. The ended task ${JIRA_ISSUE} had that branch`)).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByText("The build stopped")).toHaveCount(0);
});

// docs/plans/review-v2/spec.md section 6.1: an estimate over the line limit leaves large only. A new limit on the plan screen unlocks
// small, "Change size" focuses the size with a visible ring, and the small plan approves.
test("a plan over the line limit: the rule line, Change the limit, then small, Change size, and Approve", async ({ page }) => {
  test.setTimeout(240_000);
  await control("claude", {
    stream: "task",
    spec: { ...SPEC, estimate: { ...SPEC.estimate, lines: 50 } },
    review: { summary: "A small change.", risks: [], questions: [], coverage: NO_COVERAGE, findings: [] },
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
  const path = "/api/repos/PROJ1/sample-repo-2/task-settings";
  const { project: _p, repo: _r, warnedAt: _w, ...rest } = (await api(page, "GET", path)).json as Record<string, unknown>;
  expect((await api(page, "PUT", path, { ...rest, lineBudget: LIMIT })).status).toBe(200);
  await page.reload();

  await buildTask(page, "PROJ1/sample-repo-2");
  await expect(page).toHaveURL(/\/tasks\/\d+$/);
  await expect(status(page)).toHaveText(/^\S+ has 2 questions before it writes the plan\.$/, { timeout: 60_000 });
  await page.locator("[data-task-stop]").getByRole("button", { name: "Send answers" }).click();
  await expect(primary(page)).toHaveText("Approve the plan", { timeout: 60_000 });

  // 1. Only large fits. The rule line explains each disabled size, and the More menu has no "Change size".
  const rules = page.locator("#task-size-rules");
  await expect(rules).toContainText("Only large fits.");
  await expect(rules).toContainText(`Set to large: the estimate is over ${LIMIT} changed lines.`);
  const small = page.getByRole("radio", { name: /^Small: one PR/ });
  await expect(small).toBeDisabled();
  await expect(small).toHaveAttribute("aria-describedby", "task-size-rules");
  await page.getByRole("button", { name: "More actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Edit" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Change size" })).toHaveCount(0);
  // An open menu can miss a key press and later takes the focus back.
  const menu = page.getByRole("menu");
  await expect(async () => {
    if ((await menu.count()) > 0) await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0, { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "More actions" })).toBeFocused();

  // 2. A new limit for this task. Enter in its field saves the limit and does not approve the plan.
  await page.getByRole("button", { name: "Change the limit" }).click();
  const field = page.getByLabel("New line limit for this task");
  await expect(field).toBeFocused();
  await field.fill("100");
  const saved = page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/tasks\/\d+\/limit$/.test(r.url()));
  await field.press("Enter");
  expect((await saved).status()).toBe(200);
  await expect(rules).toHaveCount(0);
  await expect(small).toBeEnabled();
  await expect(page.locator('[aria-current="step"]')).toHaveText("Plan");

  // 3. "Change size" focuses the picked size with a visible ring.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Change size" }).click();
  const large = page.locator("#task-size-large");
  await expect(large).toBeFocused();
  await expect(large).toBeInViewport();
  expect(await large.evaluate((e) => getComputedStyle(e).outlineStyle)).toBe("solid");

  // 4. Small, then the approval goes to the build.
  const sized = page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/tasks\/\d+\/size$/.test(r.url()));
  await page.locator("label", { has: small }).click();
  expect((await sized).status()).toBe(200);
  await expect(small).toBeChecked();
  await taskPrefix(page);
  const approved = page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/tasks\/\d+\/plan$/.test(r.url()));
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();
  expect((await approved).status()).toBe(200);
  await expect(page.locator('[aria-current="step"]')).toHaveText("Build", { timeout: 60_000 });
});

// docs/plans/review-v2/spec.md section 6.17: fixtures/jira/issue.json lists a PNG and a log. The fake Jira serves both.
test("the Build form lists the attachments with boxes and asks the policy question once; each step gets the ticked files", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await control("claude", {
    stream: "task",
    spec: SPEC,
    review: { summary: "A small change.", risks: [], questions: [], coverage: NO_COVERAGE, findings: [] },
  });
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await control("state", { task: true });
  expect((await api(page, "PUT", "/api/settings/jira", { baseUrl: JIRA_URL, token: E2E_JIRA_TOKEN })).status).toBe(200);
  await page.reload();

  // 1. The form: the key and the repository, then "Read the task" reads the summary and the attachments.
  await page.getByRole("button", { name: /^Tasks: / }).click();
  await page.getByRole("button", { name: "Build a Jira task" }).click();
  const form = page.getByRole("form", { name: "Build a Jira task" });
  await form.getByLabel("Jira key").fill(JIRA_ISSUE);
  await pickRepo(form, "PROJ1/sample-repo-2");
  await form.getByRole("button", { name: "Read the task" }).click();
  await expect(form.getByText(TITLE)).toBeVisible();
  const shot = form.getByRole("checkbox", { name: /screenshot\.png/ });
  const log = form.getByRole("checkbox", { name: /sync-worker\.log/ });
  // A new data folder asks before the first tick, so no box starts ticked.
  await expect(shot).not.toBeChecked();
  await expect(log).not.toBeChecked();
  await expect(form.getByRole("button", { name: "Include all" })).toBeVisible();

  // 2. The first tick asks the company AI policy question. The box ticks only after the answer, and the answer is kept.
  await shot.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading")).toHaveText("Include screenshot.png?");
  const include = dialog.getByRole("button", { name: "Include", exact: true });
  await expect(include).toBeDisabled();
  await dialog.getByRole("checkbox", { name: /My company AI policy allows/ }).check();
  const saved = page.waitForResponse((r) => r.request().method() === "PUT" && new URL(r.url()).pathname === "/api/settings");
  await include.click();
  await expect(dialog).toBeHidden();
  expect((await saved).status()).toBe(200);
  await expect(shot).toBeChecked();
  await log.click();
  await expect(log).toBeChecked();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // 3. Build: the app downloads the ticked files into the task, and the interview gets both.
  await form.getByRole("button", { name: "Build this task" }).click();
  await expect(page).toHaveURL(/\/tasks\/\d+$/);
  await expect(status(page)).toHaveText(/^\S+ has 2 questions before it writes the plan\.$/, { timeout: 60_000 });
  const [interview] = await runFiles();
  expect(interview?.attachments).toEqual(["10100.png", "10101.txt"]);
  expect(interview?.task).toContain("- screenshot.png: 2048 bytes, image/png. Included as ./attachments/10100.png.");
  expect((await jiraRequests()).filter((r) => r.includes("/secure/attachment/"))).toEqual([
    "GET /secure/attachment/10100/screenshot.png",
    "GET /secure/attachment/10101/sync-worker.log",
  ]);

  // 4. The Attachments tab: an untick applies from the next step. The spec run after the answers gets the image only.
  await page.getByRole("tab", { name: "Attachments" }).click();
  const panel = page.getByRole("tabpanel");
  await expect(panel.getByRole("checkbox", { name: /screenshot\.png/ })).toBeChecked();
  await panel.getByRole("checkbox", { name: /sync-worker\.log/ }).click();
  await expect(panel.getByRole("checkbox", { name: /sync-worker\.log/ })).not.toBeChecked();
  await expect(panel.getByText(/Downloaded\. \S+ does not get it\./)).toBeVisible();
  await expect(panel.getByText("A change applies from the next step.", { exact: false })).toBeVisible();
  await page.locator("[data-task-stop]").getByRole("button", { name: "Send answers" }).click();
  await expect(status(page)).toHaveText("The plan is ready: small, 1 PR, about 3 changed lines.", { timeout: 60_000 });
  const spec = (await runFiles()).at(-1);
  expect(spec?.attachments).toEqual(["10100.png"]);
  expect(spec?.task).toContain("- sync-worker.log: 512 bytes, text/plain. Not included.");
  // The untick downloaded nothing again.
  expect((await jiraRequests()).filter((r) => r.includes("/secure/attachment/"))).toHaveLength(2);

  // 5. Move up and Move down: the run order is by kind, and the list order inside a kind (task-builder-v2.md section 6.2). A row moves only
  // past a row of its kind. Settings, Repository commands and rules saves the order at once, and the focus stays on the moved row. After a reload, Settings,
  // Repository commands and rules and the plan screen show the saved order.
  const taskPath = new URL(page.url()).pathname;
  const path = "/api/repos/PROJ1/sample-repo-2/task-settings";
  const { project: _p, repo: _r, warnedAt: _w, ...rest } = (await api(page, "GET", path)).json as Record<string, unknown>;
  const version = { id: "cmd1", name: "version", kind: "test", argv: ["bun", "--version"], timeoutSec: 600 };
  const tests = { id: "cmd2", name: "test", kind: "test", argv: ["bun", "test"], timeoutSec: 600 };
  const lint = { id: "cmd3", name: "lint", kind: "lint", argv: ["bun", "--revision"], timeoutSec: 600 };
  expect((await api(page, "PUT", path, { ...rest, commands: [lint, version, tests] })).status).toBe(200);
  const names = () =>
    page.locator("[data-command-row] input[id$='-name']").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  const repoCommands = async () => {
    await openApp(page, "/settings/tasks");
    await page.locator("[data-task-commands='PROJ1/sample-repo-2'] summary").click();
  };
  await repoCommands();
  await expect.poll(names).toEqual(["version", "test", "lint"]);
  await expect(page.getByRole("button", { name: "Move version up" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Move test down" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Move lint up" })).toBeDisabled();
  await page.getByRole("button", { name: "Move version down" }).click();
  await expect.poll(names).toEqual(["test", "version", "lint"]);
  await expect(page.getByRole("button", { name: "Move version up" })).toBeFocused();
  await expect(page.locator("#task-cmd-PROJ1-sample-repo-2-status")).toHaveText("Saved. The next step uses these commands.");
  const order = async () => ((await api(page, "GET", path)).json as { commands: { id: string }[] }).commands.map((c) => c.id);
  expect(await order()).toEqual(["cmd2", "cmd1", "cmd3"]);
  await page.reload();
  await page.locator("[data-task-commands='PROJ1/sample-repo-2'] summary").click();
  await expect.poll(names).toEqual(["test", "version", "lint"]);
  // The plan screen offers the saved commands in the saved order. A move there changes only the plan approval.
  await openApp(page, taskPath);
  await expect(primary(page)).toHaveText("Approve the plan");
  await expect.poll(names).toEqual(["test", "version", "lint"]);
  await page.getByRole("button", { name: "Move version up" }).click();
  await expect.poll(names).toEqual(["version", "test", "lint"]);
  await expect(page.getByRole("button", { name: "Move version down" })).toBeFocused();
  expect(await order()).toEqual(["cmd2", "cmd1", "cmd3"]);
});

test("Settings, Task defaults keeps the branch prefixes in order and refuses a repeat", async ({ page }) => {
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await openApp(page, "/settings/tasks");
  await expect(page.getByRole("heading", { level: 2, name: "Task defaults" })).toBeFocused();
  const rows = page.getByRole("list", { name: "Branch prefixes" }).getByRole("textbox");
  const values = () => rows.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  await expect.poll(values).toEqual(["feature/", "bugfix/", "hotfix/"]);
  await expect(page.getByText("The first prefix starts selected on the plan screen.", { exact: false })).toBeVisible();
  // Move down saves at once, and the focus stays on the moved row.
  await page.getByRole("button", { name: "Move prefix 1 down" }).click();
  await expect.poll(values).toEqual(["bugfix/", "feature/", "hotfix/"]);
  await expect(page.getByRole("button", { name: "Move prefix 2 down" })).toBeFocused();
  await expect(page.locator("#tasks-status")).toHaveText("Saved. New plans offer these prefixes.");
  const saved = async () => ((await api(page, "GET", "/api/settings")).json as { taskBranchPrefixes: string[] }).taskBranchPrefixes;
  expect(await saved()).toEqual(["bugfix/", "feature/", "hotfix/"]);
  // A repeat and an invalid prefix show their sentences and save nothing.
  // The buttons of a row name it too ("Move prefix 4 up"), so the field needs the exact name.
  const fourth = page.getByLabel("Prefix 4", { exact: true });
  await page.getByRole("button", { name: "Add a prefix" }).click();
  await expect(fourth).toBeFocused();
  await expect(page.getByText("Invalid branch prefix.")).toHaveCount(0);
  await fourth.fill("feature/");
  await fourth.blur();
  await expect(page.getByText("This prefix is already in the list.")).toBeVisible();
  await fourth.fill("bad..");
  await fourth.blur();
  await expect(page.getByText("Invalid branch prefix.")).toBeVisible();
  await expect(page.locator("#tasks-status")).toHaveText("A marked prefix is not saved. Fix it to save the list.");
  expect(await saved()).toEqual(["bugfix/", "feature/", "hotfix/"]);
  await fourth.fill("task/");
  await fourth.blur();
  await expect(page.locator("#tasks-status")).toHaveText("Saved. New plans offer these prefixes.");
  expect(await saved()).toEqual(["bugfix/", "feature/", "hotfix/", "task/"]);

  // limits.md decision 3: Run limits. A value out of bounds shows its sentence and saves nothing. A valid value saves by itself.
  const limits = async () => ((await api(page, "GET", "/api/settings")).json as { runLimits: Record<string, number> }).runLimits;
  const turns = page.getByLabel("Session run turns");
  // settings-redesign.md section 2.3: three task limits wait in the closed fold "Advanced limits". The other two stay open.
  const fold = page.locator("[data-advanced-limits]");
  await expect(fold).not.toHaveAttribute("open");
  await expect(turns).toBeHidden();
  await expect(page.getByLabel("Test-fix tries")).toBeVisible();
  await fold.locator("summary").click();
  // spec.md section 6.26, AC-B187.
  await expect(page.getByLabel("Runs at once")).toHaveValue("3");
  // part-session.md section 2.10: the turns of one session run. No run limit can be off.
  await expect(turns).toHaveValue("500");
  await expect(page.getByText("Default 500. From 50 to 1000.", { exact: false })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /^No .* limit$/ })).toHaveCount(0);
  // A typed 0 is no valid number.
  await turns.fill("0");
  await turns.blur();
  await expect(page.getByText("Type a whole number from 50 to 1000.")).toBeVisible();
  await turns.fill("1001");
  await turns.blur();
  await expect(page.getByText("Type a whole number from 50 to 1000.")).toBeVisible();
  await expect(page.locator("#limits-status")).toHaveText("A marked limit is not saved. Fix it to save it.");
  // A closed fold still names its problem.
  await fold.locator("summary").click();
  await expect(fold.locator("summary")).toHaveText("Advanced limits: a marked limit is not saved");
  await fold.locator("summary").click();
  expect((await limits()).sessionTurns).toBe(500);
  await turns.fill("120");
  await turns.blur();
  await expect(page.locator("#limits-status")).toHaveText("Saved. New runs use these limits.");
  await expect(page.getByText("Type a whole number from 50 to 1000.")).toHaveCount(0);
  expect(await limits()).toEqual({
    reviewMinutes: 60,
    interviewRounds: 2,
    testFixTries: 3,
    planTurns: 80,
    runsAtOnce: 3,
    sessionContextCap: 100_000,
    sessionTurns: 120,
  });

  // ps5-plan.md section 4.3, AC-B372: the usage resume switch. Off by default, and a change saves at once. The check shows the saved
  // state, because the switch has no state of its own.
  const usageResume = async () => ((await api(page, "GET", "/api/settings")).json as { usageResume: boolean }).usageResume;
  const usage = page.getByRole("switch", { name: "Resume by itself after a usage limit" });
  await expect(usage).not.toBeChecked();
  await expect(usage).toHaveAttribute("aria-describedby", "usage-resume-help");
  await expect(page.locator("#usage-resume-help")).toHaveText(
    /^Off by default\. When on, a part waits for the reset time that \S+ reports, then goes on once\. A second limit waits for your click\.$/,
  );
  expect(await usageResume()).toBe(false);
  await usage.click();
  await expect(usage).toBeChecked();
  expect(await usageResume()).toBe(true);
  await page.reload();
  await expect(usage).toBeChecked();
  // The keyboard turns it off again, so the later tests run with the default.
  await usage.focus();
  await page.keyboard.press("Space");
  await expect(usage).not.toBeChecked();
  await expect(usage).toBeFocused();
  expect(await usageResume()).toBe(false);
  expect((await limits()).sessionTurns).toBe(120);
});
