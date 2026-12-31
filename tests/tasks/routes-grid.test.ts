// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/part-session.md section 9.7, route grid (ps5-plan.md section 5, PS5-S2, AC-B382): each mutating task route over
// seeded task states answers 2xx, 400, 404, or 409 with a sentence, never 500. A 409 moves no version, writes no step row, and starts
// no driver. Every fake CLI run hangs, so a driver that a 2xx starts does nothing until the Stop of its cell. The forge URL is a closed
// local port, and Jira has no settings. No test starts the real CLI, reaches a forge, or touches the user's clone or data folder.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "../../src/server/app";
import { insertStep, patchStep } from "../../src/server/tasks/implement";
import { storeTalk } from "../../src/server/tasks/plan-changes";
import { repoSettings, TASK_CHANGED } from "../../src/server/tasks/tasks";
import { copiesDir, openWorktree, resetWorktree, savePatch } from "../../src/server/tasks/worktree";
import type { TaskDto } from "../../src/shared/dto";
import { repoAskText, type TaskBlocked, type TaskCommand } from "../../src/shared/task";
import { cleanupAll, setup } from "./loop-fixture";

for (const m of ["tasks/routes", "tasks/loop", "tasks/tasks"])
  console.log(`routes-grid.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

afterEach(cleanupAll);

const SESSION = "s".repeat(64);
const ORIGIN = "http://127.0.0.1:7317";
const HEADERS = { host: "127.0.0.1:7317", origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" };
const SENTENCE = /^[A-Z][^\n]*[.?!]$/;
const GRID_MS = 600_000;

const STATES = [
  "interview",
  "spec_draft",
  "building",
  "running",
  "red",
  "held",
  "question",
  "allow",
  // fix-setup-checks.md section 6.4: a repair run proposes a change of the test command.
  "command",
  // add-repo.md section 4.1: a build run asks for another repository.
  "repo",
  "usage",
  "usage_armed",
  "ready",
  "ready_red",
  "stopped_impl",
  "stopped_ready",
  "done",
  // spec.md section 6.35: a task that Close ended in ready.
  "closed",
] as const;
type State = (typeof STATES)[number];

// pattern: the path under /api/tasks/:id/. body: the valid input. The grid adds the current version unless versioned is false. ":part"
// stands for the part ID, ":step" for the step of the seeded reason, ":question" for its open question, and ":plan" for the stored card.
type Route = { name: string; method: "POST" | "PUT" | "DELETE"; pattern: string; body?: Record<string, unknown>; versioned?: false };
const ROUTES: Route[] = [
  { name: "answers", method: "POST", pattern: "answers", body: { answers: [] } },
  { name: "answer", method: "POST", pattern: "answers", body: { answers: [{ question: ":question", text: "Use fast." }] } },
  { name: "allow", method: "POST", pattern: "allow", body: { step: ":step", decisions: [{ pattern: "make build", choice: "once" }] } },
  { name: "repo-ask", method: "POST", pattern: "repo-ask", body: { step: ":step", choice: "refuse" } },
  { name: "commands", method: "POST", pattern: "commands/:step", body: { decisions: [{ n: 0, choice: "approve" }] } },
  // task-commands.md R3: the command list of the task.
  {
    name: "task commands",
    method: "PUT",
    pattern: "commands",
    body: { commands: [{ id: "t", name: "test", kind: "test", argv: ["bun", "test"], timeoutSec: 60 }] },
  },
  { name: "docs", method: "PUT", pattern: "docs", body: { doc: "card", text: ":plan" } },
  { name: "plan", method: "POST", pattern: "plan", body: { size: "small", commands: [] } },
  { name: "plan-again", method: "POST", pattern: "plan-again", body: { text: "Ask again." } },
  { name: "stop", method: "POST", pattern: "stop", body: {} },
  { name: "resume", method: "POST", pattern: "resume", body: {} },
  { name: "resume leave", method: "POST", pattern: "resume", body: { option: "leave" } },
  { name: "resume disarm", method: "POST", pattern: "resume", body: { option: "disarm" } },
  { name: "resume without", method: "POST", pattern: "resume", body: { option: "without" } },
  { name: "resume setup", method: "POST", pattern: "resume", body: { option: "setup", part: ":part" } },
  { name: "resume part", method: "POST", pattern: "resume", body: { part: ":part" } },
  // task-stops.md section 4 (AC-PRG310): Finish and Abandon.
  { name: "finish", method: "POST", pattern: "close", body: { as: "finished" } },
  { name: "abandon", method: "POST", pattern: "close", body: { as: "abandoned" } },
  { name: "reopen", method: "POST", pattern: "reopen", body: {} },
  { name: "limit", method: "POST", pattern: "limit", body: { lineBudget: 50 } },
  { name: "spec-change", method: "POST", pattern: "spec-change/:step", body: { accept: true } },
  { name: "size", method: "POST", pattern: "size", body: { size: "small" } },
  { name: "pr", method: "POST", pattern: "parts/:part/pr", body: { reviewers: [] } },
  { name: "prs", method: "POST", pattern: "parts/:part/prs", body: { rows: [{ taskRepo: 1, reviewers: [] }] } },
  // spec.md section 6.12, the PR text: a side run for the open-PR dialog. It moves no version, so it carries none.
  { name: "describe", method: "POST", pattern: "parts/:part/describe", body: { again: false }, versioned: false },
  { name: "push", method: "POST", pattern: "parts/:part/push", body: {} },
  { name: "move", method: "POST", pattern: "parts/:part/move", body: {} },
  { name: "start", method: "POST", pattern: "parts/:part/start", body: { override: true } },
  { name: "drop", method: "POST", pattern: "parts/:part/drop", body: {} },
  { name: "hold", method: "POST", pattern: "parts/:part/hold", body: {} },
  { name: "skip", method: "POST", pattern: "parts/:part/skip", body: {} },
  // skip-check.md: no seeded check row has a red command or a skip, so each state answers 409. skips.test.ts tests its 202.
  {
    name: "skip-check",
    method: "POST",
    pattern: "parts/:part/skip-check",
    body: { step: ":step", command: "u", skip: true },
  },
  { name: "restart", method: "POST", pattern: "parts/:part/restart", body: {} },
  { name: "jira-check", method: "POST", pattern: "jira-check", versioned: false },
  { name: "jira-read", method: "POST", pattern: "jira-read", body: {} },
  { name: "jira-move", method: "POST", pattern: "jira/:key/transitions", body: { id: "1" }, versioned: false },
  { name: "pointer", method: "POST", pattern: "prs/:taskPr/pointer", body: {} },
  { name: "repo", method: "POST", pattern: "repos/:taskRepo", body: { add: false } },
  // The seeded task has no row with ID 1 in task_repo, and no worktree. In spec_draft, plan-again writes that row first.
  // "the folders of a part" below tests the other answers.
  { name: "open folder", method: "POST", pattern: "parts/:part/folders/:taskRepo/open", versioned: false },
  // The seeded task has no patches folder, so nothing goes. A driver refuses it.
  { name: "copies", method: "DELETE", pattern: "copies", body: {} },
  { name: "base-check", method: "POST", pattern: "base-check", versioned: false },
  { name: "instructions", method: "POST", pattern: "instructions", body: { text: "Name the flag." } },
  { name: "update", method: "POST", pattern: "parts/:part/update", body: {} },
  { name: "undo", method: "POST", pattern: "parts/:part/update/undo", body: {} },
  // get-commits.md: no seeded part has a commit on the server, so each state answers 409. get-commits.test.ts tests its 202.
  { name: "their-commits", method: "POST", pattern: "parts/:part/their-commits", body: {} },
  { name: "fix", method: "POST", pattern: "parts/:part/fix", body: {} },
  // ps6-ps7-plan.md section 3: no seeded part has a PR of the app, so each state answers 409.
  { name: "comments", method: "POST", pattern: "parts/:part/comments", body: { prs: [{ pr: 1, threads: [101] }] } },
  { name: "ci", method: "POST", pattern: "parts/:part/ci", body: { pr: 1, build: "app-build", log: "Build failed." } },
  // jenkins-logs.md section 5, JL-1: no seeded step is a finding.
  { name: "ci-fix", method: "POST", pattern: "parts/:part/ci/fix", body: { step: 1 } },
  { name: "base", method: "PUT", pattern: "base", body: { branch: "main" } },
  { name: "file", method: "PUT", pattern: "files/:att", body: { include: true }, versioned: false },
  // task-builder-v2.md section 11.4: the seeded checklist row is done, so Reopen is a valid event in each state that is not final.
  { name: "external", method: "POST", pattern: "external/:item", body: { action: "reopen" } },
  // task-builder-v2.md section 11.3 (TB-5a): the seeded assumption is open. Change sends Tell Claude, so it answers as instructions.
  { name: "ask change", method: "POST", pattern: "asks/:ask", body: { action: "change", option: 0 } },
  // verdict-talk.md section 4.2: no seeded part has a PR of the app, so no change of a talk waits and each state answers 409.
  // comments.test.ts "Change the plan and fix" tests its 200.
  { name: "plan-change", method: "POST", pattern: "plan-changes", body: { item: 1, revision: 0, draft: 0 } },
  // The seeded change comes from a talk, and no send and no run took it. A final task has no Undo, and a driver refuses it.
  // comments.test.ts tests the merged and the declined part.
  { name: "plan-change undo", method: "DELETE", pattern: "plan-changes/:ask", body: {} },
  // spec.md section 6.38: "Stop opening PRs by itself". No seeded task has the grant, so it changes nothing and answers 200 in each state.
  { name: "auto-open end", method: "DELETE", pattern: "auto-open", body: {} },
  // The note applies from the next step, so only a final task refuses it.
  { name: "note", method: "PUT", pattern: "note", body: { note: "Name the flag." } },
  // pushback.md section 6.23.12: the second opinion moves no task state. The seeded part has no open push-back, so each state answers
  // 409, and the cancel of an unknown run answers 404.
  { name: "advice", method: "POST", pattern: "parts/:part/advice", versioned: false },
  { name: "cancel", method: "POST", pattern: "runs/:run/cancel", versioned: false },
  // find-commands.md section 2.6: "Find the commands" starts a read-only run in implementing and ready, with no driver guard. A waiting
  // command change of a repair refuses it.
  { name: "find-commands", method: "POST", pattern: "find-commands", body: {} },
];

// The cells that do not answer 409. Every other cell answers 409. jira-check and base-check read only, and the fixture lists no
// attachment. task-commands.md section 3.3: the command list of a task saves in implementing and ready while no driver runs.
const READS = {
  "jira-check": 200,
  "base-check": 200,
  file: 404,
  external: 200,
  note: 200,
  cancel: 404,
  "plan-change undo": 200,
  "auto-open end": 200,
  copies: 200,
  "open folder": 404,
};
const LIST = { "task commands": 200 };
const FIND = { "find-commands": 202 };
const END = { finish: 200, abandon: 200 };
const NOT_409: Record<State, Record<string, number>> = {
  interview: { ...READS, abandon: 200, stop: 200, base: 200 },
  spec_draft: { ...READS, abandon: 200, "open folder": 409, docs: 200, plan: 200, "plan-again": 202, stop: 200, base: 200 },
  building: { ...READS, ...LIST, ...END, ...FIND, stop: 200, resume: 200, "resume setup": 202, limit: 200, restart: 200, pointer: 404 },
  // A driver works: Hold and Stop act on it, and a message goes to its session run (ps4-plan.md WP-7).
  running: {
    ...READS,
    ...FIND,
    abandon: 200,
    stop: 200,
    hold: 200,
    instructions: 202,
    "ask change": 202,
    "plan-change undo": 409,
    copies: 409,
  },
  red: { ...READS, ...LIST, ...END, ...FIND, stop: 200, resume: 200, limit: 200, restart: 200, instructions: 202, "ask change": 202 },
  // part-session.md section 9.4: a held part goes on by Continue with part only, so a plain Continue builds nothing and answers 409.
  held: { ...READS, ...LIST, ...END, ...FIND, stop: 200, "resume part": 200, limit: 200, restart: 200, pointer: 404 },
  // The form of the reason answers. An empty answer list is a 400 of the loop. Continue gets 409 with the form sentence.
  question: { ...READS, ...LIST, ...END, ...FIND, answers: 400, answer: 202, stop: 200, limit: 200, restart: 200 },
  allow: { ...READS, ...LIST, ...END, ...FIND, allow: 202, stop: 200, limit: 200, restart: 200 },
  // Approve writes the command and starts the part. Continue gets 409 with the form sentence.
  command: { ...READS, ...LIST, ...END, commands: 202, stop: 200, limit: 200, restart: 200 },
  // Continue and Tell Claude get 409: the user adds or refuses the repository first.
  repo: { ...READS, ...LIST, ...END, ...FIND, "repo-ask": 202, stop: 200, limit: 200, restart: 200 },
  // Continue before resumeAt arms the reason and starts nothing. disarm needs an armed reason.
  usage: { ...READS, ...LIST, ...END, ...FIND, stop: 200, resume: 200, limit: 200, restart: 200 },
  usage_armed: { ...READS, ...LIST, ...END, ...FIND, stop: 200, resume: 200, "resume disarm": 200, limit: 200, restart: 200 },
  ready: {
    ...READS,
    ...LIST,
    ...FIND,
    stop: 200,
    "resume setup": 202,
    ...END,
    limit: 200,
    instructions: 202,
    "ask change": 202,
    pointer: 404,
  },
  // part-session.md section 9.4 rule 9: Continue and Leave it work in ready.
  ready_red: {
    ...READS,
    ...LIST,
    ...FIND,
    stop: 200,
    resume: 200,
    "resume leave": 200,
    ...END,
    limit: 200,
    instructions: 202,
    "ask change": 202,
  },
  stopped_impl: { ...READS, resume: 200, ...END, restart: 200 },
  stopped_ready: { ...READS, resume: 200, ...END },
  done: { ...READS, ...END, external: 409, note: 409, "plan-change undo": 409 },
  closed: { ...READS, ...END, reopen: 200, external: 409, note: 409, "plan-change undo": 409 },
};

type S = Awaited<ReturnType<typeof setup>>;
type Answer = { status: number; body: TaskDto & { error?: string; task?: TaskDto } };

async function grid(openFolder?: (path: string) => Promise<boolean>) {
  const s = await setup();
  // Every Claude run hangs. A setup command lets option setup pass its checks.
  s.scenario({ hang: true });
  const commands = JSON.parse(
    (s.db.query("SELECT commands_json FROM repo_task_settings").get() as { commands_json: string }).commands_json,
  ) as unknown[];
  const venv = { id: "s", name: "venv", kind: "setup", argv: [process.execPath, "-e", "0"], timeoutSec: 60 };
  s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({ c: JSON.stringify([venv, ...commands]) });
  const app = createApp({ port: 7317, token: SESSION, live: s.live, settings: s.settings, review: s.jobs, openFolder });
  const send = async (method: string, path: string, body?: unknown): Promise<Answer> => {
    const res = await app.request(`${ORIGIN}${path}`, {
      method,
      headers: HEADERS,
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const json = res.headers.get("content-type")?.includes("json");
    return { status: res.status, body: (json ? await res.json() : {}) as Answer["body"] };
  };
  // TaskDto.working: a driver of the app's own loop works on the task.
  const working = async () => (await send("GET", `/api/tasks/${s.task}`)).body.working;
  const runs = () =>
    (s.db.query("SELECT COUNT(*) AS n FROM review_run WHERE task = $t AND status = 'running'").get({ t: s.task }) as { n: number }).n;
  const busy = async () => (await working()) || runs() > 0;
  // A 2xx can start a driver or a run. Stop ends it, and the next seed puts the state back. Each wait has a bound.
  const quiet = async () => {
    for (let end = Date.now() + 2_000; (await busy()) && Date.now() < end; ) await Bun.sleep(50);
    // A driver can move the version between the read and the Stop, so each try reads it again.
    for (let end = Date.now() + 60_000; await busy(); await Bun.sleep(250)) {
      if (Date.now() > end) throw new Error("The driver of the cell did not end.");
      await send("POST", `/api/tasks/${s.task}/stop`, { version: s.t().version });
    }
  };
  // The seed of a state. running: Continue starts the build driver, and the cell begins when its build run hangs in the fake CLI.
  const enter = async (st: State) => {
    const ids = seed(s, st);
    if (st !== "running") return ids;
    const builds = () => s.runCalls().filter((c) => s.modeOf(c) === "build").length;
    const n = builds();
    expect((await send("POST", `/api/tasks/${s.task}/resume`, { version: s.t().version })).status).toBe(200);
    for (let end = Date.now() + 60_000; builds() === n; await Bun.sleep(50))
      if (Date.now() > end) throw new Error("The build run did not start.");
    return ids;
  };
  return { s, app, send, working, quiet, enter };
}

type Ids = { part: number; step: number; question: number; item: number; ask: number; change: number };

// The seeded state of the task and its one part. Each cell seeds again, so no cell sees what an earlier cell did.
function seed(s: S, st: State): Ids {
  const t = s.task;
  s.db.query("DELETE FROM task_question WHERE task = $t").run({ t });
  s.db.query("DELETE FROM task_part WHERE task = $t").run({ t });
  s.db.query("DELETE FROM task_step WHERE task = $t").run({ t });
  s.db.query("DELETE FROM task_external WHERE task = $t").run({ t });
  // A done row: ALL_MERGED of gap 18 still passes its checklist guard.
  const item = (
    s.db
      .query(`INSERT INTO task_external (task, part, ord, kind, title, state, by, at, created_at)
        VALUES ($t, 1, 1, 'merge', 'Merge the PR', 'done', 'user', 1, 1) RETURNING id`)
      .get({ t }) as { id: number }
  ).id;
  const ask = (
    s.db
      .query(`INSERT INTO task_question (task, source, round, ord, text, why, kind, options_json, asked_at, cause, state, blocking)
        VALUES ($t, 'loop', 9, 0, 'The flag stays on.', '', 'choice', '[{"label":"Instead","detail":"Turn it off."}]', 1, 'decision',
          'assumed', 0) RETURNING id`)
      .get({ t }) as { id: number }
  ).id;
  const partState: Record<State, string> = {
    interview: "planned",
    spec_draft: "planned",
    building: "implementing",
    running: "implementing",
    red: "implementing",
    held: "implementing",
    question: "implementing",
    allow: "implementing",
    command: "implementing",
    repo: "implementing",
    usage: "implementing",
    usage_armed: "implementing",
    ready: "pr_open",
    ready_red: "pr_open",
    stopped_impl: "implementing",
    stopped_ready: "pr_open",
    done: "merged",
    closed: "pr_open",
  };
  const built = ["pr_open", "merged"].includes(partState[st]);
  const part = (
    s.db
      .query(`INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, pushed, created_at, updated_at)
        VALUES ($t, 1, 'single', 'Add the feature', 'feature/K-1-add-the-feature', 'main', $state, $pushed, 1, 1) RETURNING id`)
      .get({ t, state: partState[st], pushed: built ? "abc" : null }) as { id: number }
  ).id;
  storeTalk(s.db, { task: t, part, now: 1 }, { quote: "The flag stays on.", ask: null }, "Turn the flag off.", {
    pr: 1,
    thread: 101,
    replyTo: 101,
    at: "PR 1",
  });
  const change = (s.db.query("SELECT id FROM task_question WHERE task = $t AND cause = 'plan'").get({ t }) as { id: number }).id;
  // The step row of the reason. The state running gets its driver from enter().
  const row = (kind: "check" | "implement" | "fix", state: "ok" | "failed") =>
    insertStep(s.db, { task: t, part, kind, item: kind === "check" ? "checks" : kind === "fix" ? "repair" : "build", state });
  const red = st === "red" || st === "ready_red";
  const step = red
    ? row("check", "failed")
    : st === "usage" || st === "usage_armed"
      ? row("implement", "failed")
      : st === "question" || st === "allow" || st === "repo"
        ? row("implement", "ok")
        : st === "command"
          ? row("fix", "ok")
          : 1;
  let question = 1;
  if (st === "question")
    question = (
      s.db
        .query(`INSERT INTO task_question (task, source, round, ord, text, why, kind, options_json, step, asked_at)
          VALUES ($t, 'loop', 1, 0, 'Which flag name?', 'Callers use it.', 'text', '[]', $step, 1) RETURNING id`)
        .get({ t, step }) as { id: number }
    ).id;
  if (st === "allow")
    patchStep(s.db, step, {
      allowAsk: { requests: [{ pattern: "make build", command: "make build", reason: "The step runs make build." }], decisions: [] },
    });
  if (st === "repo") patchStep(s.db, step, { repoAsk: { repo: "PROJ/lib", why: "The client lives there.", state: "open" } });
  if (st === "command") {
    // The repair row of a red gate, with one open change of the approved test command.
    const check = row("check", "failed");
    const before: TaskBlocked = {
      kind: "red",
      cause: "checks",
      step: check,
      text: "Needs you: the checks of part 1 stay red after 3 tries.",
    };
    const test = repoSettings(s.db, "PROJ", "repo").commands.find((c) => c.kind === "test") as TaskCommand;
    patchStep(s.db, step, {
      repair: { from: "red/checks", step: check, before },
      proposals: [
        {
          ...test,
          argv: [process.execPath, "-e", "0"],
          why: "The test command needs no mode file.",
          old: { argv: test.argv, timeoutSec: test.timeoutSec },
          decision: "open",
        },
      ],
    });
  }
  const usage = (armed: boolean): TaskBlocked => ({
    kind: "usage",
    step,
    text: "Needs you: your usage limit is reached.",
    resumeAt: Date.now() + 3_600_000,
    armed,
  });
  const reason: TaskBlocked | null = red
    ? { kind: "red", cause: "checks", step, text: "Needs you: the checks of part 1 stay red after 3 tries." }
    : st === "question"
      ? { kind: "question", cause: "claude", step, text: "Needs you: Claude asks: Which flag name?" }
      : st === "allow"
        ? { kind: "allow", step, text: "Needs you: Claude asks to allow a command." }
        : st === "command"
          ? { kind: "command", step, text: "Needs you: Claude proposes a command change." }
          : st === "repo"
            ? { kind: "repo", step, text: repoAskText("PROJ/lib") }
            : st === "usage" || st === "usage_armed"
              ? usage(st === "usage_armed")
              : null;
  if (st === "held") {
    const held: TaskBlocked = { kind: "held", step: null, part, text: "Part 1 is on hold. Its work is kept." };
    s.db.query("UPDATE task_part SET blocked_json = $b WHERE id = $id").run({ id: part, b: JSON.stringify(held) });
  }
  const state: Record<State, string> = {
    interview: "interview",
    spec_draft: "spec_draft",
    building: "implementing",
    running: "implementing",
    red: "implementing",
    held: "implementing",
    question: "implementing",
    allow: "implementing",
    command: "implementing",
    repo: "implementing",
    usage: "implementing",
    usage_armed: "implementing",
    ready: "ready",
    ready_red: "ready",
    stopped_impl: "stopped",
    stopped_ready: "stopped",
    done: "done",
    closed: "done",
  };
  const from = st === "stopped_impl" ? "implementing" : st === "stopped_ready" ? "ready" : null;
  const closed = st === "closed";
  // task-commands.md section 3.1: a task with an approved plan has its own copy of the defaults, as after migration 070.
  const list = st === "interview" || st === "spec_draft" ? null : JSON.stringify(repoSettings(s.db, "PROJ", "repo").commands);
  s.db
    .query(
      `UPDATE task SET state = $state, stopped_from = $from, blocked_json = $b, closed_at = $at, closed_from = $closed,
        settings_json = '{}', commands_json = $list, version = version + 1 WHERE id = $t`,
    )
    .run({
      t,
      state: state[st],
      from,
      b: reason && JSON.stringify(reason),
      at: closed ? 1 : null,
      closed: closed ? "ready" : null,
      list,
    });
  return { part, step, question, item, ask, change };
}

const fill = (pattern: string, ids: Ids) =>
  pattern
    .replace(":part", String(ids.part))
    .replace(":step", String(ids.step))
    .replace(":taskRepo", "1")
    .replace(":taskPr", "1")
    .replace(":key", "K-1")
    .replace(":att", "1")
    .replace(":item", String(ids.item))
    .replace(":run", "999999")
    .replace("plan-changes/:ask", `plan-changes/${ids.change}`)
    .replace(":ask", String(ids.ask));

function bodyOf(s: S, r: Route, ids: Ids, version: number) {
  if (!r.body) return undefined;
  // part-session.md section 2.19: the plan of a small task is its card.
  const plan = (JSON.parse(s.t().docs_json ?? "{}") as { card?: string }).card ?? "";
  const body = JSON.parse(
    JSON.stringify(r.body)
      .replaceAll('":part"', String(ids.part))
      .replaceAll('":step"', String(ids.step))
      .replaceAll('":question"', String(ids.question))
      .replaceAll('":plan"', JSON.stringify(plan)),
  ) as Record<string, unknown>;
  return r.versioned === false ? body : { ...body, version };
}

describe("route grid (part-session.md section 9.7)", () => {
  test("the grid lists every mutating task route of the app, and the removed routes answer 404", async () => {
    const { s, app, send } = await grid();
    const mutating = new Set(
      app.routes
        .filter((r) => ["POST", "PUT", "DELETE"].includes(r.method) && r.path.startsWith("/api/tasks/:id/"))
        .map((r) => `${r.method} ${r.path.slice("/api/tasks/:id/".length)}`),
    );
    expect([...mutating].sort()).toEqual([...new Set(ROUTES.map((r) => `${r.method} ${r.pattern}`))].sort());
    // ps5-plan.md section 5, PS5-S2 (AC-B382): Hold replaced Pause, the option leave replaced Dismiss, and the option setup replaced
    // the setup route.
    const ids = seed(s, "building");
    for (const path of ["pause", "dismiss", `parts/${ids.part}/setup`, `parts/${ids.part}/wait-merge`])
      expect([path, (await send("POST", `/api/tasks/${s.task}/${path}`, { version: s.t().version })).status]).toEqual([path, 404]);
  }, 120_000);

  test("validators: a bad body gives 400, an unknown task 404, and a stale version 409 with the task; none writes or starts a driver", async () => {
    const { s, send, working } = await grid();
    const problems: string[] = [];
    for (const r of ROUTES) {
      const ids = seed(s, "building");
      const at = { version: s.t().version, steps: s.steps().length };
      const path = (task: number) => `/api/tasks/${task}/${fill(r.pattern, ids)}`;
      const body = bodyOf(s, r, ids, at.version);
      if (r.body) {
        const bad = await send(r.method, path(s.task), r.versioned === false ? {} : { ...body, version: "one" });
        if (bad.status !== 400 || !SENTENCE.test(bad.body.error ?? "")) problems.push(`${r.name}: bad body ${bad.status}`);
      }
      const unknown = await send(r.method, path(s.task + 999), body);
      if (unknown.status !== 404 || !SENTENCE.test(unknown.body.error ?? "")) problems.push(`${r.name}: unknown task ${unknown.status}`);
      if (r.versioned !== false) {
        const stale = await send(r.method, path(s.task), { ...body, version: at.version - 1 });
        if (stale.status !== 409 || stale.body.error !== TASK_CHANGED || stale.body.task?.id !== s.task)
          problems.push(`${r.name}: stale version ${stale.status} ${stale.body.error}`);
      }
      if (s.t().version !== at.version || s.steps().length !== at.steps || (await working())) problems.push(`${r.name}: wrote or started`);
    }
    expect(problems).toEqual([]);
  }, 120_000);

  for (const st of STATES)
    test(
      `state ${st}: each mutating route answers its status with a sentence; a 409 writes nothing and starts no driver`,
      async () => {
        const { s, send, working, quiet, enter } = await grid();
        const problems: string[] = [];
        let ids: Ids | null = null;
        for (const r of ROUTES) {
          ids ??= await enter(st);
          const before = { version: s.t().version, steps: s.steps().length, calls: s.runCalls().length };
          const a = await send(r.method, `/api/tasks/${s.task}/${fill(r.pattern, ids)}`, bodyOf(s, r, ids, before.version));
          const want = NOT_409[st][r.name] ?? 409;
          if (a.status !== want) problems.push(`${r.name}: ${a.status} ${a.body.error ?? ""}, want ${want}`);
          if (a.status >= 400 && !SENTENCE.test(a.body.error ?? "")) problems.push(`${r.name}: no sentence`);
          if (a.status === 409) {
            const after = { version: s.t().version, steps: s.steps().length, calls: s.runCalls().length };
            if (JSON.stringify(after) !== JSON.stringify(before)) problems.push(`${r.name}: 409 wrote ${JSON.stringify(after)}`);
            // In running, the driver of the state works before the cell and goes on after it.
            if (st !== "running" && (await working())) problems.push(`${r.name}: 409 started a driver`);
          }
          // A refusal left the state as it was, so the driver of running goes on into the next cell.
          if (st !== "running" || a.status < 400) {
            await quiet();
            ids = null;
          }
        }
        await quiet();
        expect(problems).toEqual([]);
      },
      GRID_MS,
    );
});

// part-session.md section 9.3.1: RESUME with stoppedFrom ready goes back to ready. The Task view offers Continue on the stopped row
// (model.ts taskView). loop.resume takes it, so the gap 18 check runs too.
describe("Continue of a task that stopped in ready", () => {
  const partRow = (s: S, id: number) =>
    s.db.query("SELECT state, blocked_json, pushed, head FROM task_part WHERE id = $id").get({ id }) as Record<string, unknown>;

  test("the task goes back to ready with its part as it was, and no driver or run starts", async () => {
    const { s, send, working } = await grid();
    const ids = seed(s, "stopped_ready");
    const before = { part: partRow(s, ids.part), steps: s.steps().length, calls: s.runCalls().length };
    const r = await send("POST", `/api/tasks/${s.task}/resume`, { version: s.t().version });
    expect([r.status, r.body.state, r.body.stoppedFrom, r.body.blocked, r.body.working]).toEqual([200, "ready", null, null, false]);
    expect([partRow(s, ids.part), s.steps().length, s.runCalls().length, await working()]).toEqual([
      before.part,
      before.steps,
      before.calls,
      false,
    ]);
  }, 120_000);

  test("gap 18: a part that merged while the task stopped makes Continue end in done", async () => {
    const { s, send } = await grid();
    const ids = seed(s, "stopped_ready");
    s.db.query("UPDATE task_part SET state = 'merged' WHERE id = $id").run({ id: ids.part });
    const r = await send("POST", `/api/tasks/${s.task}/resume`, { version: s.t().version });
    expect([r.status, r.body.state]).toEqual([200, "done"]);
  }, 120_000);
});

describe("the folders of a part (spec.md section 6.12)", () => {
  test("the task lists the folder on disk, and Open takes IDs only: a foreign part or repository gives 404, a missing folder 409", async () => {
    const opened: string[] = [];
    let opens = true;
    const { s, send } = await grid(async (path) => {
      opened.push(path);
      return opens;
    });
    const ids = seed(s, "ready");
    const folders = async () => (await send("GET", `/api/tasks/${s.task}`)).body.parts[0]?.folders;
    const open = (part: number, repo: number | string) =>
      send("POST", `/api/tasks/${s.task}/parts/${part}/folders/${repo}/open`, { path: s.root });
    expect(await folders()).toEqual([]);
    const branch = "feature/K-1-add-the-feature";
    const wt = await openWorktree({
      dataDir: s.dataDir,
      db: s.db,
      project: "PROJ",
      repo: "repo",
      task: s.task,
      ord: 1,
      branch,
      base: s.base,
    });
    const [row] = (await folders()) ?? [];
    expect(row).toEqual({ taskRepo: expect.any(Number), project: "PROJ", repo: "repo", branch, access: "edit", path: wt.repo });
    const main = row?.taskRepo ?? -1;
    expect((await open(ids.part, main)).status).toBe(204);
    expect(opened).toEqual([wt.repo]);
    // The line before a push and before the end of the task. The seeded part has no commit yet, as in its first build.
    const left = async (part: number) => {
      const r = await send("GET", `/api/tasks/${s.task}/parts/${part}/uncommitted`);
      return [r.status, r.body as unknown];
    };
    expect(await left(ids.part)).toEqual([200, { repos: [] }]);
    writeFileSync(join(wt.repo, "left.txt"), "x\n");
    expect(await left(ids.part)).toEqual([200, { repos: ["PROJ/repo"] }]);

    // The part and the repository of another task.
    const other = s.addTask("K-2", "Other task");
    const foreign = s.db
      .query(`INSERT INTO task_repo (task, role, project, repo, depth, access, created_at)
        VALUES ($t, 'added', 'PROJ', 'other', 0, 'edit', 1) RETURNING id`)
      .get({ t: other }) as { id: number };
    const part = s.db
      .query(`INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
        VALUES ($t, 1, 'single', 'Other', 'feature/K-2', 'main', 'implementing', 1, 1) RETURNING id`)
      .get({ t: other }) as { id: number };
    expect([(await open(ids.part, foreign.id)).status, (await open(part.id, main)).status]).toEqual([404, 404]);
    expect((await left(part.id))[0]).toBe(404);
    expect((await open(ids.part, "..%2F..")).status).toBe(400);
    expect(opened).toHaveLength(1);

    opens = false;
    const failed = await open(ids.part, main);
    expect([failed.status, failed.body.error]).toEqual([501, "No file manager opened the folder. Copy the path."]);
    rmSync(wt.repo, { recursive: true, force: true });
    expect(await folders()).toEqual([]);
    expect((await open(ids.part, main)).status).toBe(409);
    expect(await left(ids.part)).toEqual([200, { repos: [] }]);
    s.db.query("UPDATE task_part SET head = $head WHERE id = $id").run({ id: ids.part, head: s.base });
    expect((await left(ids.part))[0]).toBe(409);
    expect(opened).toHaveLength(2);
  }, 120_000);
});

test("the old copies of a task: the size, and a delete on the version that the page shows; the next reset saves the work again", async () => {
  const { s, send } = await grid();
  seed(s, "ready");
  const path = `/api/tasks/${s.task}`;
  const task = async () => (await send("GET", path)).body;
  const copies = async () => (await send("GET", `${path}/copies`)).body as unknown;
  const dir = copiesDir(s.dataDir, s.db, s.task);
  expect([(await task()).copies, await copies()]).toEqual([undefined, { path: dir, files: 0, bytes: 0 }]);
  const wt = await openWorktree({
    dataDir: s.dataDir,
    db: s.db,
    project: "PROJ",
    repo: "repo",
    task: s.task,
    ord: 1,
    branch: "feature/K-1-add-the-feature",
    base: s.base,
  });
  writeFileSync(join(wt.repo, "mine.txt"), "mine\n");
  const patch = await savePatch(wt, join(dir, "1.patch"), ["mine.txt"]);
  mkdirSync(join(dir, "1.files", "sub"), { recursive: true });
  writeFileSync(join(dir, "1.files", "sub", "a.bin"), "12345");
  expect([(await task()).copies, await copies()]).toEqual([true, { path: dir, files: 2, bytes: 5 + statSync(patch as string).size }]);

  const { version } = await task();
  expect((await send("DELETE", `${path}/copies`, { version: version + 1 })).body.error).toBe(TASK_CHANGED);
  expect(existsSync(patch as string)).toBe(true);
  expect((await send("DELETE", `${path}/copies`, { version })).status).toBe(200);
  expect([existsSync(dir), (await task()).copies, existsSync(join(wt.repo, "mine.txt"))]).toEqual([false, undefined, true]);
  await resetWorktree(wt, s.base);
  expect(readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8").includes("+mine"))).toEqual([true]);
}, 120_000);
