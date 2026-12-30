// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Detail header (Group 1a, plan pr-view-v4 2.1 and 2.2): the sticky action bar, the key, author, branch, and task links, the plain
// run buttons, the main button (ui-polish-design.md section 3), the More menu, and the Ask button. Runs against serve.ts only: the fake Bitbucket, a temp git remote, and the fake
// Claude Code CLI.
import { test as base, expect, type Page } from "@playwright/test";
import { APP_PORT, control, cssColor, E2E_TOKEN, FAKE_URL, JIRA_ISSUE, motion, openApp, posts, type Scenario } from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
// A run passes the git workspace, the fake CLI, and the validator.
const RUN_MS = 60_000;
// PR 1001 of PROJ1/sample-repo-2, from topic/sample-3 in the same repository.
const A = "Batch cache writes in the sync worker";
// PR 210, from a branch in the personal fork of its author (serve.ts).
const B = "Show build status on the release page";
const B_BRANCH = "feature/release_pipeline_observability_dashboard_rollout";

const test = base.extend<{ seen: { urls: string[]; logs: string[] } }>({
  seen: [
    async ({ context }, use) => {
      const seen = { urls: [] as string[], logs: [] as string[] };
      context.on("request", (r) => seen.urls.push(r.url()));
      context.on("console", (m) => seen.logs.push(m.text()));
      context.on("weberror", (e) => seen.logs.push(e.error().message));
      await control("reset");
      await use(seen);
      // Every test: only the local app gets requests, and the console holds no token and no CSP violation.
      expect(seen.urls.filter((u) => !u.startsWith(`${APP}/`))).toEqual([]);
      expect(seen.logs.filter((l) => l.includes(E2E_TOKEN))).toEqual([]);
      expect(seen.logs.filter((l) => /Content Security Policy|Content-Security-Policy/i.test(l))).toEqual([]);
    },
    { auto: true },
  ],
});

const row = (page: Page, title: string) => page.locator("[data-row]", { hasText: title }).first();
const bar = (page: Page) => page.locator("[data-actionbar]");
const pane = (page: Page) => page.locator("[data-scroll]");

// state: PR 210 shows in Needs you only with new messages (tall).
async function connect(page: Page, title: string, state: Partial<Scenario> = {}) {
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await control("state", state);
  await row(page, title).click();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(title);
}

test("the action bar sticks with the key and the title, scroll targets stop below it, and Ask opens the Ask box", async ({ page }) => {
  await connect(page, B, { tall: 8 });
  await expect(page.locator("#t-2000000")).toBeVisible();
  // The PR opens at its first new message, so the bar is stuck at once.
  await expect(bar(page)).toHaveAttribute("data-stuck");
  await pane(page).evaluate((e) => e.scrollTo(0, 0));
  await expect(bar(page)).not.toHaveAttribute("data-stuck");
  // The title gets the full width: the run buttons have their own row.
  const title = await page.locator("section[aria-label='Details'] h1").boundingBox();
  const askAtTop = await page.locator("#ask-btn").boundingBox();
  expect((askAtTop?.y ?? 0) >= (title?.y ?? 0) + (title?.height ?? 0)).toBe(true);

  await pane(page).evaluate((e) => e.scrollTo(0, e.scrollHeight));
  await expect(bar(page)).toHaveAttribute("data-stuck");
  await expect(bar(page)).toContainText("PLATFORM_RELEASE_ENGINEERING_TOOLS/release-pipeline-observability-dashboard #210");
  await expect(bar(page)).toContainText(B);
  const [b, p] = [await bar(page).boundingBox(), await pane(page).boundingBox()];
  if (!b || !p) throw new Error("no box");
  expect(Math.abs(b.y - p.y)).toBeLessThan(1);
  await expect(page.locator("#review-btn")).toBeInViewport();
  await expect(page.locator("#replies-btn")).toBeInViewport();
  expect(Number.parseFloat(await pane(page).evaluate((e) => e.style.scrollPaddingTop))).toBeCloseTo(b.height, 0);

  // n goes up to the first new message. It stops below the bar, not under it.
  await page.keyboard.press("n");
  const focused = await page.locator(":focus").boundingBox();
  expect(focused && focused.y >= b.y + b.height - 1).toBe(true);

  // Reduced motion: the title in the bar keeps its fade and has no movement.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await pane(page).evaluate((e) => e.scrollTo(0, e.scrollHeight));
  await expect(bar(page)).toHaveAttribute("data-stuck");
  const props = await bar(page)
    .locator("p")
    .evaluate((e) => getComputedStyle(e).transitionProperty);
  expect(props).toContain("opacity");
  expect(props).not.toContain("transform");

  // Ask in the bar does what q does: the Ask section opens with the focus in its box.
  await expect(page.locator("#ask-btn")).toHaveAccessibleName("Ask Claude");
  await page.locator("#ask-btn").click();
  await expect(page.locator("#ask-q")).toBeFocused();

  await pane(page).evaluate((e) => e.scrollTo(0, 0));
  await expect(bar(page)).not.toHaveAttribute("data-stuck");
});

test("branch links: the source branch of a fork PR opens in the fork, the copy button copies the name", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: APP });
  await connect(page, B, { tall: 1 });
  const src = page.locator(`[data-branch="${B_BRANCH}"]`);
  const link = src.getByRole("link", { name: B_BRANCH });
  await expect(link).toHaveAttribute(
    "href",
    `${FAKE_URL}/users/mlopez/repos/release-pipeline-observability-dashboard/browse?at=refs%2Fheads%2Ffeature%2Frelease_pipeline_observability_dashboard_rollout`,
  );
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  // The target repository has the recorded link of another host, so its branch shows without a link.
  await expect(page.locator('[data-branch="topic/sample-4"]').getByRole("link")).toHaveCount(0);

  // The copy button of the source branch is always visible (H3). Keyboard focus reaches it. The target branch has none.
  const copy = src.getByRole("button", { name: `Copy ${B_BRANCH}` });
  await expect(copy).toBeVisible();
  await expect(copy).toHaveCSS("opacity", "1");
  await expect(page.locator('[data-branch="topic/sample-4"]').getByRole("button")).toHaveCount(0);
  await copy.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(B_BRANCH);
  await expect(page.getByRole("status").filter({ hasText: `Copied ${B_BRANCH}.` })).toHaveCount(1);

  // A PR from the same repository: the source branch opens there.
  await row(page, A).click();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(A);
  await expect(page.locator('[data-branch="topic/sample-3"]').getByRole("link")).toHaveAttribute(
    "href",
    `${FAKE_URL}/projects/PROJ1/repos/sample-repo-2/browse?at=refs%2Fheads%2Ftopic%2Fsample-3`,
  );
});

const detail = (page: Page) => page.locator("section[aria-label='Details']");
const B_KEY = "PLATFORM_RELEASE_ENGINEERING_TOOLS/release-pipeline-observability-dashboard #210";
const B_WEB = `${FAKE_URL}/projects/PLATFORM_RELEASE_ENGINEERING_TOOLS/repos/release-pipeline-observability-dashboard/pull-requests/210`;
// PR 1004 of the token owner (scenario author).
const D = "Release the write lock after each entry";

test("the key opens the PR on the server, the author name opens the user page, and More opens or copies the PR link", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: APP });
  await connect(page, B, { tall: 1 });
  // The whole key is one link to the PR. The separate link icon is gone.
  const key = detail(page).getByRole("link", { name: B_KEY, exact: true });
  await expect(key).toHaveAttribute("href", B_WEB);
  await expect(key).toHaveAttribute("target", "_blank");
  await expect(key).toHaveAttribute("rel", "noopener noreferrer");
  await expect(detail(page).getByRole("link", { name: /^Open in / })).toHaveCount(0);

  // serve.ts gives Maria a user link on the fake server (N2).
  const author = page.locator("[data-author]");
  await expect(author.getByRole("link", { name: "Maria Lopez" })).toHaveAttribute("href", `${FAKE_URL}/users/mlopez`);
  await expect(author).toContainText("Opened by Maria Lopez");
  // The byline names the author, so the Description heading does not repeat it.
  await expect(page.locator("#h-desc")).toHaveText("Description");

  // More: open the PR on the server, or copy its link. A reviewer PR has no session consult items.
  await page.locator("#more-btn").click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Open on Bitbucket" })).toHaveAttribute("href", B_WEB);
  await expect(menu.getByRole("menuitem", { name: /^Copy for your session/ })).toHaveCount(0);
  await menu.getByRole("menuitem", { name: "Copy the pull request link" }).click();
  await expect(menu).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(B_WEB);
  await expect(page.getByRole("status").filter({ hasText: "Copied the pull request link." })).toHaveCount(1);
  // Keyboard: Enter opens the menu, Esc closes it and gives the focus back. Letters stay in the menu.
  await page.locator("#more-btn").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(page.locator("[role='menu']:focus-within")).toBeVisible();
  await page.keyboard.press("j");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.locator("#more-btn")).toBeFocused();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(B);

  // Alex's recorded user link has another host, so his name stays text.
  await row(page, A).click();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(A);
  await expect(author).toContainText("Alex");
  await expect(author.getByRole("link")).toHaveCount(0);
});

test("motion: keyboard opens and jumps do not animate, chevrons turn at once, and reduced motion keeps only fades", async ({ page }) => {
  await connect(page, B, { tall: 2 });
  await expect(page.locator(".rl-chev").first()).toHaveCSS("transition-duration", "0s");

  // A delayed hover open of a tooltip fades and zooms in. The tooltip of the previous trigger can still play its exit.
  const tip = page.locator("[data-slot='tooltip-content']", { hasText: "More actions" });
  await page.locator("#more-btn").hover();
  await expect(tip).toBeVisible();
  await expect(tip).not.toHaveAttribute("data-instant");
  expect((await motion(tip)).name).toBe("enter");
  await page.mouse.move(0, 0);
  await expect(tip).toHaveCount(0);

  // A keyboard focus open of a tooltip shows at once.
  await page.locator("#more-btn").focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(page.locator("#more-btn")).toBeFocused();
  await expect(tip).toBeVisible();
  await expect(tip).toHaveAttribute("data-instant");
  expect(await motion(tip)).toEqual({ name: "none", running: 0 });

  // Menu: Enter and ArrowDown open it at once, a click animates it.
  const menu = page.locator("[data-slot='dropdown-menu-content']");
  for (const key of ["Enter", "ArrowDown"]) {
    await page.keyboard.press(key);
    await expect(menu).toBeVisible();
    expect(await motion(menu), key).toEqual({ name: "none", running: 0 });
    await expect(page.locator("[role='menu']:focus-within")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(page.locator("#more-btn")).toBeFocused();
  }
  await page.locator("#more-btn").click();
  await expect(menu).toBeVisible();
  expect((await motion(menu)).name).toBe("enter");
  await expect(page.locator("[role='menu']:focus-within")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  // n jumps to the next new message. The target gets a static highlight while it holds the focus.
  await page.keyboard.press("n");
  const first = page.locator(":focus");
  await expect(first).toHaveAttribute("data-jump", "");
  const id = await first.getAttribute("id");
  await expect(first).toHaveCSS("background-color", await cssColor(page, "--sel"));
  expect(await first.evaluate((e) => e.getAnimations().length)).toBe(0);
  await page.keyboard.press("n");
  await expect(page.locator(":focus")).not.toHaveAttribute("id", id ?? "");
  await expect(page.locator(`#${id}`)).not.toHaveAttribute("data-jump");

  // ? opens the help sheet and its backdrop at once. fix.e2e.ts checks that a click still animates a dialog.
  await page.keyboard.press("?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help).toBeVisible();
  expect(await motion(help)).toEqual({ name: "none", running: 0 });
  expect(await motion(page.locator("[data-slot='dialog-overlay']"))).toEqual({ name: "none", running: 0 });
  await page.keyboard.press("Escape");
  await expect(help).toHaveCount(0);

  // Reduced motion: fades stay, movement goes, and spinners stop.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const reduced = await page.evaluate(() => {
    const make = (cls: string) => {
      const el = document.createElement("div");
      el.className = cls;
      el.setAttribute("data-open", "");
      document.body.append(el);
      return el;
    };
    const enter = make("rl-enter");
    const pop = make("data-open:zoom-in-95 data-[side=bottom]:slide-in-from-top-2");
    pop.setAttribute("data-side", "bottom");
    const spin = make("animate-spin");
    const out = {
      enter: getComputedStyle(enter).transitionProperty,
      scale: getComputedStyle(pop).getPropertyValue("--tw-enter-scale"),
      shift: getComputedStyle(pop).getPropertyValue("--tw-enter-translate-y"),
      spin: getComputedStyle(spin).animationName,
    };
    for (const el of [enter, pop, spin]) el.remove();
    return out;
  });
  expect(reduced.enter).toContain("opacity");
  expect(reduced.enter).not.toContain("transform");
  expect(reduced).toMatchObject({ scale: "1", shift: "0", spin: "none" });
});

// The brief of a PR without a task ID offers "Set up task IDs". It opens the same section as a chip without a link pattern.
test("Set up task IDs in the brief opens Settings, Task IDs, and Back returns to the PR", async ({ page }) => {
  await connect(page, A);
  const pr = new URL(page.url()).pathname;
  await page.keyboard.press("r");
  const brief = page.locator("#brief");
  await expect(brief).toContainText("No task ID found.");
  await brief.getByRole("button", { name: "Set up task IDs" }).click();
  await expect(page).toHaveURL(`${APP}/settings/task-ids`);
  await expect(page.getByRole("heading", { name: "Task IDs" })).toBeFocused();
  await page.goBack();
  await expect.poll(() => new URL(page.url()).pathname).toBe(pr);
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(A);
});

test("task chips: a chip without a link pattern opens Settings, Task IDs; with a pattern it opens the task", async ({ page }) => {
  await connect(page, A, { task: true });
  const chip = detail(page).locator(`header [data-task-chip="${JIRA_ISSUE}"]`);
  // The dashed border and the name carry the missing link, not only the color (H2).
  await expect(chip).toHaveAccessibleName(`${JIRA_ISSUE}. No task link yet. Opens Settings, Task IDs.`);
  await expect(chip).toHaveCSS("border-style", "dashed");
  await chip.click();
  await expect(page).toHaveURL(`${APP}/settings/task-ids`);
  await expect(page.getByRole("heading", { name: "Task IDs" })).toBeFocused();

  await page.getByLabel("Task link (optional)").fill("https://tracker.example.test/browse/{key}");
  await expect(page.locator("#taskids-status")).toHaveText("Saved. The inbox finds the task IDs again in the background.");
  await page.getByRole("button", { name: "Close the settings" }).click();
  await row(page, A).click();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(A);
  const link = detail(page).locator("header").getByRole("link", { name: JIRA_ISSUE, exact: true });
  await expect(link).toHaveAttribute("href", `https://tracker.example.test/browse/${JIRA_ISSUE}`);
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveCSS("border-style", "solid");
});

test("Review and Draft replies are plain buttons; a zero count explains itself; an own PR has the session consult in More", async ({
  page,
}) => {
  await connect(page, A);
  // No split button and no profile name in a label (plan pr-view-v4 2.2).
  await expect(page.locator("#review-btn")).toHaveText("Review");
  await expect(page.locator("#review-btn-menu, #replies-btn-menu")).toHaveCount(0);
  await expect(page.locator("#ask-btn")).toHaveText("Ask");

  // Your message is the newest in the one open thread, so a click explains why no run starts.
  const replies = page.locator("#replies-btn");
  await expect(replies).toHaveAccessibleName("Draft replies");
  await replies.click();
  const pop = page.locator("[data-slot='popover-content']");
  await expect(pop).toContainText("No thread waits for your reply.");
  await expect(pop).toContainText("Your message is the newest in the open thread. It waits for the other person.");
  // Esc closes the popover only. The PR stays open.
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);
  await expect(replies).toBeFocused();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(A);
  await expect(page.locator("[data-run-kind='reply']")).toHaveCount(0);

  // A your-turn thread gives the count, and a click starts the run with the brief profile.
  await control("state", { turns: 2 });
  await expect(replies).toHaveAccessibleName("Draft replies, 2 threads");
  await expect(replies).toHaveText(/^Draft replies\s*2$/, { useInnerText: true });
  await replies.click();
  await expect(page.locator("[data-run-kind='reply']")).toHaveAttribute("data-run-state", "done", { timeout: RUN_MS });
  await expect(page.locator("[data-run-kind='reply']")).toContainText("Review profile");

  // docs/plans/thread-outcome.md: both threads have a draft now, so no thread still needs a reply and the count goes.
  await expect(replies).toHaveAccessibleName("Draft replies");
  // A pane of 520 px or less shows "Replies". Every button keeps a text label, and the stuck title hides.
  await page.setViewportSize({ width: 800, height: 800 });
  await expect(replies).toHaveText(/^Replies$/, { useInnerText: true });
  await expect(page.locator("#ask-btn")).toHaveText("Ask");
  // The one pane layout moves Ask, Explain, and Draft replies into More. The two reply drafts lead, so Review moves there too, and the
  // main button and More stay on one row.
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(A);
  await expect(page.locator("#ask-btn, #explain-btn, #replies-btn, #review-btn")).toHaveCount(0);
  await expect(page.locator("[data-pr-primary]")).toHaveAccessibleName("Check 2 drafts");
  // A reviewer PR: Approve and Needs work stay in the bar with the main button and More.
  await expect(page.locator("[data-actionbar] [data-review]")).toHaveCount(2);
  expect(await barRows(page)).toBe(1);
  await page.locator("#more-btn").click();
  const moved = page.getByRole("menu").locator("[data-moved]");
  await expect(moved).toHaveText(["Reviewr", "Ask Claudeq", "Explain this PRw", "Draft replies"]);
  await page.getByRole("menu").getByRole("menuitem", { name: "Ask Claude" }).click();
  await expect(page.locator("#ask-q")).toBeFocused();
  // Esc closes Ask. The focus goes back to More, the place of the Ask action.
  await page.keyboard.press("Escape");
  await expect(page.locator("#more-btn")).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 900 });

  // An own PR: More holds the session consult (docs/plans/session-consult.md). tests/e2e/consult.e2e.ts covers its dialogs.
  await control("state", { author: true });
  await row(page, D).click();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(D);
  await expect(page.locator("[data-author]")).toContainText("Opened by You");
  await page.locator("#more-btn").click();
  const copy = page.getByRole("menu").getByRole("menuitem", { name: /^Copy for your session…/ });
  await expect(copy).not.toContainText("Planned");
  await expect(copy).not.toHaveAttribute("aria-disabled", "true");
  await expect(page.getByRole("menu").getByRole("menuitem", { name: /Paste/ })).toHaveCount(0);
  await expect(page.locator("[role='menu']:focus-within")).toBeVisible();
  await page.keyboard.press("Escape");
  // Two reviewer comments have no verdict, so Judge comments leads. The one pane layout still keeps the action bar on one row.
  await expect(page.locator("[data-pr-primary]")).toHaveAttribute("id", "fix-btn");
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(D);
  expect(await barRows(page)).toBe(1);
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("one main button follows the state: Review, Check N drafts, then Post; Post in the header only opens the confirm", async ({
  page,
}) => {
  await connect(page, A);
  const lead = page.locator("[data-pr-primary]");
  const fill = await cssColor(page, "--primary");
  await expect(lead).toHaveCount(1);
  await expect(lead).toHaveAttribute("id", "review-btn");
  await expect(lead).toHaveCSS("background-color", fill);

  await page.keyboard.press("Shift+R");
  await page.getByLabel("Your note").press("Control+Enter");
  await expect(page.locator("[data-run-kind='review']")).toHaveAttribute("data-run-state", "done", { timeout: RUN_MS });
  // Two findings and one question wait. The nit in the More fold does not count. Review stays as an outline button.
  await expect(lead).toHaveCount(1);
  await expect(lead).toHaveAttribute("id", "check-btn");
  await expect(lead).toHaveAccessibleName("Check 3 drafts");
  await expect(page.locator("#review-btn")).not.toHaveCSS("background-color", fill);
  await expect(page.locator("#post-btn")).toHaveCount(0);
  // The title of the stuck bar keeps some room beside the buttons. The log gives the width for ui-polish-design.md section 12.
  await page.setViewportSize({ width: 1440, height: 900 });
  await pane(page).evaluate((e) => e.scrollTo(0, e.scrollHeight));
  await expect(bar(page)).toHaveAttribute("data-stuck");
  console.log(
    `Stuck title at 1440 px: ${(await bar(page).locator("p").boundingBox())?.width} px of ${(await bar(page).boundingBox())?.width}`,
  );

  // The button and key 2 go to the first draft. The button counts down with each decision.
  await lead.click();
  const drafts = page.locator("[data-draft]");
  await expect(drafts.first()).toBeFocused();
  await page.keyboard.press("a");
  await expect(drafts.nth(1)).toBeFocused();
  await expect(lead).toHaveAccessibleName("Check 2 drafts");
  // While a draft waits, Post is an outline button in the bottom bar.
  await expect(page.locator("[data-postbar] #post-btn")).toHaveCount(1);
  await expect(page.locator("#post-btn")).toHaveCount(1);
  await expect(page.locator("#post-btn")).not.toHaveCSS("background-color", fill);
  await page.keyboard.press("d");
  await expect(page.locator("[data-draft-question]")).toBeFocused();
  await expect(lead).toHaveAccessibleName("Check 1 draft");
  await page.keyboard.press("d");

  // No draft waits, so Post leads. The bar keeps its text and has no second Post button.
  await expect(lead).toHaveCount(1);
  await expect(lead).toHaveAttribute("id", "post-btn");
  await expect(lead).toHaveAccessibleName("Post to Bitbucket");
  await expect(bar(page).locator("#post-btn")).toHaveCount(1);
  await expect(page.locator("#post-btn")).toHaveCount(1);
  await expect(page.locator("[data-post-part]")).toContainText("Ready to post: 1 inline comment");

  // A click only opens the confirm. Then its Post is the filled button. Esc gives the focus back.
  await lead.click();
  const box = page.getByRole("dialog", { name: "Post 1 inline comment to PROJ1/sample-repo-2 #1001?" });
  const post = box.getByRole("button", { name: "Post", exact: true });
  await expect(post).toBeFocused();
  await expect(post).toHaveCSS("background-color", fill);
  await expect(lead).toHaveCount(1);
  await expect(lead).not.toHaveCSS("background-color", fill);
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  await expect(page.locator("#post-btn")).toBeFocused();
  expect(await posts()).toEqual([]);

  // The one pane layout: Review is in More. The brief gives the focus back to More.
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.locator("#review-btn")).toHaveCount(0);
  await expect(lead).toHaveAccessibleName("Post to Bitbucket");
  expect(await barRows(page)).toBe(1);
  await page.locator("#more-btn").click();
  await page.getByRole("menu").locator("[data-moved='review']").click();
  await expect(page.getByLabel("Your note")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("#brief")).toHaveCount(0);
  await expect(page.locator("#more-btn")).toBeFocused();
});

// The rows of the visible action bar buttons, by their top edge.
const barRows = (page: Page) =>
  page
    .locator("[data-actionbar] button")
    .evaluateAll(
      (els) => new Set(els.filter((e) => e.getClientRects().length > 0).map((e) => Math.round(e.getBoundingClientRect().top))).size,
    );
