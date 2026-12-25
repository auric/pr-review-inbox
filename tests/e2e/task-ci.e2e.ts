// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/jenkins-logs.md section 2 (AC-JL9, AC-JL11 to AC-JL13): the red builds of a task PR in the browser. A small task
// opens its PR, and the fake Bitbucket reports two failed builds of the pushed head. The user picks the QA build and pastes its log. The
// look says that something else broke it, and the finding stays after a reload. "Fix it anyway" changes the code, and the push waits for
// its click. Then one build of the new head fails, the dialog shows no list, and the look finds the cause in the PR. The fix waits for its
// click, and so does the push. The second test has a CI server in Settings (JL-3, AC-JL14 to AC-JL17): the click reads the log. No URL outside
// the app. Runs against serve.ts only: the fake Bitbucket, the fake Jira, the fake Jenkins, the fake CLI, and a local git remote.
import { test as base, expect, type Page } from "@playwright/test";
import type { FakeBuild } from "../support/fake-bitbucket";
import type { FakeJenkinsOptions } from "../support/fake-jenkins";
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
const QA_URL = "https://ci.example.invalid/job/qa/12/";
const MIRROR = "ERROR: cannot reach the package mirror";
const TITLE = "ERROR: the title has an unknown word";
const LOG = `> bun install\n${MIRROR}\n${TITLE}\nBuild failed.\n`;
// The answer of a look. delayMs: the wait after each stream line, so the working row shows for a few seconds.
const look = (caused: "other" | "change", why: string, line: string) => ({
  delayMs: 1000,
  implement: {
    summary: why,
    done: true,
    tests: [],
    question: null,
    specChange: "",
    notes: [],
    coverage: NO_COVERAGE,
    ci: { caused, why, lines: [line] },
  },
});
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
    "implement:look": [
      look("other", "The package mirror did not answer.", MIRROR),
      look("change", "The new title has a word that the build does not know.", TITLE),
    ],
    "implement:ci": [
      { writes: [{ path: "repo/README.md", text: "# Sample works and builds\n" }] },
      { writes: [{ path: "repo/README.md", text: "# Sample works again\n" }] },
    ],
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

// Changes the log answers of the fake Jenkins. leaks: the files of the data folder that hold its token. requests: since the reset.
type Jenkins = { baseUrl: string; user: string; token: string; job: string; requests: string[]; leaks: string[] };
async function jenkins(change: FakeJenkinsOptions = {}): Promise<Jenkins> {
  const res = await fetch(`${FAKE_URL}/__control/jenkins`, {
    method: "POST",
    headers: { Authorization: `Bearer ${E2E_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(change),
  });
  if (!res.ok) throw new Error(`control jenkins: ${res.status}`);
  return (await res.json()) as Jenkins;
}

const status = (page: Page) => page.locator("#task-status");
const primary = (page: Page) => page.locator("[data-primary]");
const more = async (page: Page, item: RegExp) => {
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: item }).click();
};
const causeDialog = (page: Page) => page.getByRole("dialog", { name: /^Let \S+ find the cause$/ });
const sendLog = (page: Page) => causeDialog(page).getByRole("button", { name: /^Send to \S+$/ });

// Builds the small task and opens its PR. Gives the task branch and its pushed head.
async function openTaskPr(page: Page): Promise<{ branch: string; pushed: string }> {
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
  // A created PR of the fake reports a zero source head. With an empty thread list, the task PR reports its real heads from now on.
  await taskPrComments([]);
  return { branch, pushed };
}

test("the red builds of a task PR: pick one, see its cause first, and each fix and each push wait for a click", async ({ page }) => {
  test.setTimeout(600_000);
  // 1. Build the small task and open its PR.
  const { branch, pushed } = await openTaskPr(page);

  // 2. Two builds of the pushed head fail. The status names both.
  const app = (state: string) => ({ key: "app", state, name: "app build", url: BUILD_URL });
  const qa = { key: "qa", state: "FAILED", name: "QA tests", url: QA_URL };
  await setBuilds(pushed, [app("FAILED"), qa]);
  await control("state", {});
  const both = "2 builds of your PR failed: app build, QA tests.";
  await expect(status(page)).toHaveText(both, { timeout: 60_000 });
  await expect(page.locator("#rows [aria-current]")).toContainText("Needs you: the PR build failed");
  await expect(primary(page)).toHaveCount(1);
  await expect(primary(page)).toHaveText(/^Let \S+ find the cause$/);

  // 3. The dialog: a build and a log are necessary, and Cancel sends nothing. The focus goes back to the button.
  await primary(page).click();
  const dialog = causeDialog(page);
  await sendLog(page).click();
  await expect(dialog.getByRole("alert")).toHaveText("Pick a failed build.");
  const picker = dialog.getByRole("group", { name: "Failed build" });
  await expect(picker.getByRole("radio")).toHaveCount(2);
  await picker.getByRole("radio", { name: "app build" }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(picker.getByRole("radio", { name: "QA tests" })).toBeChecked();
  await sendLog(page).click();
  await expect(dialog.getByRole("alert")).toHaveText("Paste the end of the build log.");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(primary(page)).toBeFocused();
  await expect(status(page)).toHaveText(both);

  // 4. The look at the QA build: something else broke it. No file changes, so no commit. The finding stays after a reload.
  await page.keyboard.press("Enter");
  await picker.getByRole("radio", { name: "QA tests" }).check();
  await dialog.getByLabel("End of the build log").fill(LOG);
  await sendLog(page).click();
  await expect(dialog).toBeHidden();
  await expect(status(page)).toHaveText(/^\S+ looks for the cause of the red build QA tests\.$/, { timeout: 60_000 });
  const nothing = "Nothing to fix here. Something else broke QA tests: The package mirror did not answer.";
  await expect(status(page)).toHaveText(nothing, { timeout: 120_000 });
  await page.reload();
  await expect(status(page)).toHaveText(nothing);
  await expect(page.getByRole("group", { name: "Lines of the log of QA tests" })).toHaveText(MIRROR);
  // "Go to the build" is a link to the build page in a new tab. The test does not follow it.
  await expect(primary(page)).toHaveText(/^Go to the build/);
  await expect(primary(page)).toHaveAttribute("href", QA_URL.replace(/\/$/, ""));
  await expect(primary(page)).toHaveAttribute("target", "_blank");
  await page.getByRole("tab", { name: "Log" }).click();
  const row = page.locator("[data-task-item]").first();
  await expect(row).toContainText("Cause of a red build");
  await expect(row.locator("code").filter({ hasText: MIRROR })).toBeVisible();
  expect((await taskRemote()).heads[branch]).toBe(pushed);

  // 5. The other failed build has its own row. It is green on the server by the time of Send, and the dialog says so.
  const other = page.getByRole("region", { name: "Other failed builds" }).getByRole("listitem");
  await expect(other).toHaveCount(1);
  await expect(other).toContainText("app build failed.");
  await other.getByRole("button", { name: /find the cause/ }).click();
  await expect(dialog).toContainText("app build");
  await expect(dialog.getByRole("radio")).toHaveCount(0);
  await dialog.getByLabel("End of the build log").fill(LOG);
  await setBuilds(pushed, [app("SUCCESSFUL"), qa]);
  await sendLog(page).click();
  await expect(dialog.getByRole("alert")).toHaveText("app build is green now. There is nothing to fix.");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("region", { name: "Other failed builds" })).toHaveCount(0, { timeout: 60_000 });
  await expect(status(page)).toHaveText(nothing);

  // 6. The fix that the user still wants. The checks, the commit, and the own review run. Nothing pushes by itself.
  await more(page, /^Fix it anyway$/);
  const waits = "Your change has new commits that are not on the server yet.";
  await expect(status(page)).toHaveText(waits, { timeout: 180_000 });
  await expect(primary(page)).toHaveText(`Push to ${branch}`);
  await expect(page.locator("[data-send]").first()).toContainText("Red build");
  expect((await taskRemote()).heads[branch]).toBe(pushed);

  // 7. Push to <branch> pushes the fix. After the sync reads the new PR head, it has no build yet.
  await primary(page).click();
  await expect.poll(async () => (await taskRemote()).heads[branch], { timeout: 60_000 }).not.toBe(pushed);
  await control("state", {});
  await expect(status(page)).toHaveText("Waiting for the review of your PR. Nothing to do.", { timeout: 60_000 });

  // 8. One build of the new head fails, so the dialog has no list. The cause is in the PR, and no file changes before the click.
  const second = (await taskRemote()).heads[branch] as string;
  await setBuilds(second, [app("FAILED")]);
  await control("state", {});
  await expect(status(page)).toHaveText("The build of your PR failed: app build.", { timeout: 60_000 });
  await primary(page).click();
  await expect(dialog).toContainText("the failed build “app build”");
  await expect(dialog.getByRole("radio")).toHaveCount(0);
  await dialog.getByLabel("End of the build log").fill(LOG);
  await sendLog(page).click();
  await expect(status(page)).toHaveText("This PR broke app build: The new title has a word that the build does not know.", {
    timeout: 120_000,
  });
  await expect(page.getByRole("group", { name: "Lines of the log of app build" })).toHaveText(TITLE);
  await expect(primary(page)).toHaveText(/^Let \S+ fix it$/);
  await expect(primary(page)).toBeFocused();

  // 9. The fix after the click. The push waits for its own click.
  await primary(page).click();
  await expect(status(page)).toHaveText(waits, { timeout: 180_000 });
  await expect(primary(page)).toHaveText(`Push to ${branch}`);
  expect((await taskRemote()).heads[branch]).toBe(second);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("with a CI server in Settings, one click reads the log of that build and starts the look; a failed read asks for the paste", async ({
  page,
}) => {
  test.setTimeout(600_000);
  const { pushed } = await openTaskPr(page);
  const ci = await jenkins();
  const saved = await api(page, "PUT", "/api/settings/jenkins", { baseUrl: ci.baseUrl, user: ci.user, token: ci.token });
  expect(saved.status).toBe(200);
  const build = (key: string, name: string, n: number) => ({ key, state: "FAILED", name, url: `${ci.job}${n}/` });
  await setBuilds(pushed, [build("app", "app build", 7), build("qa", "QA tests", 12)]);
  await control("state", {});
  const both = "2 builds of your PR failed: app build, QA tests.";
  await expect(status(page)).toHaveText(both, { timeout: 60_000 });
  await page.reload();
  await expect(status(page)).toHaveText(both);
  // The sync and the opened page read no log. Only Save checked the login.
  const path = new URL(ci.job).pathname;
  const reads = async () => (await jenkins()).requests.filter((r) => r.includes("/logText/"));
  const read = (n: number) => `GET ${path}${n}/logText/progressiveText?start=0`;
  expect((await jenkins()).requests).toEqual(["GET /jenkins/whoAmI/api/json"]);

  // 1. Several failed builds: a pick, then one click. Cancel ends the read and starts nothing.
  await primary(page).click();
  const dialog = causeDialog(page);
  const readLog = dialog.getByRole("button", { name: "Read the log" });
  await expect(readLog).toBeEnabled();
  await expect(dialog.getByLabel("End of the build log")).toHaveCount(0);
  await readLog.click();
  await expect(dialog.getByRole("alert")).toHaveText("Pick a failed build.");
  expect(await reads()).toEqual([]);
  await jenkins({ logDelayMs: 3000 });
  await dialog.getByRole("radio", { name: "app build" }).check();
  await readLog.click();
  await expect(dialog.getByRole("status")).toHaveText("Reading the log of app build…");
  await expect.poll(reads).toEqual([read(7)]);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(primary(page)).toBeFocused();
  await expect(status(page)).toHaveText(both);

  // 2. Jenkins refuses the log. The dialog says why and takes the paste. Another pick reads again.
  await jenkins({ logDelayMs: 0, logStatus: 403 });
  await primary(page).click();
  await dialog.getByRole("radio", { name: "app build" }).check();
  await readLog.click();
  const refusal =
    /^Jenkins accepted the login, but user \S+ may not read the log at \S+\. Ask a Jenkins admin for Overall\/Read and Job\/Read\.$/;
  await expect(dialog.getByRole("alert")).toHaveText(refusal);
  await expect(dialog.getByLabel("End of the build log")).toBeFocused();
  await dialog.getByRole("radio", { name: "QA tests" }).check();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog.getByLabel("End of the build log")).toHaveCount(0);
  await dialog.getByRole("radio", { name: "app build" }).check();
  await readLog.click();
  await dialog.getByLabel("End of the build log").fill(LOG);
  await sendLog(page).click();
  await expect(dialog).toBeHidden();
  const nothing = "Nothing to fix here. Something else broke app build: The package mirror did not answer.";
  await expect(status(page)).toHaveText(nothing, { timeout: 120_000 });
  expect(await reads()).toEqual([read(7), read(7), read(7)]);

  // 3. One build: one click to the finding. Jenkins has the log, with the token of the app in it.
  await jenkins({ logStatus: 0, log: `password ${ci.token}\n${LOG}` });
  await page
    .getByRole("region", { name: "Other failed builds" })
    .getByRole("button", { name: /find the cause/ })
    .click();
  await expect(status(page)).toHaveText(/^\S+ looks for the cause of the red build QA tests\.$/, { timeout: 60_000 });
  await expect(dialog).toBeHidden();
  await expect(status(page)).toHaveText("This PR broke QA tests: The new title has a word that the build does not know.", {
    timeout: 120_000,
  });
  await expect(page.getByRole("group", { name: "Lines of the log of QA tests" })).toHaveText(TITLE);
  const end = await jenkins();
  expect(end.requests.slice(1)).toEqual([read(7), read(7), read(7), read(12)]);
  expect(end.leaks).toEqual([]);
  // Nothing starts by itself after the finding.
  await expect(primary(page)).toHaveText(/^Let \S+ fix it$/);
  await expect(page.getByRole("alert")).toHaveCount(0);
});
