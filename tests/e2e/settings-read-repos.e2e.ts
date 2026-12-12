// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/linked-repos.md AC LR-AC9 (spec.md AC-B425): Settings, "Repositories ... may read" with Add from the search,
// the rule, a 409 sentence, the cap hint, and Remove. The PR view sets and clears the branch of one PR, and a review names the copy.
// Runs against serve.ts only: the fake Bitbucket, the temp remote of PROJ1/app, and the fake Claude Code CLI.
import { test as base, expect, type Page } from "@playwright/test";
import { APP_PORT, control, E2E_TOKEN, FAKE_URL, openApp, writes } from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
const TITLE = "Batch cache writes in the sync worker";
const REPO = "PROJ1/sample-repo-2";
// A run passes the git workspace, the read copy, the fake CLI, and the validator.
const RUN_MS = 60_000;

const test = base.extend<{ seen: { urls: string[] } }>({
  seen: [
    async ({ context }, use) => {
      const seen = { urls: [] as string[] };
      context.on("request", (r) => seen.urls.push(r.url()));
      await control("reset");
      await use(seen);
      expect(seen.urls.filter((u) => !u.startsWith(`${APP}/`))).toEqual([]);
    },
    { auto: true },
  ],
});

async function connect(page: Page) {
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await expect(page.locator("[data-row]", { hasText: TITLE }).first()).toBeVisible();
}

// The list goes in through the route of the page session, as the Settings field sends it. Returns the status.
async function putList(page: Page, repos: { project: string; repo: string; rule?: string }[]) {
  return page.evaluate(
    async ({ repo, repos }) => {
      const headers = {
        "content-type": "application/json",
        "X-RL-Session": document.querySelector<HTMLMetaElement>('meta[name="rl-session"]')?.content ?? "",
      };
      const [project, slug] = repo.split("/");
      return (await fetch(`/api/repos/${project}/${slug}/read-repos`, { method: "PUT", headers, body: JSON.stringify({ repos }) })).status;
    },
    { repo: REPO, repos },
  );
}

async function openRow(page: Page) {
  await page.goto(`${APP}/settings/instructions`);
  const row = page.getByRole("region", { name: "Instructions and linked repositories" }).locator(`[data-instructions='${REPO}']`);
  await row.locator("summary").click();
  return row.locator("[data-read-repos]");
}

test("Settings: add from the search, change the rule, see the 409 sentence and the cap hint, and remove", async ({ page }) => {
  await connect(page);
  const box = await openRow(page);
  await expect(box.locator("legend")).toHaveText(/^Repositories .+ may read$/);
  await expect(box).toContainText(`No repository. Runs read only ${REPO}.`);

  // The PR repository is no choice. The list waits for the one forge read.
  const add = box.getByRole("combobox", { name: "Add a repository" });
  await add.click();
  const options = page.getByRole("listbox", { name: "Repositories" }).getByRole("option");
  await expect(options.filter({ hasText: "PROJ1/app" })).toHaveCount(1);
  await expect(options.filter({ hasText: "PROJ1/retired" })).toHaveCount(1);
  await expect(options.filter({ hasText: REPO })).toHaveCount(0);
  await add.fill("PROJ1/app");
  await add.press("Enter");
  const entry = box.locator("[data-read-repo='PROJ1/app']");
  await expect(entry).toBeVisible();
  await expect(entry.getByRole("combobox", { name: "Branch rule of PROJ1/app" })).toHaveValue("default");
  await expect(box).toContainText("Saved. The next run uses it.");

  // A rule change saves at once and stays after a reload.
  await entry.getByRole("combobox", { name: "Branch rule of PROJ1/app" }).selectOption({ label: "Same branch name as the pull request" });
  await expect(box).toContainText("Saved. The next run uses it.");
  const again = await openRow(page);
  await expect(again.getByRole("combobox", { name: "Branch rule of PROJ1/app" })).toHaveValue("sameBranch");

  // The server refuses a repository that the token cannot read. The entry drops out, and the sentence shows under the field.
  await again.getByRole("combobox", { name: "Add a repository" }).click();
  await again.getByRole("combobox", { name: "Add a repository" }).fill("retired");
  await page.getByRole("option", { name: "PROJ1/retired" }).click();
  await expect(again.getByRole("alert")).toHaveText("Your token cannot read PROJ1/retired, or it does not exist.");
  await expect(again.locator("[data-read-repo]")).toHaveCount(1);

  // At 10 entries, the field is off and says why. Remove frees a place.
  const ten = [
    { project: "PROJ1", repo: "app" },
    { project: "PROJ1", repo: "lib" },
    ...Array.from({ length: 8 }, (_, i) => ({ project: "PROJ9", repo: `docs-${i + 1}` })),
  ];
  expect(await putList(page, ten)).toBe(200);
  const full = await openRow(page);
  await expect(full.locator("[data-read-repo]")).toHaveCount(10);
  await expect(full).toContainText("The list holds 10 repositories. Remove one first.");
  await expect(full.getByRole("combobox", { name: "Add a repository" })).toBeDisabled();
  await full.getByRole("button", { name: "Remove PROJ1/app" }).click();
  await expect(full.locator("[data-read-repo]")).toHaveCount(9);
  await expect(full.locator("[data-read-repo='PROJ1/app']")).toHaveCount(0);
  await expect(full.getByRole("combobox", { name: "Add a repository" })).toBeEnabled();
  await expect(full).not.toContainText("Remove one first.");
  // Every save reads the forge only, and a stored entry gets no read again.
  expect(await writes()).toEqual([]);
});

test("Settings: the field names its own repository, and a search past the cap of the list finds and adds a repository", async ({
  page,
}) => {
  await control("state", { manyRepos: true });
  await connect(page);
  const box = await openRow(page);
  const add = box.getByRole("combobox", { name: "Add a repository" });
  await add.click();
  await expect(box).toContainText("The list stops at 1000 repositories. Type 2 or more characters to search all of them.");
  await add.fill(REPO.toLowerCase());
  await expect(box).toContainText("This is the repository of these runs.");
  await expect(box).not.toContainText("No repository matches.");

  // PROJ8/repo_name is past the cap, so only the server search with the projectkey and name filters lists it.
  await add.fill("PROJ8/repo_name");
  const option = page.getByRole("option", { name: "PROJ8/repo_name" });
  await expect(option).toBeVisible();
  await option.click();
  await expect(box.locator("[data-read-repo='PROJ8/repo_name']")).toBeVisible();
  await expect(box).toContainText("Saved. The next run uses it.");
  await add.click();
  await add.fill("proj8/REPO_NAME");
  await expect(box).toContainText("PROJ8/repo_name is already in the list.");
  expect(await writes()).toEqual([]);
});

test("PR view: pick a branch for one PR, use the rule again, and a review names the read copy", async ({ page }) => {
  await connect(page);
  expect(await putList(page, [{ project: "PROJ1", repo: "app" }])).toBe(200);
  await page.reload();
  await page.locator("[data-row]", { hasText: TITLE }).first().click();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(TITLE);
  const line = page.locator("section[aria-label='Details'] header [data-read-repo='PROJ1/app']");
  await expect(line).toHaveText(/^PROJ1\/app at: default branch/);

  // The picker searches the branches of PROJ1/app. Enter picks the active branch and closes the picker.
  const trigger = line.getByRole("button", { name: /^Branch of PROJ1\/app/ });
  await trigger.click();
  const search = page.getByRole("combobox", { name: "Search the branches of PROJ1/app" });
  await expect(search).toBeFocused();
  await search.fill("ma");
  await expect(page.getByRole("option", { name: /^main/ })).toBeVisible();
  await search.press("Enter");
  await expect(search).toBeHidden();
  await expect(line).toContainText("PROJ1/app at: main");
  await expect(line).toContainText("(picked for this pull request)");
  await page.reload();
  await expect(line).toContainText("(picked for this pull request)");

  // Use the rule clears the pick with no forge read, and the focus goes back to the picker.
  await line.getByRole("button", { name: "Use the rule for PROJ1/app" }).click();
  await expect(line).toHaveText(/^PROJ1\/app at: default branch/);
  await expect(line.getByRole("button", { name: /^Branch of PROJ1\/app/ })).toBeFocused();
  expect(await writes()).toEqual([]);

  // A review gets the read copy. The copy loaded, so it is no warning: the run log footer names it, and the run line does not.
  await control("claude", { stream: "tree" });
  await page.keyboard.press("Shift+R");
  await page.getByLabel("Your note").press("Control+Enter");
  const runRow = page.locator("#runline [data-run-kind='review']");
  await expect(runRow).toHaveAttribute("data-run-state", "done", { timeout: RUN_MS });
  await page.keyboard.press("3");
  await expect(page.getByRole("dialog", { name: "Review run log" }).locator("footer [data-run-related]")).toHaveText(
    /^Other repositories: PROJ1\/app at [0-9a-f]{7} \(main\)$/,
  );
  await expect(runRow).not.toContainText("Other repositories");
});
