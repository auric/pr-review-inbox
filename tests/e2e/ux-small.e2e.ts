// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Mark unread on a pull request, the task rules of a repository in Settings, Commands, and the task drafts that survive a reload. Runs
// against serve.ts only: the fake Bitbucket, the fake Jira, and the fake claude.
import { test as base, expect, type Page } from "@playwright/test";
import { APP_PORT, buildTask, control, E2E_JIRA_TOKEN, E2E_TOKEN, FAKE_URL, JIRA_URL, makeClone, openApp } from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
const REPO = "PROJ1/sample-repo-2";
const TITLE = { a: "Batch cache writes in the sync worker", c: "Drop the legacy export endpoint" };

const test = base.extend<{ seen: { urls: string[]; logs: string[] } }>({
  seen: [
    async ({ context }, use) => {
      const seen = { urls: [] as string[], logs: [] as string[] };
      context.on("request", (r) => seen.urls.push(r.url()));
      context.on("console", (m) => seen.logs.push(m.text()));
      await control("reset");
      await use(seen);
      expect(seen.urls.filter((u) => !u.startsWith(`${APP}/`))).toEqual([]);
      expect(seen.logs.filter((l) => l.includes(E2E_TOKEN) || l.includes(E2E_JIRA_TOKEN))).toEqual([]);
    },
    { auto: true },
  ],
});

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

async function connect(page: Page) {
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
}

const row = (page: Page, title: string) => page.locator("[data-row]", { hasText: title });
const detailTitle = (page: Page) => page.locator("section[aria-label='Details'] h1");
const nav = (page: Page, view: string) => page.locator("nav[aria-label='Views']").getByRole("button", { name: view, exact: false }).first();
async function unread(page: Page, title: string) {
  const rows = (await api(page, "GET", "/api/prs")).json as { id: number; title: string }[];
  const id = rows.find((p) => p.title === title)?.id;
  const detail = (await api(page, "GET", `/api/prs/${id}`)).json as { comments: { id: number; unread: boolean }[] };
  return detail.comments.filter((c) => c.unread).length;
}

test("Mark unread: u and the More actions item make the newest message new again; the open PR keeps it until it opens again", async ({
  page,
}) => {
  await connect(page);
  await control("state", {});
  await nav(page, "Reviewing").click();
  await row(page, TITLE.c).click();
  await expect(detailTitle(page)).toHaveText(TITLE.c);
  // The newest message must come from another person: the sync acks your own messages, so they never count as new.
  await control("state", { reply: "new" });
  await nav(page, "Needs you").click();
  await expect(row(page, TITLE.a)).toContainText("1 new");
  await row(page, TITLE.a).click();
  await expect(detailTitle(page)).toHaveText(TITLE.a);
  await expect.poll(() => unread(page, TITLE.a), { timeout: 15_000 }).toBe(0);
  await expect(row(page, TITLE.a)).not.toContainText("new");

  // u acts on the selected row and keeps the focus on it.
  await row(page, TITLE.a).focus();
  await page.keyboard.press("u");
  await expect(page.getByText("Marked PROJ1/sample-repo-2 #1001 unread")).toBeVisible();
  await expect(row(page, TITLE.a)).toContainText("1 new");
  await expect(row(page, TITLE.a)).toBeFocused();
  // The open detail shows the message, but it sends no ack while the PR stays open.
  await page.waitForTimeout(2_500);
  expect(await unread(page, TITLE.a)).toBe(1);

  // An open of another PR and back marks it read again.
  await nav(page, "Reviewing").click();
  await row(page, TITLE.c).click();
  await expect(detailTitle(page)).toHaveText(TITLE.c);
  await nav(page, "Needs you").click();
  await row(page, TITLE.a).click();
  await expect(detailTitle(page)).toHaveText(TITLE.a);
  await expect.poll(() => unread(page, TITLE.a), { timeout: 15_000 }).toBe(0);
  await expect(row(page, TITLE.a)).not.toContainText("new");

  // The More actions menu of the PR has the same action with its key.
  await page.locator("#more-btn").click();
  const item = page.getByRole("menuitem", { name: /Mark unread/ });
  await expect(item).toContainText("u");
  await item.click();
  await expect(row(page, TITLE.a)).toContainText("1 new");

  // The key list names u.
  await row(page, TITLE.a).focus();
  await page.keyboard.press("?");
  await expect(page.getByText("Mark the pull request unread: its newest message shows as new again")).toBeVisible();
});

test("task drafts survive a reload, and Settings, Commands saves the task rules of a repository with inline problems", async ({ page }) => {
  test.setTimeout(300_000);
  await control("claude", { stream: "task" });
  await connect(page);
  await control("state", { task: true });
  expect((await api(page, "PUT", "/api/settings/jira", { baseUrl: JIRA_URL, token: E2E_JIRA_TOKEN })).status).toBe(200);
  const prs = (await api(page, "GET", "/api/prs")).json as { id: number; prId: number }[];
  const prA = prs.find((p) => p.prId === 1001)?.id as number;
  expect((await api(page, "PUT", `/api/prs/${prA}/clone`, { path: await makeClone(1001) })).status).toBe(200);
  await page.reload();

  // 1. The interview waits on questions. A typed note and a picked option come back after a reload.
  await buildTask(page, REPO);
  const form = page.locator("form#task-questions");
  await expect(form).toBeVisible({ timeout: 60_000 });
  const note = form.locator("textarea").first();
  await note.fill("Keep the old flag for one release.");
  const radios = form.locator("fieldset").first().getByRole("radio");
  const other = (await radios.nth(0).isChecked()) ? radios.nth(1) : radios.nth(0);
  await other.check();
  await page.reload();
  await expect(note).toHaveValue("Keep the old flag for one release.", { timeout: 30_000 });
  await expect(other).toBeChecked();
  // A successful send clears the stored answers.
  await page.locator("[data-task-stop]").getByRole("button", { name: "Send answers" }).click();
  await expect(form).toBeHidden({ timeout: 30_000 });
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => /^rl:task:\d+:q:/.test(k)))).toEqual([]);

  // 2. Settings, Commands: the task rules show the stored values and save as you type.
  await openApp(page, "/settings/commands");
  const box = page.locator(`[data-task-commands='${REPO}']`);
  await box.locator("summary").click();
  const rules = box.locator("[data-task-rules]");
  await expect(rules.getByLabel("Plan folder")).toHaveValue("specs/{key}/");
  // The empty save state takes no row of its own between the repository line and the first heading.
  const size = page.viewportSize();
  for (const width of [1920, 400]) {
    await page.setViewportSize({ width, height: 900 });
    const line = await box.locator("summary").first().boundingBox();
    const heading = await rules.getByText("Plan and pull request rules").boundingBox();
    expect((heading?.y ?? 99) - (line ? line.y + line.height : 0)).toBeLessThan(16);
  }
  if (size) await page.setViewportSize(size);
  await expect(rules.getByLabel("Line budget")).toHaveValue("400");
  await expect(rules.getByLabel("Approvals needed")).toHaveValue("1");
  await expect(rules.getByLabel("Open PRs at most")).toHaveValue("2");
  await expect(rules.getByLabel("Excluded files")).toHaveValue("");
  await rules.getByLabel("Plan folder").fill("docs/plans/{key}/");
  await rules.getByLabel("Line budget").fill("900");
  await rules.getByLabel("Approvals needed").fill("0");
  await rules.getByLabel("Open PRs at most").fill("4");
  await rules.getByLabel("Excluded files").fill("dist/**\n*.lock");
  await rules.getByLabel("Excluded files").blur();
  const stored = async () => (await api(page, "GET", `/api/repos/${REPO}/task-settings`)).json as Record<string, unknown>;
  await expect
    .poll(async () => {
      const s = await stored();
      return [s.specDir, s.lineBudget, s.approvals, s.maxOpen, s.excludeGlobs];
    })
    .toEqual(["docs/plans/{key}/", 900, 0, 4, ["dist/**", "*.lock"]]);

  // 3. A value out of bounds shows its problem at the field and stays unsaved. The other rules keep their stored values.
  await rules.getByLabel("Line budget").fill("0");
  await rules.getByLabel("Plan folder").fill("../out");
  await rules.getByLabel("Plan folder").blur();
  await expect(rules.locator("[data-task-rule='budget']")).toContainText("Enter a whole number from 1 to 100000.");
  await expect(rules.getByLabel("Line budget")).toHaveAttribute("aria-invalid", "true");
  await expect(rules.locator("[data-task-rule='specDir']")).toContainText("Use a relative folder with / separators.");
  await expect(box.getByText("A marked task rule is not saved. Fix it to save the rule.")).toBeVisible();
  await page.waitForTimeout(1_500);
  expect((await stored()).lineBudget).toBe(900);
  expect((await stored()).specDir).toBe("docs/plans/{key}/");
});
