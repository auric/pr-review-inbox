// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Approve or Needs work in the post confirm. Runs against serve.ts only: the fake Bitbucket, a temp git remote, and the fake Claude Code
// CLI. PR 1001 of PROJ1/sample-repo-2: the token user is a reviewer with no status.
import { expect, type Page, test } from "@playwright/test";
import { control, E2E_TOKEN, FAKE_URL, openApp, posts } from "./control";

const TITLE = "Batch cache writes in the sync worker";
const RUN_MS = 60_000;

test.beforeEach(() => control("reset"));

const drafts = (page: Page) => page.locator("[data-draft]");
const header = (page: Page, name: string) => page.getByRole("group", { name: "Your review", exact: true }).getByRole("button", { name });
const choice = (page: Page) => page.getByRole("group", { name: "Your review status" });
const line = (page: Page) => page.locator("[data-after-post='failed']");

// A review with two accepted findings, and the open confirm.
async function confirmOpen(page: Page) {
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await control("state", {});
  await page.locator("[data-row]", { hasText: TITLE }).first().click();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(TITLE);
  await page.keyboard.press("Shift+R");
  await page.getByLabel("Your note").fill("ABC-1: check the lock scope.");
  await page.getByLabel("Your note").press("Control+Enter");
  await expect(page.locator("#runline [data-run-kind='review']")).toHaveAttribute("data-run-state", "done", { timeout: RUN_MS });
  await expect(drafts(page)).toHaveCount(2);
  await drafts(page).nth(0).getByRole("button", { name: "Accept" }).click();
  await expect(drafts(page).nth(1)).toBeFocused();
  await page.keyboard.press("a");
  await page.keyboard.press("p");
  const box = page.getByRole("dialog", { name: /^Post 2 inline comments to / });
  await expect(box.getByRole("button", { name: "Post", exact: true })).toBeFocused();
  return box;
}

test("a closed tab sends no status, and the pull request says so in a new tab", async ({ page, context }) => {
  await confirmOpen(page);
  await choice(page).getByText("Approve", { exact: true }).click();
  let sent = 0;
  await context.route("**/review-status", async (route) => {
    sent++;
    await route.continue();
  });
  // The page never learns that the comments are posted.
  await page.route("**/live-head", () => {});
  await page.getByRole("button", { name: "Post 2 and approve" }).click();
  await expect.poll(async () => (await posts()).length).toBe(2);
  const open = async () => {
    const tab = await context.newPage();
    await openApp(tab);
    // The posted comments take the pull request out of Needs you.
    await tab.getByRole("button", { name: /^Reviewing/ }).click();
    await tab.locator("[data-row]", { hasText: TITLE }).first().click();
    return tab;
  };
  const second = await open();
  await expect(second.locator("[data-after-post='waiting']")).toBeVisible();
  await page.close();
  await expect(line(second)).toContainText("Your approval was not sent. The page was closed or loaded again before the app sent it.");
  expect(sent).toBe(0);
  await line(second).getByRole("button", { name: "Approve" }).click();
  await expect(header(second, "Approve")).toHaveAttribute("aria-pressed", "true");
  await expect(line(second)).toHaveCount(0);
  expect(sent).toBe(1);
});

test("Needs work goes out after the comments. The keyboard picks it, a new confirm starts with no choice, and 390 px has room", async ({
  page,
}) => {
  const box = await confirmOpen(page);
  const none = choice(page).getByRole("radio", { name: "No status" });
  await expect(none).toBeChecked();

  await none.focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(choice(page).getByRole("radio", { name: "Needs work" })).toBeChecked();
  await expect(box.getByRole("button", { name: "Post 2 and set Needs work" })).toBeVisible();
  // Cancel forgets the choice.
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  await page.keyboard.press("p");
  await expect(none).toBeChecked();
  await expect(box.getByRole("button", { name: "Post", exact: true })).toBeFocused();

  await page.setViewportSize({ width: 390, height: 844 });
  await choice(page).getByText("Needs work", { exact: true }).click();
  const send = box.getByRole("button", { name: "Post 2 and set Needs work" });
  await expect(send).toBeInViewport({ ratio: 1 });
  expect(await box.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });

  // The status request comes after both comments, and a double click sends it once.
  const sent: number[] = [];
  await page.route("**/review-status", async (route) => {
    sent.push((await posts()).length);
    await route.continue();
  });
  await send.dblclick();
  await expect(header(page, "Needs work")).toHaveAttribute("aria-pressed", "true");
  expect(sent).toEqual([2]);
  expect(await posts()).toHaveLength(2);
  await expect(page.locator("[data-after-post]")).toHaveCount(0);
});

test("comments without a status count as my review: the PR leaves Needs you and stays in Reviewing", async ({ page }) => {
  const box = await confirmOpen(page);
  const row = page.locator("[data-row]", { hasText: TITLE });
  const needs = page.locator("#nav-needs");
  const count = Number((await needs.getAttribute("aria-label"))?.replace("Needs you: ", ""));
  await box.getByRole("button", { name: "Post", exact: true }).click();
  await expect.poll(async () => (await posts()).length).toBe(2);
  // The open PR stays in the shown list, so the count proves that it left the view.
  await expect(needs).toHaveAttribute("aria-label", `Needs you: ${count - 1}`);
  await page.locator("#nav-reviewing").click();
  await expect(row).toContainText(/You commented last|No new messages/);
  await expect(row).not.toContainText("review");
  await expect(header(page, "Approve")).toHaveAttribute("aria-pressed", "false");
});

test("a failed comment holds the approval back, and the button of the line sends it", async ({ page }) => {
  const box = await confirmOpen(page);
  await posts({ fail: 400 });
  await choice(page).getByText("Approve", { exact: true }).click();
  await box.getByRole("button", { name: "Post 2 and approve" }).click();
  await expect(line(page)).toContainText("Your approval was not sent. A comment failed to post.");
  await expect(header(page, "Approve")).toHaveAttribute("aria-pressed", "false");

  // The line stays after a reload.
  await page.reload();
  await expect(line(page)).toContainText("A comment failed to post.");
  await line(page).getByRole("button", { name: "Approve" }).click();
  await expect(header(page, "Approve")).toHaveAttribute("aria-pressed", "true");
  await expect(line(page)).toHaveCount(0);
});

test("a head that moved after the comments holds the status back, and a refused status keeps the comments", async ({ page }) => {
  const box = await confirmOpen(page);
  await page.route("**/live-head", async (route) => {
    await control("state", { push: true });
    await route.continue();
  });
  await choice(page).getByText("Needs work", { exact: true }).click();
  await box.getByRole("button", { name: "Post 2 and set Needs work" }).click();
  await expect(line(page)).toContainText("The comments are posted. The source branch has new commits that you did not see.");
  await expect(header(page, "Needs work")).toHaveAttribute("aria-pressed", "false");
  expect(await posts()).toHaveLength(2);

  await page.route("**/review-status", (route) => route.fulfill({ status: 502, json: { error: "Bitbucket is busy." } }));
  await line(page).getByRole("button", { name: "Set Needs work" }).click();
  await expect(line(page)).toContainText("Needs work was not set. Bitbucket is busy.");
  await line(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(line(page)).toHaveCount(0);
});
