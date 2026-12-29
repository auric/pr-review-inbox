// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// M4 browser acceptance (BRIEF US9): the check interval and the review profiles in the settings, the brief before each review,
// and the settings section links.
// Runs against serve.ts only: the fake Bitbucket, a temp git remote, and the fake Claude Code CLI.
import { type APIRequestContext, test as base, expect, type Page } from "@playwright/test";
import {
  APP_PORT,
  addOwnProfiles,
  control,
  E2E_TOKEN,
  FAKE_URL,
  openAdvanced,
  openApp,
  runAgents,
  runMcp,
  runSkills,
  testCheckSkill,
} from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
const TITLE = "Batch cache writes in the sync worker";
// src/server/review/catalog.ts SHIPPED_PROFILES.
const SHIPPED = ["Review", "Explain"];
// A run passes the git workspace, the fake CLI, and the validator.
const RUN_MS = 60_000;
const SAVED = "Saved. New runs use these profiles.";

const test = base.extend<{ seen: { urls: string[]; logs: string[] } }>({
  seen: [
    async ({ context }, use) => {
      const seen = { urls: [] as string[], logs: [] as string[] };
      context.on("request", (r) => seen.urls.push(r.url()));
      context.on("console", (m) => seen.logs.push(m.text()));
      context.on("weberror", (e) => seen.logs.push(e.error().message));
      await control("reset");
      await use(seen);
      // Every test: only the local app gets requests, and the console holds no token and no CSP violation.
      expect(seen.urls.filter((u) => !u.startsWith(`${APP}/`))).toEqual([]);
      expect(seen.logs.filter((l) => l.includes(E2E_TOKEN))).toEqual([]);
      expect(seen.logs.filter((l) => /Content Security Policy|Content-Security-Policy/i.test(l))).toEqual([]);
    },
    { auto: true },
  ],
});

const row = (page: Page) => page.locator("[data-row]", { hasText: TITLE }).first();
const reviewButton = (page: Page) => page.locator("#review-btn");
const runLine = (page: Page) => page.locator("#runline");
// The row of the newest run of one kind. data-run-state: running, done, failed, limit, or cancelled.
const runRow = (page: Page, kind = "review") => page.locator(`[data-run-kind='${kind}']`);
const runLog = (page: Page) => page.getByRole("dialog", { name: "Review run log" });
const field = (page: Page, label: string, n: number) => page.getByLabel(`${label} of profile ${n}`, { exact: true });
const status = (page: Page) => page.locator("#profiles-status");
// COPY_WORDS of src/web/settings/profiles.ts.
const LANG = "Language checklists (C++, C, Python, C#, Rust)";
// Opens the closed "More checks" fold of profile n (from 1).
async function openMoreChecks(page: Page, n: number) {
  const fold = page.locator(`#profile-${n - 1}-more-checks`);
  if (!(await fold.evaluate((d) => (d as HTMLDetailsElement).open))) await fold.locator("> summary").click();
}
const COPY_WORDS = 'the skills, the MCP servers, the refuted findings choice, "Show low-confidence findings", and "Blind-spot checks"';
// The names in the profile headers. A closed profile mounts no name field.
const names = (page: Page) =>
  page
    .getByRole("list", { name: "Review profiles" })
    .locator("button[aria-expanded] > span:not(.sr-only)")
    .evaluateAll((els) => els.map((e) => e.textContent ?? ""));
const head = (page: Page, n: number) => page.locator(`#profile-${n - 1}-open`);
// settings-redesign.md 3.1: one profile is open at a time. Its header opens profile n (from 1) and closes the open one.
async function openProfile(page: Page, n: number) {
  if ((await head(page, n).getAttribute("aria-expanded")) !== "true") await head(page, n).click();
  await expect(head(page, n)).toHaveAttribute("aria-expanded", "true");
}
const kind = (page: Page, n: number, k: "Review" | "Explain") =>
  page
    .getByRole("group", { name: `Kind of profile ${n}` })
    .getByRole("button", { name: k, exact: true })
    .click();

async function connect(page: Page) {
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  // The profiles Review, Over-engineering, Security, and Explain.
  await addOwnProfiles(page);
  await control("state", {});
  await row(page).click();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(TITLE);
}

const openSettings = (page: Page) => page.getByRole("button", { name: "Settings" }).click();
const closeSettings = (page: Page) => page.getByRole("button", { name: "Close the settings" }).click();
// A reload keeps the settings URL, so Settings opens again by itself (plan pr-view-v4 section 5).
async function reloadSettings(page: Page) {
  await page.reload();
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
}

// Autosave: the status names the save. A text field saves when it loses focus or after a pause.
const saved = (page: Page) => expect(status(page)).toHaveText(SAVED);

// The names of the profile radios in the review brief. Esc closes the brief again.
async function briefNames(page: Page) {
  await page.keyboard.press("Shift+R");
  await expect(page.getByLabel("Your note")).toBeFocused();
  const radios = page.locator("#brief").getByRole("radio");
  const out = await radios.evaluateAll((els) => els.map((e) => e.closest("label")?.querySelector("span")?.textContent ?? ""));
  await page.keyboard.press("Escape");
  await expect(page.locator("#brief")).toHaveCount(0);
  return out;
}

// Saves the variants of one profile through the app API of the open page, then reloads it and opens the PR again.
async function setVariants(page: Page, id: string, variants: string[]) {
  const status = await page.evaluate(
    async ([id, variants]) => {
      const headers = {
        "X-RL-Session": document.querySelector<HTMLMetaElement>('meta[name="rl-session"]')?.content ?? "",
        "Content-Type": "application/json",
      };
      const s = (await (await fetch("/api/settings", { headers })).json()) as { baseUrl: string; profiles: { id: string }[] };
      const profiles = s.profiles.map((p) => (p.id === id ? { ...p, variants } : p));
      return (await fetch("/api/settings", { method: "PUT", headers, body: JSON.stringify({ baseUrl: s.baseUrl, profiles }) })).status;
    },
    [id, variants] as const,
  );
  expect(status).toBe(200);
  await page.reload();
  await row(page).click();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(TITLE);
}

type SavedProfile = {
  id: string;
  name: string;
  note: string;
  advisorInReviews?: boolean;
  prompt?: string;
  skills?: string[];
  alwaysSkills?: string[];
  mcp?: unknown;
  model?: string | null;
  effort?: string | null;
  reviewer?: unknown;
  verifier: { outcome?: string };
  languageChecks?: boolean;
  variants?: string[];
};
async function settingsApi(request: APIRequestContext) {
  return (await (await request.get(`${APP}/api/settings`)).json()) as { checkSeconds: number; profiles: SavedProfile[] };
}

async function runs(request: APIRequestContext) {
  const prs = (await (await request.get(`${APP}/api/prs`)).json()) as { id: number; title: string }[];
  const id = prs.find((p) => p.title === TITLE)?.id;
  return (await (await request.get(`${APP}/api/prs/${id}/runs`)).json()) as { profile: string; kind: string }[];
}

// Remove asks first. The dialog names the profile.
async function removeProfile(page: Page, name: string) {
  await page.getByRole("button", { name: `Remove ${name}` }).click();
  const ask = page.getByRole("dialog", { name: `Remove ${name}?` });
  await ask.getByRole("button", { name: "Remove profile" }).click();
  await expect(ask).toHaveCount(0);
}

test("the check interval persists after a reload", async ({ page, request }) => {
  await connect(page);
  await openSettings(page);
  const every = page.getByLabel("Check for new activity");
  await expect(every).toHaveValue("60");
  await expect(every.locator("option")).toHaveText([
    "Every 30 seconds",
    "Every minute",
    "Every 2 minutes",
    "Every 5 minutes",
    "Every 10 minutes",
    "Every 15 minutes",
  ]);
  await every.selectOption({ label: "Every 5 minutes" });
  await expect.poll(async () => (await settingsApi(request)).checkSeconds).toBe(300);
  await reloadSettings(page);
  await expect(page.getByLabel("Check for new activity")).toHaveValue("300");
});

test("a renamed profile shows in the brief and in the run labels; a run keeps the name it started with", async ({ page }) => {
  await connect(page);
  await openSettings(page);
  const name = field(page, "Name", 1);
  await expect(name).toHaveValue("Review");
  await name.fill("Correctness");
  await name.blur();
  await saved(page);
  await closeSettings(page);
  // The Review button names no profile. The brief holds the pick and its Edit link.
  await expect(reviewButton(page)).toHaveText("Review");

  await page.keyboard.press("Shift+R");
  await expect(page.getByRole("radio", { name: /^Correctness/ })).toBeChecked();
  await expect(page.locator("#brief").getByRole("link", { name: "Edit Correctness" })).toBeVisible();
  await page.getByLabel("Your note").press("Control+Enter");
  await expect(runRow(page)).toHaveAttribute("data-run-state", "done", { timeout: RUN_MS });
  await page.keyboard.press("3");
  await expect(runLog(page)).toContainText("Correctness profile");
  await page.keyboard.press("Escape");
  await expect(runLog(page)).toBeHidden();

  // The brief follows a second rename at once. The finished run keeps its first name and its explain flag.
  await openSettings(page);
  await field(page, "Name", 1).fill("Logic");
  await kind(page, 1, "Explain");
  await saved(page);
  await closeSettings(page);
  // The brief lists the review profiles, plus the chosen profile, which is now an Explain profile (settings-redesign.md question 3).
  expect(await briefNames(page)).toEqual(["Logic", "Over-engineering", "Security"]);
  await expect(runRow(page)).toContainText("Correctness profile");
  await page.keyboard.press("3");
  await expect(runLog(page)).toContainText("Correctness profile");
  await page.keyboard.press("Escape");
  await page.locator("#nav-runs").click();
  await expect(row(page)).toContainText("Correctness:");
});

test("autosave: each change persists without a Save button, also after a reload; an invalid name stays unsaved", async ({
  page,
  request,
}) => {
  await connect(page);
  await openSettings(page);
  await expect(page.getByRole("button", { name: "Save profiles" })).toHaveCount(0);
  await expect(page.getByText("Changes save by themselves.")).toBeVisible();
  // A text field saves about one second after the last key, without a blur.
  await field(page, "Note", 1).fill("Typed note");
  await saved(page);
  expect((await settingsApi(request)).profiles[0]?.note).toBe("Typed note");

  // An empty name shows its error and stays unsaved. The note of the same profile still saves.
  await openProfile(page, 2);
  await field(page, "Name", 2).fill("");
  await expect(page.getByText("Enter a name.")).toBeVisible();
  await expect(field(page, "Name", 2)).toHaveAttribute("aria-invalid", "true");
  await expect(status(page)).toHaveText("A marked field is not saved. Fix it to save it.");
  await field(page, "Note", 2).fill("Kept while the name is empty");
  await field(page, "Note", 2).blur();
  await expect.poll(async () => (await settingsApi(request)).profiles[1]?.note).toBe("Kept while the name is empty");
  expect((await settingsApi(request)).profiles[1]?.name).toBe("Over-engineering");
  // The closed row names the unsaved field.
  await openProfile(page, 1);
  await expect(page.locator("#profile-1-about")).toContainText("A marked field is not saved.");
  await expect(status(page)).toHaveText("A marked field is not saved. Fix it to save it.");
  await openProfile(page, 2);
  await expect(field(page, "Name", 2)).toHaveValue("");

  // Closing the settings sends a waiting change at once.
  await field(page, "Name", 2).fill("Simplify");
  await closeSettings(page);
  await expect.poll(async () => (await settingsApi(request)).profiles[1]?.name).toBe("Simplify");

  await page.reload();
  await openSettings(page);
  await expect(field(page, "Note", 1)).toHaveValue("Typed note");
  await openProfile(page, 2);
  await expect(field(page, "Name", 2)).toHaveValue("Simplify");
  await expect(field(page, "Note", 2)).toHaveValue("Kept while the name is empty");
});

test("an added profile appears in the brief, and a removed one disappears after a confirm", async ({ page, request }) => {
  await connect(page);
  await openSettings(page);
  await page.getByRole("button", { name: "Add profile" }).click();
  // A new profile saves at once, so it starts valid. Its name is selected, so typing replaces it.
  const name = field(page, "Name", 5);
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("New profile");
  await saved(page);
  await page.keyboard.type("API review");
  await field(page, "Note", 5).fill("Public API and compatibility");
  // A label also holds the text of its textarea, so the prompt goes by its accessible name.
  const prompt = page.getByRole("textbox", { name: "Prompt of profile 5", exact: true });
  await expect(prompt).toHaveValue("Find defects in the change: wrong logic, missed edge cases, and effects on callers outside the diff.");
  await prompt.fill("Check the public API for breaking changes.");
  await prompt.blur();
  await saved(page);

  // Remove asks first. Cancel keeps the profile; the dialog gives the focus back to the button.
  const remove = page.getByRole("button", { name: "Remove Over-engineering" });
  await remove.click();
  const ask = page.getByRole("dialog", { name: "Remove Over-engineering?" });
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toHaveCount(0);
  await expect(remove).toBeFocused();
  await removeProfile(page, "Over-engineering");
  await expect(page.getByRole("button", { name: "Remove Security" })).toBeFocused();
  await saved(page);
  expect(await names(page)).toEqual(["Review", "Security", "Explain", "API review"]);
  await expect
    .poll(async () => (await settingsApi(request)).profiles.map((p) => [p.id, p.name]))
    .toEqual([
      ["general", "Review"],
      ["security", "Security"],
      ["explain", "Explain"],
      ["new-profile", "API review"],
    ]);
  await closeSettings(page);
  // Explain has its own page, so the brief does not list it.
  expect(await briefNames(page)).toEqual(["Review", "Security", "API review"]);
});

test("reset brings back the two shipped profiles", async ({ page, request }) => {
  await connect(page);
  await openSettings(page);
  await field(page, "Name", 1).fill("Mine");
  await removeProfile(page, "Explain");
  await saved(page);
  expect(await names(page)).toEqual(["Mine", "Over-engineering", "Security"]);

  const reset = page.getByRole("button", { name: "Reset to shipped profiles" });
  await reset.click();
  const question = page.getByRole("group", { name: /^Replace all profiles with the shipped profiles\?/ });
  await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
  // Esc closes only the question. The settings stay open.
  await page.keyboard.press("Escape");
  await expect(question).toHaveCount(0);
  await expect(reset).toBeFocused();
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();

  await reset.click();
  await question.getByRole("button", { name: "Reset profiles" }).click();
  await expect(question).toHaveCount(0);
  await expect.poll(() => names(page)).toEqual(SHIPPED);
  expect((await settingsApi(request)).profiles.map((p) => p.name)).toEqual(SHIPPED);
  await closeSettings(page);
  // One review profile: the brief has no profile picker (docs/plans/review-v2/spec.md section 1.1). Explain has its own page.
  expect(await briefNames(page)).toEqual([]);
});

// docs/plans/settings-redesign.md 3.1: a closed profile shows its header, its badges, and one summary line, and mounts no editor.
test("one profile is open at a time; the header opens and closes a profile by keyboard, and a closed row shows its kind and summary", async ({
  page,
}) => {
  await connect(page);
  await openSettings(page);
  await expect(head(page, 1)).toHaveAttribute("aria-expanded", "true");
  for (const n of [2, 3, 4]) await expect(head(page, n)).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("[id^='profile-'][id$='-editor']")).toHaveCount(1);
  await expect(field(page, "Name", 2)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Duplicate Over-engineering" })).toBeVisible();
  // Over-engineering is a profile of the user. Explain is a shipped Explain profile.
  await expect(page.locator("#profile-1-badges")).toHaveText("Review Yours");
  await expect(page.locator("#profile-3-badges")).toHaveText("Explain Shipped");
  await expect(page.locator("#profile-1-about")).toContainText("What to delete or simplify Runs with ");
  await expect(head(page, 2)).toHaveAccessibleDescription(/^Review Yours What to delete or simplify Runs with /);
  await expect(page.locator("#profile-0-status")).toHaveText("Shipped profile. It gets each shipped update.");

  // The open editor above closes, and the header stays in view with the focus.
  await head(page, 4).focus();
  await page.keyboard.press("Enter");
  await expect(head(page, 4)).toHaveAttribute("aria-expanded", "true");
  await expect(head(page, 1)).toHaveAttribute("aria-expanded", "false");
  await expect(head(page, 4)).toBeFocused();
  await expect(head(page, 4)).toBeInViewport();
  await expect(field(page, "Name", 4)).toHaveValue("Explain");
  await expect(page.getByRole("group", { name: "Kind of profile 4" }).getByRole("button", { name: "Explain" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("group", { name: "Checks of profile 4" })).toHaveCount(0);
  await page.keyboard.press("Space");
  await expect(head(page, 4)).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("[id^='profile-'][id$='-editor']")).toHaveCount(0);

  // Duplicate opens the copy, so its name takes the focus.
  await page.getByRole("button", { name: "Duplicate Security" }).click();
  await expect(field(page, "Name", 4)).toBeFocused();
  await expect(field(page, "Name", 4)).toHaveValue("Security copy");
  await expect(head(page, 4)).toHaveAttribute("aria-expanded", "true");
  await saved(page);
});

// serve.ts gives the app a synthetic Claude Code config folder with the user skill test-check and the plugin skill e2e-plugin:style.
test("skills picked in the dialog save at once and are copied into the run folder", async ({ page, request }) => {
  await connect(page);
  await openSettings(page);
  await openAdvanced(page, 1);
  const chips = page.getByRole("list", { name: "Skills of profile 1" });
  await expect(chips).toHaveCount(0);
  await page.getByRole("button", { name: "Choose… skills of profile 1" }).click();
  const dialog = page.getByRole("dialog", { name: "Skills of Review" });
  await expect(dialog.getByText("Finds changed code without a test.")).toBeVisible();
  await expect(dialog.getByText("Plugin 1.2.0 · Checks the naming style.")).toBeVisible();
  // Search narrows the list. Select all then picks only the shown skills.
  await dialog.getByRole("searchbox", { name: "Search skills" }).fill("naming");
  // One row: the skill box and its Always use box.
  await expect(dialog.getByRole("checkbox")).toHaveCount(2);
  await dialog.getByRole("button", { name: "Select all shown" }).click();
  await expect(dialog.getByRole("checkbox", { name: /^style e2e-plugin:style/ })).toBeChecked();
  await dialog.getByRole("searchbox", { name: "Search skills" }).fill("");
  await dialog.getByRole("checkbox", { name: /^test-check test-check/ }).check();
  await expect(dialog.getByRole("status")).toHaveText("2 of 2 chosen");
  await dialog.getByRole("button", { name: "Clear" }).click();
  await expect(dialog.getByRole("status")).toHaveText("0 of 2 chosen");
  await dialog.getByRole("checkbox", { name: /^test-check test-check/ }).check();
  await dialog.getByRole("checkbox", { name: /^style e2e-plugin:style/ }).check();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("button", { name: "Choose… skills of profile 1" })).toBeFocused();
  await expect(chips.getByRole("listitem")).toHaveText(["test-check", "style"]);
  await saved(page);
  await expect.poll(async () => (await settingsApi(request)).profiles[0]?.skills).toEqual(["test-check", "e2e-plugin:style"]);
  await closeSettings(page);

  await control("claude", { stream: "tree", hang: true });
  await page.keyboard.press("Shift+R");
  await page.getByLabel("Your note").press("Control+Enter");
  await expect(runLine(page)).toContainText("Finding problems…", { timeout: RUN_MS });
  await expect.poll(runSkills, { timeout: RUN_MS }).toEqual(["e2e-plugin+style/SKILL.md", "test-check/SKILL.md", "test-check/notes.md"]);
  await runLine(page).getByRole("button", { name: "Cancel" }).click();
  await expect(runRow(page)).toHaveAttribute("data-run-state", "cancelled", { timeout: RUN_MS });
});

test("an Always use skill shows on its chip, goes first, and blocks the review while it is missing", async ({ page, request }) => {
  const ALWAYS_ERROR =
    "Skill test-check is marked Always use, but it is not found. Enable the plugin again, or remove the Always use mark in Settings > Review profiles.";
  await connect(page);
  await openSettings(page);
  await openAdvanced(page, 1);
  await page.getByRole("button", { name: "Choose… skills of profile 1" }).click();
  const dialog = page.getByRole("dialog", { name: "Skills of Review" });
  // Every row has the mark, as its own box outside the row label. It stays disabled until the skill is ticked.
  const mark = dialog.getByRole("checkbox", { name: "Always use test-check" });
  await expect(
    dialog.getByText("A ticked skill is read when it applies to the change. Always use reads it first in every run."),
  ).toBeVisible();
  await expect(mark).toBeDisabled();
  await expect(mark).toHaveAccessibleDescription("Tick the skill first.");
  await dialog.getByRole("checkbox", { name: /^test-check test-check/ }).check();
  await mark.check();
  // Ticking off the skill also clears its mark.
  await dialog.getByRole("checkbox", { name: /^test-check test-check/ }).uncheck();
  await expect(mark).toBeDisabled();
  await expect(mark).not.toBeChecked();
  await dialog.getByRole("checkbox", { name: /^test-check test-check/ }).check();
  await expect(mark).not.toBeChecked();
  await dialog.getByRole("checkbox", { name: /^style e2e-plugin:style/ }).check();
  await mark.check();
  await expect(dialog.getByRole("checkbox", { name: /^test-check test-check/ })).toBeChecked();
  await expect(dialog.locator("label label")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Done" }).click();
  const chips = page.getByRole("list", { name: "Skills of profile 1" });
  await expect(chips.getByRole("listitem")).toHaveText(["test-check · Always", "style"]);
  await saved(page);
  await expect
    .poll(async () => (await settingsApi(request)).profiles[0])
    .toMatchObject({ skills: ["test-check", "e2e-plugin:style"], alwaysSkills: ["test-check"] });
  await closeSettings(page);

  // The run row and the run log mark the skill.
  await control("claude", { stream: "tree", hang: true });
  await page.keyboard.press("Shift+R");
  await page.getByLabel("Your note").press("Control+Enter");
  await expect(runLine(page)).toContainText("Finding problems…", { timeout: RUN_MS });
  await expect
    .poll(async () => (await runAgents())?.["rl-main"] ?? "", { timeout: RUN_MS })
    .toContain(
      "Before you start, read ./skills/test-check/SKILL.md and follow it for the whole run.\nThis skill adds checks. It does not remove the task, the rules, or the output format above.\nThe user chose these skills: ./skills/e2e-plugin+style/SKILL.md.",
    );
  await expect(runRow(page).locator("[data-run-skills]")).toHaveText("Skills: test-check (always), e2e-plugin:style");
  await runLine(page).getByRole("button", { name: "Cancel" }).click();
  await expect(runRow(page)).toHaveAttribute("data-run-state", "cancelled", { timeout: RUN_MS });
  const before = (await runs(request)).length;

  // The skill goes away after the brief read the skills list. The server refuses the start and stores no run.
  await page.keyboard.press("Shift+R");
  const brief = page.locator("#brief");
  await expect(brief.getByRole("button", { name: "Start review" })).toBeEnabled();
  await testCheckSkill(false);
  await brief.getByRole("button", { name: "Start review" }).click();
  await expect(brief.locator("#brief-refusal")).toContainText(`The review did not start: ${ALWAYS_ERROR}`);
  expect((await runs(request)).length).toBe(before);
  await page.keyboard.press("Escape");
  await expect(brief).toHaveCount(0);

  // A new brief reads the skills list again. It names the skill, and Start stays disabled.
  await page.keyboard.press("Shift+R");
  await expect(brief.locator("#brief-foot")).toHaveText(ALWAYS_ERROR);
  await expect(brief.getByRole("button", { name: "Start review" })).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  await openSettings(page);
  // settings-redesign.md 3.2: Skills stay in view, and the chip names the missing skill.
  await expect(chips.getByRole("listitem")).toHaveText(["test-check · Always, not found", "style"]);
});

// serve.ts gives the app a Claude config with the user MCP server fake-docs and the plugin server e2e-plugin:docs. Both run tests/support/fake-mcp.ts.
test("an MCP server picked in the dialog gets only its ticked tools in the run", async ({ page, request }) => {
  await connect(page);
  await openSettings(page);
  await openAdvanced(page, 1);
  await page.getByRole("button", { name: "Choose… MCP servers of profile 1" }).click();
  const dialog = page.getByRole("dialog", { name: "MCP servers of Review" });
  await expect(dialog.getByRole("checkbox", { name: /^e2e-plugin:docs Local command, plugin e2e-plugin$/ })).toBeVisible();
  await dialog.getByRole("checkbox", { name: /^fake-docs Local command/ }).check();
  const tools = page.getByRole("group", { name: "Tools of fake-docs" });
  // Only the tools with readOnlyHint true start ticked. The list starts the server process, so a loaded runner needs more than 5 s.
  await expect(tools.getByRole("checkbox", { name: /^search / })).toBeChecked({ timeout: 20_000 });
  await expect(tools.getByRole("checkbox", { name: /^lookup / })).toBeChecked();
  // delete_item says readOnlyHint false: the safety rule blocks it.
  const del = tools.getByRole("checkbox", { name: /^delete_item / });
  await expect(del).not.toBeChecked();
  await expect(del).toBeDisabled();
  await expect(tools.getByText("Blocked: the server marks this tool as able to change data.")).toHaveCount(1);
  // note_tool has no hint: a tick asks first.
  const note = tools.getByRole("checkbox", { name: /^note_tool / });
  await expect(note).not.toBeChecked();
  await expect(tools.getByText("May change data. PR Review Inbox cannot check this.")).toHaveCount(1);
  const ask = page.getByRole("dialog", { name: "Allow note_tool?" });
  await note.click();
  await expect(ask).toContainText(
    "note_tool on fake-docs has no read-only mark. PR Review Inbox cannot check what it does. Allow it in runs of this profile?",
  );
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toHaveCount(0);
  await expect(note).not.toBeChecked();

  // Clear unticks every tool. Select all ticks the read-only tools at once and asks once for the unmarked one. Blocked stays off.
  const clear = tools.getByRole("button", { name: "Clear tools of fake-docs" });
  const all = tools.getByRole("button", { name: "Select all tools of fake-docs" });
  await clear.click();
  await expect(tools.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await expect(tools).toContainText("No tool is ticked. Runs skip this server.");
  await all.click();
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(tools.getByRole("checkbox", { checked: true })).toHaveCount(2);
  await expect(tools.getByRole("checkbox", { name: /^search / })).toBeChecked();
  await expect(tools.getByRole("checkbox", { name: /^lookup / })).toBeChecked();
  await expect(note).not.toBeChecked();
  await clear.click();
  await all.click();
  await ask.getByRole("button", { name: "Allow in runs" }).click();
  await expect(tools.getByRole("checkbox", { checked: true })).toHaveCount(3);
  await expect(note).toBeChecked();
  await expect(del).not.toBeChecked();
  await expect(tools.getByText("bad.name")).toHaveCount(0);
  await tools.getByRole("checkbox", { name: /^lookup / }).uncheck();
  await expect(page.getByText("E2E-MCP-SECRET")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("list", { name: "MCP servers of profile 1" })).toHaveText("fake-docs (2 tools)");
  await saved(page);
  await expect
    .poll(async () => (await settingsApi(request)).profiles[0]?.mcp)
    .toEqual([{ server: "fake-docs", tools: ["search", "note_tool"] }]);
  await closeSettings(page);

  await control("claude", { stream: "tree", hang: true });
  await page.keyboard.press("Shift+R");
  await page.getByLabel("Your note").press("Control+Enter");
  await expect(runLine(page)).toContainText("Finding problems…", { timeout: RUN_MS });
  // The record of this run names the picked tool. Then both its mcp.json and its argv are current.
  await expect
    .poll(async () => (await runMcp())?.allowed?.split(",").includes("mcp__fake-docs__search") ?? false, { timeout: RUN_MS })
    .toBe(true);
  const run = await runMcp();
  expect(run?.servers).toContain("fake-docs");
  expect(run?.allowed?.split(",")).toEqual(expect.arrayContaining(["mcp__fake-docs__search", "mcp__fake-docs__note_tool"]));
  expect(run?.allowed).not.toContain("mcp__fake-docs__lookup");
  // A run with subagents also denies the Agent model and effort parameters (AGENT_PARAM_DENY).
  const mcpDenied = run?.denied?.split(",").filter((r) => !r.startsWith("Agent("));
  expect(mcpDenied?.sort()).toEqual(["mcp__fake-docs__delete_item", "mcp__fake-docs__lookup"]);
  await runLine(page).getByRole("button", { name: "Cancel" }).click();
  await expect(runRow(page)).toHaveAttribute("data-run-state", "cancelled", { timeout: RUN_MS });
});

// docs/plans/review-v2/claude-connectors.md section 7. The fake CLI answers mcp_status with CONNECTOR_STATUS of
// tests/support/review-fixture.ts: "claude.ai Example Docs" is connected, "claude.ai Example Tracker" needs a sign-in.
test("a claude.ai connector picked in the dialog gets only its ticked tools in the run", async ({ page, request }) => {
  await connect(page);
  await openSettings(page);
  await openAdvanced(page, 1);
  // A failed listing shows the reason. Check again lists the connectors again.
  await control("claude", { stream: "tree", mcpStatus: [{ servers: [] }] });
  await page.getByRole("button", { name: "Choose… MCP servers of profile 1" }).click();
  const dialog = page.getByRole("dialog", { name: "MCP servers of Review" });
  await expect(dialog).toContainText("Could not list your claude.ai connectors: Claude Code sent an unknown status reply.", {
    timeout: 20_000,
  });
  await control("claude", { stream: "tree" });
  await dialog.getByRole("button", { name: "Check again claude.ai connectors" }).click();
  const connectors = dialog.getByRole("list", { name: "claude.ai connectors" });
  await expect(connectors.getByRole("checkbox")).toHaveCount(2, { timeout: 20_000 });
  await expect(dialog).not.toContainText("Could not list your claude.ai connectors");
  await expect(dialog).toContainText("From your claude.ai account. Claude Code connects them with your login.");

  // A connector that needs a sign-in says how, and has no pick and no tools.
  const tracker = connectors.getByRole("checkbox", { name: /^claude\.ai Example Tracker claude\.ai connector/ });
  await expect(tracker).toBeDisabled();
  await expect(connectors).toContainText(
    'Sign in first: run /mcp in Claude Code, or claude mcp login "claude.ai Example Tracker". Then select Check again.',
  );
  await expect(dialog.getByRole("group", { name: "Tools of claude.ai Example Tracker" })).toHaveCount(0);

  await connectors.getByRole("checkbox", { name: /^claude\.ai Example Docs claude\.ai connector$/ }).check();
  const tools = dialog.getByRole("group", { name: "Tools of claude.ai Example Docs" });
  // The tools come with the connector list. Only search has readOnlyHint true, so it starts ticked.
  await expect(tools.getByRole("checkbox")).toHaveCount(3);
  await expect(tools.getByRole("checkbox", { name: /^search / })).toBeChecked();
  const create = tools.getByRole("checkbox", { name: /^create_page / });
  await expect(create).not.toBeChecked();
  await expect(create).toBeDisabled();
  const lookup = tools.getByRole("checkbox", { name: /^lookup / });
  await expect(lookup).not.toBeChecked();
  const ask = page.getByRole("dialog", { name: "Allow lookup?" });
  await lookup.click();
  await expect(ask).toContainText(
    "lookup on claude.ai Example Docs has no read-only mark. PR Review Inbox cannot check what it does. Allow it in runs of this profile?",
  );
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toHaveCount(0);
  await expect(lookup).not.toBeChecked();
  // No connector URL, connector ID, user server, or header reaches the page.
  await expect(page.getByText(/E2E-CONNECTOR|E2E-USER-URL|E2E-HEADER-SECRET|remote-docs|complete_authentication/)).toHaveCount(0);
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("list", { name: "MCP servers of profile 1" })).toHaveText("claude.ai Example Docs (1 tool)");
  await saved(page);
  await expect
    .poll(async () => (await settingsApi(request)).profiles[0]?.mcp)
    .toEqual([{ server: "claude_ai_Example_Docs", tools: ["search"] }]);
  await closeSettings(page);

  await control("claude", { stream: "tree", hang: true });
  await page.keyboard.press("Shift+R");
  await page.getByLabel("Your note").press("Control+Enter");
  await expect(runLine(page)).toContainText("Finding problems…", { timeout: RUN_MS });
  await expect
    .poll(async () => (await runMcp())?.allowed?.split(",").includes("mcp__claude_ai_Example_Docs__search") ?? false, {
      timeout: RUN_MS,
    })
    .toBe(true);
  const run = await runMcp();
  expect(run?.types?.claude_ai_Example_Docs).toBe("claudeai-proxy");
  const mcpDenied = run?.denied?.split(",").filter((r) => !r.startsWith("Agent("));
  expect(mcpDenied?.sort()).toEqual(["mcp__claude_ai_Example_Docs__create_page", "mcp__claude_ai_Example_Docs__lookup"]);
  await runLine(page).getByRole("button", { name: "Cancel" }).click();
  await expect(runRow(page)).toHaveAttribute("data-run-state", "cancelled", { timeout: RUN_MS });

  // The saved pick of a connector that now needs a sign-in, or that the account no longer has, shows as a gap after a reload.
  const proxy = { type: "claudeai-proxy", url: "https://connector.example.invalid/E2E-CONNECTOR-URL", id: "E2E-CONNECTOR-ID" };
  const signedOut = { name: "claude.ai Example Docs", scope: "claudeai", status: "needs-auth", config: proxy };
  await control("claude", { stream: "tree", mcpStatus: [{ mcpServers: [signedOut] }] });
  await openSettings(page);
  await reloadSettings(page);
  // settings-redesign.md 3.2: the MCP field stays in view, and its chip names the gap.
  const picks = page.getByRole("list", { name: "MCP servers of profile 1" });
  await expect(picks).toContainText("claude.ai Example Docs (", { timeout: 20_000 });
  await expect(picks).toContainText(", needs sign-in)", { timeout: 20_000 });
  await control("claude", { stream: "tree", mcpStatus: [{ mcpServers: [] }] });
  await reloadSettings(page);
  await expect(picks).toContainText("claude_ai_Example_Docs (", { timeout: 20_000 });
  await expect(picks).toContainText(", not found", { timeout: 20_000 });
});

test("Copy tools and switches asks first, then gives every profile the skills, MCP servers, refuted findings choice, and copied switches in one save that a reload keeps", async ({
  page,
  request,
}) => {
  const SETUP = {
    skills: ["test-check", "e2e-plugin:style"],
    alwaysSkills: ["test-check"],
    mcp: [{ server: "fake-docs", tools: ["search", "lookup"] }],
  };
  const puts: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "PUT" && r.url() === `${APP}/api/settings`) puts.push(r.url());
  });
  await connect(page);
  await openSettings(page);
  await openAdvanced(page, 1);
  await page.getByRole("button", { name: "Choose… skills of profile 1" }).click();
  const skills = page.getByRole("dialog", { name: "Skills of Review" });
  await skills.getByRole("checkbox", { name: /^test-check test-check/ }).check();
  await skills.getByRole("checkbox", { name: /^style e2e-plugin:style/ }).check();
  await skills.getByRole("checkbox", { name: "Always use test-check" }).check();
  await skills.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Choose… MCP servers of profile 1" }).click();
  const servers = page.getByRole("dialog", { name: "MCP servers of Review" });
  await servers.getByRole("checkbox", { name: /^fake-docs Local command/ }).check();
  await expect(page.getByRole("group", { name: "Tools of fake-docs" }).getByRole("checkbox", { checked: true })).toHaveCount(2);
  await servers.getByRole("button", { name: "Done" }).click();
  await saved(page);
  await expect.poll(async () => (await settingsApi(request)).profiles[0]).toMatchObject(SETUP);
  const outcome = page.getByRole("radiogroup", { name: "Refuted findings of profile 1" });
  await expect(outcome.getByRole("radio", { name: "Hide" })).toBeChecked();
  await outcome.getByText("Show last", { exact: true }).click();
  await expect(outcome.getByRole("radio", { name: "Show last" })).toBeChecked();
  await expect(page.getByText("A refuted finding stays last in its group, with the reason of the check.", { exact: false })).toBeVisible();
  await saved(page);
  await expect.poll(async () => (await settingsApi(request)).profiles[0]?.verifier.outcome).toBe("demote");

  // The dialog names each profile that changes. Cancel changes nothing and gives the focus back.
  const copy = page.getByRole("button", { name: "Copy tools and switches to other profiles… from profile 1" });
  await expect(copy).toHaveAccessibleDescription(`Copies ${COPY_WORDS} of this profile.`);
  await copy.click();
  const ask = page.getByRole("dialog", { name: `Copy ${COPY_WORDS} of Review?` });
  await expect(ask).toContainText(
    "Review has 2 skills and 1 MCP server. Refuted findings: Show last. Show low-confidence findings: on. Each profile in the list gets the same choices, with the Always use marks and the tools. This replaces its current choices.",
  );
  await expect(ask.getByRole("list", { name: "Profiles that change" }).getByRole("listitem")).toHaveText([
    "Over-engineering",
    "Security",
    "Explain",
  ]);
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toHaveCount(0);
  await expect(copy).toBeFocused();
  await openProfile(page, 4);
  await openAdvanced(page, 4);
  await expect(page.getByRole("list", { name: "Skills of profile 4" })).toHaveCount(0);
  await openProfile(page, 1);
  await openAdvanced(page, 1);

  const before = puts.length;
  await copy.click();
  await ask.getByRole("button", { name: "Copy to 3 profiles" }).click();
  await expect(ask).toHaveCount(0);
  await expect(status(page)).toHaveText(`Saved. 3 profiles got ${COPY_WORDS} of Review.`);
  expect(puts.length - before).toBe(1);
  expect((await settingsApi(request)).profiles.map((p) => p.verifier.outcome)).toEqual(["demote", "demote", "demote", "demote"]);
  expect((await settingsApi(request)).profiles.map((p) => ({ skills: p.skills, alwaysSkills: p.alwaysSkills, mcp: p.mcp }))).toEqual([
    SETUP,
    SETUP,
    SETUP,
    SETUP,
  ]);
  // The next change gives the plain save text again.
  await openProfile(page, 4);
  await field(page, "Note", 4).fill("Explain note");
  await saved(page);

  await reloadSettings(page);
  for (const n of [2, 3, 4]) {
    await openProfile(page, n);
    await openAdvanced(page, n);
    await expect(page.getByRole("list", { name: `Skills of profile ${n}` }).getByRole("listitem")).toHaveText([
      "test-check · Always",
      "style",
    ]);
    await expect(page.getByRole("list", { name: `MCP servers of profile ${n}` })).toHaveText("fake-docs (2 tools)");
  }
  // Nothing left to copy: the dialog says so and changes nothing.
  await openProfile(page, 2);
  await openAdvanced(page, 2);
  await page.getByRole("button", { name: "Copy tools and switches to other profiles… from profile 2" }).click();
  const same = page.getByRole("dialog", { name: `Copy ${COPY_WORDS} of Over-engineering?` });
  await expect(same).toContainText(`The other profiles already have ${COPY_WORDS} of this profile.`);
  await same.getByRole("button", { name: "Close", exact: true }).first().click();
  await expect(same).toHaveCount(0);
});

test("Improve prompt shows a line diff of the proposal; Apply saves it for good, and Cancel or an error changes nothing", async ({
  page,
  request,
}) => {
  // The fake CLI adds this line to the current prompt (tests/support/fake-claude.ts echoImprove).
  const ADDED = "Echo: report each finding with its trigger.";
  await connect(page);
  await openSettings(page);
  // getByLabel misses a textarea: the label text then holds the textarea text too.
  const prompt = page.getByRole("textbox", { name: "Prompt of profile 1", exact: true });
  const before = await prompt.inputValue();
  const improve = page.getByRole("button", { name: "Improve prompt… of profile 1" });
  await expect(improve).toHaveAccessibleDescription("Proposes a clearer prompt. You see the changes before you apply them.");
  const dialog = page.getByRole("dialog", { name: "Improve the prompt of Review" });
  const goal = dialog.getByLabel("What should the prompt focus on? Optional.");
  const changes = dialog.getByRole("region", { name: "Changes to the prompt" });

  // A running proposal shows the progress line. The run has no built-in tool. Cancel closes the dialog and gives the focus back.
  await control("claude", { stream: "tree", hang: true });
  await improve.click();
  await goal.fill("C++ lifetime bugs in engine code");
  await dialog.getByRole("button", { name: "Start" }).click();
  await expect(dialog.getByRole("status")).toHaveText("Claude is writing a proposal…");
  await expect.poll(async () => (await runMcp())?.tools, { timeout: RUN_MS }).toBe("");
  expect((await runMcp())?.allowed).toBeNull();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(improve).toBeFocused();

  // The proposal shows as a line diff with its reasons. Cancel keeps the prompt.
  await control("claude", { stream: "tree" });
  await improve.click();
  await goal.fill("C++ lifetime bugs in engine code");
  await goal.press("Enter");
  await expect(changes.locator("[data-k='add']")).toHaveCount(1, { timeout: RUN_MS });
  await expect(changes.locator("[data-k='add']")).toContainText(ADDED);
  await expect(changes.locator("[data-k='del']")).toHaveCount(0);
  await expect(changes.locator("[data-k='same']")).toHaveCount(before.split("\n").length);
  await expect(dialog.getByRole("list", { name: "Reasons" }).getByRole("listitem")).toHaveText(["Echo: added the trigger rule."]);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(prompt).toHaveValue(before);
  expect((await settingsApi(request)).profiles[0]?.prompt).toBe(before);

  // An invalid result shows the error and offers Try again, but no Apply.
  await control("claude", { stream: "tree", improve: { prompt: "", reasons: [] } });
  await improve.click();
  await dialog.getByRole("button", { name: "Start" }).click();
  await expect(dialog.getByRole("alert")).toContainText("The proposal failed. The result does not match the proposal schema.", {
    timeout: RUN_MS,
  });
  await expect(dialog.getByRole("button", { name: "Apply" })).toHaveCount(0);

  // Try again gives a good proposal. Apply saves it at once, and a reload keeps it.
  await control("claude", { stream: "tree" });
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect(changes.locator("[data-k='add']")).toContainText(ADDED, { timeout: RUN_MS });
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Apply" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(prompt).toHaveValue(`${before}\n${ADDED}`);
  await saved(page);
  await expect.poll(async () => (await settingsApi(request)).profiles[0]?.prompt).toBe(`${before}\n${ADDED}`);
  await reloadSettings(page);
  await expect(prompt).toHaveValue(`${before}\n${ADDED}`);
});

test("the run setup saves model, effort, and reviewer agents; the run row and the log show the model and the effort", async ({
  page,
  request,
}) => {
  await connect(page);
  // Before any change, a run shows the shipped setup: the init event names the model, and the Review profile sends --effort medium.
  await page.keyboard.press("Shift+R");
  await page.getByLabel("Your note").press("Control+Enter");
  await expect(runRow(page)).toHaveAttribute("data-run-state", "done", { timeout: RUN_MS });
  await expect(runRow(page).locator("[data-run-setup]")).toHaveText("Model and effort: claude-haiku-5-5, medium effort");

  await openSettings(page);
  await openAdvanced(page, 1);
  // The run env names no model, so the default model and its effort are unknown. An alias has a known default effort.
  await expect(field(page, "Model", 1).locator("option").first()).toHaveText("Default");
  await expect(field(page, "Effort", 1).locator("option").first()).toHaveText("Default");
  await field(page, "Model", 1).selectOption("haiku");
  await expect(field(page, "Effort", 1).locator("option").first()).toHaveText("Default (medium)");
  await field(page, "Model", 1).selectOption("other");
  const id = page.getByLabel("Model ID of profile 1", { exact: true });
  await expect(id).toBeFocused();
  await id.fill("bad model");
  await expect(page.getByText("Enter a model name without spaces that starts with a letter or a digit.")).toBeVisible();
  await id.fill("claude-opus-5-5");
  await id.blur();
  // The server resolves the default effort for the full model ID of the profile too.
  await expect(field(page, "Effort", 1).locator("option").first()).toHaveText("Default (medium)");
  // xhigh, not the shipped high, so the run line of the next run differs from the first one.
  await field(page, "Effort", 1).selectOption("xhigh");
  await page.getByRole("radiogroup", { name: "Reviewer agents of profile 1" }).getByText("Always", { exact: true }).click();
  await expect(page.getByRole("radio", { name: "Always" }).first()).toBeChecked();
  await field(page, "Agent effort", 1).selectOption("low");
  await field(page, "Agent model", 1).selectOption("haiku");
  await saved(page);
  await expect
    .poll(async () => {
      const p = (await settingsApi(request)).profiles[0];
      return [p?.model, p?.effort, p?.reviewer];
    })
    .toEqual(["claude-opus-5-5", "xhigh", { model: "haiku", effort: "low", mode: "always" }]);
  // settings-redesign.md 3.4: the kind Explain hides the checks, the reviewer agents, and the check step. The stored values stay.
  await kind(page, 1, "Explain");
  await saved(page);
  await expect(page.getByRole("radiogroup", { name: "Reviewer agents of profile 1" })).toHaveCount(0);
  await expect(field(page, "Agent effort", 1)).toHaveCount(0);
  await expect(page.getByRole("radiogroup", { name: "Check step of profile 1" })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Checks of profile 1" })).toHaveCount(0);
  await expect(head(page, 1)).toHaveAccessibleDescription(/^Explain/);
  const stored = (await settingsApi(request)).profiles[0] as SavedProfile & { explain: boolean };
  expect([stored.explain, stored.reviewer]).toEqual([true, { model: "haiku", effort: "low", mode: "always" }]);
  await kind(page, 1, "Review");
  await expect(field(page, "Agent effort", 1)).toHaveValue("low");
  await expect(page.getByRole("radiogroup", { name: "Reviewer agents of profile 1" }).getByRole("radio", { name: "Always" })).toBeChecked();
  await saved(page);
  await closeSettings(page);

  // The brief shows the run setup of the profile before the run.
  await page.keyboard.press("Shift+R");
  await expect(page.locator("#brief-setup")).toHaveText(
    "Profile: claude-opus-5-5, xhigh effort. Reviewer agents: Always. No skills or MCP servers.",
  );
  await page.getByLabel("Your note").press("Control+Enter");
  // The fake CLI init event names claude-haiku-5-5, the model that ran. Only the new run has xhigh, so a slow start cannot match the
  // done row of the first run.
  await expect(runRow(page).locator("[data-run-setup]")).toHaveText("Model and effort: claude-haiku-5-5, xhigh effort", {
    timeout: RUN_MS,
  });
  await expect(runRow(page)).toHaveAttribute("data-run-state", "done", { timeout: RUN_MS });
  await page.keyboard.press("3");
  await expect(runLog(page).locator("footer [data-run-setup]")).toHaveText("Model and effort: claude-haiku-5-5, xhigh effort");
});

// The native scenario moves the PR head to a commit with native/hash.h, native/hash.cpp, and tools/check.py.
test("Language checks: on for Review and Security, saved at once, and a review run gives rl-main the lists of the changed languages", async ({
  page,
  request,
}) => {
  await connect(page);
  await control("state", { native: true });
  await openSettings(page);
  // settings-redesign.md 3.2: the language checklists wait in the closed fold "More checks", as in the review brief.
  const lang = field(page, LANG, 1);
  await expect(lang).toBeHidden();
  await openMoreChecks(page, 1);
  await expect(lang).toBeChecked();
  for (const [n, on] of [
    [2, false],
    [3, true],
  ] as const) {
    await openProfile(page, n);
    await openMoreChecks(page, n);
    await expect(field(page, LANG, n)).toBeChecked({ checked: on });
  }
  // settings-redesign.md 3.4: an Explain profile hides the checks, and so the language checklists too.
  await openProfile(page, 4);
  await expect(field(page, LANG, 4)).toHaveCount(0);
  await closeSettings(page);

  // The agents file exists only while the run runs, so the run hangs until the cancel.
  const review = async () => {
    await control("claude", { stream: "tree", hang: true });
    await page.keyboard.press("Shift+R");
    await page.getByLabel("Your note").press("Control+Enter");
    await expect(runLine(page)).toContainText("Finding problems…", { timeout: RUN_MS });
    await expect.poll(runAgents, { timeout: RUN_MS }).not.toBeNull();
    const prompts = (await runAgents()) as Record<string, string>;
    await runLine(page).getByRole("button", { name: "Cancel" }).click();
    await expect(runRow(page)).toHaveAttribute("data-run-state", "cancelled", { timeout: RUN_MS });
    return prompts;
  };
  const on = await review();
  // docs/plans/review-v2/design.md R8: the change is small, so the run gets no rl-reviewer. tests/review/jobs.test.ts covers its lists.
  expect(Object.keys(on)).toEqual(["rl-main"]);
  for (const prompt of Object.values(on)) {
    expect(prompt).toContain("\nC++ list:\n- lifetime: ");
    expect(prompt).toContain("\nPython list:\n- defaults: ");
    expect(prompt).not.toContain("\nC list:");
  }

  await openSettings(page);
  await openMoreChecks(page, 1);
  await lang.uncheck();
  await saved(page);
  await expect.poll(async () => (await settingsApi(request)).profiles[0]?.languageChecks).toBe(false);
  await reloadSettings(page);
  await expect(field(page, LANG, 1)).not.toBeChecked();
  await closeSettings(page);
  await row(page).click();
  const off = await review();
  for (const prompt of Object.values(off)) expect(prompt).not.toContain(" list:\n- ");
});

// The closed "Experimental" fold of each profile (src/web/settings/profiles.ts EXPERIMENTAL).
// ux-review S6: Basics stay in view. The Advanced fold of each profile holds the rarely changed controls.
test("Advanced: the fold starts closed with a summary, opens by keyboard, and names a field problem when closed", async ({
  page,
  request,
}) => {
  await connect(page);
  await openSettings(page);
  const fold = page.locator("#profile-0-advanced");
  const summary = fold.locator("summary");
  await expect(fold).not.toHaveAttribute("open");
  // settings-redesign.md 3.2: the fold holds Advisor, Check step, and Turn cap, and its summary names their values.
  await expect(summary).toHaveText("Advanced of profile 1: Advisor on except in PR reviews, Check step on, Turn cap 100");
  await expect(field(page, "Turn cap", 1)).toBeHidden();
  await expect(page.getByRole("radiogroup", { name: "Check step of profile 1" })).toBeHidden();
  // Model, Effort, Reviewer agents, Skills, MCP servers, and the context and cost switches stay in view.
  await expect(page.getByRole("button", { name: "Choose… skills of profile 1" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Choose… MCP servers of profile 1" })).toBeVisible();
  await expect(field(page, "Model", 1)).toBeVisible();
  await expect(page.getByRole("radiogroup", { name: "Reviewer agents of profile 1" })).toBeVisible();
  await expect(field(page, "Stacked PRs", 1)).toBeVisible();
  await expect(page.getByRole("group", { name: "Kind of profile 1" })).toBeVisible();
  await expect(page.getByRole("group", { name: "What the review reads of profile 1" })).toContainText("Public documentation");
  await expect(page.getByRole("group", { name: "What to check of profile 1" })).toBeVisible();
  // settings-redesign.md 3.6: a switch row shows a short chip. The full verdict sentence is its accessible description.
  const twice = page.getByRole("group", { name: /^Uses more of your .+ usage of profile 1$/ });
  await expect(twice).toContainText("Thorough review");
  await expect(twice).toContainText("Not measured.");
  // test-pass.md: the extra pass over the changed tests is on by default. Its row shows the recorded verdict.
  await expect(field(page, "Extra pass over changed tests", 1)).toBeChecked();
  await expect(twice).toContainText("Proven gain. Usage 1.29 times.");
  await expect(field(page, "Thorough review", 1)).toHaveAccessibleDescription(
    /the own review of a Build task run once\. It turns off What else\? and Extra pass over changed tests\. Not measured\./,
  );
  // The tooltip of the switch row shows the full help on hover.
  await field(page, "Thorough review", 1).hover();
  await expect(page.locator("[data-slot='tooltip-content']")).toContainText(
    "It turns off What else? and Extra pass over changed tests. Not measured.",
  );
  await page.mouse.move(0, 0);
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(fold).toHaveAttribute("open");
  await expect(field(page, "Turn cap", 1)).toBeVisible();
  // docs/plans/review-v2/advisor.md: the shipped reviews run without the advisor. The box saves, resets, and needs an advisor.
  const inReviews = field(page, "Also in PR reviews", 1);
  await expect(inReviews).not.toBeChecked();
  await expect(inReviews).toHaveAccessibleDescription(/used 58% less/);
  await inReviews.check();
  await saved(page);
  await expect.poll(async () => (await settingsApi(request)).profiles[0]?.advisorInReviews).toBe(true);
  await expect(summary).toContainText("Advisor on, Check step on");
  await page.getByRole("button", { name: "Reset advisor in PR reviews of profile 1 to the shipped value" }).click();
  await expect(inReviews).not.toBeChecked();
  await expect(inReviews).toBeFocused();
  await page.locator("#profile-0-advisor").selectOption({ label: "Off" });
  await expect(inReviews).toBeDisabled();
  await expect(summary).toContainText("Advisor off, Check step on");
  await page.getByRole("button", { name: "Reset advisor of profile 1 to the shipped value" }).click();
  await expect(inReviews).toBeEnabled();
  await saved(page);
  await field(page, "Turn cap", 1).fill("0");
  await summary.focus();
  await page.keyboard.press("Space");
  await expect(fold).not.toHaveAttribute("open");
  await expect(summary).toHaveText("Advanced of profile 1: a marked field is not saved");
  await expect(page.getByText("Enter a turn cap from", { exact: false })).toBeVisible();
});

test("Experimental: the fold starts closed, a switch saves its variant at once, and it is still on after a reload", async ({
  page,
  request,
}) => {
  await connect(page);
  await openSettings(page);
  const fold = page.locator("#profile-0-experimental");
  await expect(fold).not.toHaveAttribute("open");
  await expect(page.locator("#profile-0-spec-focus")).toBeHidden();
  // settings-redesign.md 3.6: "Show low-confidence findings" sits next to "Refuted findings" in the Check step, in the Advanced fold.
  const unsure = field(page, "Show low-confidence findings", 1);
  await expect(unsure).toBeHidden();
  await openAdvanced(page, 1);
  await expect(unsure).toBeVisible();
  await expect(unsure).toBeChecked();
  await expect(page.locator("#profile-0-show-unsure-help")).toContainText("Measured on 41 cases: gain not proven yet.");
  await fold.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(fold).toHaveAttribute("open");
  await expect(fold).toContainText("No switch here has a proven gain. Each chip shows the measured result.");
  await expect(fold).toContainText("Gain not proven yet.");
  expect(await fold.locator('input[type="checkbox"]').evaluateAll((els) => els.map((e) => e.id))).toEqual(
    ["what-else", "obligations", "spec-focus", "blind-spots"].map((v) => `profile-0-${v}`),
  );
  const spec = field(page, "Spec checks", 1);
  await expect(spec).not.toBeChecked();
  // The user decision of 2026-12-10: "Blind-spot checks" is off by default, and its help ends with its recorded verdict.
  await expect(field(page, "Blind-spot checks", 1)).not.toBeChecked();
  await expect(page.locator("#profile-0-blind-spots-help")).toContainText(
    "It can cost more. Not measured. No run has measured the gain of the new checks.",
  );
  await spec.check();
  await saved(page);
  await expect.poll(async () => (await settingsApi(request)).profiles[0]?.variants).toEqual(["show-unsure", "spec-focus", "test-pass"]);
  await expect(fold.locator("summary")).toContainText("Experimental (1 on)");
  await reloadSettings(page);
  await page.locator("#profile-0-experimental summary").click();
  await expect(field(page, "Spec checks", 1)).toBeChecked();
  await field(page, "Spec checks", 1).uncheck();
  await saved(page);
  await expect.poll(async () => (await settingsApi(request)).profiles[0]?.variants).toEqual(["show-unsure", "test-pass"]);
});

test("the brief lists the review profiles and names the switches that are on; Edit <profile> opens the settings at the checked profile, through the profile URL", async ({
  page,
}) => {
  await connect(page);
  // Two opt-in switches, two Experimental switches, and the hidden variant lists2.
  await setVariants(page, "security", ["blind-spots", "lists2", "spec-focus", "stack", "twice"]);
  await page.keyboard.press("Shift+R");
  const brief = page.locator("#brief");
  // The Edit link keeps its own name: the radio group is named "Profile" only.
  await expect(brief.getByRole("group", { name: "Profile", exact: true })).toBeVisible();
  await expect(brief.getByRole("link", { name: "Edit Review" })).toHaveAttribute("href", "/settings/profiles/general");
  // settings-redesign.md question 3: Explain has its own page, so the brief lists the review profiles only.
  await expect(brief.getByRole("radio")).toHaveCount(3);
  await expect(brief.getByRole("radio", { name: /^Explain/ })).toHaveCount(0);
  await brief.getByRole("radio", { name: /^Security/ }).check();
  // Security sets no effort flag. The hidden variant lists2 does not count.
  await expect(page.locator("#brief-setup")).toHaveText(
    "Profile: default model, default effort. Reviewer agents: Auto. No skills or MCP servers. Stacked PRs, Thorough review. 2 experimental switches.",
  );
  const edit = brief.getByRole("link", { name: "Edit Security" });
  await expect(edit).toHaveAttribute("href", "/settings/profiles/security");
  await edit.click();
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  await expect(page).toHaveURL(`${APP}/settings/profiles/security`);
  await expect(field(page, "Name", 3)).toBeFocused();
  await expect(field(page, "Name", 3)).toHaveValue("Security");
  await expect(field(page, "Name", 3)).toBeInViewport();
  await expect(head(page, 3)).toHaveAttribute("aria-expanded", "true");
  await expect(head(page, 1)).toHaveAttribute("aria-expanded", "false");
  // The settings opened another way start at the top, with the first profile open.
  await closeSettings(page);
  await openSettings(page);
  await expect(head(page, 1)).toHaveAttribute("aria-expanded", "true");
  await expect(field(page, "Name", 3)).toHaveCount(0);
});

test("every review start opens the brief first; Cancel and Esc start nothing; the brief preselects the last used profile (decision D2)", async ({
  page,
  request,
}) => {
  await connect(page);
  const brief = page.locator("#brief");
  const note = page.getByLabel("Your note");
  const setup = page.locator("#brief-setup");
  const radio = (name: string) => brief.getByRole("radio", { name: new RegExp(`^${name}`) });
  const lastUsed = brief.locator("label", { hasText: "Last used" });
  const stored = () => page.evaluate(() => localStorage.getItem("rl:last-profile"));

  // Review is one plain button: no profile name and no profile menu.
  await expect(reviewButton(page)).toHaveText("Review");
  await expect(page.locator("#review-btn-menu")).toHaveCount(0);

  // The Review button opens the brief with the run setup of the brief profile. Cancel starts nothing.
  await reviewButton(page).click();
  await expect(note).toBeFocused();
  await expect(setup).toHaveText("Profile: default model, medium effort. Reviewer agents: Auto. No skills or MCP servers.");
  // No stored brief and no profile used yet: the default profile, without the mark.
  await expect(radio("Review")).toBeChecked();
  await expect(lastUsed).toHaveCount(0);
  await brief.getByRole("button", { name: "Cancel" }).click();
  await expect(brief).toHaveCount(0);
  await expect(reviewButton(page)).toBeFocused();

  // r opens the brief. Esc closes it and starts nothing.
  await page.keyboard.press("r");
  await expect(note).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(brief).toHaveCount(0);
  expect(await runs(request)).toEqual([]);

  // A review on another PR used Security. This PR has no stored brief, so the brief preselects Security and marks it.
  await page.evaluate(() => localStorage.setItem("rl:last-profile", "security"));
  await page.keyboard.press("r");
  await expect(radio("Security")).toBeChecked();
  await expect(lastUsed).toHaveCount(1);
  await expect(lastUsed).toContainText("Security");
  await expect(lastUsed.locator("[title]")).toHaveAttribute("title", "The last profile you used on any pull request.");
  // Start stores the preselected profile first, so the run uses it. The started run sets the last used profile again.
  await page.evaluate(() => localStorage.removeItem("rl:last-profile"));
  await brief.getByRole("button", { name: "Start review" }).click();
  await expect(brief).toHaveCount(0);
  await expect(runRow(page)).toHaveAttribute("data-run-state", "done", { timeout: RUN_MS });
  expect((await runs(request)).map((r) => [r.kind, r.profile])).toEqual([["review", "security"]]);
  expect(await stored()).toBe("security");

  // A pick saves the brief profile at once. The mark stays on the preselected profile.
  await page.keyboard.press("r");
  await radio("Over-engineering").check();
  await expect(lastUsed).toContainText("Security");
  await page.keyboard.press("Escape");
  await expect(brief).toHaveCount(0);
  // The stored brief of this PR wins over the last used profile.
  await page.keyboard.press("r");
  await expect(radio("Over-engineering")).toBeChecked();
  await expect(lastUsed).toContainText("Over-engineering");
  await expect(lastUsed.locator("[title]")).toHaveAttribute("title", "The last profile you used on this pull request.");
  await page.keyboard.press("Escape");
  expect(await runs(request)).toHaveLength(1);
  expect(await stored()).toBe("security");
});

test("the settings section links mark the section in view: at once on a click, on scroll, and the last section at the end", async ({
  page,
}) => {
  await connect(page);
  await openSettings(page);
  const nav = page.getByRole("navigation", { name: "Settings sections" });
  const current = nav.locator("[aria-current='true']");
  // The settings scroll pane holds the sections.
  const pane = page.locator("section[aria-labelledby='h-connection']").locator("xpath=..");
  const settle = () =>
    expect
      .poll(async () => {
        const a = await pane.evaluate((e) => e.scrollTop);
        await page.waitForTimeout(150);
        return a === (await pane.evaluate((e) => e.scrollTop));
      })
      .toBe(true);
  await expect(current).toHaveCount(1);
  await expect(current).toHaveText("Review profiles");

  // A click marks its link at once. The scroll after it never moves the mark to another link.
  await nav.evaluate((el) => {
    const marks: string[] = [];
    Object.assign(window, { marks });
    new MutationObserver(() => {
      const t = el.querySelector("[aria-current='true']")?.textContent ?? "";
      if (marks.at(-1) !== t) marks.push(t);
    }).observe(el, { subtree: true, attributes: true, attributeFilter: ["aria-current"] });
  });
  await nav.getByRole("link", { name: "Task IDs" }).click();
  await expect(current).toHaveText("Task IDs");
  await expect(page.getByRole("heading", { name: "Task IDs" })).toBeFocused();
  await settle();
  expect(await page.evaluate(() => (window as unknown as { marks: string[] }).marks)).toEqual(["Task IDs"]);

  // Scroll: the end of the pane marks the last section, also when its heading cannot reach the top. The top marks the first.
  await pane.hover({ position: { x: 8, y: 8 } });
  await page.mouse.wheel(0, 50_000);
  await expect(current).toHaveText("Appearance");
  await page.mouse.wheel(0, -50_000);
  await expect(current).toHaveText("Review profiles");
  // A heading at the top of the pane marks its section, also when the section is short.
  await pane.evaluate((e) => {
    const h = document.getElementById("h-commands");
    if (h) e.scrollTop += h.getBoundingClientRect().top - e.getBoundingClientRect().top - 20;
  });
  await expect(current).toHaveText("Repository commands and rules");

  // A narrow window has no menu: the page header scrolls the links sideways and keeps the marked link in view.
  await page.setViewportSize({ width: 400, height: 800 });
  await pane.hover({ position: { x: 8, y: 8 } });
  await page.mouse.wheel(0, 50_000);
  await expect(current).toHaveText("Appearance");
  await expect(current).toBeInViewport({ ratio: 1 });
  await page.mouse.wheel(0, -50_000);
  await expect(current).toHaveText("Review profiles");
  await expect(current).toBeInViewport({ ratio: 1 });
});
