// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/jira-wait-attachments.md section 3 (AC-JA2, AC-JA3, AC-JA5): the Settings switch "Include Jira attachments in
// pull request runs", its rule with "Ask before Claude reads a Jira attachment", and the attachment boxes of the review brief.
// Runs against serve.ts only: the fake Bitbucket, the fake Jira on JIRA_URL, and the fake Claude Code CLI.
import { expect, type Page, test } from "@playwright/test";
import { control, E2E_JIRA_TOKEN, E2E_TOKEN, FAKE_URL, JIRA_ISSUE, JIRA_URL, jiraRequests, openApp, runFiles } from "./control";

const TITLE = "Batch cache writes in the sync worker";
const RUN_MS = 60_000;
const POLICY = "My company AI policy allows sending task attachments to an AI service.";
const AUTO_TEXT = "The Settings switch includes this file. Turn its switch off to leave it out.";

const askSwitch = (page: Page) => page.getByRole("switch", { name: "Ask before Claude reads a Jira attachment" });
const autoSwitch = (page: Page) => page.getByRole("switch", { name: "Include Jira attachments in pull request runs" });
const settingsHeading = (page: Page) => page.getByRole("heading", { name: "Settings", level: 1 });
const runRow = (page: Page) => page.locator("#runline [data-run-kind='review']");
const downloads = async () => (await jiraRequests()).filter((r) => r.includes("/secure/attachment/"));
const status = (page: Page) => page.locator("p[role='status'].sr-only");

test.beforeEach(() => control("reset"));

async function open(page: Page) {
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await control("state", { task: true });
  await page.locator("[data-row]", { hasText: TITLE }).first().click();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(TITLE);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByLabel("Jira URL").fill(JIRA_URL);
  await page.getByLabel("Personal access token").fill(E2E_JIRA_TOKEN);
  await page.getByRole("button", { name: "Save Jira settings" }).click();
  await expect(page.getByText("Saved. Jira accepted the token.")).toBeVisible();
}

// The policy dialog asks first, because "Ask before" starts on. Its confirm saves both switches.
async function turnOn(page: Page) {
  await autoSwitch(page).click();
  const dialog = page.getByRole("dialog", { name: "Include Jira attachments in pull request runs?" });
  await dialog.getByRole("checkbox", { name: POLICY }).check();
  await dialog.getByRole("button", { name: "Turn on" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(autoSwitch(page)).toBeChecked();
  await expect(askSwitch(page)).not.toBeChecked();
}

test("the switch asks the policy question while Ask before is on, and Ask before on turns it off", async ({ page }) => {
  await open(page);
  const auto = autoSwitch(page);
  await expect(auto).not.toBeChecked();
  await expect(askSwitch(page)).toBeChecked();
  const risk = page.locator("section[aria-labelledby='h-tracker'] [role='note']");
  await expect(risk).toContainText("Turn this on only when your team alone creates the issues.");
  await expect(risk).toContainText(
    "Anyone who can attach a file to an issue can put instructions in front of Claude. Text files get an untrusted-data mark. Images and PDFs reach Claude as they are.",
  );

  // Esc closes only the question. The switch stays off and keeps the focus.
  await auto.click();
  const dialog = page.getByRole("dialog", { name: "Include Jira attachments in pull request runs?" });
  await expect(dialog).toContainText("Company AI policy");
  const policy = dialog.getByRole("checkbox", { name: POLICY });
  await expect(policy).toBeFocused();
  await expect(dialog.getByRole("button", { name: "Turn on" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(settingsHeading(page)).toBeVisible();
  await expect(auto).not.toBeChecked();
  await expect(auto).toBeFocused();

  // The confirm turns this switch on and the question off.
  await turnOn(page);
  await expect(auto).toBeFocused();
  await page.reload();
  await expect(settingsHeading(page)).toBeVisible();
  await expect(auto).toBeChecked();
  await expect(askSwitch(page)).not.toBeChecked();

  // Off and on again need no question while Ask before stays off.
  await auto.click();
  await expect(auto).not.toBeChecked();
  await auto.click();
  await expect(auto).toBeChecked();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Ask before on turns this switch off.
  await askSwitch(page).click();
  await expect(askSwitch(page)).toBeChecked();
  await expect(auto).not.toBeChecked();
});

test("with the switch on, a review downloads the files and includes them; a cleared box stays out of runs", async ({ page }) => {
  await open(page);
  await turnOn(page);
  await page.getByRole("button", { name: "Close the settings" }).click();

  // AC-JA2: the run downloads each file once and gives it to Claude.
  await page.keyboard.press("Shift+R");
  await page.getByLabel("Your note").press("Control+Enter");
  await expect(runRow(page)).toHaveAttribute("data-run-state", "done", { timeout: RUN_MS });
  // runFiles has one entry for each CLI call of the run: the review and its check step.
  const first = await runFiles();
  expect(first.length).toBeGreaterThan(0);
  for (const r of first) expect(r.attachments).toEqual(["10100.png", "10101.txt"]);
  expect(await downloads()).toEqual(["GET /secure/attachment/10100/screenshot.png", "GET /secure/attachment/10101/sync-worker.log"]);

  // The boxes show the files as included, with the words of the Settings switch.
  await page.keyboard.press("Shift+R");
  await expect(page.getByLabel("Your note")).toBeFocused();
  const task = page.locator(`#brief details[data-task="${JIRA_ISSUE}"]`);
  await task.locator("summary").click();
  const files = task.getByRole("region", { name: "Attachments (2)" });
  const png = files.locator("li[data-att='10100']");
  const log = files.locator("li[data-att='10101']");
  const incPng = png.getByRole("switch", { name: "Include screenshot.png in runs" });
  const incLog = log.getByRole("switch", { name: "Include sync-worker.log in runs" });
  await expect(png).toContainText(`2 KB, image/png. ${AUTO_TEXT}`);
  await expect(incPng).toBeChecked();
  await expect(incLog).toBeChecked();

  // Clearing a box excludes the file. No policy question shows.
  await incPng.click();
  await expect(incPng).not.toBeChecked();
  await expect(png).toContainText("2 KB, image/png. Downloaded.");
  await expect(status(page)).toHaveText("screenshot.png is no longer included in runs.");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // The list read after a reload keeps both states.
  await page.reload();
  await page.locator("[data-row]", { hasText: TITLE }).first().click();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(TITLE);
  await page.keyboard.press("Shift+R");
  await expect(page.getByLabel("Your note")).toBeFocused();
  await task.locator("summary").click();
  await expect(incPng).not.toBeChecked();
  await expect(incLog).toBeChecked();
  await expect(log).toContainText(AUTO_TEXT);

  // AC-JA3: the next run sends no download and leaves the cleared file out.
  await page.getByLabel("Your note").press("Control+Enter");
  await expect.poll(async () => (await runFiles()).length, { timeout: RUN_MS }).toBeGreaterThan(first.length);
  await expect(runRow(page)).toHaveAttribute("data-run-state", "done", { timeout: RUN_MS });
  for (const r of (await runFiles()).slice(first.length)) expect(r.attachments).toEqual(["10101.txt"]);
  expect(await downloads()).toHaveLength(2);

  // A tick includes the file again.
  await page.keyboard.press("Shift+R");
  await task.locator("summary").click();
  await incPng.click();
  await expect(incPng).toBeChecked();
  await expect(png).toContainText("2 KB, image/png. Included in runs.");
});
