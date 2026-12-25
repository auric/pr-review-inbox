// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec-pr-path.md sections 2, 3.3, 4.3, and 4.7 (SP-3, AC-SP12): a medium plan that colleagues review first. The plan
// screen picks the spec PR. The approval commits the plan on the spec branch, and the spec PR opens on the click. Code part 1 waits for
// the review, a colleague approves the spec PR on the fake server, part 1 builds on the spec branch, and its PR dialog names the spec
// branch as the target. Runs against serve.ts only.
import { test as base, expect, type Page } from "@playwright/test";
import { APP_PORT, buildTask, control, E2E_JIRA_TOKEN, E2E_TOKEN, FAKE_URL, JIRA_URL, makeClone, openApp, taskRemote } from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
const NO_COVERAGE = { read: [], skipped: [], unavailable: [], notChecked: [] };
// fixtures/jira/issue.json: the key of the task.
const KEY = "ABC-42";
// fixtures/bitbucket/dashboard-reviewer-page.json: the target branch of PR 1001, the default branch of the task repository.
const TARGET = "topic/sample-4";
const SPEC_BRANCH = `task/${KEY}-spec`;
// docs/plans/review-v2/spec.md section 7.1, AC-UX2: the words that no task screen shows.
const UX2 = /(?<!\.)\b(slices?|stacks?|stacked|gates?|verdicts?|candidates?|phases?|modules?|idem)\b/i;

const SPEC = {
  title: "Flush the cache before the write lock",
  size: "medium",
  estimate: { parts: 1, lines: 150, files: 2, modules: ["docs"], db: false, api: false, unknowns: [] },
  map: [{ path: "README.md", line: 1, symbol: "", kind: "change", what: "The title line." }],
  change: "",
  design: { decision: "Flush first.", alternatives: "", risks: "No flag." },
  spec: { behavior: "The cache flushes before the write lock.", edgeCases: "None.", outOfScope: "Other caches." },
  parts: [
    {
      n: 1,
      kind: "part",
      title: "Flush before the write lock",
      goal: "Flush before the write lock.",
      lines: 150,
      acceptance: [{ id: "A1", text: `FLUSH.md names ${KEY}.` }],
      tests: [{ test: "tests/part-1.test.ts", proves: ["A1"] }],
      tasks: [{ id: "T1", title: "Flush", files: ["FLUSH.md"], run: ["tests/part-1.test.ts"], done: "The test passes." }],
    },
  ],
  testing: { commands: [{ name: "test", kind: "test", argv: ["bun", "test"] }], services: [], notes: "" },
  flag: null,
  questions: [],
  coverage: NO_COVERAGE,
};
const BUILD = {
  writes: [
    {
      path: "repo/tests/part-1.test.ts",
      text: `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
test("FLUSH.md names ${KEY}", () => expect(readFileSync("FLUSH.md", "utf8")).toContain("${KEY}"));
`,
    },
    { path: "repo/FLUSH.md", text: `# ${KEY} part 1\n` },
  ],
  ticks: { path: "*", ids: ["*"] },
};

const test = base.extend<{ seen: { urls: string[]; logs: string[] } }>({
  seen: [
    async ({ context }, use) => {
      const seen = { urls: [] as string[], logs: [] as string[] };
      context.on("request", (r) => seen.urls.push(r.url()));
      context.on("console", (m) => seen.logs.push(m.text()));
      await control("reset");
      await use(seen);
      // Only the local app gets requests. Bitbucket and Jira get them from the server only.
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

const status = (page: Page) => page.locator("#task-status");
const primary = (page: Page) => page.locator("[data-primary]");
const current = (page: Page) => page.locator('[data-task] [aria-current="step"]');
const planRow = (page: Page) => page.locator(`[data-subtask="${KEY} (plan)"]`);
const codeRow = (page: Page) => page.locator(`[data-subtask="${KEY}"]`);
// The text of the Task view without its Details tabs. The tabs show the plan files, which the runner writes.
const screenText = async (page: Page) => (await page.locator('[data-task] > :not([aria-label="Details"])').allInnerTexts()).join("\n");

test("a medium plan for a spec PR: the plan PR opens first, its approval builds the code on the spec branch", async ({ page }) => {
  test.setTimeout(420_000);
  await control("claude", {
    stream: "task",
    interview: { done: true, summary: "The plan needs one PR.", questions: [], unknowns: [], coverage: NO_COVERAGE },
    spec: SPEC,
    review: { summary: "A small change.", risks: [], questions: [], coverage: NO_COVERAGE, findings: [] },
    seq: { "implement:build": [BUILD] },
  });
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
  const settings = await api(page, "PUT", "/api/repos/PROJ1/sample-repo-2/task-settings", {
    specDir: "specs/{key}/",
    lineBudget: 1000,
    maxOpen: 2,
    approvals: 1,
    commands: [],
    testGlobs: null,
    excludeGlobs: null,
    isolateHome: true,
  });
  expect(settings.status).toBe(200);
  await page.reload();

  // 1. The plan screen: the "Plan review" choice under the medium size. The spec PR choice sends review spec-pr.
  await buildTask(page, "PROJ1/sample-repo-2");
  const id = Number(new URL(page.url()).pathname.split("/").pop());
  await expect(primary(page)).toHaveText("Approve the plan", { timeout: 90_000 });
  await expect(page.getByRole("radio", { name: /^Medium: one PR/ })).toBeChecked();
  const review = page.getByRole("group", { name: "Plan review" });
  await expect(review.getByRole("radio", { name: "I approve the plan myself. Colleagues review only the code PRs." })).toBeChecked();
  await review.getByRole("radio", { name: "Colleagues review the plan first, in a spec PR." }).check();
  // The local remote has a branch "feature", so a "feature/" branch cannot exist there. The prefix of this task is "task/".
  await page.locator("label", { has: page.getByRole("radio", { name: "Other…", exact: true }) }).click();
  await page.getByLabel("Prefix", { exact: true }).fill("task/");
  expect(UX2.exec(await screenText(page))).toBeNull();
  const approved = page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/tasks\/\d+\/plan$/.test(r.url()));
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();
  const sent = (await approved).request().postDataJSON() as { review?: string };
  expect(sent.review).toBe("spec-pr");

  // 2. The app commits the plan. The spec part is ready for its PR, and code part 1 waits for the review. Nothing went out.
  await expect(status(page)).toHaveText("The plan is ready for colleagues.", { timeout: 120_000 });
  await expect(primary(page)).toHaveText("Open the spec PR…");
  await expect(current(page)).toHaveText("Spec review");
  await expect(planRow(page)).toContainText("The plan is ready for colleagues.");
  await expect(codeRow(page)).toContainText(`Waits for a review of ${KEY} (plan).`);
  // "Build without a spec PR" in More skips the spec part after its confirm. Cancel keeps it.
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Build without a spec PR" }).click();
  await expect(dialog.getByRole("heading")).toHaveText("Build without the spec PR?");
  await expect(dialog).toContainText("Colleagues will not review the plan.");
  await expect(dialog.getByRole("button", { name: "Build without a spec PR" })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(status(page)).toHaveText("The plan is ready for colleagues.");
  expect((await taskRemote()).creates).toEqual([]);
  expect(UX2.exec(await screenText(page))).toBeNull();

  // 3. Open the spec PR. It goes from the spec branch into the target branch.
  await primary(page).click();
  await expect(dialog.getByRole("heading")).toHaveText(`Push ${SPEC_BRANCH} and open a PR into ${TARGET}?`);
  await expect(dialog.getByText(new RegExp(`^Title: ${KEY} \\(plan\\): `))).toBeVisible();
  await dialog.getByRole("button", { name: "Push and open PR" }).click();
  await expect(dialog).toBeHidden();
  await expect(planRow(page)).toContainText("In review.", { timeout: 30_000 });
  await expect(status(page)).toHaveText(/^Colleagues review the plan as a PR\./);
  await expect(primary(page)).toHaveText("Go to the spec PR");
  await expect(current(page)).toHaveText("Spec review");
  expect((await taskRemote()).creates).toHaveLength(1);
  // "Start without approval" starts code part 1 before the review ends. Its confirm names part 1. Cancel starts nothing.
  await page.getByRole("button", { name: "More actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Let Claude find the cause" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Start without approval" }).click();
  await expect(dialog.getByRole("heading")).toHaveText(`Start ${KEY} without approval?`);
  await expect(dialog).toContainText("Colleagues have not approved the spec yet. Start building anyway?");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(codeRow(page)).toContainText(`Waits for a review of ${KEY} (plan).`);

  // 4. A colleague approves the spec PR. Code part 1 builds on the spec branch and gets ready.
  await control("task-pr-approve");
  await expect(planRow(page)).toContainText("Approved. Waits for the merge.", { timeout: 30_000 });
  await expect(codeRow(page)).toContainText("Ready. Push it and open its PR.", { timeout: 180_000 });
  await expect(current(page)).toHaveText("Build");
  const dto = (await api(page, "GET", `/api/tasks/${id}`)).json as { parts: { ord: number; baseBranch: string }[] };
  expect(dto.parts.find((p) => p.ord === 1)?.baseBranch).toBe(SPEC_BRANCH);

  // 5. The PR dialog of part 1 names the spec branch as the target. Cancel sends nothing.
  await codeRow(page)
    .getByRole("button", { name: new RegExp(`^${KEY}:`) })
    .click();
  await expect(primary(page)).toHaveText("Push and open the PR…");
  await primary(page).click();
  await expect(dialog.getByRole("heading")).toHaveText(new RegExp(`^Push task/${KEY}-\\S+ and open a PR into ${SPEC_BRANCH}\\?$`));
  await expect(dialog.getByText(`${KEY}:`, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  expect((await taskRemote()).creates).toHaveLength(1);
  expect(UX2.exec(await screenText(page))).toBeNull();

  // 6. spec-pr-path.md SP-6: code part 1 opens its PR on the spec branch. Then a colleague declines the spec PR.
  await primary(page).click();
  await dialog.getByRole("button", { name: "Push and open PR" }).click();
  await expect(dialog).toBeHidden();
  // A sync can name the reviewer of the code PR in the row.
  const inReview = /In review( by [^.]+)?\./;
  await expect(codeRow(page)).toContainText(inReview, { timeout: 30_000 });
  expect((await taskRemote()).creates.at(-1)).toMatchObject({ toRef: { id: `refs/heads/${SPEC_BRANCH}` } });
  await control("task-pr-decline", { source: SPEC_BRANCH });
  await expect(planRow(page)).toContainText("Declined.", { timeout: 30_000 });

  // 7. Build without a spec PR names the code PR and the new target in its confirm. The click sends one PUT, and the PR targets the
  // target branch.
  type Part = { ord: number; state: string; baseBranch: string; remotePr: number | null };
  const partsOf = async () => ((await api(page, "GET", `/api/tasks/${id}`)).json as { parts: Part[] }).parts;
  const code = (await partsOf()).find((p) => p.ord === 1) as Part;
  await planRow(page)
    .getByRole("button", { name: `Build without a spec PR: ${KEY} (plan)` })
    .click();
  await expect(dialog.getByRole("heading")).toHaveText("Build without the spec PR?");
  await expect(dialog).toContainText(
    `Move PR #${code.remotePr} of ${KEY} from ${SPEC_BRANCH} to ${TARGET}? Bitbucket can remove its approvals. The PR then also holds the plan commit.`,
  );
  await dialog.getByRole("button", { name: `Move to ${TARGET}` }).click();
  await expect(dialog).toBeHidden();
  await expect(planRow(page)).toContainText("Dropped.", { timeout: 30_000 });
  const bodies = (await taskRemote()).creates;
  expect(bodies).toHaveLength(3);
  expect(bodies.at(-1)).toMatchObject({ toRef: { id: `refs/heads/${TARGET}` } });
  expect((await partsOf()).map((p) => [p.ord, p.state, p.baseBranch])).toEqual([
    [0, "abandoned", TARGET],
    [1, "pr_open", TARGET],
  ]);
  await expect(codeRow(page)).toContainText(inReview);
  expect(UX2.exec(await screenText(page))).toBeNull();
});
