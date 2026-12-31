// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/ps6-ps7-plan.md section 4 (PS6-C, AC-B399): PR comments on a task PR in the browser. A small task opens its PR,
// and the reviewer adds two threads. "Sort the comments" runs the reply run, and the Task view lists two groups with verdict and proof. A first send stops,
// and the Tell box stays empty. The groups come back, and a second send goes: Claude fixes one thread and cannot fix the other, which comes back with the
// reason and no choice. The user picks Reply. The task edits, discards, and restores a reply. Its confirm lists each text, refuses after a change of another tab, then pushes and posts all. A post that fails goes out with the next click (task-comments.md section 3.5). No URL outside the app.
// The line of the sort has the time, Log, and Stop, and it stays after a reload (task-comments.md section 3.3).
// The button of the PR opens the task on the sort, and the line under the status names a comment that has to wait (section 15.8).
// The second test (build-record.md BR5) has a submodule PR and a main PR: one sort per PR, one send, and each reply names the commit of
// its own PR. A push that fails posts nothing. The sort pushes back on the submodule comment with an earlier answer, and the user picks Fix, so Claude fixes it (task-comments.md
// section 3.6). The next sort with that answer waits for the user (verdict-talk.md section 3). Then Claude finds a reason against a fix, and Fix
// anyway fixes it (task-comments.md section 3.7).
// The third test (verdict-talk.md, VT4) talks about two verdicts in the task, changes the plan, takes it back, and changes it again. It has a
// second tab with an old state, a reload, and a new message of the reviewer. Then the send and the post go out as in the first test.
// Runs against serve.ts only: the fake Bitbucket, the fake Jira, the fake CLI, and a local git remote.
import { test as base, expect, type Page } from "@playwright/test";
import type { TaskDto } from "../../src/shared/dto";
import {
  APP_PORT,
  buildTask,
  type ClaudeScenario,
  control,
  E2E_JIRA_TOKEN,
  E2E_TOKEN,
  FAKE_URL,
  JIRA_ISSUE,
  JIRA_URL,
  makeClone,
  openApp,
  taskPrComments,
  taskRemote,
  taskRepos,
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
// The reviewer's threads: one asks for a change, one is not valid.
const RENAME = 6000001;
const KEEP = 6000002;
const EXTRA = 6000003;
const LATE = 6000004;
const THREADS = [
  { id: RENAME, text: "Say in the title that it works well." },
  { id: KEEP, text: "Drop the README test. It tests nothing." },
];
const REPLIES = {
  summary: "Two replies.",
  replies: [
    {
      thread: RENAME,
      action: "reply",
      body: "Agreed, I change the title.",
      reason: "The comment asks for a change.",
      evidenceStatus: "code",
      judgement: "valid",
      proof: { path: "README.md", line: 1, quote: "# Sample works" },
      group: 1,
    },
    {
      thread: KEEP,
      action: "reply",
      body: "The test checks the title.",
      reason: "The test has a purpose.",
      evidenceStatus: "code",
      judgement: "invalid",
      group: 2,
    },
  ],
  coverage: NO_COVERAGE,
};
// The first sort: the second thread needs the user's decision, so its group starts with no choice.
const DECISION = {
  ...REPLIES,
  replies: REPLIES.replies.map((r) => (r.thread === KEEP ? { ...r, judgement: "decision", body: "Keep the test, or drop it?" } : r)),
};
// The sort of a comment that came after the first sort.
const SECOND = {
  ...REPLIES,
  summary: "One reply.",
  replies: [
    { thread: EXTRA, action: "reply", body: "It runs once.", reason: "Asked.", evidenceStatus: "code", judgement: "question", group: 1 },
  ],
};
const POINTS = {
  summary: "Changed the title.",
  done: true,
  tests: [],
  question: null,
  specChange: "",
  notes: [],
  coverage: NO_COVERAGE,
  points: [
    { id: RENAME, verdict: "fixed", reason: "The title now says that it works well.", why: null, cite: "" },
    { id: KEEP, verdict: "cannot", reason: "The checks need this test.", why: null, cite: "" },
  ],
};
const WELL = { writes: [{ path: "repo/README.md", text: "# Sample works well\n" }], implement: POINTS };
const CLAUDE = {
  stream: "task",
  spec: SPEC,
  replies: REPLIES,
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
    // The first comment run runs until Stop, if its CLI starts at all.
    "implement:comments": [{ hang: true }],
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
// An open talk has its own main button.
const primary = (page: Page) => page.locator("[data-primary]:not([data-talk] *)");
const groups = (page: Page) => page.locator("[data-comment-groups] [data-group]");
const more = async (page: Page, item: string) => {
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: item }).click();
};
const row = (page: Page, id: number) => page.locator(`[data-comment-groups] [data-thread="${id}"]`);
async function openThread(page: Page, id: number) {
  const head = page.locator(`#th-${id}`);
  await expect(async () => {
    if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
    await expect(head).toHaveAttribute("aria-expanded", "true", { timeout: 1000 });
  }).toPass();
}

// Builds the small task of SPEC and opens its PR. The answer is the branch.
async function openSmallPr(page: Page): Promise<string> {
  await buildTask(page, "PROJ1/sample-repo-2");
  await expect(status(page)).toHaveText(/^\S+ has 2 questions before it writes the plan\.$/, { timeout: 60_000 });
  await page.locator("[data-task-stop]").getByRole("button", { name: "Send answers" }).click();
  await expect(status(page)).toHaveText("The plan is ready: small, 1 PR, about 5 changed lines.", { timeout: 60_000 });
  // The fake remote has a branch "feature", so the task branch takes the prefix "task/" (the reset removes those branches).
  await page.locator("label", { has: page.getByRole("radio", { name: "Other…", exact: true }) }).click();
  await page.getByLabel("Prefix", { exact: true }).fill("task/");
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();
  await expect(status(page)).toHaveText(/^Your change is ready(: [^.]+)?\.$/, { timeout: 180_000 });
  await primary(page).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Push and open PR" }).click();
  await expect(dialog).toBeHidden();
  await expect(status(page)).toHaveText("Waiting for the review of your PR. Nothing to do.");
  const branch = Object.keys((await taskRemote()).heads).find((b) => b.startsWith("task/ABC-42-")) as string;
  expect(branch).toBeTruthy();
  return branch;
}

test("PR comments of a task PR: sort, send, a stopped run keeps the Tell box empty, then a fix and the reply of a comment that Claude could not fix post after the push", async ({
  page,
}) => {
  test.setTimeout(600_000);
  await control("claude", { ...CLAUDE, replies: DECISION });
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

  // 1. Build the small task and open its PR.
  const branch = await openSmallPr(page);

  // 2. The reviewer adds two threads. The row offers "Sort the comments" (AC-B398).
  await taskPrComments(THREADS);
  await expect(status(page)).toHaveText("2 comments on the PR wait for you.", { timeout: 60_000 });
  await expect(page.locator("#rows [aria-current]")).toContainText("Needs you: 2 comments");
  await expect(primary(page)).toHaveCount(1);
  await expect(primary(page)).toHaveText("Sort the comments");
  await expect(page.locator("#task-comments-line")).toHaveCount(0);

  // build-record.md section 15.8: one click on the PR opens the task and starts the sort. A double click starts one run.
  await more(page, "Go to the PR");
  const inTask = page.locator("#fix-btn");
  await expect(inTask).toHaveAccessibleName("Judge comments, 2 comments wait for you", { timeout: 30_000 });
  const own = ((await api(page, "GET", "/api/prs")).json as { id: number; sourceBranch: string }[]).find((p) => p.sourceBranch === branch);
  const sortRuns = async () =>
    ((await api(page, "GET", `/api/prs/${own?.id}/runs`)).json as { kind: string }[]).filter((r) => r.kind === "reply").length;
  expect(await sortRuns()).toBe(0);
  await control("claude", { ...CLAUDE, stream: "tree", seq: { reply: [{ delayMs: 300, hang: true }] } });
  // This sort writes one event each 300 ms and then runs until Stop.
  await inTask.dblclick();
  await page.waitForURL(/\/tasks\/\d+$/);

  // task-comments.md section 3.3: the line of the sort comes from the server. Its Log follows the run, and a reload keeps the line.
  const line = page.locator("[data-sort]");
  await expect(line).toContainText(/\S+ sorts 2 comments·\d+s/, { timeout: 60_000 });
  await expect(status(page)).toHaveText(/^Nothing to do while \S+ sorts the comments\.$/);
  await expect(primary(page)).toHaveCount(0);
  await expect(page.locator("#rows [aria-current]")).toContainText("Working on the PR");
  await line.getByRole("button", { name: "Log" }).click();
  const events = page.locator("#run-log").getByRole("list", { name: "Tool calls" }).getByRole("listitem");
  // The app prepares the run for about 3 s before the first event, and longer on a busy PC.
  await expect(events.first()).toContainText("Read", { timeout: 30_000 });
  const seen = await events.count();
  await expect.poll(() => events.count(), { timeout: 30_000 }).toBeGreaterThan(seen);
  await page.keyboard.press("Escape");
  await expect(page.locator("#run-log")).toBeHidden();
  await expect(line.getByRole("button", { name: "Log" })).toBeFocused();
  await page.reload();
  await expect(line).toContainText("sorts 2 comments");
  await more(page, "Go to the PR");
  await expect(inTask).toHaveAccessibleName("Comments in the task, 2 comments wait for you", { timeout: 30_000 });
  await inTask.click();
  await page.waitForURL(/\/tasks\/\d+$/);
  await expect(line).toContainText("sorts 2 comments");
  expect(await sortRuns()).toBe(1);

  // Stop brings the button back, and the focus goes to the status. The Log tab keeps the log of the stopped sort.
  await line.getByRole("button", { name: "Stop" }).click();
  await expect(primary(page)).toHaveText("Sort the comments", { timeout: 30_000 });
  await expect(line).toHaveCount(0);
  await expect(status(page)).toBeFocused();
  await page.getByRole("tab", { name: "Log" }).click();
  const sorts = page.getByRole("list", { name: "Sorts of the PR comments, newest first" }).getByRole("listitem");
  await expect(sorts).toHaveCount(1);
  await expect(sorts.first()).toContainText(/Sort of 2 comments.*Stopped\./);
  await sorts.first().getByRole("button", { name: "Run log" }).click();
  await expect(events.first()).toBeVisible();
  await page.keyboard.press("Escape");
  await control("claude", { ...CLAUDE, replies: DECISION });
  await primary(page).click();

  // 3. The sort lists one group per cause with the defaults: Fix for valid, and no choice for a comment that needs the user's
  // decision. Each comment shows its verdict word and the state of its proof.
  await expect(status(page)).toHaveText("1 group to fix, 1 to decide.", { timeout: 120_000 });
  expect(await sortRuns()).toBe(2);
  await expect(page.locator("#rows [aria-current]")).toContainText("Needs you: 2 comment groups");
  await expect(groups(page)).toHaveCount(2);
  // The user decides on the comment of the reviewer, so each row shows it before the draft.
  await expect(groups(page).first().locator("[data-thread]")).toContainText(THREADS[0]?.text as string);
  await expect(groups(page).nth(1).locator("[data-thread]")).toContainText(THREADS[1]?.text as string);
  await expect(groups(page).first().locator("[data-sort-draft]")).toContainText("Reply draft:Agreed, I change the title.");
  await expect(groups(page).first().locator("[data-verdict]")).toHaveText("Valid");
  await expect(groups(page).first()).toContainText("Quote found at README.md:1");
  await expect(groups(page).nth(1).locator("[data-verdict]")).toHaveText("Needs your decision");
  await expect(groups(page).nth(1)).not.toContainText("Proof not found");
  await expect(groups(page).first().getByRole("button", { name: "Fix", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(groups(page).nth(1).locator('[aria-pressed="true"]')).toHaveCount(0);
  await expect(primary(page)).toHaveText(/^Send 1 group to \S+$/);
  // The user decides to send the second group to Claude too. A reload keeps the choice.
  await groups(page).nth(1).getByRole("button", { name: "Fix", exact: true }).click();
  await expect(status(page)).toHaveText("2 groups to fix.");
  await page.reload();
  await expect(status(page)).toHaveText("2 groups to fix.", { timeout: 30_000 });
  await expect(primary(page)).toHaveText(/^Send 2 groups to \S+$/);

  // A comment that arrives now sorts beside the groups. The groups and the choice of the user stay.
  await control("claude", { ...CLAUDE, replies: SECOND });
  await taskPrComments([...THREADS, { id: EXTRA, text: "How often does this test run?" }]);
  await page.getByRole("button", { name: "Sort 1 new comment" }).click({ timeout: 60_000 });
  await expect(status(page)).toHaveText("2 groups to fix, 1 to answer.", { timeout: 60_000 });
  await expect(groups(page)).toHaveCount(3);
  await expect(groups(page).nth(1).getByRole("button", { name: "Fix", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(primary(page)).toHaveText(/^Send 2 groups to \S+$/);
  await control("claude", { ...CLAUDE, replies: DECISION });

  // Discard folds the row, and Restore brings it back. Edit makes the text of the user the final reply. The focus stays on the row.
  await row(page, EXTRA).getByRole("button", { name: "Discard" }).click();
  await expect(row(page, EXTRA)).toContainText("You discarded the reply.");
  await expect(row(page, EXTRA)).toBeFocused();
  await expect(status(page)).toHaveText("2 groups to fix.");
  await row(page, EXTRA).getByRole("button", { name: "Restore" }).click();
  await expect(status(page)).toHaveText("2 groups to fix, 1 to answer.");
  await row(page, EXTRA).getByRole("button", { name: "Edit" }).click();
  await page.getByRole("textbox", { name: "Edit the reply" }).fill("It runs once per push.");
  await row(page, EXTRA).getByRole("button", { name: "Save" }).click();
  await expect(row(page, EXTRA)).toContainText("Final reply:It runs once per push.");
  await expect(row(page, EXTRA)).toBeFocused();
  await expect(status(page)).toHaveText("2 groups to fix. 1 reply waits.");
  await expect(groups(page)).toHaveCount(2);

  // 4. The first send runs until Stop. The Tell box stays empty: the comments are no text of the user.
  await primary(page).click();
  await expect(status(page)).toHaveText(/^\S+ works on the PR comments for your change\.$/, { timeout: 60_000 });
  await more(page, "Stop");
  // AC-B521: the groups are back without a second sort. After a reload both groups are still Fix.
  await expect(status(page)).toHaveText("2 groups to fix. 1 reply waits.", { timeout: 60_000 });
  await expect(page.locator("[data-send]").first()).toContainText("Stopped");
  await openApp(page, new URL(page.url()).pathname);
  await expect(status(page)).toHaveText("2 groups to fix. 1 reply waits.", { timeout: 30_000 });
  await expect(groups(page)).toHaveCount(2);
  expect(await sortRuns()).toBe(3);
  const box = page.getByRole("form", { name: /^Tell \S+$/ });
  await expect(box.getByRole("textbox", { name: /^Tell \S+$/ })).toHaveValue("");
  expect((await taskRemote()).heads[branch]).toBeTruthy();

  // 5. Send again. Claude fixes one thread and cannot fix the other. The commit and the own review follow.
  await control("claude", { ...CLAUDE, seq: { ...CLAUDE.seq, "implement:comments": [WELL, WELL] } });
  const pushed = (await taskRemote()).heads[branch];
  await primary(page).click();
  await expect(status(page)).toHaveText("Your change has new commits that are not on the server yet. 2 replies wait.", {
    timeout: 180_000,
  });
  await expect(primary(page)).toHaveText("Push and post 2 replies");
  await page.getByRole("tab", { name: "Log" }).click();
  await expect(page.locator("[data-send]").first()).toContainText("PR comments");
  await expect(page.locator("[data-send]").first()).toContainText("Comments: 1 fixed, 1 not possible.");
  expect((await taskRemote()).heads[branch]).toBe(pushed);
  // The other comment is back with the reason, the draft of the sort, and no choice. The page held Fix for it. The user picks Reply.
  const failed = groups(page).filter({ hasText: THREADS[1]?.text as string });
  await expect(failed).toContainText(/\S+ could not fix this: The checks need this test\./);
  await expect(failed.locator("[data-sort-draft]")).toHaveText("Reply draft:Keep the test, or drop it?");
  await expect(failed.locator('[aria-pressed="true"]')).toHaveCount(0);
  await failed.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(status(page)).toHaveText("Your change has new commits that are not on the server yet. 3 replies wait.");
  await expect(row(page, RENAME)).toContainText(
    /Final reply:Agreed, I change the title\.\s+Fixed in [0-9a-f]{7,}: The title now says that it works well\./,
  );
  // A comment that arrives now can sort beside the push.
  await taskPrComments([...THREADS, { id: EXTRA, text: "How often does this test run?" }, { id: LATE, text: "Name the owner too." }]);
  await expect(page.getByRole("button", { name: "Sort 1 new comment" })).toBeVisible({ timeout: 60_000 });

  // 6. The PR view opens the task at one comment (AC-B397). The choice of the task stays.
  // task-comments.md section 3.8: the PR shows each reply without controls, and only the task counts and posts it.
  await more(page, "Go to the PR");
  await expect(inTask).toHaveAccessibleName(/, 4 comments wait for you$/, { timeout: 30_000 });
  await openThread(page, KEEP);
  const card = page.locator(`#t-${KEEP} [data-item]`);
  await expect(card).toContainText("Keep the test, or drop it?");
  await expect(card).toContainText(/Task ABC-\d+ handles this comment\./);
  for (const name of ["Accept", "Edit", "Discard", "Draft reply"])
    await expect(page.locator(`#t-${KEEP}`).getByRole("button", { name, exact: true })).toHaveCount(0);
  await expect(card.getByRole("checkbox")).toHaveCount(0);
  await expect(page.locator("#rows [aria-current]")).not.toContainText("to check");
  await expect(page.getByRole("button", { name: /^(Check \d+ draft|Accept \d+ repl|Post \d+)/ })).toHaveCount(0);
  const land = card.getByRole("button", { name: "Open in the task" });
  await land.focus();
  await page.keyboard.press("a");
  await expect(page.getByText(/^Task ABC-\d+ handles this comment\. Use “Open in the task”\.$/)).toBeVisible();
  await expect(land).toBeFocused();
  await land.click();
  await page.waitForURL(/\/tasks\/\d+$/);
  await expect(row(page, KEEP)).toBeFocused();
  await expect(row(page, KEEP)).toBeInViewport();
  await expect(primary(page)).toHaveText("Push and post 3 replies", { timeout: 30_000 });

  // Fix in a thread opens the task at its comment too.
  await more(page, "Go to the PR");
  await openThread(page, KEEP);
  await page.locator(`#t-${KEEP}`).getByRole("button", { name: "Fix", exact: true }).click();
  await page.waitForURL(/\/tasks\/\d+$/);
  await expect(row(page, KEEP)).toBeFocused();
  await expect(primary(page)).toHaveText("Push and post 3 replies", { timeout: 30_000 });

  // The resolve box of a row: the focus stays on it, the confirm names the resolve, and the box goes back.
  const tick = row(page, EXTRA).getByRole("checkbox", { name: "Resolve after posting" });
  await tick.focus();
  await page.keyboard.press("Space");
  await expect(tick).toBeChecked();
  await expect(tick).toBeEnabled();
  await expect(tick).toBeFocused();
  await primary(page).click();
  const named = page.getByRole("dialog", { name: `Push to ${branch} and post 3 replies?` });
  await expect(named.getByRole("listitem").filter({ hasText: "It runs once per push." })).toContainText(
    "Resolves the thread after the post.",
  );
  await page.keyboard.press("Escape");
  await expect(named).toBeHidden();
  await tick.click();
  await expect(tick).not.toBeChecked();
  await expect(tick).toBeEnabled();

  // 7. One confirm lists each reply as it posts (AC-B395). Another tab edits a reply behind the confirm: nothing goes out.
  await primary(page).click();
  const confirm = page.getByRole("dialog", { name: `Push to ${branch} and post 3 replies?` });
  const listed = confirm.getByRole("list", { name: "Replies" }).getByRole("listitem");
  await expect(listed).toHaveCount(3);
  await expect(listed.filter({ hasText: "Keep the test, or drop it?" })).toContainText(/PR #\d+ of PROJ1\/sample-repo-2, /);
  await expect(listed.filter({ hasText: "It runs once per push." })).toHaveCount(1);
  await expect(listed.filter({ hasText: /Fixed in [0-9a-f]{7,}: / })).toHaveCount(1);
  const taskOf = async () => (await api(page, "GET", `/api${new URL(page.url()).pathname}`)).json as TaskDto;
  const drafts = (await taskOf()).parts[0]?.comments?.[0]?.groups.flatMap((g) => g.threads) ?? [];
  const extra = drafts.find((x) => x.thread === EXTRA)?.draft;
  const edited = await api(page, "POST", `/api/items/${extra?.id}`, {
    action: "edit",
    revision: extra?.revision,
    body: "It runs twice per push.",
  });
  expect(edited.status).toBe(200);
  await confirm.getByRole("button", { name: "Push and post" }).click();
  await expect(page.getByRole("alert")).toHaveText(/: The reply changed\. Nothing was pushed or posted\. Check the replies again\.$/);
  await expect(row(page, EXTRA)).toContainText("It runs twice per push.");
  expect((await taskRemote()).heads[branch]).toBe(pushed);
  expect(await taskPrComments()).toEqual([]);

  // 8. The next confirm shows the new text. The server refuses one post: the others go out, and the next click posts only that one.
  await taskPrComments(undefined, undefined, 403);
  await primary(page).click();
  await expect(listed.filter({ hasText: "It runs twice per push." })).toHaveCount(1);
  await confirm.getByRole("button", { name: "Push and post" }).click();
  await expect.poll(async () => (await taskPrComments()).length, { timeout: 60_000 }).toBe(2);
  expect((await taskRemote()).heads[branch]).not.toBe(pushed);
  await expect(page.locator('[data-comment-groups] [data-state="failed"]')).toContainText("This reply did not go out: ", {
    timeout: 30_000,
  });
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(primary(page)).toHaveText("Post 1 reply");
  await primary(page).click();
  const again = page.getByRole("dialog", { name: "Post 1 reply?" });
  await expect(again.getByRole("list", { name: "Replies" }).getByRole("listitem")).toHaveCount(1);
  await again.getByRole("button", { name: "Post", exact: true }).click();
  await expect.poll(async () => (await taskPrComments()).length, { timeout: 60_000 }).toBe(3);
  await expect(primary(page)).toHaveText("Sort the comments", { timeout: 30_000 });
  const bodies = await taskPrComments();
  expect(bodies.map((b) => b.parent?.id).sort()).toEqual([RENAME, KEEP, EXTRA].sort());
  expect(bodies.find((b) => b.parent?.id === RENAME)?.text).toMatch(/Fixed in [0-9a-f]{7,}: /);
  expect(bodies.find((b) => b.parent?.id === EXTRA)?.text).toContain("It runs twice per push.");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

// ---------- A submodule PR and a main PR (docs/plans/review-v2/build-record.md section 15, BR5) ----------

const LIB_SPEC = {
  ...SPEC,
  title: "Set the lib value",
  estimate: { parts: 1, lines: 6, files: 2, modules: ["lib"], db: false, api: false, unknowns: [] },
  map: [{ path: "lib/lib.c", line: 1, symbol: "lib", kind: "change", what: "The lib value." }],
  change: "Set the lib value to 2.",
  parts: [
    {
      n: 1,
      kind: "part",
      title: "Lib value",
      goal: "lib.c sets the value 2.",
      lines: 6,
      acceptance: [{ id: "A1", text: "lib.c sets the value 2." }],
      tests: [{ test: "tests/lib.test.ts", proves: ["A1"] }],
      tasks: [{ id: "T1", title: "Set the lib value", files: ["lib/lib.c"], run: ["tests/lib.test.ts"], done: "The lib test passes." }],
    },
  ],
};
const LIB_TEST = `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
test("lib sets the value 2", () => expect(readFileSync("lib/lib.c", "utf8")).toContain("lib = 2"));
`;
// Both PRs hold a comment with the same ID.
const SAME = 6000003;
const LIB_ASK = "Say in a comment what the value means.";
const APP_ASK = "Take the lib that explains its value.";
const oneReply = (body: string, o: object = {}) => ({
  summary: "One reply.",
  replies: [
    {
      thread: SAME,
      action: "reply",
      body,
      reason: "The comment asks for a change.",
      evidenceStatus: "code",
      judgement: "valid",
      group: 1,
      ...o,
    },
  ],
  coverage: NO_COVERAGE,
});
// The answer that "Send answers" sends for the first question of the interview.
const EARLIER = { source: "answers", quote: "Keep it. No change for callers." };
const LONG = 6000004;
const LONG_ASK = "Write the comment on its own line.";
const PUSH_BACK = oneReply("The value needs no comment.", {
  judgement: "invalid",
  basis: EARLIER,
  proof: { path: "lib.c", line: 1, quote: "int lib = 2; // the lib value" },
});
const LIB_CLAUDE = {
  stream: "task",
  spec: LIB_SPEC,
  review: { summary: "A small change.", risks: [], questions: [], coverage: NO_COVERAGE, findings: [] },
  // The two sorts can run at the same time, so the comment text selects the result.
  match: [
    { when: LIB_ASK, seq: { reply: [{ replies: PUSH_BACK }] } },
    { when: APP_ASK, seq: { reply: [{ replies: oneReply("Agreed, I move the pin.") }] } },
  ],
  seq: {
    "implement:build": [
      {
        writes: [
          { path: "repo/tests/lib.test.ts", text: LIB_TEST },
          { path: "repo/lib/lib.c", text: "int lib = 2; // the lib value\n" },
        ],
        ticks: { path: "*", ids: ["*"] },
      },
    ],
    // comments.md gives the comment of the second PR the next free number.
    "implement:comments": [
      {
        writes: [{ path: "repo/lib/lib.c", text: "int lib = 2; /* two locks */\n" }],
        implement: {
          ...POINTS,
          points: [
            { id: SAME, verdict: "fixed", reason: "The value has a comment.", why: null, cite: "" },
            { id: SAME + 1, verdict: "fixed", reason: "The pin has the comment.", why: null, cite: "" },
          ],
        },
      },
    ],
  },
} satisfies ClaudeScenario;

test("a task with a submodule PR: the comments of both PRs sort, go to Claude once, and post with the commit of their own PR", async ({
  page,
}) => {
  test.setTimeout(600_000);
  await control("claude", LIB_CLAUDE);
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  expect((await api(page, "PUT", "/api/settings/jira", { baseUrl: JIRA_URL, token: E2E_JIRA_TOKEN })).status).toBe(200);
  await taskRepos({ clone: true });

  // 1. Build the task and open both PRs.
  const created = await api(page, "POST", "/api/tasks", { project: "PROJ1", repo: "app", key: JIRA_ISSUE });
  expect(created.status).toBe(201);
  const taskPath = `/tasks/${(created.json as { id: number }).id}`;
  await openApp(page, taskPath);
  await expect(status(page)).toHaveText(/^\S+ has 2 questions before it writes the plan\.$/, { timeout: 60_000 });
  await page.locator("[data-task-stop]").getByRole("button", { name: "Send answers" }).click();
  await expect(status(page)).toHaveText(/^The plan is ready: small, /, { timeout: 60_000 });
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();
  await expect(status(page)).toHaveText(/^Your change in 2 repositories is ready(: [^.]+)?\.$/, { timeout: 180_000 });
  await primary(page).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator('[data-pr-text="done"]')).toHaveCount(2, { timeout: 60_000 });
  await dialog.getByRole("button", { name: "Push and open 2 PRs" }).click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });
  await expect(status(page)).toHaveText(/^All 2 PRs are open\./);
  const { heads: opened, prs } = await taskRepos();
  // The fake server counts its PR numbers on over the test files and the retries.
  const LIB = `PR #${prs.lib[0]?.id} of PROJ1/lib`;
  const MAIN = `PR #${prs.app[0]?.id} of PROJ1/app`;
  const branch = Object.keys(opened.lib).find((b) => b !== "main") as string;

  // 2. AC-B515: the reviewer comments on both PRs, and the row names each PR.
  await taskPrComments([{ id: SAME, text: LIB_ASK }], "lib");
  await taskPrComments([{ id: SAME, text: APP_ASK }], "app");
  await expect(status(page)).toHaveText(`1 comment on ${LIB} and 1 comment on ${MAIN} wait for you.`, { timeout: 60_000 });
  await expect(page.locator("#rows [aria-current]")).toContainText("Needs you: 2 comments");

  // 3. One click on the main PR sorts both PRs. Each PR has its own heading, the submodule first. The focus moves to the next step.
  await more(page, `Go to ${MAIN}`);
  await expect(page.locator("#fix-btn")).toHaveAccessibleName("Judge comments, 1 comment waits for you", { timeout: 30_000 });
  await page.locator("#fix-btn").click();
  await expect(status(page)).toHaveText("1 group to fix, 1 to answer.", { timeout: 120_000 });
  await expect(primary(page)).toBeFocused();
  await expect(page.locator("#rows [aria-current]")).toContainText("Needs you: 2 comment groups");
  await expect(page.locator("[data-comment-groups]").getByRole("heading", { level: 3 })).toHaveText([
    `Sorted comments of ${LIB}`,
    `Sorted comments of ${MAIN}`,
  ]);
  await expect(groups(page).first()).toContainText("The value needs no comment.");
  await expect(groups(page).nth(1)).toContainText("Agreed, I move the pin.");

  // The sort answers the submodule comment with a push-back. The user picks Fix.
  await expect(groups(page).first().getByRole("button", { name: "Reply", exact: true })).toHaveAttribute("aria-pressed", "true");
  await groups(page).first().getByRole("button", { name: "Fix", exact: true }).click();
  await expect(status(page)).toHaveText("2 groups to fix.");
  await expect(groups(page).first()).toContainText(
    /Fix goes against your earlier answer\. \S+ gets your choice as a change of that answer\./,
  );

  // 4. AC-B516: one send fixes both comments. Nothing leaves the machine.
  await expect(primary(page)).toHaveText(/^Send 2 groups to \S+$/);
  await primary(page).click();
  await expect(status(page)).toHaveText("Your change has new commits that are not on the server yet. 2 replies wait.", {
    timeout: 180_000,
  });
  expect((await taskRepos()).heads).toEqual(opened);

  // 5. AC-B517: the final reply of each PR. The text of the push-back would contradict the fix, so it is gone.
  const lists = page.locator("[data-comment-groups]");
  await expect(lists.first()).toContainText(/Final reply:Fixed in [0-9a-f]{7,}: The value has a comment\./);
  await expect(lists.nth(1)).toContainText(/Final reply:Agreed, I move the pin\.\s+Fixed in [0-9a-f]{7,}: The pin has the comment\./);
  await expect(lists.first()).not.toContainText("needs no comment");

  // 6. AC-B518: the push of the main repository fails after the push of the submodule. No reply posts on any PR.
  await taskRepos({ denyPush: "app" });
  await primary(page).click();
  const confirm = page.getByRole("dialog", { name: `Push to ${branch} and post 2 replies?` });
  await expect(confirm.getByRole("list", { name: "Replies" }).getByRole("listitem")).toContainText([`${LIB}, `, `${MAIN}, `]);
  await confirm.getByRole("button", { name: "Push and post" }).click();
  await expect(page.getByRole("alert")).toHaveText(/ No reply was posted\.$/, { timeout: 60_000 });
  expect([...(await taskPrComments(undefined, "lib")), ...(await taskPrComments(undefined, "app"))]).toEqual([]);
  expect((await taskRepos()).heads.app).toEqual(opened.app);
  await expect(status(page)).toHaveText("Your change has new commits that are not on the server yet. 2 replies wait.");

  // The same button pushes the rest, then posts each reply on its own PR.
  await taskRepos({ denyPush: null });
  await primary(page).click();
  await confirm.getByRole("button", { name: "Push and post" }).click();
  await expect.poll(async () => (await taskPrComments(undefined, "lib")).length, { timeout: 60_000 }).toBe(1);
  await expect.poll(async () => (await taskPrComments(undefined, "app")).length, { timeout: 60_000 }).toBe(1);
  const pushed = (await taskRepos()).heads;
  for (const repo of ["lib", "app"] as const) {
    const [body] = await taskPrComments(undefined, repo);
    expect(body?.parent?.id).toBe(SAME);
    const short = /Fixed in ([0-9a-f]{7,}): /.exec(body?.text ?? "")?.[1] as string;
    expect(pushed[repo][branch]?.startsWith(short)).toBe(true);
    expect(pushed[repo][branch]).not.toBe(opened[repo][branch]);
  }

  // 7. The next sort pushes back with the replaced answer: the row says so, and no choice is pressed.
  const point = (verdict: string, reason: string, o: object = {}) => ({
    ...POINTS,
    points: [{ id: LONG, verdict, reason, why: null, cite: "", ...o }],
  });
  await control("claude", {
    ...LIB_CLAUDE,
    match: [
      {
        when: LONG_ASK,
        seq: { reply: [{ replies: oneReply("One line is enough.", { thread: LONG, judgement: "invalid", basis: EARLIER }) }] },
      },
    ],
    seq: {
      "implement:comments": [
        // The count goes on from the first send.
        ...LIB_CLAUDE.seq["implement:comments"],
        { implement: point("objection", "A tool reads this line.", { cite: "lib/lib.c:1", quote: "int lib = 2; /* two locks */" }) },
        {
          writes: [{ path: "repo/lib/lib.c", text: "/* two locks */\nint lib = 2;\n" }],
          implement: point("fixed", "The comment has its own line."),
        },
      ],
    },
  });
  await taskPrComments(
    [
      { id: SAME, text: LIB_ASK },
      { id: LONG, text: LONG_ASK },
    ],
    "lib",
  );
  await expect(primary(page)).toHaveText("Sort the comments", { timeout: 60_000 });
  await primary(page).click();
  await expect(status(page)).toHaveText("1 comment needs your decision.", { timeout: 120_000 });
  const last = groups(page).first();
  await expect(last).toContainText(/You changed this answer on [^.]+\. \S+ used the old one\./);
  await expect(last.locator('[aria-pressed="true"]')).toHaveCount(0);
  await last.getByRole("button", { name: "Fix", exact: true }).click();
  await primary(page).click();

  // 8. Claude found a reason against this fix. The user reads it and chooses Fix anyway.
  await expect(last).toContainText(/\S+ found a reason against this fix: A tool reads this line\./, { timeout: 180_000 });
  await expect(last.locator("[data-objection]")).toHaveText("lib/lib.c:1: “int lib = 2; /* two locks */”");
  await expect(status(page)).toHaveText("1 comment needs your decision.");
  await expect(last.getByRole("button", { name: "Use the reply" })).toBeVisible();
  await expect(last.locator('[aria-pressed="true"]')).toHaveCount(0);
  expect((await taskRepos()).heads).toEqual(pushed);
  await last.getByRole("button", { name: "Fix anyway" }).click();
  await expect(primary(page)).toHaveText(/^Send 1 group to \S+$/);
  await primary(page).click();
  await expect(status(page)).toHaveText("Your change has new commits that are not on the server yet. 1 reply waits.", {
    timeout: 180_000,
  });
  // The newest change of the earlier answer stays in the task with its source.
  await page.getByRole("tab", { name: "Questions" }).click();
  await expect(page.getByText(/thread 6000004, .*Your earlier answer says: “Keep it\. No change for callers\.”\./).first()).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

// ---------- The talk about a verdict (docs/plans/review-v2/verdict-talk.md, VT4) ----------

const PLAN_LINE = "The README title contains works.";
const PLAN_NOW = "The README title contains works well.";
// The plan backs the first push-back. The second one has no basis.
const PUSH_BACKS = {
  ...REPLIES,
  replies: [
    { ...REPLIES.replies[0], judgement: "invalid", body: "The plan asks for works only.", basis: { source: "plan", quote: PLAN_LINE } },
    REPLIES.replies[1],
  ],
};
const talkResult = (body: string, plan: object | null) => ({
  answer: "The plan leaves out what the reviewer needs.",
  reason: "The title says too little.",
  revision: { judgement: "valid", body, proof: { path: "README.md", line: 1, quote: "# Sample works" }, basis: null },
  plan,
  coverage: NO_COVERAGE,
  notes: [],
  cites: [],
});
const WRONG_PLAN = { quote: PLAN_LINE, now: PLAN_NOW };
const talkOf = (page: Page, id: number) => ({
  link: row(page, id).getByRole("button", { name: "Ask Claude about this" }),
  box: row(page, id).getByRole("textbox", { name: "Ask why, push back, or add context" }),
  turns: row(page, id).locator("[data-turn]"),
  proposal: row(page, id).locator("[data-revision]"),
  change: row(page, id).locator("[data-plan-change]"),
  button: (name: string) => row(page, id).getByRole("button", { name, exact: true }),
});

test("Ask Claude about a verdict in the task: two talks, a change of the plan with Undo, a second tab, a new message, then Send and Push and post", async ({
  page,
}) => {
  test.setTimeout(600_000);
  page.setDefaultTimeout(60_000);
  await control("claude", { ...CLAUDE, replies: PUSH_BACKS });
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
  const branch = await openSmallPr(page);
  const opened = (await taskRemote()).heads[branch];
  await taskPrComments(THREADS);
  await expect(primary(page)).toHaveText("Sort the comments", { timeout: 60_000 });
  await primary(page).click();
  const plan = talkOf(page, RENAME);
  const keep = talkOf(page, KEEP);
  const planRow = row(page, RENAME);
  const groupOf = (id: number) => groups(page).filter({ has: page.locator(`[data-thread="${id}"]`) });
  const pressed = (id: number) => groupOf(id).locator('[aria-pressed="true"]');

  // 1. The push-back that rests on the plan starts with no choice. The question about the plan goes out with one click.
  await expect(planRow).toContainText("This push-back rests on the plan. Check it before you choose.", { timeout: 120_000 });
  await expect(groupOf(RENAME)).toHaveCount(1);
  await expect(pressed(RENAME)).toHaveCount(0);
  await expect(keep.link).toBeVisible();
  await expect(keep.button("Is the plan wrong here?")).toHaveCount(0);
  await control("claude", { ...CLAUDE, stream: "tree", hang: true });
  await plan.button("Is the plan wrong here?").click();
  await expect(plan.box).toBeFocused();
  await expect(plan.box).toHaveValue("");
  await expect(plan.turns).toContainText("Is the plan wrong here?");
  await expect(plan.turns).toContainText("Claude is reading the code.");
  await expect(plan.turns.getByRole("button", { name: "Cancel" })).toBeVisible();
  await plan.box.fill("The owner asked for more.");

  // 2. Key t opens the second talk. Both run, and each box keeps its own text, also after a reload.
  await row(page, KEEP).focus();
  await page.keyboard.press("t");
  await expect(keep.box).toBeFocused();
  await page.keyboard.type("Does it test anything?");
  await page.keyboard.press("Control+Enter");
  await expect(keep.turns).toContainText("Claude is reading the code.");
  await expect(plan.turns).toContainText("Claude is reading the code.");
  await keep.box.fill("My second thought.");
  await expect(plan.box).toHaveValue("The owner asked for more.");
  // Esc closes the log also before its run has loaded.
  const loaded = Promise.withResolvers<void>();
  await page.route(/\/api\/runs\/\d+$/, async (r) => {
    await loaded.promise;
    await r.continue();
  });
  await keep.turns.getByRole("button", { name: "Log" }).click();
  await expect(page.locator("#run-log")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#run-log")).toBeHidden();
  loaded.resolve();
  await page.unrouteAll({ behavior: "wait" });
  await expect(keep.turns.getByRole("button", { name: "Log" })).toBeFocused();
  await keep.box.focus();
  await page.keyboard.press("Escape");
  await expect(keep.box).toHaveCount(0);
  await expect(keep.link).toBeFocused();
  await expect(keep.turns).toContainText("Claude is reading the code.");
  await page.reload();
  await expect(plan.turns).toContainText("Claude is reading the code.", { timeout: 30_000 });
  await plan.link.click();
  await expect(plan.box).toBeFocused();
  await expect(plan.box).toHaveValue("The owner asked for more.");
  await keep.link.click();
  await expect(keep.box).toHaveValue("My second thought.");

  // 3. A second tab shows both runs and stops one. The first tab follows, and Cancel leaves the focus in the box.
  const other = await page.context().newPage();
  other.setDefaultTimeout(60_000);
  await openApp(other, new URL(page.url()).pathname);
  await expect(talkOf(other, KEEP).turns).toContainText("Claude is reading the code.", { timeout: 30_000 });
  await keep.turns.getByRole("button", { name: "Cancel" }).focus();
  await talkOf(other, KEEP).turns.getByRole("button", { name: "Cancel" }).click();
  await expect(keep.turns).toContainText("You cancelled this message.", { timeout: 60_000 });
  await expect(keep.box).toBeFocused();
  await plan.turns.getByRole("button", { name: "Log" }).focus();
  await talkOf(other, RENAME).turns.getByRole("button", { name: "Cancel" }).click();
  await expect(plan.turns).toContainText("You cancelled this message.", { timeout: 60_000 });
  await expect(plan.turns.getByRole("button", { name: "Log" })).toBeFocused();
  await expect(plan.box).toHaveValue("The owner asked for more.");

  // 4. Claude thinks that the plan is wrong. The row shows the old and the new text, and nothing changes before the click.
  await control("claude", { ...CLAUDE, stream: "tree", verdict: talkResult("Right, I name it.", WRONG_PLAN) });
  await plan.turns.getByRole("button", { name: "Ask again" }).click();
  await expect(plan.proposal).toContainText("Claude thinks the plan is wrong here.", { timeout: 60_000 });
  await expect(plan.proposal).toContainText(PLAN_LINE);
  await expect(plan.proposal).toContainText(PLAN_NOW);
  await expect(plan.box).toBeFocused();
  await expect(planRow.locator("[data-verdict='invalid']")).toHaveCount(1);
  await expect(plan.button("Fix")).toHaveCount(0);

  // 5. The second tab keeps its old state until its own click. That click changes nothing: the reason shows in the row, and the row
  // refreshes.
  const second = talkOf(other, RENAME);
  await expect(second.proposal).toBeVisible({ timeout: 30_000 });
  let old: unknown = null;
  other.on("request", (r) => {
    // A tab claims new events by itself, at any time. Only the click ends the old state.
    if (r.method() !== "GET" && !r.url().endsWith("/api/notifications/claim")) old = null;
  });
  await other.route(/\/api\/tasks\/\d+$/, (r) => (old && r.request().method() === "GET" ? r.fulfill({ json: old }) : r.continue()));
  const freeze = async () => {
    old = (await api(page, "GET", `/api${new URL(page.url()).pathname}`)).json;
  };
  await freeze();
  await plan.button("Change the plan and fix").click();
  await expect(plan.change).toContainText("You changed the plan here.");
  await expect(plan.change).toContainText(`The plan said: “${PLAN_LINE}”`);
  await expect(plan.change).toContainText(`What applies now: ${PLAN_NOW}`);
  await expect(plan.proposal).toHaveCount(0);
  await expect(planRow).toBeFocused();
  await expect(planRow.locator("[data-verdict='valid']")).toHaveCount(1);
  await expect(pressed(RENAME)).toHaveText("Fix");
  await second.button("Change the plan and fix").click();
  await expect(row(other, RENAME).getByRole("alert")).not.toBeEmpty();
  await expect(second.change).toContainText("You changed the plan here.");
  await expect(row(other, RENAME)).toBeFocused();

  // 6. Undo brings the plan back and keeps the verdict. The old tab cannot undo twice.
  await expect(second.button("Undo")).toBeEnabled();
  await freeze();
  await plan.button("Undo").click();
  await expect(plan.change).toHaveCount(0);
  await expect(planRow).toBeFocused();
  await expect(page.getByText("The plan counts again.")).toBeVisible();
  await expect(planRow.locator("[data-verdict='valid']")).toHaveCount(1);
  await second.button("Undo").click();
  await expect(row(other, RENAME).getByRole("alert")).not.toBeEmpty();
  await expect(second.change).toHaveCount(0);
  await other.close();

  // 7. A new message of the reviewer ends the wait of the second verdict. The typed text and the focus stay.
  await control("claude", { ...CLAUDE, stream: "tree", verdict: talkResult("Right, I drop it.", null) });
  await keep.box.press("Control+Enter");
  await expect(keep.button("Use this verdict")).toBeVisible({ timeout: 60_000 });
  await keep.box.click();
  await page.keyboard.type("Half a sentence");
  await taskPrComments([
    THREADS[0] as (typeof THREADS)[0],
    { ...(THREADS[1] as (typeof THREADS)[0]), reply: { id: LATE, text: "Or keep it." } },
  ]);
  await expect(row(page, KEEP)).toContainText("wrote again after this draft.", { timeout: 60_000 });
  await expect(keep.button("Use this verdict")).toHaveCount(0);
  await expect(keep.proposal).toContainText("The comment changed. Nothing was applied.");
  await expect(keep.box).toHaveValue("Half a sentence");
  await expect(keep.box).toBeFocused();
  await page.keyboard.type(" more");
  await expect(keep.box).toHaveValue("Half a sentence more");

  // 8. The change comes back with the next answer. Claude gets it with the send, so Undo is gone.
  await control("claude", {
    ...CLAUDE,
    verdict: talkResult("Right, I name it now.", WRONG_PLAN),
    seq: { ...CLAUDE.seq, "implement:comments": [{ ...WELL, implement: { ...POINTS, points: POINTS.points.slice(0, 1) } }] },
  });
  await plan.box.press("Control+Enter");
  await plan.button("Change the plan and fix").click({ timeout: 60_000 });
  await expect(plan.change).toContainText("You changed the plan here.");
  await groupOf(KEEP).getByRole("button", { name: "Reply", exact: true }).click();
  expect((await taskRemote()).heads[branch]).toBe(opened);
  expect(await taskPrComments()).toEqual([]);
  await expect(primary(page)).toHaveText("Send 1 group to Claude");
  await primary(page).click();
  await expect(primary(page)).toHaveText("Push and post 2 replies", { timeout: 180_000 });
  await expect(plan.change).toContainText("You changed the plan here.");
  await expect(plan.change.getByRole("button")).toHaveCount(0);
  expect((await taskRemote()).heads[branch]).toBe(opened);
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "Push and post" }).click();
  await expect.poll(async () => (await taskPrComments()).length, { timeout: 60_000 }).toBe(2);
  expect((await taskRemote()).heads[branch]).not.toBe(opened);
});
