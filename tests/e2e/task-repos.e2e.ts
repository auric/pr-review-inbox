// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md sections 6.12, 6.16.5, and 6.16.8 (WP-MR3; AC-B33, AC-B38, AC-B39, AC-B41, AC-B44 in the UI): a task of
// PROJ1/app, which holds the submodule PROJ1/lib on the fake Bitbucket and a submodule of another server. The plan lists the repositories
// with their access, a base picker each, and a proposal with Add and Skip. The build changes both repositories. "Push and open 2 PRs"
// pushes and creates the lib PR first. A refused create shows "Try again" on its row only, and the retry opens only that PR. The merged
// lib PR offers "Point PROJ1/app at the merged commit". Runs against serve.ts only: the fake Bitbucket, the fake Jira, the fake CLI, and
// temp git remotes.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as base, expect, type Page } from "@playwright/test";
import { APP_PORT, control, E2E_JIRA_TOKEN, E2E_TOKEN, FAKE_URL, JIRA_ISSUE, JIRA_URL, openApp, openFolder, taskRepos } from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
const NO_COVERAGE = { read: [], skipped: [], unavailable: [], notChecked: [] };
// fixtures/jira/issue.json: the summary of ABC-42 is the task title, and the first branch prefix of Settings > Tasks is feature/.
const BRANCH = "feature/ABC-42-flush-the-cache-before-the-write-lock";
const LIB = "PROJ1/lib";
const MAIN = "PROJ1/app";
const PROPOSED = "PROJ1/sample-repo-2";

const SPEC = {
  title: "Set the lib value",
  size: "small",
  estimate: { parts: 1, lines: 6, files: 2, modules: ["lib"], db: false, api: false, unknowns: [] },
  map: [{ path: "lib/lib.c", line: 1, symbol: "lib", kind: "change", what: "The lib value." }],
  change: "Set the lib value to 2.",
  design: null,
  spec: null,
  parts: [
    {
      n: 1,
      kind: "part",
      title: "Lib value",
      goal: "lib.c sets the value 2.",
      lines: 6,
      acceptance: [{ id: "A1", text: "lib.c sets the value 2." }],
      tests: [{ test: "tests/lib.test.ts", proves: ["A1"] }],
      tasks: [{ id: "T1", title: "Set the lib value", files: ["lib/lib.c"], run: ["tests/lib.test.ts"], done: "The lib test passes." }],
    },
  ],
  testing: { commands: [{ name: "test", kind: "test", argv: ["bun", "test"] }], services: [], notes: "" },
  flag: null,
  questions: [],
  coverage: NO_COVERAGE,
  repos: [{ project: "PROJ1", repo: "sample-repo-2", reason: "The client of the app lives there." }],
};
const LIB_TEST = `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
test("lib sets the value 2", () => expect(readFileSync("lib/lib.c", "utf8")).toContain("lib = 2"));
`;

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

const status = (page: Page) => page.locator("#task-status");
const primary = (page: Page) => page.locator("[data-primary]");
const createOf = (repo: "app" | "lib") => `POST /rest/api/1.0/projects/PROJ1/repos/${repo}/pull-requests`;

test("several repositories: the plan with access and a proposal, two PR rows, a refused create, Try again, and the pointer", async ({
  page,
}) => {
  test.setTimeout(420_000);
  await control("claude", {
    stream: "task",
    spec: SPEC,
    review: { summary: "A small change.", risks: [], questions: [], coverage: NO_COVERAGE, findings: [] },
    seq: {
      "implement:build": [
        {
          writes: [
            { path: "repo/tests/lib.test.ts", text: LIB_TEST },
            { path: "repo/lib/lib.c", text: "int lib = 2;\n" },
          ],
          ticks: { path: "*", ids: ["*"] },
        },
      ],
    },
  });
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  // Setup that the user does once: Jira, and the clone of PROJ1/app with the git identity of the commits.
  expect((await api(page, "PUT", "/api/settings/jira", { baseUrl: JIRA_URL, token: E2E_JIRA_TOKEN })).status).toBe(200);
  await taskRepos({ clone: true });
  const created = await api(page, "POST", "/api/tasks", { project: "PROJ1", repo: "app", key: JIRA_ISSUE });
  expect(created.status).toBe(201);
  await openApp(page, `/tasks/${(created.json as { id: number }).id}`);
  await expect(status(page)).toHaveText(/^\S+ has 2 questions before it writes the plan\.$/, { timeout: 60_000 });
  await page.locator("[data-task-stop]").getByRole("button", { name: "Send answers" }).click();

  // 1. AC-B33, AC-B44: the plan lists each repository with its access and the reason of the one that the task cannot change. Each one
  // that the task changes has its own base picker. The proposal of the spec run shows with Add and Skip.
  await expect(status(page)).toHaveText("The plan is ready: small, 1 PR per changed repository, about 6 changed lines.", {
    timeout: 60_000,
  });
  const list = page.getByRole("list", { name: "Repositories of the task" }).getByRole("listitem");
  await expect(list).toHaveCount(3);
  await expect(list.nth(0)).toContainText(`${MAIN}Main repositoryCan change`);
  await expect(list.nth(1)).toContainText(`${LIB}Submodule at libCan change`);
  await expect(list.nth(2)).toContainText("vendorSubmodule at vendorNot available");
  await expect(list.nth(2)).toContainText("It comes from another server.");
  await expect(page.getByRole("combobox", { name: `Base branch of ${MAIN}` })).toHaveValue("main");
  await expect(page.getByRole("combobox", { name: `Base branch of ${LIB}` })).toHaveValue("main");
  await expect(page.getByRole("combobox", { name: "Base branch" })).toHaveCount(2);
  const proposal = page.getByRole("region", { name: new RegExp(`proposes another repository: ${PROPOSED}`) });
  await expect(proposal).toContainText("The client of the app lives there.");
  await expect(proposal.getByRole("button", { name: `Add ${PROPOSED}` })).toBeVisible();
  // Skip keeps the plan, and the proposal goes.
  await proposal.getByRole("button", { name: `Skip ${PROPOSED}` }).click();
  await expect(proposal).toHaveCount(0);
  await expect(status(page)).toHaveText("The plan is ready: small, 1 PR per changed repository, about 6 changed lines.");
  const sent = page.waitForRequest((r) => r.method() === "POST" && /\/api\/tasks\/\d+\/plan$/.test(r.url()));
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();
  const bases = ((await sent).postDataJSON() as { bases?: { branch: string }[] }).bases;
  expect(bases?.map((b) => b.branch)).toEqual(["main", "main"]);

  // 2. The build changes both repositories. Nothing goes out before the click.
  await expect(status(page)).toHaveText(/^Your change in 2 repositories is ready(: [^.]+)?\.$/, { timeout: 180_000 });
  await expect(primary(page)).toHaveText("Push and open 2 PRs…");
  const before = await taskRepos();
  expect([Object.keys(before.heads.app), Object.keys(before.heads.lib), before.creates]).toEqual([["main"], ["main"], []]);
  // The Diff tab groups the files per repository: the gitlink row of app points at the lib group, which holds the lines of lib.c.
  await page.getByRole("tab", { name: "Diff" }).click();
  const panel = page.getByRole("tabpanel");
  await expect(panel.getByRole("heading", { level: 3 })).toHaveText([MAIN, `${LIB} submodule at lib`]);
  const libFiles = panel.getByRole("list", { name: `Changed files in ${LIB}` });
  await expect(libFiles.getByText("lib.c", { exact: true })).toBeVisible();
  const mainFiles = panel.getByRole("list", { name: `Changed files in ${MAIN}` });
  await mainFiles.getByRole("button", { name: "See the changes in lib" }).click();
  await expect(panel.getByRole("heading", { name: `${LIB} submodule at lib` })).toBeFocused();
  await libFiles.getByText("lib.c", { exact: true }).click();
  await expect(libFiles.getByText("int lib = 2;")).toBeVisible();

  // The folders on disk: a closed fold with a row per repository, and none for the submodule without access.
  const folds = page.locator("[data-task-folders]");
  await expect(folds.getByRole("listitem")).toHaveCount(0);
  await folds.getByText("Folders on this computer").focus();
  await page.keyboard.press("Enter");
  const folders = folds.getByRole("listitem");
  await expect(folders).toHaveCount(2);
  await expect(folders.nth(0)).toContainText(`${MAIN}Can changeBranch ${BRANCH}`);
  await expect(folders.nth(1)).toContainText(`${LIB}Can changeBranch ${BRANCH}`);
  const libPath = await folders.nth(1).locator("code").last().textContent();
  // No file manager: the reason shows at the button.
  await folders
    .nth(1)
    .getByRole("button", { name: `Open folder of ${LIB}` })
    .click();
  await expect(folders.nth(1).getByRole("alert")).toHaveText("No file manager opened the folder. Copy the path.");
  await expect(folders.nth(0).getByRole("alert")).toHaveCount(0);
  await openFolder({ opens: true });
  await folders
    .nth(1)
    .getByRole("button", { name: `Open folder of ${LIB}` })
    .click();
  await expect(folders.nth(1).getByRole("status")).toHaveText("Opened the folder.");
  await expect(folders.nth(1).getByRole("alert")).toHaveCount(0);
  expect(await openFolder()).toEqual([libPath, libPath]);
  // A long path wraps in a narrow window.
  const size = page.viewportSize() ?? { width: 1280, height: 720 };
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await folds.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize(size);
  await folds.getByText("Folders on this computer").click();

  // The old copies: the size, and the delete after a confirm. Cancel deletes nothing.
  const patches = join(libPath as string, "..", "..", "..", "patches");
  mkdirSync(patches, { recursive: true });
  writeFileSync(join(patches, "1.patch"), "12345");
  await page.reload();
  await folds.getByText("Folders on this computer").click();
  const copies = folds.getByRole("region", { name: "Old copies" });
  await expect(copies).toContainText("1 file, 5");
  await copies.getByRole("button", { name: "Delete old copies…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(existsSync(patches)).toBe(true);
  await copies.getByRole("button", { name: "Delete old copies…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete old copies" }).click();
  await expect(copies).toHaveCount(0);
  expect(existsSync(patches)).toBe(false);
  await folds.getByText("Folders on this computer").click();

  // 3. AC-B38, AC-B39: one dialog with a row per repository, the submodule first. The create of lib is refused once: its row says why
  // and has its own Try again; the PR of app opens.
  await taskRepos({ refuse: true });
  await primary(page).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading")).toHaveText(`Push ${BRANCH} and open 2 PRs?`);
  const row = (name: string) => dialog.locator(`[data-pr-row="${name}"]`);
  await expect(dialog.locator("[data-pr-row]")).toHaveCount(2);
  await expect(dialog.locator("[data-pr-row]").first()).toHaveAttribute("data-pr-row", LIB);
  await expect(row(LIB)).toContainText(`${BRANCH} → main`);
  // pr-texts-per-repo.md sections 2.1 to 2.3: before the send, each row says "Not pushed", and each card has its own text from its own
  // run. The app text names the merge order, and its size names the lib pin.
  await expect(row(LIB)).toContainText("Not pushed");
  await expect(row(MAIN)).toContainText("Not pushed");
  await expect(row(MAIN)).toContainText(/\d+ files?, \d+ lines?, and the lib pin/);
  for (const name of [LIB, MAIN]) await expect(row(name).locator('[data-pr-text="done"]')).toBeVisible({ timeout: 60_000 });
  const libText = row(LIB).getByLabel(`Description of ${LIB} (Markdown)`);
  const appText = row(MAIN).getByLabel(`Description of ${MAIN} (Markdown)`);
  await expect(row(LIB).getByLabel(`Title of ${LIB}`)).toHaveValue(/^Echo title \w{7}$/);
  await expect(row(MAIN).getByLabel(`Title of ${MAIN}`)).toHaveValue(/^Echo title \w{7}$/);
  expect(await row(LIB).getByLabel(`Title of ${LIB}`).inputValue()).not.toBe(await row(MAIN).getByLabel(`Title of ${MAIN}`).inputValue());
  const ORDER = `Merge order: Merge the ${LIB} PR first. This PR then moves the pin to its merged commit.`;
  await expect(appText).toHaveValue(new RegExp(`${ORDER.replaceAll(".", "\\.")}$`));
  await expect(libText).not.toHaveValue(/Merge order/);
  // One scroll region: each description grows with its text, and only the dialog body scrolls. The footer button stays in view.
  const appValue = await appText.inputValue();
  const long = Array.from({ length: 60 }, (_, i) => `Line ${i} ${"word ".repeat(40)}`).join("\n");
  for (const box of [libText, appText]) {
    await box.fill(long);
    expect(await box.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  }
  const body = dialog.locator("[data-dialog-body]");
  expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === "auto")).toBe(true);
  expect(await dialog.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  await expect(dialog.getByRole("button", { name: "Push and open 2 PRs" })).toBeInViewport();
  await appText.fill(appValue);
  await libText.fill("The lib sets the value 2.");
  await dialog.getByRole("button", { name: "Push and open 2 PRs" }).click();
  await expect(row(LIB)).toContainText(`Failed: The token cannot create pull requests in ${LIB}.`, { timeout: 60_000 });
  await expect(row(MAIN)).toContainText(/PR #\d+ open/);
  await expect(row(LIB).getByRole("button", { name: `Try again for ${LIB}` })).toBeVisible();
  await expect(row(MAIN).getByRole("button")).toHaveCount(0);
  await expect(dialog.getByText("1 of 2 PRs are open.")).toBeVisible();
  await expect(status(page)).toHaveText(`1 of 2 PRs are open. The PR for ${LIB} failed.`);
  const partial = await taskRepos();
  // Both branches went out before the first create, and the lib create came first.
  expect(partial.heads.lib[BRANCH]).toBeTruthy();
  expect(partial.heads.app[BRANCH]).toBeTruthy();
  expect(partial.creates).toEqual([createOf("lib"), createOf("app")]);

  // 4. Try again of the lib row opens only its PR. The dialog closes when every row has its PR, and both PRs link the other one.
  await row(LIB)
    .getByRole("button", { name: `Try again for ${LIB}` })
    .click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });
  await expect(status(page)).toHaveText("All 2 PRs are open. Waiting for the review of your PR. Nothing to do.");
  const open = await taskRepos();
  expect(open.creates).toEqual([createOf("lib"), createOf("app"), createOf("lib")]);
  expect(open.prs.lib[0]?.description).toContain(`Related PRs:\n- [${MAIN} #${open.prs.app[0]?.id}](`);
  expect(open.prs.app[0]?.description).toContain(`Related PRs:\n- [${LIB} #${open.prs.lib[0]?.id}](`);
  // Each PR got the text of its own card; the retry sent the lib text again.
  expect(open.prs.lib[0]?.description).toContain("The lib sets the value 2.");
  expect(open.prs.app[0]?.description).not.toContain("The lib sets the value 2.");
  expect(open.prs.app[0]?.description).toContain(ORDER);
  expect(open.prs.lib[0]?.description).not.toContain("Merge order");
  await expect(page.getByRole("list", { name: "Pull requests of the task" })).toContainText(`${LIB}PR #${open.prs.lib[0]?.id} open`);

  // 5. AC-B41: the lib PR merges. PROJ1/app still points at the task branch commit of lib until the click; the click commits the gitlink
  // at the merge commit and pushes the app branch with its lease.
  const merged = await taskRepos({ merge: true });
  await expect(status(page)).toHaveText(`The ${LIB} PR merged. ${MAIN} still points at the task branch commit.`, { timeout: 30_000 });
  await expect(primary(page)).toHaveText(`Point ${MAIN} at the merged commit`);
  expect((await taskRepos({ branch: BRANCH })).gitlink).toBe(open.heads.lib[BRANCH]);
  // Commits that are in no merged PR (tests/tasks/pointer.test.ts makes real ones): only the button of the dialog sends the head.
  const late = "a".repeat(40);
  const leave = { head: late, count: 1, commits: [{ hash: late, subject: "A late lib change" }] };
  const confirmed: unknown[] = [];
  await page.route("**/api/tasks/*/prs/*/pointer", async (route) => {
    confirmed.push(route.request().postDataJSON().leave);
    if (confirmed.length > 1) return route.continue();
    await route.fulfill({ status: 409, json: { error: `${LIB} has 1 commit that is not in its merged PR.`, leave } });
  });
  await primary(page).click();
  const leaveDialog = page.getByRole("dialog", { name: `Leave 1 commit of ${LIB} out?` });
  await expect(leaveDialog.getByRole("list", { name: "Commits" })).toHaveText(`${late.slice(0, 12)}A late lib change`);
  await leaveDialog.getByRole("button", { name: "Point at the merged commit and leave this commit out" }).click();
  await expect.poll(() => confirmed).toEqual([undefined, late]);
  await expect(status(page)).toHaveText("Waiting for the review of your PR. Nothing to do.", { timeout: 60_000 });
  const pointed = await taskRepos({ branch: BRANCH });
  expect(pointed.gitlink).toBe(merged.merged);
  expect(pointed.heads.app[BRANCH]).not.toBe(open.heads.app[BRANCH]);
  // The pointer move opens no PR.
  expect(pointed.creates).toHaveLength(3);
});

test("a submodule that changes after the PR opened: its own button, a dialog with its row only, then the push of the pin", async ({
  page,
}) => {
  test.setTimeout(420_000);
  const claude = {
    stream: "task" as const,
    spec: { ...SPEC, repos: [] },
    review: { summary: "A small change.", risks: [], questions: [], coverage: NO_COVERAGE, findings: [] },
  };
  const APP_TEST = 'import { expect, test } from "bun:test";\ntest("the app works", () => expect(1).toBe(1));\n';
  const build = { writes: [{ path: "repo/tests/lib.test.ts", text: APP_TEST }], ticks: { path: "*", ids: ["*"] } };
  await control("claude", { ...claude, seq: { "implement:build": [build] } });
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  expect((await api(page, "PUT", "/api/settings/jira", { baseUrl: JIRA_URL, token: E2E_JIRA_TOKEN })).status).toBe(200);
  await taskRepos({ clone: true });
  const created = await api(page, "POST", "/api/tasks", { project: "PROJ1", repo: "app", key: JIRA_ISSUE });
  await openApp(page, `/tasks/${(created.json as { id: number }).id}`);
  await page.locator("[data-task-stop]").getByRole("button", { name: "Send answers" }).click({ timeout: 60_000 });
  await expect(status(page)).toHaveText(/^The plan is ready/, { timeout: 60_000 });
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();

  // 1. Only PROJ1/app changed, so the part has one PR.
  await expect(primary(page)).toHaveText("Push and open the PR…", { timeout: 180_000 });
  await primary(page).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Push and open PR" }).click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });
  await expect(status(page)).toHaveText(/^Waiting for the review of your PR\./, { timeout: 60_000 });
  const first = await taskRepos();
  expect(first.creates).toEqual([createOf("app")]);

  // 2. A message changes lib for the first time.
  const change = { writes: [{ path: "repo/lib/lib.c", text: "int lib = 2;\n" }] };
  await control("claude", { ...claude, seq: { "implement:build": [build], "implement:instruct": [change] } });
  const tell = page.locator("[data-tell]");
  await tell.getByRole("textbox").fill("Set the lib value to 2.");
  await tell.getByRole("button", { name: /^Send to \S+$/ }).click();
  await expect(primary(page)).toHaveText(`Push and open the PR for ${LIB}…`, { timeout: 180_000 });
  await expect(status(page)).toHaveText(`${LIB} has commits and no PR yet. Open its PR first. Then push the other new commits.`);

  // 3. The dialog holds only the lib row, with the text of its own run. A refused create keeps the dialog with Try again.
  await taskRepos({ refuse: true });
  await primary(page).click();
  await expect(dialog.getByRole("heading")).toHaveText(`Push ${BRANCH} and open 1 PR?`);
  await expect(dialog.locator("[data-pr-row]")).toHaveCount(1);
  const row = dialog.locator(`[data-pr-row="${LIB}"]`);
  await expect(row.locator('[data-pr-text="done"]')).toBeVisible({ timeout: 60_000 });
  await dialog.getByRole("button", { name: "Push and open 1 PR" }).click();
  await row.getByRole("button", { name: `Try again for ${LIB}` }).click({ timeout: 60_000 });
  await expect(dialog).toBeHidden({ timeout: 60_000 });
  const opened = await taskRepos();
  expect(opened.creates).toEqual([createOf("app"), createOf("lib"), createOf("lib")]);
  expect(opened.heads.app[BRANCH]).toBe(first.heads.app[BRANCH]);

  // 4. Then the push of PROJ1/app moves the pin to a commit that is on the server.
  await expect(primary(page)).toHaveText(`Push to ${BRANCH}`);
  await primary(page).click();
  await expect(status(page)).toHaveText(/^All 2 PRs are open\./, { timeout: 60_000 });
  const pushed = await taskRepos({ branch: BRANCH });
  expect(pushed.gitlink).toBe(opened.heads.lib[BRANCH]);

  // 5. AC-LG52: the lib PR merges, and Claude changes lib again. The page asks for a new PR and names both repositories of the click.
  await taskRepos({ merge: true });
  const id = pushed.prs.lib[0]?.id;
  await expect(status(page)).toHaveText(`The ${LIB} PR merged. ${MAIN} still points at the task branch commit.`, { timeout: 30_000 });
  const more = { writes: [{ path: "repo/lib/lib.c", text: "int lib = 3;\n" }] };
  await control("claude", { ...claude, seq: { "implement:instruct": [more] } });
  await tell.getByRole("textbox").fill("Set the lib value to 3.");
  await tell.getByRole("button", { name: /^Send to \S+$/ }).click();
  const NEEDS = `PR #${id} of ${LIB} merged. ${LIB} has new commits and needs a new PR.`;
  await expect(status(page)).toHaveText(`${NEEDS} The button also pushes the new commits of ${MAIN} when they can go out.`, {
    timeout: 180_000,
  });
  const list = page.getByRole("list", { name: "Pull requests of the task" });
  await expect(list.getByRole("listitem").filter({ hasText: `${BRANCH}-2 → main` })).toContainText(`PR #${id} merged before.`);
  await expect(list.getByRole("link", { name: `PR #${id}`, exact: true })).toBeVisible();
  await expect(primary(page)).toHaveText(`Push and open the PR for ${LIB}…`);
  await primary(page).click();
  await expect(dialog.getByRole("heading")).toHaveText(`Push ${BRANCH}-2 and open 1 PR?`);
  await expect(dialog).toContainText(`The app also pushes the new commits of ${MAIN} when they can go out.`);
  await expect(dialog.locator("[data-pr-row]")).toHaveCount(1);
  await expect(row).toContainText(`PR #${id} merged before.`);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  // Nothing went out before the click.
  const quiet = await taskRepos();
  expect([quiet.heads.app, Object.keys(quiet.heads.lib)]).toEqual([pushed.heads.app, Object.keys(pushed.heads.lib)]);

  // 6. AC-LG30: one click pushes lib to a new branch, opens its second PR, and pushes PROJ1/app. Each push sends --force-with-lease with
  // the head that the app knows (push.ts). Git refuses a lease that names a commit when the branch is not there, so only an empty lease
  // makes this branch.
  const NEXT = `${BRANCH}-2`;
  expect(quiet.heads.lib[NEXT]).toBeUndefined();
  await primary(page).click();
  await expect(row.locator('[data-pr-text="done"]')).toBeVisible({ timeout: 60_000 });
  await dialog.getByRole("button", { name: "Push and open 1 PR" }).click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });
  await expect(status(page)).toHaveText(/^All 2 PRs are open\./, { timeout: 60_000 });
  const second = await taskRepos({ branch: BRANCH });
  expect(second.heads.lib[NEXT]).toBeTruthy();
  expect(second.gitlink).toBe(second.heads.lib[NEXT]);
  // The branch of the merged PR stays as it was.
  expect(second.heads.lib[BRANCH]).toBe(quiet.heads.lib[BRANCH]);
  expect(second.creates).toEqual([...opened.creates, createOf("lib")]);
  const id2 = second.prs.lib.find((p) => p.state === "OPEN")?.id;
  expect(id2).not.toBe(id);
  await expect(list.getByRole("listitem").filter({ hasText: `PR #${id2} open` })).toContainText(`PR #${id} merged before.`);

  // 7. The second PR merges, and the pointer moves to its merge commit without a confirm.
  const { merged } = await taskRepos({ merge: true });
  await expect(status(page)).toHaveText(`The ${LIB} PR merged. ${MAIN} still points at the task branch commit.`, { timeout: 30_000 });
  await primary(page).click();
  await expect(status(page)).toHaveText("Waiting for the review of your PR. Nothing to do.", { timeout: 60_000 });
  const pointed = await taskRepos({ branch: BRANCH });
  expect(pointed.gitlink).toBe(merged);
  expect(pointed.creates).toEqual(second.creates);
});
