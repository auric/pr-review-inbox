// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Files since your last review (docs/plans/diff-since-review.md): a posted comment sets the reviewed commit, a push gives the range,
// a jump outside it goes to all changes, and a force push keeps it. Runs against serve.ts only: the fake Bitbucket, a temp git remote,
// and the fake CLI.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test as base, expect, type Page } from "@playwright/test";
import type { DiffIndexDto } from "../../src/shared/dto";
import { APP_PORT, control, E2E_TOKEN, FAKE_URL, makeClone, openApp, pushClone } from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
const TITLE = "Batch cache writes in the sync worker";
const PR_PATH = "/rest/api/1.0/projects/PROJ1/repos/sample-repo-2/pull-requests/1001";
const RUN_MS = 60_000;
const LOCK = "The lock now covers one entry at a time.";
const HASH_NOTE = "Say which hash this is.";
const LOOP_NOTE = "Keep the loop header as it is.";

const test = base.extend<{ seen: string[] }>({
  seen: [
    async ({ context }, use) => {
      const seen: string[] = [];
      context.on("request", (r) => seen.push(r.url()));
      await control("reset");
      await use(seen);
      expect(seen.filter((u) => !u.startsWith(`${APP}/`))).toEqual([]);
    },
    { auto: true },
  ],
});

const git = (path: string, args: string[]) => execFileSync("git", ["-C", path, ...args], { encoding: "utf8" }).trim();
const files = (page: Page) => page.locator("#s-files");
const row = (page: Page, path: string) => files(page).locator("li > button[aria-expanded]", { hasText: path });
const pick = (page: Page, name: string) => files(page).getByRole("group", { name: "Changes to show" }).getByRole("button", { name });
const count = (page: Page) => page.locator("#s-files-sum h2 > span").first();
const strip = (page: Page) => page.getByRole("navigation", { name: "Pull request summary" });

async function comment(text: string, anchor: object) {
  const res = await fetch(`${FAKE_URL}${PR_PATH}/comments`, {
    method: "POST",
    headers: { Authorization: `Bearer ${E2E_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ text, anchor: { ...anchor, fileType: "TO", diffType: "COMMIT" } }),
  });
  expect(res.status).toBe(201);
}

// Show in diff from the More menu of a thread.
async function showInDiff(page: Page, note: string) {
  const thread = page.locator("[data-thread]", { hasText: note }).first();
  const head = thread.locator("button[aria-expanded]").first();
  if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
  await thread.getByRole("button", { name: "More for this thread" }).click();
  const item = page.getByRole("menuitem", { name: "Show in diff" });
  await item.click();
  // The menu fades out. The next call must not find its item.
  await expect(item).toHaveCount(0);
}

// PR 1001 at the native commit: flush.ts, two C++ files, and a Python file.
async function connect(page: Page) {
  await control("state", { native: true });
  // My own comments: on a file that the later push does not change, and on an old line of a file that it changes (Gate v3 U4).
  await comment(HASH_NOTE, { path: "native/hash.h", line: 1, lineType: "ADDED" });
  await comment(LOOP_NOTE, { path: "src/cache/flush.ts", line: 3, lineType: "CONTEXT" });
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await control("state", {});
  await page.locator("[data-row]", { hasText: TITLE }).first().click();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(TITLE);
}

// Reviews with Claude, then posts the finding on flush.ts line 3. The post is my review of that head.
async function reviewAndPost(page: Page) {
  await page.keyboard.press("Shift+R");
  await page.getByLabel("Your note").press("Control+Enter");
  await expect(page.locator("#runline [data-run-kind='review']")).toHaveAttribute("data-run-state", "done", { timeout: RUN_MS });
  await page.locator("[data-draft]").first().getByRole("button", { name: "Accept" }).click();
  await expect(page.getByText("Ready to post: 1 inline comment")).toBeVisible();
  await page.keyboard.press("p");
  const box = page.getByRole("dialog", { name: /^Post 1 inline comment/ });
  await box.getByRole("button", { name: "Post", exact: true }).click();
  await expect(box).toBeHidden();
  await expect(page.locator("[data-post]", { hasText: "Posted." })).toHaveCount(1);
}

function commit(path: string, changes: Record<string, string>, msg: string, extra: string[] = []) {
  for (const [name, text] of Object.entries(changes)) {
    mkdirSync(dirname(join(path, name)), { recursive: true });
    writeFileSync(join(path, name), text);
  }
  git(path, ["add", "-A"]);
  git(path, ["commit", "-q", "-m", msg, ...extra]);
}

// The author changes the commented line and adds a document. Returns the clone and the reviewed commit.
async function push(page: Page) {
  const path = await makeClone(1001);
  const reviewed = git(path, ["rev-parse", "HEAD"]);
  const flush = readFileSync(join(path, "src/cache/flush.ts"), "utf8");
  commit(
    path,
    { "src/cache/flush.ts": flush.replace("const lock = cache.lock();", "const guard = cache.lock();"), "docs/flush.md": "Flush order.\n" },
    "Name the lock after its data",
  );
  await pushClone(1001, path, LOCK);
  await control("state", {});
  await expect(strip(page)).toContainText("new since your review");
  return { path, reviewed: reviewed.slice(0, 7) };
}

async function openFiles(page: Page) {
  await strip(page)
    .getByRole("button", { name: / · new since your review$/ })
    .click();
  const get = files(page).getByRole("button", { name: "Get the code now" });
  await get.click();
  await expect(page.locator("#df-0")).toBeFocused();
}

test("after a post and a push, Files shows only the new changes; the switch and a jump outside them show all changes", async ({ page }) => {
  await connect(page);
  await reviewAndPost(page);
  // My review covers the head: no switch.
  await page.keyboard.press("g");
  await page.keyboard.press("f");
  await expect(count(page)).toHaveText("4");
  await expect(pick(page, "All changes")).toHaveCount(0);

  const { path, reviewed } = await push(page);
  await openFiles(page);
  await expect(count(page)).toHaveText("2 of 5");
  await expect(strip(page)).toContainText("5 files · new since your review");
  await expect(pick(page, "Since your review")).toHaveAttribute("aria-pressed", "true");
  await expect(files(page)).toContainText(`Only what changed after your review of ${reviewed}. 3 files did not change since then.`);
  await expect(row(page, "docs/flush.md")).toBeVisible();
  await expect(row(page, "native/hash.h")).toHaveCount(0);

  // The commented line changed: the comment stays on the old line, above the new code.
  await row(page, "src/cache/flush.ts").click();
  const old = page.locator("#dl-1-o3");
  await expect(old).toContainText("const lock = cache.lock();");
  await expect(old).toHaveAttribute("data-k", "del");
  await expect(page.locator("#dl-1-o3 + .rl-dcard")).toContainText(LOCK);
  await expect(page.locator("#dl-1-n3")).toContainText("const guard = cache.lock();");

  // The switch and the open file row stick under the action bar, in this order.
  const tops = () =>
    page.evaluate(() => {
      const at = (s: string) => (document.querySelector(s) as HTMLElement).getBoundingClientRect();
      return { bar: at("[data-actionbar]").bottom, sw: at("[data-diff-switch]"), row: at("#df-1").top };
    });
  await page.locator("#dl-1-n6").evaluate((e) => e.scrollIntoView({ block: "start" }));
  const t = await tops();
  expect(t.sw.top).toBeGreaterThanOrEqual(t.bar - 1);
  expect(t.row).toBeGreaterThanOrEqual(t.sw.bottom - 1);

  await pick(page, "All changes").click();
  await expect(count(page)).toHaveText("5");
  await expect(row(page, "native/hash.h")).toBeVisible();
  await expect(files(page)).not.toContainText("Only what changed");
  await pick(page, "Since your review").click();
  await expect(count(page)).toHaveText("2 of 5");

  // The thread on native/hash.h is outside the range. The line under the list names it, and Show in diff goes to it.
  await expect(files(page)).toContainText("1 open thread is in files that did not change since your review.");
  await showInDiff(page, HASH_NOTE);
  await expect(pick(page, "All changes")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".rl-dr:focus")).toContainText("int hash(int x);");
  await expect(page.locator("[data-slot=toast-title]", { hasText: "Files shows all changes now." })).toBeVisible();

  // The comment on the reviewed line has a row in the range, so the view stays.
  await pick(page, "Since your review").click();
  await showInDiff(page, LOCK);
  await expect(page.locator("#dl-1-o3")).toBeFocused();
  await expect(pick(page, "Since your review")).toHaveAttribute("aria-pressed", "true");
  // The file is in the range, but an old line number is not. The jump shows the line in all changes.
  await showInDiff(page, LOOP_NOTE);
  await expect(pick(page, "All changes")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".rl-dr:focus")).toContainText("for (const entry of cache.dirty())");

  await pick(page, "Since your review").click();
  await files(page).getByRole("button", { name: "Show all changes" }).click();
  await expect(count(page)).toHaveText("5");
  await expect(pick(page, "All changes")).toBeFocused();
  await pick(page, "Since your review").click();

  // A force push onto the new target: the reviewed commit is in no branch any more, and the base file stays out of the range.
  git(path, ["-c", "rebase.autoStash=false", "rebase", "-q", "origin/main"]);
  await pushClone(1001, path);
  await control("state", {});
  await expect(files(page).getByRole("button", { name: "Get the code now" })).toBeVisible();
  // The list of Bitbucket holds every file. A row outside the range gets the code and opens in all changes.
  await row(page, "tools/check.py").click();
  await expect(row(page, "tools/check.py")).toHaveAttribute("aria-expanded", "true");
  await expect(pick(page, "All changes")).toHaveAttribute("aria-pressed", "true");
  await pick(page, "Since your review").click();
  await expect(count(page)).toHaveText("2 of 5");
  await expect(row(page, "docs/flush.md")).toBeVisible();
  await expect(row(page, "docs/main.md")).toHaveCount(0);
  await expect(files(page)).toContainText(`Only what changed after your review of ${reviewed}.`);

  // The file in the URL is outside the range, so a reload opens it in all changes.
  await pick(page, "All changes").click();
  // The jump above opened it. Close it, so the next click puts it in the URL.
  await row(page, "native/hash.h").click();
  await row(page, "native/hash.h").click();
  await expect(page).toHaveURL(/hash\.h/);
  await page.reload();
  await expect(row(page, "native/hash.h")).toHaveAttribute("aria-expanded", "true");
  await expect(pick(page, "All changes")).toHaveAttribute("aria-pressed", "true");

  // A link to a new line of the range keeps the range. An old line number belongs to the full diff.
  const link = async (line: string, side: "new" | "old") => {
    const url = new URL(page.url());
    for (const [k, v] of Object.entries({ file: "src/cache/flush.ts", line, side })) url.searchParams.set(k, v);
    await page.goto(url.href);
  };
  await link("3", "new");
  await expect(page.locator(".rl-dr:focus")).toContainText("const guard = cache.lock();");
  await expect(pick(page, "Since your review")).toHaveAttribute("aria-pressed", "true");
  await link("2", "old");
  await expect(page.locator(".rl-dr:focus")).toContainText("const lock = cache.lock();");
  await expect(pick(page, "All changes")).toHaveAttribute("aria-pressed", "true");
});

test("new commits without a net change say so, and one click shows all changes", async ({ page }) => {
  await connect(page);
  await reviewAndPost(page);
  const path = await makeClone(1001);
  commit(path, {}, "Start the build again", ["--allow-empty"]);
  await pushClone(1001, path);
  await control("state", {});
  await page.keyboard.press("g");
  await page.keyboard.press("f");
  await files(page).getByRole("button", { name: "Get the code now" }).click();
  await expect(count(page)).toHaveText("0 of 4");
  await expect(files(page)).toContainText("The new commits make no net change.");
  await expect(page.locator("#s-files-sum")).toBeFocused();
  await expect(strip(page)).not.toContainText("new since your review");
  await pick(page, "All changes").click();
  await expect(row(page, "src/cache/flush.ts")).toBeVisible();
});

test("a reviewed commit outside the cache: all changes show, and the button gets it, or says that Bitbucket did not give it", async ({
  page,
}) => {
  await connect(page);
  await reviewAndPost(page);
  const { reviewed } = await push(page);
  // The real answers hold the range. The route takes it away, as a cache without the commit does.
  let missing = true;
  await page.route(/\/diff(\/fetch)?\?since=/, async (route) => {
    const res = await route.fetch();
    if (!missing || res.status() !== 200) return route.fulfill({ response: res });
    const body = (await res.json()) as DiffIndexDto;
    await route.fulfill({ response: res, json: { ...body, since: { head: body.since?.head, state: "missing" } } });
  });
  await strip(page)
    .getByRole("button", { name: / · new since your review$/ })
    .click();
  await files(page).getByRole("button", { name: "Get the code now" }).click();
  // The fetch asked for the commit already, so there is no button for a second try.
  await expect(files(page)).toContainText(`Bitbucket did not give commit ${reviewed}. Files shows all changes.`);
  await expect(count(page)).toHaveText("5");
  await expect(files(page).getByRole("button", { name: "Get that commit" })).toHaveCount(0);

  // After a reload, the app does not know about the refusal, so it offers the fetch.
  await page.reload();
  await strip(page)
    .getByRole("button", { name: / · new since your review$/ })
    .click();
  await expect(files(page)).toContainText(`Your review was at ${reviewed}.`);
  await expect(row(page, "native/hash.h")).toBeVisible();
  missing = false;
  await files(page).getByRole("button", { name: "Get that commit" }).click();
  await expect(count(page)).toHaveText("2 of 5");
  await expect(page.locator("#df-0")).toBeFocused();
});
