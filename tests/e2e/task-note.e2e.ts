// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The note of a task (066_task_note.sql): the Build form sends the note, Task setup shows it, and Edit changes it. Runs against
// serve.ts only: the fake Bitbucket, the fake Jira, the fake CLI, and a local git remote.
import { test as base, expect, type Page } from "@playwright/test";
import { APP_PORT, control, E2E_JIRA_TOKEN, E2E_TOKEN, FAKE_URL, JIRA_ISSUE, JIRA_URL, makeClone, openApp, pickRepo } from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
const REPO = "PROJ1/sample-repo-2";
const test = base.extend<{ seen: { urls: string[]; logs: string[] } }>({
  seen: [
    async ({ context }, use) => {
      const seen = { urls: [] as string[], logs: [] as string[] };
      context.on("request", (r) => seen.urls.push(r.url()));
      context.on("console", (m) => seen.logs.push(m.text()));
      context.on("weberror", (e) => seen.logs.push(e.error().message));
      await control("reset");
      await use(seen);
      // Only the local app gets requests. Bitbucket and Jira get them from the server only.
      expect(seen.urls.filter((u) => !u.startsWith(`${APP}/`))).toEqual([]);
      expect(seen.logs.filter((l) => l.includes(E2E_TOKEN) || l.includes(E2E_JIRA_TOKEN))).toEqual([]);
    },
    { auto: true },
  ],
});

// A call to the app API with the session token of the page, as the page itself sends it.
async function api(page: Page, method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
  return page.evaluate(
    async ({ method, path, body }) => {
      const headers = {
        "X-RL-Session": document.querySelector<HTMLMetaElement>('meta[name="rl-session"]')?.content ?? "",
        "Content-Type": "application/json",
      };
      const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, json: await res.json().catch(() => null) };
    },
    { method, path, body },
  );
}

// Opens the Build form for JIRA_ISSUE on REPO and returns it with its note field.
async function buildForm(page: Page) {
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await control("state", { task: true });
  expect((await api(page, "PUT", "/api/settings/jira", { baseUrl: JIRA_URL, token: E2E_JIRA_TOKEN })).status).toBe(200);
  const prs = (await api(page, "GET", "/api/prs")).json as { id: number; prId: number }[];
  const prA = prs.find((p) => p.prId === 1001)?.id as number;
  expect((await api(page, "PUT", `/api/prs/${prA}/clone`, { path: await makeClone(1001) })).status).toBe(200);
  await page.reload();

  await page.getByRole("button", { name: /^Tasks: / }).click();
  await page.getByRole("button", { name: "Build a Jira task" }).click();
  const form = page.getByRole("form", { name: "Build a Jira task" });
  await form.getByLabel("Jira key").fill(JIRA_ISSUE);
  await pickRepo(form, REPO);
  return { form, note: form.getByLabel(/^Note for \S+ \(optional\)$/) };
}

const taskNote = async (page: Page) => {
  const taskId = Number(new URL(page.url()).pathname.split("/").pop());
  return ((await api(page, "GET", `/api/tasks/${taskId}`)).json as { note: unknown }).note;
};

test("the Build form sends the note, Task setup shows it, and Edit saves a new note", async ({ page }) => {
  test.setTimeout(180_000);
  const { form, note } = await buildForm(page);
  await expect(note).toHaveAccessibleDescription(/ reads this note in every step of the task\. /);
  await note.fill("  Read the ponytail skill first.  ");
  await form.getByRole("button", { name: "Read the task" }).click();
  await form.getByRole("button", { name: "Build this task" }).click();
  await expect(page).toHaveURL(/\/tasks\/\d+$/);
  const header = page.locator("header [data-task-note]");
  // The closed fold names the note. A click opens it.
  const setup = page.locator("[data-task-setup] > summary");
  await expect(setup).toHaveText(/has a note/);
  await expect(header).toBeHidden();
  await setup.click();
  await expect(header).toContainText(/^Note for \S+: Read the ponytail skill first\.Edit the note$/);
  expect(await taskNote(page)).toBe("Read the ponytail skill first.");

  // A new state moves the focus to the main button (spec.md section 7.1), so the first step ends before the edit.
  await expect(page.locator("#task-status")).toHaveText(/^\S+ has 2 questions before it writes the plan\.$/, { timeout: 60_000 });
  await header.getByRole("button", { name: "Edit the note" }).click();
  const box = page.locator("header").getByLabel(/^Note for \S+$/);
  await expect(box).toHaveValue("Read the ponytail skill first.");
  await expect(box).toHaveAccessibleDescription(/ reads the new note from the next step that starts\. A running step keeps its note\./);
  await box.fill("Use tabs for indents.");
  // The closed fold keeps the unsaved text and says so.
  await setup.click();
  await expect(box).toBeHidden();
  await expect(setup.getByText("the note is not saved")).toBeVisible();
  await setup.click();
  await expect(setup.getByText("the note is not saved")).toBeHidden();
  await expect(box).toHaveValue("Use tabs for indents.");
  await page.locator("header").getByRole("button", { name: "Save the note" }).click();
  await expect(header).toContainText(/^Note for \S+: Use tabs for indents\.Edit the note$/);
  await expect(header.getByRole("button", { name: "Edit the note" })).toBeFocused();
  expect(await taskNote(page)).toBe("Use tabs for indents.");
});

test("a pasted document of over 25,300 characters keeps every character, and a note over 512 KB shows its size and cannot be saved", async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: APP });
  const { form, note } = await buildForm(page);
  const doc = Array.from({ length: 400 }, (_, i) => `Line ${i + 1}: the design says that the cache keeps one entry per key.`).join("\n");
  expect(doc.length).toBeGreaterThan(25_300);
  await page.evaluate((t) => navigator.clipboard.writeText(t), doc);
  await note.focus();
  await page.keyboard.press("ControlOrMeta+V");
  await expect(note).toHaveValue(doc);
  await form.getByRole("button", { name: "Read the task" }).click();
  await form.getByRole("button", { name: "Build this task" }).click();
  await expect(page).toHaveURL(/\/tasks\/\d+$/);
  expect(await taskNote(page)).toBe(doc);

  const header = page.locator("header [data-task-note]");
  await page.locator("[data-task-setup] > summary").click();
  await header.getByRole("button", { name: "Edit the note" }).click();
  const box = page.locator("header").getByLabel(/^Note for \S+$/);
  await box.fill("x".repeat(513 * 1024));
  await expect(page.locator("header").getByRole("alert")).toHaveText(
    "The note has 513 KB. The limit is 512 KB. Make the note shorter, or attach the document to the Jira task.",
  );
  await expect(page.locator("header").getByRole("button", { name: "Save the note" })).toBeDisabled();
  expect(await taskNote(page)).toBe(doc);
});
