// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/ps6-ps7-plan.md section 5 (PS7a-B, AC-B405): a red build of a task PR in the browser. A small task opens its PR,
// and the fake Bitbucket reports a failed build of the pushed head. "Let Claude fix the build" opens the paste dialog. The first run says
// that the build failed outside the code and changes no file, so the row offers "Go to the build". The second run fixes the code: the
// checks, the commit, and the own review run, and the row offers "Push to <branch>". Nothing pushes before that click. No URL outside
// the app. Runs against serve.ts only: the fake Bitbucket, the fake Jira, the fake CLI, and a local git remote.
import { test as base, expect, type Page } from "@playwright/test";
import type { FakeBuild } from "../support/fake-bitbucket";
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
  taskPrComments,
  taskRemote,
} from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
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
  testing: { commands: [{ name: "test", kind: "test", argv: ["bun", "test"] }], services: [], notes: "" },
  flag: null,
  questions: [],
  coverage: NO_COVERAGE,
};
const README_TEST = `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
test("the README title says that the app works", () => expect(readFileSync("README.md", "utf8")).toContain("works"));
`;
// The build page of the failed build. The link opens only in the browser, and the test never follows it.
const BUILD_URL = "https://ci.example.invalid/job/app/7/";
const MIRROR = "ERROR: cannot reach the package mirror";
const LOG = `> bun install\n${MIRROR}\nBuild failed.\n`;
// The first run: the cause is outside the code, and no file changes. The second run uses the fake default: cause code, a change.
// delayMs: the wait after each stream line, so the following row shows for a few seconds.
const INFRA = {
  delayMs: 1000,
  implement: {
    summary: "The package mirror did not answer.",
    done: true,
    tests: [],
    question: null,
    specChange: "",
    notes: [],
    coverage: NO_COVERAGE,
    ci: { cause: "infra", quote: MIRROR },
  },
};
const CLAUDE = {
  stream: "task",
  spec: SPEC,
  review: { summary: "A small change.", risks: [], questions: [], coverage: NO_COVERAGE, findings: [] },
  seq: {
    "implement:build": [
      {
        writes: [
          { path: "repo/tests/readme.test.ts", text: README_TEST },
          { path: "repo/README.md", text: "# Sample works\n" },
        ],
        ticks: { path: "*", ids: ["*"] },
      },
    ],
    "implement:ci": [INFRA, { writes: [{ path: "repo/README.md", text: "# Sample works and builds\n" }] }],
  },
} satisfies ClaudeScenario;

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

// Sets the build statuses of a commit. The next sync cycle reads them.
async function setBuilds(commit: string, builds: FakeBuild[]) {
  const res = await fetch(`${FAKE_URL}/__control/build`, {
    method: "POST",
    headers: { Authorization: `Bearer ${E2E_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ commit, builds }),
  });
  if (!res.ok) throw new Error(`control build: ${res.status}`);
}

const status = (page: Page) => page.locator("#task-status");
const primary = (page: Page) => page.locator("[data-primary]");
const more = async (page: Page, item: RegExp) => {
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: item }).click();
};
async function paste(page: Page) {
  const dialog = page.getByRole("dialog", { name: /^Let \S+ fix the build$/ });
  await expect(dialog).toContainText("app build");
  await dialog.getByLabel("End of the build log").fill(LOG);
  await dialog.getByRole("button", { name: /^Send to \S+$/ }).click();
  await expect(dialog).toBeHidden();
}

test("a red build of a task PR: paste the log, a cause outside the code changes nothing, a code fix waits for Push", async ({ page }) => {
  test.setTimeout(600_000);
  await control("claude", CLAUDE);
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

  // 1. Build the small task and open its PR.
  await buildTask(page, "PROJ1/sample-repo-2");
  await expect(status(page)).toHaveText(/^\S+ has 2 questions before it writes the plan\.$/, { timeout: 60_000 });
  await page.getByRole("form", { name: "Questions" }).getByRole("button", { name: "Send answers" }).click();
  await expect(status(page)).toHaveText("The plan is ready: small, 1 PR, about 5 changed lines.", { timeout: 60_000 });
  // The fake remote has a branch "feature", so the task branch takes the prefix "task/" (the reset removes those branches).
  await page.locator("label", { has: page.getByRole("radio", { name: "Other…", exact: true }) }).click();
  await page.getByLabel("Prefix", { exact: true }).fill("task/");
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();
  await expect(status(page)).toHaveText(/^Your change is ready(: [^.]+)?\.$/, { timeout: 180_000 });
  await primary(page).click();
  const open = page.getByRole("dialog");
  await open.getByRole("button", { name: "Push and open PR" }).click();
  await expect(open).toBeHidden();
  await expect(status(page)).toHaveText("Waiting for the review of your PR. Nothing to do.");
  const branch = Object.keys((await taskRemote()).heads).find((b) => b.startsWith("task/ABC-42-")) as string;
  const pushed = (await taskRemote()).heads[branch] as string;
  expect(pushed).toBeTruthy();

  // 2. The build of the pushed head fails. The row offers "Let Claude fix the build" first, and "Go to the build" in More.
  // A created PR of the fake reports a zero source head. With an empty thread list, the task PR reports its real heads from now on.
  await taskPrComments([]);
  await setBuilds(pushed, [{ key: "app", state: "FAILED", name: "app build", url: BUILD_URL }]);
  await control("state", {});
  await expect(status(page)).toHaveText("The build of your PR failed: app build.", { timeout: 60_000 });
  await expect(page.locator("#rows [aria-current]")).toContainText("Needs you: the PR build failed");
  await expect(primary(page)).toHaveCount(1);
  await expect(primary(page)).toHaveText(/^Let \S+ fix the build$/);

  // 3. The paste dialog: an empty log gets its sentence, and Cancel sends nothing.
  await primary(page).click();
  const dialog = page.getByRole("dialog", { name: /^Let \S+ fix the build$/ });
  await dialog.getByRole("button", { name: /^Send to \S+$/ }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Paste the end of the build log.");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(status(page)).toHaveText("The build of your PR failed: app build.");

  // 4. The first run: Claude reads the log and says that the cause is outside the code. No file changes, so no commit.
  await primary(page).click();
  await paste(page);
  await expect(status(page)).toHaveText(/^\S+ fixes the build of part 1\.$/, { timeout: 60_000 });
  await expect(status(page)).toHaveText(new RegExp(`^\\S+ says the build failed outside the code: ${MIRROR}\\.$`), { timeout: 120_000 });
  // "Go to the build" is a link to the build page in a new tab. The test does not follow it.
  const go = page.getByRole("link", { name: /^Go to the build/ });
  await expect(go).toHaveAttribute("href", BUILD_URL.replace(/\/$/, ""));
  await expect(go).toHaveAttribute("target", "_blank");
  await page.getByRole("tab", { name: "Log" }).click();
  const row = page.locator("[data-send]").first();
  await expect(row).toContainText("Red build");
  await expect(row).toContainText(`Cause: outside the code.`);
  await expect(row.locator("[data-ci-found='true']")).toContainText(MIRROR);
  expect((await taskRemote()).heads[branch]).toBe(pushed);

  // 5. The second paste: Claude fixes the code. The checks, the commit, and the own review run. Nothing pushes by itself.
  await more(page, /^Let \S+ fix the build$/);
  await paste(page);
  await expect(status(page)).toHaveText("Your change has new commits that are not on the server yet.", { timeout: 180_000 });
  await expect(primary(page)).toHaveText(`Push to ${branch}`);
  await expect(row).toContainText("Cause: the code.");
  expect((await taskRemote()).heads[branch]).toBe(pushed);

  // 6. Push to <branch> pushes the fix. After the sync reads the new PR head, it has no build yet.
  await primary(page).click();
  await expect.poll(async () => (await taskRemote()).heads[branch], { timeout: 60_000 }).not.toBe(pushed);
  await control("state", {});
  await expect(status(page)).toHaveText("Waiting for the review of your PR. Nothing to do.", { timeout: 60_000 });
  await expect(page.getByRole("alert")).toHaveCount(0);
});
