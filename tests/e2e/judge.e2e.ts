// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/judge-comments.md WP-CE3: the Judge comments sheet on an own PR. F opens it with the reviewer comments ticked; one click
// judges them and proposes fixes for the valid ones (criterion 1). A wrong comment gets "Not valid", a push-back draft with a found
// quote, and no edit (criterion 3). "Apply 1 fix…" makes one commit, and Undo restores the clone (criterion 8). The fake Bitbucket gets
// no write before the post confirm (criterion 9). A new message marks its row "Out of date", takes it out of the batch buttons, and
// raises N (criterion 10). The reply run gives proofs by default. The hidden switch judge-proof is on through the settings API, so the fix
// run gives proofs too.
// Runs against serve.ts only: the fake Bitbucket with the author PR 1004, a temp git remote with temp clones, and the fake CLI.
import { execFileSync } from "node:child_process";
import { test as base, expect, type Locator, type Page } from "@playwright/test";
import { APP_PORT, COMMIT_MS, cloneState, control, E2E_TOKEN, FAKE_URL, makeClone, openApp, posts, runStdin, writes } from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
const TITLE = "Release the write lock after each entry";
const PR_PATH = "/rest/api/1.0/projects/PROJ1/repos/sample-repo-4/pull-requests/1004";
const RUN_MS = 60_000;
// PR 1004: two general threads by the reviewer Alex. Each newest message is the root, so both wait for the author.
const LOCK = 5000001;
const LOOP = 5000002;

const NO_COVERAGE = { read: ["src/cache/flush.ts"], skipped: [], unavailable: [], notChecked: [] };
const answer = (thread: number, o: Record<string, unknown>) => ({
  thread,
  action: "reply",
  evidenceStatus: "code",
  resolve: false,
  resolveEvidence: "",
  cites: [],
  group: null,
  ...o,
});
// The judge step: LOCK is valid; LOOP is wrong, because the PR takes the lock per entry on purpose. Both quotes are lines of
// src/cache/flush.ts at the source head of PR 1004 (tests/support/review-fixture.ts FLUSH_HEAD).
const VERDICTS = {
  summary: "Judged 2 comments.",
  replies: [
    answer(LOCK, {
      body: "Good catch. I will release the lock in a `finally` block.",
      reason: "write() can throw before the release.",
      judgement: "valid",
      proof: { path: "src/cache/flush.ts", line: 5, quote: "lock.release();" },
    }),
    answer(LOOP, {
      body: "The PR takes the lock per entry on purpose, so other writers can run between entries.",
      reason: "The title of the PR asks for a lock per entry.",
      judgement: "invalid",
      proof: { path: "src/cache/flush.ts", line: 3, quote: "const lock = cache.lock();" },
    }),
  ],
  coverage: NO_COVERAGE,
  notes: [],
};
// The fix step takes only the valid thread LOCK.
const FIX = {
  summary: "One fix.",
  threads: [{ thread: LOCK, fixed: true, reason: "Release the lock in a `finally` block.", proof: null }],
  edits: [
    {
      thread: LOCK,
      path: "src/cache/flush.ts",
      old: "    write(entry);\n    lock.release();\n",
      new: "    try {\n      write(entry);\n    } finally {\n      lock.release();\n    }\n",
    },
  ],
  coverage: NO_COVERAGE,
};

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
      expect(seen.logs.filter((l) => l.includes(E2E_TOKEN))).toEqual([]);
      expect(seen.logs.filter((l) => /Content Security Policy|Content-Security-Policy/i.test(l))).toEqual([]);
    },
    { auto: true },
  ],
});

const sheet = (page: Page) => page.getByRole("dialog", { name: "Judge comments" });
const row = (page: Page, id: number) => sheet(page).locator(`[data-judge-row='${id}']`);
const pick = (page: Page, list: string) => sheet(page).getByRole("list", { name: list }).getByRole("checkbox");
const pressed = (page: Page, id: number) => row(page, id).locator("[aria-pressed='true']");
const runRow = (page: Page, kind: string) => page.locator(`[data-run-kind='${kind}']`);
const applyDialog = (page: Page) => page.getByRole("dialog", { name: /^Apply \d+ edits? from \d+ comments?$/ });
const scrollBox = (page: Page) => page.locator("section[aria-label='Details'] [data-scroll]").first();
const edge = (l: Locator, side: "left" | "right") => l.evaluate((e, s) => e.getBoundingClientRect()[s], side);
const width = (l: Locator) => l.evaluate((e) => e.getBoundingClientRect().width);
// The sheets slide in, so a box test waits for the end of the slide.
const settle = (l: Locator) => l.evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)).then(() => undefined));
const git = (path: string, args: string[]) => execFileSync("git", ["-C", path, ...args], { encoding: "utf8" }).trim();

// Saves the token, turns on the hidden switch judge-proof of the Review profile through the settings API, and opens PR 1004.
async function connect(page: Page) {
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  const status = await page.evaluate(async () => {
    const headers = {
      "X-RL-Session": document.querySelector<HTMLMetaElement>('meta[name="rl-session"]')?.content ?? "",
      "Content-Type": "application/json",
    };
    const s = (await (await fetch("/api/settings", { headers })).json()) as { baseUrl: string; profiles: { variants?: string[] }[] };
    const [first, ...rest] = s.profiles;
    const profiles = [{ ...first, variants: [...(first?.variants ?? []), "judge-proof"] }, ...rest];
    return (await fetch("/api/settings", { method: "PUT", headers, body: JSON.stringify({ baseUrl: s.baseUrl, profiles }) })).status;
  });
  expect(status).toBe(200);
  await control("state", { author: true });
  await page.locator("[data-row]", { hasText: TITLE }).first().click();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(TITLE);
}

// F opens the sheet with both reviewer comments ticked. Ctrl+Enter judges them; the sheet shows the Verdicts screen.
async function judge(page: Page, fix: boolean) {
  await page.locator("#fix-btn").focus();
  await page.keyboard.press("Shift+F");
  const box = sheet(page);
  await expect(pick(page, "Reviewer comments")).toHaveCount(2);
  await expect(pick(page, "Reviewer comments").and(page.locator(":checked"))).toHaveCount(2);
  const start = box.getByRole("button", { name: "Judge 2 comments" });
  await expect(start).toBeFocused();
  await expect(box.getByText("Judge with: PR Review Inbox run · Review")).toBeVisible();
  const option = box.getByRole("checkbox", { name: "Then propose fixes for the valid comments" });
  await expect(option).toBeChecked();
  if (!fix) await option.uncheck();
  await start.focus();
  await page.keyboard.press("Control+Enter");
  await expect(box.locator("#judge-state")).toContainText(/Judging 2 comments…|Proposing fixes|^$/);
  await expect(runRow(page, "reply")).toHaveAttribute("data-run-state", "done", { timeout: RUN_MS });
  if (fix) await expect(runRow(page, "fix")).toHaveAttribute("data-run-state", "done", { timeout: RUN_MS });
  await expect(row(page, LOCK)).toContainText("Valid", { timeout: RUN_MS });
}

test("one click judges both reviewer comments and proposes the valid fix; Accept and Apply; nothing reaches Bitbucket before the confirm", async ({
  page,
}) => {
  await connect(page);
  // N: both reviewer comments have no verdict yet.
  await expect(page.locator("#fix-btn")).toHaveAccessibleName("Judge comments, 2 comments without a current verdict");
  await expect(page.locator("#fix-btn")).toContainText("Judge comments");
  await control("claude", { stream: "tree", replies: VERDICTS, fix: FIX });
  await judge(page, true);

  // The fix step got only the valid thread.
  await expect.poll(runStdin, { timeout: RUN_MS }).toContain(`\nFix threads: ${LOCK} (comment ${LOCK})\n`);
  // Criterion 1 and 3: each row has one verdict with its checked quote. The valid one has a proposal and starts on Fix. The wrong one
  // starts on Push back and has no edit.
  await expect(row(page, LOCK)).toContainText("Quote found at src/cache/flush.ts:5");
  await expect(row(page, LOCK)).toContainText("Fix proposed");
  await expect(pressed(page, LOCK)).toHaveText("Fix");
  await expect(row(page, LOOP)).toContainText("Not valid");
  await expect(row(page, LOOP)).toContainText("Quote found at src/cache/flush.ts:3");
  await expect(row(page, LOOP)).not.toContainText("Fix proposed");
  await expect(pressed(page, LOOP)).toHaveText("Push back");
  await expect(page.locator(`#t-${LOOP} [data-fix] [data-fix-edit]`)).toHaveCount(0);
  // The open panel is not modal: the page keeps its accessible names (docs/plans/judge-panel.md WP1).
  await expect(page.locator("#fix-btn")).toHaveAccessibleName("Judge comments, 0 comments without a current verdict");

  // Enter expands a row: the comment, the reply draft, and the edit count of its fix.
  await row(page, LOOP)
    .getByRole("button", { name: /^Details/ })
    .press("Enter");
  await expect(row(page, LOOP)).toContainText("The PR takes the lock per entry on purpose");

  // The panel has its own Apply, so the bar has none while the panel is open. It comes back after Close.
  const barApply = page.locator("[data-fixbar]").getByRole("button", { name: /^Apply / });
  await expect(barApply).toHaveCount(0);
  await sheet(page).getByRole("button", { name: "Close", exact: true }).last().click();
  await expect(sheet(page)).toBeHidden();
  await expect(barApply).toHaveText("Apply 1 edit from 1 comment");
  await page.locator("#fix-btn").click();
  await expect(barApply).toHaveCount(0);

  // Accept takes the push-back draft. It goes to Ready to post. Nothing posts.
  const accept = sheet(page).getByRole("button", { name: "Accept 1 reply" });
  await accept.click();
  await expect(sheet(page).getByRole("button", { name: /^Accept \d/ })).toHaveCount(0);
  expect(await writes()).toEqual([]);

  // Criterion 8: Apply opens the apply dialog with the one edit of the Fix row. It makes one commit; Undo restores the clone.
  const path = await makeClone(1004);
  const before = (await cloneState(path)).head;
  await sheet(page).getByRole("button", { name: "Apply 1 fix…" }).click();
  const box = applyDialog(page);
  await expect(box).toHaveAccessibleName("Apply 1 edit from 1 comment");
  await box.getByRole("button", { name: "Set the folder" }).click();
  const form = page.getByRole("dialog", { name: "Your clone of PROJ1/sample-repo-4" });
  await form.getByLabel("Clone folder").fill(path);
  await form.getByRole("button", { name: "Save folder" }).click();
  await expect(form).toBeHidden({ timeout: COMMIT_MS });
  await box.getByRole("button", { name: "Apply and commit" }).click();
  await expect(box).toBeHidden({ timeout: COMMIT_MS });
  expect(git(path, ["rev-parse", "HEAD^"])).toBe(before);
  expect(git(path, ["diff", "--name-only", "HEAD^", "HEAD"])).toBe("src/cache/flush.ts");
  expect(git(path, ["status", "--porcelain"])).toBe("");
  // ux-audit-2026-12-22.md finding 18: the "Fixed in" reply joins the batch button. Undo takes it away again.
  await page.locator("#fix-btn").click();
  await expect(row(page, LOCK)).toContainText("Fixed in");
  await expect(sheet(page).getByRole("button", { name: "Accept 1 reply" })).toBeVisible();
  await page.keyboard.press("Escape");
  const card = page.locator(`#t-${LOCK} [data-fix]`);
  await card.getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await cloneState(path)).head, { timeout: COMMIT_MS }).toBe(before);
  expect(await writes()).toEqual([]);

  // Up and Down move between the row heads. Push back on the valid row with a proposal is "Don't fix" with a reason. The focus stays
  // in the sheet, and the "Won't fix" draft waits for its Accept.
  await page.locator("#fix-btn").click();
  // The sheet opens on the Verdicts screen with the focus on its primary button.
  await expect(sheet(page).getByRole("button", { name: "Apply 1 fix…" })).toBeFocused();
  const heads = sheet(page).locator("[data-judge-row] [data-nav='head']");
  await expect(heads).toHaveCount(2);
  await heads.first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(heads.last()).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(heads.first()).toBeFocused();
  const lockHead = row(page, LOCK).getByRole("button", { name: /^Details/ });
  await row(page, LOCK).getByRole("button", { name: "Push back" }).click();
  const why = row(page, LOCK).getByLabel("Why not fix it?");
  await expect(why).toBeFocused();
  await why.fill("The caller releases the lock.");
  await why.press("Control+Enter");
  await expect(row(page, LOCK)).toContainText("Won't fix");
  await expect(pressed(page, LOCK)).toHaveText("Push back");
  await expect(lockHead).toBeFocused();
  await expect(sheet(page).getByRole("button", { name: "Accept 1 reply" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toBeHidden();
  // The focus goes back to the opener.
  await expect(page.locator("#fix-btn")).toBeFocused();
  expect(await writes()).toEqual([]);

  // Criterion 9: the post confirm sends exactly the accepted push-back.
  await expect(page.getByText("Ready to post: 1 reply", { exact: true })).toBeVisible();
  await page.locator("#post-btn").click();
  const confirm = page.getByRole("dialog", { name: "Post 1 reply to PROJ1/sample-repo-4 #1004?" });
  await confirm.getByRole("button", { name: "Post", exact: true }).click();
  await expect(confirm).toBeHidden();
  expect(await writes()).toEqual([`POST ${PR_PATH}/comments`]);
});

test("a new message marks its row Out of date, takes it out of the batch buttons, and raises N; f opens one comment", async ({ page }) => {
  await connect(page);
  await control("claude", { stream: "tree", replies: VERDICTS });
  await judge(page, false);
  await expect(page.locator("#fix-btn")).toHaveAccessibleName("Judge comments, 0 comments without a current verdict");
  const box = sheet(page);
  await expect(box.getByRole("button", { name: "Propose fixes for 1" })).toBeVisible();
  await expect(box.getByRole("button", { name: "Accept 1 reply" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();

  // Alex answers LOOP. Its push-back draft is out of date.
  await posts({ answer: { parent: LOOP, text: "The PR title says per entry, but the ticket asks for one lock.", pr: 1004 } });
  await control("state", {});
  await expect(page.locator("#fix-btn")).toHaveAccessibleName("Judge comments, 1 comment without a current verdict", { timeout: RUN_MS });
  await page.locator("#fix-btn").click();
  // N > 0 opens screen 1 with the out-of-date comment ticked. Its verdict waits on the Verdicts screen.
  await expect(box.getByRole("button", { name: "Judge 1 comment" })).toBeVisible();
  await box.getByRole("button", { name: /^Verdicts/ }).click();
  await expect(row(page, LOOP)).toContainText("Out of date");
  await expect(box.getByRole("button", { name: /^Accept \d/ })).toHaveCount(0);
  await expect(box.getByRole("button", { name: "Propose fixes for 1" })).toBeVisible();
  await page.keyboard.press("Escape");

  // f on the thread opens screen 1 with only that comment ticked. The out-of-date comment gets a new judge run.
  await page.locator(`#th-${LOOP}`).click();
  await page.keyboard.press("f");
  await expect(pick(page, "Reviewer comments").and(page.locator(":checked"))).toHaveCount(1);
  await expect(box.getByRole("button", { name: "Judge 1 comment" })).toBeVisible();
  await expect(box.getByRole("button", { name: /^Propose fixes/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  // A comment with a current Valid verdict needs no new verdict, so it goes to a fix run, as in the Fix list.
  await page.locator(`#th-${LOCK}`).click();
  await page.keyboard.press("f");
  await expect(box.getByRole("button", { name: "Propose fixes for 1" })).toBeVisible();
  await expect(box.getByRole("button", { name: /^Judge \d/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  expect(await writes()).toEqual([]);
});

test("the panel leaves the page live: a shell key works in the page while the judge run works; Esc closes the log, then the panel", async ({
  page,
}) => {
  await connect(page);
  // The run hangs, so the judge step stays running.
  await control("claude", { stream: "tree", hang: true });
  await page.locator("#fix-btn").focus();
  await page.keyboard.press("Shift+F");
  const box = sheet(page);
  await expect(box).toHaveAttribute("aria-modal", "false");
  await box.getByRole("button", { name: "Judge 2 comments" }).click();
  await expect(runRow(page, "reply")).toHaveAttribute("data-run-state", "running", { timeout: RUN_MS });
  await expect(box).toBeVisible();
  await expect(page.locator("[data-slot='dialog-overlay']")).toHaveCount(0);

  // A click in the page leaves the panel open. The page gets narrower beside the panel, so the panel covers no part of the thread head.
  // With the focus in the page, the shell key 3 opens the run log.
  await page.locator(`#th-${LOOP}`).click();
  await expect(page.locator(`#th-${LOOP}`)).toBeFocused();
  await expect(box).toBeVisible();
  await page.keyboard.press("3");
  const log = page.locator("#run-log");
  await expect(log).toBeVisible();
  await expect(box).toBeVisible();
  // T3: the log opens over the panel when the pane cannot hold the page and two 520 px sheets, and beside the panel when it can.
  // The page always ends where the sheets start.
  const pane = () => page.locator(".rl-detail").evaluate((e) => e.clientWidth);
  const right = () => log.evaluate((e) => getComputedStyle(e).right);
  await settle(log);
  expect(await pane()).toBeLessThan(1360);
  expect(await right()).toBe("0px");
  expect(await width(scrollBox(page))).toBe(380);
  expect(await edge(scrollBox(page), "right")).toBeLessThanOrEqual(await edge(box, "left"));
  await page.setViewportSize({ width: 2600, height: 800 });
  await expect.poll(pane).toBeGreaterThanOrEqual(1360);
  await expect.poll(right).toBe("520px");
  await expect.poll(() => width(scrollBox(page))).toBe(964);
  await settle(log);
  expect(await edge(scrollBox(page), "right")).toBeLessThanOrEqual(await edge(box, "left"));
  expect(await edge(log, "right")).toBeLessThanOrEqual(await edge(box, "left"));
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect.poll(right).toBe("0px");
  await expect.poll(() => width(scrollBox(page))).toBe(380);

  // Esc closes the log first, then the panel. The focus stays in the page, and the run goes on.
  await page.keyboard.press("Escape");
  await expect(log).toBeHidden();
  await expect(box).toBeVisible();
  await expect(page.locator(`#th-${LOOP}`)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  await expect(page.locator(`#th-${LOOP}`)).toBeFocused();
  await expect(runRow(page, "reply")).toHaveAttribute("data-run-state", "running");

  // With the focus in the panel, the shell keys stay off. Esc gives the focus back to the opener.
  await page.keyboard.press("Shift+F");
  await expect(box).toBeVisible();
  expect(await box.evaluate((e) => e.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("3");
  await expect(log).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  await expect(page.locator(`#th-${LOOP}`)).toBeFocused();

  await runRow(page, "reply").getByRole("button", { name: "Cancel" }).click();
  await expect(runRow(page, "reply")).toHaveAttribute("data-run-state", "cancelled", { timeout: RUN_MS });

  // The close button gives the focus back to the opener.
  await page.locator(`#th-${LOOP}`).focus();
  await page.keyboard.press("Shift+F");
  await expect(box).toBeVisible();
  await box.getByRole("button", { name: "Close Judge comments" }).click();
  await expect(box).toBeHidden();
  await expect(page.locator(`#th-${LOOP}`)).toBeFocused();

  // T4, the narrow layout: below an 840 px pane the panel takes the whole pane and the page hides. Esc closes the panel before Back,
  // so the PR stays, and the focus goes back to the opener.
  await page.setViewportSize({ width: 400, height: 860 });
  await page.locator(`#th-${LOOP}`).focus();
  await page.keyboard.press("Shift+F");
  await expect(box).toBeVisible();
  await settle(box);
  expect(await width(box)).toBe(await pane());
  await expect(page.locator("section[aria-label='Details'] h1")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(TITLE);
  await expect(page.locator(`#th-${LOOP}`)).toBeFocused();
  // The run log takes the whole pane too, and Esc gives the focus back to its opener.
  await page.keyboard.press("3");
  await expect(log).toBeVisible();
  await settle(log);
  expect(await width(log)).toBe(await pane());
  await expect(page.locator("section[aria-label='Details'] h1")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(log).toBeHidden();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(TITLE);
  await expect(page.locator(`#th-${LOOP}`)).toBeFocused();
  await expect(page.locator(".rl-list")).toBeHidden();
  expect(await writes()).toEqual([]);
});

// docs/plans/judge-panel.md section 10 (WP-R1): the page gets narrower beside the panel, so the panel hides no part of it.
test("the page gets narrower beside the panel: the pane width rules follow, the scroll position stays, and the action bar fits", async ({
  page,
}) => {
  // A low window, so the page scrolls far enough to put the thread head at the top of the scroll box.
  await page.setViewportSize({ width: 1280, height: 300 });
  await connect(page);
  const box = sheet(page);
  const head = page.locator(`#th-${LOOP}`);
  const excerpt = head.locator(".rl-wide-pane");
  // T1 and T2 without the panel: the scroll box takes the whole pane, and a closed thread head shows its excerpt.
  expect(await width(scrollBox(page))).toBe(900);
  await expect(head).toHaveAttribute("aria-expanded", "true");
  await head.click();
  await expect(head).toHaveAttribute("aria-expanded", "false");
  await expect(excerpt).toBeVisible();

  // T5: CSS scroll anchoring keeps the top element of the scroll box at its place in the window when the page gets narrower.
  const top = () =>
    scrollBox(page).evaluate(
      (s, id) => (document.getElementById(id)?.getBoundingClientRect().top ?? 0) - s.getBoundingClientRect().top,
      `th-${LOOP}`,
    );
  await head.focus();
  await scrollBox(page).evaluate((s, id) => {
    s.scrollTop += (document.getElementById(id)?.getBoundingClientRect().top ?? 0) - s.getBoundingClientRect().top;
  }, `th-${LOOP}`);
  expect(await scrollBox(page).evaluate((s) => s.scrollTop)).toBeGreaterThan(0);
  const before = await top();
  expect(Math.abs(before)).toBeLessThanOrEqual(2);
  await page.keyboard.press("Shift+F");
  await expect(box).toBeVisible();
  await settle(box);

  // T1: the scroll box ends where the panel starts.
  expect(await width(scrollBox(page))).toBe(380);
  expect(await edge(scrollBox(page), "right")).toBeLessThanOrEqual(await edge(box, "left"));
  expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(2);
  // T2: the narrow page hides the excerpt.
  await expect(excerpt).toBeHidden();
  // T6: each visible button of the action bar ends inside the scroll box.
  const past = await scrollBox(page).evaluate((s) => {
    const end = s.getBoundingClientRect().right;
    return [...s.querySelectorAll<HTMLElement>("[data-actionbar] button")]
      .filter((b) => b.checkVisibility({ visibilityProperty: true }) && b.getBoundingClientRect().right > end + 0.5)
      .map((b) => b.getAttribute("aria-label") ?? b.textContent);
  });
  expect(past).toEqual([]);

  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  await expect.poll(() => width(scrollBox(page))).toBe(900);
  await expect(excerpt).toBeVisible();

  // T1 in full width: the page beside the panel is 760 px wide.
  await page.locator("#fix-btn").focus();
  await page.keyboard.press("z");
  await expect.poll(() => width(scrollBox(page))).toBe(1280);
  await page.keyboard.press("Shift+F");
  await expect(box).toBeVisible();
  await settle(box);
  expect(await width(scrollBox(page))).toBe(760);
  expect(await edge(scrollBox(page), "right")).toBeLessThanOrEqual(await edge(box, "left"));
  expect(await writes()).toEqual([]);
});

// docs/plans/judge-panel.md WP3: the progress strip and the restore from the server state.
const bar = (page: Page) => page.locator("[data-judgebar]");
const steps = (l: Locator) => l.getByRole("list", { name: "Steps" });

test("the strip shows the judge step; a reload and a PR switch bring it back; Log opens the run log; Cancel stops the chain", async ({
  page,
}) => {
  await connect(page);
  await control("claude", { stream: "tree", hang: true });
  await page.locator("#fix-btn").focus();
  await page.keyboard.press("Shift+F");
  const box = sheet(page);
  await box.getByRole("button", { name: "Judge 2 comments" }).click();
  const state = box.locator("#judge-state");
  await expect(state).toHaveText("Judging 2 comments…");
  await expect(steps(box).locator("[aria-current='step']")).toHaveText("Judge");
  await expect(steps(box)).toContainText("Propose fixes");
  // The hanging run streamed its calls. The counters stay outside the live region.
  await expect(box.locator("[data-progress]")).toContainText(/[1-9]\d* tool calls?/, { timeout: RUN_MS });
  await expect(box.locator("[data-progress]")).toContainText(/\d+s$/m);
  await expect(runRow(page, "reply")).toContainText("Judging comments…");
  await expect(bar(page)).toHaveCount(0);

  // The closed panel moves the strip to the bottom bar.
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  await expect(bar(page)).toContainText("Judging 2 comments…");
  await expect(page.locator("[data-fixbar]")).toHaveCount(0);

  // A reload: the strip and the rows come from the server state.
  await page.reload();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(TITLE);
  await expect(bar(page)).toContainText("Judging 2 comments…");
  await expect(bar(page).locator("[data-progress]")).toContainText(/[1-9]\d* tool calls?/);
  await expect(page.locator("#fix-btn")).toHaveAccessibleName("Judge comments, 0 comments without a current verdict");
  // A PR switch and back.
  await page.locator("[data-row]").filter({ hasNotText: TITLE }).first().click();
  await expect(page.locator("section[aria-label='Details'] h1")).not.toHaveText(TITLE);
  await expect(bar(page)).toHaveCount(0);
  await page.locator("[data-row]", { hasText: TITLE }).first().click();
  await expect(bar(page)).toContainText("Judging 2 comments…");
  await page.locator("#fix-btn").focus();
  await page.keyboard.press("Shift+F");
  await expect(state).toHaveText("Judging 2 comments…");
  await expect(row(page, LOCK)).toContainText("Judging…");
  await expect(row(page, LOOP)).toContainText("Judging…");
  await expect(bar(page)).toHaveCount(0);

  // Log opens the log of the step. Esc closes it and gives the focus back.
  const logButton = box.getByRole("button", { name: "Log" });
  await logButton.click();
  await expect(page.locator("#run-log")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#run-log")).toBeHidden();
  await expect(logButton).toBeFocused();

  await box.getByRole("button", { name: "Cancel" }).click();
  await expect(runRow(page, "reply")).toHaveAttribute("data-run-state", "cancelled", { timeout: RUN_MS });
  await expect(state).toHaveText("Stopped. The judge step was cancelled.");
  await expect(state).toBeFocused();
  await expect(row(page, LOCK)).toContainText("Not judged: the first run was cancelled.");

  // The reason also comes back after a reload. Judge again ticks the comments of the chain.
  await page.reload();
  await page.locator("#fix-btn").click();
  await box.getByRole("button", { name: "Verdicts (2)" }).click();
  await expect(state).toHaveText("Stopped. The judge step was cancelled.");
  await box.getByRole("button", { name: "Judge again" }).click();
  await expect(box.getByRole("button", { name: "Judge 2 comments" })).toBeFocused();
  expect(await writes()).toEqual([]);
});

test("the fix step of the chain has one bar part with Cancel, and the verdicts show while it runs", async ({ page }) => {
  await connect(page);
  await control("claude", { stream: "tree", replies: VERDICTS, seq: { fix: [{ hang: true }] } });
  await page.locator("#fix-btn").click();
  const box = sheet(page);
  await box.getByRole("button", { name: "Judge 2 comments" }).click();
  await expect(box.locator("#judge-state")).toHaveText("Proposing fixes for the valid comments…", { timeout: RUN_MS });
  await expect(steps(box).locator("[aria-current='step']")).toHaveText("Propose fixes");
  await expect(row(page, LOCK)).toContainText("Valid");
  await expect(row(page, LOOP)).toContainText("Not valid");
  await box.getByRole("button", { name: "Close", exact: true }).click();
  await expect(bar(page)).toContainText("Proposing fixes for the valid comments…");
  await expect(page.locator("[data-fixbar]")).toHaveCount(0);
  await bar(page).getByRole("button", { name: "Cancel" }).click();
  await expect(runRow(page, "fix")).toHaveAttribute("data-run-state", "cancelled", { timeout: RUN_MS });
  await expect(bar(page)).toHaveCount(0);
  await page.locator("#fix-btn").click();
  await expect(box.locator("#judge-state")).toHaveText("Stopped. The fix step was cancelled.");
  await expect(box.getByRole("button", { name: "Propose fixes for 1" })).toBeVisible();
  expect(await writes()).toEqual([]);
});

test("Esc in Why not fix it leaves the field and keeps its text; the next Esc closes the panel; the bar opens the verdicts", async ({
  page,
}) => {
  await connect(page);
  await control("claude", { stream: "tree", replies: VERDICTS, fix: FIX });
  await judge(page, true);
  const box = sheet(page);
  await row(page, LOCK).getByRole("button", { name: "Push back" }).click();
  const why = row(page, LOCK).getByLabel("Why not fix it?");
  await why.fill("The caller releases the lock.");
  await why.press("Escape");
  await expect(why).toHaveValue("The caller releases the lock.");
  await expect(why).not.toBeFocused();
  await expect(row(page, LOCK).getByRole("button", { name: /^Details/ })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();

  // The verdicts wait: the bar names the open actions, and its button opens the panel. The text of the field is still there.
  await expect(bar(page)).toContainText("Verdicts: 1 reply to accept");
  await bar(page).getByRole("button", { name: "Show verdicts" }).click();
  await expect(why).toHaveValue("The caller releases the lock.");
  await expect(bar(page)).toHaveCount(0);
  expect(await writes()).toEqual([]);
});

// docs/plans/judge-feedback.md FB3. The first follow-up keeps the fix with evidence. The second one gets a pasted output and edits the
// first commit, so Apply makes a second commit on top.
const TOLD = "The build fails after the fix.";
const LOG = "src/cache/flush.ts:7 error LOG-CANARY: the lock is not held";
const KEPT = {
  summary: "Kept.",
  threads: [
    {
      thread: LOCK,
      fixed: false,
      reason: "The release is right.",
      proof: null,
      kept: true,
      answer: "The finally block runs also after a throw.",
    },
  ],
  edits: [],
  coverage: NO_COVERAGE,
};
const ON_TOP = {
  summary: "One more edit.",
  threads: [
    {
      thread: LOCK,
      fixed: true,
      reason: "Release only a held lock.",
      proof: null,
      kept: false,
      answer: "The release now checks the lock.",
    },
  ],
  edits: [{ thread: LOCK, path: "src/cache/flush.ts", old: "      lock.release();\n", new: "      if (lock.held) lock.release();\n" }],
  coverage: NO_COVERAGE,
};

test("Tell Claude: a kept fix shows its evidence; a pasted output gives a second commit on top; Undo brings the follow-up back", async ({
  page,
}) => {
  await connect(page);
  await control("claude", { stream: "tree", replies: VERDICTS, fix: FIX, seq: { fix: [{ fix: FIX }, { fix: KEPT }, { fix: ON_TOP }] } });
  await judge(page, true);
  const path = await makeClone(1004);
  await sheet(page).getByRole("button", { name: "Apply 1 fix…" }).click();
  const box = applyDialog(page);
  await box.getByRole("button", { name: "Set the folder" }).click();
  const form = page.getByRole("dialog", { name: "Your clone of PROJ1/sample-repo-4" });
  await form.getByLabel("Clone folder").fill(path);
  await form.getByRole("button", { name: "Save folder" }).click();
  await expect(form).toBeHidden({ timeout: COMMIT_MS });
  await box.getByRole("button", { name: "Apply and commit" }).click();
  await expect(box).toBeHidden({ timeout: COMMIT_MS });
  const first = (await cloneState(path)).head;

  // The fix card. Esc closes the field and keeps the text.
  const card = page.locator(`#t-${LOCK} [data-fix]`);
  await card.getByRole("button", { name: "Tell Claude…" }).click();
  const text = card.getByLabel("What does not work?");
  await expect(text).toBeFocused();
  await text.fill(TOLD);
  await text.press("Escape");
  await expect(text).toBeHidden();
  await card.getByRole("button", { name: "Tell Claude…" }).click();
  await expect(text).toHaveValue(TOLD);
  await text.press("Control+Enter");
  await expect(card).toContainText("Claude kept its fix: The finally block runs also after a throw.", { timeout: RUN_MS });
  await expect(card.getByRole("button", { name: "Change it anyway" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Undo" })).toBeVisible();
  expect((await cloneState(path)).head).toBe(first);

  // The panel: the first Esc leaves the field, the next Esc closes the panel, and both texts are still there after a new open.
  await page.locator("#fix-btn").click();
  await expect(row(page, LOCK)).toContainText("Fixed in");
  await expect(row(page, LOCK)).toContainText("Claude kept its fix:");
  const some = sheet(page).getByRole("button", { name: "Something does not work…" });
  const all = sheet(page).locator("#judge-tell");
  await some.click();
  await all.getByLabel("What does not work?").fill("Look at this output.");
  await all.getByText("Paste output").click();
  await all.getByLabel("Build or test output").fill(LOG);
  await page.keyboard.press("Escape");
  await expect(all).toBeHidden();
  await expect(some).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toBeHidden();
  await page.locator("#fix-btn").click();
  await some.click();
  await expect(all.getByLabel("What does not work?")).toHaveValue("Look at this output.");
  await expect(all.getByLabel("Build or test output")).toHaveValue(LOG);
  await all.getByRole("button", { name: "Tell Claude about 1 fix" }).click();
  await expect(row(page, LOCK)).toContainText("Follow-up proposed", { timeout: RUN_MS });
  await expect(row(page, LOCK)).toContainText("Claude: 1 new edit. The release now checks the lock.");
  await expect(row(page, LOCK)).toContainText("pasted output 1 KB");
  expect(await runStdin()).toContain("\n# Your instructions\n\nLook at this output.\n");

  // Apply makes the second commit on top of the first.
  await sheet(page).getByRole("button", { name: "Apply 1 fix…" }).click();
  await box.getByRole("button", { name: "Apply and commit" }).click();
  await expect(box).toBeHidden({ timeout: COMMIT_MS });
  expect(git(path, ["rev-parse", "HEAD^"])).toBe(first);
  const [x, y] = [git(path, ["rev-parse", "HEAD^"]).slice(0, 7), git(path, ["rev-parse", "HEAD"]).slice(0, 7)];
  await expect(card).toContainText(`Committed ${x}`);
  await expect(card).toContainText(`Committed ${y}`);
  await page.locator("#fix-btn").click();
  await expect(row(page, LOCK)).toContainText(`Fixed in ${x} and ${y}`);
  await page.keyboard.press("Escape");

  // Undo takes the newest commit only. The follow-up waits again, also after a reload.
  await card.getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await cloneState(path)).head, { timeout: COMMIT_MS }).toBe(first);
  await expect(card).toContainText("Follow-up proposed, 1 edit");
  await page.reload();
  await page.locator("#fix-btn").click();
  await expect(row(page, LOCK)).toContainText("Follow-up proposed");
  expect(await writes()).toEqual([]);
});

test("Send again of a cancelled follow-up keeps the pasted output after a reload", async ({ page }) => {
  await connect(page);
  await control("claude", { stream: "tree", replies: VERDICTS, fix: FIX, seq: { fix: [{ fix: FIX }, { hang: true }] } });
  await judge(page, true);
  await sheet(page).getByRole("button", { name: "Something does not work…" }).click();
  const all = sheet(page).locator("#judge-tell");
  await all.getByLabel("What does not work?").fill("Look at this output.");
  await all.getByText("Paste output").click();
  await all.getByLabel("Build or test output").fill(LOG);
  await all.getByRole("button", { name: /^Tell Claude about / }).click();
  await expect(row(page, LOCK)).toContainText("Reworking");
  await sheet(page).getByRole("button", { name: "Close", exact: true }).click();
  await runRow(page, "fix").getByRole("button", { name: "Cancel" }).click();
  await expect(runRow(page, "fix")).toHaveAttribute("data-run-state", "cancelled", { timeout: RUN_MS });
  await control("claude", { stream: "tree", replies: VERDICTS, fix: FIX });
  await page.reload();
  await page.locator("#fix-btn").click();
  await expect(row(page, LOCK)).not.toContainText("without the pasted output");
  await row(page, LOCK).getByRole("button", { name: "Send again" }).click();
  await expect(row(page, LOCK)).toContainText("Claude: 1 new edit.", { timeout: RUN_MS });
  await expect(row(page, LOCK)).toContainText("pasted output 1 KB");
});

// docs/plans/ux-audit-2026-12-22.md finding 1.
test("the bottom bar takes only the edits of Fix rows; the choice stays after a PR switch and a reload", async ({ page }) => {
  await connect(page);
  await control("claude", { stream: "tree", replies: VERDICTS, fix: FIX });
  await judge(page, true);
  const apply = page.locator("[data-fixbar]").getByRole("button", { name: "Apply 1 edit from 1 comment" });
  // The bar shows its Apply only with the panel closed.
  await page.keyboard.press("Escape");
  await expect(apply).toBeVisible();
  await page.locator("#fix-btn").click();
  await row(page, LOCK).getByRole("button", { name: "Reply only" }).click();
  await expect(sheet(page).getByRole("button", { name: /^Apply \d/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toBeHidden();
  await expect(apply).toHaveCount(0);

  await page.locator("[data-row]").filter({ hasNotText: TITLE }).first().click();
  await expect(page.locator("section[aria-label='Details'] h1")).not.toHaveText(TITLE);
  await page.locator("[data-row]", { hasText: TITLE }).first().click();
  await expect(page.locator(`#t-${LOCK}`)).toBeVisible();
  await expect(apply).toHaveCount(0);
  await page.reload();
  await page.locator("#fix-btn").click();
  await expect(pressed(page, LOCK)).toHaveText("Reply only");

  await row(page, LOCK).getByRole("button", { name: "Fix", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(apply).toBeVisible();
  expect(await writes()).toEqual([]);
});

test("the ticks of the first screen stay after a PR switch and a reload; Cancel gives the defaults back", async ({ page }) => {
  await connect(page);
  const list = pick(page, "Reviewer comments");
  const ticked = list.and(page.locator(":checked"));
  const opens = async (n: number) => {
    await page.locator("#fix-btn").click();
    await expect(list).toHaveCount(2);
    await expect(ticked).toHaveCount(n);
  };
  await opens(2);
  const loop = sheet(page).getByRole("list", { name: "Reviewer comments" }).getByRole("listitem").filter({ hasText: "Take the lock once" });
  await loop.getByRole("checkbox").uncheck();
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toBeHidden();
  await page.locator("[data-row]").filter({ hasNotText: TITLE }).first().click();
  await expect(page.locator("section[aria-label='Details'] h1")).not.toHaveText(TITLE);
  await page.locator("[data-row]", { hasText: TITLE }).first().click();
  await expect(page.locator(`#t-${LOCK}`)).toBeVisible();
  await opens(1);
  await page.reload();
  await opens(1);
  await expect(loop.getByRole("checkbox")).not.toBeChecked();
  await sheet(page).getByRole("button", { name: "Cancel" }).click();
  await opens(2);
});

// docs/plans/review-v2/verdict-talk.md section 6, VT3.
const NEW_VERDICT = {
  answer: "You are right. A reader between two entries sees half of a batch.",
  reason: "A reader needs a whole batch.",
  revision: {
    judgement: "valid",
    body: "Right. I will take the lock once, before the loop.",
    proof: { path: "src/cache/flush.ts", line: 3, quote: "const lock = cache.lock();" },
  },
  coverage: NO_COVERAGE,
  notes: [],
  cites: [],
};
const asks = (page: Page, id: number) => ({
  link: row(page, id).getByRole("button", { name: "Ask Claude about this" }),
  box: row(page, id).getByRole("textbox", { name: "Ask why, push back, or add context" }),
  turns: row(page, id).locator("[data-turn]"),
  proposal: row(page, id).locator("[data-revision]"),
});

test("Ask Claude about a verdict: two talks run, Log and Cancel stay after a close; a reload keeps the new verdict; Use this verdict sets Fix over an old choice", async ({
  page,
}) => {
  await connect(page);
  await control("claude", { stream: "tree", replies: VERDICTS });
  await judge(page, false);
  // An old choice of the user.
  await row(page, LOOP).getByRole("button", { name: "Reply only" }).click();
  await expect(pressed(page, LOOP)).toHaveText("Reply only");

  // Key t opens the talk of the row. Two talks run at the same time.
  await control("claude", { stream: "tree", hang: true });
  const loop = asks(page, LOOP);
  const lock = asks(page, LOCK);
  await row(page, LOOP).locator("[data-nav='head']").focus();
  await page.keyboard.press("t");
  await expect(loop.box).toBeFocused();
  await page.keyboard.type("Readers need whole batches.");
  // Ctrl+Enter belongs to the talk: the panel starts no batch.
  await page.keyboard.press("Control+Enter");
  await expect(loop.turns).toContainText("Claude is reading the code.");
  await expect(loop.turns).toContainText(/Started \d+ s ago\./);
  await lock.link.click();
  await lock.box.fill("Is the release really skipped?");
  await lock.box.press("Control+Enter");
  await expect(lock.turns).toContainText("Claude is reading the code.");
  await expect(runRow(page, "fix")).toHaveCount(0);

  // Esc closes the talk only. The run stays visible, with its log and Cancel.
  await loop.box.focus();
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toBeVisible();
  await expect(loop.box).toHaveCount(0);
  await expect(loop.link).toBeFocused();
  await loop.turns.getByRole("button", { name: "Log" }).click();
  await expect(page.locator("#run-log")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#run-log")).toBeHidden();
  // A closed panel and a reload keep both runs.
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toBeHidden();
  await page.reload();
  // The panel opens on the verdicts only when the drafts are loaded.
  await expect(page.locator(`[data-reply-draft="${LOOP}"]`)).toBeAttached();
  await page.locator("#fix-btn").click();
  await expect(loop.turns).toContainText("Claude is reading the code.");
  await lock.turns.getByRole("button", { name: "Cancel" }).click();
  await expect(lock.turns).toContainText("You cancelled this message.", { timeout: RUN_MS });
  await loop.turns.getByRole("button", { name: "Cancel" }).click();
  await expect(loop.turns).toContainText("You cancelled this message.", { timeout: RUN_MS });
  await expect(loop.link).toBeFocused();

  // The new verdict waits. Nothing changes before the click, also after a reload.
  await control("claude", { stream: "tree", verdict: NEW_VERDICT });
  await loop.turns.getByRole("button", { name: "Ask again" }).click();
  await expect(loop.proposal).toContainText("Claude proposes a new verdict", { timeout: RUN_MS });
  await page.reload();
  // The panel opens on the verdicts only when the drafts are loaded.
  await expect(page.locator(`[data-reply-draft="${LOOP}"]`)).toBeAttached();
  await page.locator("#fix-btn").click();
  await expect(loop.proposal).toContainText("Not valid");
  await expect(loop.proposal).toContainText("Right. I will take the lock once, before the loop.");
  await expect(loop.proposal).toContainText("Quote found at src/cache/flush.ts:3");
  await expect(row(page, LOOP).locator("[data-verdict='invalid']")).toHaveCount(1);
  await expect(pressed(page, LOOP)).toHaveText("Reply only");
  await expect(sheet(page).locator("#judge-accept")).toHaveCount(0);

  await loop.proposal.getByRole("button", { name: "Use this verdict" }).click();
  await expect(loop.proposal).toHaveCount(0);
  await expect(row(page, LOOP).locator("[data-verdict='valid']")).toHaveCount(1);
  await expect(pressed(page, LOOP)).toHaveText("Fix");
  await expect(row(page, LOOP).locator("[data-nav='head']")).toBeFocused();
  // The turns belong to the thread, so the new draft keeps them.
  await loop.link.click();
  await expect(loop.turns).toHaveCount(2);

  // Keep mine drops the next proposal.
  await control("claude", { stream: "tree", verdict: { ...NEW_VERDICT, revision: { ...NEW_VERDICT.revision, judgement: "partly" } } });
  await loop.box.fill("Only for readers?");
  await loop.box.press("Control+Enter");
  await expect(loop.proposal.getByRole("button", { name: "Keep mine" })).toBeVisible({ timeout: RUN_MS });
  await loop.proposal.getByRole("button", { name: "Keep mine" }).click();
  await expect(loop.proposal).toHaveCount(0);
  await expect(pressed(page, LOOP)).toHaveText("Fix");
  await expect(row(page, LOOP).locator("[data-verdict='valid']")).toHaveCount(1);
  expect(await writes()).toEqual([]);
});
