// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Typed text that is not sent yet stays after another PR opens and after a restart of the service: the proposed description, a note,
// "Why not fix it?", and "Tell Claude". A send and a cancel clear it. An open tab names the restart without a click.
// Runs against serve.ts only: the fake Bitbucket, a temp git remote, and the fake Claude Code CLI.
import { test as base, expect, type Page } from "@playwright/test";
import { control, E2E_TOKEN, FAKE_URL, openApp, writes } from "./control";

const OWN = "Release the write lock after each entry";
const OTHER = "Batch cache writes in the sync worker";
const RUN_MS = 60_000;
// The reviewer thread of PR 1004.
const LOCK = 5000001;
const COVERAGE = { read: ["src/cache/flush.ts"], skipped: [], unavailable: [], notChecked: [] };

const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ context }, use) => {
      const errors: string[] = [];
      context.on("weberror", (e) => errors.push(e.error().message));
      await control("reset");
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

async function open(page: Page, title: string) {
  await page.locator("[data-row]", { hasText: title }).first().click();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(title);
}

async function connect(page: Page) {
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await control("state", { author: true });
  await open(page, OWN);
}

// Opens another PR and comes back. With restart, the service restarts and the page loads again after that.
async function leave(page: Page, restart = false) {
  await open(page, OTHER);
  await open(page, OWN);
  if (!restart) return;
  await control("restart");
  await page.reload();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(OWN);
}

test("the edited description stays with the version it started on; Discard clears it, and a new proposal shows its own text", async ({
  page,
}) => {
  await control("claude", { stream: "tree" });
  await connect(page);
  const form = page.getByRole("form", { name: "Proposed description" });
  const title = form.getByLabel("Proposed title");
  const text = form.getByLabel("Proposed description (Markdown)");
  const propose = async () => {
    await page.getByRole("button", { name: "Write description" }).click();
    await expect(form).toBeVisible({ timeout: RUN_MS });
  };
  await propose();
  await title.fill("My title");
  await text.fill("My text.");
  await leave(page, true);
  await expect(title).toHaveValue("My title");
  await expect(text).toHaveValue("My text.");

  // Another person changes the PR. The kept text still names the old version, so the update asks first.
  const url = `${FAKE_URL}/rest/api/1.0/projects/PROJ1/repos/sample-repo-4/pull-requests/1004`;
  const headers = { Authorization: `Bearer ${E2E_TOKEN}`, "Content-Type": "application/json" };
  const { version } = (await (await fetch(url, { headers })).json()) as { version: number };
  const body = JSON.stringify({ version, description: "Changed in Bitbucket." });
  expect((await fetch(url, { method: "PUT", headers, body })).status).toBe(200);
  await control("restart");
  await page.reload();
  await expect(page.locator("#desc")).toContainText("Changed in Bitbucket.");
  await expect(text).toHaveValue("My text.");
  await form.getByRole("button", { name: "Update on Bitbucket" }).click();
  await expect(form.getByText(/Someone changed this pull request in Bitbucket after the app read it/)).toBeVisible();

  await form.getByRole("button", { name: "Discard" }).click();
  await expect(form).toBeHidden();
  await propose();
  await expect(title).toHaveValue(/^Echo title/);
  // A run that replaces an edited proposal shows its own text too.
  await title.fill("My second title");
  await page.getByRole("button", { name: "Write description" }).click();
  await expect(title).toHaveValue(/^Echo title/, { timeout: RUN_MS });
  await form.getByRole("button", { name: "Update on Bitbucket" }).click();
  await expect(form).toBeHidden();
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("rl:describe:")))).toEqual([]);
});

test("a note keeps its text and its PR link; Esc and Save clear it; a note that changed meanwhile shows its new text", async ({ page }) => {
  await connect(page);
  const block = page.locator("#s-notes");
  const add = block.getByRole("button", { name: "Add a note" });
  const note = block.getByLabel("Note", { exact: true });
  const waits = block.getByLabel("Waits for PR");
  await add.click();
  await note.fill("No retry in the client.");
  await waits.fill("PROJ1/sample-repo-3#77");
  await leave(page, true);
  await add.click();
  await expect(note).toHaveValue("No retry in the client.");
  await expect(waits).toHaveValue("PROJ1/sample-repo-3#77");
  await page.keyboard.press("Escape");
  await add.click();
  await expect(note).toHaveValue("");
  await note.fill("Ship it on Monday.");
  await page.keyboard.press("Control+Enter");
  await expect(note).toBeHidden();
  await add.click();
  await expect(note).toHaveValue("");
  await page.keyboard.press("Escape");

  const row = block.locator("li").filter({ hasText: "Ship it on Monday." });
  await row.getByRole("button", { name: "Edit" }).click();
  await note.fill("Ship it on Friday.");
  await leave(page);
  // Another tab changes the note.
  const status = await page.evaluate(async () => {
    const headers = {
      "X-RL-Session": document.querySelector<HTMLMetaElement>('meta[name="rl-session"]')?.content ?? "",
      "Content-Type": "application/json",
    };
    const id = document.querySelector("#s-notes li")?.id.slice("note-".length);
    const body = JSON.stringify({ version: 0, text: "Ship it on Tuesday." });
    return (await fetch(`/api/notes/${id}`, { method: "PUT", headers, body })).status;
  });
  expect(status).toBe(200);
  await page.reload();
  await block.locator("li").filter({ hasText: "Ship it on Tuesday." }).getByRole("button", { name: "Edit" }).click();
  await expect(note).toHaveValue("Ship it on Friday.");
  await expect(block).toContainText("The note changed after you started this text. It now says: Ship it on Tuesday.");
});

test("Why not fix it and Tell Claude keep their text; a send and Cancel clear it", async ({ page }) => {
  await connect(page);
  const fixed = { thread: LOCK, fixed: true, reason: "Release the lock in a finally block.", proof: null };
  await control("claude", {
    stream: "tree",
    fix: {
      summary: "One fix.",
      threads: [fixed],
      edits: [{ thread: LOCK, path: "src/cache/flush.ts", old: "    lock.release();\n", new: "    lock.free();\n" }],
      coverage: COVERAGE,
    },
  });
  const status = await page.evaluate(async (thread) => {
    const rows = (await (await fetch("/api/prs")).json()) as { id: number; prId: number }[];
    const id = rows.find((r) => r.prId === 1004)?.id;
    const headers = {
      "X-RL-Session": document.querySelector<HTMLMetaElement>('meta[name="rl-session"]')?.content ?? "",
      "Content-Type": "application/json",
    };
    return (await fetch(`/api/prs/${id}/fix-run`, { method: "POST", headers, body: JSON.stringify({ threads: [thread] }) })).status;
  }, LOCK);
  expect(status).toBe(202);
  const card = page.locator(`#t-${LOCK} [data-fix]`);
  const dont = card.getByRole("button", { name: "Don't fix…" });
  const why = card.getByLabel("Why not fix it?");
  const tell = card.getByRole("button", { name: "Tell Claude…" });
  const told = card.getByLabel("What does not work?");
  await expect(dont).toBeVisible({ timeout: RUN_MS });
  await dont.click();
  await why.fill("The caller releases the lock.");
  await tell.click();
  await told.fill("The build fails.");
  await leave(page, true);
  await dont.click();
  await expect(why).toHaveValue("The caller releases the lock.");
  await tell.click();
  await expect(told).toHaveValue("The build fails.");

  await why.focus();
  await page.keyboard.press("Escape");
  await dont.click();
  await expect(why).toHaveValue("");
  await why.fill("Not in this pull request.");
  await card.getByRole("button", { name: "Don't fix", exact: true }).click();
  await expect(card.getByRole("button", { name: "Undo" })).toBeVisible();
  // Only the text that is not sent stays.
  expect(await page.evaluate(() => Object.entries(localStorage).flatMap(([k, v]) => (/^rl:(why|tell):/.test(k) ? [v] : [])))).toEqual([
    "The build fails.",
  ]);
  expect(await writes()).toEqual([]);
});

test("an open tab says that the service restarted, without a click", async ({ page }) => {
  await connect(page);
  const banner = page.getByText("The service restarted. Reload the page.");
  await expect(banner).toBeHidden();
  await control("restart");
  await expect(banner).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(OWN);
  await expect(banner).toBeHidden();
});
