// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The hint on your own PR that Claude never reviewed (docs/plans/review-v2/review-queue.md D16 and T15).
// Runs against serve.ts only: the fake Bitbucket, a temp git remote, and the fake Claude Code CLI.
import { test as base, expect, type Page } from "@playwright/test";
import { control, E2E_TOKEN, FAKE_URL, openApp, writes } from "./control";

const OWN = "Release the write lock after each entry";
const OTHER = "Batch cache writes in the sync worker";
const RUN_MS = 60_000;

const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ context }, use) => {
      const errors: string[] = [];
      context.on("weberror", (e) => errors.push(e.error().message));
      await control("reset");
      await control("claude", { stream: "tree" });
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const h1 = (page: Page) => page.locator("section[aria-label='Details'] h1");
const hint = (page: Page) => page.locator("[data-review-hint]");
const now = (page: Page) => hint(page).getByRole("button", { name: "Review now" });
const runRow = (page: Page) => page.locator("[data-run-kind='review']");
const open = async (page: Page, title: string) => {
  await page.locator("[data-row]", { hasText: title }).first().click();
  await expect(h1(page)).toHaveText(title);
};

async function connect(page: Page) {
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await control("state", { author: true });
}

// The review starts that the page sent.
function starts(page: Page) {
  const urls: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/api\/prs\/\d+\/(re)?review\b/.test(r.url())) urls.push(r.url());
  });
  return urls;
}

test("a double click on Review now starts one review with the named profile, and the hint goes for good", async ({ page }) => {
  await connect(page);
  const sent = starts(page);
  await open(page, OTHER);
  await expect(page.locator("#desc")).toBeVisible();
  await expect(hint(page)).toHaveCount(0);

  await open(page, OWN);
  // PR 1004 has comments of a reviewer.
  await expect(hint(page)).toContainText("Claude has not reviewed this pull request.");
  await expect(hint(page)).toContainText("Profile: Review.");
  await expect(now(page)).toBeEnabled();
  expect(sent).toEqual([]);
  // Both clicks come before the next render.
  await now(page).evaluate((b: HTMLElement) => {
    b.click();
    b.click();
  });
  await expect(hint(page)).toHaveCount(0);
  await expect(runRow(page)).toHaveAttribute("data-run-state", "done", { timeout: RUN_MS });
  expect(sent.map((u) => new URL(u).search)).toEqual(["?profile=general"]);
  await expect(hint(page)).toHaveCount(0);
  await page.reload();
  await expect(runRow(page)).toHaveAttribute("data-run-state", "done");
  await expect(hint(page)).toHaveCount(0);
  expect(await writes()).toEqual([]);
});

test("Dismiss works with the keyboard, keeps the focus, survives a reload, and starts nothing", async ({ page }) => {
  await connect(page);
  const sent = starts(page);
  await open(page, OWN);
  await expect(now(page)).toBeEnabled();
  await now(page).focus();
  await page.keyboard.press("Tab");
  await expect(hint(page).getByRole("button", { name: "Dismiss for this pull request" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(hint(page)).toHaveCount(0);
  await expect(page.locator("#review-btn")).toBeFocused();
  await page.reload();
  await expect(page.locator("#desc")).toBeVisible();
  await expect(page.locator("#review-btn")).toBeEnabled();
  await expect(hint(page)).toHaveCount(0);
  expect(sent).toEqual([]);
});

test("the late brief and the late runs do not move the page, and the brief hides the hint", async ({ page }) => {
  await connect(page);
  const late = Promise.withResolvers<void>();
  await page.route(/\/api\/prs\/\d+\/(brief|runs)$/, async (r) => {
    await late.promise;
    await r.continue();
  });
  await open(page, OWN);
  await expect(hint(page)).toContainText("Profile: …");
  await expect(now(page)).toBeDisabled();
  const top = async () => (await page.locator("#desc").boundingBox())?.y;
  const before = await top();
  late.resolve();
  await expect(hint(page)).toContainText("Profile: Review.");
  await expect(now(page)).toBeEnabled();
  expect(await top()).toBe(before as number);
  await page.locator("#review-btn").click();
  await expect(page.locator("#brief")).toBeVisible();
  await expect(hint(page)).toHaveCount(0);
});

test("a refused start says why and keeps the hint", async ({ page }) => {
  await connect(page);
  await open(page, OWN);
  await expect(now(page)).toBeEnabled();
  await page.route(/\/api\/prs\/\d+\/review\b/, (r) => r.fulfill({ status: 500, json: { error: "The disk is full." } }));
  await now(page).click();
  await expect(hint(page).getByRole("alert")).toContainText("The review did not start: The disk is full.");
  await expect(page.locator("[data-slot='toast']", { hasText: "did not start" })).toHaveCount(0);
  await page.unroute(/\/api\/prs\/\d+\/review\b/);
  await expect(now(page)).toBeEnabled();
  await now(page).click();
  await expect(runRow(page)).toHaveAttribute("data-run-state", "done", { timeout: RUN_MS });
});

test("390 px: the hint fits", async ({ page }) => {
  await connect(page);
  await open(page, OWN);
  await expect(now(page)).toBeEnabled();
  const dir = process.env.SHOTS_DIR;
  const shot = async (name: string) => {
    if (!dir) return;
    // The click on the row scrolls to the thread that waits for you.
    await page.locator("#desc").evaluate((e) => e.closest("[data-scroll]")?.scrollTo(0, 0));
    await page.screenshot({ path: `${dir}/${name}.png`, animations: "disabled" });
  };
  await shot("after-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await shot("after-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(now(page)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const box = await hint(page).boundingBox();
  expect((box?.x ?? 0) + (box?.width ?? 999)).toBeLessThanOrEqual(390);
  await shot("after-390");
  await hint(page).getByRole("button", { name: "Dismiss for this pull request" }).click();
  await expect(hint(page)).toHaveCount(0);
  await shot("before-390");
  await page.setViewportSize({ width: 1280, height: 800 });
  await shot("before-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await shot("before-dark");
});
