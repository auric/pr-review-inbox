// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The screenshots of the README and docs/guide/, from the demo (scripts/demo.ts): synthetic data, a fake Bitbucket, a fake Jira, and the fake CLI.
// Usage: bun run screenshots. It builds the UI, starts the demo on SHOTS_PORT (default 7419), and writes WebP files to docs/screenshots/.
// SHOTS_OUT sets another output folder, for a check run that keeps the committed images.
// The demo gets its own temp folder, so the script can delete every file that the demo makes. The run log shows paths in it.
// So on Windows the folder is at the drive root, outside the user profile. SHOTS_TEMP sets another parent folder.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type Browser, chromium, type Locator, type Page } from "@playwright/test";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = resolve(process.env.SHOTS_OUT || join(ROOT, "docs", "screenshots"));
const PORT = Number(process.env.SHOTS_PORT || 7419);
const BASE = `http://127.0.0.1:${PORT}`;
// A loaded machine can take minutes to build and start the demo or to finish a fake run.
const START_MS = 300_000;
const RUN_MS = 300_000;
const WIDE = { width: 1440, height: 900 };
// The shots of a sheet: the page beside the 520 px sheet keeps more than 560 px, so it shows the wide-pane layout.
const SHEET = { width: 1680, height: 900 };
const NARROW = { width: 400, height: 860 };
// The browser takes the locale and the time zone of this computer by default. The shots use English text and one zone.
const LOCALE = { locale: "en-US", timezoneId: "UTC" } as const;

// Starts the demo and resolves when it prints its URL. seed: with the task ABC-10750 that waits on a repository request, or with the task
// ABC-10760 whose PR has two failed builds.
function startDemo(temp: string, seed?: "DEMO_REPO_ASK" | "DEMO_RED_BUILDS"): Promise<ChildProcess> {
  const seeds = { DEMO_REPO_ASK: "0", DEMO_RED_BUILDS: "0", ...(seed && { [seed]: "1" }) };
  const env = { ...process.env, DEMO_PORT: String(PORT), ...seeds, TEMP: temp, TMP: temp, TMPDIR: temp };
  const child = spawn("bun", ["scripts/demo.ts"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "inherit"] });
  return new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(new Error(`The demo did not start in ${START_MS} ms.`)), START_MS);
    let out = "";
    child.stdout?.on("data", (d: Buffer) => {
      out += d.toString();
      if (out.includes(`demo: ${BASE}/`)) {
        clearTimeout(timer);
        ok(child);
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      fail(new Error(`The demo exited with code ${code}:\n${out}`));
    });
  });
}

// Windows has no SIGTERM handler, so taskkill ends the demo and its children. The temp folder removal then cleans up.
async function stopDemo(child: ChildProcess) {
  if (child.exitCode !== null || !child.pid) return;
  const exited = new Promise((ok) => child.once("exit", ok));
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
  else child.kill("SIGTERM");
  await Promise.race([exited, new Promise((ok) => setTimeout(ok, 10_000))]);
}

// The main button of the stop card sends the questions form. Another main button there lets the click time out.
const sendAnswers = (page: Page) => page.locator("[data-task-stop] [data-primary]", { hasText: /^Send answers$/ }).click();

// Chromium encodes the PNG screenshot as WebP, so the script needs no image package.
let encoder: Page;
async function save(page: Page, name: string, clip?: Locator) {
  const png = clip ? await clip.screenshot() : await page.screenshot();
  const webp = await encoder.evaluate(async (b64) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
    const blob = await canvas.convertToBlob({ type: "image/webp", quality: 0.9 });
    return new Promise<string>((ok) => {
      const reader = new FileReader();
      reader.onload = () => ok(String(reader.result));
      reader.readAsDataURL(blob);
    });
  }, png.toString("base64"));
  const file = join(OUT, `${name}.webp`);
  writeFileSync(file, Buffer.from(webp.slice(webp.indexOf(",") + 1), "base64"));
  console.log(`${name}.webp ${Math.round(statSync(file).size / 1024)} KB`);
}

// Puts the element near the top of its scroll pane. The gap keeps it clear of the compact title row.
const toTop = (l: Locator, gap = 0) =>
  l.evaluate((e, gap) => {
    e.scrollIntoView({ block: "start" });
    let pane = e.parentElement;
    while (pane && pane.scrollHeight <= pane.clientHeight) pane = pane.parentElement;
    pane?.scrollBy({ top: -gap });
  }, gap);

// A colleague's commit on topic/sample-4, the base of the demo task. scripts/demo.ts keeps its git remote in
// <temp>/review-loop-demo-claude-*/remote.git. git gets an empty config, so no signing or hook of the user runs.
function moveDemoBase(files: Record<string, string>, message: string) {
  const dir = readdirSync(temp).find((n) => n.startsWith("review-loop-demo-claude-"));
  if (!dir) throw new Error("The git remote of the demo is missing.");
  const config = join(temp, "empty.gitconfig");
  writeFileSync(config, "");
  const env = {
    ...process.env,
    GIT_DIR: join(temp, dir, "remote.git"),
    GIT_INDEX_FILE: join(temp, "base.index"),
    GIT_CONFIG_GLOBAL: config,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Demo",
    GIT_AUTHOR_EMAIL: "demo@example.invalid",
    GIT_COMMITTER_NAME: "Demo",
    GIT_COMMITTER_EMAIL: "demo@example.invalid",
  };
  const git = (args: string[], input?: string) => {
    const r = spawnSync("git", args, { env, input, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  const ref = "refs/heads/topic/sample-4";
  const parent = git(["rev-parse", ref]);
  git(["read-tree", parent]);
  for (const [path, text] of Object.entries(files))
    git(["update-index", "--add", "--cacheinfo", `100644,${git(["hash-object", "-w", "--stdin"], text)},${path}`]);
  git(["update-ref", ref, git(["commit-tree", git(["write-tree"]), "-p", parent, "-m", message]), parent]);
}

// It fails on the flush code of the demo base and passes on the flush code of the build (scripts/demo.ts TASK_FLUSH).
const LOCK_TEST = `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

test("flush releases the lock in a finally block", () => {
  expect(readFileSync("src/cache/flush.ts", "utf8").includes("} finally {")).toBe(true);
});
`;

const row = (page: Page, title: string) => page.locator("[data-row]", { hasText: title }).first();
const runRow = (page: Page, kind: string) => page.locator(`[data-run-kind='${kind}']`);

// Waits until the run that start() makes shows as done. The demo seeds done runs, so a match on the kind and state alone can find an older run.
async function runDone(page: Page, kind: string, path: string, start: () => Promise<unknown>) {
  const [res] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith(path), { timeout: RUN_MS }),
    start(),
  ]);
  if (!res.ok()) throw new Error(`POST ${path} failed with ${res.status()}: ${await res.text()}`);
  const { id } = (await res.json()) as { id: number };
  await page.locator(`[data-run-kind='${kind}'][data-run-id='${id}'][data-run-state='done']`).waitFor({ timeout: RUN_MS });
}

// Turns the hidden switch judge-proof of the Review profile on or off through the settings API. It has no control in the editor
// (docs/plans/judge-comments.md). Reply runs have its lines by default; it still changes the fix runs.
async function judgeProof(page: Page, on: boolean) {
  const status = await page.evaluate(async (on) => {
    const headers = {
      "X-RL-Session": document.querySelector<HTMLMetaElement>('meta[name="rl-session"]')?.content ?? "",
      "Content-Type": "application/json",
    };
    const s = (await (await fetch("/api/settings", { headers })).json()) as {
      baseUrl: string;
      profiles: { id: string; variants?: string[] }[];
    };
    const profiles = s.profiles.map((p) =>
      p.id === "general"
        ? { ...p, variants: [...(p.variants ?? []).filter((v) => v !== "judge-proof"), ...(on ? ["judge-proof"] : [])] }
        : p,
    );
    return (await fetch("/api/settings", { method: "PUT", headers, body: JSON.stringify({ baseUrl: s.baseUrl, profiles }) })).status;
  }, on);
  if (status !== 200) throw new Error(`PUT /api/settings failed with ${status}`);
}

async function openPr(page: Page, title: string) {
  await row(page, title).click();
  await page.locator("#s-threads").waitFor();
}

// Shift+R opens the brief. Ctrl+Enter starts the review. brief: a callback while the brief is open.
async function review(page: Page, brief?: () => Promise<void>) {
  await page.keyboard.press("Shift+R");
  const note = page.getByLabel("Your note");
  await note.waitFor();
  await brief?.();
  await runDone(page, "review", "/review", () => note.press("Control+Enter"));
}

async function shots(browser: Browser) {
  const ctx = await browser.newContext({ viewport: WIDE, colorScheme: "light", reducedMotion: "reduce", ...LOCALE });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`);
  await openPr(page, "Take the cache lock");
  await review(page, async () => {
    await page.getByLabel("Your note").fill("Check the lock order in evict(). Callers hold the cache lock today.");
    await save(page, "brief");
  });
  // The open line "How this review ran": the "Not checked" list, the refuted points with their reasons, and the risk list.
  const how = runRow(page, "review").getByRole("button", { name: /^How this review ran/ });
  await how.click();
  await runRow(page, "review")
    .getByRole("button", { name: /refuted by the check/ })
    .click();
  // The risk list: each finder risk with its outcome, and the confirmed one with its draft (risk-check.md section 4.8).
  await runRow(page, "review")
    .getByRole("button", { name: /^Risks: / })
    .click();
  await toTop(page.locator("#runline"), 50);
  await save(page, "review");
  // Closed again, so the hero shows the drafts under the summary.
  await how.click();
  // The Drafts list with its counts, its check chips, and the open "More" fold.
  await page.getByRole("button", { name: /^More \(/ }).click();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  // The rows of the fold fade in (.rl-enter).
  await page.waitForTimeout(400);
  await toTop(page.locator("#s-drafts"), 16);
  await save(page, "drafts");
  await page.setViewportSize(SHEET);
  await page.keyboard.press("3");
  await page.getByRole("dialog", { name: "Review run log" }).waitFor();
  // The log opens at its end. Its start shows the first agent and its calls.
  await page.locator("ol[aria-label='Tool calls']").evaluate((e) => e.scrollTo({ top: 0 }));
  await save(page, "run-log");
  await page.keyboard.press("Escape");
  await page.setViewportSize(WIDE);
  // The hero: the inbox and the pull request with its review. The compact title row hides when the pane is back at the top.
  await page.keyboard.press("1");
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.waitForTimeout(500);
  await save(page, "inbox-light");
  // Ask Claude about a finding (docs/plans/review-v2/spec.md section 2.1): t opens the talk under the first card. The answer changes
  // the point, so the card shows the new text as a word diff (scripts/demo.ts DISCUSS).
  const first = page.locator("[data-draft]").first();
  await first.locator("[data-row-head]").focus();
  await page.keyboard.press("t");
  const talkBox = first.locator("[data-talk] textarea");
  await talkBox.fill("evict() takes the cache lock before it calls flush(). Is this still a blocker?");
  await talkBox.press("Control+Enter");
  await first.locator("[data-talk] [data-verdict]").waitFor({ timeout: RUN_MS });
  await first.locator("[data-revision]").waitFor();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  // The pointer leaves the "More" fold, so no row shows its hover color.
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  // The card actions, the new text, and the talk under them.
  await toTop(first.locator("[data-revision]"), 150);
  await save(page, "discuss");
  // Keep mine and Esc: the card is as before for the next shots.
  await first.locator("[data-revision]").getByRole("button", { name: "Keep mine" }).click();
  await first.locator("[data-revision]").waitFor({ state: "detached" });
  await talkBox.focus();
  await page.keyboard.press("Escape");
  await first.locator("[data-talk]").waitFor({ state: "detached" });
  // A discard offers the reason chips on the card. One chip is picked.
  await page.locator("[data-draft]").first().getByRole("button", { name: "Discard" }).click();
  const chips = page.locator("[data-reason-chips]");
  await chips.getByRole("button", { name: "Not a bug" }).click();
  await chips.locator("[aria-pressed='true']").waitFor();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await toTop(page.locator("#s-drafts"), 16);
  await save(page, "discard-reason");

  // Judge comments on my own PR: a review, then F opens the sheet with the three reviewer comments ticked. The hidden switch
  // judge-proof is on for the judge chain only, so the fix run gives proofs, and the review runs and Settings keep the shipped prompt
  // version.
  await openPr(page, "Release the write lock after each entry");
  await review(page);
  await judgeProof(page, true);
  await page.setViewportSize(SHEET);
  // The focus scrolls the page to the button, then moves to the pane, so the tooltip of the button does not cover the page.
  await page.locator("#fix-btn").focus();
  await page.locator("section[aria-label='Details']").evaluate((e) => e.focus({ preventScroll: true }));
  await page.keyboard.press("Shift+F");
  const sheet = page.getByRole("dialog", { name: "Judge comments", exact: true });
  await sheet.getByRole("button", { name: "Judge 3 comments" }).waitFor();
  await save(page, "judge-comments");
  // The judge run, then the fix run that the server starts for the valid and partly valid comments (scripts/demo.ts REPLIES).
  await runDone(page, "reply", "/reply-run", () => sheet.getByRole("button", { name: "Judge 3 comments" }).click());
  await sheet.locator("[data-judge-row='2000']").getByText("Fix proposed").waitFor({ timeout: RUN_MS });
  await sheet.locator("[data-judge-row='2020']").getByText("Quote found at").waitFor();
  await sheet.locator("[data-judge-row='2020']").getByRole("button", { name: "Details" }).click();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  // The pointer moves away from the main button of the sheet, so the button does not show its hover color.
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  await save(page, "judge-verdicts");
  await sheet.locator("[data-judge-row='2020'] [data-nav='head']").focus();
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "hidden" });
  await page.setViewportSize(WIDE);
  await judgeProof(page, false);
  // The first thread shows its outcome line, its reply draft, and its fix card.
  const head = page.locator("#th-2000");
  if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
  await page.locator("#t-2000 [data-fix] [data-edit]").waitFor();
  // The fix bar shows the clone buttons when the app has read the state of the clone.
  await page.getByRole("button", { name: "Open the clone folder" }).waitFor();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await toTop(page.locator("#t-2000"), 64);
  // The compact title and the buttons of the bottom bar show after the resize and the scroll.
  await page.waitForTimeout(400);
  await save(page, "fix-thread");

  // Write description on my own PR: the proposal form under the description.
  await page.getByRole("button", { name: "Write description" }).click();
  await page.getByRole("form", { name: "Proposed description" }).waitFor({ timeout: RUN_MS });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await toTop(page.locator("#s-overview"), 16);
  await save(page, "describe");

  // Thread history: the resolved thread 3000 of my other PR, with its draft, my edit, the fix commit, the revision, the post, and
  // the resolve (scripts/demo.ts). Show changes opens the word diff of my edit.
  await openPr(page, "Replace the polling timer");
  await page.getByRole("button", { name: /^Show \d+ resolved$/ }).click();
  const resolved = page.locator("#th-3000");
  if ((await resolved.getAttribute("aria-expanded")) !== "true") await resolved.click();
  await page.locator("#t-3000").getByRole("button", { name: "More for this thread" }).click();
  await page.getByRole("menuitem", { name: "Show history" }).click();
  const history = page.locator("#hist-3000");
  await history.locator("[data-history-line]").first().waitFor();
  await history.getByRole("button", { name: "Show changes" }).click();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await toTop(history, 120);
  // The word diff fades in.
  await page.waitForTimeout(400);
  await save(page, "thread-history");
  // PR notes (scripts/demo.ts): the Notes block with a kept note and a suggestion, and the draft card that cites another thread.
  await page.locator(`#s-notes [data-note-ref]`).waitFor();
  await toTop(page.locator("#s-notes"), 16);
  await save(page, "notes");
  const card = page.locator("#t-1000003 [data-reply-draft]");
  await card.locator("[data-note-suggestion]").waitFor();
  await toTop(page.locator("#t-1000003"), 64);
  await save(page, "reply-note");

  // Build a Jira task (docs/plans/review-v2/spec.md section 7.2): the Build form of the Tasks view, the questions with the recommended
  // answers preselected, the plan with the first-use warning, then the change that waits for its PR (scripts/demo.ts TASK_*).
  // The pointer moves away after each click, so no button shows its hover color. The button color has a short transition.
  const rest = async () => {
    await page.mouse.move(0, 0);
    await page.waitForTimeout(400);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  };
  await page.getByRole("button", { name: /^Tasks: / }).click();
  await page.getByRole("button", { name: "Build a Jira task" }).click();
  const build = page.getByRole("form", { name: "Build a Jira task" });
  await build.getByLabel("Jira key").fill("ABC-10688");
  await build.getByLabel("Main repository").click();
  await build.getByLabel("Main repository").fill("PROJ1/sample-repo-4");
  await build.getByRole("listbox", { name: "Repositories" }).getByRole("option", { name: "PROJ1/sample-repo-4", exact: true }).click();
  await build.getByRole("button", { name: "Read the task" }).click();
  // docs/plans/review-v2/writing-subagents.md AW3a: the Workflow select with the preset. "Task setup" of the Task view names it.
  await build.getByLabel("Workflow").selectOption({ label: "Lead and agents" });
  // 066_task_note.sql: the note of the task. "Task setup" of the Task view shows it.
  await build.getByLabel(/^Note for \S+ \(optional\)$/).fill("Read the ponytail skill first.");
  await build.getByRole("button", { name: "Build this task" }).waitFor();
  await rest();
  await save(page, "task-form", page.locator("header", { has: build }));
  // spec.md section 6.7, Baseline: the part base gets a red test, and the build makes it pass. The test of the Tell Claude message below
  // fails with the same error line, so the part stops at red_before.
  moveDemoBase({ "tests/lock.test.ts": LOCK_TEST }, "Add a test for the lock release");
  await build.getByRole("button", { name: "Build this task" }).click();
  const questions = page.locator("#task-questions");
  await questions.waitFor({ timeout: RUN_MS });
  await rest();
  await save(page, "task-questions");
  await sendAnswers(page);
  await page.locator("#task-plan").waitFor({ timeout: RUN_MS });
  // spec.md section 6.22.5: the plan check and the repair of ABC-10688 (scripts/demo.ts CHECK_MAJOR) end before the approval.
  await page.locator("[data-primary]", { hasText: "Approve the plan" }).waitFor({ timeout: 3 * RUN_MS });
  await toTop(page.locator("[data-task]"));
  await rest();
  await save(page, "task-plan");
  // "Commands Claude may run" (spec.md section 6.21.3): the proposals with ticks. The approval shows the first-use warning.
  await toTop(page.locator("[data-plan-allow]"), 16);
  await rest();
  await save(page, "task-plan-commands");
  // The Plan tab (spec.md section 6.22.9): the contracts and risks, the plan check with the answer of the repair, and the app checks.
  await page.getByRole("tab", { name: "Plan" }).click();
  await toTop(page.locator("#plan-contracts"), 16);
  await rest();
  await save(page, "task-plan-check");
  // The Spec tab: the plan file with its Copy button, and "Copy all".
  await page.getByRole("tab", { name: "Spec" }).click();
  await toTop(page.getByRole("button", { name: "Copy all" }), 16);
  await rest();
  await save(page, "task-spec");
  await page.locator("[data-primary]").click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();
  // The code step asks to allow a command (spec.md section 6.21.4). Continue takes "Allow once".
  const allow = page.locator("#task-allow");
  await allow.waitFor({ timeout: 3 * RUN_MS });
  await toTop(page.locator("[data-task]"));
  await rest();
  await save(page, "task-allow");
  await page.locator("[data-primary]", { hasText: "Continue" }).click();
  await page.locator("[data-primary]", { hasText: "Open the PR" }).waitFor({ timeout: 3 * RUN_MS });
  await rest();
  await save(page, "task-build");
  // task-builder-v2.md section 7.6: the file that the code run left in ./out, with Download, in the Log tab.
  await toTop(page.locator("[data-step-out]").first(), 360);
  await rest();
  await save(page, "task-files");
  // spec.md section 6.21.6: the commands that Claude ran, each with its output folded and a Copy button.
  const shell = page
    .locator("[data-step-shell]")
    .filter({ has: page.locator("[data-shell-command]") })
    .first();
  await shell.locator("summary").first().click();
  await shell.locator("[data-shell-command] summary").first().focus();
  await page.keyboard.press("Enter");
  await toTop(shell, 120);
  await rest();
  await save(page, "task-shell-output");
  // The base of the task moves (spec.md section 6.18.5). The app checks the base at most once a minute when the view loads, so the page
  // loads again until the row shows "Update from <base>" with the Tell Claude box under it.
  moveDemoBase({ "docs/release.md": "Release notes.\n" }, "Add the release notes");
  const update = page.locator("[data-primary]", { hasText: "Update from topic/sample-4" });
  for (let i = 0; !(await update.isVisible()); i++) {
    if (i >= 15) throw new Error("The base check did not offer the update.");
    await page.waitForTimeout(10_000);
    await page.reload();
    await update.waitFor({ timeout: 5_000 }).catch(() => undefined);
  }
  await rest();
  await save(page, "task-update");
  // task-commands.md section 3.4: More, "Commands of this task" opens the command list of the task.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Commands of this task" }).click();
  const taskCommands = page.getByRole("dialog", { name: "Commands of this task" });
  await taskCommands.waitFor();
  await rest();
  await save(page, "task-commands");
  // find-commands.md section 2.7: "Find the commands" proposes the lint command (scripts/demo.ts findCommands). Discard keeps the list
  // of the demo task.
  await taskCommands.getByRole("button", { name: "Find the commands" }).click();
  const found = taskCommands.locator("#found-commands");
  await found.waitFor({ timeout: 3 * RUN_MS });
  await rest();
  await save(page, "task-commands-found");
  await found.getByRole("radio", { name: "Discard" }).check();
  await taskCommands.getByRole("button", { name: "Save the choices" }).click();
  await found.waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  await taskCommands.waitFor({ state: "hidden" });
  // fix-setup-checks.md section 5.3: a message adds a test that fails, and "bun test" also failed on the part base (scripts/demo.ts
  // "implement:instruct"). The part stops at red_before, and "Let Claude find a fix" is the main button.
  await page.locator("#tell-text").fill("Add a test for a write that throws.");
  await page
    .locator("[data-tell]")
    .getByRole("button", { name: /^Send to / })
    .click();
  const repair = page.locator("[data-primary]", { hasText: "Let Claude find a fix" });
  await repair.waitFor({ timeout: 3 * RUN_MS });
  // The repair run names a code cause with a quote of the test output (scripts/demo.ts "implement:repair"). The reason comes back, the
  // main button is "Continue: fix the checks", and the Log tab shows the Find a fix row with the cause.
  await repair.click();
  await page.locator("[data-task-item]", { hasText: "Find a fix" }).waitFor({ timeout: 3 * RUN_MS });
  await page.locator("[data-primary]", { hasText: "Continue: fix the checks" }).waitFor({ timeout: 3 * RUN_MS });
  // The Find a fix row with its cause starts below the usual height.
  await page.setViewportSize({ width: WIDE.width, height: 1040 });
  await toTop(page.locator("[data-task]"));
  await rest();
  await save(page, "task-repair");
  await page.setViewportSize(WIDE);
  // fix-setup-checks.md section 7: the second search proposes a change of the test command (scripts/demo.ts "implement:repair"). The
  // panel shows the old and the new argument list. The change stays open, so Settings > Commands below keeps the approved command.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Let Claude find a fix" }).click();
  await page.locator("#task-commands").waitFor({ timeout: 3 * RUN_MS });
  await toTop(page.locator("[data-task]"));
  await rest();
  await save(page, "task-command");

  // Settings > Commands: "Commands Claude may run" of the task repository, with the pattern of the plan (spec.md section 6.21.8).
  await page.goto(`${BASE}/settings/commands`);
  const repoCommands = page.locator("[data-task-commands='PROJ1/sample-repo-4']");
  await repoCommands.locator("summary").click();
  await repoCommands.locator("[data-shell-settings]").waitFor();
  await rest();
  // The clip shows the Commands section with its heading only. The sections around it can show a temp path. The section is taller
  // than the pane, so a tall viewport holds all of it.
  await page.setViewportSize({ width: WIDE.width, height: 2200 });
  await rest();
  await save(page, "settings-commands", page.locator("section[aria-labelledby='h-commands']"));
  // Settings > Tasks: the branch prefixes and the task run limits (docs/plans/review-v2/limits.md decision 3).
  await page.goto(`${BASE}/settings/tasks`);
  await page.locator("#limit-testFixTries").waitFor();
  await rest();
  await save(page, "settings-tasks", page.locator("section[aria-labelledby='h-tasks']"));
  await page.setViewportSize(WIDE);

  await page.goto(`${BASE}/settings/profiles`);
  await page.locator("#h-profiles").waitFor();
  await toTop(page.locator("#h-profiles"));
  await save(page, "settings-profiles");
  // jira-wait-attachments.md WP-JW4: the group "What the review reads" of the open profile, and the attachment switches of Settings >
  // Jira. The clips leave out the Jira URL and the CA file. A tall viewport holds each clip in the settings pane.
  await page.setViewportSize({ width: WIDE.width, height: 2200 });
  await rest();
  // The ID is on the legend of the group, so the clip takes its fieldset.
  await save(page, "settings-profile-reads", page.locator("#profile-0-reads").locator("xpath=.."));
  await page.goto(`${BASE}/settings/tracker`);
  const attachments = page.locator("[data-attachment-switches]");
  await attachments.waitFor();
  await rest();
  await save(page, "settings-jira-attachments", attachments);
  await page.setViewportSize(WIDE);
  await page.goto(`${BASE}/settings/quality`);
  await page.locator("[data-stats-row]").first().waitFor();
  await toTop(page.locator("#h-quality"));
  // The clip leaves out the next section, whose help shows the temp path of the global CLAUDE.md.
  await save(page, "settings-quality", page.locator("section[aria-labelledby='h-quality']"));
  // Linked repositories (docs/plans/review-v2/linked-repos.md sections 7.1 and 8): the list of PROJ2/web-app in Settings, then the
  // lines of PR 210 in its header. The clip leaves out the clone paths and the read time of the row.
  await page.goto(`${BASE}/settings/instructions`);
  const webApp = page.locator("[data-instructions='PROJ2/web-app']");
  await webApp.locator("summary").click();
  await webApp.locator("[data-read-repo]").first().waitFor();
  await rest();
  await save(page, "settings-read-repos", webApp.locator("[data-read-repos]"));
  // Suggested checks (docs/plans/review-v2/suggested-checks.md section 8): one search, and one suggestion that the user keeps.
  const checks = webApp.locator("[data-checks]");
  await checks.locator("[data-checks-search]").click();
  await checks.getByRole("button", { name: "Keep suggestion 1" }).click({ timeout: RUN_MS });
  const kept = checks.locator("[data-checks-group='kept'] [data-check]");
  await kept.waitFor();
  await page.setViewportSize({ width: WIDE.width, height: 1400 });
  await rest();
  await save(page, "settings-checks", checks);
  await page.setViewportSize(WIDE);
  // The page marks the new message of this PR as read after about 1 s, so the inbox shots below have no unread row on top.
  await page.goto(`${BASE}/`);
  await openPr(page, "Drop the legacy export endpoint");
  await row(page, "Drop the legacy export endpoint").getByText("1 new").waitFor({ state: "detached" });
  // The PR has Needs work of the user, so it is not in Needs you.
  await page.goto(`${BASE}/reviewing`);
  await openPr(page, "Show build status on the release page");
  const header = page.locator("section[aria-label='Details'] header");
  await header.locator("[data-read-repo]").first().waitFor();
  await rest();
  await save(page, "pr-read-repos", header);
  await ctx.close();

  const narrow = await browser.newContext({ viewport: NARROW, colorScheme: "light", reducedMotion: "reduce", ...LOCALE });
  const phone = await narrow.newPage();
  await phone.goto(`${BASE}/`);
  await row(phone, "Take the cache lock").waitFor();
  await save(phone, "narrow");
  await narrow.close();

  // The same view in the dark theme.
  const dark = await browser.newContext({ viewport: WIDE, colorScheme: "dark", reducedMotion: "reduce", ...LOCALE });
  const night = await dark.newPage();
  await night.goto(`${BASE}/`);
  await openPr(night, "Take the cache lock");
  await night.keyboard.press("1");
  await night.waitForTimeout(500);
  await save(night, "inbox-dark");
  await dark.close();

  // Explain this PR (docs/plans/review-v2/spec.md section 3.1), after the inbox shots, so both of them show the same run record.
  // w opens the page, and its one button starts the run. The page shows the walkthrough with its diagram (scripts/demo.ts EXPLAIN).
  for (const scheme of ["light", "dark"] as const) {
    const c = await browser.newContext({ viewport: WIDE, colorScheme: scheme, reducedMotion: "reduce", ...LOCALE });
    const p = await c.newPage();
    await p.goto(`${BASE}/`);
    await openPr(p, "Take the cache lock");
    await p.keyboard.press("w");
    // The dark page finds the stored walkthrough of the same head. Opening the page starts no run.
    if (scheme === "light") await p.locator("[data-explain] [data-primary]").click();
    await p.locator("[data-explain] figure[data-diagram='image'] img").waitFor({ timeout: RUN_MS });
    await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await save(p, `explain-${scheme}`);
    // A click on the diagram opens the large view at the fit scale.
    if (scheme === "light") {
      await p.locator("[data-explain] figure[data-diagram='image'] button[aria-label^='Open diagram']").first().click();
      await p.locator("[data-diagram-zoom] img").waitFor();
      await p.waitForFunction(() => (document.querySelector("[data-diagram-zoom] img") as HTMLImageElement | null)?.complete === true);
      await save(p, "diagram-zoom");
      await p.keyboard.press("Escape");
    }
    await c.close();
  }

  // Several repositories (spec.md section 6.16, scripts/demo.ts MULTI_*): ABC-10720 of PROJ1/app with its submodule PROJ1/lib. The plan
  // lists the repositories with a base picker each and the proposal of the spec run. The build changes both repositories, so the PR
  // dialog has two rows. The task comes last, so the sidebar of the shots above keeps its task count, and after ABC-10688, so the fake CLI
  // gives it its own runs. The Build form lists only repositories with PRs, so the task starts through the API, as the page sends it.
  const multi = await browser.newContext({ viewport: WIDE, colorScheme: "light", reducedMotion: "reduce", ...LOCALE });
  const m = await multi.newPage();
  await m.goto(`${BASE}/`);
  const made = await m.evaluate(async () => {
    const res = await fetch("/api/tasks", {
      method: "POST",
      headers: {
        "X-RL-Session": document.querySelector<HTMLMetaElement>('meta[name="rl-session"]')?.content ?? "",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ project: "PROJ1", repo: "app", key: "ABC-10720" }),
    });
    return (await res.json()) as { id: number };
  });
  await m.goto(`${BASE}/tasks/${made.id}`);
  const asked = m.locator("#task-questions");
  await asked.waitFor({ timeout: RUN_MS });
  await sendAnswers(m);
  const repos = m.getByRole("list", { name: "Repositories of the task" });
  await repos.waitFor({ timeout: RUN_MS });
  await m.locator("[data-primary]", { hasText: "Approve the plan" }).waitFor({ timeout: 2 * RUN_MS });
  const calm = async () => {
    await m.mouse.move(0, 0);
    await m.waitForTimeout(400);
    await m.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  };
  await calm();
  await toTop(m.getByRole("group", { name: "Repositories", exact: true }), 64);
  await save(m, "task-repos-plan");
  await m.locator("[data-primary]").click();
  // The first build in PROJ1/app.
  await m.getByRole("dialog").getByRole("button", { name: "I understand" }).click();
  const openPrs = m.locator("[data-primary]", { hasText: "Open 2 PRs" });
  await openPrs.waitFor({ timeout: 3 * RUN_MS });
  await openPrs.click();
  await m.getByRole("dialog").getByRole("button", { name: "Push and open 2 PRs" }).waitFor();
  // spec.md section 6.12: the shot shows the PR text of the run, not the plan text before it. Each repository card has its own text
  // (pr-texts-per-repo.md section 2.1).
  for (const i of [0, 1]) await m.locator('[data-pr-text="done"]').nth(i).waitFor({ timeout: RUN_MS });
  await calm();
  await save(m, "task-repos-prs");
  await multi.close();

  // A task with sub-tasks (spec.md section 6.20, scripts/demo.ts SUB_*): ABC-10730 of PROJ1/sample-repo-4. The plan screen lists each
  // sub-task with its start, then the Task view lists the rows after the first part is built. It comes after ABC-10720, so the fake
  // CLI gives it its own runs.
  const subs = await browser.newContext({ viewport: WIDE, colorScheme: "light", reducedMotion: "reduce", ...LOCALE });
  const s = await subs.newPage();
  await s.goto(`${BASE}/`);
  const created = await s.evaluate(async () => {
    const res = await fetch("/api/tasks", {
      method: "POST",
      headers: {
        "X-RL-Session": document.querySelector<HTMLMetaElement>('meta[name="rl-session"]')?.content ?? "",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ project: "PROJ1", repo: "sample-repo-4", key: "ABC-10730", subtasks: true }),
    });
    return (await res.json()) as { id: number };
  });
  await s.goto(`${BASE}/tasks/${created.id}`);
  const subAsked = s.locator("#task-questions");
  await subAsked.waitFor({ timeout: RUN_MS });
  await sendAnswers(s);
  const planned = s.getByRole("list", { name: "Sub-tasks of the plan" });
  await planned.waitFor({ timeout: RUN_MS });
  await s.locator("[data-primary]", { hasText: "Approve the plan" }).waitFor({ timeout: 2 * RUN_MS });
  const still = async () => {
    await s.mouse.move(0, 0);
    await s.waitForTimeout(400);
    await s.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  };
  await still();
  await save(s, "task-subtasks-plan");
  await s.locator("[data-primary]").click();
  await s.locator("[data-primary]", { hasText: "Open the PR" }).waitFor({ timeout: 3 * RUN_MS });
  await still();
  await save(s, "task-subtasks");
  // spec.md section 6.12, Inbox (AC-UX9): the PR of the first part in My PRs, with the meta line of its task.
  await s.locator("[data-primary]", { hasText: "Open the PR" }).click();
  const opening = s.getByRole("dialog");
  // spec.md section 6.12: the open-PR dialog with the title and the description that the run wrote from the change.
  await opening.locator('[data-pr-text="done"]').waitFor({ timeout: RUN_MS });
  await still();
  await save(s, "task-open-pr");
  await opening.getByRole("button", { name: "Push and open PR" }).click();
  await opening.waitFor({ state: "hidden", timeout: RUN_MS });
  await s.locator("nav[aria-label='Views']").getByRole("button", { name: "My PRs" }).first().click();
  const taskRow = s.locator("[data-row]", { has: s.locator("[data-task-line]") }).first();
  await taskRow.waitFor({ timeout: RUN_MS });
  await taskRow.click();
  await still();
  await save(s, "task-pr-row");
  // Two colleagues comment on that PR (scripts/demo.ts TASK_COMMENTS_MS). "Judge comments" opens the task and starts the sort, which shows
  // each comment with the reply draft.
  const inTask = s.getByRole("button", { name: "Judge comments, 2 comments wait for you" });
  await inTask.waitFor({ timeout: 2 * RUN_MS });
  await inTask.click();
  await s.locator("[data-comment-groups]").waitFor({ timeout: 2 * RUN_MS });
  await still();
  await toTop(s.locator("[data-task]"));
  await save(s, "task-comments");
  // docs/plans/review-v2/verdict-talk.md: the talk about the second verdict, with the new verdict that waits. Keep mine drops it.
  const doubt = s.locator("[data-comment-groups] [data-thread='2910']");
  await doubt.getByRole("button", { name: "Ask Claude about this" }).click();
  const doubtBox = doubt.locator("[data-talk] textarea");
  await doubtBox.fill("Is this rule written down anywhere? A new caller could read two entries.");
  await doubtBox.press("Control+Enter");
  await doubt.getByRole("button", { name: "Use this verdict" }).waitFor({ timeout: RUN_MS });
  await still();
  await toTop(doubt, 64);
  await still();
  await save(s, "task-comment-talk");
  await doubt.getByRole("button", { name: "Keep mine" }).click();
  await doubt.getByRole("button", { name: "Use this verdict" }).waitFor({ state: "detached" });
  // task-comments.md section 3.5: with Reply on both groups, the confirm lists the exact text of each reply. Cancel posts nothing.
  for (const n of [1, 2]) await s.locator(`[data-group='${n}']`).getByRole("button", { name: "Reply", exact: true }).click();
  await s.locator("[data-primary]", { hasText: "Post 2 replies" }).click();
  const confirm = s.getByRole("dialog");
  await confirm.getByRole("button", { name: "Post", exact: true }).waitFor();
  await still();
  await save(s, "task-post-replies");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await confirm.waitFor({ state: "hidden" });
  // task-comments.md section 3.8: the pull request shows the same draft read-only, with "Open in the task".
  await s.getByRole("button", { name: "More actions" }).click();
  await s.getByRole("menuitem", { name: "Go to the PR" }).click();
  const asked2900 = s.locator("#th-2900");
  await asked2900.waitFor({ timeout: RUN_MS });
  if ((await asked2900.getAttribute("aria-expanded")) !== "true") await asked2900.click();
  await s.locator("#t-2900 [data-open-in-task]").waitFor();
  await still();
  await toTop(s.locator("#t-2900"), 64);
  await still();
  await save(s, "task-pr-reply");
  await subs.close();

  // A medium plan that colleagues review first (docs/plans/review-v2/spec-pr-path.md, scripts/demo.ts SPEC_PR_*): ABC-10740 of
  // PROJ1/sample-repo-4. The plan screen picks the spec PR, the app commits the plan, and "Open the spec PR…" opens its PR. The shot
  // shows the plan part in review and the code part that waits for it. It comes after ABC-10730, so the fake CLI gives it its own runs.
  const specs = await browser.newContext({ viewport: WIDE, colorScheme: "light", reducedMotion: "reduce", ...LOCALE });
  const sp = await specs.newPage();
  await sp.goto(`${BASE}/`);
  const reviewed = await sp.evaluate(async () => {
    const res = await fetch("/api/tasks", {
      method: "POST",
      headers: {
        "X-RL-Session": document.querySelector<HTMLMetaElement>('meta[name="rl-session"]')?.content ?? "",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ project: "PROJ1", repo: "sample-repo-4", key: "ABC-10740" }),
    });
    return (await res.json()) as { id: number };
  });
  await sp.goto(`${BASE}/tasks/${reviewed.id}`);
  const specAsked = sp.locator("#task-questions");
  await specAsked.waitFor({ timeout: RUN_MS });
  await sendAnswers(sp);
  await sp.locator("[data-primary]", { hasText: "Approve the plan" }).waitFor({ timeout: 2 * RUN_MS });
  await sp
    .getByRole("group", { name: "Plan review" })
    .getByRole("radio", { name: "Colleagues review the plan first, in a spec PR." })
    .check();
  // The first-use warning shows only before the first build in the repository.
  await sp.locator("[data-primary]").click();
  const openSpec = sp.locator("[data-primary]", { hasText: "Open the spec PR" });
  const understand = sp.getByRole("dialog").getByRole("button", { name: "I understand" });
  await understand.or(openSpec).waitFor({ timeout: RUN_MS });
  if (await understand.isVisible()) await understand.click();
  await openSpec.waitFor({ timeout: 3 * RUN_MS });
  await openSpec.click();
  const specDialog = sp.getByRole("dialog");
  await specDialog.getByRole("button", { name: "Push and open PR" }).click();
  await specDialog.waitFor({ state: "hidden", timeout: RUN_MS });
  await sp.locator("#task-status", { hasText: "Colleagues review the plan as a PR." }).waitFor({ timeout: RUN_MS });
  await sp.mouse.move(0, 0);
  await sp.waitForTimeout(400);
  await sp.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await save(sp, "task-spec-pr");
  await specs.close();
}

// The form of a repository request (docs/plans/review-v2/add-repo.md section 5.4). Its demo task changes the task counts of the other
// shots, so it has a demo start of its own.
async function repoAskShot(browser: Browser) {
  const context = await browser.newContext({ viewport: WIDE, colorScheme: "light", reducedMotion: "reduce", ...LOCALE });
  const page = await context.newPage();
  await page.goto(`${BASE}/`);
  await page
    .getByRole("button", { name: /^Tasks/ })
    .first()
    .click();
  await page.getByRole("button", { name: /ABC-10750/ }).click();
  await page.locator("#task-repo-ask-base:not([value=''])").waitFor({ timeout: RUN_MS });
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await save(page, "task-repo-ask");
  await context.close();
}

// The failed builds of a task PR (docs/plans/review-v2/jenkins-logs.md section 2): the cause of the app build is not this PR, and the QA
// build waits for the click. The task and its PR change the counts of the other shots, so this shot has a demo start of its own.
async function redBuildsShot(browser: Browser) {
  const context = await browser.newContext({ viewport: WIDE, colorScheme: "light", reducedMotion: "reduce", ...LOCALE });
  const page = await context.newPage();
  await page.goto(`${BASE}/`);
  await page
    .getByRole("button", { name: /^Tasks/ })
    .first()
    .click();
  await page.getByRole("button", { name: /ABC-10760/ }).click();
  await page.locator("[data-red-build='QA tests']").waitFor({ timeout: RUN_MS });
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await save(page, "task-red-builds");
  await context.close();
}

mkdirSync(OUT, { recursive: true });
const parent = process.env.SHOTS_TEMP || (process.platform === "win32" ? `${process.env.SystemDrive || "C:"}\\` : tmpdir());
const temp = mkdtempSync(join(parent, "pr-review-inbox-shots-"));
let demo: ChildProcess | undefined;
let browser: Browser | undefined;
try {
  demo = await startDemo(temp);
  browser = await chromium.launch();
  encoder = await (await browser.newContext()).newPage();
  await shots(browser);
  await stopDemo(demo);
  demo = await startDemo(temp, "DEMO_REPO_ASK");
  await repoAskShot(browser);
  await stopDemo(demo);
  demo = await startDemo(temp, "DEMO_RED_BUILDS");
  await redBuildsShot(browser);
} finally {
  await browser?.close();
  if (demo) await stopDemo(demo);
  // Node runs this script, and Node honors maxRetries. Node cannot import ../src/server/remove without the file extension.
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
