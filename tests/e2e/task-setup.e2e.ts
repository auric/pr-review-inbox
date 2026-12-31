// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md sections 6.3 and 6.7: the setup commands in the browser. The plan screen lists the commands by kind
// (task-builder-v2.md section 6.2), each with "Time limit (min)" and the reason of a proposed limit. The Log tab shows the output of a running setup
// command. A setup command that reaches its time limit shows "time limit" and the status with "Change the time limit". The dialog
// saves the new limit, and "Run setup again" lets the build go on. Settings, Repository commands and rules has its own heading and
// section link, and it saves the "Shared task folder" switch.
// Runs against serve.ts only: the fake Bitbucket, the fake Jira, the fake CLI, and a local git remote.
import { test as base, expect, type Page } from "@playwright/test";
import {
  APP_PORT,
  buildTask,
  type ClaudeScenario,
  control,
  E2E_JIRA_TOKEN,
  E2E_TOKEN,
  FAKE_URL,
  JIRA_ISSUE,
  JIRA_URL,
  makeClone,
  openApp,
  taskPrefix,
} from "./control";

const APP = `http://127.0.0.1:${APP_PORT}`;
const REPO = "PROJ1/sample-repo-2";
const SETTINGS = `/api/repos/${REPO}/task-settings`;
const NO_COVERAGE = { read: [], skipped: [], unavailable: [], notChecked: [] };
// The setup command prints one line, then works for 10 s. Its first limit of 6 s stops it.
const DEPS = ["bun", "-e", "console.log('downloading packages'); await Bun.sleep(10000); console.log('packages done')"];
const REASON = "It downloads the packages.";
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
  testing: {
    commands: [
      { name: "deps", kind: "setup", argv: DEPS, timeoutSec: 6, timeoutReason: REASON },
      { name: "test", kind: "test", argv: ["bun", "test"] },
    ],
    services: [],
    notes: "",
    allow: [],
  },
  flag: null,
  questions: [],
  coverage: NO_COVERAGE,
};
const README_TEST = `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
test("the README title says that the app works", () => expect(readFileSync("README.md", "utf8")).toContain("works"));
`;
const CLAUDE = {
  stream: "task",
  spec: SPEC,
  review: { summary: "A small change.", risks: [], questions: [], coverage: NO_COVERAGE, findings: [] },
  // find-commands.md section 2.3: "Find the commands" proposes the lint command of the CI configuration.
  findCommands: {
    summary: "The CI configuration runs the lint. The list of the task lacks it.",
    changes: [
      { op: "add", id: null, kind: "lint", name: "lint", argv: ["bun", "run", "lint"], timeoutSec: null, why: "ci.yml:18 runs it." },
    ],
    coverage: NO_COVERAGE,
  },
  seq: {
    "implement:build": [
      {
        writes: [
          { path: "repo/tests/readme.test.ts", text: README_TEST },
          { path: "repo/README.md", text: "# Sample works\n" },
        ],
        ticks: { path: "*", ids: ["*"] },
      },
    ],
    "implement:fix": [{ writes: [{ path: "repo/README.md", text: "# Sample works\n" }] }],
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

type Settings = { commands: { id: string; name: string; timeoutSec: number }[]; taskCache: boolean } & Record<string, unknown>;
const settings = async (page: Page) => (await api(page, "GET", SETTINGS)).json as Settings;
const status = (page: Page) => page.locator("#task-status");
const primary = (page: Page) => page.locator("[data-primary]");
const names = (page: Page) =>
  page.locator("[data-command-row] input[id$='-name']").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
const more = async (page: Page, item: string) => {
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: item }).click();
};

test("setup: commands by kind, the time limit with its reason, the live output, Change the time limit, and the shared task folder", async ({
  page,
}) => {
  test.setTimeout(600_000);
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
  // One saved command of the repository. The plan proposes deps and test.
  const version = { id: "cmd1", name: "version", kind: "lint", argv: ["bun", "--version"], timeoutSec: 600 };
  const saved = {
    specDir: "specs/{key}/",
    lineBudget: 400,
    maxOpen: 2,
    approvals: 1,
    commands: [version],
    testGlobs: null,
    excludeGlobs: null,
    isolateHome: true,
  };
  expect((await api(page, "PUT", SETTINGS, saved)).status).toBe(200);
  await page.reload();

  // 1. The plan screen: the commands by kind, the saved one before the proposals of its kind. Setup gets the proposed limit with Claude's
  // reason. Each command shows that it runs on this computer.
  // The branch check of the form gets no answer before the first click on "Approve the plan" (step 1a).
  const answer = Promise.withResolvers<void>();
  await page.route(/\/api\/tasks\/\d+\/branch\?/, async (route) => {
    await answer.promise;
    await route.continue();
  });
  await buildTask(page, REPO);
  await expect(status(page)).toHaveText(/^\S+ has 2 questions before it writes the plan\.$/, { timeout: 60_000 });
  await page.locator("[data-task-stop]").getByRole("button", { name: "Send answers" }).click();
  await expect(status(page)).toHaveText("The plan is ready: small, 1 PR, about 5 changed lines.", { timeout: 60_000 });
  await expect.poll(() => names(page)).toEqual(["deps", "test", "version"]);
  await expect(page.getByLabel("Time limit (min) of version")).toHaveValue("10");
  await expect(page.getByLabel("Time limit (min) of deps")).toHaveValue("0.1");
  await expect(page.getByLabel("Time limit (min) of test")).toHaveValue("10");
  await expect(page.locator("[data-command-row]", { hasText: REASON })).toHaveCount(1);
  const help = page.getByText("Commands run one at a time by kind: setup, build, test, then lint.");
  await expect(help).toBeHidden();
  await page.getByText("How commands run").click();
  await expect(help).toBeVisible();

  // 1a. The user approves before the branch check answers: the server refuses with the same sentence, and the focus goes to the field.
  // The first-use warning is one dialog after the click.
  await primary(page).click();
  await expect(page.getByRole("dialog")).toContainText("Before the first build in this repository");
  await expect(page.getByRole("dialog")).toContainText("On Windows nothing limits what that code can read or reach.");
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();
  await expect(page.locator("#plan-problem")).toHaveText(/^The server has the branch feature, .* Pick another branch type\.$/);
  await expect(page.locator("#task-prefix-chip")).toBeFocused();
  await expect(page.locator("[data-branch-blocked]")).toHaveCount(0);
  answer.resolve();

  // 1b. ux-audit-2026-12-22.md finding 8: "Read the plan" goes to the Spec tab. A refused approval says why at the button and at the
  // field, and the focus goes to the field. A change of the form clears it.
  await page.getByRole("button", { name: "Read the plan" }).click();
  const spec = page.getByRole("tab", { name: "Spec" });
  await expect(spec).toBeFocused();
  await expect(spec).toBeInViewport();
  const run = page.getByRole("checkbox", { name: /^Run test: / });
  await run.uncheck();
  // Two problems at once: the fake remote always has the branch "feature", which blocks "feature/". The wait is for the branch check,
  // because a click before its answer shows only the second problem. The button shows one problem at a time.
  await expect(page.locator("[data-branch-blocked]")).toBeVisible();
  await primary(page).click();
  await expect(page.locator("#plan-problem")).toHaveText(/^The server has the branch feature, /);
  await expect(page.locator("#task-prefix-chip")).toBeFocused();
  await expect(page.locator("[data-plan-problem]")).toHaveCount(0);
  await taskPrefix(page);
  await expect(page.locator("#plan-problem")).toHaveCount(0);
  await expect(page.locator("[data-branch-blocked]")).toHaveCount(0);
  await primary(page).click();
  await expect(page.locator("#plan-problem")).toHaveText(/^Pick at least one test command\./);
  await expect(page.locator("[data-plan-problem]")).toHaveText(/^Pick at least one test command\./);
  await expect(run).toBeFocused();
  await expect(run).toBeInViewport();
  await run.check();
  await expect(page.locator("#plan-problem")).toHaveCount(0);
  await expect(page.locator("[data-command-local='runs']")).toHaveCount(3);
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();

  // 2. The Log tab shows the setup output while the command runs. At its limit, the row says "time limit".
  await page.getByRole("tab", { name: "Log" }).click();
  const running = page.locator("[data-command='running']");
  await expect(running).toContainText("deps", { timeout: 60_000 });
  await expect(running).toContainText("running");
  await expect(running).toContainText("downloading packages");
  await expect(status(page)).toHaveText('Needs you: the setup command "deps" of part 1 reached its time limit of 0.1 min.', {
    timeout: 60_000,
  });
  await expect(page.locator("[data-task-item] details", { hasText: "deps" }).first()).toContainText("time limit 0.1 min");
  await expect(page.locator("[data-command='running']")).toHaveCount(0);

  // 3. Change the time limit: the dialog opens at the row of deps. Save stores the new limit.
  await expect(primary(page)).toHaveText("Change the time limit");
  await primary(page).click();
  const dialog = page.getByRole("dialog", { name: "Change the time limit" });
  const limit = dialog.getByLabel("Time limit (min) of deps");
  await expect(limit).toBeFocused();
  await expect(limit).toHaveValue("0.1");
  // The reason goes away while the dialog is open, as after a click in another tab. When a reason comes back, only a click opens the dialog.
  const read = /\/api\/tasks\/\d+$/;
  const poke = async (note: string) => {
    const [t] = (await api(page, "GET", "/api/tasks")).json as { id: number }[];
    const { version } = (await api(page, "GET", `/api/tasks/${t?.id}`)).json as { version: number };
    expect((await api(page, "PUT", `/api/tasks/${t?.id}/note`, { version, note })).status).toBe(200);
  };
  await page.route(read, async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), blocked: null } });
  });
  await poke("One.");
  await expect(dialog).toHaveCount(0);
  await page.unroute(read);
  await poke("Two.");
  await expect(primary(page)).toHaveText("Change the time limit");
  await expect(dialog).toHaveCount(0);
  await primary(page).click();
  await expect(limit).toBeFocused();
  await limit.fill("999");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Fix the marked command first.");
  await limit.fill("1");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  // task-commands.md section 3.4: the dialog saves to the list of the task. The defaults of the repository keep 6 s.
  const id = ((await api(page, "GET", "/api/tasks")).json as { id: number }[])[0]?.id;
  type Task = {
    commands: { name: string; timeoutSec: number }[];
    steps: { id: number; kind: string; run: number | null; item: string | null; state: string }[];
    working: boolean;
  };
  const task = async () => (await api(page, "GET", `/api/tasks/${id}`)).json as Task;
  const limits = (x: { commands: { name: string; timeoutSec: number }[] }) => x.commands.map((c) => [c.name, c.timeoutSec]);
  await expect
    .poll(async () => limits(await task()))
    .toEqual([
      ["deps", 60],
      ["test", 600],
      ["version", 600],
    ]);
  expect(limits(await settings(page))).toEqual([
    ["deps", 6],
    ["test", 600],
    ["version", 600],
  ]);

  // 4. Run setup again passes with the new limit, and the build goes on to the own review.
  await more(page, "Run setup again");
  await expect(status(page)).toHaveText(/^Your change is ready(: [^.]+)?\.$/, { timeout: 240_000 });
  await expect(page.locator("[data-task-item] details", { hasText: "deps" }).first()).toContainText("exit 0");

  // 4b. task-commands.md sections 3.4 and 3.5: More, "Commands of this task" saves the list of the task only. "Run the checks again"
  // runs the checks of the built part with no Claude run, and the part stays ready.
  await more(page, "Commands of this task");
  const own = page.getByRole("dialog", { name: "Commands of this task" });
  await expect(own).toContainText(`The app runs these commands for ${JIRA_ISSUE} only. New tasks of ${REPO} start from Settings`);
  const also = own.getByRole("checkbox", { name: `Also save it for new tasks of ${REPO}` });
  await expect(also).not.toBeChecked();
  await own.getByLabel("Time limit (min) of version").fill("5");
  await own.getByRole("button", { name: "Save" }).click();
  await expect(own).toBeHidden();
  await expect
    .poll(async () => limits(await task()))
    .toEqual([
      ["deps", 60],
      ["test", 600],
      ["version", 300],
    ]);
  expect(limits(await settings(page))).toEqual([
    ["deps", 6],
    ["test", 600],
    ["version", 600],
  ]);
  const before = new Set((await task()).steps.map((x) => x.id));
  await more(page, "Run the checks again");
  // The gate runs once and ends green. No Claude step starts, and the loop goes idle.
  const added = async () => {
    const t = await task();
    return { working: t.working, added: t.steps.filter((x) => !before.has(x.id)).map((x) => [x.kind, x.item, x.state, x.run]) };
  };
  await expect.poll(added, { timeout: 120_000 }).toEqual({ working: false, added: [["check", "checks", "ok", null]] });
  await expect(status(page)).toHaveText(/^Your change is ready(: [^.]+)?\.$/);

  // 4c. find-commands.md section 2.7: "Find the commands" proposes the lint command. Approve and "Save the choices" add it to the list
  // of the task only, because the box for new tasks stays off.
  await more(page, "Commands of this task");
  const find = own.locator("[data-find-commands]");
  await expect(find).toContainText("reads the repository files, such as the CI configuration, and proposes commands.");
  // ux-audit-2026-12-22.md finding 15: a close of the dialog does not hide the search, and the unsaved edits stay beside its result.
  await own.getByLabel("Time limit (min) of version").fill("7");
  await find.getByRole("button", { name: "Find the commands" }).click();
  await page.keyboard.press("Escape");
  await expect(own).toBeHidden();
  const line = page.locator("[data-find-line]");
  await expect(line).toContainText("proposes a command change.", { timeout: 60_000 });
  await line.getByRole("button", { name: "Show the change" }).click();
  const found = own.getByRole("form", { name: /proposes a command change\.$/ });
  await expect(found).toBeVisible();
  await expect(own.getByRole("region", { name: "Found commands" })).toBeFocused();
  await expect(own.locator("[data-unsaved]")).toBeVisible();
  await expect(own.getByLabel("Time limit (min) of version")).toHaveValue("7");
  await expect(found).toContainText("lint (new lint command)");
  await expect(found).toContainText("then click Save the choices.");
  const saveChoices = own.getByRole("button", { name: "Save the choices" });
  await expect(saveChoices).toBeDisabled();
  await found.getByRole("radio", { name: "Approve" }).check();
  await expect(found.getByRole("checkbox", { name: `Also save it for new tasks of ${REPO}` })).not.toBeChecked();
  await saveChoices.click();
  await expect(own.locator("[data-find-last]")).toHaveText("The CI configuration runs the lint. The list of the task lacks it.");
  await expect(find).toBeFocused();
  await expect(own.getByLabel("Time limit (min) of lint")).toHaveValue("10");
  await expect(own.getByLabel("Time limit (min) of version")).toHaveValue("7");
  await expect.poll(async () => (await task()).commands.map((c) => c.name).sort()).toEqual(["deps", "lint", "test", "version"]);
  expect(limits(await settings(page))).toEqual([
    ["deps", 6],
    ["test", 600],
    ["version", 600],
  ]);
  await own.getByRole("button", { name: "Cancel" }).click();
  await expect(own).toBeHidden();
  await expect(status(page)).toBeFocused();
  await expect(line).toHaveCount(0);
  expect((await task()).commands.find((c) => c.name === "version")?.timeoutSec).toBe(300);
  await page.getByRole("tab", { name: "Log" }).click();
  await expect(page.locator("[data-task-item]", { hasText: "Find the commands" })).toHaveCount(1);

  // 5. settings-redesign.md section 2.4: "Repository settings" in "Task setup" opens Settings at the row of the task repository. The
  // row names its commands and its mode (section 2.2): the plan added deps and test to the saved command.
  const box = page.locator(`[data-task-commands='${REPO}']`);
  await page.locator("[data-task-setup] > summary").click();
  await page.locator("[data-task]").getByRole("link", { name: "Repository settings" }).click();
  await expect(page).toHaveURL(/\/settings\/commands$/);
  await expect(box.locator("details").first()).toHaveAttribute("open", "");
  await expect(box.locator("summary").first()).toBeFocused();
  await expect(box.locator("summary").first()).toBeInViewport();
  await expect(page.getByRole("navigation", { name: "Settings sections" }).locator("[aria-current='true']")).toHaveText(
    "Repository commands and rules",
  );
  const n = ((await settings(page)).allow as unknown[]).length;
  await expect(box.locator("summary > span").nth(1)).toHaveText(`3 commands, Allowlist, ${n} ${n === 1 ? "pattern" : "patterns"}`);
  await expect(box.getByRole("group", { name: "Plan and pull request rules" })).toBeVisible();

  // Settings, Repository commands and rules has its own heading and section link. The Task defaults link goes to its heading.
  const COMMANDS = "Repository commands and rules";
  await openApp(page, "/settings/commands");
  const nav = page.getByRole("navigation", { name: "Settings sections" });
  await expect(page.getByRole("heading", { level: 2, name: COMMANDS, exact: true })).toBeFocused();
  await expect(nav.locator("[aria-current='true']")).toHaveText(COMMANDS);
  await expect(nav.getByRole("link", { name: COMMANDS, exact: true })).toHaveAttribute("href", "/settings/commands");
  await nav.getByRole("link", { name: "Task defaults", exact: true }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Task defaults", exact: true })).toBeFocused();
  await expect(page).toHaveURL(/\/settings\/tasks$/);
  await nav.getByRole("link", { name: COMMANDS, exact: true }).click();
  await expect(page.getByRole("heading", { level: 2, name: COMMANDS, exact: true })).toBeFocused();
  await expect(page).toHaveURL(/\/settings\/commands$/);

  // 6. The "Shared task folder" switch is off, warns about the empty home folder, and saves at once.
  await box.locator("summary").first().click();
  const cache = box.getByRole("switch", { name: "Shared task folder" });
  await expect(cache).not.toBeChecked();
  await expect(box.locator("[data-task-cache]")).toContainText("REVIEW_LOOP_TASK_CACHE");
  await expect(box.locator("[data-task-cache]")).toContainText("caches in the home folder do not survive");
  await cache.click();
  await expect.poll(async () => (await settings(page)).taskCache).toBe(true);
  // task-commands.md R5: the defaults kept the limit of the plan. The task has its own list.
  await expect(box.getByLabel("Time limit (min) of deps")).toHaveValue("0.1");
  await expect(box).toContainText("A task with an approved plan keeps its own list. Change it in the task: More, Commands of this task.");
});

// task-builder-v2.md section 6.3: a build command that does not start is a fault of this computer. The part stops with "Run the checks
// again" and starts no fix run, and the test command after the failed build is skipped. A path relative to the worktree passes the
// approval, because only the run can judge it.
test("a check that cannot run here stops the part with Run the checks again, and the later checks say Skipped", async ({ page }) => {
  test.setTimeout(600_000);
  const commands = [
    { name: "compile", kind: "build", argv: ["./rl-no-such-build"] },
    { name: "test", kind: "test", argv: ["bun", "test"] },
  ];
  await control("claude", { ...CLAUDE, spec: { ...SPEC, testing: { ...SPEC.testing, commands } } });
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

  await buildTask(page, REPO);
  await expect(status(page)).toHaveText(/^\S+ has 2 questions before it writes the plan\.$/, { timeout: 60_000 });
  await page.locator("[data-task-stop]").getByRole("button", { name: "Send answers" }).click();
  await expect(status(page)).toHaveText("The plan is ready: small, 1 PR, about 5 changed lines.", { timeout: 60_000 });
  await taskPrefix(page);
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();

  const stop =
    'Needs you: the check "compile" of part 1 cannot run on this computer: Not found: ./rl-no-such-build. Change it in More, Commands of this task, then run the checks again.';
  await expect(status(page)).toHaveText(stop, { timeout: 240_000 });
  await expect(primary(page)).toHaveText("Run the checks again");
  await page.getByRole("tab", { name: "Log" }).click();
  await expect(page.locator("[data-task-item] details", { hasText: "bun test" }).first()).toContainText("Skipped: build compile failed");

  // The command is still missing, so the checks run again and stop again.
  await primary(page).click();
  await expect(primary(page)).toHaveCount(0, { timeout: 30_000 });
  await expect(status(page)).toHaveText(stop, { timeout: 240_000 });
  await expect(primary(page)).toHaveText("Run the checks again");
});

// skip-check.md section 5: "Skip for this part" of one red check, Undo, the last skip that lets the part go on, the traces of the skip, and
// Undo on the ready part. The PR opens by a click.
test("the user skips the red checks of a part, takes a skip back, and opens the PR", async ({ page }) => {
  test.setTimeout(600_000);
  const commands = [
    { name: "Unit tests", kind: "test", argv: ["./rl-no-tests"] },
    { name: "Style", kind: "lint", argv: ["./rl-no-style"] },
  ];
  await control("claude", { ...CLAUDE, spec: { ...SPEC, testing: { ...SPEC.testing, commands } } });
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

  await buildTask(page, REPO);
  await expect(status(page)).toHaveText(/^\S+ has 2 questions before it writes the plan\.$/, { timeout: 60_000 });
  await page.locator("[data-task-stop]").getByRole("button", { name: "Send answers" }).click();
  await expect(status(page)).toHaveText("The plan is ready: small, 1 PR, about 5 changed lines.", { timeout: 60_000 });
  await taskPrefix(page);
  await primary(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "I understand" }).click();

  // The stop lists both checks in the card. The main button stays.
  const stop = page.locator("[data-task-stop]");
  const red = stop.getByRole("list", { name: "Red checks" }).getByRole("listitem");
  const skip = (name: string) => stop.getByRole("button", { name: `Skip for this part: ${name}`, exact: true });
  const undo = (name: string) => page.getByRole("button", { name: `Undo the skip of ${name}`, exact: true });
  const needs = /^Needs you: the checks "Unit tests" and "Style" of part 1 cannot run on this computer:/;
  await expect(status(page)).toHaveText(needs, { timeout: 240_000 });
  await expect(red).toHaveCount(2);
  await expect(red.nth(0)).toContainText("Unit tests: Not found: ./rl-no-tests. It failed in the same way before this part.");
  await expect(red.nth(1)).toContainText("Style: Not found: ./rl-no-style.");
  await expect(primary(page)).toHaveText("Run the checks again");

  // One skip starts nothing. C16: the keyboard does it, and the focus stays in the row.
  await skip("Unit tests").focus();
  await page.keyboard.press("Enter");
  await expect(red.nth(0)).toContainText("Unit tests: skipped for this part.");
  await expect(undo("Unit tests")).toBeFocused();
  await expect(status(page)).toHaveText(needs);
  await page.keyboard.press("Enter");
  await expect(skip("Unit tests")).toBeFocused();
  await expect(red.nth(0)).toContainText("Unit tests: Not found: ./rl-no-tests.");
  // The card fits a narrow window.
  const wide = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 800 });
  await expect(skip("Style")).toBeVisible();
  const over = await stop.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(over).toBeLessThanOrEqual(0);
  if (wide) await page.setViewportSize(wide);

  // The last skip runs the checks once more, and the part goes on without a fix run.
  await skip("Unit tests").click();
  await expect(undo("Unit tests")).toBeFocused();
  await skip("Style").click();
  const ready = "checks green except Unit tests (skipped) and Style (skipped).";
  await expect(status(page)).toContainText(ready, { timeout: 240_000 });
  await page.getByRole("tab", { name: "Log" }).click();
  await expect(page.locator("[data-task-item]").filter({ hasText: /^Fix/ })).toHaveCount(0);
  await expect(page.locator("[data-task-item] details", { hasText: "./rl-no-style" }).first()).toContainText("skipped by you");
  await expect(page.getByText("You ended the skip of Unit tests.", { exact: true })).toBeVisible();

  // Undo on the ready part runs the checks, and the red check stops the part again. The other skip stays.
  await undo("Style").click();
  await expect(status(page)).toHaveText(/^Needs you: the check "Style" of part 1/, { timeout: 240_000 });
  await expect(red.nth(0)).toContainText("Unit tests: skipped for this part.");
  await skip("Style").click();
  await expect(status(page)).toContainText(ready, { timeout: 240_000 });

  // The dialog names the skips before the click.
  await primary(page).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Skipped for this part: Unit tests and Style.", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Push and open PR" }).click();
  await expect(dialog).toBeHidden();
  await expect(status(page)).toHaveText("Waiting for the review of your PR. Nothing to do.", { timeout: 60_000 });
  await expect(undo("Style")).toBeVisible();
});
