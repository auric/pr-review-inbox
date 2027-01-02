// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/suggested-checks.md sections 5 and 8 in the browser: Settings, "Suggested checks" of PROJ1/sample-repo-3.
// Runs against serve.ts only: the fake Bitbucket with three merged pull requests, and the fake Claude Code CLI.
import { expect, type Page, test } from "@playwright/test";
import type { RepoChecksDto } from "../../src/shared/dto";
import { type ClaudeScenario, control, E2E_TOKEN, FAKE_URL, openApp, runStdin, writes } from "./control";

const REPO = "PROJ1/sample-repo-3";
const OTHER = "PROJ1/sample-repo-2";
// A start waits for the git work and the process of the fake CLI.
const RUN_MS = 60_000;

const LOCK = "When a change takes a lock, check that each return path frees it.";
const DEFAULT = "When a new setting is read, check that an older file without the key gets the default.";
const point = (text: string, threads: number[]) => {
  const [, when = "", look = ""] = /^When (.*), check that (.*)\.$/.exec(text) ?? [];
  return { when, look, threads, why: "The comments ask for the same thing." };
};
const answers = (...texts: string[]): ClaudeScenario => ({
  stream: "tree",
  suggest: { checks: texts.map((t, i) => point(t, i % 2 ? [1, 3] : [1, 2])) },
});

const box = (page: Page, repo = REPO) => page.locator(`[data-instructions="${repo}"] [data-checks]`);
const state = (page: Page, repo = REPO) => box(page, repo).locator("[data-checks-state]");
const group = (page: Page, name: string) => box(page).locator(`[data-checks-group="${name}"]`);
const card = (page: Page, name: string, text: string) => group(page, name).locator("[data-check]", { hasText: text });
const button = (page: Page, name: string | RegExp, repo = REPO) => box(page, repo).getByRole("button", { name });

const call = async <T = unknown>(page: Page, method: string, path: string, body?: unknown): Promise<T> => {
  const res = await page.evaluate(
    async ({ method, path, body }) => {
      const headers = {
        "X-RL-Session": document.querySelector<HTMLMetaElement>('meta[name="rl-session"]')?.content ?? "",
        "Content-Type": "application/json",
      };
      const r = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      return { ok: r.ok, status: r.status, json: (await r.json().catch(() => null)) as unknown };
    },
    { method, path, body },
  );
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(res.json)}`);
  return res.json as T;
};
const CHECKS = `/api/repos/${REPO}/checks`;

async function openChecks(page: Page, ...repos: string[]) {
  await page.goto("/settings/instructions");
  for (const repo of repos.length ? repos : [REPO]) {
    await page.locator(`[data-instructions="${repo}"] summary`).first().click();
    await expect(box(page, repo).locator("[data-checks-search]")).toBeVisible();
  }
}
async function connect(page: Page, claude: ClaudeScenario, runsAtOnce?: number) {
  await control("reset");
  await control("claude", claude);
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await expect(page.locator("[data-row]", { hasText: "Batch cache writes in the sync worker" }).first()).toBeVisible();
  if (runsAtOnce) await call(page, "PUT", "/api/settings", { baseUrl: FAKE_URL, runLimits: { runsAtOnce } });
}
// One search through the route of the page, to its end.
async function searched(page: Page, claude: ClaudeScenario): Promise<RepoChecksDto> {
  await control("claude", claude);
  await call(page, "POST", `${CHECKS}/search`, {});
  let dto: RepoChecksDto | undefined;
  await expect(async () => {
    dto = await call<RepoChecksDto>(page, "GET", CHECKS);
    expect(dto.search?.state).toBe("done");
  }).toPass({ timeout: RUN_MS });
  return dto as RepoChecksDto;
}

test.afterEach(async () => {
  // A search only reads from Bitbucket.
  expect(await writes()).toEqual([]);
});

test("keyboard only: the first search, then Keep, Edit, Remove, and Keep again", async ({ page }) => {
  await connect(page, answers(LOCK, DEFAULT));
  await openChecks(page);
  await expect(box(page)).toContainText("It only reads from Bitbucket and posts nothing.");
  await expect(box(page).getByRole("button")).toHaveCount(1);
  await button(page, `Suggest checks for ${REPO}`).focus();
  await page.keyboard.press("Enter");
  await expect(state(page)).toContainText("The search found 2 suggestions.", { timeout: RUN_MS });
  await expect(button(page, `Search again for ${REPO}`)).toBeFocused();

  // The quotes are plain text, and each link opens the comment.
  const first = card(page, "proposed", LOCK);
  await expect(first).toContainText("2 comments in 2 pull requests. Not known if Claude missed the point");
  await expect(first).toContainText("The lock leaks here: <b>see</b> [the guide](https://example.test).");
  await expect(first.locator("b, q a")).toHaveCount(0);
  await expect(first.getByRole("link", { name: /^Pull request 903, src\/a\.ts:5/ })).toHaveAttribute(
    "href",
    `${FAKE_URL}/projects/PROJ1/repos/sample-repo-3/pull-requests/903/overview?commentId=9003`,
  );

  // Tab: the summary of the comments, two links, Keep.
  for (let i = 0; i < 4; i++) await page.keyboard.press("Tab");
  await expect(button(page, "Keep suggestion 1")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(card(page, "kept", LOCK)).toBeVisible();
  await expect(box(page)).toContainText("Checks in use (1 of 10)");
  await expect(card(page, "proposed", DEFAULT)).toBeFocused();

  // Enter in the text saves it as a new check. It is the last suggestion, so the focus goes to the kept check.
  const MINE = "When a setting is new, check that its default is in the guide.";
  await button(page, "Edit suggestion 1").focus();
  await page.keyboard.press("Enter");
  await expect(box(page).getByRole("textbox")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type(MINE);
  await page.keyboard.press("Enter");
  await expect(card(page, "kept", MINE)).toBeFocused();
  await expect(group(page, "proposed")).toHaveCount(0);
  await expect(state(page)).toContainText("The search found 2 suggestions.");

  // Remove puts a check under Dismissed. Keep there takes it back.
  await button(page, "Remove check 2").focus();
  await page.keyboard.press("Enter");
  await expect(card(page, "kept", LOCK)).toBeFocused();
  await box(page).locator("summary", { hasText: "Dismissed (1)" }).focus();
  await page.keyboard.press("Enter");
  await button(page, "Keep dismissed check 1").focus();
  await page.keyboard.press("Enter");
  await expect(card(page, "kept", MINE)).toBeFocused();
  await expect(box(page)).toContainText("Checks in use (2 of 10)");
  await page.reload();
  await page.locator(`[data-instructions="${REPO}"] summary`).first().click();
  await expect(group(page, "kept").locator("[data-check]")).toHaveCount(2);
});

test("full slots: the search waits, Cancel ends the wait, and Stop during a search keeps the older suggestions", async ({ page }) => {
  await connect(page, answers(LOCK), 1);
  await searched(page, answers(LOCK));
  await control("claude", { stream: "tree", hang: true });
  const pr = (await call<{ id: number; prId: number }[]>(page, "GET", "/api/prs")).find((p) => p.prId === 1001);
  const run = await call<{ id: number }>(page, "POST", `/api/prs/${pr?.id}/review`, {});
  await openChecks(page);
  await expect(box(page)).toContainText("Your search for checks starts when a run ends.");
  const search = box(page).locator("[data-checks-search]");
  await search.click();
  await expect(state(page)).toContainText("The search for checks waits, place 1 of 1. It starts when a run ends.");
  await expect(search).toHaveText(`Cancel the search for checks of ${REPO}`);
  await search.click();
  await expect(search).toHaveText(`Search again for ${REPO}`);
  await expect(state(page)).toContainText("The search found 1 suggestion.");

  // The next wait ends with the review, and the search starts by itself.
  await search.click();
  await expect(search).toHaveAttribute("data-checks-search", "waits");
  await call(page, "POST", `/api/runs/${run.id}/cancel`, {});
  await expect(search).toHaveText(`Stop the search for checks of ${REPO}`, { timeout: RUN_MS });
  await expect(state(page)).toContainText("Claude looks for a point that came up twice.", { timeout: RUN_MS });
  await expect(card(page, "proposed", LOCK)).toBeVisible();
  await search.click();
  await expect(state(page)).toContainText("You stopped the search.", { timeout: RUN_MS });
  await expect(search).toBeFocused();
  await expect(card(page, "proposed", LOCK)).toBeVisible();
});

test("an edit survives a 409 and the clicks of another page, and both pages show the same lists", async ({ page, context }) => {
  await connect(page, answers(LOCK, DEFAULT));
  await searched(page, answers(LOCK, DEFAULT));
  const second = await context.newPage();
  await openChecks(page);
  await openChecks(second);

  await button(second, "Keep suggestion 1").click();
  await expect(card(page, "kept", LOCK)).toBeVisible();
  await button(page, "Edit suggestion 1").click();
  const text = box(page).getByRole("textbox");
  await text.fill(LOCK);
  await text.press("Enter");
  await expect(box(page).getByRole("alert")).toHaveText("This repository has this check already.");
  await expect(text).toHaveValue(LOCK);
  await text.fill("My own text");

  // The other page dismisses the suggestion. The edit stays in its place.
  await button(second, "Dismiss suggestion 1").click();
  await expect(box(second)).toContainText("Dismissed (1)");
  await button(second, "Remove check 1").click();
  await expect(group(page, "kept")).toHaveCount(0);
  await expect(text).toHaveValue("My own text");
  await expect(text).toBeFocused();
  await text.press("Enter");
  await expect(card(page, "kept", "My own text")).toBeFocused();
  await expect(card(second, "kept", "My own text")).toBeVisible();
});

test("a new search takes the suggestion of an open edit away, and the text stays to copy", async ({ page }) => {
  await connect(page, answers(LOCK));
  await searched(page, answers(LOCK));
  await openChecks(page);
  await button(page, "Edit suggestion 1").click();
  const text = box(page).getByRole("textbox");
  await text.fill("My own text");
  await control("claude", answers(DEFAULT));
  await button(page, /^Search again/).click();
  await expect(card(page, "proposed", DEFAULT)).toBeVisible({ timeout: RUN_MS });
  await expect(text).toHaveValue("My own text");
  await expect(box(page).getByRole("alert")).toContainText("This suggestion is gone");
  await expect(button(page, /^Keep your text/)).toBeDisabled();
  await button(page, "Cancel the edit").press("Enter");
  await expect(text).toHaveCount(0);
  await expect(card(page, "proposed", DEFAULT)).toBeFocused();
});

test("10 kept checks: the page says so, Keep is off, and Remove turns it on", async ({ page }) => {
  await connect(page, answers(LOCK));
  const texts = (from: number) => Array.from({ length: 5 }, (_, i) => `When case ${from + i} changes, check that its test changes.`);
  for (const from of [1, 6])
    for (const c of (await searched(page, answers(...texts(from)))).proposed) await call(page, "POST", `/api/repo-checks/${c.id}/keep`, {});
  await searched(page, answers(LOCK));
  await openChecks(page);
  await expect(box(page)).toContainText("This repository has 10 checks, the most it can have. Remove one before you keep another.");
  await expect(button(page, "Keep suggestion 1")).toBeDisabled();
  await button(page, "Remove check 3").click();
  await expect(button(page, "Keep suggestion 1")).toBeEnabled();
  await button(page, "Keep suggestion 1").click();
  await expect(box(page)).toContainText("Checks in use (10 of 10)");
  await expect(card(page, "kept", LOCK)).toBeVisible();
});

test("a restart and the usage limit: the page shows the reason of each search", async ({ page }) => {
  await connect(page, { stream: "tree", hang: true }, 1);
  await openChecks(page);
  await button(page, /^Suggest checks/).click();
  await expect(state(page)).toContainText("Claude looks for a point that came up twice.", { timeout: RUN_MS });
  await control("restart");
  await openChecks(page, REPO, OTHER);
  await expect(state(page)).toContainText("The app restarted during the search. Start it again.");

  // The limit ends the running search, and the one that waits does not start.
  await control("claude", { stream: "limit", delayMs: 1500 });
  await button(page, /^Search again/).click();
  await expect(button(page, /^Stop/)).toBeVisible();
  await button(page, /^Suggest checks/, OTHER).click();
  await expect(state(page, OTHER)).toContainText("The search for checks waits");
  await expect(state(page)).toContainText("The search for checks failed. Claude", { timeout: RUN_MS });
  const left = box(page, OTHER).locator("[data-wait='left']");
  await expect(left).toContainText("The search for checks did not start: your Claude usage limit is reached.");
  await left.getByRole("button", { name: "OK" }).click();
  await expect(left).toHaveCount(0);
  await expect(button(page, /^Suggest checks/, OTHER)).toBeFocused();
});

test("Keep: the sources list Your checks, the next review gets the check, and Settings shows what it found", async ({ page }) => {
  await connect(page, answers(LOCK));
  await searched(page, answers(LOCK));
  await openChecks(page);
  const files = page.locator(`[data-instructions="${REPO}"] [data-instructions-files]`);
  await expect(files).toHaveCount(0);
  await button(page, "Keep suggestion 1").click();
  // The page reads the sources again after the click.
  await expect(files).toContainText("Your checks");

  // Two findings of the review come from the check.
  const finding = (line: number, anchorText: string, body: string) => ({
    ...{ path: "src/cache/flush.ts", side: "new", line, lineEnd: null, anchorText, severity: "major", category: "Concurrency" },
    ...{ body, evidence: "", evidenceStatus: "code", confidence: "high", agent: null, module: "rules", rule: LOCK },
    trigger: "`write()` throws. The lock stays taken, and the next flush waits forever.",
  });
  const findings = [
    finding(3, "const lock = cache.lock();", "The lock covers one entry at a time. Take it once."),
    finding(6, "lock.release();", "The lock stays taken when `write()` throws. Release it in `finally`."),
  ];
  const coverage = { read: ["src/cache/flush.ts"], skipped: [], unavailable: [], notChecked: [] };
  await control("claude", {
    stream: "tree",
    review: { summary: "The lock moves into the loop.", risks: [], questions: [], findings, coverage },
  });
  const pr = (await call<{ id: number; prId: number }[]>(page, "GET", "/api/prs")).find((p) => p.prId === 77);
  const { id } = await call<{ id: number }>(page, "POST", `/api/prs/${pr?.id}/review`, {});
  type Detail = { run: { status: string }; items: { id: number; kind: string; revision: number }[] };
  let detail: Detail | undefined;
  await expect(async () => {
    detail = await call<Detail>(page, "GET", `/api/runs/${id}`);
    expect(detail.run.status).toBe("completed");
  }).toPass({ timeout: RUN_MS });
  expect(await runStdin()).toContain(`- ${LOCK}`);

  // The inputs of the run name the checks.
  await page.goto("/reviewing");
  await page.locator("[data-row]", { hasText: "Drop the legacy export endpoint" }).first().click();
  await page.getByRole("button", { name: /^How this review ran/ }).click();
  await expect(page.locator("[data-run-kind='review'] [data-run-instructions]")).toContainText("your checks");

  await openChecks(page);
  const kept = card(page, "kept", LOCK);
  await expect(kept).toContainText(/In 1 review since [^:]+: 2 findings, 0 posted, 0 discarded\./);
  const items = detail?.items.filter((i) => i.kind === "finding") ?? [];
  expect(items).toHaveLength(2);
  for (const i of items) await call(page, "POST", `/api/items/${i.id}`, { action: "discard", revision: i.revision });
  await page.reload();
  await page.locator(`[data-instructions="${REPO}"] summary`).first().click();
  await expect(kept).toContainText("2 findings, 0 posted, 2 discarded.");
  await expect(kept).toContainText("You posted none of its 2 findings.");
});
