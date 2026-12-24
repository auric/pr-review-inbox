// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md sections 6.12 (Inbox) and 6.13 (WP-B10): the task notifications in the browser. needs_you for tests that
// stay red and for the restart, claimed by one of two tabs, part_ready, no note while a step runs, and the meta line of the task PR row in My
// PRs. tests/tasks/notify.test.ts covers spec_approved, and tests/e2e/task-spec-pr.e2e.ts covers the spec PR. Runs against serve.ts only:
// the fake Bitbucket, the fake Jira, the fake CLI, and a local git remote.
import { test as base, expect, type Page } from "@playwright/test";
import {
  APP_PORT,
  buildTask,
  type ClaudeScenario,
  control,
  E2E_JIRA_TOKEN,
  E2E_TOKEN,
  FAKE_URL,
  JIRA_URL,
  makeClone,
  openApp,
} from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
const REPO = "PROJ1/sample-repo-2";
const NO_COVERAGE = { read: [], skipped: [], unavailable: [], notChecked: [] };
const SPEC = {
  title: "Name the app state in the README",
  size: "small",
  estimate: { parts: 1, lines: 5, files: 2, modules: ["docs"], db: false, api: false, unknowns: [] },
  map: [{ path: "README.md", line: 1, symbol: "", kind: "change", what: "The title line." }],
  change: "Add the word works to the title line of the README.",
  design: null,
  spec: null,
  parts: [
    {
      n: 1,
      kind: "part",
      title: "README title",
      goal: "The README title says that the app works.",
      lines: 5,
      acceptance: [{ id: "A1", text: "The README title contains works." }],
      tests: [{ test: "tests/readme.test.ts", proves: ["A1"] }],
      tasks: [
        {
          id: "T1",
          title: "Change the README title",
          files: ["README.md"],
          run: ["tests/readme.test.ts"],
          done: "The README test passes.",
        },
      ],
    },
  ],
  // The repository has no test before the task, so the check before the change passes and the red check is new.
  testing: { commands: [{ name: "test", kind: "test", argv: ["bun", "test", "--pass-with-no-tests"] }], services: [], notes: "" },
  flag: null,
  questions: [],
  coverage: NO_COVERAGE,
};
const README_TEST = `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
test("the README title says that the app works", () => expect(readFileSync("README.md", "utf8")).toContain("works"));
`;
const TEST_FILE = { path: "repo/tests/readme.test.ts", text: README_TEST };
const README = { path: "repo/README.md", text: "# Sample works\n" };
const claude = (seq: ClaudeScenario["seq"]): ClaudeScenario => ({
  stream: "task",
  interview: { done: true, summary: "The plan is clear.", questions: [], unknowns: [], coverage: NO_COVERAGE },
  spec: SPEC,
  review: { summary: "A small change.", risks: [], questions: [], coverage: NO_COVERAGE, findings: [] },
  seq,
});

type Note = { title: string; body?: string; tag?: string };
type Win = { __notes: Note[] };

const test = base.extend<{ seen: { urls: string[]; logs: string[] } }>({
  seen: [
    async ({ context }, use) => {
      // Headless Chromium denies notifications. A recorder replaces the Notification API in each tab.
      await context.grantPermissions(["notifications"]);
      await context.addInitScript(() => {
        const w = window as unknown as Win;
        w.__notes = [];
        class Recorder {
          static permission = "granted";
          static requestPermission = async () => "granted";
          onclick: (() => void) | null = null;
          constructor(title: string, opts: NotificationOptions = {}) {
            w.__notes.push({ title, body: opts.body, tag: opts.tag });
          }
          close() {}
        }
        Object.defineProperty(window, "Notification", { value: Recorder, configurable: true, writable: true });
      });
      const seen = { urls: [] as string[], logs: [] as string[] };
      context.on("request", (r) => seen.urls.push(r.url()));
      context.on("console", (m) => seen.logs.push(m.text()));
      context.on("weberror", (e) => seen.logs.push(e.error().message));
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

const notes = (page: Page) => page.evaluate(() => [...(window as unknown as Win).__notes]);
// The bodies of the notes of all tabs.
const bodies = async (pages: Page[]) => (await Promise.all(pages.map(notes))).flat().map((n) => n.body);
const status = (page: Page) => page.locator("#task-status");
const primary = (page: Page) => page.locator("[data-primary]");
const nav = (page: Page, view: string) => page.locator("nav[aria-label='Views']").getByRole("button", { name: view, exact: false }).first();

// The setup that the user does once, then the task with its plan approved. The page shows the Task view after it.
async function startTask(page: Page): Promise<void> {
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
  const settings = {
    specDir: "specs/{key}/",
    lineBudget: 400,
    maxOpen: 2,
    approvals: 1,
    commands: [],
    testGlobs: null,
    excludeGlobs: null,
    isolateHome: true,
  };
  expect((await api(page, "PUT", `/api/repos/${REPO}/task-settings`, settings)).status).toBe(200);
  const baseUrl = ((await api(page, "GET", "/api/settings")).json as { baseUrl: string }).baseUrl;
  expect((await api(page, "PUT", "/api/settings", { baseUrl, notifications: true })).status).toBe(200);
  await page.reload();
  await buildTask(page, REPO);
  await expect(primary(page)).toHaveText("Approve the plan", { timeout: 90_000 });
  // The local remote has a branch "feature", so the task branch takes the prefix "task/".
  await page.locator("label", { has: page.getByRole("radio", { name: "Other…", exact: true }) }).click();
  await page.getByLabel("Prefix", { exact: true }).fill("task/");
}

test("tests that stay red give one needs_you note, claimed by one of two tabs; the running steps give none", async ({ page, context }) => {
  test.setTimeout(720_000);
  // The build writes a test that fails. Each fix changes the README, but the test stays red.
  await control(
    "claude",
    claude({
      "implement:build": [{ writes: [TEST_FILE], ticks: { path: "*", ids: ["*"] } }],
      "implement:fix": ["a", "b", "c", "d"].map((x) => ({ writes: [{ path: "repo/README.md", text: `# Sample ${x}\n` }] })),
    }),
  );
  await startTask(page);
  const other = await context.newPage();
  await openApp(other);
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();

  await expect(status(page)).toHaveText(/stay red/, { timeout: 420_000 });
  const tabs = [page, other];
  await expect.poll(async () => (await bodies(tabs)).filter((b) => b === "Needs you: tests stay red").length, { timeout: 30_000 }).toBe(1);
  // One tab claims each event. Only waits give notes: no note for the plan run, the build, the fixes, or the checks.
  const all = await bodies(tabs);
  expect(new Set(all).size).toBe(all.length);
  expect(all.every((b) => b?.startsWith("Needs you: "))).toBe(true);
  // The note arrived in one tab only.
  const per = await Promise.all(tabs.map(async (t) => (await notes(t)).filter((n) => n.body === "Needs you: tests stay red").length));
  expect(per.toSorted()).toEqual([0, 1]);
});

test("a restart during the build gives one needs_you note and none while the build runs", async ({ page }) => {
  test.setTimeout(720_000);
  // The build run hangs until the restart.
  await control("claude", claude({ "implement:build": [{ hang: true }] }));
  await startTask(page);
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();
  await expect(status(page)).toHaveText(/^Claude builds your change/, { timeout: 120_000 });
  // A running step gives no note.
  await page.waitForTimeout(3_000);
  expect((await bodies([page])).filter((b) => !b?.startsWith("Needs you: approve"))).toEqual([]);

  await control("restart");
  await openApp(page, new URL(page.url()).pathname);
  await expect.poll(() => bodies([page]), { timeout: 60_000 }).toContain("Needs you: the app restarted");
  expect((await bodies([page])).filter((b) => b === "Needs you: the app restarted")).toHaveLength(1);
  await expect(primary(page)).toHaveText("Continue", { timeout: 30_000 });
});

test("a ready part gives its own note; the task PR row in My PRs shows the task status", async ({ page }) => {
  test.setTimeout(720_000);
  await control("claude", claude({ "implement:build": [{ writes: [TEST_FILE, README], ticks: { path: "*", ids: ["*"] } }] }));
  await startTask(page);
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();
  await expect(status(page)).toHaveText(/^Your change is ready(: [^.]+)?\.$/, { timeout: 300_000 });
  await expect.poll(() => bodies([page]), { timeout: 30_000 }).toContain("Part 1 of 1 is ready for its PR.");
  // Only waits and the ready part give notes.
  expect((await bodies([page])).filter((b) => !b?.startsWith("Needs you: approve") && !b?.startsWith("Part 1 of 1"))).toEqual([]);
  await primary(page).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Push and open PR" }).click();
  await expect(dialog).toBeHidden();
  await expect(status(page)).toHaveText("Waiting for the review of your PR. Nothing to do.", { timeout: 60_000 });

  // AC-UX9: the task PR row in My PRs has the meta line of the task.
  await nav(page, "My PRs").click();
  await expect(page.locator("[data-task-line]")).toHaveText("Waiting for review · Task ABC-42, part 1 of 1", { timeout: 60_000 });
});
