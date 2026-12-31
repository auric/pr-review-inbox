// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Plan r2 UI-ASK and pr-view-v4 2.4 in the browser: q opens Ask in the panel slot, Ctrl+Enter asks, and the answer shows as safe
// Markdown. The slot holds the brief or Ask, one at a time. Ask again, Follow up on an earlier conversation, and Add as draft
// (docs/plans/review-v2/spec.md section 2.21). A draft from an answer waits in Drafts: no post, and no write request to the forge.
// Runs against serve.ts only: the fake Bitbucket, a temp git remote, and the fake Claude Code CLI.
import { test as base, expect, type Page } from "@playwright/test";
import { APP_PORT, control, E2E_TOKEN, FAKE_URL, openApp, posts, writes } from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
const TITLE = "Batch cache writes in the sync worker";
// A run passes the git workspace, the fake CLI, and the result check.
const RUN_MS = 60_000;
const QUESTION = "Which callers of flush() are not updated?";
const SECOND = "Does the worker drop writes on shutdown?";
const WAITS = "Claude is still answering. Follow up when the answer comes, or ask a new question.";
const FULL = "Claude answers 3 questions at once. Your question starts when a question ends.";
const COVERAGE = { read: ["src/cache/flush.ts"], skipped: [], unavailable: [], notChecked: [] };
// spec.md section 2.21: an answer about one changed line.
const PLACED = "The lock moves into the loop. A writer can run between two entries.";
// Raw HTML and a remote image must not render. The fixture check fails on any request outside the app.
const ANSWER =
  "## Callers\n\nBoth callers of `flush()` take the lock in **src/cache/worker.ts**.\n\n<b>raw</b> HTML stays out.\n\n![diagram](https://x.test/d.png)";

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
      // Every test: an ask sends nothing to the forge.
      expect(await writes()).toEqual([]);
      expect(await posts()).toEqual([]);
    },
    { auto: true },
  ],
});

const runLine = (page: Page) => page.locator("#runline");
// The row of the newest run of one kind. data-run-state: running, done, failed, limit, or cancelled.
const runRow = (page: Page, kind = "review") => page.locator(`[data-run-kind='${kind}']`);
// Its label is "Your question", "Follow up", or "New question" (docs/plans/review-v2/spec.md section 2.14).
const box = (page: Page) => page.locator("#ask-q");
const answers = (page: Page) => page.locator("[data-ask]");
const conversations = (page: Page) => page.locator("#ask ol[data-conversation]");
const asked = (page: Page) => page.waitForRequest((r) => r.method() === "POST" && /\/api\/prs\/\d+\/ask$/.test(r.url()));
const slot = (page: Page) => page.locator("#ask");
const strip = (page: Page) => page.locator("nav[aria-label='Pull request summary']");
const askBtn = (page: Page) => page.locator("#ask-btn");
const runLog = (page: Page) => page.getByRole("dialog", { name: "Ask run log" });

async function connect(page: Page) {
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await control("state", {});
  await page.locator("[data-row]", { hasText: TITLE }).first().click();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(TITLE);
  // The strip shows once the pull request data loads. Ask stays closed until q or the Ask button.
  await expect(strip(page).getByRole("button", { name: /file/i })).toBeVisible();
  await expect(slot(page)).toHaveCount(0);
}

test("q opens Ask in the slot, Ctrl+Enter asks, the answer is safe Markdown, and Log opens the log of that run", async ({ page }) => {
  await control("claude", { stream: "tree", answer: { answer: ANSWER, coverage: COVERAGE } });
  await connect(page);
  // The bottom Ask fold is gone.
  await expect(page.locator("#s-ask")).toHaveCount(0);
  await expect(askBtn(page)).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("q");
  await expect(slot(page)).toBeVisible();
  await expect(box(page)).toBeFocused();
  await expect(page.getByRole("region", { name: "Ask Claude" })).toBeVisible();
  await expect(askBtn(page)).toHaveAttribute("aria-expanded", "true");
  // The slot sits under the strip, above the run record and the Description.
  const [s, b] = [await strip(page).boundingBox(), await slot(page).boundingBox()];
  expect((b?.y ?? 0) >= (s?.y ?? 0) + (s?.height ?? 0)).toBe(true);
  // Ask takes the place of the task chip row, as the brief does.
  await expect(page.locator("[data-task-chips='tk-runs']")).toHaveCount(0);

  await box(page).fill(QUESTION);
  await box(page).press("Control+Enter");
  await expect(box(page)).toHaveValue("");
  await expect(runRow(page, "ask")).toHaveAttribute("data-run-state", "done", { timeout: RUN_MS });
  await expect(runRow(page, "ask")).toContainText("Answered");
  await expect(answers(page)).toHaveCount(1);

  const a = answers(page).first();
  await expect(a).toContainText(QUESTION);
  await expect(a.getByRole("status")).toContainText(/Claude answered on [0-9a-f]{7}/);
  await expect(a.getByRole("heading", { name: "Callers" })).toBeVisible();
  await expect(a.locator("strong")).toHaveText("src/cache/worker.ts");
  await expect(a.locator("b")).toHaveCount(0);
  await expect(a.locator("img")).toHaveCount(0);
  await expect(a.getByRole("link", { name: "diagram" })).toHaveAttribute("href", "https://x.test/d.png");
  // An answer is no draft and no question for the author.
  await expect(page.locator("[data-draft]")).toHaveCount(0);

  await a.getByRole("button", { name: "Log", exact: true }).click();
  await expect(runLog(page)).toBeVisible();
  await expect(runLog(page).locator("footer")).toContainText("Answered.");
  await page.keyboard.press("Escape");
  await expect(runLog(page)).toHaveCount(0);
  await expect(a.getByRole("button", { name: "Log", exact: true })).toBeFocused();

  // The second question follows up the first answer. The conversation shows its turns oldest first.
  await expect(page.getByLabel("Follow up")).toBeVisible();
  await box(page).fill(SECOND);
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(answers(page)).toHaveCount(2);
  await expect(answers(page).first()).toContainText(QUESTION);
  await expect(answers(page).nth(1)).toContainText(SECOND);
  await expect(answers(page).nth(1).getByRole("status")).toContainText(/Claude answered on/, { timeout: RUN_MS });

  // Esc closes the slot and gives the focus back to the Ask button. Nothing says "Answering…" when no question runs.
  await box(page).focus();
  await page.keyboard.press("Escape");
  await expect(slot(page)).toHaveCount(0);
  await expect(askBtn(page)).toBeFocused();
  await expect(askBtn(page)).toHaveAttribute("aria-expanded", "false");
  await expect(strip(page).getByRole("button", { name: "Answering…" })).toHaveCount(0);
  // The Ask button opens and closes the slot. Close does what Esc does.
  await askBtn(page).click();
  await expect(box(page)).toBeFocused();
  await askBtn(page).click();
  await expect(slot(page)).toHaveCount(0);
  await page.keyboard.press("q");
  await slot(page).getByRole("button", { name: "Close", exact: true }).click();
  await expect(slot(page)).toHaveCount(0);
  await expect(askBtn(page)).toBeFocused();

  // One slot: Ask closes the brief, and the brief closes Ask.
  await page.keyboard.press("Shift+R");
  await expect(page.getByLabel("Your note")).toBeFocused();
  await page.locator("#review-btn").focus();
  await page.keyboard.press("q");
  await expect(box(page)).toBeFocused();
  await expect(page.locator("#brief")).toHaveCount(0);
  await page.locator("#review-btn").click();
  await expect(page.locator("#brief")).toBeVisible();
  await expect(slot(page)).toHaveCount(0);
});

test("AC-B556: a question runs beside a review; the box keeps the typed text after a reload; Cancel ends only the question", async ({
  page,
}) => {
  await control("claude", { stream: "tree", hang: true });
  await connect(page);
  await page.keyboard.press("Shift+R");
  await page.getByLabel("Your note").fill("Check the lock scope.");
  await page.getByLabel("Your note").press("Control+Enter");
  await expect(runLine(page)).toContainText("Finding problems…", { timeout: RUN_MS });

  await page.keyboard.press("q");
  await expect(slot(page).locator("#ask-foot")).toHaveText("Ctrl+Enter asks. Esc closes Ask.");
  await expect(page.getByRole("button", { name: "Ask", exact: true })).not.toHaveAttribute("aria-disabled", "true");
  await box(page).fill(QUESTION);
  // The unsent question stays in this browser.
  await page.reload();
  await page.locator("[data-row]", { hasText: TITLE }).first().click();
  await expect(strip(page).getByRole("button", { name: /file/i })).toBeVisible();
  await page.keyboard.press("q");
  await expect(box(page)).toHaveValue(QUESTION);

  await box(page).press("Control+Enter");
  await expect(runRow(page, "ask")).toContainText("Answering…", { timeout: RUN_MS });
  await expect(runRow(page)).toHaveAttribute("data-run-state", "running");
  const a = answers(page).first();
  await expect(a.getByRole("status")).toContainText("Answering…");
  // While Ask is open, the strip does not repeat it. A closed slot leaves "Answering…" in the strip, and it opens Ask again.
  const answering = strip(page).getByRole("button", { name: "Answering…" });
  await expect(answering).toHaveCount(0);
  await box(page).press("Escape");
  await expect(slot(page)).toHaveCount(0);
  await expect(answering).toBeVisible();
  await expect(answering).toHaveAttribute("aria-keyshortcuts", "q");
  await answering.click();
  await expect(box(page)).toBeFocused();
  await expect(answering).toHaveCount(0);
  await a.getByRole("button", { name: "Cancel" }).click();
  await expect(a.getByRole("status")).toContainText("You cancelled the question.", { timeout: RUN_MS });
  await expect(runRow(page, "ask")).toContainText(/Cancelled after \d+ tool calls?/);
  // spec.md section 2.14: the empty box gets the question of the cancelled newest turn, so one Ask sends it again as a follow-up.
  await expect(page.getByLabel("Follow up")).toHaveValue(QUESTION);
  await page.keyboard.press("Escape");
  await expect(slot(page)).toHaveCount(0);
  await expect(strip(page).getByRole("button", { name: "Answering…" })).toHaveCount(0);
  await expect(runRow(page)).toHaveAttribute("data-run-state", "running");
  await runRow(page).getByRole("button", { name: "Cancel" }).click();
  await expect(runRow(page)).toContainText(/Cancelled after \d+ tool calls?/, { timeout: RUN_MS });
});

test("AC-B450: a new question runs beside a running answer; Follow up waits for the answer above it", async ({ page }) => {
  await control("claude", { stream: "tree", hang: true });
  await connect(page);
  await page.keyboard.press("q");
  await box(page).fill(QUESTION);
  await box(page).press("Control+Enter");
  await expect(answers(page)).toHaveCount(1);
  await expect(answers(page).first().getByRole("status")).toContainText("Answering…", { timeout: RUN_MS });

  // spec.md section 2.14: a follow-up needs the answer above it. Ctrl+Enter only says why, and the box keeps the text.
  const primary = slot(page).locator("[data-primary]");
  await expect(slot(page).locator("#ask-foot")).toHaveText(WAITS);
  await expect(primary).toHaveAttribute("aria-disabled", "true");
  await box(page).fill(SECOND);
  await box(page).press("Control+Enter");
  await expect(page.getByText("The question was not sent")).toBeVisible();
  await expect(box(page)).toHaveValue(SECOND);
  await expect(answers(page)).toHaveCount(1);

  // spec.md section 6.26.1: a new question runs beside the running answer.
  await slot(page).getByRole("button", { name: "New question" }).click();
  await expect(slot(page).locator("#ask-foot")).toHaveText("Ctrl+Enter asks. Esc closes Ask.");
  await box(page).press("Control+Enter");
  await expect(answers(page)).toHaveCount(2);
  await expect(conversations(page)).toHaveCount(2);
  await expect(slot(page).getByRole("button", { name: "Cancel" })).toHaveCount(2);
  // AC-B454: the run record lists each running ask.
  await expect(runRow(page, "ask")).toHaveCount(2);
  // The new conversation leads, and its Follow up waits for its own answer.
  await expect(slot(page).locator("#ask-foot")).toHaveText(WAITS);

  await slot(page).getByRole("button", { name: "Cancel" }).first().click();
  await expect(slot(page).getByRole("button", { name: "Cancel" })).toHaveCount(1, { timeout: RUN_MS });
  await slot(page).getByRole("button", { name: "Cancel" }).first().click();
  await expect(slot(page).getByRole("button", { name: "Cancel" })).toHaveCount(0, { timeout: RUN_MS });
  await expect(runRow(page, "ask")).toHaveCount(1);
  await expect(slot(page).locator("#ask-foot")).toHaveText("Ctrl+Enter asks. Esc closes Ask.");
});

test("AC-B490, AC-B494: Ask again sends a cancelled question once more; Follow up picks up an earlier conversation", async ({ page }) => {
  await control("claude", { stream: "tree", hang: true });
  await connect(page);
  await page.keyboard.press("q");
  await box(page).fill(QUESTION);
  await box(page).press("Control+Enter");
  const first = answers(page).first();
  await expect(first.getByRole("status")).toContainText("Answering…", { timeout: RUN_MS });
  await first.getByRole("button", { name: "Cancel" }).click();
  await expect(first.getByRole("status")).toContainText("You cancelled the question.", { timeout: RUN_MS });
  const cancelled = Number(await first.getAttribute("data-ask"));

  // AC-B490: Ask again sends the stored question as a follow-up of that turn. The box that the refill filled empties.
  await control("claude", { stream: "tree", answer: { answer: ANSWER, coverage: COVERAGE } });
  const sent = asked(page);
  await first.getByRole("button", { name: "Ask again" }).click();
  expect((await sent).postDataJSON()).toMatchObject({ question: QUESTION, parent: cancelled });
  await expect(conversations(page)).toHaveCount(1);
  await expect(answers(page)).toHaveCount(2);
  await expect(answers(page).nth(1)).toContainText("Both callers of", { timeout: RUN_MS });
  await expect(box(page)).toHaveValue("");
  await expect(slot(page).locator("[data-ask-again]")).toHaveCount(0);
  const answered = Number(await answers(page).nth(1).getAttribute("data-ask"));

  // AC-B494: after a new question, Follow up makes the earlier conversation the current one.
  await slot(page).getByRole("button", { name: "New question" }).click();
  await box(page).fill(SECOND);
  await box(page).press("Control+Enter");
  await expect(conversations(page)).toHaveCount(2);
  await expect(conversations(page).first()).toContainText(SECOND);
  await expect(answers(page).first()).toContainText("Both callers of", { timeout: RUN_MS });
  await slot(page).locator("[data-follow]").click();
  await expect(box(page)).toBeFocused();
  await expect(page.getByLabel("Follow up")).toBeFocused();
  await expect(conversations(page).first()).toContainText(QUESTION);
  await expect(slot(page).locator("[data-follow]")).toHaveCount(1);
  const followed = asked(page);
  await box(page).fill("And the second caller?");
  await box(page).press("Control+Enter");
  expect((await followed).postDataJSON()).toMatchObject({ question: "And the second caller?", parent: answered });
  await expect(conversations(page).first().locator("[data-ask]")).toHaveCount(3);
  await expect(conversations(page).first()).toContainText("And the second caller?");
});

test("AC-B497: Add as draft makes a finding at the place of the answer; it waits new in Drafts, marked From Ask, and nothing posts", async ({
  page,
}) => {
  const place = { path: "src/cache/flush.ts", side: "new", line: 3, lineEnd: null, anchorText: "const lock = cache.lock();" };
  await control("claude", { stream: "tree", answer: { answer: PLACED, place, coverage: COVERAGE } });
  await connect(page);
  await page.keyboard.press("q");
  await box(page).fill(QUESTION);
  await box(page).press("Control+Enter");
  const a = answers(page).first();
  const add = a.getByRole("button", { name: "Add as draft" });
  await expect(add).toBeVisible({ timeout: RUN_MS });
  await add.click();
  const pick = a.locator("[data-ask-draft-pick]");
  await expect(pick).toContainText("src/cache/flush.ts:3");
  await expect(pick.getByRole("button", { name: "Add finding" })).toBeDisabled();
  await pick.getByRole("button", { name: "Major" }).click();
  await pick.getByRole("button", { name: "Add finding" }).click();
  await expect(a.getByRole("button", { name: "Show draft" })).toBeVisible();
  await expect(pick).toHaveCount(0);
  const card = page.locator("[data-draft]").filter({ hasText: "A writer can run between two entries" });
  await expect(card).toHaveCount(1);
  await expect(card.locator("[data-from-ask]")).toHaveText("From Ask");
  await expect(card).toHaveAccessibleName(/^Draft from Claude\. Major\. flush\.ts:3\. From Ask\. .*Not checked: added after the check\./);
  await a.getByRole("button", { name: "Show draft" }).click();
  await expect(card).toBeFocused();
});

// The live stream holds its messages while window.rlHold is set. release() sends them in their order.
type Held = Window & { rlHold?: (() => void)[] };
async function holdableLive(page: Page) {
  await page.addInitScript(() => {
    const w = window as Held;
    const add = EventSource.prototype.addEventListener;
    EventSource.prototype.addEventListener = function (
      this: EventSource,
      type: string,
      fn: EventListenerOrEventListenerObject | null,
      o?: boolean | AddEventListenerOptions,
    ) {
      const call = (e: Event) => (typeof fn === "function" ? fn.call(this, e) : fn?.handleEvent(e));
      add.call(this, type, (e: Event) => (w.rlHold ? w.rlHold.push(() => call(e)) : call(e)), o);
    } as typeof add;
  });
}
const hold = (page: Page) =>
  page.evaluate(() => {
    (window as Held).rlHold = [];
  });
const release = (page: Page) =>
  page.evaluate(() => {
    const w = window as Held;
    const held = w.rlHold ?? [];
    w.rlHold = undefined;
    for (const f of held) f();
  });
// The server state, not the page cache.
const questionSlotFree = (page: Page) =>
  page.evaluate(async () => {
    const token = document.querySelector<HTMLMetaElement>('meta[name="rl-session"]')?.content ?? "";
    const res = await fetch("/api/runs/slots", { headers: { "X-RL-Session": token } });
    return ((await res.json()) as { questions: { running: unknown[] } }).questions.running.length < 3;
  });

test("AC-B558: with three questions running, Ask says that the fourth waits; the note goes in the render where the row shows the end, before the live update", async ({
  page,
}) => {
  await holdableLive(page);
  await control("claude", { stream: "tree", hang: true });
  await connect(page);
  await page.keyboard.press("q");
  for (const n of [1, 2, 3]) {
    if (n > 1) await slot(page).getByRole("button", { name: "New question" }).click();
    await box(page).fill(`${QUESTION} ${n}`);
    await box(page).press("Control+Enter");
    await expect(answers(page)).toHaveCount(n);
  }
  await expect(slot(page).getByRole("button", { name: "Cancel" })).toHaveCount(3);
  await slot(page).getByRole("button", { name: "New question" }).click();
  const send = slot(page).locator("[data-primary]");
  await expect(slot(page).locator("#ask-foot")).toHaveText(FULL);
  // docs/plans/review-v2/wait-for-slot.md section 7: the button stays on. waits.e2e.ts sends such a question.
  await expect(send).not.toHaveAttribute("aria-disabled", "true");
  await box(page).fill(SECOND);

  // The live stream holds the run end. The run detail read after Cancel goes out only after the server freed the slot. So the row
  // shows the end, and the slots in the page are still from before it.
  await hold(page);
  await page.route(
    /\/api\/runs\/\d+$/,
    async (route) => {
      await expect.poll(() => questionSlotFree(page), { timeout: RUN_MS }).toBe(true);
      await route.continue();
    },
    { times: 1 },
  );
  await slot(page).getByRole("button", { name: "Cancel" }).first().click();
  await expect(runRow(page, "ask").filter({ hasText: /Cancelled after/ })).toHaveCount(1, { timeout: RUN_MS });
  // No wait: the render that shows the end also drops the note.
  expect(await slot(page).locator("#ask-foot").textContent()).not.toContain("at once");
  const sent = asked(page);
  await box(page).press("Control+Enter");
  expect((await sent).postDataJSON()).toEqual({ question: SECOND, wait: true });
  await release(page);
  await expect(answers(page)).toHaveCount(4);
  await expect(slot(page).getByRole("button", { name: "Cancel" })).toHaveCount(3, { timeout: RUN_MS });
});

test("a failed answer shows the reason and its raw output", async ({ page }) => {
  await control("claude", { stream: "tree", answer: { answer: 42, coverage: COVERAGE } });
  await connect(page);
  await page.keyboard.press("q");
  await box(page).fill(QUESTION);
  await box(page).press("Control+Enter");
  const a = answers(page).first();
  await expect(a.getByRole("status")).toContainText("The question failed. The result does not match the ask schema.", { timeout: RUN_MS });
  await a.getByRole("button", { name: "Show raw output" }).click();
  await expect(page.locator("#raw-out")).toContainText("# structured_output");
  await expect(page.locator("#raw-copy")).toBeFocused();
});

// The page has the detail of the running run. The answer list can show the end before the new detail arrives.
test("Show raw output focuses Copy also when the detail of the ended run arrives after the click", async ({ page }) => {
  await control("claude", { stream: "tree", answer: { answer: 42, coverage: COVERAGE } });
  await connect(page);
  const clicked = Promise.withResolvers<void>();
  await page.route(/\/api\/runs\/\d+$/, async (route) => {
    const response = await route.fetch();
    if ((await response.json()).run.status !== "running") await clicked.promise;
    await route.fulfill({ response });
  });
  await page.keyboard.press("q");
  await box(page).fill(QUESTION);
  await box(page).press("Control+Enter");
  await answers(page).first().getByRole("button", { name: "Show raw output" }).click({ timeout: RUN_MS });
  await expect(page.locator("#run-log")).toBeVisible();
  await expect(page.locator("#raw-copy")).toHaveCount(0);
  clicked.resolve();
  await expect(page.locator("#raw-copy")).toBeFocused();
});

// docs/plans/review-v2/spec.md sections 2.14 and 2.18 (AC-F10). mermaid.e2e.ts checks a diagram in a conversation: Mermaid logs CSP
// messages, and this file fails on any.
const FOLLOW = "And who calls flush() on shutdown?";
const FRESH = "Does the cache drop writes?";
const STALE = "Who else calls it?";

test("q focuses the Follow up box under the newest answer, a follow-up carries its parent, and New question starts a conversation on top", async ({
  page,
}) => {
  await control("claude", { stream: "tree", answer: { answer: ANSWER, coverage: COVERAGE } });
  await connect(page);
  await page.keyboard.press("q");
  await expect(page.getByLabel("Your question")).toBeFocused();
  await expect(slot(page).getByRole("button", { name: "New question" })).toHaveCount(0);
  await box(page).fill(QUESTION);
  const first = asked(page);
  await box(page).press("Control+Enter");
  expect((await first).postDataJSON()).toEqual({ question: QUESTION, wait: true });
  const a1 = answers(page).first();
  await expect(a1.getByRole("status")).toContainText(/Claude answered on/, { timeout: RUN_MS });
  const parent = Number(await a1.getAttribute("data-ask"));

  // The box follows the newest answer and has one primary button.
  await expect(page.getByLabel("Follow up")).toBeFocused();
  await expect(box(page)).toHaveAttribute("placeholder", "Ask about the answer above");
  await expect(slot(page)).toContainText("Claude answers with the Review profile and sees this conversation. Nothing posts to Bitbucket.");
  await expect(slot(page).locator("[data-primary]")).toHaveCount(1);
  await expect(slot(page).locator("[data-primary]")).toHaveText("Ask");
  // q focuses the box under the newest answer.
  await page.keyboard.press("Escape");
  await expect(slot(page)).toHaveCount(0);
  await page.keyboard.press("q");
  await expect(page.getByLabel("Follow up")).toBeFocused();
  const [ans, input] = [await a1.boundingBox(), await box(page).boundingBox()];
  expect((input?.y ?? 0) >= (ans?.y ?? 0) + (ans?.height ?? 0)).toBe(true);

  // Ctrl+Enter sends a follow-up with its parent. The turns show oldest first.
  await control("claude", { stream: "tree", answer: { answer: "Only the worker calls it.", coverage: COVERAGE } });
  await box(page).fill(FOLLOW);
  const second = asked(page);
  await box(page).press("Control+Enter");
  expect((await second).postDataJSON()).toEqual({ question: FOLLOW, parent, wait: true });
  await expect(page.getByText("Asked. Claude is answering.")).toBeAttached();
  await expect(box(page)).toBeFocused();
  await expect(conversations(page)).toHaveCount(1);
  const turns = conversations(page).first().locator("[data-ask]");
  await expect(turns).toHaveCount(2);
  await expect(turns.nth(0)).toContainText(QUESTION);
  await expect(turns.nth(1)).toContainText(FOLLOW);
  await expect(turns.nth(1).getByRole("status")).toContainText(/Claude answered on/, { timeout: RUN_MS });
  await page.locator("#ask").screenshot({ path: test.info().outputPath("ask-follow-up.png") });

  // New question switches the same box. The typed text and the focus stay in the box.
  await box(page).fill(FRESH);
  await slot(page).getByRole("button", { name: "New question" }).click();
  await expect(page.getByLabel("New question")).toBeFocused();
  await expect(box(page)).toHaveValue(FRESH);
  await expect(slot(page)).toContainText("Claude starts fresh. It does not see the conversation above.");
  await expect(slot(page).getByRole("button", { name: "Back to follow up" })).toBeVisible();
  await expect(slot(page).locator("[data-primary]")).toHaveCount(1);
  const third = asked(page);
  await slot(page).getByRole("button", { name: "Ask", exact: true }).click();
  expect((await third).postDataJSON()).toEqual({ question: FRESH, wait: true });
  await expect(page.getByText("New question asked. Claude is answering.")).toBeAttached();
  // The new answer starts a conversation on top. The earlier one moves under "Earlier questions", read only.
  await expect(conversations(page)).toHaveCount(2);
  await expect(conversations(page).first().locator("[data-ask]")).toHaveCount(1);
  await expect(conversations(page).first()).toContainText(FRESH);
  const earlier = slot(page).getByRole("region", { name: "Earlier questions" });
  await expect(earlier.locator("[data-ask]")).toHaveCount(2);
  await expect(earlier.locator("textarea")).toHaveCount(0);
  await expect(page.getByLabel("Follow up")).toBeFocused();
  await expect(conversations(page).first().getByRole("status")).toContainText(/Claude answered on/, { timeout: RUN_MS });
  await page.locator("#ask").screenshot({ path: test.info().outputPath("ask-earlier.png") });

  // A second tab already followed up this parent: the server answers 409, the toast says so, and the box keeps its text.
  const route = /\/api\/prs\/\d+\/ask$/;
  await page.route(route, (r) => r.continue({ postData: JSON.stringify({ ...r.request().postDataJSON(), parent }) }));
  await box(page).fill(STALE);
  await box(page).press("Control+Enter");
  await expect(page.getByText("This conversation moved on in another tab. The newest turn is shown now.")).toBeVisible();
  await expect(box(page)).toHaveValue(STALE);
  await page.unroute(route);
  await expect(answers(page)).toHaveCount(3);
});
