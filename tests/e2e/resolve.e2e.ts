// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Resolve threads (integration-check.md U62 to U66, synthetic): Draft replies proposes resolve with proof, the user unticks one, the post
// sends the reply first and then the resolve, and the badge shows after the sync. Manual Reopen and Resolve go out at once; a thread
// that another person started asks first. Runs against serve.ts only: the fake Bitbucket handles PUT .../comments/{id} with a version check.
import { expect, type Locator, type Page, test } from "@playwright/test";
import { control, E2E_TOKEN, FAKE_URL, MARK, openApp, posts, writes } from "./control";

const TITLE = "Batch cache writes in the sync worker";
const RUN_MS = 60_000;
const A = "/rest/api/1.0/projects/PROJ1/repos/sample-repo-2/pull-requests/1001";
// turns 2: my general comments 1000101 and 1000102, each with a question by Alex (1000201, 1000202). Both are my turn.
const ONLY = 1000101;
const BOTH = 1000102;
// resolved: Alex started the inline thread 1000401, and Maria resolved it.
const THEIRS = 1000401;
const REPLY = "Fixed: the flush runs first now.";

const REPLIES = {
  summary: "Two threads are settled.",
  replies: [
    {
      thread: ONLY,
      action: "none",
      body: "",
      reason: "The new commit answers it.",
      evidenceStatus: "code",
      judgement: "settled",
      resolve: true,
      resolveEvidence: "src/cache/flush.ts:3 takes the lock once.",
    },
    {
      thread: BOTH,
      action: "reply",
      body: REPLY,
      reason: "The comment asks for the order.",
      evidenceStatus: "code",
      judgement: "settled",
      resolve: true,
      resolveEvidence: "src/cache/flush.ts:5 runs the flush first.",
    },
  ],
  coverage: { read: ["src/cache/flush.ts"], skipped: [], unavailable: [], notChecked: [] },
};

test.beforeEach(async () => {
  await control("reset");
});

const thread = (page: Page, id: number) => page.locator(`#t-${id}`);
const card = (page: Page, id: number) => thread(page, id).locator("[data-reply-draft]");
const tick = (c: Locator) => c.getByRole("checkbox", { name: "Resolve after posting" });
const badge = (page: Page, id: number) => page.locator(`#th-${id} [data-resolved]`);

async function connect(page: Page) {
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await control("state", { turns: 2, resolved: true });
  await page.locator("[data-row]", { hasText: TITLE }).first().click();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(TITLE);
}

// A sync can open the thread between the read and the click, so the click repeats until the thread stays open.
async function openThread(page: Page, id: number) {
  const head = page.locator(`#th-${id}`);
  await expect(async () => {
    if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
    await expect(head).toHaveAttribute("aria-expanded", "true", { timeout: 1000 });
  }).toPass();
}

// A thread that I resolve folds into the closed Resolved group. The button opens the group.
async function showResolved(page: Page, n: number) {
  await page.getByRole("button", { name: `Show ${n} resolved` }).click();
}

// The visible Resolve or Reopen button in the thread footer.
const button = (page: Page, id: number, name: "Resolve thread" | "Reopen thread") =>
  thread(page, id).getByRole("button", { name, exact: true });

test("Draft replies proposes resolve; untick keeps a thread open; the post replies first, then resolves; the badge shows after the sync", async ({
  page,
}) => {
  await connect(page);
  await control("claude", { stream: "tree", replies: REPLIES });
  await page.locator("#replies-btn").click();
  await expect(page.locator("[data-run-kind='reply']")).toHaveAttribute("data-run-state", "done", { timeout: RUN_MS });
  await expect(page.locator("[data-run-kind='reply']")).toContainText("1 reply draft, 2 threads to resolve");

  // A resolve without a reply: the proof and the tick on my own thread.
  const only = card(page, ONLY);
  await expect(only).toContainText("Resolve proposal");
  await expect(only).toContainText("No reply. The thread resolves after the post.");
  await expect(only).toContainText("proposes it: src/cache/flush.ts:3 takes the lock once.");
  await expect(tick(only)).toBeChecked();
  const both = card(page, BOTH);
  await expect(both).toContainText(REPLY);
  await expect(tick(both)).toBeChecked();

  // Untick: the reply posts, and the thread stays open.
  await tick(both).click();
  await expect(tick(both)).not.toBeChecked();
  await both.getByRole("button", { name: "Accept" }).click();
  await expect(both).toContainText("Accepted");
  await only.getByRole("button", { name: "Accept" }).click();
  await expect(only).toContainText("Accepted");
  await expect(page.getByText("Ready to post: 1 reply and 1 thread resolve")).toBeVisible();
  expect(await writes()).toEqual([]);

  await page.keyboard.press("p");
  const box = page.getByRole("dialog", { name: "Post 1 reply and 1 thread resolve to PROJ1/sample-repo-2 #1001?" });
  const items = box.getByRole("list", { name: "Comments to post" }).getByRole("listitem");
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText("Resolve the thread in the general comment");
  await expect(items.nth(0)).toContainText("Resolves the thread. No reply is posted.");
  await expect(items.nth(1)).toContainText("Reply to Alex Smith in the general comment");
  await expect(items.nth(1).locator("[data-resolve]")).toHaveCount(0);
  await box.getByRole("button", { name: "Post", exact: true }).click();

  // The reply goes first, then the PUT. The resolved thread joins the Resolved group at once, with its badge.
  await expect(thread(page, BOTH).locator("[data-post]")).toContainText("Posted.");
  await showResolved(page, 3);
  await expect(badge(page, ONLY)).toContainText("Resolved by you");
  expect(await writes()).toEqual([`POST ${A}/comments`, `PUT ${A}/comments/${ONLY}`]);
  expect(await posts()).toMatchObject([{ text: MARK + REPLY, parent: { id: 1000202 } }]);
  await expect(badge(page, BOTH)).toHaveCount(0);

  // A full sync reads the thread back from the fake Bitbucket.
  await control("state", {});
  await expect(badge(page, ONLY)).toContainText("Resolved by you");
  await expect(card(page, ONLY)).toHaveCount(0);
});

test("thread outcome: a thread that another person resolved after the draft keeps its reply out of the post; the other draft posts; Reopen lets the reply post", async ({
  page,
}) => {
  await connect(page);
  await control("claude", { stream: "tree", replies: REPLIES });
  await page.locator("#replies-btn").click();
  await expect(page.locator("[data-run-kind='reply']")).toHaveAttribute("data-run-state", "done", { timeout: RUN_MS });
  const both = card(page, BOTH);
  const only = card(page, ONLY);
  await expect(tick(both)).toBeChecked();
  await both.getByRole("button", { name: "Accept" }).click();
  await expect(both).toContainText("Accepted");
  await only.getByRole("button", { name: "Accept" }).click();
  await expect(only).toContainText("Accepted");
  await expect(page.getByText("Ready to post: 1 reply and 1 thread resolve", { exact: true })).toBeVisible();

  // Maria resolves the thread on Bitbucket. The next sync shows it. The card and the bar say that the reply waits.
  await posts({ resolve: BOTH });
  await control("state", {});
  await showResolved(page, 3);
  await openThread(page, BOTH);
  await expect(card(page, BOTH).locator("[data-reopen]")).toHaveText("Resolved since the draft. Reopen the thread to post this reply.");
  await expect(page.getByText("Ready to post: 1 thread resolve", { exact: true })).toBeVisible();
  await expect(page.getByText("1 draft cannot post now", { exact: true })).toBeVisible();

  // The confirm lists the blocked reply with its reason. Post sends only the resolve of the other thread.
  await page.keyboard.press("p");
  const box = page.getByRole("dialog", { name: "Post 1 thread resolve to PROJ1/sample-repo-2 #1001?" });
  const items = box.getByRole("list", { name: "Comments to post" }).getByRole("listitem");
  await expect(items).toHaveCount(1);
  await expect(items).toContainText("Resolves the thread. No reply is posted.");
  const group = box.locator("[data-blocked-group='resolved-since']");
  await expect(group.getByRole("heading")).toHaveText("Resolved since the draft (1)");
  await expect(group).toContainText("Reopen the thread to post.");
  const blocked = group.getByRole("list", { name: "Resolved since the draft" }).getByRole("listitem");
  await expect(blocked).toHaveCount(1);
  await expect(blocked).toContainText("in the general comment");
  await box.getByRole("button", { name: "Post", exact: true }).click();
  await expect(box).toBeHidden();
  await expect(badge(page, ONLY)).toContainText("Resolved by you");
  expect(await writes()).toEqual([`PUT ${A}/comments/${ONLY}`]);
  expect(await posts()).toEqual([]);
  await expect(page.getByText("1 draft cannot post now", { exact: true })).toBeVisible();

  // Reopen thread in the confirm reopens my own thread at once, and the confirm lists the reply. It posts with no second reopen,
  // and the tick resolves the thread again.
  await page.keyboard.press("p");
  const waiting = page.getByRole("dialog", { name: "Post to PROJ1/sample-repo-2 #1001?" });
  await expect(waiting.getByRole("button", { name: "Post", exact: true })).toBeDisabled();
  await waiting.locator("[data-blocked-group='resolved-since']").getByRole("button", { name: "Reopen thread" }).click();
  const again = page.getByRole("dialog", { name: "Post 1 reply to PROJ1/sample-repo-2 #1001?" });
  await expect(again.locator("[data-blocked-list]")).toHaveCount(0);
  await expect(badge(page, BOTH)).toHaveCount(0);
  await expect(again.locator("[data-reopen]")).toHaveCount(0);
  await again.getByRole("button", { name: "Post", exact: true }).click();
  await expect(badge(page, BOTH)).toContainText("Resolved by you");
  expect(await writes()).toEqual([
    `PUT ${A}/comments/${ONLY}`,
    `PUT ${A}/comments/${BOTH}`,
    `POST ${A}/comments`,
    `PUT ${A}/comments/${BOTH}`,
  ]);
  expect((await posts()).map((p) => [p.text, p.parent?.id])).toEqual([[MARK + REPLY, 1000202]]);
});

test("a late resolve: the check finds the reply after a lost answer and goes on with the resolve at once; it stops at a newer message until Resolve again", async ({
  page,
}) => {
  await connect(page);
  await control("claude", { stream: "tree", replies: REPLIES });
  await page.locator("#replies-btn").click();
  await expect(page.locator("[data-run-kind='reply']")).toHaveAttribute("data-run-state", "done", { timeout: RUN_MS });
  const both = card(page, BOTH);
  await expect(tick(both)).toBeChecked();
  await both.getByRole("button", { name: "Accept" }).click();
  await expect(both).toContainText("Accepted");

  // Bitbucket stores the reply, but the answer gets lost, and the check cannot read the comments yet.
  await posts({ drop: true, hide: true });
  await page.keyboard.press("p");
  await page
    .getByRole("dialog", { name: /^Post 1 reply/ })
    .getByRole("button", { name: "Post", exact: true })
    .click();
  const out = thread(page, BOTH).locator("[data-post]");
  await expect(out).toContainText("Outcome unknown.");
  // Alex writes in the thread. Then the check finds the reply.
  await posts({ hide: false, answer: { parent: 1000202, text: "One more question." } });
  await out.getByRole("button", { name: "Post again" }).click();
  await expect(out).toContainText("New messages arrived in the thread. Read them, then resolve it again.");
  await expect(badge(page, BOTH)).toHaveCount(0);
  expect(await writes()).toEqual([`POST ${A}/comments`]);

  await out.getByRole("button", { name: "Resolve again" }).click();
  await showResolved(page, 3);
  await expect(badge(page, BOTH)).toContainText("Resolved by you");
  expect(await writes()).toEqual([`POST ${A}/comments`, `PUT ${A}/comments/${BOTH}`]);
});

test("manual Reopen and Resolve: my thread goes at once, another person's thread asks first", async ({ page }) => {
  await connect(page);

  // My own thread: the footer button resolves with no question. The More menu no longer has the item.
  await openThread(page, ONLY);
  await thread(page, ONLY).getByRole("button", { name: "More for this thread" }).click();
  await expect(page.getByRole("menuitem", { name: "Resolve thread" })).toHaveCount(0);
  await expect(page.locator("[role='menu']:focus-within")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button(page, ONLY, "Resolve thread")).toHaveText("Resolve");
  await button(page, ONLY, "Resolve thread").click();
  await expect(page.getByRole("status").filter({ hasText: "Thread resolved." })).toHaveCount(1);
  await showResolved(page, 3);
  await expect(badge(page, ONLY)).toContainText("Resolved by you");
  await openThread(page, ONLY);
  await expect(button(page, ONLY, "Reopen thread")).toHaveText("Reopen");
  await button(page, ONLY, "Reopen thread").click();
  await expect(badge(page, ONLY)).toHaveCount(0);
  expect(await writes()).toEqual([`PUT ${A}/comments/${ONLY}`, `PUT ${A}/comments/${ONLY}`]);

  // Alex started thread 1000401, and Maria resolved it. Reopen asks first; Cancel sends nothing.
  await openThread(page, THEIRS);
  await expect(badge(page, THEIRS)).toContainText("Resolved by Maria");
  await button(page, THEIRS, "Reopen thread").click();
  const ask = thread(page, THEIRS).getByText("Alex Smith started this thread. Reopen it on Bitbucket?");
  await expect(ask).toBeVisible();
  await expect(thread(page, THEIRS).getByRole("button", { name: "Reopen", exact: true })).toBeFocused();
  await thread(page, THEIRS).getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toHaveCount(0);
  expect(await writes()).toHaveLength(2);
  await button(page, THEIRS, "Reopen thread").click();
  await thread(page, THEIRS).getByRole("button", { name: "Reopen", exact: true }).click();
  await expect(badge(page, THEIRS)).toHaveCount(0);
  expect(await writes()).toEqual([`PUT ${A}/comments/${ONLY}`, `PUT ${A}/comments/${ONLY}`, `PUT ${A}/comments/${THEIRS}`]);
  await control("state", {});
  await expect(badge(page, THEIRS)).toHaveCount(0);
});

test("x resolves the current thread and reopens it; it does nothing in a text field or behind a dialog", async ({ page }) => {
  await connect(page);

  // The thread head has the focus after the open, so the thread is current.
  await openThread(page, ONLY);
  await page.locator(`#th-${ONLY}`).focus();
  await page.keyboard.press("x");
  await expect(page.getByRole("status").filter({ hasText: "Thread resolved." })).toHaveCount(1);
  await showResolved(page, 3);
  await expect(badge(page, ONLY)).toContainText("Resolved by you");
  expect(await writes()).toEqual([`PUT ${A}/comments/${ONLY}`]);

  // A closed resolved thread opens, and x reopens it.
  const head = page.locator(`#th-${ONLY}`);
  if ((await head.getAttribute("aria-expanded")) === "true") await head.click();
  await expect(head).toHaveAttribute("aria-expanded", "false");
  await expect(button(page, ONLY, "Reopen thread")).toHaveCount(0);
  await head.focus();
  await page.keyboard.press("x");
  await expect(badge(page, ONLY)).toHaveCount(0);
  expect(await writes()).toEqual([`PUT ${A}/comments/${ONLY}`, `PUT ${A}/comments/${ONLY}`]);

  // In the reply box, x is a letter.
  await openThread(page, ONLY);
  await thread(page, ONLY).getByRole("button", { name: "Write a reply" }).click();
  const box = thread(page, ONLY).getByRole("textbox", { name: /^Reply to / });
  await expect(box).toBeFocused();
  await page.keyboard.press("x");
  await expect(box).toHaveValue("x");
  expect(await writes()).toHaveLength(2);

  // Behind the help dialog, x does nothing.
  await box.fill("");
  await page.locator(`#th-${ONLY}`).focus();
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("x");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await writes()).toHaveLength(2);

  // Another person's thread asks first: x shows the confirm with the focus on its button.
  await openThread(page, THEIRS);
  await page.locator(`#th-${THEIRS}`).focus();
  await page.keyboard.press("x");
  await expect(thread(page, THEIRS).getByRole("button", { name: "Reopen", exact: true })).toBeFocused();
  await thread(page, THEIRS).getByRole("button", { name: "Cancel" }).click();
  expect(await writes()).toHaveLength(2);
});
