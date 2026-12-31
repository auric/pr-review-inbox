// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/wait-for-slot.md in the browser: a fix waits for the review of its pull request (A5), an older fix goes before a
// younger task step (A12), and a typed question survives a reload and a restart of the service while it waits (A15).
// Runs against serve.ts only: the fake Bitbucket, the fake Jira, and the fake Claude Code CLI. Each run hangs until the test ends it.
import { expect, type Page, test } from "@playwright/test";
import { buildTask, control, E2E_JIRA_TOKEN, E2E_TOKEN, FAKE_URL, JIRA_URL, makeClone, openApp, taskPrefix } from "./control";

const OWN = "Release the write lock after each entry";
const THREAD = 5000003;
const LOCK = 5000001;
const RUN_MS = 60_000;
const QUESTION = "Which callers of flush() are not updated?";

const note = (page: Page) => page.locator("#review-note");
const waiting = (page: Page) => note(page).locator("[data-wait]");
const runRow = (page: Page, kind: string) => page.locator(`[data-run-kind='${kind}']`);
const box = (page: Page) => page.locator("#ask-q");
const foot = (page: Page) => page.locator("#ask-foot");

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
type Run = { id: number; pr: number; kind: string };
const runs = async (page: Page, kind: string) => (await call<Run[]>(page, "GET", "/api/runs")).filter((r) => r.kind === kind);

async function connect(page: Page, state: { author: true; own?: true; task?: true }, runsAtOnce?: number) {
  await control("reset");
  await control("claude", { stream: "tree", hang: true });
  await openApp(page);
  await page.getByLabel("Bitbucket URL").fill(FAKE_URL);
  await page.getByLabel("Access token").fill(E2E_TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Access token")).toBeHidden();
  await control("state", state);
  if (runsAtOnce) {
    const { baseUrl } = await call<{ baseUrl: string }>(page, "GET", "/api/settings");
    await call(page, "PUT", "/api/settings", { baseUrl, runLimits: { runsAtOnce } });
    await page.reload();
  }
}
async function openOwn(page: Page) {
  await page.locator("[data-row]", { hasText: OWN }).first().click();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(OWN);
}
async function startReview(page: Page) {
  await page.keyboard.press("Shift+R");
  await page.locator("#brief").getByRole("button", { name: "Start review" }).click();
  await expect(runRow(page, "review")).toHaveAttribute("data-run-state", "running", { timeout: RUN_MS });
}
const sheetOf = (page: Page) => page.getByRole("dialog", { name: "Judge comments", exact: true });
async function openThread(page: Page, id: number) {
  const head = page.locator(`#th-${id}`);
  await expect(async () => {
    if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
    await expect(head).toHaveAttribute("aria-expanded", "true", { timeout: 1000 });
  }).toPass();
}
// Fix in a thread opens the sheet with its tick.
async function fixThread(page: Page, id: number) {
  await openThread(page, id);
  await page.locator(`#t-${id}`).getByRole("button", { name: "Fix", exact: true }).click();
}
// Fix in the thread of the own comment, then Propose in the sheet.
async function proposeFix(page: Page) {
  await fixThread(page, THREAD);
  const sheet = sheetOf(page);
  await sheet.getByRole("button", { name: "Propose fixes for 1" }).click();
  await expect(sheet).toBeHidden();
}

test("A5: a fix during a review waits with a line and Cancel, and it starts when the review ends", async ({ page }) => {
  await connect(page, { author: true, own: true });
  await openOwn(page);
  await startReview(page);
  await proposeFix(page);
  await expect(waiting(page)).toHaveCount(1);
  await expect(waiting(page)).toContainText("The fix waits. It starts when the review ends.");
  await expect(note(page)).toBeFocused();
  // A waiting start has no run row.
  expect(await runs(page, "fix")).toEqual([]);

  // Cancel ends the wait only.
  await waiting(page).getByRole("button", { name: "Cancel" }).click();
  await expect(waiting(page)).toHaveCount(0);
  await expect(runRow(page, "review")).toHaveAttribute("data-run-state", "running");

  await proposeFix(page);
  await expect(waiting(page)).toHaveCount(1);
  await runRow(page, "review").getByRole("button", { name: "Cancel" }).click();
  await expect(runRow(page, "fix")).toHaveAttribute("data-run-state", "running", { timeout: RUN_MS });
  await expect(waiting(page)).toHaveCount(0);
  expect(await runs(page, "fix")).toHaveLength(1);
});

// One small part, so the approval starts one implement step.
const NO_COVERAGE = { read: [], skipped: [], unavailable: [], notChecked: [] };
const SPEC = {
  title: "Name the app state in the README",
  size: "small",
  estimate: { parts: 1, lines: 5, files: 1, modules: ["docs"], db: false, api: false, unknowns: [] },
  map: [{ path: "README.md", line: 1, symbol: "", kind: "change", what: "The title line." }],
  change: "Add the word works to the title line of the README.",
  design: null,
  spec: null,
  parts: [
    {
      n: 1,
      kind: "part",
      title: "README title",
      goal: "README title.",
      lines: 5,
      acceptance: [{ id: "A1", text: "README.md changes." }],
      tests: [{ test: "tests/p1.test.ts", proves: ["A1"] }],
      tasks: [{ id: "T1", title: "README title", files: ["README.md"], run: ["tests/p1.test.ts"], done: "The test passes." }],
    },
  ],
  testing: { commands: [{ name: "test", kind: "test", argv: ["bun", "test"] }], services: [], notes: "" },
  flag: null,
  questions: [],
  coverage: NO_COVERAGE,
};

test("A12: with the limit 1, an older fix goes before a younger step of a task", async ({ page }) => {
  await connect(page, { author: true, own: true, task: true }, 1);
  await call(page, "PUT", "/api/settings/jira", { baseUrl: JIRA_URL, token: E2E_JIRA_TOKEN });
  const prs = await call<{ id: number; prId: number }[]>(page, "GET", "/api/prs");
  await call(page, "PUT", `/api/prs/${prs.find((p) => p.prId === 1001)?.id}/clone`, { path: await makeClone(1001) });
  await control("claude", { stream: "task", spec: SPEC });
  await page.reload();
  await buildTask(page, "PROJ1/sample-repo-2");
  const primary = page.locator("[data-task-stop] [data-primary]");
  await expect(primary).toHaveText("Send answers", { timeout: RUN_MS });
  await primary.click();
  const status = page.locator("#task-status");
  await expect(status).toHaveText(/^The plan is ready/, { timeout: RUN_MS });
  const task = page.url();

  await control("claude", { stream: "tree", hang: true });
  await page.goto("/");
  await openOwn(page);
  await startReview(page);
  await proposeFix(page);
  await expect(waiting(page)).toContainText("The fix waits.");

  await page.goto(task);
  await taskPrefix(page);
  await page.locator("[data-primary]").click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();
  await expect(status).toContainText(/Waiting for/, { timeout: RUN_MS });
  const [review] = await runs(page, "review");
  await call(page, "POST", `/api/runs/${review?.id}/cancel`);
  // The fix takes the one slot, and the step still waits.
  const running = async () => (await call<{ running: { kind: string }[] }>(page, "GET", "/api/runs/slots")).running.map((r) => r.kind);
  await expect.poll(running, { timeout: RUN_MS }).toEqual(["fix"]);
  await expect(status).toContainText(/Waiting for/);
  const [fix] = await runs(page, "fix");
  await call(page, "POST", `/api/runs/${fix?.id}/cancel`);
  await expect.poll(running, { timeout: RUN_MS }).toEqual(["implement"]);
});

const LINE = "The question waits, place 1 of 1. It starts when a question ends.";
// Three questions run, and the fourth waits.
async function fourth(page: Page) {
  await connect(page, { author: true });
  await openOwn(page);
  await page.keyboard.press("q");
  for (const n of [1, 2, 3]) {
    if (n > 1) await page.locator("#ask").getByRole("button", { name: "New question" }).click();
    await box(page).fill(`Question ${n}?`);
    await box(page).press("Control+Enter");
    await expect(page.locator("[data-ask]")).toHaveCount(n);
  }
  await page.locator("#ask").getByRole("button", { name: "New question" }).click();
  await box(page).fill(QUESTION);
  await box(page).press("Control+Enter");
  await expect(foot(page)).toHaveText("The question waits.");
}

test("A15: a waiting question keeps its text after a reload and after a restart, and nothing starts by itself", async ({ page }) => {
  await fourth(page);
  await expect(box(page)).toHaveValue(QUESTION);
  await expect(box(page)).toHaveAttribute("readonly", "");
  await expect(waiting(page)).toHaveCount(1);

  await page.reload();
  await expect(waiting(page)).toContainText(LINE);
  await expect(waiting(page)).toContainText(QUESTION);
  if (!(await box(page).isVisible())) await page.keyboard.press("q");
  await expect(box(page)).toHaveValue(QUESTION);
  await expect(foot(page)).toHaveText("The question waits.");

  await control("restart");
  await page.reload();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(OWN);
  await expect(waiting(page)).toHaveCount(0);
  if (!(await box(page).isVisible())) await page.keyboard.press("q");
  await expect(box(page)).toHaveValue(QUESTION);
  await expect(box(page)).not.toHaveAttribute("readonly");
  expect(await call(page, "GET", "/api/runs/slots")).toMatchObject({ running: [], questions: { running: [] } });
  expect(await runs(page, "ask")).toHaveLength(3);
});

test("A16, A17: a question that started while the page was closed leaves an empty box, and the same question typed again stays", async ({
  page,
}) => {
  await fourth(page);
  const url = page.url();
  await page.goto("about:blank");
  await control("claude", { stream: "tree" });
  const other = await page.context().newPage();
  await openApp(other);
  const first = (await runs(other, "ask")).map((r) => r.id).sort((a, b) => a - b)[0];
  await call(other, "POST", `/api/runs/${first}/cancel`);
  await expect.poll(async () => (await runs(other, "ask")).length, { timeout: RUN_MS }).toBe(4);
  await other.close();

  await page.goto(url);
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(OWN);
  await expect(waiting(page)).toHaveCount(0);
  if (!(await box(page).isVisible())) await page.keyboard.press("q");
  await expect(page.locator("[data-ask]").first()).toBeVisible();
  await expect(box(page)).toHaveValue("");
  await box(page).fill(QUESTION);
  await page.reload();
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(OWN);
  if (!(await box(page).isVisible())) await page.keyboard.press("q");
  await expect(box(page)).toHaveValue(QUESTION);
});

test("a message about a finding waits for a fix run: Cancel opens its box with the text, and a run end sends it", async ({ page }) => {
  await connect(page, { author: true, own: true });
  await openOwn(page);
  await control("claude", { stream: "tree" });
  await page.keyboard.press("Shift+R");
  await page.locator("#brief").getByRole("button", { name: "Start review" }).click();
  await expect(runRow(page, "review")).toHaveAttribute("data-run-state", "done", { timeout: RUN_MS });
  const id = await page.locator("[data-draft]").first().getAttribute("data-draft");

  await control("claude", { stream: "tree", hang: true });
  await proposeFix(page);
  await expect(runRow(page, "fix")).toHaveAttribute("data-run-state", "running", { timeout: RUN_MS });
  await page.locator(`#talk-link-${id}`).click();
  const talk = page.locator(`#talk-${id}`);
  const text = page.locator(`#talk-${id}-box`);
  await text.fill(QUESTION);
  await text.press("Control+Enter");
  await expect(talk).toContainText("The message waits.");
  await expect(waiting(page)).toContainText("The message waits. It starts when the fix run ends.");
  await expect(text).toHaveAttribute("readonly", "");
  await expect(text).toHaveValue(QUESTION);

  await talk.getByRole("button", { name: "Cancel" }).click();
  await expect(waiting(page)).toHaveCount(0);
  await expect(text).not.toHaveAttribute("readonly");
  await expect(text).toHaveValue(QUESTION);
  await expect(text).toBeFocused();

  await text.press("Control+Enter");
  await expect(talk).toContainText("The message waits.");
  await runRow(page, "fix").getByRole("button", { name: "Cancel" }).click();
  await expect(talk.locator("[data-turn]")).toHaveCount(1, { timeout: RUN_MS });
  await expect(text).toHaveValue("");
  await expect(waiting(page)).toHaveCount(0);
});

test("a start that leaves out a comment of another waiting start says so at its button, until the next act there", async ({ page }) => {
  await connect(page, { author: true });
  await openOwn(page);
  await startReview(page);
  const sheet = sheetOf(page);
  const left = sheet.locator("#judge-left-out");
  await fixThread(page, LOCK);
  await sheet.getByRole("button", { name: "Judge 1 comment" }).click();
  await expect(sheet).toBeHidden();
  await expect(waiting(page)).toHaveCount(1);

  await page.locator("#fix-btn").click();
  await sheet.getByRole("button", { name: "Judge 2 comments" }).click();
  await expect(left).toHaveText(/^The judge run waits\. .+ is already in /);
  await expect(waiting(page)).toHaveCount(2);
  await sheet.getByRole("checkbox", { name: /Then propose fixes/ }).click();
  await expect(left).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Every thread is taken, so the next start is refused with the same sentence.
  await page.locator("#replies-btn").click();
  await expect(page.locator("[data-slot=toast-content]", { hasText: "The reply drafts did not start" })).toContainText("already in");
  await expect(waiting(page)).toHaveCount(2);
  expect(await runs(page, "reply")).toEqual([]);
});

test("Draft replies in the header says under its line which thread another start has", async ({ page }) => {
  await connect(page, { author: true });
  await openOwn(page);
  await startReview(page);
  await openThread(page, LOCK);
  await page.locator(`#t-${LOCK}`).getByRole("button", { name: "Draft reply" }).click();
  await expect(waiting(page)).toHaveCount(1);
  await page.locator("#replies-btn").click();
  await expect(waiting(page)).toHaveCount(2);
  await expect(waiting(page).nth(1)).toContainText(/ is already in /);
  await expect(waiting(page).nth(0)).not.toContainText("already in");
  await expect(note(page)).toBeFocused();
});

test("the same message on two fix cards: the fix of one card leaves the text and the pasted output of the other", async ({ page }) => {
  const [A, B] = [LOCK, 5000002];
  const SAME = "It does not compile.";
  const OUTPUT = "flush.ts:3: error";
  await connect(page, { author: true });
  await openOwn(page);
  await control("claude", {
    stream: "tree",
    fix: {
      summary: "Two fixes.",
      threads: [A, B].map((thread) => ({ thread, fixed: true, reason: "Release the lock.", proof: null })),
      edits: [
        { thread: A, path: "src/cache/flush.ts", old: "    lock.release();\n", new: "    lock.free();\n" },
        { thread: B, path: "src/new.ts", old: "", new: "export const a = 1;\n" },
      ],
      coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
    },
  });
  const pr = (await call<{ id: number; prId: number }[]>(page, "GET", "/api/prs")).find((p) => p.prId === 1004)?.id;
  await call(page, "POST", `/api/prs/${pr}/fix-run`, { threads: [A, B] });
  const card = (t: number) => page.locator(`#t-${t} [data-fix]`);
  const field = (t: number) => card(t).getByLabel("What does not work?");
  const output = (t: number) => card(t).getByLabel("Build or test output");
  const open = async (t: number) => {
    await openThread(page, t);
    if (!(await field(t).count())) await card(t).getByRole("button", { name: "Tell Claude…" }).click();
  };
  for (const t of [A, B]) {
    await openThread(page, t);
    await expect(card(t).getByRole("button", { name: "Tell Claude…" })).toBeVisible({ timeout: RUN_MS });
  }
  await control("claude", { stream: "tree", hang: true });
  await startReview(page);
  for (const t of [A, B]) {
    await open(t);
    await card(t).getByText("Paste output").click();
    await output(t).fill(OUTPUT);
    await field(t).fill(SAME);
    await field(t).press("Control+Enter");
    await expect(field(t)).toHaveAttribute("readonly", "");
  }
  await expect(waiting(page)).toHaveCount(2);
  await runRow(page, "review").getByRole("button", { name: "Cancel" }).click();
  // The field of A closes when the page knows its run.
  await expect(field(A)).toHaveCount(0, { timeout: RUN_MS });
  await expect(waiting(page)).toHaveCount(1);
  const kept = async () => {
    await open(B);
    await expect(field(B)).toHaveValue(SAME);
    await expect(output(B)).toHaveValue(OUTPUT);
  };
  await kept();
  await expect(field(B)).toHaveAttribute("readonly", "");
  await page.reload();
  await expect(waiting(page)).toHaveCount(1);
  await kept();
  await waiting(page).getByRole("button", { name: "Cancel" }).click();
  await expect(waiting(page)).toHaveCount(0);
  await expect(field(B)).not.toHaveAttribute("readonly");
  await kept();
  await page.reload();
  await kept();
});

test("a question that waited, started, and was cancelled while the page was closed is in the box again", async ({ page }) => {
  await fourth(page);
  const url = page.url();
  await page.goto("about:blank");
  const other = await page.context().newPage();
  await openApp(other);
  const ids = async () => (await runs(other, "ask")).map((r) => r.id).sort((a, b) => a - b);
  await call(other, "POST", `/api/runs/${(await ids())[0]}/cancel`);
  await expect.poll(async () => (await ids()).length, { timeout: RUN_MS }).toBe(4);
  const last = (await ids())[3];
  await call(other, "POST", `/api/runs/${last}/cancel`);
  await expect
    .poll(async () => (await call<{ run: { status: string } }>(other, "GET", `/api/runs/${last}`)).run.status, { timeout: RUN_MS })
    .toBe("cancelled");
  await other.close();
  await page.goto(url);
  await expect(page.locator("section[aria-label='Details'] h1")).toHaveText(OWN);
  if (!(await box(page).isVisible())) await page.keyboard.press("q");
  await expect(box(page)).toHaveValue(QUESTION);
  await expect(box(page)).not.toHaveAttribute("readonly");
});

test("with the limit 1, a start behind the review of another pull request names its place", async ({ page }) => {
  await connect(page, { author: true }, 1);
  await openOwn(page);
  await startReview(page);
  const other = (await call<{ id: number; prId: number }[]>(page, "GET", "/api/prs")).find((p) => p.prId === 1001)?.id;
  await call(page, "POST", `/api/prs/${other}/review`, {});
  await expect
    .poll(async () => (await call<{ queue?: { waiting: unknown[] } }>(page, "GET", "/api/runs/slots")).queue?.waiting.length)
    .toBe(1);
  await openThread(page, LOCK);
  await page.locator(`#t-${LOCK}`).getByRole("button", { name: "Draft reply" }).click();
  await expect(waiting(page)).toContainText("place 2 of 2. They start after the review. Claude runs 1 run at once, your limit.");
});
