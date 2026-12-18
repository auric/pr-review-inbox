// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Two ways into the post (docs/plans/review-v2/spec.md AC-B480 to AC-B484): Add as draft of an Explain risk, and Post anyway of a
// pre-existing finding. Each draft posts only after the Post click in the confirm. Runs against serve.ts only: the fake Bitbucket, a
// temp git remote, and the fake Claude Code CLI.
import { expect, type Page, test } from "@playwright/test";
import { control, E2E_TOKEN, FAKE_URL, MARK, openApp, type PostBody, posts } from "./control";

const TITLE = "Batch cache writes in the sync worker";
const RUN_MS = 60_000;
const COVERAGE = { read: ["src/cache/flush.ts"], skipped: [], unavailable: [], notChecked: [] };
const RISK = "A reader can see a partial batch.";
const EXPLAIN = {
  summary: "flush() now takes the cache lock once for each entry.",
  walkthrough: "## The lock moves into the loop\n\nEach entry takes the lock.",
  order: [{ path: "src/cache/flush.ts", why: "The only changed file." }],
  files: [{ path: "src/cache/flush.ts", role: "core", summary: "Takes the lock for each entry." }],
  risks: [
    { text: RISK, path: "src/cache/flush.ts", side: "new", line: 3, lineEnd: null, anchorText: "const lock = cache.lock();" },
    { text: "No test covers the flush order.", path: null, side: "new", line: null, lineEnd: null, anchorText: "" },
  ],
  glossary: [],
  questions: [],
  coverage: COVERAGE,
};
// README.md does not change (tests/support/review-fixture.ts), so the major finding there is pre-existing.
const PRE = "The README names no flush order, and readers depend on it.";
const finding = (o: Record<string, unknown>) => ({
  path: "src/cache/flush.ts",
  side: "new",
  lineEnd: null,
  category: "Concurrency",
  evidenceStatus: "code",
  confidence: "high",
  agent: null,
  evidence: "",
  title: "",
  trigger: "",
  cause: null,
  rule: "",
  module: "core",
  preexisting: false,
  ...o,
});
const REVIEW = {
  summary: "The lock moves into the loop.",
  risks: [],
  questions: [],
  coverage: COVERAGE,
  answered: [],
  findings: [
    finding({ line: 3, anchorText: "const lock = cache.lock();", severity: "blocker", body: "Take the lock once, before the loop." }),
    finding({
      path: "README.md",
      line: 1,
      anchorText: "# Sample",
      severity: "major",
      category: "Documentation",
      body: PRE,
      preexisting: true,
    }),
  ],
};
const verdict = (candidate: number, severity: string) => ({
  candidate,
  verdict: "confirmed",
  severity,
  reason: "R.",
  evidence: "src/cache/flush.ts:3",
  duplicateOf: null,
  question: "",
  finding: null,
});
const VERIFY = { verdicts: [verdict(1, "blocker"), verdict(2, "major")], coverage: COVERAGE };

test.beforeEach(async () => {
  await control("reset");
});

const confirmBox = (page: Page) => page.getByRole("dialog", { name: /^Post .* to PROJ1\/sample-repo-2 #1001\?$/ });
const page$ = (page: Page) => page.locator("[data-explain]");

async function connect(page: Page) {
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await control("state", {});
  await page.locator("[data-row]", { hasText: TITLE }).first().click();
  await expect(page.locator("section[aria-label='Details'] h1").first()).toHaveText(TITLE);
}

// The Post click in the confirm is the only step that sends the draft.
async function post(page: Page) {
  expect(await posts()).toEqual([]);
  await page.keyboard.press("p");
  const box = confirmBox(page);
  await expect(box.getByRole("list", { name: "Comments to post" }).getByRole("listitem")).toHaveCount(1);
  expect(await posts()).toEqual([]);
  await box.getByRole("button", { name: "Post", exact: true }).click();
  await expect(box).toBeHidden();
  await expect.poll(async () => (await posts()).length, { timeout: RUN_MS }).toBe(1);
  return (await posts())[0] as PostBody;
}

test("Add as draft: an Explain risk becomes a finding draft marked From Explain and Not checked; it posts inline only after Accept and Post", async ({
  page,
}) => {
  await control("claude", { stream: "tree", explain: EXPLAIN });
  await connect(page);
  await page.keyboard.press("w");
  await page$(page).locator("[data-primary]").click();
  await expect(page$(page).locator("[data-explain-summary]")).toHaveText(EXPLAIN.summary, { timeout: RUN_MS });

  // Only a risk with a place in the diff offers Add as draft. The button keeps the focus and turns into In Drafts.
  const risks = page$(page).locator("[data-explain-risk]");
  await expect(risks.nth(1).locator("[data-risk-draft]")).toHaveCount(0);
  const add = risks.nth(0).locator("[data-risk-draft]");
  await expect(add).toHaveText("Add as draft");
  await add.click();
  await expect(add).toHaveText("In Drafts");
  await expect(add).toHaveAttribute("data-risk-draft", "added");
  await expect(add).toBeFocused();
  expect(await posts()).toEqual([]);

  await add.click();
  const draft = page.locator("#s-drafts [data-draft]");
  await expect(draft).toHaveCount(1);
  await expect(draft).toHaveAttribute(
    "aria-label",
    /^Draft from Claude\. Minor\. flush\.ts:3\. From Explain\. Not checked: added after the check\.$/,
  );
  await expect(draft.locator("[data-from-explain]")).toHaveText("From Explain");
  await expect(draft).toContainText("Not checked");
  await expect(draft).toContainText(RISK);

  // The first new draft starts open.
  await expect(draft.locator("[data-row-head]")).toHaveAttribute("aria-expanded", "true");
  await draft.getByRole("button", { name: "Accept" }).click();
  await expect(draft).toContainText("Accepted");
  const sent = await post(page);
  expect(sent.text).toBe(`${MARK}**Minor:** ${RISK}`);
  expect(sent.anchor).toMatchObject({ path: "src/cache/flush.ts", line: 3 });
});

test("Post anyway: a pre-existing finding loses the mark, moves to the main list as accepted, and posts as a general comment only after Post", async ({
  page,
}) => {
  await control("claude", { stream: "tree", review: REVIEW, verify: VERIFY });
  await connect(page);
  await page.keyboard.press("Shift+R");
  await page.getByLabel("Your note").press("Control+Enter");
  const fold = page.locator("#s-drafts button[aria-controls='d-pre']");
  await expect(fold).toBeVisible({ timeout: RUN_MS });
  await fold.click();
  const card = page.locator("#d-pre [data-draft]");
  await expect(card).toHaveCount(1);
  await card.locator("[data-row-head]").click();
  await expect(card.locator("[data-preexisting]")).toHaveText(
    "Pre-existing: the problem is in unchanged code that the change touches. The app does not post it unless you click Post anyway.",
  );
  await expect(card.getByRole("button", { name: "Accept" })).toHaveCount(0);

  // The blocker stays new, so only the pre-existing finding is in the post.
  await card.getByRole("button", { name: "Post anyway" }).click();
  await expect(page.locator("#d-pre")).toHaveCount(0);
  const moved = page.locator("#s-drafts [data-draft]", { hasText: PRE });
  await expect(moved).toHaveAttribute("aria-label", /Accepted\./);
  await expect(moved).not.toHaveAttribute("aria-label", /Pre-existing\./);
  expect(await posts()).toEqual([]);

  const sent = await post(page);
  expect(sent.anchor).toBeUndefined();
  expect(sent.text).toContain("README.md:1");
  expect(sent.text).toContain(PRE);
});
