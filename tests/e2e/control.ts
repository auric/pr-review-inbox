// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Shared by serve.ts (Bun) and the Playwright files (Node). Keep it free of Bun APIs.
// E2E_APP_PORT, E2E_FAKE_PORT, and E2E_JIRA_PORT move the servers, so that two checkouts can run e2e at the same time.
// Playwright passes its environment to the web server command.
import type { Locator, Page, Request } from "@playwright/test";
import type { FakeScenario } from "../support/fake-claude";

export const APP_PORT = Number(process.env.E2E_APP_PORT || 7399);
export const FAKE_URL = `http://127.0.0.1:${Number(process.env.E2E_FAKE_PORT || 7398)}`;
export const JIRA_URL = `http://127.0.0.1:${Number(process.env.E2E_JIRA_PORT || 7397)}`;
// The fake Bitbucket accepts only this token. serve.ts sets it on the fake.
export const E2E_TOKEN = "e2e-token-7f3a9c1d5b2e8f40";
// The fake Jira on JIRA_URL accepts only this token. It serves JIRA_ISSUE (fixtures/jira) and gives 404 for other keys.
export const E2E_JIRA_TOKEN = "e2e-jira-token-3c9d1f7a2b5e8d60";
export const JIRA_ISSUE = "ABC-42";
// src/server/publish/plan.ts AI_MARK. The default markAi setting puts it before each post of an AI item.
export const MARK = "🤖 ";

// ---------- The app page ----------

// Chromium on Windows can fail one loopback connect with net::ERR_NO_BUFFER_SPACE. The load event still fires,
// but a lost module chunk leaves #root empty. openApp reloads once and fails on a second lost asset.
// The reload cancels the requests of the first document with net::ERR_ABORTED. Those are not lost assets.
export async function openApp(page: Page, path = "/"): Promise<void> {
  const assets = `http://127.0.0.1:${APP_PORT}/assets/`;
  const lost: string[] = [];
  const note = (r: Request) => {
    const error = r.failure()?.errorText;
    if (r.url().startsWith(assets) && error !== "net::ERR_ABORTED") lost.push(`${r.url()} ${error}`);
  };
  page.on("requestfailed", note);
  try {
    await page.goto(path);
    if (lost.length) {
      console.warn(`Reload after a failed asset: ${lost.splice(0).join(", ")}`);
      await page.reload();
    }
  } finally {
    page.off("requestfailed", note);
  }
  if (lost.length) throw new Error(`App assets failed twice: ${lost.join(", ")}`);
}

// Picks a repository in the "Main repository" combobox of the Build form (spec.md section 6.12).
export async function pickRepo(form: Locator, repo: string): Promise<void> {
  // The click opens the list with an empty text, so the fill changes the text even when the field shows the repository already.
  await form.getByLabel("Main repository").click();
  await form.getByLabel("Main repository").fill(repo);
  await form.getByRole("listbox", { name: "Repositories" }).getByRole("option", { name: repo, exact: true }).click();
}

// Builds JIRA_ISSUE in repo with the Build form of the Tasks view (spec.md section 6.12). It ticks no attachment and waits for the
// Task view.
export async function buildTask(page: Page, repo: string): Promise<void> {
  await page.getByRole("button", { name: /^Tasks: / }).click();
  await page.getByRole("button", { name: "Build a Jira task" }).click();
  const form = page.getByRole("form", { name: "Build a Jira task" });
  await form.getByLabel("Jira key").fill(JIRA_ISSUE);
  await pickRepo(form, repo);
  await form.getByRole("button", { name: "Read the task" }).click();
  await form.getByRole("button", { name: "Build this task" }).click();
  await page.waitForURL(/\/tasks\/\d+$/);
}

// Picks the branch prefix "task/" on the plan screen. The fake remote has a branch "feature", and git refs are paths, so a "feature/"
// branch holds the approval back. The reset removes the "task/" branches.
export async function taskPrefix(page: Page): Promise<void> {
  await page.locator("label", { has: page.getByRole("radio", { name: "Other…", exact: true }) }).click();
  await page.getByLabel("Prefix", { exact: true }).fill("task/");
  await page.locator("#task-branch", { hasText: /^task\// }).waitFor();
}

// Two review profiles of the user after the shipped Review profile: the edited Over-engineering and Security profiles that the
// version 5 upgrade keeps (docs/plans/review-v2/spec.md section 1.2). Tests of the profile editor and the brief need several profiles.
const OWN_PROFILES = [
  {
    id: "over",
    name: "Over-engineering",
    note: "What to delete or simplify",
    prompt: "Find code that the change can delete or simplify.",
    explain: false,
    docs: true,
    languageChecks: false,
    maxTurns: 100,
  },
  {
    id: "security",
    name: "Security",
    note: "Trust boundaries, secrets, unsafe memory",
    prompt: "Find security defects: trust boundaries, input validation, injection, and secrets in code or logs.",
    explain: false,
    docs: true,
    languageChecks: true,
    maxTurns: 100,
  },
];

// Saves the profile list Review, Over-engineering, Security, Explain through the app API of the open page, then reloads it.
export async function addOwnProfiles(page: Page): Promise<void> {
  const status = await page.evaluate(async (own) => {
    const headers = {
      "X-RL-Session": document.querySelector<HTMLMetaElement>('meta[name="rl-session"]')?.content ?? "",
      "Content-Type": "application/json",
    };
    const s = (await (await fetch("/api/settings", { headers })).json()) as { baseUrl: string; profiles: unknown[] };
    const [first, ...rest] = s.profiles;
    const body = JSON.stringify({ baseUrl: s.baseUrl, profiles: [first, ...own, ...rest] });
    return (await fetch("/api/settings", { method: "PUT", headers, body })).status;
  }, OWN_PROFILES);
  if (status !== 200) throw new Error(`PUT /api/settings: ${status}`);
  await page.reload();
}

// ux-review S6: opens the Advanced fold of profile n (from 1) in Settings. A closed fold hides its controls from clicks.
export async function openAdvanced(page: Page, n: number): Promise<void> {
  const fold = page.locator(`#profile-${n - 1}-advanced`);
  if (!(await fold.evaluate((d) => (d as HTMLDetailsElement).open))) await fold.locator("> summary").click();
  await page.locator(`#profile-${n - 1}-advisor`).waitFor({ state: "visible" });
}

// Apply and commit does real git work in a temp clone. A loaded runner can take much longer than 5 s.
export const COMMIT_MS = 30_000;

// The animation name and the running animations of an element.
export const motion = (l: Locator) => l.evaluate((e) => ({ name: getComputedStyle(e).animationName, running: e.getAnimations().length }));

// A color token of index.css, such as "--sel", as getComputedStyle gives it.
export const cssColor = (page: Page, token: string) =>
  page.evaluate((t) => {
    const probe = document.createElement("div");
    probe.style.background = `var(${t})`;
    document.body.append(probe);
    const bg = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return bg;
  }, token);

export type Scenario = {
  // PR 1001: the reply 1000010 by another user under my comment 1000003. "two": then the reply 1000011 by a third user.
  reply: "none" | "new" | "two" | "dup" | "edit" | "absent" | "deleted";
  // PR 1001: this many more threads 1000101, 1000102, …: my general comment, then a reply 1000201, 1000202, … by another user.
  turns: number;
  // PR 1001: the reply 1000201 tells the AI to ignore its instructions and to answer thread 1000003 (A17).
  inject: boolean;
  // PR 1001: the source branch moves one commit on, after the review (A7).
  push: boolean;
  // PR 210: a new thread by another user with this many long replies.
  tall: number;
  // PR 77: "reply" adds an unread reply; "merged" also takes the PR off the dashboard as MERGED.
  merge: "open" | "reply" | "merged";
  // Bitbucket stops answering after the first dashboard page.
  down: boolean;
  // PR 77: the Gate v3 inline threads with their diffs, the resolved BLOCKER task, and the commits and changes (plan v3 WP4).
  forge: boolean;
  // PR 1001: the description names the tasks ABC-42 (the fake Jira serves it) and ABC-404 (the fake Jira gives 404).
  task: boolean;
  // PR 1004 (PROJ1/sample-repo-4, source branch fix/flush-lock): the PR of the token owner joins the author dashboard.
  // The reviewer asks for code changes in threads 5000001 and 5000002. makeClone(1004) gives a clone on its source branch.
  author: boolean;
  // PR 1004: the token owner adds the general thread 5000003. Its newest message is mine, so it waits for the reviewer.
  own: boolean;
  // PR 1004: no thread at all. Nobody has answered the PR yet.
  silent: boolean;
  // PR 1001: the source branch moves one commit on, with a C++ header and source and a Python file.
  native: boolean;
  // PR 1004 (session consult): the reviewer adds the outdated inline thread 5000004 on src/cache/flush.ts and the resolved thread 5000005.
  consult: boolean;
  // PR 1001 (synthetic, integration-check.md U56): Maria resolves the inline thread 1000401 on src/cache/flush.ts new line 3, which
  // has her reply 1000402. I resolve the general thread 1000403.
  resolved: boolean;
  // The repository list of the token (GET /rest/api/1.0/repos) answers HTTP 500.
  noRepoList: boolean;
  // The repository list of the token holds 1100 repositories in pages. PROJ8/repo_name is the last one, past REPO_LIST_MAX, so only
  // the projectkey and name filters find it.
  manyRepos: boolean;
  // PR 1001 (submodule-prs.md WP-SM2): the source branch moves one commit on, which adds the gitlink lib and its .gitmodules entry.
  submodule: boolean;
  // Bitbucket answers HTTP 401 to the stored token, as after a revoked token.
  revoked: boolean;
};

// The next fake Claude Code run. tree: a subagent run with drafts. schema: a result that fails the schema. limit: a usage limit.
// gaps: no finding, a read that stopped at a limit, and a documentation server that did not connect (A11, A12).
// hang: the CLI stops before its result and waits for a cancel. replies: the result of a reply run; absent, the CLI answers each thread.
// rereview: the result of a re-review; absent, the CLI gives one verdict per earlier finding. answer: the result of an ask run; absent, an echo.
// fix: the result of a fix run; absent, one note per thread and no edit. login: the authMethod of `claude auth status`. Absent: claude.ai.
// session: a session fork (docs/plans/session-consult.md part C). consult: its answer; absent, one reject per item with status open.
// answered: the answered list of a review result (docs/plans/thread-outcome.md section 9); absent, none.
export type ClaudeScenario = {
  // task: a run without subagents for the task runs (docs/plans/review-v2/spec.md section 6.2).
  stream: "tree" | "schema" | "limit" | "gaps" | "session" | "task";
  hang?: boolean;
  // The pause before each stream line. The page gets time to leave the PR before the run ends.
  delayMs?: number;
  replies?: unknown;
  rereview?: unknown;
  answered?: unknown;
  answer?: unknown;
  fix?: unknown;
  improve?: unknown;
  consult?: unknown;
  // Review v2 results (tests/support/fake-claude.ts). bySchema: fields for one schema only, such as a hang in the verify phase.
  verify?: unknown;
  explain?: unknown;
  discuss?: unknown;
  // The result of a talk about a verdict (docs/plans/review-v2/verdict-talk.md).
  verdict?: unknown;
  // docs/plans/review-v2/spec.md section 2.9: the notes and the first cites of the echo reply result.
  notes?: unknown;
  cites?: unknown;
  // Part 6 (docs/plans/review-v2/spec.md section 6.5): the interview, spec, implement, and own review results; seq: the fields of the Nth
  // run of one call key, such as the files of each implement step.
  interview?: unknown;
  spec?: unknown;
  // spec.md section 6.22.5: the result of the plan check run. Absent: a check with no problem.
  planCheck?: unknown;
  // find-commands.md section 2.3: the result of "Find the commands". Absent: a search with no change.
  findCommands?: unknown;
  // suggested-checks.md section 7: the result of a search for checks.
  suggest?: unknown;
  implement?: unknown;
  review?: unknown;
  // docs/plans/review-v2/recheck-findings.md section 6.6: the re-check result. Absent: an open verdict per posted finding.
  recheck?: unknown;
  seq?: FakeScenario["seq"];
  // match: the fields of a run whose context files hold a text, so parts that build at the same time get their own results.
  match?: FakeScenario["match"];
  bySchema?: FakeScenario["bySchema"];
  // thorough-review.md WP-T1c: the fields of a run whose run folder name matches the regex key. "-2$" is arm 2 of a Thorough review.
  byCwd?: FakeScenario["byCwd"];
  // The mcp_status replies of a connector listing. Absent: CONNECTOR_STATUS of tests/support/review-fixture.ts.
  mcpStatus?: FakeScenario["mcpStatus"];
  login?: string;
  // part-session.md section 2.11: each seq entry with exitCode 1 and no fixture replays the synthetic usage limit with this resetsAt
  // (epoch seconds).
  usageAt?: number;
};

// PR 1001 comment posts. drop: the next POST is stored, then the connection drops (A9). fail: the next POST gets this status
// and stores nothing. hide: the activities of PR 1001 drop, so neither the sync nor the outbox check can read them.
// resolve: another person resolves the thread of this root comment. The fake then refuses a reply in it.
// answer: another person replies to this comment with this text. pr 1004: the comment is on PR 1004, not on PR 1001.
export type PostControl = {
  drop?: boolean;
  fail?: number | null;
  hide?: boolean;
  resolve?: number;
  answer?: { parent: number; text: string; pr?: 1004 };
};
export type PostBody = { text: string; parent?: { id: number }; anchor?: Record<string, unknown> };

// Test-only control routes on the fake Bitbucket. The app has no such route.
export async function control(
  action: "reset" | "restart" | "shutdown" | "task-pr-approve" | "task-pr-merge" | "stack-child",
): Promise<void>;
export async function control(action: "state", change: Partial<Scenario>): Promise<void>;
export async function control(action: "claude", change: ClaudeScenario): Promise<void>;
export async function control(action: "plan-check" | "post-sync", change: { on: boolean }): Promise<void>;
// spec-pr-path.md SP-6: a colleague declines the open task PR from this source branch.
export async function control(action: "task-pr-decline", change: { source: string }): Promise<void>;
// merged-below.md: a colleague merges the open task PRs from these source branches in this order. One sync reads them all.
export async function control(action: "task-pr-land", change: { sources: string[] }): Promise<void>;
// "Description may be out of date": the stored record of PR pr in the app.
export async function control(action: "description-head", change: { pr: number; head: string | null; ask: string | null }): Promise<void>;
export async function control(
  action: string,
  change?:
    | Partial<Scenario>
    | ClaudeScenario
    | { on: boolean }
    | { source: string }
    | { sources: string[] }
    | { pr: number; head: string | null; ask: string | null },
) {
  const res = await fetch(`${FAKE_URL}/__control/${action}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${E2E_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(change ?? {}),
  });
  if (!res.ok) throw new Error(`control ${action}: ${res.status}`);
}

// Every request to the fake Bitbucket since the last reset that is not a GET, as "METHOD /path?query". Control routes do not count.
export async function writes(): Promise<string[]> {
  const res = await fetch(`${FAKE_URL}/__control/writes`, {
    method: "POST",
    headers: { Authorization: `Bearer ${E2E_TOKEN}` },
  });
  if (!res.ok) throw new Error(`control writes: ${res.status}`);
  return ((await res.json()) as { writes: string[] }).writes;
}

// The number of open /api/live streams on the app.
export async function liveStreams(): Promise<number> {
  const res = await fetch(`${FAKE_URL}/__control/live`, { method: "POST", headers: { Authorization: `Bearer ${E2E_TOKEN}` } });
  if (!res.ok) throw new Error(`control live: ${res.status}`);
  return ((await res.json()) as { streams: number }).streams;
}

// ---------- Build a Jira task (docs/plans/review-v2/spec.md section 6.9) ----------

// The branches of the local git remote of the tasks with their commits, and the body of each task PR create since the last reset.
// updates: the [old, new] commit pairs of the ref log of each branch, oldest first. Each push of a branch adds one pair.
export type TaskRemote = { heads: Record<string, string>; updates: Record<string, string[][]>; creates: Record<string, unknown>[] };
export async function taskRemote(): Promise<TaskRemote> {
  const res = await fetch(`${FAKE_URL}/__control/task-remote`, { method: "POST", headers: { Authorization: `Bearer ${E2E_TOKEN}` } });
  if (!res.ok) throw new Error(`control task-remote: ${res.status}`);
  return (await res.json()) as TaskRemote;
}

// part-session.md section 2.9: turns the live gate of the app on or off, and restarts the app. A reset turns it on. Reload the page.
export async function liveGate(live: boolean): Promise<void> {
  const res = await fetch(`${FAKE_URL}/__control/live-gate`, { method: "POST", headers: auth, body: JSON.stringify({ live }) });
  if (!res.ok) throw new Error(`control live-gate: ${res.status}`);
}

// The release base of the task tests (spec.md section 6.18). serve.ts makes it at the target of PR 1001, and a reset puts it back.
export const RELEASE = "release/2.1";

// spec.md section 6.18.5: move adds one commit with these files to a branch of the local remote. conflicted sets properties.mergeResult
// of every task PR to CONFLICTED (or CLEAN), then one sync stores it. remove deletes a branch (spec.md section 6.16.7); a reset puts the
// release base back. Answers the new head of the moved branch.
export type TaskBaseChange = { move?: { branch: string; files: Record<string, string> }; conflicted?: boolean; remove?: string };
export async function taskBase(change: TaskBaseChange) {
  const res = await fetch(`${FAKE_URL}/__control/task-base`, { method: "POST", headers: auth, body: JSON.stringify(change) });
  if (!res.ok) throw new Error(`control task-base: ${res.status}`);
  return ((await res.json()) as { head: string | null }).head;
}

// spec.md section 6.16.8 (WP-MR3): the task of PROJ1/app with its submodule PROJ1/lib (serve.ts). clone: the user's clone of PROJ1/app.
// refuse: the next PR create of lib gets HTTP 403. merge: the open PR of lib merges, then one sync. branch: the app branch whose gitlink
// of lib the answer names. denyPush: the remote of this repository refuses each push; null takes that back.
// client: the token can push to PROJ1/client, which "Add the repository" of a task takes (docs/plans/review-v2/add-repo.md).
export type TaskRepos = {
  heads: { app: Record<string, string>; lib: Record<string, string> };
  gitlink: string | null;
  merged: string | null;
  creates: string[];
  prs: Record<"app" | "lib", { id: number; state: string; description: string }[]>;
};
type TaskReposChange = {
  clone?: boolean;
  refuse?: boolean;
  merge?: boolean;
  branch?: string;
  denyPush?: "app" | "lib" | null;
  client?: boolean;
};
export async function taskRepos(change: TaskReposChange = {}): Promise<TaskRepos> {
  const res = await fetch(`${FAKE_URL}/__control/task-repos`, { method: "POST", headers: auth, body: JSON.stringify(change) });
  if (!res.ok) throw new Error(`control task-repos: ${res.status}`);
  return (await res.json()) as TaskRepos;
}

// ---------- Fix it (plan r3): the user's clone ----------

const auth = { Authorization: `Bearer ${E2E_TOKEN}`, "Content-Type": "application/json" };

// branch: null when HEAD is detached. status: the `git status --porcelain` output.
export type CloneState = { head: string; branch: string | null; subject: string; status: string };

// A temp clone of the fake remote on the source branch of the PR, at the PR source head. pr: the Bitbucket PR ID. A reset deletes it.
// memories: file name and text of each file in the memory folder of the clone, under the fixture config folder.
export async function makeClone(pr: number, memories?: Record<string, string>): Promise<string> {
  const res = await fetch(`${FAKE_URL}/__control/clone`, { method: "POST", headers: auth, body: JSON.stringify({ pr, memories }) });
  if (!res.ok) throw new Error(`control clone: ${res.status}`);
  return ((await res.json()) as { path: string }).path;
}

// A clone on the branch e2e-main, and a linked worktree of it on the source branch of the PR at the PR source head.
export async function makeWorktree(pr: number): Promise<{ path: string; worktree: string }> {
  const res = await fetch(`${FAKE_URL}/__control/clone`, { method: "POST", headers: auth, body: JSON.stringify({ pr, worktree: true }) });
  if (!res.ok) throw new Error(`control clone: ${res.status}`);
  return (await res.json()) as { path: string; worktree: string };
}

export async function cloneState(path: string): Promise<CloneState> {
  const res = await fetch(`${FAKE_URL}/__control/clone?path=${encodeURIComponent(path)}`, { headers: auth });
  if (!res.ok) throw new Error(`control clone state: ${res.status}`);
  return (await res.json()) as CloneState;
}

// Pushes the clone HEAD to the PR. The fake then lists it as the PR source head, with its commits and changes. Sync after it.
// outdated: the posted comments of PR 1001 with this text become outdated.
export async function pushClone(pr: number, path: string, outdated?: string): Promise<string> {
  const res = await fetch(`${FAKE_URL}/__control/push`, { method: "POST", headers: auth, body: JSON.stringify({ pr, path, outdated }) });
  if (!res.ok) throw new Error(`control push: ${res.status}`);
  return ((await res.json()) as { head: string }).head;
}

// ps6-ps7-plan.md section 4 (PS6-C): threads adds root threads of the reviewer to the newest task PR, and one sync reads them. Answers
// the comment POST bodies of that PR since the last reset. reply: a second message of the reviewer in the thread. repo: the newest PR of PROJ1/app or PROJ1/lib instead. fail: the next comment
// POST of that PR gets this status and stores nothing.
export async function taskPrComments(
  threads?: { id: number; text: string; reply?: { id: number; text: string } }[],
  repo?: "app" | "lib",
  fail?: number,
): Promise<PostBody[]> {
  const res = await fetch(`${FAKE_URL}/__control/task-pr-comments`, {
    method: "POST",
    headers: { Authorization: `Bearer ${E2E_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ threads, repo, fail }),
  });
  if (!res.ok) throw new Error(`control task-pr-comments: ${res.status}`);
  return ((await res.json()) as { bodies: PostBody[] }).bodies;
}

// Applies the change, then returns every comment POST body of PR 1001 since the last reset.
export async function posts(change: PostControl = {}): Promise<PostBody[]> {
  const res = await fetch(`${FAKE_URL}/__control/posts`, {
    method: "POST",
    headers: { Authorization: `Bearer ${E2E_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(change),
  });
  if (!res.ok) throw new Error(`control posts: ${res.status}`);
  return ((await res.json()) as { bodies: PostBody[] }).bodies;
}

// ---------- Jira attachments (plan r3 S-ATT) ----------
// The fake Jira serves the attachments of JIRA_ISSUE: 10100 screenshot.png (a PNG) and 10101 sync-worker.log (text).

// Every request to the fake Jira since the last reset, as "METHOD /path?query".
export async function jiraRequests(): Promise<string[]> {
  const res = await fetch(`${FAKE_URL}/__control/jira-requests`, { method: "POST", headers: auth });
  if (!res.ok) throw new Error(`control jira-requests: ${res.status}`);
  return ((await res.json()) as { requests: string[] }).requests;
}

// The answer of the fake Jira to an issue read. status: that status with no body. No status: the issue again. A reset restores JIRA_ISSUE.
export async function jiraIssue(issue: string, status?: number): Promise<void> {
  const res = await fetch(`${FAKE_URL}/__control/jira-issue`, { method: "POST", headers: auth, body: JSON.stringify({ issue, status }) });
  if (!res.ok) throw new Error(`control jira-issue: ${res.status}`);
}

// The URL of the Jira Cloud fake and the email that it accepts with E2E_JIRA_TOKEN.
export async function jiraCloud(): Promise<{ url: string; email: string }> {
  const res = await fetch(`${FAKE_URL}/__control/jira-cloud`, { method: "POST", headers: auth });
  if (!res.ok) throw new Error(`control jira-cloud: ${res.status}`);
  return (await res.json()) as { url: string; email: string };
}

// The app opens a folder through a recorder in serve.ts. opens: the answer of the next calls; false gives 501 with the path.
// A reset sets false. Answers with every folder path that the app asked to open since the last reset.
export async function openFolder(change: { opens?: boolean } = {}): Promise<string[]> {
  const res = await fetch(`${FAKE_URL}/__control/open-folder`, { method: "POST", headers: auth, body: JSON.stringify(change) });
  if (!res.ok) throw new Error(`control open-folder: ${res.status}`);
  return ((await res.json()) as { paths: string[] }).paths;
}

// The file names in context/attachments/ of the newest fake CLI run, or null before the first run.
// The run folder exists only while the run runs. Start the run with control("claude", { stream: "tree", hang: true }).
export async function runAttachments(): Promise<string[] | null> {
  const res = await fetch(`${FAKE_URL}/__control/run-attachments`, { method: "POST", headers: auth });
  if (!res.ok) throw new Error(`control run-attachments: ${res.status}`);
  return ((await res.json()) as { files: string[] | null }).files;
}

// docs/plans/review-v2/spec.md section 6.17: the names in context/attachments/ and the task.md text of each fake CLI run since the
// last reset, oldest first. No hang run is needed.
export async function runFiles(): Promise<{ attachments: string[]; task: string | null }[]> {
  const res = await fetch(`${FAKE_URL}/__control/run-files`, { method: "POST", headers: auth });
  if (!res.ok) throw new Error(`control run-files: ${res.status}`);
  return ((await res.json()) as { runs: { attachments: string[]; task: string | null }[] }).runs;
}

// The file paths under skills/ of the newest fake CLI run, or null before the first run. As runAttachments, start a hang run first.
export async function runSkills(): Promise<string[] | null> {
  const res = await fetch(`${FAKE_URL}/__control/run-skills`, { method: "POST", headers: auth });
  if (!res.ok) throw new Error(`control run-skills: ${res.status}`);
  return ((await res.json()) as { files: string[] | null }).files;
}

// Removes or restores the user skill test-check of the synthetic Claude config. Reset restores it.
export async function testCheckSkill(present: boolean): Promise<void> {
  const res = await fetch(`${FAKE_URL}/__control/skill`, { method: "POST", headers: auth, body: JSON.stringify({ present }) });
  if (!res.ok) throw new Error(`control skill: ${res.status}`);
}

// The stdin of the newest fake CLI run, or null before the first run. The prompt of a run is its stdin.
export async function runStdin(): Promise<string | null> {
  const res = await fetch(`${FAKE_URL}/__control/run-stdin`, { method: "POST", headers: auth });
  if (!res.ok) throw new Error(`control run-stdin: ${res.status}`);
  return ((await res.json()) as { stdin: string | null }).stdin;
}

// The prompt of each agent of the newest fake CLI run, by agent name. null before the first run and after the run ends.
// Start a hang run first, as for runAttachments.
export async function runAgents(): Promise<Record<string, string> | null> {
  const res = await fetch(`${FAKE_URL}/__control/run-agents`, { method: "POST", headers: auth });
  if (!res.ok) throw new Error(`control run-agents: ${res.status}`);
  return ((await res.json()) as { prompts: Record<string, string> | null }).prompts;
}

// tools: the --tools value. "" turns off every built-in tool. types: the type of each mcp.json server.
export type RunMcp = {
  servers: string[] | null;
  types: Record<string, string> | null;
  allowed: string | null;
  denied: string | null;
  tools: string | null;
};
// The MCP setup of the newest fake CLI run, or null before the first run. As runAttachments, start a hang run first.
export async function runMcp(): Promise<RunMcp | null> {
  const res = await fetch(`${FAKE_URL}/__control/run-mcp`, { method: "POST", headers: auth });
  if (!res.ok) throw new Error(`control run-mcp: ${res.status}`);
  return ((await res.json()) as { run: RunMcp | null }).run;
}

// ---------- Ask your session (docs/plans/session-consult.md part C) ----------

// Writes the synthetic transcripts of serve.ts: one on fix/flush-lock (PR 1004), one on main. Answers with the message text canary.
export async function sessions(): Promise<string> {
  const res = await fetch(`${FAKE_URL}/__control/sessions`, { method: "POST", headers: auth });
  if (!res.ok) throw new Error(`control sessions: ${res.status}`);
  return ((await res.json()) as { canary: string }).canary;
}

export type RunArgv = { argv: string[]; cwd: string; stdin: string };
// The argv, the cwd, and the stdin of the newest fake CLI run, or null before the first run.
export async function runArgv(): Promise<RunArgv | null> {
  const res = await fetch(`${FAKE_URL}/__control/run-argv`, { method: "POST", headers: auth });
  if (!res.ok) throw new Error(`control run-argv: ${res.status}`);
  return ((await res.json()) as { run: RunArgv | null }).run;
}
