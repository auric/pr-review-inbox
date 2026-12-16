// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The re-check of posted findings (docs/plans/review-v2/recheck-findings.md WP-RK4) in the browser: r on the same head re-checks the
// findings that you posted and nobody answered. A withdrawal card waits under its thread, and the post sends the reply before the resolve.
// An answered thread gets no card. A later run with an open verdict removes an untouched card.
// Runs against serve.ts only: the fake Bitbucket, a temp git remote, and the fake Claude Code CLI with the re-check on.
import { expect, type Page, test } from "@playwright/test";
import { control, E2E_TOKEN, FAKE_URL, MARK, openApp, posts, writes } from "./control";

const TITLE = "Batch cache writes in the sync worker";
const RUN_MS = 60_000;
const A = "/rest/api/1.0/projects/PROJ1/repos/sample-repo-2/pull-requests/1001";
// The fake gives the first comment that PR 1001 gets the ID 4000001.
const FIRST = 4_000_001;
const REASON = "src/cache/flush.ts:3 takes the lock for one entry on purpose.";
const REPLY = "I checked this again. The lock covers one entry on purpose, so readers wait less. My earlier point was wrong. Thanks.";
const GONE = "The flush loop left src/cache/flush.ts.";
const REMOVED = "Removed: a later re-check says the point is still open";

test.beforeEach(async () => {
  await control("reset");
});

const runLine = (page: Page) => page.locator("#runline");
const runRow = (page: Page) => page.locator("#runline [data-run-kind='review']");
const drafts = (page: Page) => page.locator("[data-draft]");
const thread = (page: Page, id: number) => page.locator(`#t-${id}`);
const card = (page: Page, id: number) => thread(page, id).locator("[data-reply-draft]");

async function connect(page: Page) {
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await control("state", {});
  await page.locator("[data-row]", { hasText: TITLE }).first().click();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(TITLE);
}

// r opens the brief. Ctrl+Enter starts the review on the same head. The row of the earlier run reads done until the new run shows, so
// the wait sees the new run running first. A run takes some seconds: the workspace and three CLI calls.
async function review(page: Page) {
  await page.keyboard.press("r");
  await page.getByLabel("Your note").press("Control+Enter");
  await expect(page.locator("#brief")).toHaveCount(0);
  await expect(runRow(page)).toHaveAttribute("data-run-state", "running");
  await expect(runRow(page)).toHaveAttribute("data-run-state", "done", { timeout: RUN_MS });
}

// A sync can open the thread between the read and the click, so the click repeats until the thread stays open.
async function openThread(page: Page, id: number) {
  const head = page.locator(`#th-${id}`);
  await expect(async () => {
    if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
    await expect(head).toHaveAttribute("aria-expanded", "true", { timeout: 1000 });
  }).toPass();
}

// The first review gives the two inline drafts on flush.ts lines 3 and 5 (tests/support/review-fixture.ts REVIEW_RESULT). Posts the
// first n of them. Returns the item ID and the thread ID of each posted finding, in draft order.
async function postFindings(page: Page, n: number): Promise<{ item: number; root: number }[]> {
  await review(page);
  const items = (await drafts(page).evaluateAll((els) => els.map((e) => Number(e.getAttribute("data-draft"))))).slice(0, n);
  for (let k = 0; k < n; k++) await drafts(page).nth(k).getByRole("button", { name: "Accept" }).click();
  await expect(page.getByText(`Ready to post: ${n} inline comment${n > 1 ? "s" : ""}`)).toBeVisible();
  await page.keyboard.press("p");
  const box = page.getByRole("dialog", { name: /^Post \d+ inline comments? to PROJ1\/sample-repo-2 #1001\?$/ });
  await box.getByRole("button", { name: "Post", exact: true }).click();
  await expect(box).toBeHidden();
  await expect(page.locator("[data-post]", { hasText: "Posted." })).toHaveCount(n);
  // The fake numbers the comments in post order. The anchor line names the draft: line 3 is the first draft, line 5 the second.
  const sent = await posts();
  expect(sent).toHaveLength(n);
  const byLine = new Map(sent.map((s, k) => [Number(s.anchor?.line), FIRST + k]));
  // The phase reads the posted threads from the synced comments.
  await control("state", {});
  return items.map((item, k) => ({ item, root: byLine.get(k === 0 ? 3 : 5) ?? 0 }));
}

const withdraw = (ids: number[]) => ({
  rechecked: ids.map((id) => ({ id, verdict: "invalid", reason: REASON, reply: REPLY })),
});

test("r on the same head re-checks an unanswered posted finding: the withdrawal card posts its reply, then resolves; an answered thread gets no card", async ({
  page,
}) => {
  // Two review runs, each bounded by RUN_MS.
  test.setTimeout(3 * RUN_MS);
  await connect(page);
  const [mine, answered] = await postFindings(page, 2);
  if (!mine || !answered) throw new Error("two posted findings expected");
  // Alex answers the second thread. It then belongs to the answered path, not to the re-check.
  await posts({ answer: { parent: answered.root, text: "The caller holds the lock already." } });
  await control("state", {});

  // The scenario gives a withdrawal for both findings. The app sends only the unanswered one and drops the other ID.
  await control("claude", { stream: "tree", recheck: withdraw([mine.item, answered.item]) });
  await review(page);
  await expect(runLine(page)).toContainText("1 posted thread to withdraw");

  // A reload forgets the threads that this page opened. The thread waits on others, but its live re-check card opens it.
  await page.reload();
  await page.locator("[data-row]", { hasText: TITLE }).first().click();
  await expect(page.locator(`#th-${mine.root}`)).toHaveAttribute("aria-expanded", "true");
  const c = card(page, mine.root);
  const focused = thread(page, mine.root).locator(":focus");
  // The run line part goes to the card.
  await runRow(page).locator("[data-ledger='withdraw']").click();
  await expect(focused).toHaveAttribute("id", /^rd-\d+$/);
  // The first 2 goes to the drafts. The second goes on to the first reply draft.
  await page.keyboard.press("2");
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest("#s-drafts"))).toBe(true);
  await page.keyboard.press("2");
  await expect(focused).toHaveAttribute("id", /^rd-\d+$/);
  await expect(c).toContainText("Reply draft");
  await expect(c).toContainText(REPLY);
  await expect(c.locator("[data-origin='resolve']")).toHaveText("from the re-check");
  await expect(c.getByRole("checkbox", { name: "Resolve after posting" })).toBeChecked();
  await expect(c).toContainText(`proposes it: ${REASON}`);
  await expect(thread(page, mine.root).locator("[data-outcome='settled']")).toContainText("Settled");

  await openThread(page, answered.root);
  await expect(thread(page, answered.root).locator("[data-origin='resolve']")).toHaveCount(0);

  // Nothing goes out before Accept and Post.
  const before = await writes();
  await c.getByRole("button", { name: "Accept" }).click();
  await expect(c).toContainText("Accepted");
  expect(await writes()).toEqual(before);
  await page.keyboard.press("p");
  const box = page.getByRole("dialog", { name: /^Post .* to PROJ1\/sample-repo-2 #1001\?$/ });
  await expect(box).toContainText(REPLY);
  await box.getByRole("button", { name: "Post", exact: true }).click();
  await expect(box).toBeHidden();

  // The reply goes first, then the PUT that resolves the thread.
  await expect
    .poll(async () => (await writes()).slice(before.length), { timeout: RUN_MS })
    .toEqual([`POST ${A}/comments`, `PUT ${A}/comments/${mine.root}`]);
  expect((await posts()).at(-1)).toMatchObject({ text: MARK + REPLY, parent: { id: mine.root } });
});

test("a later run with an open verdict removes the untouched re-check card; the Log shows the re-check first, and the history says why", async ({
  page,
}) => {
  // Three review runs, each bounded by RUN_MS.
  test.setTimeout(4 * RUN_MS);
  await connect(page);
  const [mine] = await postFindings(page, 1);
  if (!mine) throw new Error("one posted finding expected");
  await control("claude", { stream: "tree", recheck: withdraw([mine.item]) });
  await review(page);
  await openThread(page, mine.root);
  await expect(card(page, mine.root)).toContainText(REPLY);

  // The re-check events come first in the Log, under their own group.
  await runRow(page).getByRole("button", { name: "Log of the review run" }).click();
  const log = page.getByRole("dialog", { name: "Review run log" });
  await expect(log.locator("[data-log-phase]")).toHaveText(["Re-check", "Find", "Check"]);
  await page.keyboard.press("Escape");
  await expect(log).toHaveCount(0);

  // The echo gives open for each posted finding. The card goes, and the thread is plain again: no card, no outcome line.
  await control("claude", { stream: "tree" });
  await review(page);
  await expect(runLine(page)).not.toContainText("posted thread");
  await openThread(page, mine.root);
  await expect(card(page, mine.root)).toHaveCount(0);
  await expect(thread(page, mine.root).locator("[data-outcome]")).toHaveCount(0);

  await thread(page, mine.root).getByRole("button", { name: "More for this thread" }).click();
  await page.getByRole("menuitem", { name: "Show history" }).click();
  await expect(thread(page, mine.root).getByRole("region", { name: "Thread history" })).toContainText(REMOVED);
  expect(await posts()).toHaveLength(1);
});

test("code that Claude no longer finds: Keep open writes nothing and holds on the same head; Resolve thread resolves with one write", async ({
  page,
}) => {
  // Three review runs, each bounded by RUN_MS.
  test.setTimeout(4 * RUN_MS);
  await connect(page);
  const [mine] = await postFindings(page, 1);
  if (!mine) throw new Error("one posted finding expected");
  const outdated = { rechecked: [{ id: mine.item, verdict: "outdated", reason: GONE, reply: "" }] };
  await control("claude", { stream: "tree", recheck: outdated });
  await review(page);
  await expect(runLine(page)).toContainText("1 posted thread to resolve");
  await openThread(page, mine.root);
  const t = thread(page, mine.root);
  const c = card(page, mine.root);
  await expect(c).toContainText(/no longer finds this code/);
  await expect(c).toContainText(/Checked at [0-9a-f]{7}\./);
  await expect(c.getByText(GONE)).toHaveCount(1);
  await expect(c.getByRole("button")).toHaveText(["Resolve thread", "Keep open"]);
  await expect(t.locator("[data-outcome='resolve-proposed']")).toContainText("Resolve proposed");
  // The fake stores no hunk for a comment that the app posted.
  await expect(t).toContainText("The code changed after this comment.");

  // The key a has nothing to accept here.
  const before = await writes();
  await c.focus();
  await page.keyboard.press("a");
  await expect(page.getByText("This card has nothing to accept.")).toBeVisible();
  await expect(c.getByRole("button")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Ready to post: 0", exact: true })).toBeVisible();

  await c.getByRole("button", { name: "Keep open" }).click();
  await expect(c).toContainText("You kept this thread open");
  await expect(t.locator("[data-outcome='waiting']")).toBeVisible();
  // The same head gives no second card.
  await review(page);
  await expect(runLine(page)).not.toContainText("posted thread");
  await openThread(page, mine.root);
  await expect(c).toContainText("You kept this thread open");
  expect(await writes()).toEqual(before);

  await c.getByRole("button", { name: "Restore" }).click();
  await c.getByRole("button", { name: "Resolve thread" }).click();
  await expect.poll(async () => (await writes()).slice(before.length)).toEqual([`PUT ${A}/comments/${mine.root}`]);
  // The thread folds into the Resolved group. Open again, it has no card.
  await page.getByRole("button", { name: "Show 1 resolved" }).click();
  await expect(t.locator("[data-resolved]")).toContainText("Resolved by you");
  await openThread(page, mine.root);
  await expect(c).toHaveCount(0);
  // No later Post: the card holds nothing that posts.
  await expect(page.getByRole("button", { name: "Ready to post: 0", exact: true })).toBeVisible();
  expect((await writes()).slice(before.length)).toHaveLength(1);
});
