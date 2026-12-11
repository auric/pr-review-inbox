// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Edits of shipped profiles: the field resets, the status line and the badges, Reset to shipped, the newer shipped version, Duplicate,
// and the agent picker labels.
// Runs against serve.ts only: the fake Bitbucket and a temp data folder.
import { expect, type Page, test } from "@playwright/test";
import { APP_PORT, control, E2E_TOKEN, FAKE_URL, openAdvanced, openApp } from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
const SAVED = "Saved. New runs use these profiles.";
const MINE = "Find wrong logic only.";

type Settings = {
  profiles: { id: string; name: string; prompt: string; maxTurns: number }[];
  shippedProfiles: { id: string; prompt: string; maxTurns: number }[];
  profileEdits: Record<string, { fields: string[]; newer: string[] }>;
};

const field = (page: Page, label: string, n: number) => page.getByLabel(`${label} of profile ${n}`, { exact: true });
// A textarea adds its text to the label text, so the role name finds it.
const prompt = (page: Page) => page.getByRole("textbox", { name: "Prompt of profile 1", exact: true });
const saved = (page: Page) => expect(page.locator("#profiles-status")).toHaveText(SAVED);
// docs/plans/settings-redesign.md 3.5: the status line at the top of an open profile, and the badges of each profile header.
const status = (page: Page, n = 1) => page.locator(`#profile-${n - 1}-status`);
const badges = (page: Page, n = 1) => page.locator(`#profile-${n - 1}-badges`);
const head = (page: Page, n: number) => page.locator(`#profile-${n - 1}-open`);
async function openProfile(page: Page, n: number) {
  if ((await head(page, n).getAttribute("aria-expanded")) !== "true") await head(page, n).click();
  await expect(head(page, n)).toHaveAttribute("aria-expanded", "true");
}
// serve.ts /__control/shipped-older: the stored edit of the field becomes an edit of an older shipped value, and the app restarts.
async function shippedOlder(id: string, field: string) {
  const res = await fetch(`${FAKE_URL}/__control/shipped-older`, {
    method: "POST",
    headers: { Authorization: `Bearer ${E2E_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ id, field }),
  });
  expect(res.status).toBe(204);
}
const settingsApi = async (page: Page) => (await (await page.request.get(`${APP}/api/settings`)).json()) as Settings;

test.beforeEach(async ({ page }) => {
  await control("reset");
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await page.getByRole("button", { name: "Settings" }).click();
});

test("an edited field of the shipped Review profile shows Edited, resets to shipped, and a newer shipped version can be viewed", async ({
  page,
}) => {
  const shipped = (await settingsApi(page)).shippedProfiles[0] as Settings["shippedProfiles"][number];
  await expect(status(page)).toHaveText("Shipped profile. It gets each shipped update.");
  await expect(badges(page)).toHaveText("Review Shipped");

  // The reset next to a field shows only while the field differs from the shipped value.
  const resetName = page.getByRole("button", { name: "Reset name of profile 1 to the shipped value" });
  await expect(page.getByRole("button", { name: /^Reset .* to the shipped value$/ })).toHaveCount(0);
  await field(page, "Name", 1).fill("Mine");
  await field(page, "Name", 1).blur();
  await expect.poll(async () => (await settingsApi(page)).profiles[0]?.name).toBe("Mine");
  await expect(resetName).toBeVisible();
  await expect(page.getByRole("button", { name: /^Reset .* to the shipped value$/ })).toHaveCount(1);
  await resetName.click();
  await expect(field(page, "Name", 1)).toHaveValue("Review");
  await expect(field(page, "Name", 1)).toBeFocused();
  await expect(resetName).toHaveCount(0);
  await expect.poll(async () => (await settingsApi(page)).profiles[0]?.name).toBe("Review");
  await page.reload();
  await expect(field(page, "Name", 1)).toHaveValue("Review");
  await expect(resetName).toHaveCount(0);

  await prompt(page).fill(MINE);
  await openAdvanced(page, 1);
  await field(page, "Turn cap", 1).fill("120");
  await field(page, "Turn cap", 1).blur();
  await saved(page);
  await expect(status(page)).toHaveText("Shipped profile. You changed: Turn cap, Prompt.");
  await expect(badges(page)).toHaveText("Review Shipped, 2 edits");
  await expect.poll(async () => (await settingsApi(page)).profileEdits.general?.fields).toEqual(["prompt", "maxTurns"]);

  // The status line has no reset of its own. The reset next to the field sets it back, and the other edit stays.
  await expect(status(page).getByRole("button")).toHaveCount(0);
  await page.getByRole("button", { name: "Reset turn cap of profile 1 to the shipped value" }).click();
  await expect(field(page, "Turn cap", 1)).toHaveValue(String(shipped.maxTurns));
  await saved(page);
  await expect(status(page)).toHaveText("Shipped profile. You changed: Prompt.");
  await expect.poll(async () => (await settingsApi(page)).profiles[0]?.maxTurns).toBe(shipped.maxTurns);
  expect((await settingsApi(page)).profileEdits.general).toEqual({ fields: ["prompt"], newer: [] });
  await expect(status(page)).not.toContainText("A newer shipped version exists");

  // After an update with a new shipped prompt, the edit stays and the newer version shows.
  await shippedOlder("general", "prompt");
  await page.reload();
  await expect(prompt(page)).toHaveValue(MINE);
  await expect(status(page)).toContainText("Shipped profile. You changed: Prompt. A newer shipped version exists for Prompt.");
  await expect(badges(page)).toHaveText("Review Shipped, 1 edit 1 update");
  await status(page).getByRole("button", { name: "See the changes to the prompt of profile 1" }).click();
  const view = page.getByRole("dialog", { name: "Shipped prompt of Review" });
  await expect(view).toContainText(shipped.prompt.split("\n")[0] as string);
  await expect(view).toContainText(MINE);
  await view.getByRole("button", { name: "Reset to shipped" }).click();
  await expect(view).toHaveCount(0);
  await expect(prompt(page)).toHaveValue(shipped.prompt);
  await saved(page);
  await expect(status(page)).toHaveText("Shipped profile. It gets each shipped update.");
  await expect(badges(page)).toHaveText("Review Shipped");
  await expect.poll(async () => (await settingsApi(page)).profileEdits.general).toEqual({ fields: [], newer: [] });
});

test("Duplicate adds an editable copy after the profile with every field, and the agent pickers name the main run values", async ({
  page,
}) => {
  await openAdvanced(page, 1);
  await field(page, "Turn cap", 1).fill("90");
  await field(page, "Turn cap", 1).blur();
  await saved(page);
  await page.getByRole("button", { name: "Duplicate Review" }).click();
  await expect(field(page, "Name", 2)).toBeFocused();
  await expect(field(page, "Name", 2)).toHaveValue("Review copy");
  await expect(field(page, "Turn cap", 2)).toHaveValue("90");
  await saved(page);
  await expect
    .poll(async () => (await settingsApi(page)).profiles.map((p) => [p.id, p.name, p.maxTurns]))
    .toEqual([
      ["general", "Review", 90],
      ["review-copy", "Review copy", 90],
      ["explain", "Explain", 60],
    ]);
  // The copy is a user profile, so it shows no shipped edits and no field resets. Duplicate opened it and closed its source.
  await expect(status(page, 2)).toHaveText("Your own profile. It gets no shipped updates.");
  await expect(badges(page, 2)).toHaveText("Review Yours");
  await expect(head(page, 1)).toHaveAttribute("aria-expanded", "false");
  await expect(badges(page, 1)).toHaveText("Review Shipped, 1 edit");
  await openAdvanced(page, 2);
  await expect(page.getByRole("button", { name: /^Reset .* of profile 2 to the shipped value$/ })).toHaveCount(0);
  await page.reload();
  await expect(head(page, 2)).toHaveText(/^Review copy/);
  await expect(head(page, 1)).toHaveAttribute("aria-expanded", "true");
  await openProfile(page, 2);
  await expect(field(page, "Name", 2)).toHaveValue("Review copy");
  await openProfile(page, 1);
  await openAdvanced(page, 1);
  await expect(page.getByRole("button", { name: "Reset turn cap of profile 1 to the shipped value" })).toBeVisible();

  // Review has effort Medium and no model, so the agent pickers name the main run values.
  await expect(page.locator("#profile-0-reviewer-effort option").first()).toHaveText("Same as the main run (Medium)");
  await expect(page.locator("#profile-0-reviewer-model option").first()).toHaveText(/^Same as the main run/);
  await expect(page.locator("#profile-0-verifier-model option").first()).toHaveText(/^Same as the main run/);
  await expect(page.getByText("Model and effort of the lead agent that writes the findings.").first()).toBeVisible();
});
