// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Approve and Needs work in the PR header (BRIEF section 9 backlog). Runs against serve.ts only: the fake Bitbucket keeps the review
// status of the token user on PR 1001, and a reset restores it.
import { expect, type Page, test } from "@playwright/test";
import { control, cssColor, E2E_TOKEN, FAKE_URL, openApp, type Scenario } from "./control";

// PR 1001 of PROJ1/sample-repo-2: the token user is a reviewer with no status.
const A = "Batch cache writes in the sync worker";
// PR 1004: the token user is the author (scenario author).
const D = "Release the write lock after each entry";

test.beforeEach(() => control("reset"));

const title = (page: Page) => page.locator("section[aria-label='Details'] h1");

async function connect(page: Page, pr: string, state: Partial<Scenario> = {}) {
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await control("state", state);
  await page.locator("[data-row]", { hasText: pr }).first().click();
  await expect(title(page)).toHaveText(pr);
}

test("approve, then needs work, then clear: each click sets the status on Bitbucket, and the header shows it after a reload", async ({
  page,
}) => {
  await connect(page, A);
  const review = page.getByRole("group", { name: "Your review" });
  const approve = review.getByRole("button", { name: "Approve", exact: true });
  const needs = review.getByRole("button", { name: "Needs work", exact: true });
  const shows = async (a: boolean, n: boolean) => {
    await expect(approve).toHaveAttribute("aria-pressed", String(a));
    await expect(needs).toHaveAttribute("aria-pressed", String(n));
  };
  const reload = async () => {
    await page.reload();
    await expect(title(page)).toHaveText(A);
  };
  await shows(false, false);

  await approve.click();
  await shows(true, false);
  await reload();
  await shows(true, false);
  // The pressed Approve is no filled button, so Review stays the one main button.
  await page.mouse.move(0, 0);
  await expect(approve).toHaveCSS("background-color", await cssColor(page, "--secondary"));
  await expect(page.locator("[data-pr-primary]")).toHaveAttribute("id", "review-btn");

  await needs.click();
  await shows(false, true);
  await reload();
  await shows(false, true);

  // A second click on the pressed button clears the status. The keyboard reaches the button.
  await needs.focus();
  await page.keyboard.press("Enter");
  await shows(false, false);
  await reload();
  await shows(false, false);
});

test("a push after the page showed the PR holds Approve back; the line sends it, and so does the header with the new commit", async ({
  page,
}) => {
  await connect(page, A);
  const review = page.getByRole("group", { name: "Your review" });
  const approve = review.getByRole("button", { name: "Approve", exact: true });
  const line = page.locator("[data-after-post='failed']");
  await expect(approve).toBeEnabled();
  // The push comes between the click and the check, so no sync shows it first.
  await page.route("**/live-head", async (route) => {
    await control("state", { push: true });
    await route.continue();
  });
  let sent = 0;
  await page.route("**/review-status", async (route) => {
    sent++;
    await route.continue();
  });
  await approve.click();
  await expect(line).toContainText("Your approval was not sent. The source branch has new commits that you did not see. Read them first.");
  await expect(approve).toHaveAttribute("aria-pressed", "false");
  expect(sent).toBe(0);
  await line.getByRole("button", { name: "Approve" }).click();
  await expect(approve).toHaveAttribute("aria-pressed", "true");
  await expect(line).toHaveCount(0);

  // The page shows the new commit now, so the header needs no second click.
  await page.reload();
  await expect(title(page)).toHaveText(A);
  await review.getByRole("button", { name: "Needs work", exact: true }).click();
  await expect(review.getByRole("button", { name: "Needs work", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(line).toHaveCount(0);
  expect(sent).toBe(2);
});

test("the author of a pull request gets no review buttons", async ({ page }) => {
  await connect(page, D, { author: true });
  await expect(page.locator("[data-review]")).toHaveCount(0);
});
