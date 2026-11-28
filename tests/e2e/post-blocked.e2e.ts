// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Thread outcome (docs/plans/thread-outcome.md WP-U2): the confirm groups the drafts that cannot post by reason, refreshes while it is
// open, and offers the thread link and the action of each reason. The post bar counts them. The Ready to post view lists them under "Cannot post now" and does not count them.
import { expect, type Page, test } from "@playwright/test";
import { control, E2E_TOKEN, FAKE_URL, MARK, openApp, posts, writes } from "./control";

const TITLE = "Batch cache writes in the sync worker";
const RUN_MS = 60_000;
// reply "new": Alex answers in the general thread 1000003 with 1000010. reply "two" adds 1000011.
const ROOT = 1000003;
const THREAD = /^Thread of .+ in the general comment$/;
const echo = (msg: number) => `Thanks. I checked message ${msg} against flush() and will change it.`;
const echoRaw = (msg: number) => `Thanks. I checked message ${msg} against \`flush()\` and will change it.`;

test.beforeEach(async () => {
  await control("reset");
});

const thread = (page: Page, id: number) => page.locator(`#t-${id}`);
const card = (page: Page, id: number) => thread(page, id).locator("[data-reply-draft]");
const confirmBox = (page: Page) => page.getByRole("dialog", { name: /^Post .*to PROJ1\/sample-repo-2 #1001\?$/ });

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

test("an out-of-date draft: the open confirm refreshes into its group, the bar counts it, Ready to post lists it under Cannot post now, and the thread link and Reply to the newest as is work", async ({
  page,
}) => {
  await connect(page);
  await control("state", { reply: "new" });
  await page.locator("#replies-btn").click();
  await expect(card(page, ROOT)).toContainText(echo(1000010), { timeout: RUN_MS });
  await card(page, ROOT).getByRole("button", { name: "Accept" }).click();
  await expect(card(page, ROOT)).toContainText("Accepted");
  await expect(page.getByText("Ready to post: 1 reply", { exact: true })).toBeVisible();

  // The confirm shows the reply. A new message arrives while it is open: the reply moves into the Out of date group.
  await page.keyboard.press("p");
  const box = confirmBox(page);
  await expect(box).toHaveAccessibleName("Post 1 reply to PROJ1/sample-repo-2 #1001?");
  await expect(box.getByRole("list", { name: "Comments to post" }).getByRole("listitem")).toHaveCount(1);
  await control("state", { reply: "two" });
  await expect(box).toHaveAccessibleName("Post to PROJ1/sample-repo-2 #1001?");
  await expect(box.getByRole("list", { name: "Comments to post" })).toHaveCount(0);
  const group = box.locator("[data-blocked-group='out-of-date']");
  await expect(group.getByRole("heading")).toHaveText("Out of date (1)");
  await expect(group).toContainText("New messages since the draft. Reply to the newest as is, or revise it in the thread.");
  const item = group.getByRole("list", { name: "Out of date" }).getByRole("listitem");
  await expect(item).toHaveCount(1);
  await expect(item.getByRole("button", { name: THREAD })).toBeVisible();
  await expect(box.getByRole("button", { name: "Post", exact: true })).toBeDisabled();
  await expect(box.getByRole("alert")).toHaveText("The list changed while it was open. Read it again before you post.");
  await expect(box.getByRole("button", { name: "Cancel" })).toBeFocused();
  // The reason sits next to the buttons, and both buttons name it. The focus is on Cancel, so a screen reader reads it there.
  const off = "Post is off: no accepted draft can post now.";
  await expect(box.getByText(off)).toBeVisible();
  await expect(box.getByRole("button", { name: "Cancel" })).toHaveAccessibleDescription(off);
  await expect(box.getByRole("button", { name: "Post", exact: true })).toHaveAccessibleDescription(off);

  // The actions are reachable by keyboard: Shift+Tab goes back from Cancel over the disabled Post to the action, then to the thread.
  await page.keyboard.press("Shift+Tab");
  await expect(item.getByRole("button", { name: "Reply to the newest as is" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(item.getByRole("button", { name: THREAD })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();

  // The bar counts the out-of-date draft. ux-review S5: Ready to post counts only PRs with posts, and lists the PR with only a
  // blocked draft under "Cannot post now".
  const note = page.getByRole("button", { name: "1 draft out of date", exact: true });
  await expect(note).toBeVisible();
  // The note is a button: it shows the thread of the out-of-date draft.
  await page.locator("#post-btn").focus();
  await note.click();
  await expect(thread(page, ROOT)).toBeInViewport();
  expect(await page.evaluate((id) => !!document.activeElement?.closest(`#t-${id}`), ROOT)).toBe(true);
  await expect(page.locator("#nav-post")).toHaveAccessibleName("Ready to post: 0");
  await page.locator("#nav-post").click();
  await expect(page.locator("#view-name + span")).toHaveText("0 pull requests");
  const blocked = page.getByRole("region", { name: /^Cannot post now/ });
  const row = blocked.locator("[data-row]", { hasText: TITLE }).first();
  await expect(row).toContainText("1 cannot post");
  await expect(row).not.toContainText("Ready:");

  // The thread link closes the confirm and shows the thread.
  await page.locator("#post-btn").click();
  await confirmBox(page).getByRole("button", { name: THREAD }).click();
  await expect(confirmBox(page)).toBeHidden();
  await expect(thread(page, ROOT)).toBeInViewport();
  expect(await page.evaluate((id) => !!document.activeElement?.closest(`#t-${id}`), ROOT)).toBe(true);

  // docs/plans/thread-outcome.md decision D: Reply to the newest as is keeps the text and the accept, so the draft moves into the list
  // and posts under the newest message. Your accepted draft is never discarded.
  await page.keyboard.press("p");
  await confirmBox(page).getByRole("button", { name: "Reply to the newest as is" }).click();
  await expect(confirmBox(page)).toHaveAccessibleName("Post 1 reply to PROJ1/sample-repo-2 #1001?");
  await expect(confirmBox(page).locator("[data-blocked-group]")).toHaveCount(0);
  expect(await writes()).toEqual([]);
  await expect(card(page, ROOT)).not.toContainText("New messages since this draft.");
  await expect(card(page, ROOT)).toContainText("Accepted");
  await confirmBox(page).getByRole("button", { name: "Post", exact: true }).click();
  await expect(thread(page, ROOT).locator("[data-post]")).toContainText("Posted.");
  expect(await posts()).toMatchObject([{ text: MARK + echoRaw(1000010), parent: { id: 1000011 } }]);
});
