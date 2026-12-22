// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The one offer of desktop notifications on the first long run, and the runs that notify (docs/plans/ux-audit-2026-12-22.md finding 14).
// Runs against serve.ts only: the fake Bitbucket and the fake claude.
import { test as base, expect, type Page } from "@playwright/test";
import { APP_PORT, control, E2E_TOKEN, FAKE_URL, openApp } from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
const TITLE = { a: "Batch cache writes in the sync worker", c: "Drop the legacy export endpoint" };
const KEY = "PROJ1/sample-repo-2 #1001";

type Note = { title: string; body?: string; tag?: string };
type Win = { __notes: Note[]; __asked: number };

const test = base.extend<{ answer: NotificationPermission; seen: string[] }>({
  // What the user picks when the browser asks.
  answer: ["granted", { option: true }],
  seen: [
    async ({ context, answer }, use) => {
      await context.addInitScript((p) => {
        const w = window as unknown as Win;
        w.__notes = [];
        w.__asked = 0;
        class Recorder {
          static permission: NotificationPermission = "default";
          static requestPermission = async () => {
            w.__asked++;
            Recorder.permission = p;
            return p;
          };
          onclick: (() => void) | null = null;
          constructor(title: string, opts: NotificationOptions = {}) {
            w.__notes.push({ title, body: opts.body, tag: opts.tag });
          }
          close() {}
        }
        Object.defineProperty(window, "Notification", { value: Recorder, configurable: true, writable: true });
      }, answer);
      const urls: string[] = [];
      context.on("request", (r) => urls.push(r.url()));
      await control("reset");
      await use(urls);
      expect(urls.filter((u) => !u.startsWith(`${APP}/`))).toEqual([]);
    },
    { auto: true },
  ],
});

const row = (page: Page, title: string) => page.locator("[data-row]", { hasText: title });
const nav = (page: Page, view: string) => page.locator("nav[aria-label='Views']").getByRole("button", { name: view, exact: false }).first();
const detailTitle = (page: Page) => page.locator("section[aria-label='Details'] h1");
const offer = (page: Page) => page.getByRole("region", { name: "Notifications", exact: true });
const asked = (page: Page) => page.evaluate(() => (window as unknown as Win).__asked);
const notes = (page: Page) => page.evaluate(() => [...(window as unknown as Win).__notes]);

// Playwright emulates the focus, so document.hasFocus() is true on each page and no window gets blur. The test sets both itself.
const focus = (page: Page, on: boolean) =>
  page.evaluate((on) => {
    document.hasFocus = () => on;
    window.dispatchEvent(new Event(on ? "focus" : "blur"));
  }, on);

async function open(page: Page, title: string) {
  await nav(page, "Reviewing").click();
  await row(page, title).click();
  await expect(detailTitle(page)).toHaveText(title);
}

async function connect(page: Page) {
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await control("state", {});
  await open(page, TITLE.a);
}

async function review(page: Page) {
  await page.keyboard.press("Shift+R");
  await page.getByLabel("Your note").fill("Check the flush order.");
  await page.getByLabel("Your note").press("Control+Enter");
  await expect(page.locator("#runline [data-run-kind='review']")).toHaveAttribute("data-run-state", "running");
}

const MINUTE = 60_000;

test("a long run offers notifications in the page; No thanks ends the offer for good, and the browser never asks", async ({ page }) => {
  await page.clock.install();
  await connect(page);
  await control("claude", { stream: "tree", hang: true });
  await review(page);
  await page.clock.runFor(MINUTE / 2);
  await expect(offer(page)).toHaveCount(0);
  await page.clock.runFor(MINUTE);
  await expect(offer(page)).toBeVisible();
  // It is no dialog: the page keeps its focus and its keys.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await offer(page).getByRole("button", { name: "No thanks" }).click();
  await expect(offer(page)).toHaveCount(0);
  await page.reload();
  await expect(detailTitle(page)).toHaveText(TITLE.a);
  await page.clock.runFor(2 * MINUTE);
  await expect(offer(page)).toHaveCount(0);
  expect(await asked(page)).toBe(0);
});

test("Turn on asks the browser once; then the end of a run notifies, but not while the user looks at its pull request", async ({
  page,
}) => {
  await page.clock.install();
  await connect(page);
  await control("claude", { stream: "tree", hang: true });
  await review(page);
  await page.clock.runFor(1.5 * MINUTE);
  expect(await asked(page)).toBe(0);
  await offer(page).getByRole("button", { name: "Turn on" }).click();
  await expect(offer(page)).toHaveCount(0);
  expect(await asked(page)).toBe(1);

  // The user cancels this run, so it gives no notification.
  await open(page, TITLE.c);
  await control("claude", { stream: "tree" });
  const cancelled = await page.evaluate(async () => {
    const headers = { "X-RL-Session": document.querySelector<HTMLMetaElement>('meta[name="rl-session"]')?.content ?? "" };
    const [r] = (await (await fetch("/api/runs", { headers })).json()) as { id: number }[];
    return (await fetch(`/api/runs/${r?.id}/cancel`, { method: "POST", headers })).status;
  });
  expect(cancelled).toBe(202);
  await open(page, TITLE.a);
  await expect(page.locator("#runline [data-run-kind='review']")).toHaveAttribute("data-run-state", "cancelled");

  // The user watches this run on the page of its pull request.
  await review(page);
  await expect(page.locator("#runline [data-run-kind='review']")).toHaveAttribute("data-run-state", "done", { timeout: MINUTE });
  await page.waitForTimeout(1500);
  expect(await notes(page)).toEqual([]);
  const drafts = /Check (\d+) drafts?/.exec((await page.locator("section[aria-label='Details']").textContent()) ?? "")?.[1];
  await expect(row(page, TITLE.a).locator("[data-to-check]")).toHaveText(`${drafts} ${drafts === "1" ? "draft" : "drafts"} to check`);

  await review(page);
  await open(page, TITLE.c);
  await expect
    .poll(() => notes(page), { timeout: MINUTE })
    .toEqual([{ title: TITLE.a, body: expect.stringMatching(new RegExp(`^${KEY}: review done, `)), tag: KEY }]);

  // The page stays visible on A, but its window loses the focus during the run, as when the user goes to an editor on another screen.
  const count = async () => (await notes(page)).length;
  await open(page, TITLE.a);
  await review(page);
  await focus(page, false);
  await expect.poll(count, { timeout: MINUTE }).toBe(2);
  // The window has no focus during the whole run.
  await review(page);
  await expect.poll(count, { timeout: MINUTE }).toBe(3);
  await focus(page, true);
  await review(page);
  await expect(page.locator("#runline [data-run-kind='review']")).toHaveAttribute("data-run-state", "done", { timeout: MINUTE });
  await page.waitForTimeout(1500);
  expect(await count()).toBe(3);
});

test.describe("the user refuses the browser prompt", () => {
  test.use({ answer: "denied" });

  test("the page says where to turn notifications on, and Close ends the offer", async ({ page }) => {
    await page.clock.install();
    await connect(page);
    await control("claude", { stream: "tree", hang: true });
    await review(page);
    await page.clock.runFor(1.5 * MINUTE);
    await offer(page).getByRole("button", { name: "Turn on" }).click();
    await expect(offer(page)).toContainText("Notifications stay off");
    await expect(offer(page)).toContainText("Settings, Inbox updates");
    await offer(page).getByRole("button", { name: "Close" }).click();
    await expect(offer(page)).toHaveCount(0);
  });
});
