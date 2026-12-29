// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The typed texts of a task stay after a tab switch, a view switch, and a reload (docs/plans/review-v2/spec.md section 6.12, Typed texts):
// the Build form, the note, a plan file, a changed decision, and the PR text. Runs against serve.ts only: the fake Bitbucket, the fake
// Jira, the fake CLI, and a local git remote.
import { test as base, expect, type Page } from "@playwright/test";
import {
  APP_PORT,
  type ClaudeScenario,
  control,
  E2E_JIRA_TOKEN,
  E2E_TOKEN,
  FAKE_URL,
  JIRA_ISSUE,
  JIRA_URL,
  makeClone,
  openApp,
  pickRepo,
  taskPrefix,
  taskRemote,
} from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
const REPO = "PROJ1/sample-repo-2";
const NO_COVERAGE = { read: [], skipped: [], unavailable: [], notChecked: [] };
const DECISION = "The title keeps its old case.";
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
  external: [],
  testing: { commands: [{ name: "test", kind: "test", argv: ["bun", "test"] }], services: [], notes: "", allow: [] },
  flag: null,
  questions: [],
  coverage: NO_COVERAGE,
};
const README_TEST = `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
test("the README title says that the app works", () => expect(readFileSync("README.md", "utf8")).toContain("works"));
`;
const RESULT = { summary: "Done.", done: true, tests: [], question: null, specChange: "", notes: [], coverage: NO_COVERAGE };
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
        implement: {
          ...RESULT,
          asks: [],
          assumptions: [{ text: DECISION, why: "The task names only the new word.", instead: "Write the title in capitals." }],
        },
      },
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

type Task = { version: number; docs: Record<string, string>; parts: { id: number; remotePr: number | null }[] };
const taskPath = (page: Page) => `/api/tasks/${new URL(page.url()).pathname.split("/").pop()}`;
const taskOf = async (page: Page) => (await api(page, "GET", taskPath(page))).json as Task;
const stored = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("rl:task:")));
const status = (page: Page) => page.locator("#task-status");
const primary = (page: Page) => page.locator("[data-primary]");
const buildForm = (page: Page) => page.getByRole("form", { name: "Build a Jira task" });

async function connect(page: Page): Promise<void> {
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
  await page.getByRole("button", { name: /^Tasks: / }).click();
}

// The other view of the app and back to the task, without a reload.
async function leaveAndReturn(page: Page): Promise<void> {
  const url = page.url();
  await page.getByRole("button", { name: /^My PRs: / }).click();
  await expect(page.locator("[data-task]")).toHaveCount(0);
  await page.getByRole("button", { name: /^Tasks: / }).click();
  await page.locator("[data-row]", { hasText: JIRA_ISSUE }).click();
  await expect(page).toHaveURL(url);
}

async function toPlan(page: Page): Promise<void> {
  const form = buildForm(page);
  await form.getByRole("button", { name: "Read the task" }).click();
  await form.getByRole("button", { name: "Build this task" }).click();
  await page.waitForURL(/\/tasks\/\d+$/);
  await expect(status(page)).toHaveText(/^\S+ has 2 questions before it writes the plan\.$/, { timeout: 60_000 });
  await page.getByRole("form", { name: "Questions" }).getByRole("button", { name: "Send answers" }).click();
  await expect(status(page)).toHaveText("The plan is ready: small, 1 PR, about 5 changed lines.", { timeout: 60_000 });
}

async function fillForm(page: Page, note = ""): Promise<void> {
  await page.getByRole("button", { name: "Build a Jira task" }).click();
  const form = buildForm(page);
  await form.getByLabel("Jira key").fill(JIRA_ISSUE);
  await pickRepo(form, REPO);
  if (note) await form.getByLabel(/^Note for \S+ \(optional\)$/).fill(note);
}

test("the Build form keeps the key, the repository, the note, and the workflow after a view switch and a reload; Cancel drops them", async ({
  page,
}) => {
  await connect(page);
  await fillForm(page, "Read the style guide first.");
  const form = buildForm(page);
  await form.getByLabel("Workflow").selectOption({ label: "Lead and agents" });
  const holds = async () => {
    await expect(form.getByLabel("Jira key")).toHaveValue(JIRA_ISSUE);
    await expect(form.getByLabel("Main repository")).toHaveValue(REPO);
    await expect(form.getByLabel(/^Note for \S+ \(optional\)$/)).toHaveValue("Read the style guide first.");
    await expect(form.getByLabel("Workflow")).toHaveValue("preset");
  };
  await page.getByRole("button", { name: /^My PRs: / }).click();
  await expect(form).toHaveCount(0);
  await page.getByRole("button", { name: /^Tasks: / }).click();
  await holds();
  await page.reload();
  await holds();
  await form.getByRole("button", { name: "Cancel" }).click();
  expect(await stored(page)).toEqual([]);
  await page.reload();
  await page.getByRole("button", { name: "Build a Jira task" }).click();
  await expect(form.getByLabel("Jira key")).toHaveValue("");
  await expect(form.getByLabel(/^Note for \S+ \(optional\)$/)).toHaveValue("");
});

test("the edit of a plan file and of the note stays after a tab switch, a view switch, and a reload; a newer text shows before Save", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await connect(page);
  await fillForm(page, "Old note.");
  await toPlan(page);
  // The task has the texts of the form, so the form has no draft any more.
  expect(await stored(page)).toEqual([]);

  // 1. The plan file.
  await page.getByRole("button", { name: "Edit card.md" }).click();
  const doc = page.getByLabel("Text of card.md");
  const GOAL = "Goal: The README title says that the app works.";
  const mine = (await doc.inputValue()).replace(GOAL, "Goal: My goal.");
  expect(mine).toContain("My goal.");
  await doc.fill(mine);
  await page.getByRole("tab", { name: "Log" }).click();
  await expect(doc).toHaveCount(0);
  await page.getByRole("tab", { name: "Spec" }).click();
  await expect(doc).toHaveValue(mine);
  await leaveAndReturn(page);
  await expect(doc).toHaveValue(mine);

  // 2. The note.
  const setup = page.locator("[data-task-setup] > summary");
  const note = page.locator("header").getByLabel(/^Note for \S+$/);
  await setup.click();
  await page.getByRole("button", { name: "Edit the note" }).click();
  await note.fill("Use tabs.");
  await page.reload();
  await expect(doc).toHaveValue(mine);
  await expect(setup).toContainText("the note is not saved");
  await setup.click();
  await expect(note).toHaveValue("Use tabs.");
  await page.locator("header").getByRole("button", { name: "Save the note" }).click();
  await expect(page.locator("header [data-task-note]")).toContainText("Use tabs.Edit the note");

  // 3. Another page saves the file. The form keeps your text, says so. Save puts it in place of the newer text.
  const t = await taskOf(page);
  const other = `${t.docs.card}`.replace(GOAL, "Goal: Their goal.");
  expect((await api(page, "PUT", `${taskPath(page)}/docs`, { version: t.version, doc: "card", text: other })).status).toBe(200);
  const newer = page.locator("[data-newer]");
  await expect(newer).toContainText("card.md changed after you began this edit.");
  await expect(doc).toHaveValue(mine);
  await newer.getByText("Show the newer text").click();
  await expect(newer.locator("pre")).toContainText("Their goal.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(doc).toHaveCount(0);
  expect((await taskOf(page)).docs.card).toContain("My goal.");
  expect(await stored(page)).toEqual([]);

  // 4. "Use the newer text" and Cancel drop the edit.
  await page.getByRole("button", { name: "Edit card.md" }).click();
  await doc.fill("Another edit.");
  const now = await taskOf(page);
  expect((await api(page, "PUT", `${taskPath(page)}/docs`, { version: now.version, doc: "card", text: other })).status).toBe(200);
  await newer.getByRole("button", { name: "Use the newer text" }).click();
  await expect(doc).toHaveValue(/Their goal\./);
  await expect(newer).toHaveCount(0);
  await doc.fill("One more edit.");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Edit card.md" })).toBeVisible();
  await expect(doc).toHaveCount(0);
  expect(await stored(page)).toEqual([]);
});

test("the PR text and the change of a decision stay after a view switch and a reload; a PR that opens without your text gives it back", async ({
  page,
}) => {
  test.setTimeout(420_000);
  await connect(page);
  await fillForm(page);
  await toPlan(page);
  await taskPrefix(page);
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();
  await expect(primary(page)).toHaveText("Push and open the PR…", { timeout: 240_000 });

  // 1. The change of a decision.
  const group = page.getByRole("group", { name: `Change: ${DECISION}` });
  await page.getByRole("button", { name: `Change "${DECISION}"` }).click();
  await group.getByLabel("Add a note (optional)").fill("Only the first word.");
  await leaveAndReturn(page);
  await expect(group.getByLabel("Add a note (optional)")).toHaveValue("Only the first word.");

  // 2. The PR text.
  const dialog = page.getByRole("dialog");
  const title = dialog.getByLabel("Title");
  const text = dialog.getByLabel("Description (Markdown)");
  await primary(page).click();
  await expect(dialog.locator("[data-pr-text='done']")).toBeVisible({ timeout: 60_000 });
  await title.fill("My own title");
  await text.fill("My own description.");
  await page.keyboard.press("Escape");
  await leaveAndReturn(page);
  await primary(page).click();
  await expect(title).toHaveValue("My own title");
  await page.reload();
  await expect(group.getByLabel("Add a note (optional)")).toHaveValue("Only the first word.");
  await group.getByRole("button", { name: "Cancel" }).click();
  await primary(page).click();
  await expect(title).toHaveValue("My own title");
  await expect(text).toHaveValue("My own description.");

  // 3. New commits came after the first edit: the text stays, the dialog says so, and the user picks.
  const slot = (await stored(page)).find((k) => k.includes(":pr:")) as string;
  const draft = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? "null"), slot);
  const setDraft = (d: unknown) => page.evaluate(([k, v]) => localStorage.setItem(k as string, v as string), [slot, JSON.stringify(d)]);
  await setDraft({ ...(await draft()), head: "0".repeat(40) });
  await page.reload();
  await primary(page).click();
  await expect(title).toHaveValue("My own title");
  await expect(dialog.locator("[data-pr-text-behind]")).toContainText("This change has new commits since you typed your text.");
  await dialog.getByRole("button", { name: "Use the text of Claude" }).click();
  await expect(title).not.toHaveValue("My own title");
  await expect(dialog.locator("[data-pr-text-behind]")).toHaveCount(0);

  // Cancel drops it.
  await title.fill("My own title");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(await stored(page)).toEqual([]);
  await primary(page).click();
  await expect(title).not.toHaveValue("My own title");
  await title.fill("My second title");

  // A refused send keeps the text.
  const refuse = /\/parts\/\d+\/pr$/;
  await page.route(refuse, (route) => route.fulfill({ status: 409, json: { error: "Not now." } }));
  await dialog.getByRole("button", { name: "Push and open PR" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Not now.");
  await page.unroute(refuse);
  await expect.poll(draft).toMatchObject({ title: "My second title", sent: false });

  // 4. The PR opens while the dialog has your text, as the PR grant does it.
  const t = await taskOf(page);
  const part = t.parts[0]?.id;
  const sent = await api(page, "POST", `${taskPath(page)}/parts/${part}/pr`, { version: t.version, reviewers: [] });
  expect(sent.status).toBe(200);
  expect((await taskRemote()).creates).toHaveLength(1);
  const kept = page.locator("[data-kept-pr-text]");
  await expect(dialog).toHaveCount(0);
  await expect(kept).toContainText("the app still holds a text that you typed for it");
  await expect(kept).toContainText("My second title");
  // AC-PRG292: the action comes back, for example after a declined PR. The dialog of the old click stays closed.
  const { version } = await taskOf(page);
  const read = /\/api\/tasks\/\d+$/;
  await page.route(read, (route) => route.fulfill({ json: t }));
  expect((await api(page, "PUT", `${taskPath(page)}/note`, { version, note: "A change of the task." })).status).toBe(200);
  await expect(primary(page)).toHaveText("Push and open the PR…");
  await expect(dialog).toHaveCount(0);
  await page.unroute(read);
  await page.reload();
  await expect(kept).toContainText("My second title");
  const last = await draft();
  await kept.getByRole("button", { name: "Discard" }).click();
  await expect(kept).toHaveCount(0);
  expect(await stored(page)).toEqual([]);
  // A text that "Push and open PR" sent is in the PR, so it goes without a word.
  await setDraft({ ...last, sent: true });
  await page.reload();
  await expect(status(page)).toBeVisible();
  await expect.poll(() => stored(page)).toEqual([]);
  await expect(kept).toHaveCount(0);
});
