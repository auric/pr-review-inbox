// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The line above the list, the confirm "Review pull requests", and the reviews that wait for a run slot
// (docs/plans/review-v2/review-queue.md sections 4 to 6). tests/review/queue.test.ts covers the rules of the list.
// Runs against serve.ts only: the fake Bitbucket, a temp git remote, and the fake Claude Code CLI.
import { test as base, expect, type Page } from "@playwright/test";
import { control, E2E_TOKEN, FAKE_URL, openApp, writes } from "./control";

const FIRST = "Batch cache writes in the sync worker";
const OWN = "Release the write lock after each entry";
const RUN_MS = 60_000;

const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ context }, use) => {
      const errors: string[] = [];
      context.on("weberror", (e) => errors.push(e.error().message));
      await control("reset");
      // Each review runs until the test ends it.
      await control("claude", { stream: "tree", hang: true });
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const h1 = (page: Page) => page.locator("section[aria-label='Details'] h1");
const offer = (page: Page) => page.locator("[data-review-all='offer']");
const waits = (page: Page) => page.locator("[data-review-all='waits']");
const line = (page: Page) => page.locator("#review-all");
const note = (page: Page) => page.locator("#review-note");
const dialog = (page: Page) => page.getByRole("dialog", { name: "Review pull requests" });
const runRow = (page: Page) => page.locator("[data-run-kind='review']");

// The app API, with the session of the page.
const call = async <T = unknown>(page: Page, method: string, path: string, body?: unknown): Promise<T> => {
  const res = await page.evaluate(
    async ({ method, path, body }) => {
      const headers = {
        "X-RL-Session": document.querySelector<HTMLMetaElement>('meta[name="rl-session"]')?.content ?? "",
        "Content-Type": "application/json",
      };
      const r = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      return { ok: r.ok, status: r.status, json: (await r.json().catch(() => null)) as unknown };
    },
    { method, path, body },
  );
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(res.json)}`);
  return res.json as T;
};
type Settings = { baseUrl: string; profiles: { id: string }[] };
const save = async (page: Page, change: (s: Settings) => object) => {
  const s = await call<Settings>(page, "GET", "/api/settings");
  await call(page, "PUT", "/api/settings", { baseUrl: s.baseUrl, ...change(s) });
};
const prs = (page: Page) => call<{ id: number; title: string; role: string }[]>(page, "GET", "/api/prs");
const running = async (page: Page) =>
  (await call<{ running: { run: number; pr: number }[] }>(page, "GET", "/api/runs/slots")).running.map((r) => r.run);

async function connect(page: Page, runsAtOnce?: number) {
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await control("state", { author: true });
  if (runsAtOnce) {
    await save(page, () => ({ runLimits: { runsAtOnce } }));
    await page.reload();
  }
}
const open = async (page: Page, title: string) => {
  await page.locator("[data-row]", { hasText: title }).first().click();
  await expect(h1(page)).toHaveText(title);
};
// Two reviewer PRs of the scenario are approved. Without the approval, their review is due.
async function clearApprovals(page: Page) {
  for (const p of await prs(page))
    if (p.role !== "AUTHOR") await call(page, "POST", `/api/prs/${p.id}/review-status`, { status: "UNAPPROVED" });
  await page.reload();
}

test("one confirm runs two reviews and lets two wait; Cancel ends one wait, Cancel all the rest, and both windows show it", async ({
  page,
  context,
}) => {
  await connect(page);
  await clearApprovals(page);
  const before = await writes();
  await expect(offer(page)).toContainText("3 pull requests wait for your review. 1 of yours has no review of the newest commit.");
  await page.getByRole("button", { name: "Review them…" }).click();
  await expect(dialog(page)).toContainText("at most 2 at a time");
  await expect(dialog(page)).toContainText("Nothing posts to Bitbucket.");
  const go = dialog(page).getByRole("button", { name: "Review 4 pull requests" });

  // A refusal stays in the dialog with the ticks, and nothing waits.
  await page.route("**/api/runs/queue", (r) => r.fulfill({ status: 409, json: { error: "Configure the token first." } }));
  await go.click();
  await expect(dialog(page).getByRole("alert")).toContainText("Configure the token first.");
  await page.unroute("**/api/runs/queue");
  expect(await running(page)).toEqual([]);

  // The second window is narrow. It gets each change without a reload.
  const other = await context.newPage();
  await other.setViewportSize({ width: 390, height: 844 });
  await openApp(other);
  await expect(offer(other)).toBeVisible();
  await go.click();
  await expect(dialog(page)).toHaveCount(0);
  for (const p of [page, other]) await expect(line(p)).toHaveText("2 reviews run, 2 wait.");
  await expect(page.locator("[data-row]", { hasText: "Reviewing" })).toHaveCount(2);
  const runs = await running(page);

  await other.locator("[data-row]", { hasText: "Waits 1 of 2" }).click();
  await expect(note(other)).toContainText("The review waits, place 1 of 2. It starts when a run ends.");
  expect(await other.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await note(other).getByRole("button", { name: "Cancel" }).click();
  await expect(note(other)).toHaveCount(0);
  await expect(line(page)).toHaveText("2 reviews run, 1 waits.");
  await expect(page.locator("[data-row]", { hasText: "Waits 1 of 1" })).toHaveCount(1);

  await page.getByRole("button", { name: "Cancel all" }).click();
  for (const p of [page, other]) await expect(waits(p)).toHaveCount(0);
  // Cancel all ends no running review.
  expect(await running(page)).toEqual(runs);
  expect(await writes()).toEqual(before);
});

test("at 390 px, the keyboard alone opens the confirm, unticks, starts, and cancels, and the focus comes back", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await connect(page, 1);
  const btn = page.getByRole("button", { name: "Review them…" });
  await expect(line(page)).toContainText("1 pull request waits for your review. 1 of yours has");
  await btn.focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toContainText(
    "Runs at once is 1, so a fix that you start waits for the running review, then it goes before the others.",
  );
  const inside = () => page.evaluate(() => !!document.activeElement?.closest("[role='dialog']"));
  await expect.poll(inside).toBe(true);
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    await expect.poll(inside).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(btn).toBeFocused();

  await page.keyboard.press("Enter");
  const go = (n: string) => dialog(page).getByRole("button", { name: `Review ${n}`, exact: true });
  await expect(go("2 pull requests")).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const own = dialog(page).getByRole("checkbox", { name: OWN });
  await own.focus();
  await page.keyboard.press("Space");
  await expect(own).not.toBeChecked();
  await expect(go("1 pull request")).toBeVisible();
  await page.keyboard.press("Space");
  await expect(go("2 pull requests")).toBeVisible();
  await page.keyboard.press("Control+Enter");
  await expect(line(page)).toHaveText("1 review runs, 1 waits.");
  await expect(line(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Cancel all" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(waits(page)).toHaveCount(0);
  await expect(page.locator("#rows")).toBeFocused();
});

test("the confirm names the wait for the task, and a review that did not start says why until OK", async ({ page }) => {
  await connect(page, 1);
  const task = dialog(page).getByText("This profile waits for the Jira task. A pull request without its task text gets no review.");
  await page.getByRole("button", { name: "Review them…" }).click();
  await expect(dialog(page)).toContainText("in your last 50 runs");
  await expect(task).toHaveCount(0);
  await page.keyboard.press("Escape");
  await save(page, (s) => ({ profiles: s.profiles.map((p) => (p.id === "general" ? { ...p, waitJira: true } : p)) }));
  await page.reload();
  await page.getByRole("button", { name: "Review them…" }).click();
  await expect(task).toBeVisible();
  await page.keyboard.press("Escape");

  // Your own PR holds the one slot, so the PR of the other person waits. Your status then ends its wait.
  const all = await prs(page);
  const id = (title: string) => all.find((p) => p.title === title)?.id as number;
  const queue = (...ids: number[]) =>
    call(page, "POST", "/api/runs/queue", { profile: "general", prs: ids.map((pr) => ({ pr, rereview: false })) });
  await queue(id(OWN), id(FIRST));
  await open(page, FIRST);
  await expect(note(page)).toContainText("The review waits, place 1 of 1.");
  await page.getByRole("group", { name: "Your review" }).getByRole("button", { name: "Needs work", exact: true }).click();
  await expect(note(page)).toContainText("The review did not start: you marked it Needs work.");
  const left = page.locator("[data-review-left]");
  await expect(left).toContainText("#1001 did not start: you marked it Needs work.");
  await left.getByRole("button", { name: "OK" }).click();
  await expect(left).toHaveCount(0);
  await expect(note(page)).toHaveCount(0);
});

test("with every slot in use, Start again and the hint of your own pull request join the list", async ({ page }) => {
  await connect(page, 1);
  await open(page, FIRST);
  await page.keyboard.press("r");
  await page.locator("#brief").getByRole("button", { name: "Start review" }).click();
  await expect(runRow(page)).toHaveAttribute("data-run-state", "running", { timeout: RUN_MS });
  await page.locator("#runline").getByRole("button", { name: "Cancel" }).click();
  const again = runRow(page).getByRole("button", { name: "Start again" });
  await expect(again).toBeVisible({ timeout: RUN_MS });

  // A third PR takes the one slot.
  const third = (await prs(page)).find((p) => p.title !== FIRST && p.role !== "AUTHOR")?.id;
  await call(page, "POST", `/api/prs/${third}/review?profile=general`, {});
  await again.click();
  await expect(note(page)).toContainText("The review waits, place 1 of 1.");
  await expect(note(page)).toBeFocused();

  await open(page, OWN);
  const hint = page.locator("[data-review-hint]");
  await hint.getByRole("button", { name: "Review now" }).click();
  await expect(note(page)).toContainText("The review waits, place 2 of 2.");
  await expect(note(page)).toBeFocused();
  await expect(hint).toHaveCount(0);
  await expect(line(page)).toHaveText("1 review runs, 2 wait.");
  // The slot goes to the first review of the list, and the own PR moves up.
  await call(page, "POST", `/api/runs/${(await running(page))[0]}/cancel`);
  await expect(note(page)).toContainText("The review waits, place 1 of 1.", { timeout: RUN_MS });
  await note(page).getByRole("button", { name: "Cancel" }).click();
  await expect(hint).toBeVisible();
});

// tests/e2e/judge.e2e.ts uses the same low window: a fixed line leaves no height for the rows.
test("in a low window the line scrolls away with the rows, and the rows keep their place when it changes or goes", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 300 });
  await connect(page, 1);
  await clearApprovals(page);
  const list = page.locator("#rows");
  const last = page.locator("[data-row]").last();
  const top = async () => (await last.boundingBox())?.y as number;
  await expect(offer(page)).toBeInViewport({ ratio: 1 });
  // The sticky group head starts below the line.
  const end = await offer(page).evaluate((e) => e.getBoundingClientRect().bottom);
  expect(
    await list
      .locator("h3")
      .first()
      .evaluate((e) => e.getBoundingClientRect().top),
  ).toBeGreaterThanOrEqual(end);

  await last.click();
  await expect(last).toHaveAttribute("aria-current", "true");
  await last.press("k");
  await expect(last).not.toHaveAttribute("aria-current", "true");
  await page.keyboard.press("j");
  await expect(last).toBeFocused();
  const queue = (await prs(page)).map((p) => ({ pr: p.id, rereview: false }));
  // A part of the line shows, then nothing of it.
  for (const y of [40, 10_000]) {
    await list.evaluate((e, y) => e.scrollTo(0, y), y);
    if (y > 40) await expect(line(page)).not.toBeInViewport();
    const before = await top();
    await call(page, "POST", "/api/runs/queue", { profile: "general", prs: queue });
    await expect(line(page)).toHaveText("1 review runs, 3 wait.");
    expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
    await call(page, "POST", "/api/runs/queue/cancel", {});
    await expect(waits(page)).toHaveCount(0);
    if (y > 40) expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
    for (const run of await running(page)) await call(page, "POST", `/api/runs/${run}/cancel`);
    await expect.poll(() => running(page)).toEqual([]);
    await expect(offer(page)).toBeAttached();
  }
  await expect(last).toBeFocused();
});

test("after a restart, an open tab counts the waiting reviews that are gone, and nothing starts by itself", async ({ page }) => {
  await connect(page, 1);
  await page.getByRole("button", { name: "Review them…" }).click();
  await dialog(page).getByRole("button", { name: "Review 2 pull requests" }).click();
  await expect(line(page)).toHaveText("1 review runs, 1 waits.");
  await control("restart");
  await expect(page.getByText("The service restarted. Reload the page. 1 waiting review is gone. Start it again.")).toBeVisible({
    timeout: 15_000,
  });
  await page.reload();
  await expect(offer(page)).toBeVisible();
  await expect(waits(page)).toHaveCount(0);
  expect(await running(page)).toEqual([]);
});
