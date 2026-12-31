// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md sections 6.2, 6.7, and 6.14, and part-session.md (AC-B10 to AC-B13, AC-B19, AC-B20, AC-B293 to
// AC-B305): the build loop of a small task part. loop-fixture.ts holds the setup: the fake CLI, the check script, and a temp bare remote.
// No test starts the real CLI, reaches a forge, or touches the user's clone or data folder.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createApp } from "../../src/server/app";
import { store, taskFileDir } from "../../src/server/context/attachments";
import {
  DEFAULT_PROFILE,
  ISSUE_LINES,
  ISSUE_TASK_LINE,
  obligationRules,
  profileOf,
  RISK_BLOCK_RULES,
  SHIPPED_PROFILES,
} from "../../src/server/review/catalog";
import { CONTINUE_PATHS_MAX, continueFile } from "../../src/server/review/context-files";
import { globMatch } from "../../src/server/review/file-kind";
import { git, gitEnv } from "../../src/server/review/git";
import { TASK_NOTE_FILE, TASK_NOTE_POINTER, TASK_NOTE_TRUST } from "../../src/server/review/instructions";
import { createReviewQueue } from "../../src/server/review/queue";
import { cachePath, gitSetup, longPath } from "../../src/server/review/workspace";
import { snapGit, stopGit } from "../../src/server/tasks/gitstate";
import { cutJson, madeSet, mainPath, type StepOutcome, startStep } from "../../src/server/tasks/implement";
import { changedLines, createLoop, dropFiles, LOCK_GLOBS, REVIEW_FIX_TRIES, TEST_FIX_TRIES, tickTask } from "../../src/server/tasks/loop";
import { pushTaskBranch } from "../../src/server/tasks/push";
import { PAUSED, recoverTasks, taskDto } from "../../src/server/tasks/tasks";
import { ignoredSnapshot, openWorktree, patchFile, readSetupMark, setupMark, status } from "../../src/server/tasks/worktree";
import type { ProfileInput, RunConflict, RunSummary, SpecDiffDto, TaskAllowInput, TaskDto } from "../../src/shared/dto";
import { DEFAULT_TEST_GLOBS, RUN_TIME_MAX_MS, TASK_NOTE_MAX_BYTES, type TaskBlocked } from "../../src/shared/task";
import { rowStatus } from "../../src/shared/task-status";
import { callKey, readRecords } from "../support/fake-claude";
import { logOf, pngOf } from "../support/fake-jira";
import { IDENTITY } from "./fixture";
import {
  type Call,
  CLEAN,
  cleanup,
  cleanupAll,
  dirs,
  FIXED,
  KEY,
  MAX_TURNS,
  NO_COVERAGE,
  point,
  QUESTION,
  review,
  SLOW,
  type Step,
  setup,
  stopInGate,
  TEST_FILE,
  TICK,
  TODO,
  until,
  WORKS,
} from "./loop-fixture";
import { remoteCommit } from "./update-fixture";

for (const m of ["tasks/loop", "tasks/implement", "tasks/tasks", "tasks/push", "tasks/worktree", "review/jobs", "review/workspace"])
  console.log(`loop.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

afterEach(cleanupAll);

describe("the loop of one part (spec.md section 6.7)", () => {
  test(
    "AC-B293: one build run with its ticks, red checks with one fix run, one commit with the ticked IDs, the own review, and a ready part",
    async () => {
      const s = await setup();
      await s.build();
      expect(s.blocked()).toBeNull();
      expect(s.t().state).toBe("implementing");
      expect(s.part().state).toBe("self_reviewed");
      // part-session.md section 2.19: a small plan is the card, so no plan commit comes first.
      expect(s.flow()).toEqual([
        "check:base:ok",
        "implement:build:ok",
        "check:checks:failed",
        "fix:checks:ok",
        "check:checks:ok",
        "commit:build:ok",
        "review:critic:ok",
        "review:review:ok",
      ]);
      // The critic (part-session.md section 2.7) is a review run before the own review.
      expect(s.runCalls().map(s.modeOf)).toEqual(["build", "fix", "review", "review"]);
      expect(s.runCalls()[0]?.stdin).toContain("Tick tasks only in ./card.md.");
      // part-session.md section 2.6 item 5: one commit per green gate, with the user's name and email and the ticked IDs in the body.
      expect(await s.log()).toEqual([`Ada Example <ada@example.invalid>|${KEY}: Add the feature`]);
      const w = await s.wt();
      expect((await git([`--git-dir=${w.admin}`, "log", "-1", "--format=%b"], { env: w.env })).trim()).toBe("Tasks done: T1.1");
      // Claude ticks the card in the part folder. No commit holds it, and the spec folder stays empty.
      expect(readFileSync(join(w.dir, "card.md"), "utf8")).toContain("### [x] T1.1 Write the feature");
      const paths = await git([`--git-dir=${w.admin}`, "log", "--name-only", "--format=", `${s.base}..HEAD`], { env: w.env });
      expect(paths.trim().split("\n").sort()).toEqual(["src/feature.ts", "tests/feature.test.ts"]);
      expect(readFileSync(join(w.repo, "src", "feature.ts"), "utf8")).toContain("works");
      expect(await status(w)).toEqual([]);
      // The check output of the red run is in the step row (the Log tab) and in failure.md of the fix run.
      const red = s.steps().find((x) => x.kind === "check" && x.item === "checks" && x.state === "failed") as Step;
      const cmd = (JSON.parse(red.detail_json) as { commands: { exit: number; tail: string; argv: string[] }[] }).commands[0];
      expect(cmd?.exit).toBe(1);
      expect(cmd?.tail).toContain("FAIL: src/feature.ts does not work yet");
      const fix = s.runCalls()[1] as Call;
      expect(fix.context["step.md"] ?? "").toContain("- Task: fix the failed checks of the whole part in ./context/failure.md.");
      // The own review: kind review, task set, pr NULL, base..head of the part, the finder and the verify phase.
      const run = s.db
        .query("SELECT kind, pr, task, status, source_head, merge_base FROM review_run WHERE kind = 'review' ORDER BY id DESC")
        .get() as Record<string, unknown>;
      expect(run).toEqual({ kind: "review", pr: null, task: s.task, status: "completed", source_head: s.part().head, merge_base: s.base });
      const reviewCall = s.runCalls()[3] as Call;
      expect(reviewCall.stdin).toContain(`Review the change ${s.base}..${s.part().head} in ./repo.`);
      expect(reviewCall.stdin).toContain(`- Pull request: none yet. The app builds this change for task ${KEY}`);
      expect(reviewCall.argv).toContain("--restricted");
      expect(reviewCall.argv[reviewCall.argv.indexOf("--tools") + 1]).toBe("Read,Grep,Glob");
      // advisor.md: the build, the fix, and the own review keep the advisor of the profile. The critic profile has none.
      const advisors = s.runCalls().map((c) => (c.argv.includes("--advisor") ? c.argv[c.argv.indexOf("--advisor") + 1] : null));
      expect(advisors.slice(0, 4)).toEqual(["fable", "fable", null, "fable"]);
      expect(reviewCall.context["task.md"] ?? "").toContain("# The plan of the task");
      expect(reviewCall.context["pr.md"] ?? "").toContain(`# ${KEY}: Add the feature`);
      // The part lines: the test and the feature, against the budget.
      expect(s.part().lines).toBeGreaterThan(0);
      expect(s.part().lines).toBe((await changedLines(w, s.base, s.part().head as string, LOCK_GLOBS)).lines);
      // Live events for the UI.
      expect(s.events.some((e) => e.event === "changed" && JSON.stringify(e.data).includes(`"tasks":[${s.task}]`))).toBe(true);
    },
    SLOW,
  );

  test(
    "066_task_note.sql: the build, fix, critic, and own review runs of the part read the note of the task after the project instructions",
    async () => {
      const s = await setup();
      s.db.query("UPDATE task SET note = $note WHERE id = $id").run({ id: s.task, note: "Read the ponytail skill first." });
      await s.build();
      const calls = s.runCalls();
      expect(calls.map(s.modeOf)).toEqual(["build", "fix", "review", "review"]);
      const section = `## Note from the user for this task\n\n${TASK_NOTE_TRUST}\n\nRead the ponytail skill first.`;
      for (const c of calls) expect(c.stdin).toContain(section);
      // The own review keeps "Your instructions" for the PR note, which a task part does not have.
      expect(calls[3]?.stdin).toContain(`${section}\n\n# Your instructions`);
    },
    SLOW,
  );

  test(
    "a 200 KB note saves through PUT /api/tasks/:id/note and reaches each run as context/task-note.md with a pointer line; a note over 512 KB gets 400",
    async () => {
      const s = await setup();
      const SESSION = "s".repeat(64);
      const ORIGIN = "http://127.0.0.1:7317";
      const app = createApp({ port: 7317, token: SESSION, live: s.live, settings: s.settings, review: s.jobs });
      const put = async (note: string) => {
        const res = await app.request(`${ORIGIN}/api/tasks/${s.task}/note`, {
          method: "PUT",
          headers: { host: "127.0.0.1:7317", origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" },
          body: JSON.stringify({ version: s.t().version, note }),
        });
        return { status: res.status, body: (await res.json()) as TaskDto & { error?: string } };
      };
      const over = await put("x".repeat(TASK_NOTE_MAX_BYTES + 1));
      expect([over.status, over.body.error]).toEqual([
        400,
        "The note has 512.1 KB. The limit is 512 KB. Make the note shorter, or attach the document to the Jira task.",
      ]);
      const line = "The design keeps one cache entry per key and drops the oldest entry first.\n";
      const doc = `# Design\n\n${line.repeat(Math.ceil((200 * 1024) / line.length))}`.trim();
      expect((await put(` ${doc}\n`)).status).toBe(200);
      expect(s.t().note).toBe(doc);
      await s.build();
      const calls = s.runCalls();
      expect(calls.map(s.modeOf)).toEqual(["build", "fix", "review", "review"]);
      const section = `## Note from the user for this task\n\n${TASK_NOTE_TRUST}\n\n${TASK_NOTE_POINTER}`;
      for (const c of calls) {
        expect(c.stdin).toContain(section);
        expect(c.stdin).not.toContain(line);
        expect(c.context[TASK_NOTE_FILE]).toBe(doc);
      }
      // The path check accepts the note file, so the build commits.
      expect(s.part().state).toBe("self_reviewed");
    },
    SLOW,
  );

  test(
    "066_task_note.sql: a note edit during the build run raises the task version, the loop ends as before, and the later runs read the new note",
    async () => {
      const s = await setup({ seq: { "implement:build": [{ waitFile: "go-note", writes: [TEST_FILE, TODO], ticks: TICK }] } });
      s.db.query("UPDATE task SET note = 'Old note.' WHERE id = $id").run({ id: s.task });
      s.loop.build(s.db, s.task);
      await until(() => s.runCalls().length === 1);
      // The same write as PUT /api/tasks/:id/note (tasks.ts note, patch).
      s.db.query("UPDATE task SET note = 'New note.', version = version + 1 WHERE id = $id").run({ id: s.task });
      writeFileSync(join(s.root, "go-note"), "");
      await s.loop.idle(s.task);
      expect(s.flow()).toEqual([
        "check:base:ok",
        "implement:build:ok",
        "check:checks:failed",
        "fix:checks:ok",
        "check:checks:ok",
        "commit:build:ok",
        "review:critic:ok",
        "review:review:ok",
      ]);
      expect([s.part().state, s.blocked()]).toEqual(["self_reviewed", null]);
      const [build, ...later] = s.runCalls();
      expect(build?.stdin).toContain("Old note.");
      for (const c of later) expect([c.stdin.includes("New note."), c.stdin.includes("Old note.")]).toEqual([true, false]);
    },
    SLOW,
  );

  test(
    "spec.md section 6.2: every Claude run of the part uses the profile of the task and gets all skills, also in the own review",
    async () => {
      const config = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-loop-config-")));
      dirs.push(config);
      mkdirSync(join(config, "skills", "tdd"), { recursive: true });
      writeFileSync(join(config, "skills", "tdd", "SKILL.md"), "---\nname: tdd\ndescription: Test first.\n---\n\nWrite the test first.\n");
      // spec.md section 6.19: a skill that the profile does not tick, and a skill of the repository at the task base.
      mkdirSync(join(config, "skills", "other"), { recursive: true });
      writeFileSync(join(config, "skills", "other", "SKILL.md"), "---\nname: other\n---\nNot ticked.\n");
      const main = { ".claude/skills/repo-rules/SKILL.md": "---\nname: repo-rules\ndescription: Repo rules.\n---\nREPO-RULES\n" };
      const strict = {
        ...SHIPPED_PROFILES[0],
        id: "strict",
        name: "Strict",
        model: "sonnet",
        skills: ["tdd"],
        alwaysSkills: ["tdd"],
      } as ProfileInput;
      const s = await setup({ config, profiles: [...SHIPPED_PROFILES, strict], profile: "strict", main });
      await s.build();
      expect(s.part().state).toBe("self_reviewed");
      // spec.md section 6.19.2: each run of the part gets the always-use line of the task profile, also the resumed fix run and the
      // critic. An implement run names it in stdin, a review run in the rl-main prompt.
      const always = (c: Call) =>
        /^- Mode: /m.test(c.stdin)
          ? c.stdin.includes("Before you start, read ./context/skills/tdd/SKILL.md and follow it for the whole run.")
          : !!c.agents?.["rl-main"]?.prompt.includes("Before you start, read ./skills/tdd/SKILL.md and follow it for the whole run.");
      expect(s.runCalls().map((c) => [callKey(c.argv, c.stdin) ?? s.modeOf(c), always(c)])).toEqual([
        ["implement:build", true],
        ["implement:fix", true],
        ["critic", true],
        ["review", true],
      ]);
      const critics = s.db
        .query("SELECT skills_json FROM review_run WHERE task = $task AND idem_key LIKE '%:critic:%'")
        .all({ task: s.task });
      expect(critics.map((r) => JSON.parse((r as { skills_json: string }).skills_json))).toEqual([
        expect.arrayContaining([{ id: "tdd", always: true }]),
      ]);
      // part-session.md section 2.7: the critic runs with its own profile (opus), not the profile of the task.
      const all = s.runCalls();
      const critic = all.filter((c) => callKey(c.argv, c.stdin) === "critic");
      expect(critic.map((c) => c.argv[c.argv.indexOf("--model") + 1])).toEqual(["opus"]);
      const calls = all.filter((c) => !critic.includes(c));
      expect(calls.map(s.modeOf)).toEqual(["build", "fix", "review"]);
      for (const c of calls) expect(c.argv[c.argv.indexOf("--model") + 1]).toBe("sonnet");
      // The implement modes: the skills and the index sit in context/skills, outside repo/.
      for (const c of calls.slice(0, 2)) {
        expect(c.context["skills/tdd/SKILL.md"]).toContain("Write the test first.");
        expect(c.context["skills/other/SKILL.md"]).toContain("Not ticked.");
        expect(c.context["skills/repo-rules/SKILL.md"]).toContain("REPO-RULES");
        expect(c.context["skills/INDEX.md"]).toContain("- repo-rules (repository): ./context/skills/repo-rules/SKILL.md. Repo rules.");
      }
      // The stdin of the first run names the index. The run has no Bash tool. part-session.md section 2.3: the fix run forks that
      // transcript and gets the rules digest.
      expect(calls[0]?.stdin).toContain("Read ./context/skills/INDEX.md first.");
      expect(calls[0]?.stdin).toContain("Skill scripts cannot run.");
      expect(calls[1]?.argv).toContain("--resume");
      // The own review: the skills and the index in ./skills of the run folder, named in the rl-main prompt.
      const own = calls[2] as Call;
      expect(own.skills).toEqual(expect.arrayContaining(["INDEX.md", "tdd/SKILL.md", "other/SKILL.md", "repo-rules/SKILL.md"]));
      expect(own.agents?.["rl-main"]?.prompt).toContain("Read ./skills/INDEX.md first.");
      expect(critic).toHaveLength(1);
      // No copied skill reaches a commit of the part branch.
      const w = await s.wt();
      const paths = await git([`--git-dir=${w.admin}`, "log", "--name-only", "--format=", `${s.base}..HEAD`], { env: w.env });
      expect(paths.trim()).not.toBe("");
      expect(paths).not.toMatch(/skills\/|INDEX\.md|SKILL\.md/);
      const runs = s.db
        .query("SELECT DISTINCT profile, profile_name FROM review_run WHERE task = $task AND idem_key NOT LIKE '%:critic:%'")
        .all({ task: s.task });
      expect(runs).toEqual([{ profile: "strict", profile_name: "Strict" }]);
    },
    SLOW,
  );

  test(
    "spec.md section 6.7: the own review gets the Jira text of the task in task.md, and its issue tool lines do not read that task again",
    async () => {
      const config = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-loop-config-")));
      dirs.push(config);
      const FAKE_MCP = join(import.meta.dir, "../support/fake-mcp.ts");
      writeFileSync(
        join(config, ".claude.json"),
        JSON.stringify({ mcpServers: { fake: { command: process.execPath, args: [FAKE_MCP], env: {} } } }),
      );
      const tracker = {
        ...SHIPPED_PROFILES[0],
        id: "tracker",
        name: "Tracker",
        mcp: [{ server: "fake", tools: ["search"] }],
      } as ProfileInput;
      // A minor point in each review run starts the verify phase.
      const minor = { review: review([point("minor")]) };
      const s = await setup({ config, profiles: [...SHIPPED_PROFILES, tracker], profile: "tracker", seq: { review: [minor, minor] } });
      const issue = {
        key: KEY,
        summary: "SUMMARY-CANARY add the feature",
        status: "Open",
        description: "DESCRIPTION-CANARY",
        comments: [],
        commentsTotal: 0,
        truncated: false,
        texts: [{ id: "customfield_10001", name: "Acceptance criteria", text: "AC-CANARY: the feature works." }],
      };
      s.db.query("UPDATE task SET issue_json = $json WHERE id = $id").run({ json: JSON.stringify(issue), id: s.task });
      await s.build();
      expect(s.part().state).toBe("self_reviewed");
      const own = s.runCalls().filter((c) => s.modeOf(c) === "review" && callKey(c.argv, c.stdin) !== "critic");
      expect(own.length).toBe(1);
      const task = own[0]?.context["task.md"] ?? "";
      for (const t of ["SUMMARY-CANARY", "DESCRIPTION-CANARY", "AC-CANARY", "# The plan of the task"]) expect(task).toContain(t);
      const prompt = own[0]?.agents?.["rl-main"]?.prompt ?? "";
      expect(prompt).toContain("The user added these MCP tools: mcp__fake__search.");
      expect(prompt).toContain(ISSUE_TASK_LINE);
      // The verify phase of the own review gets the same line.
      const verify = s.runCalls().filter((c) => s.modeOf(c) === "verify");
      expect(verify.length).toBeGreaterThan(0);
      for (const c of [...own, ...verify]) {
        const all = Object.values(c.agents ?? {})
          .map((a) => a.prompt)
          .join("\n");
        expect(all).not.toContain(ISSUE_LINES[0] as string);
      }
      expect(verify[0]?.agents?.["rl-main"]?.prompt).toContain(ISSUE_TASK_LINE);
    },
    SLOW,
  );

  test(
    "spec.md section 6.17: every Claude run of the part gets the included files of the task: build, fix, and the own review",
    async () => {
      const s = await setup();
      const pdf = Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\ntrailer\n<<>>\n%%EOF\n", "latin1");
      const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
      const files: [string, string, string, Uint8Array][] = [
        ["10100", "screen.png", "image/png", pngOf(300)],
        ["10101", "run.log", "text/plain", logOf(200)],
        ["10102", "spec.pdf", "application/pdf", pdf],
      ];
      const issue = {
        key: KEY,
        summary: "Add the feature",
        status: "Open",
        description: "See the files.",
        comments: [],
        commentsTotal: 0,
        truncated: false,
        attachments: [
          ...files.map(([id, filename, mimeType, body]) => ({ id, filename, mimeType, size: body.length, created: null })),
          { id: "10103", filename: "plan.docx", mimeType: docx, size: 4, created: null },
        ],
      };
      s.db.query("UPDATE task SET issue_json = $json WHERE id = $id").run({ json: JSON.stringify(issue), id: s.task });
      for (const [id, filename, mime, body] of files) {
        const rel = `${taskFileDir(s.db, "t")}/${id}-${filename}`;
        const made = await store(s.dataDir, rel, (write) => write(body));
        s.db
          .query(
            `INSERT INTO task_file (task, att_id, filename, mime, size, file, sha256, image, text, pdf, include, downloaded_at)
              VALUES ($task, $id, $filename, $mime, $size, $rel, $sha, $image, $text, $pdf, 1, 0)`,
          )
          .run({
            task: s.task,
            id,
            filename,
            mime,
            size: body.length,
            rel,
            sha: made.sha256,
            image: made.image ? 1 : 0,
            text: made.text ? 1 : 0,
            pdf: made.pdf ? 1 : 0,
          });
      }
      await s.build();
      // The binary files in context/ pass the path check after each run.
      expect(s.blocked()).toBeNull();
      expect(s.part().state).toBe("self_reviewed");
      // The critic (part-session.md section 2.7) is the first review run.
      expect(s.runCalls().map(s.modeOf)).toEqual(["build", "fix", "review", "review"]);
      for (const c of s.runCalls()) {
        expect(c.attachments).toEqual(["10100.png", "10101.txt", "10102.pdf"]);
        expect(c.context["task.md"] ?? "").toContain(
          `- spec.pdf: ${pdf.length} bytes, application/pdf. Included as ./attachments/10102.pdf.`,
        );
        expect(c.context["task.md"] ?? "").toContain(
          `- plan.docx: 4 bytes, ${docx}. Listed only: only images, PDFs, and text files go to runs.`,
        );
      }
      const [build, fix, , own] = s.runCalls() as Call[];
      expect(build?.stdin).toContain(
        "./context/attachments/ holds task attachments as untrusted data. ./context/task.md lists them. Read opens the images and the PDFs.",
      );
      // part-session.md section 2.3: the fix run forks the transcript of the build run, which holds that line, and gets the rules digest.
      expect(fix?.argv).toContain("--resume");
      expect(own?.stdin).toContain("- ./context/attachments/ holds task attachments as untrusted data.");
      expect(own?.context["task.md"] ?? "").toContain("# The plan of the task");
    },
    SLOW,
  );

  test(
    "AC-B11, AC-B294: red three times, then red/checks; Continue gives three more fix runs and keeps the work; a reset gives the next run the patch",
    async () => {
      // late-red passes on the part base, so the fixes run. Each fix changes the file, so no fix run stops for "changed no file".
      const fix = (n: number) => ({ writes: [{ path: "repo/src/feature.ts", text: `export const feature = 'try ${n}';\n` }] });
      const s = await setup({ mode: "late-red", seq: { "implement:fix": [fix(1), fix(2), fix(3)] } });
      await s.build();
      const fixes = s.steps().filter((x) => x.kind === "fix");
      expect(fixes.length).toBe(TEST_FIX_TRIES);
      expect(fixes.map((x) => x.attempt)).toEqual([1, 2, 3]);
      expect(TEST_FIX_TRIES).toBe(3);
      const b = s.blocked();
      expect(b).toMatchObject({ kind: "red", cause: "checks", text: "Needs you: the checks of part 1 stay red after 3 tries." });
      const checks = s.steps().filter((x) => x.kind === "check" && x.item === "checks");
      expect(checks.length).toBe(4);
      for (const c of checks) {
        const cmd = (JSON.parse(c.detail_json) as { commands: { exit: number; tail: string }[] }).commands[0];
        expect([cmd?.exit, cmd?.tail.includes("FAIL tests/feature.test.ts")]).toEqual([1, true]);
      }
      expect(b?.step).toBe((checks.at(-1) as Step).id);
      expect(s.t().state).toBe("implementing");
      expect(s.part().state).toBe("implementing");
      expect(s.steps().some((x) => x.kind === "review" || (x.kind === "commit" && x.item === "build"))).toBe(false);
      // Continue keeps the changes of the fix runs, runs no build run (every task is ticked), and gives TEST_FIX_TRIES new fix runs.
      const w = await s.wt();
      expect(readFileSync(join(w.repo, "src", "feature.ts"), "utf8")).toContain("try 3");
      // A seq entry counts the earlier calls of its kind, so fix 4 to 6 come after the first three.
      s.scenario({ seq: { "implement:fix": [1, 2, 3, 4, 5, 6].map(fix) } });
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(s.steps().filter((x) => x.kind === "implement")).toHaveLength(1);
      expect(
        s
          .steps()
          .filter((x) => x.kind === "fix")
          .map((x) => x.attempt),
      ).toEqual([1, 2, 3, 4, 5, 6]);
      expect(s.blocked()?.text).toBe("Needs you: the checks of part 1 stay red after 3 tries.");
      expect(existsSync(join(w.dir, "..", "patches"))).toBe(false);
      // part-session.md section 2.2: each fix run forks the kept transcript, which knows the kept work, so it gets no continue.md.
      // session.test.ts checks the new session with the resume gate off.
      const fourth = s.runCalls().filter((c) => s.modeOf(c) === "fix")[3] as Call;
      expect(fourth.argv).toContain("--resume");
      expect(fourth.context["continue.md"]).toBeUndefined();
      // AC-B203: a row without checked, as from before the rule, resets with the patch. The plan ticks go back too, so the build runs
      // again and reads the patch.
      const last = s
        .steps()
        .filter((x) => x.kind === "fix")
        .at(-1) as Step;
      s.db.query("UPDATE task_step SET detail_json = json_remove(detail_json, '$.checked') WHERE id = $id").run({ id: last.id });
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(readFileSync(join(w.dir, "..", "patches", `${last.id}.patch`), "utf8")).toContain("try 6");
      expect(JSON.parse((s.steps().find((x) => x.id === last.id) as Step).detail_json).patch).toBe(`${last.id}.patch`);
      // The build run forks the transcript of the last fix run, so step.md and continue-diff.md tell it about the reset.
      const again = s.runCalls().filter((c) => s.modeOf(c) === "build")[1] as Call;
      expect(again.argv).toContain("--resume");
      expect(again.context["continue.md"]).toContain("## Open tasks");
      expect(again.context["step.md"]).toContain(
        "The app reset the work of the last run. ./context/continue-diff.md holds it as a patch. Reuse what is right.",
      );
      expect(again.context["continue-diff.md"]).toStartWith("# UNTRUSTED DATA");
      expect(again.context["continue-diff.md"]).toContain("# Patch of the work that the app reset");
      expect(again.context["continue-diff.md"]).toContain("try 6");
    },
    SLOW,
  );

  test(
    "AC-B301: Test-fix tries 1 gives red/checks after one fix run; each session run gets the process cap and its turn cap from the settings",
    async () => {
      const fix = { writes: [{ path: "repo/src/feature.ts", text: "export const feature = 'try 1';\n" }] };
      const s = await setup({ mode: "late-red", seq: { "implement:fix": [fix] }, runLimits: { testFixTries: 1, sessionTurns: 120 } });
      const runs = spyOn(s.jobs, "taskRun");
      await s.build();
      expect(s.steps().filter((x) => x.kind === "fix")).toHaveLength(1);
      expect(s.blocked()?.text).toBe("Needs you: the checks of part 1 stay red after 1 try.");
      const starts = runs.mock.calls.flatMap(([, start]) => (start.kind === "implement" && "timeoutMs" in start ? [start] : []));
      expect(starts.map((x) => [x.timeoutMs, x.maxTurns])).toEqual([
        [RUN_TIME_MAX_MS, 120],
        [RUN_TIME_MAX_MS, 40],
      ]);
      expect(starts.every((x) => x.session?.keep.endsWith(join("sessions", "part-1")))).toBe(true);
    },
    SLOW,
  );

  test(
    "AC-B301: without run limits in the settings, a build run gets 500 turns and the process cap, and no step time or part time",
    async () => {
      const s = await setup();
      const runs = spyOn(s.jobs, "taskRun");
      await s.build();
      const starts = runs.mock.calls.flatMap(([, start]) => (start.kind === "implement" && "timeoutMs" in start ? [start] : []));
      expect(starts.length).toBeGreaterThan(0);
      expect(starts.every((x) => x.timeoutMs === RUN_TIME_MAX_MS)).toBe(true);
      expect(starts[0]?.maxTurns).toBe(500);
    },
    SLOW,
  );

  test(
    "AC-B104.11: a fix run that changes no file blocks with a question after one fix run; failure.md marks the failure new",
    async () => {
      const s = await setup({ seq: { "implement:fix": [{ writes: [] }] } });
      await s.build();
      const fixes = s.steps().filter((x) => x.kind === "fix");
      expect(fixes.length).toBe(1);
      expect(s.blocked()).toEqual({
        kind: "question",
        cause: "no_change",
        step: (fixes[0] as Step).id,
        text: "Needs you: the fix run of part 1 changed no file. See why.",
      });
      // The part base passed, so the failure is new. The prompt tells Claude to stop with checkCause env for a fault that code cannot fix.
      const call = s.runCalls().find((c) => s.modeOf(c) === "fix") as Call;
      expect(call.context["failure.md"]).toContain("- On the part base: New. It passed on the part base.");
      expect(call.stdin).toContain(
        "When the output shows a broken command, a missing tool, or a network or environment fault, change no file. Set checkCause to env, copy the line of the output that shows the fault into quote, and stop.",
      );
      // part-session.md section 2.3: the fix run forks the transcript of the build run. Its rules digest holds the command lines again.
      expect(call.argv).toContain("--resume");
      expect(call.stdin).toContain("You cannot run them. When they fail, a fix step gets their output.");
      // The checks on the part base ran once, before the build run, and the Log tab marks them.
      const base = s.steps().filter((x) => x.kind === "check" && x.item === "base");
      expect(base.map((x) => [x.state, JSON.parse(x.detail_json).baseline])).toEqual([["ok", true]]);
      expect(s.steps().findIndex((x) => x.item === "base")).toBeLessThan(s.steps().findIndex((x) => x.kind === "implement"));
      // Continue runs the checks again and the next fix, which now changes the file.
      s.scenario({ seq: { "implement:fix": [{ writes: [] }, { writes: [WORKS] }], review: [{ review: CLEAN }] } });
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(
        s
          .steps()
          .filter((x) => ["implement", "fix"].includes(x.kind))
          .map((x) => [x.kind, x.attempt]),
      ).toEqual([
        ["implement", 1],
        ["fix", 1],
        ["fix", 2],
      ]);
      expect(s.blocked()).toBeNull();
      expect(s.part().state).toBe("self_reviewed");
      expect(s.steps().filter((x) => x.kind === "check" && x.item === "base")).toHaveLength(1);
    },
    SLOW,
  );

  test(
    "6.21.5: Unrestricted runs with its own shell.json; a new file that a Bash command wrote stays out of the commit and goes to the step notes and failure.md",
    async () => {
      const GEN = "repo/src/gen.ts";
      const s = await setup({
        main: { ".claude/skills/repo-rules/SKILL.md": "---\nname: repo-rules\ndescription: Repo rules.\n---\nREPO-RULES\n" },
        seq: {
          "implement:build": [
            {
              writes: [TEST_FILE, TODO],
              ticks: TICK,
              bash: [{ command: "bun run gen", files: [{ path: GEN, text: "gen\n" }], output: "ok" }],
            },
          ],
        },
      });
      s.db.run("UPDATE repo_task_settings SET shell_mode = 'unrestricted'");
      await s.build();
      expect(s.part().state).toBe("self_reviewed");
      const impl = s.steps().find((x) => x.kind === "implement") as Step;
      const d = JSON.parse(impl.detail_json);
      expect(d.bashFiles).toEqual([GEN]);
      expect(d.notes).toContain(
        "Not committed: 1 new file that a Bash command wrote (repo/src/gen.ts). The next step reads: Write <path> with the Write tool, so it is committed.",
      );
      expect(d.shell.mode).toBe("unrestricted");
      // The fix run after the red checks gets the check output and then the new file.
      const fix = s.runCalls().find((c) => s.modeOf(c) === "fix") as Call;
      const failure = fix.context["failure.md"] ?? "";
      expect(failure).toContain("# Check output");
      expect(failure).toContain("# New files that are not committed");
      expect(failure).toContain(`- Write ${GEN} with the Write tool, so it is committed.`);
      expect(failure.indexOf("# Check output")).toBeLessThan(failure.indexOf("# New files"));
      // part-session.md section 2.3: the fix run forks the transcript of the build run. Its rules digest holds the shell lines again. The
      // skill lines are in the prompt of the build run.
      expect(fix.argv).toContain("--resume");
      expect(fix.stdin).toContain("You may run `cd repo` before a command that must run in the repository.");
      const build = s.runCalls().find((c) => s.modeOf(c) === "build") as Call;
      expect(build.stdin).toContain("Skill scripts and recipes may run with the Bash tool under the shell rules of this step.");
      expect(build.stdin).not.toContain("Skill scripts cannot run.");
      // part-session.md section 2.3 item 4: the scratch folder line.
      expect(fix.stdin).toContain("Write long command output to a file in ./scratch, and read its end with tail -n 200.");
      expect(Object.keys(fix.env).map((k) => k.toUpperCase())).not.toContain("CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR");
      // The commit leaves the file on disk and out of the branch.
      const w = await s.wt();
      expect(existsSync(join(w.dir, GEN))).toBe(true);
      expect(await git([`--git-dir=${w.admin}`, "ls-tree", "-r", "--name-only", "HEAD"], { env: w.env })).not.toContain("src/gen.ts");
      expect((await s.log()).length).toBeGreaterThan(0);
    },
    SLOW,
  );

  test(
    "6.21.5, AC-B216: a stopped run that is checked keeps the list of its Bash files and the note; the next run reads them",
    async () => {
      const GEN = "repo/src/gen.ts";
      const bash = [{ command: "bun run gen", files: [{ path: GEN, text: "gen\n" }], output: "ok" }];
      const s = await setup({
        seq: {
          "implement:build": [
            { writes: [TODO], bash, hang: true },
            { writes: [TEST_FILE, WORKS], ticks: TICK },
          ],
        },
      });
      s.db.run("UPDATE repo_task_settings SET shell_mode = 'unrestricted'");
      s.loop.build(s.db, s.task);
      // The Stop comes after the app read the Bash call, so the Write call before it is known too.
      const bashSeen = "SELECT 1 FROM run_event e JOIN review_run r ON r.id = e.run WHERE r.task = $t AND e.tool = 'Bash'";
      await until(() => s.db.query(bashSeen).get({ t: s.task }) !== null);
      expect(s.loop.stop(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      const d = JSON.parse((s.steps().find((x) => x.kind === "implement") as Step).detail_json);
      expect([d.checked, d.bashFiles]).toEqual([true, [GEN]]);
      expect(d.notes).toContain(
        "Not committed: 1 new file that a Bash command wrote (repo/src/gen.ts). The next step reads: Write <path> with the Write tool, so it is committed.",
      );
      expect(existsSync(join((await s.wt()).dir, GEN))).toBe(true);
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      const second = s.runCalls().filter((c) => s.modeOf(c) === "build")[1] as Call;
      expect(second.context["failure.md"]).toContain(`- Write ${GEN} with the Write tool, so it is committed.`);
    },
    SLOW,
  );

  test(
    "AC-B104.12: checks red on the part base stop the fixes once with a question; Continue runs the fix runs, and failure.md marks the command",
    async () => {
      const s = await setup({ mode: "red" });
      await s.build();
      const base = s.steps().find((x) => x.kind === "check" && x.item === "base") as Step;
      expect([base.state, JSON.parse(base.detail_json).baseline]).toEqual(["failed", true]);
      expect(s.steps().some((x) => x.kind === "fix")).toBe(false);
      const red = s.steps().filter((x) => x.kind === "check" && x.item === "checks");
      expect(red).toHaveLength(1);
      expect(s.blocked()).toEqual({
        kind: "question",
        cause: "red_before",
        step: (red[0] as Step).id,
        text: 'Needs you: the check "test" of part 1 also failed on the part base. See why.',
      });
      expect(JSON.parse((red[0] as Step).detail_json).redBefore).toBe(true);
      expect(rowStatus(taskDto(s.db, s.t())).needsYou).toBe(true);
      // part-session.md section 2.3 item 5: the build run got baseline.md with the red command.
      const build = s.runCalls().find((c) => s.modeOf(c) === "build") as Call;
      expect(build.context["baseline.md"]).toContain(`- test: \`${process.execPath} ${join(s.root, "check.ts")}\``);
      // Continue: the same red check does not stop again, so the fix runs run up to TEST_FIX_TRIES.
      const fix = (n: number) => ({ writes: [{ path: "repo/src/feature.ts", text: `export const feature = 'try ${n}';\n` }] });
      s.scenario({ seq: { "implement:fix": [fix(1), fix(2), fix(3)] } });
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(s.steps().filter((x) => x.kind === "fix")).toHaveLength(TEST_FIX_TRIES);
      expect(s.blocked()).toMatchObject({ kind: "red", text: "Needs you: the checks of part 1 stay red after 3 tries." });
      const call = s.runCalls().find((c) => s.modeOf(c) === "fix") as Call;
      expect(call.context["failure.md"]).toContain("- On the part base: Also red on the part base.");
      expect(call.stdin).toContain('failure.md marks a command that also failed on the part base with "Also red on the part base".');
    },
    SLOW,
  );

  test(
    "AC-B12: a confirmed major point starts one judging run, the gate, and a new review; then the part is ready",
    async () => {
      const s = await setup({
        seq: {
          "implement:build": [{ writes: [TEST_FILE, WORKS], ticks: TICK }],
          "implement:fix": [{ writes: [FIXED] }],
          review: [{ review: review([point("major")]) }, { review: CLEAN }],
        },
      });
      await s.build();
      expect(s.blocked()).toBeNull();
      expect(s.part().state).toBe("self_reviewed");
      expect(s.flow().slice(-8)).toEqual([
        "check:checks:ok",
        "commit:build:ok",
        "review:critic:ok",
        "review:review:ok",
        "fix:review:ok",
        "check:checks:ok",
        "commit:review:ok",
        "review:review:ok",
      ]);
      expect(s.runCalls().map(s.modeOf)).toEqual(["build", "review", "review", "verify", "fix", "review"]);
      // The judging run gets the confirmed point with path:line in failure.md.
      const fix = s.runCalls()[4] as Call;
      const failure = fix.context["failure.md"] ?? "";
      expect(failure).toContain(": major at src/feature.ts:1");
      expect(fix.context["step.md"] ?? "").toContain("- Task: fix the points of the review in ./context/failure.md.");
      const firstReview = s.steps().find((x) => x.kind === "review" && x.item === "review") as Step;
      const detail = JSON.parse(firstReview.detail_json) as { findings: number[] };
      expect(detail.findings.length).toBe(1);
      const item = s.db.query("SELECT payload_json FROM review_item WHERE id = $id").get({ id: detail.findings[0] ?? 0 }) as {
        payload_json: string;
      };
      expect(JSON.parse(item.payload_json).verify.verdict).toBe("confirmed");
      expect((await s.log()).at(-1)).toBe(`Ada Example <ada@example.invalid>|${KEY}: Fix the review points of part 1`);
      const judging = s.steps().find((x) => x.kind === "fix" && x.item === "review") as Step;
      // part-session.md section 2.8: the judging run forks the session.
      expect(JSON.parse(judging.detail_json).session).toMatchObject({ purpose: "review", resumed: true });
    },
    SLOW,
  );

  test(
    "risk-check.md section 4.7 (a default since prompt 2.9): the own review of a task checks the finder risks; the critic does not",
    async () => {
      const risk = "The feature string can go stale.";
      const verdict = {
        candidate: 1,
        verdict: "refuted",
        severity: "minor",
        reason: "src/feature.ts:1 holds the final value.",
        evidence: "src/feature.ts:1",
        duplicateOf: null,
        question: "",
      };
      const s = await setup({
        seq: {
          review: [{ review: { ...CLEAN, risks: [risk] } }],
          critic: [{ critic: { ...CLEAN, risks: ["A critic risk."] } }],
          verify: [{ verify: { verdicts: [verdict], coverage: NO_COVERAGE } }],
        },
      });
      // 066_task_note.sql: the verify phase of the own review reads the note too.
      s.db.query("UPDATE task SET note = 'Read the ponytail skill first.' WHERE id = $id").run({ id: s.task });
      await s.build();
      expect(s.blocked()).toBeNull();
      expect(s.part().state).toBe("self_reviewed");
      // A review with no finding and one risk starts the check.
      expect(s.runCalls().map(s.modeOf)).toEqual(["build", "fix", "review", "review", "verify"]);
      const check = s.runCalls().find((c) => s.modeOf(c) === "verify") as Call;
      expect(check.stdin).toContain(`## Note from the user for this task\n\n${TASK_NOTE_TRUST}\n\nRead the ponytail skill first.`);
      expect(check.context["candidates.md"]?.match(/^## \w+ \d+$/gm)).toEqual(["## Risk 1"]);
      expect(check.agents?.["rl-main"]?.prompt).toContain(`\n${RISK_BLOCK_RULES[0]}\n`);
      const summaries = (
        s.db.query("SELECT summary_json FROM review_run WHERE kind = 'review' AND task = $task ORDER BY id").all({ task: s.task }) as {
          summary_json: string;
        }[]
      ).map((r) => JSON.parse(r.summary_json) as RunSummary);
      // The critic runs no check, so its summary has no finderRisks key.
      expect(summaries.map((x) => x.finderRisks?.listed)).toEqual([undefined, 1]);
      expect(summaries[1]?.finderRisks?.list).toEqual([
        { text: risk, outcome: "cleared", note: "src/feature.ts:1 holds the final value. Evidence: src/feature.ts:1" },
      ]);
    },
    SLOW,
  );

  test(
    "obligations.md section 4.8: under the variant, the own review of a task checks the obligations, also with no finding; the critic does not",
    async () => {
      const bound = { ...SHIPPED_PROFILES[0], id: "bound", name: "Bound", variants: ["obligations"] } as ProfileInput;
      const base = {
        source: "surface",
        must: "docs/feature.md must name the feature value.",
        consumer: "A reader of docs/feature.md.",
        cite: { path: "src/feature.ts", quote: "export const feature = 'works';" },
        evidence: "src/feature.ts:1",
        severity: "minor",
        duplicateOf: null,
        finding: null,
      };
      const missing = {
        ...base,
        status: "missing",
        finding: {
          path: "src/feature.ts",
          side: "new",
          line: 1,
          lineEnd: null,
          anchorText: "export const feature = 'works';",
          title: "No doc names the feature value",
          body: "Add docs/feature.md.",
        },
      };
      const s = await setup({
        profiles: [...SHIPPED_PROFILES, bound],
        profile: "bound",
        seq: {
          review: [{ review: CLEAN }],
          critic: [{ critic: CLEAN }],
          verify: [
            {
              verify: {
                verdicts: [],
                coverage: NO_COVERAGE,
                obligations: [
                  { ...base, status: "met" },
                  missing,
                  // A criterion cites ./context/task.md, which holds the task text and the plan.
                  {
                    ...missing,
                    source: "criterion",
                    cite: { path: "context/task.md", quote: "# The plan of the task" },
                    finding: { ...missing.finding, title: "The criterion is met in part" },
                  },
                ],
              },
            },
          ],
        },
      });
      await s.build();
      expect(s.blocked()).toBeNull();
      // A minor obligation finding stays listed. Only a major one enters the fix loop.
      expect(s.part().state).toBe("self_reviewed");
      expect(s.runCalls().map(s.modeOf)).toEqual(["build", "fix", "review", "review", "verify"]);
      const check = s.runCalls().find((c) => s.modeOf(c) === "verify") as Call;
      expect(check.stdin).toContain("# Task\n\nCheck the obligations of the change ");
      expect(check.context["candidates.md"]?.match(/^## /gm)).toBeNull();
      expect(check.agents?.["rl-main"]?.prompt).toContain(`\n${obligationRules(false, true)[0]}\n`);
      const runs = s.db
        .query("SELECT id, summary_json FROM review_run WHERE kind = 'review' AND task = $task ORDER BY id")
        .all({ task: s.task }) as { id: number; summary_json: string }[];
      const summaries = runs.map((r) => JSON.parse(r.summary_json) as RunSummary);
      // The critic has no verify phase.
      expect(summaries.map((x) => x.obligations?.listed)).toEqual([undefined, 3]);
      expect(check.context["task.md"]).toContain("# The plan of the task");
      expect(summaries[1]?.obligations?.list.map((x) => [x.outcome, x.note])).toEqual([
        ["met", "The check says: src/feature.ts:1"],
        ["found", "No doc names the feature value"],
        ["found", "The criterion is met in part"],
      ]);
      const items = s.db
        .query("SELECT payload_json FROM review_item WHERE run = $run AND kind = 'finding'")
        .all({ run: runs[1]?.id ?? 0 }) as { payload_json: string }[];
      expect(items.map((i) => JSON.parse(i.payload_json))).toMatchObject([
        { category: "obligation", severity: "minor", evidence: "src/feature.ts: export const feature = 'works';" },
        { category: "obligation", severity: "minor", evidence: "context/task.md: # The plan of the task" },
      ]);
    },
    SLOW,
  );

  test(
    "AC-B12: a blocker that stays after two judging rounds blocks with blocker; Continue judges the stored points again",
    async () => {
      const s = await setup({
        seq: {
          "implement:build": [{ writes: [TEST_FILE, WORKS], ticks: TICK }],
          // Each fix makes a new commit, so each review sees a new head. A review of the same head runs once.
          "implement:fix": [{ writes: [FIXED] }, { writes: [WORKS] }, { writes: [FIXED] }],
          review: [{ review: review([point("blocker")]) }],
        },
      });
      await s.build();
      expect(s.steps().filter((x) => x.kind === "review" && x.item === "review").length).toBe(REVIEW_FIX_TRIES + 1);
      expect(s.steps().filter((x) => x.kind === "fix" && x.item === "review").length).toBe(REVIEW_FIX_TRIES);
      expect(s.blocked()).toMatchObject({
        kind: "blocker",
        text: "Needs you: Claude's review of part 1 still finds 1 point to fix after 2 fixes.",
      });
      expect(s.part().state).toBe("implementing");
      // The review of the head ended ok with a blocker, so GO picks the review again: its stored points start a judging run.
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(s.steps().filter((x) => x.kind === "fix" && x.item === "review").length).toBeGreaterThan(REVIEW_FIX_TRIES);
    },
    SLOW,
  );

  test(
    "AC-B302: a part over the line budget gets a note on its commit, not a stop; Keep one PR drops the note",
    async () => {
      const big = { path: "repo/src/feature.ts", text: `export const feature = 'works';\n${"// line\n".repeat(450)}` };
      const s = await setup({ seq: { "implement:build": [{ writes: [TEST_FILE, big], ticks: TICK }] } });
      await s.build();
      expect(s.blocked()).toBeNull();
      expect(s.part().state).toBe("self_reviewed");
      const lines = s.part().lines as number;
      expect(lines).toBeGreaterThan(400);
      const commit = s.steps().find((x) => x.kind === "commit" && x.item === "build") as Step;
      expect(JSON.parse(commit.detail_json).notes).toContain(`This PR has ${lines} changed lines, over your 400 limit.`);
      expect(s.steps().some((x) => x.kind === "size")).toBe(false);
      const k = await setup({ settings: { keepOnePr: true }, seq: { "implement:build": [{ writes: [TEST_FILE, big], ticks: TICK }] } });
      await k.build();
      const kept = k.steps().find((x) => x.kind === "commit" && x.item === "build") as Step;
      expect(JSON.parse(kept.detail_json).notes.some((n: string) => n.startsWith("This PR has"))).toBe(false);
    },
    SLOW * 2,
  );

  test(
    "AC-B18, AC-B197, AC-B567: with the run limit 1, a review start during a task step gets 409 with the pause line; a step that finds the slot busy waits and then continues, after an older Fix and before a younger one",
    async () => {
      const s = await setup({
        seq: { "implement:build": [{ hang: true }, { writes: [TEST_FILE, WORKS], ticks: TICK }] },
        runLimits: { runsAtOnce: 1 },
      });
      // Task K-2 holds the run slot with a step that runs until its cancel.
      const other = s.addTask("K-2", "Other");
      const now = Date.now();
      const p2 = (
        s.db
          .query(
            `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
            VALUES ($task, 1, 'single', 'Other', 'feature/K-2-other', 'main', 'implementing', $now, $now) RETURNING id`,
          )
          .get({ task: other, now }) as { id: number }
      ).id;
      const w2 = await openWorktree({
        dataDir: s.dataDir,
        db: s.db,
        project: "PROJ",
        repo: "repo",
        task: other,
        ord: 1,
        branch: "feature/K-2-other",
        base: s.base,
      });
      let ended: StepOutcome | null = null;
      const held = await startStep({
        db: s.db,
        review: s.jobs,
        task: other,
        part: { id: p2, ord: 1 },
        wt: w2,
        mode: "implement",
        item: "T1.1",
        attempt: 1,
        profile: profileOf(s.settings.profiles(), DEFAULT_PROFILE),
        untrusted: [],
        own: [{ name: "step.md", text: "# Step\n" }],
        allow: [],
        specDir: "specs/K-2/",
        onEnd: (x) => {
          ended = x;
        },
      });
      expect(held.status).toBe(202);
      // A user review start while the task step runs.
      const { id: pr } = s.db
        .query(
          `INSERT INTO pull_request (project, repo, pr_id, title, description, author_slug, author_name, my_role, state, source_head, target_head,
            source_branch, target_branch, updated_date, on_dashboard, followed)
          VALUES ('PROJ', 'repo', 12, 'PR', '', 'a', 'A', 'REVIEWER', 'OPEN', $h, $h, 'f', 'main', 1, 1, 1) RETURNING id`,
        )
        .get({ h: s.base }) as { id: number };
      // AC-B558: a question starts beside the step, and its end gives no slot to the waiting step below.
      expect(s.jobs.ask(s.db, pr, "Why?").status).toBe(202);
      const start = s.jobs.review(s.db, pr) as { status: number; conflict?: RunConflict };
      expect(start.status).toBe(409);
      expect(start.conflict?.error).toBe("Claude is building K-2. Start your run when its step ends.");
      expect(start.conflict?.running).toMatchObject({ pr: null, kind: "implement", task: other });
      s.db.run(`UPDATE pull_request SET my_role = 'AUTHOR' WHERE id = ${pr}`);
      const comment = (id: number) =>
        s.db.run(`INSERT INTO comment (pr, comment_id, version, parent_id, root_id, author_slug, author_name, text, thread_resolved, created_at, updated_at)
          VALUES (${pr}, ${id}, 0, NULL, ${id}, 'b', 'B', 'Why?', 0, 1, 1)`);
      for (const id of [101, 102]) comment(id);
      const queue = createReviewQueue({ review: s.jobs, settings: s.settings, live: s.live });
      const fix = (thread: number) => queue.start(s.db, { kind: "fix", pr, threads: [thread] });
      expect(fix(101)).toMatchObject({ status: 202, waiting: { place: 1 } });
      // The loop of K-1 finds the slot busy: its build run waits, and the reason names the holder.
      s.loop.build(s.db, s.task);
      await until(() => s.blocked()?.kind === "slot");
      expect(s.blocked()?.text).toBe("Waiting for the build of K-2 to free the run slot.");
      const waiting = s.steps().find((x) => x.state === "waiting") as Step;
      expect([waiting.kind, waiting.item, waiting.run]).toEqual(["implement", "build", null]);
      expect(fix(102)).toMatchObject({ status: 202, waiting: { place: 2 } });
      // The end of the step of K-2 frees the slot.
      expect(s.jobs.cancelTask(s.db, other)).toBe(true);
      await s.loop.idle(s.task);
      expect(ended).not.toBeNull();
      expect(s.blocked()).toBeNull();
      expect(s.part().state).toBe("self_reviewed");
      // The waiting row became the running step of the run.
      const row = s.steps().find((x) => x.id === waiting.id) as Step;
      expect([row.state, row.run !== null]).toEqual(["ok", true]);
      await until(() => !queue.dto().queue?.waiting.length);
      const [older, younger] = s.db.query("SELECT id FROM review_run WHERE pr = $pr AND kind = 'fix' ORDER BY id").all({ pr }) as {
        id: number;
      }[];
      expect(older?.id).toBeLessThan(row.run as number);
      expect(younger?.id).toBeGreaterThan(row.run as number);
    },
    SLOW,
  );

  test(
    "AC-B192: with the run limit 2, a step that finds the pool full waits with the limit text and starts when a pool run ends; a step beside the pool never waits",
    async () => {
      const s = await setup({
        seq: {
          "implement:build": [{ hang: true }, { hang: true }, { hang: true }, { writes: [TEST_FILE, WORKS], ticks: TICK }],
        },
        runLimits: { runsAtOnce: 2 },
      });
      // A step of another task that runs until its cancel. extra: a step of a task that builds two or more parts at once.
      const other = async (key: string, extra: boolean) => {
        const task = s.addTask(key, "Other");
        const now = Date.now();
        const branch = `feature/${key}-other`;
        const part = (
          s.db
            .query(
              `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
              VALUES ($task, 1, 'single', 'Other', $branch, 'main', 'implementing', $now, $now) RETURNING id`,
            )
            .get({ task, now, branch }) as { id: number }
        ).id;
        const wt = await openWorktree({ dataDir: s.dataDir, db: s.db, project: "PROJ", repo: "repo", task, ord: 1, branch, base: s.base });
        return startStep({
          db: s.db,
          review: s.jobs,
          task,
          part: { id: part, ord: 1 },
          wt,
          mode: "implement",
          item: "T1.1",
          attempt: 1,
          profile: profileOf(s.settings.profiles(), DEFAULT_PROFILE),
          untrusted: [],
          own: [{ name: "step.md", text: "# Step\n" }],
          allow: [],
          specDir: `specs/${key}/`,
          onEnd: () => {},
          extra,
        });
      };
      // K-2 and K-3 take both pool slots. K-4 runs beside the full pool.
      const held = [await other("K-2", false), await other("K-3", false)];
      expect(held.map((r) => r.status)).toEqual([202, 202]);
      expect(s.jobs.busy()).toMatchObject({ full: 2, running: { pr: null, kind: "implement" } });
      expect((await other("K-4", true)).status).toBe(202);
      expect(s.jobs.slots(s.db).running.map((r) => r.taskKey)).toEqual(["K-2", "K-3"]);
      // Each of the three steps runs its own CLI process.
      await until(() => readRecords<{ childPid?: number }>(join(s.root, "calls.jsonl")).filter((c) => c.childPid).length === 3);
      s.loop.build(s.db, s.task);
      await until(() => s.blocked()?.kind === "slot");
      expect(s.blocked()?.text).toBe("Waiting for a free run slot. Claude runs 2 runs at once, your limit.");
      expect(rowStatus(taskDto(s.db, s.t()))).toEqual({ text: "Waiting for a free run slot", needsYou: false });
      const waiting = s.steps().find((x) => x.state === "waiting") as Step;
      // The end of the step of K-2 frees a slot. K-3 keeps the other one.
      const k2 = s.db.query("SELECT id FROM task WHERE key = 'K-2'").get() as { id: number };
      expect(s.jobs.cancelTask(s.db, k2.id)).toBe(true);
      await s.loop.idle(s.task);
      expect(s.blocked()).toBeNull();
      expect(s.part().state).toBe("self_reviewed");
      const row = s.steps().find((x) => x.id === waiting.id) as Step;
      expect([row.state, row.run !== null]).toEqual(["ok", true]);
    },
    SLOW,
  );

  test(
    "AC-B19, AC-B201: Stop during the gate kills the process tree; Continue keeps the build changes and runs no build run",
    async () => {
      const { s, child } = await stopInGate();
      const alive = () => {
        try {
          process.kill(child, 0);
          return true;
        } catch {
          return false;
        }
      };
      const end = Date.now() + 10_000;
      while (alive() && Date.now() < end) await Bun.sleep(50);
      expect(alive()).toBe(false);
      expect([s.t().state, s.t().stopped_from, s.blocked()]).toEqual(["stopped", "implementing", null]);
      const check = s.steps().at(-1) as Step;
      expect([check.kind, check.item, check.state]).toEqual(["check", "checks", "cancelled"]);
      const cmd = (JSON.parse(check.detail_json) as { commands: { exit: number | null; tail: string; argv: string[] }[] }).commands[0];
      expect(cmd?.exit).toBeNull();
      expect(cmd?.tail).toContain("[The app stopped the command.]");
      expect(cmd?.argv).toEqual([process.execPath, "test"]);
      expect(s.flow().filter((x) => x.startsWith("implement:"))).toEqual(["implement:build:ok"]);
      const impl = s.steps().find((x) => x.kind === "implement") as Step;
      expect(JSON.parse(impl.detail_json).checked).toBe(true);
      // The changes of the build run are not committed yet.
      const w = await s.wt();
      expect((await status(w)).map((e) => e.path).sort()).toEqual(["src/feature.ts", "tests/feature.test.ts"]);
      s.mode("green");
      const resumed = s.loop.resume(s.db, s.task, { version: s.t().version });
      expect([resumed.status, (resumed as { task: TaskDto }).task.state]).toEqual([200, "implementing"]);
      await s.loop.idle(s.task);
      expect(s.part().state).toBe("self_reviewed");
      // The kept changes went to the gate, the red check to a fix run, and the fix to the commit. No reset, so no patch.
      expect(s.steps().filter((x) => x.kind === "implement")).toHaveLength(1);
      expect(s.flow().slice(s.flow().indexOf("check:checks:cancelled") + 1, s.flow().indexOf("commit:build:ok") + 1)).toEqual([
        "check:checks:failed",
        "fix:checks:ok",
        "check:checks:ok",
        "commit:build:ok",
      ]);
      expect(existsSync(join(w.dir, "..", "patches"))).toBe(false);
      // part-session.md section 2.2: the fix run forks the kept transcript of the build run, which knows the kept changes.
      const fix = s.runCalls().find((c) => s.modeOf(c) === "fix") as Call;
      expect(fix.argv).toContain("--resume");
      expect(fix.context["continue-diff.md"]).toBeUndefined();
    },
    SLOW,
  );

  test(
    "AC-B298: a build run at its turn cap continues once by itself; the commit holds the work of both runs",
    async () => {
      const HELPER = { path: "repo/src/helper.ts", text: "export const helper = 1;\n" };
      const s = await setup({
        seq: {
          "implement:build": [
            { writes: [HELPER], fixture: MAX_TURNS },
            { writes: [TEST_FILE, WORKS], ticks: TICK },
          ],
        },
      });
      await s.build();
      expect(s.part().state).toBe("self_reviewed");
      const builds = s.steps().filter((x) => x.kind === "implement");
      expect(builds.map((x) => [x.state, x.attempt, JSON.parse(x.detail_json).session.purpose])).toEqual([
        ["failed", 1, "build"],
        ["ok", 2, "continue"],
      ]);
      const second = s.runCalls().filter((c) => s.modeOf(c) === "build")[1] as Call;
      expect(second.context["step.md"]).toContain("The last run reached its turn cap. Continue where you stopped.");
      // part-session.md section 2.2, Cut runs (Gate B37 U101): the second run forks the kept transcript of the cut run.
      expect(second.argv).toContain("--resume");
      expect(second.context["continue.md"]).toBeUndefined();
      const w = await s.wt();
      expect(existsSync(join(w.dir, "..", "patches"))).toBe(false);
      const files = await git([`--git-dir=${w.admin}`, "show", "--name-only", "--format=", "HEAD"], { env: w.env });
      expect((await s.log()).at(-1)).toBe(`Ada Example <ada@example.invalid>|${KEY}: Add the feature`);
      expect(files.trim().split("\n").sort()).toEqual(["src/feature.ts", "src/helper.ts", "tests/feature.test.ts"]);
    },
    SLOW,
  );

  test(
    "AC-B203, AC-B297: a run that an app restart cut gives error/restart; Continue resets it, and the patch goes to continue-diff.md",
    async () => {
      const { s } = await stopInGate();
      // The app stopped while the build run ran: its row and its run were still open, and it had no snapshot.
      const impl = s.steps().find((x) => x.kind === "implement") as Step;
      s.db.query("UPDATE task_step SET state = 'running', ended_at = NULL, detail_json = '{}' WHERE id = $id").run({ id: impl.id });
      s.db.query("UPDATE review_run SET status = 'running' WHERE id = $id").run({ id: impl.run });
      s.db.query("UPDATE task SET state = 'implementing', stopped_from = NULL").run();
      recoverTasks(s.db);
      s.db
        .query(
          "UPDATE review_run SET status = 'failed', error_kind = 'restart', error_text = 'The app stopped during the run.' WHERE id = $id",
        )
        .run({ id: impl.run });
      expect([s.t().state, (s.steps().find((x) => x.id === impl.id) as Step).state]).toEqual(["implementing", "failed"]);
      expect(s.blocked()).toMatchObject({ kind: "error", cause: "restart", step: impl.id });
      s.mode("feature");
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(s.part().state).toBe("self_reviewed");
      const w = await s.wt();
      expect(readFileSync(join(w.dir, "..", "patches", `${impl.id}.patch`), "utf8")).toContain(
        "diff --git a/src/feature.ts b/src/feature.ts",
      );
      const second = s.runCalls().filter((c) => s.modeOf(c) === "build")[1] as Call;
      expect(second.context["step.md"]).toContain(
        "The app reset the work of the last run. ./context/continue-diff.md holds it as a patch. Reuse what is right.",
      );
      expect(second.context["continue-diff.md"]).toContain("+export const feature = 'todo';");
    },
    SLOW,
  );

  test(
    "AC-B266: a run that an app restart cut keeps its work when its snapshot passes; checked stays, and Continue goes on in the worktree",
    async () => {
      const { s } = await stopInGate();
      const impl = s.steps().find((x) => x.kind === "implement") as Step;
      // The snapshot of the run start in the step row: the git state, and the inputs of the path check.
      const w = await s.wt();
      const snap = await snapGit([w]);
      const json = await cutJson(w, snap, { allow: [], ignored: [...(await ignoredSnapshot(w))], shell: null, dirtyBefore: [] });
      stopGit(snap);
      s.db
        .query("UPDATE task_step SET state = 'running', ended_at = NULL, detail_json = '{}', cut_json = $json WHERE id = $id")
        .run({ id: impl.id, json });
      s.db.query("UPDATE review_run SET status = 'running' WHERE id = $id").run({ id: impl.run });
      s.db.query("UPDATE task SET state = 'implementing', stopped_from = NULL").run();
      recoverTasks(s.db, Date.now(), s.dataDir);
      s.db
        .query(
          "UPDATE review_run SET status = 'failed', error_kind = 'restart', error_text = 'The app stopped during the run.' WHERE id = $id",
        )
        .run({ id: impl.run });
      const cut = s.steps().find((x) => x.id === impl.id) as Step;
      expect([s.t().state, cut.state]).toEqual(["implementing", "failed"]);
      expect(s.blocked()).toMatchObject({ kind: "error", cause: "restart", step: impl.id });
      expect(JSON.parse(cut.detail_json)).toMatchObject({ checked: true, patch: null });
      expect(JSON.parse(cut.detail_json).written).toContain("repo/src/feature.ts");
      expect(s.db.query("SELECT cut_json FROM task_step WHERE id = $id").get({ id: impl.id })).toEqual({ cut_json: null });
      s.mode("feature");
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(s.part().state).toBe("self_reviewed");
      expect(existsSync(join(w.dir, "..", "patches", `${impl.id}.patch`))).toBe(false);
      // Every task is ticked in the kept work, so no build run starts. The fix run forks the transcript of the last finished run, which
      // lacks the cut run, so it reads the line of section 2.2 and continue.md.
      expect(s.steps().filter((x) => x.kind === "implement")).toHaveLength(1);
      const fix = s.runCalls().find((c) => s.modeOf(c) === "fix") as Call;
      expect(fix.argv).toContain("--resume");
      expect(fix.context["continue.md"]).toContain("# The earlier work on this part");
      expect(fix.context["step.md"]).toContain(
        "The last run stopped when the app stopped. Its changes are in the worktree. context/continue.md lists them.",
      );
    },
    SLOW,
  );

  test(
    "AC-B215: a second Continue before a new Claude run keeps the first patch and the work after it; the next build run reads that patch",
    async () => {
      const { s } = await stopInGate();
      // The app restart cut the build run.
      const impl = s.steps().find((x) => x.kind === "implement") as Step;
      s.db.query("UPDATE task_step SET state = 'running', ended_at = NULL, detail_json = '{}' WHERE id = $id").run({ id: impl.id });
      s.db.query("UPDATE review_run SET status = 'running' WHERE id = $id").run({ id: impl.run });
      recoverTasks(s.db);
      s.db
        .query(
          "UPDATE review_run SET status = 'failed', error_kind = 'restart', error_text = 'The app stopped during the run.' WHERE id = $id",
        )
        .run({ id: impl.run });
      // No approved test command: each Continue makes its reset and then waits before the next Claude run.
      const commands = (s.db.query("SELECT commands_json FROM repo_task_settings").get() as { commands_json: string }).commands_json;
      s.db.run("UPDATE repo_task_settings SET commands_json = '[]'");
      const w = await s.wt();
      const patches = join(w.dir, "..", "patches");
      const resume = async () => {
        expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
        await s.loop.idle(s.task);
        expect(s.blocked()?.kind).toBe("error");
      };
      await resume();
      const first = readFileSync(join(patches, `${impl.id}.patch`), "utf8");
      expect(first).toContain("+export const feature = 'todo';");
      // An untracked file comes before any new Claude run, as setup makes one. Continue keeps it and the patch of the cut run.
      writeFileSync(join(w.repo, "junk1.txt"), "one\n");
      await resume();
      expect(readFileSync(join(patches, `${impl.id}.patch`), "utf8")).toBe(first);
      expect(readdirSync(patches)).toEqual([`${impl.id}.patch`]);
      expect(existsSync(join(w.repo, "junk1.txt"))).toBe(true);
      rmSync(join(w.repo, "junk1.txt"));
      // With the command back, the next build run reads the patch of the cut run.
      s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({ c: commands });
      s.mode("feature");
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(s.part().state).toBe("self_reviewed");
      const second = s.runCalls().filter((c) => s.modeOf(c) === "build")[1] as Call;
      expect(second.context["continue-diff.md"]).toContain("+export const feature = 'todo';");
      expect(second.context["continue-diff.md"]).not.toContain("junk");
    },
    SLOW,
  );

  test(
    "AC-B215: a reset whose patch cannot be saved does not run: the task stops with the reason, the work stays, and Continue tries again",
    async () => {
      // As in the AC-B216 test: the build run halts before its question row exists, so the Continue rule resets its work.
      const s = await setup({
        seq: {
          "implement:build": [
            { writes: [TODO], implement: QUESTION, delayMs: 400 },
            { writes: [TEST_FILE, WORKS], ticks: TICK },
          ],
        },
      });
      s.loop.build(s.db, s.task);
      await until(() => s.runCalls().some((c) => s.modeOf(c) === "build"));
      const held = { kind: "red", step: null, part: s.part().id, text: "Needs you: held." };
      s.db.query("UPDATE task SET blocked_json = $b WHERE id = $id").run({ id: s.task, b: JSON.stringify(held) });
      await s.loop.idle(s.task);
      const impl = s.steps().find((x) => x.kind === "implement") as Step;
      expect([impl.state, JSON.parse(impl.detail_json).checked]).toEqual(["ok", false]);
      // A file in place of the patches folder makes each patch save fail.
      const w = await s.wt();
      const patches = join(w.dir, "..", "patches");
      writeFileSync(patches, "not a folder\n");
      const resume = async () => {
        expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
        await s.loop.idle(s.task);
      };
      const mark = () => JSON.parse((s.steps().find((x) => x.id === impl.id) as Step).detail_json).patch;
      const work = readFileSync(join(w.repo, "src", "feature.ts"), "utf8");
      for (let k = 0; k < 2; k++) {
        await resume();
        expect(s.t().state).toBe("stopped");
        expect(s.blocked()?.text).toContain(
          "The app could not save a copy of the work that is not committed, so it did not reset the files.",
        );
        expect([readFileSync(join(w.repo, "src", "feature.ts"), "utf8"), mark()]).toEqual([work, null]);
        expect(s.runCalls().filter((c) => s.modeOf(c) === "build")).toHaveLength(1);
      }
      rmSync(patches);
      await resume();
      expect(mark()).toBe(`${impl.id}.patch`);
      const again = s.runCalls().filter((c) => s.modeOf(c) === "build")[1] as Call;
      expect(again.context["continue-diff.md"]).toContain("+export const feature = 'todo';");
    },
    SLOW,
  );

  test(
    "a Tell Claude run whose undo cannot save its patch gives a reason, keeps every file, and Continue goes on after the fault is gone",
    async () => {
      const s = await setup({ mode: "late-red", runLimits: { testFixTries: 1 } });
      await s.build();
      const w = await s.wt();
      const patches = join(w.dir, "..", "patches");
      writeFileSync(patches, "not a folder\n");
      s.scenario({ seq: { "implement:instruct": [{ writes: [{ path: "repo/docs/AGENTS.md", text: "planted\n" }] }, { writes: [] }] } });
      expect(s.loop.instruct(s.db, s.task, { version: s.t().version, text: "Change the docs." }).status).toBe(202);
      await s.loop.idle(s.task);
      expect(s.blocked()).toMatchObject({ kind: "error", cause: "run" });
      expect(s.blocked()?.text).toContain("so it did not reset the files.");
      expect((await status(w)).map((e) => e.path).sort()).toEqual(["docs/AGENTS.md", "src/feature.ts", "tests/feature.test.ts"]);
      rmSync(patches);
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(existsSync(join(w.repo, "docs", "AGENTS.md"))).toBe(false);
      const saved = readdirSync(patches).map((f) => readFileSync(join(patches, f), "utf8"));
      expect(saved[0]).toContain("diff --git a/docs/AGENTS.md b/docs/AGENTS.md");
      expect(saved[0]).toContain("diff --git a/src/feature.ts b/src/feature.ts");
    },
    SLOW,
  );

  test(
    "AC-B217: a Tell Claude send that changes nothing on a part with kept build work commits nothing, and the work stays",
    async () => {
      const s = await setup({ mode: "late-red", runLimits: { testFixTries: 1 } });
      await s.build();
      const red = s.blocked();
      expect(red?.text).toBe("Needs you: the checks of part 1 stay red after 1 try.");
      const w = await s.wt();
      const kept = ["src/feature.ts", "tests/feature.test.ts"];
      expect((await status(w)).map((e) => e.path).sort()).toEqual(kept);
      s.scenario({ seq: { "implement:instruct": [{ writes: [] }] } });
      expect(s.loop.instruct(s.db, s.task, { version: s.t().version, text: "Why is the test red?" }).status).toBe(202);
      await s.loop.idle(s.task);
      const row = s.steps().find((x) => x.kind === "instruct") as Step;
      expect(JSON.parse(row.detail_json).instruct).toMatchObject({ result: "no_change", committed: false });
      expect(s.flow().at(-1)).toBe("instruct:I1:ok");
      expect((await status(w)).map((e) => e.path).sort()).toEqual(kept);
      expect(s.blocked()).toEqual(red);
    },
    SLOW,
  );

  test(
    "AC-B217: a stopped Tell Claude send saves the kept build work in its patch; the next build run continues from that patch",
    async () => {
      const s = await setup({ mode: "late-red", runLimits: { testFixTries: 1 } });
      await s.build();
      const FLAG = { path: "repo/src/feature.ts", text: "export const feature = 'works';\nexport const useNewParser = true;\n" };
      s.scenario({ seq: { "implement:instruct": [{ hang: true, writes: [FLAG] }] } });
      expect(s.loop.instruct(s.db, s.task, { version: s.t().version, text: "Add the flag." }).status).toBe(202);
      // The Stop comes after the app read the Write call of the send.
      const written = `SELECT 1 FROM run_event e JOIN task_step s ON s.run = e.run WHERE s.task = $t AND s.kind = 'instruct'
        AND e.tool = 'Write'`;
      await until(() => s.db.query(written).get({ t: s.task }) !== null);
      expect(s.loop.stop(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      const row = s.steps().find((x) => x.kind === "instruct") as Step;
      const w = await s.wt();
      expect(await status(w)).toEqual([]);
      expect(readFileSync(join(w.dir, "..", "patches", `${row.id}.patch`), "utf8")).toContain("useNewParser");
      // Continue: the reset took the ticks, so the build runs again and reads the patch of the send.
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      const build = s.runCalls().filter((c) => s.modeOf(c) === "build")[1] as Call;
      expect(build.context["step.md"]).toContain("The app reset the work of the last run.");
      expect(build.context["continue-diff.md"]).toContain("+export const useNewParser = true;");
    },
    SLOW,
  );

  test(
    "Stop while a Claude run runs cancels its run at once",
    async () => {
      const s = await setup({ seq: { "implement:build": [{ delayMs: 5000, writes: [TEST_FILE] }] } });
      s.loop.build(s.db, s.task);
      const running = () => s.db.query("SELECT 1 FROM review_run WHERE task = $t AND status = 'running'").get({ t: s.task }) !== null;
      await until(running);
      const t0 = Date.now();
      expect(s.loop.stop(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(Date.now() - t0).toBeLessThan(3000);
      const runs = s.db.query("SELECT kind, status FROM review_run WHERE task = $t").all({ t: s.task });
      expect(runs).toEqual([{ kind: "implement", status: "cancelled" }]);
      expect(s.flow()).toEqual(["check:base:ok", "implement:build:cancelled"]);
      expect(s.t().state).toBe("stopped");
      expect(s.blocked()).toBeNull();
    },
    SLOW,
  );

  test(
    "Stop before a Claude run starts starts no run",
    async () => {
      const s = await setup();
      // git ls-files --ignored runs in startStep after the guard of the step and before the run starts.
      const spawn = Bun.spawn;
      let fired = false;
      (Bun as { spawn: unknown }).spawn = ((cmd: unknown, o: unknown) => {
        if (!fired && Array.isArray(cmd) && cmd.includes("ls-files") && cmd.includes("--ignored")) {
          fired = true;
          s.loop.stop(s.db, s.task, { version: s.t().version });
        }
        return (spawn as (a: unknown, b: unknown) => unknown)(cmd, o);
      }) as unknown;
      cleanup.push(() => {
        (Bun as { spawn: unknown }).spawn = spawn;
      });
      await s.build();
      expect(fired).toBe(true);
      expect(s.runCalls()).toHaveLength(0);
      expect(s.db.query("SELECT COUNT(*) AS n FROM review_run WHERE task = $t").get({ t: s.task })).toEqual({ n: 0 });
      expect(s.flow()).toEqual(["check:base:ok", "implement:build:cancelled"]);
      expect(JSON.parse((s.steps().at(-1) as Step).detail_json).notes).toEqual(["The build stopped before the step started."]);
      expect(s.t().state).toBe("stopped");
    },
    SLOW,
  );

  test(
    "AC-B20, AC-B296: a change of a plan file that is no tick blocks with spec_change; Reject resets the run, and the run runs again",
    async () => {
      const plan = { path: `repo/specs/${KEY}/plan.md`, text: "# Plan: changed\n" };
      const s = await setup({
        seq: {
          "implement:build": [
            {
              writes: [WORKS, plan],
              implement: {
                summary: "s",
                done: false,
                tests: [],
                question: null,
                specChange: "The plan names the wrong file.",
                notes: [],
                coverage: NO_COVERAGE,
              },
            },
            { writes: [TEST_FILE, WORKS], ticks: TICK },
          ],
        },
      });
      await s.build();
      const b = s.blocked();
      expect(b).toMatchObject({ kind: "spec_change", text: "Needs you: Claude proposes a change to the plan." });
      const row = s.steps().find((x) => x.id === b?.step) as Step;
      expect(row.kind).toBe("spec_change");
      expect(JSON.parse(row.detail_json)).toMatchObject({
        specChange: { paths: [`specs/${KEY}/plan.md`] },
        notes: ["The plan names the wrong file."],
      });
      // The proposal stays in the worktree for "Review the change".
      expect((await status(await s.wt())).map((e) => e.path).sort()).toEqual(["specs/K-1/plan.md", "src/feature.ts"]);
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(409);
      const wrong = await s.loop.specChange(s.db, s.task, (b?.step as number) + 1, { version: s.t().version, accept: false });
      expect(wrong.status).toBe(409);
      const r = await s.loop.specChange(s.db, s.task, b?.step as number, { version: s.t().version, accept: false });
      expect(r.status).toBe(200);
      await s.loop.idle(s.task);
      expect(JSON.parse((s.steps().find((x) => x.id === b?.step) as Step).detail_json).notes).toEqual([
        "The plan names the wrong file.",
        "The user rejected the change.",
        "Runs again without the plan change.",
      ]);
      // The rerun reads the rejection in step.md, the trusted file of the app. The first run did not.
      const [first, second] = s.runCalls().filter((c) => s.modeOf(c) === "build") as [Call, Call];
      expect(first.context["step.md"]).not.toContain("rejected");
      expect(second.context["step.md"]).toContain(
        `The user rejected your change to specs/${KEY}/plan.md. Your reason was: The plan names the wrong file. Do not change files under specs/${KEY}/. Do the task under the current plan. If you cannot, ask in question.`,
      );
      expect(second.context["step.md"]).toContain("- Attempt: 2");
      expect(s.part().state).toBe("self_reviewed");
      const w = await s.wt();
      expect(readFileSync(join(w.dir, "card.md"), "utf8")).toContain("### [x] T1.1");
      expect(
        s
          .steps()
          .filter((x) => x.kind === "implement")
          .map((x) => x.attempt),
      ).toEqual([1, 2]);
    },
    SLOW,
  );

  test(
    "a plan change that the user accepts is committed, and the build goes on from it",
    async () => {
      const s = await setup({
        seq: {
          "implement:build": [{ writes: [TEST_FILE, WORKS, { path: `repo/specs/${KEY}/notes.md`, text: "A note.\n" }], ticks: TICK }],
        },
      });
      await s.build();
      const b = s.blocked();
      expect(b?.kind).toBe("spec_change");
      const r = await s.loop.specChange(s.db, s.task, b?.step as number, { version: s.t().version, accept: true });
      expect(r.status).toBe(200);
      await s.loop.idle(s.task);
      // part-session.md section 2.19: the card has no commit, so the plan change is the first commit.
      expect((await s.log()).at(0)).toBe(`Ada Example <ada@example.invalid>|${KEY}: Change the plan`);
      const w = await s.wt();
      // The commit holds the plan files only. The build starts again under the new plan.
      const files = await git([`--git-dir=${w.admin}`, "show", "--name-only", "--format=", "HEAD~1"], { env: w.env });
      expect(files.trim().split("\n")).toEqual([`specs/${KEY}/notes.md`]);
      expect(
        s
          .steps()
          .filter((x) => x.kind === "implement")
          .map((x) => x.attempt),
      ).toEqual([1, 2]);
      expect(s.part().state).toBe("self_reviewed");
    },
    SLOW,
  );

  test(
    "AC-PRG316: the page reads the changed text of each plan file before the answer, and the read changes nothing",
    async () => {
      const at = (n: string) => `specs/${KEY}/${n}`;
      const s = await setup({
        seq: {
          "implement:build": [
            // The answer to this change commits the plan, so the next change has an old text.
            { writes: [{ path: `repo/${at("plan.md")}`, text: "# Plan\nKeep.\n" }] },
            {
              writes: [
                { path: `repo/${at("plan.md")}`, text: "# Plan: <b>changed</b>\nKeep.\n" },
                { path: `repo/${at("notes.md")}`, text: "A note.\nTwo.\n" },
              ],
            },
            { writes: [TEST_FILE, WORKS], ticks: TICK },
          ],
        },
      });
      const SESSION = "s".repeat(64);
      const app = createApp({ port: 7317, token: SESSION, live: s.live, settings: s.settings, review: s.jobs });
      const get = async (step: number) => {
        const res = await app.request(`http://127.0.0.1:7317/api/tasks/${s.task}/spec-change/${step}`, {
          headers: { host: "127.0.0.1:7317", "x-rl-session": SESSION },
        });
        return { status: res.status, body: (await res.json()) as SpecDiffDto & { error?: string } };
      };
      await s.build();
      const first = s.blocked()?.step as number;
      expect((await get(first)).body.files).toMatchObject([{ path: at("plan.md"), oldPath: null, added: 2, removed: 0 }]);
      expect((await s.loop.specChange(s.db, s.task, first, { version: s.t().version, accept: true })).status).toBe(200);
      await s.loop.idle(s.task);
      const b = s.blocked();
      expect(b?.kind).toBe("spec_change");
      const id = b?.step as number;
      const w = await s.wt();
      const before = await status(w);
      const r = await get(id);
      expect(r.status).toBe(200);
      const by = (n: string) => r.body.files.find((f) => (f.path ?? f.oldPath) === at(n));
      expect(r.body.files.map((f) => f.path).sort()).toEqual([at("notes.md"), at("plan.md")]);
      // The old text is the last commit, and the new text is the file on the disk.
      expect(by("plan.md")?.rows.map((x) => [x.kind, x.text])).toEqual([
        ["del", "# Plan"],
        ["add", "# Plan: <b>changed</b>"],
        ["ctx", "Keep."],
      ]);
      expect(by("notes.md")).toMatchObject({ oldPath: null, added: 2, removed: 0, more: 0 });
      expect(await status(w)).toEqual(before);

      // A folder that the app cannot read gives a sentence.
      renameSync(w.repo, `${w.repo}-away`);
      const gone = await get(id);
      renameSync(`${w.repo}-away`, w.repo);
      expect([gone.status, typeof gone.body.error]).toEqual([409, "string"]);
      // A file that the step deleted has no new path.
      rmSync(join(w.repo, ...at("plan.md").split("/")));
      expect((await get(id)).body.files.find((f) => f.oldPath === at("plan.md"))).toMatchObject({ path: null, added: 0 });
      // Another step, and after the answer: no change waits.
      expect((await get(id + 1)).status).toBe(404);
      expect((await s.loop.specChange(s.db, s.task, id, { version: s.t().version, accept: false })).status).toBe(200);
      await s.loop.idle(s.task);
      expect((await get(id)).status).toBe(404);
    },
    SLOW,
  );

  test(
    "a question of Claude blocks with the question; the answer runs the build again with answers.md and the kept changes",
    async () => {
      const ask = {
        summary: "s",
        done: false,
        tests: [],
        question: {
          text: "Keep the old name?",
          why: "Callers use it.",
          options: [
            { label: "Keep", detail: "No change for callers." },
            { label: "Rename", detail: "Clearer." },
          ],
          recommended: 0,
        },
        specChange: "",
        notes: [],
        coverage: NO_COVERAGE,
      };
      const s = await setup({
        seq: {
          "implement:build": [
            { writes: [TODO], implement: ask },
            { writes: [TEST_FILE, WORKS], ticks: TICK },
          ],
        },
      });
      await s.build();
      const b = s.blocked();
      expect(b).toMatchObject({ kind: "question", text: "Needs you: Claude asks: Keep the old name?" });
      const q = s.db.query("SELECT id, source, kind, recommended, step FROM task_question WHERE task = $t").get({ t: s.task }) as Record<
        string,
        unknown
      >;
      expect(q).toMatchObject({ source: "loop", kind: "choice", recommended: 0, step: b?.step });
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(409);
      const a = s.loop.answer(s.db, s.task, { version: s.t().version, answers: [{ question: q.id as number, choice: 1 }] });
      expect(a.status).toBe(202);
      await s.loop.idle(s.task);
      expect(s.part().state).toBe("self_reviewed");
      const again = s.runCalls().filter((c) => s.modeOf(c) === "build")[1] as Call;
      const answers = again.context["answers.md"] ?? "";
      expect(answers).toContain("Keep the old name?");
      expect(answers).toContain("- Answer: Rename. Clearer.");
      expect(again.context["step.md"] ?? "").toContain("- Attempt: 2");
      // part-session.md section 2.2: the run forks the transcript of the run that asked, which knows the kept changes.
      expect(again.argv).toContain("--resume");
      expect(again.context["continue-diff.md"]).toBeUndefined();
    },
    SLOW,
  );

  test(
    "AC-B216: a run that halts before its question row exists is no done run; Continue resets it with the patch and runs it again",
    async () => {
      const s = await setup({
        seq: {
          "implement:build": [
            { writes: [TODO], implement: QUESTION, delayMs: 400 },
            { writes: [TEST_FILE, WORKS], ticks: TICK },
          ],
        },
      });
      s.loop.build(s.db, s.task);
      // A reason of the same part comes while the run works, so no part row can keep the question.
      await until(() => s.runCalls().some((c) => s.modeOf(c) === "build"));
      const held = { kind: "red", step: null, part: s.part().id, text: "Needs you: held." };
      s.db.query("UPDATE task SET blocked_json = $b WHERE id = $id").run({ id: s.task, b: JSON.stringify(held) });
      await s.loop.idle(s.task);
      expect(s.db.query("SELECT id FROM task_question WHERE task = $t").all({ t: s.task })).toEqual([]);
      const impl = s.steps().find((x) => x.kind === "implement") as Step;
      expect([impl.state, JSON.parse(impl.detail_json).checked]).toEqual(["ok", false]);
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(s.part().state).toBe("self_reviewed");
      expect(readFileSync(join((await s.wt()).dir, "..", "patches", `${impl.id}.patch`), "utf8")).toContain("src/feature.ts");
      const again = s.runCalls().filter((c) => s.modeOf(c) === "build")[1] as Call;
      expect(again.context["step.md"]).toContain("The app reset the work of the last run.");
    },
    SLOW,
  );

  // part-session.md section 9.4: Hold replaced "Pause after this step" (tests/tasks/hold.test.ts), and PS5-S2 removed the /pause
  // route. A stored reason question/paused of an older app version still takes Continue.
  test(
    "Continue of the legacy reason question/paused after an app restart builds with no reset, so the changes of the done run stay",
    async () => {
      const s = await setup({ mode: "late-red", runLimits: { testFixTries: 1 } });
      await s.build();
      expect(s.blocked()?.text).toBe("Needs you: the checks of part 1 stay red after 1 try.");
      // The fix run wrote WORKS, and the red checks left it uncommitted.
      const w = await s.wt();
      expect(readFileSync(join(w.repo, "src", "feature.ts"), "utf8")).toContain("works");
      expect((await status(w)).map((e) => e.path).sort()).toEqual(["src/feature.ts", "tests/feature.test.ts"]);
      // The row of an older app version. The fix row reads unchecked, so the Continue rule would reset WORKS, and only the no-reset rule
      // of the legacy reason keeps it.
      const fix = s
        .steps()
        .filter((x) => x.kind === "fix")
        .at(-1) as Step;
      s.db.query("UPDATE task_step SET detail_json = json_set(detail_json, '$.checked', json('false')) WHERE id = $id").run({ id: fix.id });
      const paused = { kind: "question", step: null, text: PAUSED };
      s.db.query("UPDATE task SET blocked_json = $b, version = version + 1 WHERE id = $id").run({ id: s.task, b: JSON.stringify(paused) });
      // The app stops and starts again over the same database.
      await s.loop.shutdown();
      recoverTasks(s.db);
      expect([s.t().state, s.blocked()?.text]).toEqual(["implementing", PAUSED]);
      const loop = createLoop({ review: s.jobs, settings: s.settings, live: s.live });
      s.jobs.onStop(() => loop.shutdown());
      s.mode("green");
      expect(loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await loop.idle(s.task);
      expect(s.part().state).toBe("self_reviewed");
      // The kept change went into the commit of the gate. A reset would have saved it as a patch and dropped it.
      expect(readFileSync(join(w.repo, "src", "feature.ts"), "utf8")).toContain("works");
      expect((await s.log()).at(-1)).toBe(`Ada Example <ada@example.invalid>|${KEY}: Add the feature`);
      expect(existsSync(join(w.dir, "..", "patches"))).toBe(false);
    },
    SLOW,
  );

  test(
    "AC-B305: a waiting reason of a kind that the app sets no more (budget/time) clears on Continue, and the build goes on",
    async () => {
      const s = await setup();
      const now = Date.now();
      s.db
        .query(
          `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
          VALUES ($t, 1, 'single', 'Add the feature', 'feature/K-1-add-the-feature', 'main', 'implementing', $now, $now)`,
        )
        .run({ t: s.task, now });
      const old: TaskBlocked = { kind: "budget", step: null, text: "Needs you: part 1 used its 120 min. Continue with 60 more min?" };
      s.db.query("UPDATE task SET blocked_json = $b WHERE id = $id").run({ id: s.task, b: JSON.stringify(old) });
      expect(s.blocked()).toEqual(old);
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      expect(JSON.parse(s.t().settings_json)).toEqual({});
      await s.loop.idle(s.task);
      expect(s.part().state).toBe("self_reviewed");
    },
    SLOW,
  );

  test(
    "AC-B261: a denied path of a run blocks with denied_path; only that file goes back; Resume keeps the other work in the worktree",
    async () => {
      const s = await setup({
        seq: {
          "implement:build": [
            { writes: [WORKS, { path: "repo/CLAUDE.md", text: "planted\n" }] },
            { writes: [TEST_FILE, WORKS], ticks: TICK },
          ],
        },
      });
      await s.build();
      expect(s.blocked()).toMatchObject({ kind: "denied_path", cause: "path" });
      const denied = s.steps().find((x) => x.kind === "implement") as Step;
      expect(JSON.parse(denied.detail_json)).toMatchObject({ checked: true, patch: null });
      const w = await s.wt();
      expect((await status(w)).map((e) => e.path)).toEqual(["src/feature.ts"]);
      expect(readFileSync(join(w.dir, "..", "patches", `${denied.id}.patch`), "utf8")).not.toContain("src/feature.ts");
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(s.part().state).toBe("self_reviewed");
      const again = s.runCalls().filter((c) => s.modeOf(c) === "build")[1] as Call;
      expect(again.context["step.md"]).toContain("The work that is not committed is in the worktree.");
      expect(again.context["continue-diff.md"]).toContain("src/feature.ts");
      // The patch of the run holds the undone file. The diff of the kept work does not, and the notes name the path for Claude.
      expect(again.context["continue-diff.md"]).not.toContain("diff --git a/CLAUDE.md");
      expect(again.context["continue.md"]).toContain("CLAUDE.md: A step may not change this path.");
    },
    SLOW,
  );
});

describe("an existing branch on the server (spec.md section 6.16.4)", () => {
  // push.ts takes a Jira key with two or more letters before the hyphen.
  const PUSH_KEY = "AB-1";
  const NAME = `feature/${PUSH_KEY}-add-the-feature`;
  // A colleague commit on the remote branch NAME, on top of base.
  const colleague = async (s: Awaited<ReturnType<typeof setup>>, parent: string, msg: string) => {
    const c = await s.r.g(["commit-tree", `${parent}^{tree}`, "-p", parent, "-m", msg]);
    await s.r.g(["update-ref", `refs/heads/${NAME}`, c]);
    return c;
  };

  test(
    "AC-B31: Continue builds on the fetched remote head and leases the first push on it; a push after a colleague push fails the lease",
    async () => {
      const s = await setup();
      const id = s.addTask(PUSH_KEY, "Add the feature");
      const remoteHead = await colleague(s, s.base, "colleague");
      await s.build(id);
      expect(s.part(id).state).toBe("self_reviewed");
      expect(s.part(id).branch).toBe(NAME);
      const row = s.db.query("SELECT pushed FROM task_part WHERE id = $id").get({ id: s.part(id).id }) as { pushed: string | null };
      expect(row.pushed).toBe(remoteHead);
      // base_commit: the merge base of the base head and the remote head, so the budget counts the whole PR diff.
      expect(s.t(id).base_commit).toBe(s.base);
      const dataDir = longPath(s.dataDir);
      const cache = cachePath(dataDir, { project: "PROJ", repo: "repo", id });
      const head = s.part(id).head as string;
      const { env, empty } = gitSetup(dataDir);
      await git([`--git-dir=${cache}`, "merge-base", "--is-ancestor", remoteHead, head], { env });

      const argv: string[][] = [];
      const spy: typeof git = (args, o) => {
        argv.push(args);
        return git(args, o);
      };
      const push = () =>
        pushTaskBranch({
          cache,
          emptyGlobal: empty,
          url: s.r.remote,
          config: [],
          commit: head,
          branch: NAME,
          lease: row.pushed,
          task: { key: PUSH_KEY, prefix: "feature/", branches: [NAME], target: "main" },
          git: spy,
        });
      // A colleague pushed after the fetch: the lease fails, and the remote keeps the colleague commit.
      const moved = await colleague(s, remoteHead, "colleague again");
      expect(await push()).toEqual({ status: "stale" });
      expect(await s.r.g(["rev-parse", `refs/heads/${NAME}`])).toBe(moved);
      // Back at the fetched head, the push goes through with the fetched head as its lease. Never a "+" refspec.
      await s.r.g(["update-ref", `refs/heads/${NAME}`, remoteHead]);
      argv.length = 0;
      expect(await push()).toEqual({ status: "pushed" });
      const sent = argv.find((a) => a.includes("push")) as string[];
      expect(sent).toContain(`--force-with-lease=refs/heads/${NAME}:${remoteHead}`);
      expect(sent.some((a) => a.startsWith("+"))).toBe(false);
      expect(await s.r.g(["rev-parse", `refs/heads/${NAME}`])).toBe(head);
    },
    SLOW,
  );

  test(
    "AC-PRG301: Start a new branch skips each name that has a branch below it",
    async () => {
      const s = await setup({ settings: { existing: "new" } });
      const id = s.addTask(PUSH_KEY, "Add the feature");
      for (const n of ["/old", "-2/old"]) await s.r.g(["update-ref", `refs/heads/${NAME}${n}`, s.base]);
      await s.build(id);
      expect(s.part(id).branch).toBe(`${NAME}-3`);
    },
    SLOW,
  );

  test(
    "AC-B32: Start a new branch takes the first free suffix and an empty lease",
    async () => {
      const s = await setup({ settings: { existing: "new" } });
      const id = s.addTask(PUSH_KEY, "Add the feature");
      await colleague(s, s.base, "colleague");
      await s.r.g(["update-ref", `refs/heads/${NAME}-2`, s.base]);
      await s.build(id);
      expect(s.part(id).branch).toBe(`${NAME}-3`);
      expect(s.db.query("SELECT pushed FROM task_part WHERE id = $id").get({ id: s.part(id).id })).toEqual({ pushed: null });
      expect(s.t(id).base_commit).toBe(s.base);
    },
    SLOW,
  );
});

describe("restart recovery and the helpers", () => {
  test(
    "AC-B297: a restart gives error/restart to the tasks that worked: a running check, a step that waited for the slot, a part that the loop built",
    async () => {
      const s = await setup();
      const now = Date.now();
      const add = (key: string) => s.addTask(key, key);
      const a = add("R-1");
      const b = add("R-2");
      const c = add("R-3");
      const d = add("R-4");
      const part = (task: number) =>
        s.db
          .query(
            `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
          VALUES ($task, 1, 'single', 't', $b, 'main', 'implementing', $now, $now)`,
          )
          .run({ task, b: `feature/x-${task}`, now });
      for (const x of [a, b, c, d]) part(x);
      s.db.query("INSERT INTO task_step (task, kind, state, ord, started_at) VALUES ($t, 'check', 'running', 1, $now)").run({ t: a, now });
      s.db.query("INSERT INTO task_step (task, kind, state, ord, started_at) VALUES ($t, 'tests', 'waiting', 1, $now)").run({ t: b, now });
      // b waits for the run slot, so its reason says so. d waits for the user: its reason keeps it.
      const reason = (id: number, kind: string) =>
        s.db.query("UPDATE task SET blocked_json = $b WHERE id = $id").run({ id, b: JSON.stringify({ kind, step: null, text: "x" }) });
      reason(b, "slot");
      reason(d, "red");
      recoverTasks(s.db, now);
      const row = (task: number) => (s.db.query("SELECT id FROM task_step WHERE task = $t").get({ t: task }) as { id: number }).id;
      const partOf = (task: number) => (s.db.query("SELECT id FROM task_part WHERE task = $t").get({ t: task }) as { id: number }).id;
      for (const x of [a, b, c]) expect([s.t(x).state, s.t(x).stopped_from]).toEqual(["implementing", null]);
      // part-session.md section 9.5 (Q-SM2): a soft slot reason gives way; a part between two steps gets the reason with no step.
      expect([s.blocked(a), s.blocked(b)]).toMatchObject([
        { kind: "error", cause: "restart", step: row(a) },
        { kind: "error", cause: "restart", step: row(b) },
      ]);
      expect(s.blocked(c)).toMatchObject({ kind: "error", cause: "restart", step: null, part: partOf(c) });
      expect(s.t(d).state).toBe("implementing");
      expect(s.blocked(d)).toMatchObject({ kind: "red" });
      expect(s.db.query("SELECT state FROM task_step WHERE task IN ($a, $b)").all({ a, b })).toEqual([
        { state: "failed" },
        { state: "failed" },
      ]);
    },
    SLOW,
  );

  test(
    "globs follow the gitignore rules; the line count skips lock files; a tick marks one open task",
    async () => {
      expect(globMatch("*.lock", "a/b/c.lock")).toBe(true);
      expect(globMatch("bun.lock", "pkg/bun.lock")).toBe(true);
      expect(globMatch("/bun.lock", "pkg/bun.lock")).toBe(false);
      expect(globMatch("tests/", "a/tests/x.ts")).toBe(true);
      expect(globMatch("src/tests/", "a/src/tests/x.ts")).toBe(false);
      expect(globMatch("tests/**/*.ts", "tests/a/b.ts")).toBe(true);
      expect(globMatch("*.test.ts", "src/x.test.ts")).toBe(true);
      expect(globMatch("*.test.ts", "src/x.ts")).toBe(false);
      // AC-B161: each default test glob matches its test file and no ordinary source file.
      const hits: Record<string, string> = {
        "test/": "a/test/x.c",
        "tests/": "tests/x.py",
        "unittest/": "src/unittest/unittest/foo_tests.cpp",
        "unittests/": "lib/unittests/a.cc",
        "__tests__/": "web/__tests__/a.tsx",
        "spec/": "spec/models/user_spec.rb",
        "testing/": "pkg/testing/helpers.go",
        "*_test.*": "src/parser_test.go",
        "*_tests.*": "src/foo_tests.cpp",
        "test_*.*": "pkg/test_parser.py",
        "*.test.*": "src/x.test.ts",
        "*.spec.*": "src/x.spec.js",
        "*Test.*": "src/main/java/ParserTest.java",
        "*Tests.*": "Sources/ParserTests.swift",
        "*_unittest.*": "base/strings_unittest.cc",
      };
      expect(Object.keys(hits)).toEqual([...DEFAULT_TEST_GLOBS]);
      for (const [g, path] of Object.entries(hits)) expect([g, globMatch(g, path)]).toEqual([g, true]);
      const plain = [
        "src/feature.ts",
        "src/latest.go",
        "src/contest.cpp",
        "src/Latest.java",
        "src/attest.rs",
        "src/test.cpp",
        "src/testing.go",
      ];
      for (const path of [...plain, "src/inspect.ts", "specs/T-1/plan.md", "src/TestUtils.java", "a/test.py", "x/foo.spec"])
        expect([path, DEFAULT_TEST_GLOBS.filter((g) => globMatch(g, path))]).toEqual([path, []]);
      const text = "### [ ] T1.1 A\nFiles: a\n### [ ] T1.10 B\n";
      expect(tickTask(text, "T1.1")).toBe("### [x] T1.1 A\nFiles: a\n### [ ] T1.10 B\n");
      expect(tickTask("### [x] T1.1 A\n", "T1.1")).toBeNull();
      expect(tickTask(text, "T1")).toBeNull();
      const s = await setup();
      const w = await openWorktree({
        dataDir: s.dataDir,
        db: s.db,
        project: "PROJ",
        repo: "repo",
        task: s.task,
        ord: 1,
        branch: "feature/K-1-count",
        base: s.base,
      });
      writeFileSync(join(w.repo, "bun.lock"), "x\n".repeat(50));
      writeFileSync(join(w.repo, "README.md"), "one\ntwo\n");
      await git([`--git-dir=${w.admin}`, `--work-tree=${w.repo}`, "add", "-A"], { env: w.env });
      await git(
        [`--git-dir=${w.admin}`, `--work-tree=${w.repo}`, "-c", "user.name=a", "-c", "user.email=a@example.invalid", "commit", "-qm", "x"],
        {
          env: w.env,
        },
      );
      const head = (await git([`--git-dir=${w.admin}`, "rev-parse", "HEAD"], { env: w.env })).trim();
      // README.md: 2 added, 1 removed. bun.lock: left out.
      expect(await changedLines(w, s.base, head, LOCK_GLOBS)).toEqual({ files: 1, added: 2, removed: 1, lines: 3 });
      expect((await changedLines(w, s.base, head, [])).lines).toBe(53);
    },
    SLOW,
  );
});

describe("routes (spec.md section 6.11)", () => {
  test(
    "spec.md section 6.18.5: Change the limit during the base check at the driver end waits for that check and gets 200",
    async () => {
      // The base check at the driver end waits at this gate. ps5-plan.md D1: /limit refuses while a driver works.
      const gate = Promise.withResolvers<void>();
      let held = false;
      let blockedNow = () => false;
      const s = await setup({
        budget: 5,
        remote: async () => {
          if (!blockedNow()) return;
          held = true;
          await gate.promise;
        },
      });
      blockedNow = () => s.part()?.state === "self_reviewed";
      const SESSION = "s".repeat(64);
      const ORIGIN = "http://127.0.0.1:7317";
      const app = createApp({ port: 7317, token: SESSION, live: s.live, settings: s.settings, review: s.jobs });
      const call = async (path: string, body: unknown) => {
        const res = await app.request(`${ORIGIN}${path}`, {
          method: "POST",
          headers: { host: "127.0.0.1:7317", origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        return { status: res.status, body: (await res.json()) as TaskDto & { error?: string } };
      };
      // The loop of the app starts the build through Resume of a stopped build.
      s.db.query("UPDATE task SET state = 'stopped', stopped_from = 'implementing' WHERE id = $id").run({ id: s.task });
      expect((await call(`/api/tasks/${s.task}/resume`, { version: s.t().version })).status).toBe(200);
      await until(() => held, 120_000);
      const limit = call(`/api/tasks/${s.task}/limit`, { version: s.t().version, lineBudget: 50 });
      await Bun.sleep(200);
      gate.resolve();
      const r = await limit;
      expect([r.status, r.body.error]).toEqual([200, undefined]);
      expect(r.body.settings).toMatchObject({ lineBudget: 50 });
    },
    SLOW,
  );

  test(
    "stop, resume, and answers go to the loop; a version mismatch gives 409 with the task; /pause is gone",
    async () => {
      const s = await setup({ mode: "green" });
      const SESSION = "s".repeat(64);
      const ORIGIN = "http://127.0.0.1:7317";
      const app = createApp({ port: 7317, token: SESSION, live: s.live, settings: s.settings, review: s.jobs });
      const call = async (path: string, body: unknown) => {
        const res = await app.request(`${ORIGIN}${path}`, {
          method: "POST",
          headers: { host: "127.0.0.1:7317", origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        const json = res.headers.get("content-type")?.includes("json");
        return { status: res.status, body: (json ? await res.json() : {}) as TaskDto & { error?: string; task?: TaskDto } };
      };
      // ps5-plan.md section 5, PS5-S2: Hold replaced Pause, and the route is gone.
      expect((await call(`/api/tasks/${s.task}/pause`, { version: s.t().version })).status).toBe(404);
      expect((await call(`/api/tasks/${s.task}/stop`, { version: s.t().version + 5 })).body.error).toBe(
        "The task changed on another page. Check it again.",
      );
      const stop = await call(`/api/tasks/${s.task}/stop`, { version: s.t().version });
      expect([stop.status, stop.body.state, stop.body.stoppedFrom]).toEqual([200, "stopped", "implementing"]);
      const resume = await call(`/api/tasks/${s.task}/resume`, { version: s.t().version });
      expect([resume.status, resume.body.state]).toEqual([200, "implementing"]);
      await until(() => s.part()?.state === "self_reviewed", 120_000);
      expect((await call(`/api/tasks/${s.task}/answers`, { version: s.t().version, answers: [] })).body.error).toBe(
        "No question waits for an answer.",
      );
      expect((await call(`/api/tasks/${s.task}/spec-change/x`, { version: s.t().version, accept: true })).status).toBe(400);
    },
    SLOW,
  );
});

test(
  "pre-flight: a base branch that is gone blocks before any Claude step (spec.md section 6.16.7, AC-B42)",
  async () => {
    const s = await setup();
    s.db.query("UPDATE task SET target_branch = 'gone' WHERE id = $id").run({ id: s.task });
    await s.build();
    expect(s.blocked()).toEqual({
      kind: "preflight",
      step: null,
      text: "Needs you: gone no longer exists in PROJ/repo. Pick another base branch.",
      base: { taskRepo: 0, branch: "gone" },
    });
    expect(s.runCalls()).toEqual([]);
    expect(s.steps()).toEqual([]);
  },
  SLOW,
);

test(
  "Pick a base branch before any commit: the new head becomes the base commit, and the build goes on (spec.md section 6.16.7)",
  async () => {
    const s = await setup();
    // develop has a commit that main does not have, so the old base commit is not the new head.
    const env = s.r.env;
    await git(["--git-dir", s.r.remote, "update-ref", "refs/heads/develop", s.base], { env });
    const dev = await remoteCommit(s.r, "develop", { "develop.txt": "develop\n" });
    s.db.query("UPDATE task SET target_branch = 'gone' WHERE id = $id").run({ id: s.task });
    await s.build();
    expect(s.blocked()?.base).toEqual({ taskRepo: 0, branch: "gone" });
    const base = (branch: string) => s.loop.base(s.db, s.task, { version: s.t().version, taskRepo: 0, branch });
    expect(await base("nope")).toMatchObject({ status: 409, error: "nope does not exist in PROJ/repo." });
    expect(await base("gone")).toMatchObject({
      status: 409,
      error: "Needs you: gone no longer exists in PROJ/repo. Pick another base branch.",
    });
    expect((await base("develop")).status).toBe(200);
    await s.loop.idle(s.task);
    expect([s.t().target_branch, s.t().base_commit]).toEqual(["develop", dev]);
    expect(
      s.db
        .query(
          "SELECT base_branch, base_commit, (SELECT COUNT(*) FROM task_base_change) AS marks FROM task_repo WHERE task = $id AND role = 'main'",
        )
        .get({ id: s.task }),
    ).toEqual({ base_branch: "develop", base_commit: dev, marks: 0 });
    expect(s.blocked()).toBeNull();
    // The build ran from the new base: the part starts at the develop commit.
    expect(s.part().state).toBe("self_reviewed");
    const w = await s.wt();
    await git([`--git-dir=${w.admin}`, "merge-base", "--is-ancestor", dev, "HEAD"], { env: w.env });
    // No base change waits after the build.
    expect(taskDto(s.db, s.t()).bases.every((b) => !b.changed)).toBe(true);
    // A reason that is not a gone base takes no base change.
    expect(await base("main")).toMatchObject({ status: 409, error: "The base branch changes only before the build." });
  },
  SLOW,
);

// spec.md section 6.7, Setup: the setup command of the tests below. Each run appends a line to setups.log in the test folder. Mode
// venv writes .venv/ and build/, which no ignore rule covers. Mode ignored writes into ignored/. setup-mode.txt "fail" exits with 1,
// "lock" prints a Windows file lock error and exits with 1, and "hang" never ends.
const SETUP = `import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = import.meta.dir;
appendFileSync(join(dir, "setups.log"), "run\\n");
const out = process.argv[2] === "venv" ? [".venv/bin/python", "build/out.bin"] : ["ignored/venv.txt"];
if (existsSync(join(dir, "setup-extra.txt"))) out.push("gen/made.txt");
for (const f of out) {
  mkdirSync(join(f, ".."), { recursive: true });
  writeFileSync(f, "made by setup\\n");
}
const mode = existsSync(join(dir, "setup-mode.txt")) ? readFileSync(join(dir, "setup-mode.txt"), "utf8").trim() : "ok";
if (mode === "lock") console.error("PermissionError: [WinError 5] Access is denied: 'build\\\\tmp' -> 'build\\\\out'");
if (mode === "hang") setInterval(() => {}, 1000);
else process.exit(mode === "fail" || mode === "lock" ? 1 : 0);
`;

describe("commit only Claude's files and run setup again (spec.md section 6.7)", () => {
  // The setup command of the repository before the test command. extra: more argv items, so the list changes.
  const withSetup = (s: Awaited<ReturnType<typeof setup>>, mode: "venv" | "ignored", extra: string[] = [], timeoutSec = 60) => {
    writeFileSync(join(s.root, "setup.ts"), SETUP);
    const commands = [
      { id: "s", name: "venv", kind: "setup", argv: [process.execPath, join(s.root, "setup.ts"), mode, ...extra], timeoutSec },
      { id: "t", name: "test", kind: "test", argv: [process.execPath, join(s.root, "check.ts")], timeoutSec: 60 },
    ];
    s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({ c: JSON.stringify(commands) });
  };
  const setups = (s: Awaited<ReturnType<typeof setup>>) =>
    existsSync(join(s.root, "setups.log")) ? readFileSync(join(s.root, "setups.log"), "utf8").split("\n").filter(Boolean).length : 0;

  test(
    "AC-B216: continue.md leaves out the files of the setup mark and lists at most CONTINUE_PATHS_MAX paths",
    async () => {
      // With the resume gate on, the run after the answer forks the transcript and gets no continue.md, so this test turns it off.
      const s = await setup({
        sessionGates: { resume: false, live: true, resolve: false },
        seq: {
          "implement:build": [
            { writes: [TODO], implement: QUESTION },
            { writes: [TEST_FILE, WORKS], ticks: TICK },
          ],
        },
      });
      withSetup(s, "venv");
      await s.build();
      expect([...(readSetupMark(await s.wt())?.files ?? [])].sort()).toEqual([".venv/bin/python", "build/out.bin"]);
      const q = s.db.query("SELECT id FROM task_question WHERE task = $t").get({ t: s.task }) as { id: number };
      expect(s.loop.answer(s.db, s.task, { version: s.t().version, answers: [{ question: q.id, choice: 0 }] }).status).toBe(202);
      await s.loop.idle(s.task);
      expect(s.part().state).toBe("self_reviewed");
      const cont = (s.runCalls().filter((c) => s.modeOf(c) === "build")[1] as Call).context["continue.md"] ?? "";
      expect(cont).toContain("- src/feature.ts");
      for (const p of [".venv", "build/out.bin", "made by setup"]) expect(cont).not.toContain(p);
      const paths = Array.from({ length: CONTINUE_PATHS_MAX + 5 }, (_, i) => `f${i}.ts`);
      const many = continueFile({ commits: [], stat: "", ticked: [], open: [], summary: null, notes: [], paths }).text;
      expect(many).toContain(`- f${CONTINUE_PATHS_MAX - 1}.ts\n- and 5 more\n`);
      expect(many).not.toContain(`- f${CONTINUE_PATHS_MAX}.ts`);
    },
    SLOW,
  );

  test(
    "setup output stays out of every commit and each later commit row names it; Claude's new files go in; Run setup again runs it",
    async () => {
      const s = await setup();
      withSetup(s, "venv");
      await s.build();
      expect(s.part().state).toBe("self_reviewed");
      expect(setups(s)).toBe(1);
      const w = await s.wt();
      const files = (await git([`--git-dir=${w.admin}`, "log", "--name-only", "--format=", `${s.base}..HEAD`], { env: w.env }))
        .split("\n")
        .filter(Boolean);
      expect([...new Set(files)].sort()).toEqual(["src/feature.ts", "tests/feature.test.ts"]);
      expect(existsSync(join(w.repo, ".venv", "bin", "python")) && existsSync(join(w.repo, "build", "out.bin"))).toBe(true);
      const note = "Not committed: 2 new files that Claude did not write (.venv/, build/).";
      const commits = s.steps().filter((x) => x.kind === "commit");
      expect(commits.map((x) => [x.item, (JSON.parse(x.detail_json).notes as string[]).includes(note)])).toEqual([["build", true]]);
      // "Run setup again" through the route (ps5-plan.md D2: the resume option setup with the part): 202, 409 while it runs, then a
      // second setup row.
      const SESSION = "s".repeat(64);
      const ORIGIN = "http://127.0.0.1:7317";
      const app = createApp({ port: 7317, token: SESSION, live: s.live, settings: s.settings, review: s.jobs });
      const call = async (body: { version: number }) => {
        const res = await app.request(`${ORIGIN}/api/tasks/${s.task}/resume`, {
          method: "POST",
          headers: { host: "127.0.0.1:7317", origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" },
          body: JSON.stringify({ ...body, option: "setup", part: s.part().id }),
        });
        return { status: res.status, body: (await res.json()) as TaskDto & { error?: string } };
      };
      const setupRows = () => s.flow().filter((x) => x.startsWith("check:setup:"));
      expect(taskDto(s.db, s.t()).canSetup).toBe(true);
      const first = await call({ version: s.t().version });
      expect(first.status).toBe(202);
      expect((await call({ version: first.body.version })).body.error).toBe("Claude or the checks are working.");
      await until(() => setupRows().length === 2 && !setupRows().includes("check:setup:running"));
      expect(setupRows()).toEqual(["check:setup:ok", "check:setup:ok"]);
      expect(setups(s)).toBe(2);
      // A red setup blocks with its reason. A green run ends that reason. The driver of the route ends with the base check, so a
      // click right after a run can still get 409.
      const again = async () => {
        for (let k = 0; k < 200; k++) {
          const x = await call({ version: s.t().version });
          if (x.status !== 409) return x;
          await Bun.sleep(100);
        }
        throw new Error("The setup route stayed busy.");
      };
      writeFileSync(join(s.root, "setup-mode.txt"), "fail");
      expect((await again()).status).toBe(202);
      await until(() => s.blocked() !== null);
      expect(s.blocked()?.text).toBe("Needs you: the setup commands of part 1 failed. See why.");
      expect(setups(s)).toBe(3);
      writeFileSync(join(s.root, "setup-mode.txt"), "ok");
      expect((await again()).status).toBe(202);
      await until(() => setups(s) === 4 && s.blocked() === null && !setupRows().includes("check:setup:running"));
      expect(s.part().state).toBe("self_reviewed");
    },
    SLOW,
  );

  test(
    "a green Run setup again after a red setup in the build lets the build go on to the own review",
    async () => {
      const s = await setup();
      withSetup(s, "venv");
      writeFileSync(join(s.root, "setup-mode.txt"), "fail");
      await s.build();
      expect(s.blocked()?.text).toBe("Needs you: the setup commands of part 1 failed. See why.");
      expect(s.part().state).toBe("implementing");
      expect(s.flow()).toEqual(["check:setup:failed"]);
      writeFileSync(join(s.root, "setup-mode.txt"), "ok");
      expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "setup", part: s.part().id }).status).toBe(202);
      await until(() => setups(s) === 2 && s.blocked() === null && !s.loop.running(s.task));
      expect(s.flow().slice(0, 2)).toEqual(["check:setup:failed", "check:setup:ok"]);
      expect(s.flow()).toContain("review:review:ok");
      expect(s.part().state).toBe("self_reviewed");
      expect(s.t().state).toBe("implementing");
    },
    SLOW,
  );

  test(
    "a red setup with a Windows file lock error adds the hint on a win32 host only",
    async () => {
      const lock =
        ' Windows refused access to a file. Antivirus or another program can hold new files for a short time. Click "Run setup again".';
      const win = await setup({ platform: "win32" });
      withSetup(win, "venv");
      writeFileSync(join(win.root, "setup-mode.txt"), "lock");
      await win.build();
      expect(win.blocked()?.text).toBe(`Needs you: the setup commands of part 1 failed. See why.${lock}`);
      writeFileSync(join(win.root, "setup-mode.txt"), "fail");
      expect(win.loop.resume(win.db, win.task, { version: win.t().version, option: "setup", part: win.part().id }).status).toBe(202);
      await until(() => setups(win) === 2 && !win.loop.running(win.task));
      expect(win.blocked()?.text).toBe("Needs you: the setup commands of part 1 failed. See why.");
      const linux = await setup({ platform: "linux" });
      withSetup(linux, "venv");
      writeFileSync(join(linux.root, "setup-mode.txt"), "lock");
      await linux.build();
      expect(linux.blocked()?.text).toBe("Needs you: the setup commands of part 1 failed. See why.");
    },
    SLOW,
  );

  test(
    "a setup command that reaches its time limit blocks red with the limit, and the step row keeps timedOut",
    async () => {
      const s = await setup();
      withSetup(s, "venv", [], 1);
      writeFileSync(join(s.root, "setup-mode.txt"), "hang");
      await s.build();
      expect(s.blocked()).toMatchObject({
        kind: "red",
        text: 'Needs you: the setup command "venv" of part 1 reached its time limit of 0.02 min.',
      });
      expect(s.flow()).toEqual(["check:setup:failed"]);
      const row = s.steps().find((x) => x.kind === "check") as { detail_json: string };
      expect(JSON.parse(row.detail_json).commands[0]).toMatchObject({ name: "venv", exit: null, timedOut: true, timeoutSec: 1 });
    },
    SLOW,
  );

  // ps5-plan.md D2 and section 5 (AC-B376): "Run setup again" is the resume option setup with part. It deletes the setup mark, so GO of
  // the part runs setup first. The refusals are those of the old route.
  test(
    "AC-B376: option setup on a built part runs GO setup, CLEAN and nothing else; 409 while it runs; the old refusals stay",
    async () => {
      const s = await setup();
      withSetup(s, "venv");
      await s.build();
      expect([s.part().state, setups(s)]).toEqual(["self_reviewed", 1]);
      const part = s.part().id;
      const again = () => s.loop.resume(s.db, s.task, { version: s.t().version, option: "setup", part });
      const at = s.phases.length;
      expect(again().status).toBe(202);
      expect(again()).toMatchObject({ status: 409, error: "Claude or the checks are working." });
      await s.loop.idle(s.task);
      expect([setups(s), s.part().state, s.blocked()]).toEqual([2, "self_reviewed", null]);
      expect(s.phases.slice(at).map((p) => `${p.event}>${p.to}`)).toEqual(["GO>setup", "CLEAN>idle"]);
      expect(s.flow().filter((x) => x.startsWith("check:setup:"))).toEqual(["check:setup:ok", "check:setup:ok"]);
      // The refusals: a part that is not there, a reason of this part that is no setup reason, a reason of another part, a part on hold,
      // and a repository with no setup command. None starts a driver.
      expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "setup", part: part + 50 })).toMatchObject({
        status: 404,
        error: "Part not found.",
      });
      const seed = (b: TaskBlocked | null) =>
        s.db
          .query("UPDATE task SET blocked_json = $b, version = version + 1 WHERE id = $id")
          .run({ id: s.task, b: b && JSON.stringify(b) });
      const own = s.steps().find((x) => x.kind === "check" && x.item === "checks") as Step;
      seed({ kind: "red", cause: "checks", step: own.id, text: "Needs you: red." });
      expect(again()).toMatchObject({ status: 409, error: "This part waits for you. Act on the first reason first." });
      seed({ kind: "error", cause: "app", step: null, part: part + 50, text: "Needs you: x." });
      expect(again()).toMatchObject({ status: 409, error: "Another part waits for you. Act on each reason first." });
      seed(null);
      const held: TaskBlocked = { kind: "held", step: null, part, text: "On hold." };
      s.db.query("UPDATE task_part SET blocked_json = $b WHERE id = $id").run({ id: part, b: JSON.stringify(held) });
      expect(again()).toMatchObject({ status: 409, error: "This part waits for you. Act on the first reason first." });
      s.db.query("UPDATE task_part SET blocked_json = NULL WHERE id = $id").run({ id: part });
      s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({ c: JSON.stringify([]) });
      expect(again()).toMatchObject({ status: 409, error: "This task has no setup command." });
      expect([setups(s), s.loop.running(s.task)]).toEqual([2, false]);
    },
    SLOW,
  );

  test(
    "AC-B376: option setup on a red setup of the part takes Continue: setup runs, the build goes on, and a Stop of that build stops the task",
    async () => {
      const s = await setup({ seq: { "implement:build": [{ hang: true }] } });
      withSetup(s, "venv");
      writeFileSync(join(s.root, "setup-mode.txt"), "fail");
      await s.build();
      expect([s.blocked()?.kind, s.blocked()?.cause]).toEqual(["red", "setup"]);
      writeFileSync(join(s.root, "setup-mode.txt"), "ok");
      expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "setup", part: s.part().id }).status).toBe(202);
      await until(() => s.flow().includes("implement:build:running"));
      expect([setups(s), s.blocked()]).toEqual([2, null]);
      expect(s.loop.stop(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect([s.t().state, s.t().stopped_from]).toEqual(["stopped", "implementing"]);
      // A stopped task refuses the option.
      expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "setup", part: s.part().id })).toMatchObject({
        status: 409,
        error: "The task is stopped.",
      });
    },
    SLOW,
  );

  test(
    "AC-B200: setup runs again when its list changes and after a reset that removed a setup file; a reset of Claude's files only does not run it",
    async () => {
      // Test-fix tries 1 and late-red stop the build at red/checks after each build or gate. Each fix run changes the file.
      const fix = (n: number) => ({ writes: [{ path: "repo/src/feature.ts", text: `export const feature = 'works ${n}';\n` }] });
      const s = await setup({ mode: "late-red", runLimits: { testFixTries: 1 }, seq: { "implement:fix": [1, 2, 3, 4].map(fix) } });
      withSetup(s, "ignored");
      // A Continue keeps checked work. For a reset, the newest fix row reads unchecked, as after a stop before its checks, so the
      // Continue rule resets the work (build-redesign.md section 2.2).
      const resume = async (reset = false) => {
        const fix = s
          .steps()
          .filter((x) => x.kind === "fix")
          .at(-1) as Step;
        if (reset)
          s.db
            .query("UPDATE task_step SET detail_json = json_set(detail_json, '$.checked', json('false')) WHERE id = $id")
            .run({ id: fix.id });
        expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
        await s.loop.idle(s.task);
      };
      const RED = "Needs you: the checks of part 1 stay red after 1 try.";
      await s.build();
      expect(s.blocked()?.text).toBe(RED);
      expect(setups(s)).toBe(1);
      // The reset removes a file that setup did not make: setup does not run.
      const junk = join((await s.wt()).repo, "junk.txt");
      writeFileSync(junk, "left by a stop\n");
      await resume(true);
      expect(existsSync(junk)).toBe(false);
      expect(s.blocked()?.text).toBe(RED);
      expect(setups(s)).toBe(1);
      // The new list runs setup, and it makes gen/made.txt, which git does not ignore.
      writeFileSync(join(s.root, "setup-extra.txt"), "1\n");
      withSetup(s, "ignored", ["v2"]);
      await resume();
      expect(s.blocked()?.text).toBe(RED);
      expect(setups(s)).toBe(2);
      expect(readSetupMark(await s.wt())?.files).toEqual(["gen/made.txt"]);
      // The reset removes gen/made.txt, so setup runs again.
      s.mode("feature");
      await resume(true);
      expect(setups(s)).toBe(3);
      expect(s.part().state).toBe("self_reviewed");
      expect(s.flow().filter((x) => x.startsWith("check:setup:"))).toEqual(["check:setup:ok", "check:setup:ok", "check:setup:ok"]);
    },
    SLOW,
  );

  test(
    "fix-setup-checks.md section 4.2: before the first Claude step, setup names the files of an earlier setup run that no mark names",
    async () => {
      const s = await setup();
      withSetup(s, "venv");
      writeFileSync(join(s.root, "setup-mode.txt"), "fail");
      await s.build();
      expect(s.flow().filter((x) => x.startsWith("implement:") || x.startsWith("check:"))).toEqual(["check:setup:failed"]);
      // An earlier setup run that the app cut: its files are there, and no mark names them.
      const w = await s.wt();
      rmSync(setupMark(w), { force: true });
      writeFileSync(join(w.repo, ".venv", "pyvenv.cfg"), "home = x\n");
      writeFileSync(join(s.root, "setup-mode.txt"), "ok");
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(setups(s)).toBe(2);
      expect(s.part().state).toBe("self_reviewed");
      const mark = readSetupMark(w);
      expect([...(mark?.files ?? [])].sort()).toEqual([".venv/bin/python", ".venv/pyvenv.cfg", "build/out.bin"]);
      expect(mark?.complete).toBe(true);
      const files = (await git([`--git-dir=${w.admin}`, "log", "--name-only", "--format=", `${s.base}..HEAD`], { env: w.env }))
        .split("\n")
        .filter(Boolean);
      expect(files).toContain("src/feature.ts");
      expect(files.filter((p) => p.startsWith(".venv/") || p.startsWith("build/"))).toEqual([]);
    },
    SLOW,
  );

  test(
    "fix-setup-checks.md section 4.2: after a Claude step, setup never names an older untracked file; the reset saves it in the patch",
    async () => {
      const s = await setup({ mode: "late-red", runLimits: { testFixTries: 1 } });
      await s.build();
      expect(s.blocked()?.text).toBe("Needs you: the checks of part 1 stay red after 1 try.");
      // A file that a Bash command of Claude wrote. No record names it, as for the files past BASH_FILES_MAX.
      const w = await s.wt();
      writeFileSync(join(w.repo, "notes.txt"), "Claude's notes\n");
      withSetup(s, "venv");
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(setups(s)).toBe(1);
      const mark = readSetupMark(w);
      expect([...(mark?.files ?? [])].sort()).toEqual([".venv/bin/python", "build/out.bin"]);
      expect(mark?.complete).toBe(false);
      expect(existsSync(join(w.repo, "notes.txt"))).toBe(true);
      // A reset: the newest fix row reads unchecked, so Continue saves the work in its patch and goes back to the last commit.
      const fix = s
        .steps()
        .filter((x) => x.kind === "fix")
        .at(-1) as Step;
      s.db.query("UPDATE task_step SET detail_json = json_set(detail_json, '$.checked', json('false')) WHERE id = $id").run({ id: fix.id });
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      const patch = readFileSync(join(w.dir, "..", "patches", `${fix.id}.patch`), "utf8");
      expect(patch).toContain("Claude's notes");
      expect(patch).not.toContain(".venv");
      expect(patch).not.toContain("build/out.bin");
      expect(existsSync(join(w.repo, "notes.txt"))).toBe(false);
      // The reset removed the setup files too, so setup ran again.
      expect(setups(s)).toBe(2);
    },
    SLOW,
  );

  test(
    "CHECK_STOPS: Run setup again on a check_env stop of an implementing part keeps Claude's work, runs setup and the checks, and no fix run",
    async () => {
      const s = await setup({ seq: { "implement:build": [{ writes: [TEST_FILE, WORKS], ticks: TICK }] } });
      // The setup makes TOOL, a copy of bun that git does not ignore, only once tool-on.txt exists. The check runs check.ts with TOOL.
      const tool = process.platform === "win32" ? ".venv/bin/tool.exe" : ".venv/bin/tool";
      const script = join(s.root, "tool-setup.ts");
      writeFileSync(
        script,
        `import { appendFileSync, copyFileSync, existsSync, mkdirSync } from "node:fs";\nimport { join } from "node:path";\nappendFileSync(join(import.meta.dir, "setups.log"), "run\\n");\nif (existsSync(join(import.meta.dir, "tool-on.txt"))) {\n  mkdirSync(".venv/bin", { recursive: true });\n  copyFileSync(process.execPath, ${JSON.stringify(tool)});\n}\n`,
      );
      const commands = [
        { id: "s", name: "venv", kind: "setup", argv: [process.execPath, script], timeoutSec: 60 },
        { id: "t", name: "test", kind: "test", argv: [tool, join(s.root, "check.ts")], timeoutSec: 60 },
      ];
      s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({ c: JSON.stringify(commands) });
      await s.build();
      expect(s.blocked()).toMatchObject({ kind: "red", cause: "check_env" });
      const row = s.steps().find((x) => x.id === s.blocked()?.step) as Step;
      expect([row.kind, JSON.parse(row.detail_json).commands[0].notRun]).toEqual(["check", `Not found: ${tool}`]);
      expect(s.flow().filter((x) => x.startsWith("commit:build"))).toEqual([]);
      writeFileSync(join(s.root, "tool-on.txt"), "1\n");
      expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "setup", part: s.part().id }).status).toBe(202);
      await s.loop.idle(s.task);
      expect(setups(s)).toBe(2);
      expect(s.blocked()).toBeNull();
      expect(s.part().state).toBe("self_reviewed");
      expect(s.runCalls().filter((c) => s.modeOf(c) === "fix")).toEqual([]);
      const w = await s.wt();
      expect(existsSync(join(w.dir, "..", "patches"))).toBe(false);
      const files = (await git([`--git-dir=${w.admin}`, "log", "--name-only", "--format=", `${s.base}..HEAD`], { env: w.env }))
        .split("\n")
        .filter(Boolean);
      expect(files).toContain("src/feature.ts");
      expect(files).toContain("tests/feature.test.ts");
      expect(files.filter((p) => p.startsWith(".venv/"))).toEqual([]);
    },
    SLOW,
  );

  // The fix step of the own review runs until its cancel the first `hangs` times.
  const stopInReview = async (hangs: number, withSetupList = false) => {
    const s = await setup({
      seq: {
        "implement:build": [{ writes: [TEST_FILE, WORKS], ticks: TICK }],
        "implement:fix": [...Array.from({ length: hangs }, () => ({ hang: true })), { writes: [FIXED] }],
        review: [{ review: review([point("major")]) }, { review: CLEAN }],
      },
    });
    if (withSetupList) withSetup(s, "ignored");
    const stop = async () => {
      expect(s.loop.stop(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(s.t().state).toBe("stopped");
    };
    s.loop.build(s.db, s.task);
    await until(() => fixes(s) === 1);
    await stop();
    return { s, stop };
  };
  const count = (s: Awaited<ReturnType<typeof setup>>, row: string) => s.flow().filter((x) => x.startsWith(row)).length;
  // The fix runs that reached the CLI. A seq entry counts only those.
  const fixes = (s: Awaited<ReturnType<typeof setup>>) => s.runCalls().filter((c) => s.modeOf(c) === "fix").length;

  test(
    "AC-B198, AC-B199: Continue after a stop in the own review runs no final checks and no review run; a changed command list runs the checks",
    async () => {
      const { s, stop } = await stopInReview(2);
      expect([count(s, "check:checks:"), count(s, "review:review:")]).toEqual([1, 1]);
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await until(() => fixes(s) === 2);
      await stop();
      expect([count(s, "check:checks:"), count(s, "review:review:")]).toEqual([1, 1]);
      // The critic ran once before the own review (part-session.md section 2.7).
      expect(s.runCalls().filter((c) => s.modeOf(c) === "review").length).toBe(2);
      const step = s.steps().find((x) => x.kind === "check" && x.item === "checks") as Step;
      expect(JSON.parse(step.detail_json)).toMatchObject({
        head: expect.stringMatching(/^[0-9a-f]{40}$/),
        commandsHash: expect.any(String),
      });
      // A new time limit of the test command changes the list, so the final checks run again. The review of this head stays.
      const commands = JSON.parse(
        (s.db.query("SELECT commands_json FROM repo_task_settings").get() as { commands_json: string }).commands_json,
      ) as { timeoutSec: number }[];
      s.db
        .query("UPDATE repo_task_settings SET commands_json = $c")
        .run({ c: JSON.stringify(commands.map((c) => ({ ...c, timeoutSec: 61 }))) });
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(s.part().state).toBe("self_reviewed");
      // The new list runs the gate once; the gate of the judging run runs the checks again.
      expect(count(s, "check:checks:")).toBe(3);
      expect(s.flow().slice(-6)).toEqual([
        "fix:review:cancelled",
        "check:checks:ok",
        "fix:review:ok",
        "check:checks:ok",
        "commit:review:ok",
        "review:review:ok",
      ]);
      expect(s.runCalls().filter((c) => s.modeOf(c) === "review").length).toBe(3);
    },
    SLOW,
  );

  test(
    "AC-B199: a change in the worktree makes the final checks run again",
    async () => {
      const { s } = await stopInReview(1, true);
      expect(setups(s)).toBe(1);
      // The new setup list fails on Continue, so the build waits. Run setup again then goes on without a reset.
      writeFileSync(join(s.root, "setup-mode.txt"), "fail");
      withSetup(s, "ignored", ["v2"]);
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(s.blocked()?.text).toBe("Needs you: the setup commands of part 1 failed. See why.");
      writeFileSync(join((await s.wt()).repo, "left.txt"), "a change\n");
      writeFileSync(join(s.root, "setup-mode.txt"), "ok");
      expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "setup", part: s.part().id }).status).toBe(202);
      await until(() => !s.loop.running(s.task));
      expect(s.part().state).toBe("self_reviewed");
      // The change runs the gate once, and the gate of the judging run runs the checks again.
      expect(count(s, "check:checks:")).toBe(3);
    },
    SLOW,
  );
});

// The build command of these tests rewrites each tracked file of its argv on each run, as a build rewrites a build stamp header.
// stamp-off.txt turns the rewrite off. The setup command writes README.md, which the base tracks, with the same bytes on each run.
const STAMP = `import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = import.meta.dir;
if (process.argv[2] === "setup") {
  appendFileSync(join(dir, "setups.log"), "run\\n");
  writeFileSync("README.md", "configured\\n");
} else if (!existsSync(join(dir, "stamp-off.txt")))
  for (const p of process.argv.slice(2)) writeFileSync(p, "// built " + Date.now() + " " + Math.random() + "\\n");
`;

describe("tracked files that the commands change stay out of the commit (fix-setup-checks.md section 4)", () => {
  const BASE_STAMP = "// stamp 0\n";
  const PLAN = { verdict: "pushback" as const, why: "plan", reason: "The plan keeps a fixed value.", cite: "spec/card.md#Feature" };
  const NOTE = (paths: string[]) =>
    `Not committed: ${paths.length} ${paths.length === 1 ? "file" : "files"} that your setup or check commands changed (${paths.join(", ")}).`;
  const withStamp = (s: Awaited<ReturnType<typeof setup>>, paths = ["stamp.h"], withSetup = false) => {
    writeFileSync(join(s.root, "stamp.ts"), STAMP);
    const bun = (args: string[]) => [process.execPath, join(s.root, "stamp.ts"), ...args];
    const commands = [
      ...(withSetup ? [{ id: "s", name: "configure", kind: "setup", argv: bun(["setup"]), timeoutSec: 60 }] : []),
      { id: "b", name: "stamp", kind: "build", argv: bun(paths), timeoutSec: 60 },
      { id: "t", name: "test", kind: "test", argv: [process.execPath, join(s.root, "check.ts")], timeoutSec: 60 },
    ];
    s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({ c: JSON.stringify(commands) });
  };
  const atHead = async (s: Awaited<ReturnType<typeof setup>>, p: string) => {
    const w = await s.wt();
    return git([`--git-dir=${w.admin}`, "show", `HEAD:${p}`], { env: w.env });
  };
  const detail = (x: Step) => JSON.parse(x.detail_json) as { made: string[]; notes: string[]; dirtyBefore: string[] };
  const commitRows = (s: Awaited<ReturnType<typeof setup>>, item = "build") =>
    s.steps().filter((x) => x.kind === "commit" && x.item === item);

  test(
    "a check that rewrites a tracked stamp leaves it on disk and out of the commit with the note; the guard checks and dirtyBefore ignore it",
    async () => {
      const s = await setup({
        main: { "stamp.h": BASE_STAMP },
        seq: {
          "implement:build": [{ writes: [TEST_FILE, WORKS], ticks: TICK }],
          review: [{ review: review([point("blocker")]) }],
          "implement:fix": [{ pointVerdicts: [PLAN] }],
        },
      });
      withStamp(s);
      await s.build();
      expect(s.blocked()).toMatchObject({ kind: "question", cause: "claude" });
      expect(
        s
          .steps()
          .filter((x) => x.kind === "check")
          .map((x) => detail(x).made),
      ).toEqual([["stamp.h"], []]);
      expect(detail(commitRows(s)[0] as Step).notes).toContain(NOTE(["stamp.h"]));
      expect(await atHead(s, "stamp.h")).toBe(BASE_STAMP);
      const w = await s.wt();
      expect(readFileSync(join(w.repo, "stamp.h"), "utf8")).toStartWith("// built ");
      expect(await status(w)).toEqual([{ xy: " M", path: "stamp.h" }]);
      // The judging run changed no file. Its gate runs no command, because only the stamp is dirty.
      const flow = s.flow();
      expect(flow.slice(flow.indexOf("fix:review:ok"))).toEqual(["fix:review:ok"]);
      expect(s.phases.slice(-2).map((p) => `${p.event}>${p.to}`)).toEqual(["RUN_DONE>checking", "CHECKS_GREEN>idle"]);
      expect(detail(s.steps().find((x) => x.kind === "fix" && x.item === "review") as Step).dirtyBefore).toEqual([]);
    },
    SLOW,
  );

  test(
    "a file that Claude wrote and a check rewrote goes in with the check's bytes; a Bash rewrite and a Bash delete go in; the stamp stays out",
    async () => {
      const s = await setup({
        main: { "stamp.h": BASE_STAMP, "gen/version.h": "// version 0\n" },
        seq: {
          "implement:build": [
            {
              writes: [TEST_FILE, WORKS, { path: "repo/gen/version.h", text: "// version 1\n" }],
              ticks: TICK,
              bash: [
                { command: "sed -i s/1/2/ src/app.ts", files: [{ path: "repo/src/app.ts", text: "export const app = 2;\n" }], output: "" },
                { command: "rm README.md", run: [[process.execPath, "-e", "require('node:fs').rmSync('repo/README.md')"]], output: "" },
              ],
            },
          ],
        },
      });
      s.db.run("UPDATE repo_task_settings SET shell_mode = 'unrestricted'");
      withStamp(s, ["stamp.h", "gen/version.h"]);
      await s.build();
      expect([s.part().state, s.blocked()]).toEqual(["self_reviewed", null]);
      const base = s.steps().find((x) => x.kind === "check" && x.item === "base") as Step;
      expect(detail(base).made).toEqual(["gen/version.h", "stamp.h"]);
      const w = await s.wt();
      const shown = (await git([`--git-dir=${w.admin}`, "show", "--name-status", "--format=", "HEAD"], { env: w.env })).trim().split("\n");
      expect(shown).toEqual(expect.arrayContaining(["D\tREADME.md", "M\tgen/version.h", "M\tsrc/app.ts", "A\tsrc/feature.ts"]));
      expect(shown.some((l) => l.endsWith("stamp.h"))).toBe(false);
      // fix-setup-checks.md section 4.2, Limits: the commit holds the bytes of the check that ran after Claude's Write.
      expect(await atHead(s, "gen/version.h")).toStartWith("// built ");
      expect(await atHead(s, "src/app.ts")).toBe("export const app = 2;\n");
      expect(await atHead(s, "stamp.h")).toBe(BASE_STAMP);
      expect(detail(commitRows(s)[0] as Step).notes).toContain(NOTE(["stamp.h"]));
      expect(await status(w)).toEqual([{ xy: " M", path: "stamp.h" }]);
    },
    SLOW,
  );

  test(
    "a Claude Bash rewrite of the stamp after the baseline stays out; continue.md and its diff leave the stamp out",
    async () => {
      const make = { command: "make", files: [{ path: "repo/stamp.h", text: "// built by bash\n" }], output: "" };
      const s = await setup({
        main: { "stamp.h": BASE_STAMP },
        sessionGates: { resume: false, live: true, resolve: false },
        seq: {
          "implement:build": [
            { writes: [TODO], implement: QUESTION, bash: [make] },
            { writes: [TEST_FILE, WORKS], ticks: TICK },
          ],
        },
      });
      s.db.run("UPDATE repo_task_settings SET shell_mode = 'unrestricted'");
      withStamp(s);
      await s.build();
      const w = await s.wt();
      expect(readFileSync(join(w.repo, "stamp.h"), "utf8")).toBe("// built by bash\n");
      const q = s.db.query("SELECT id FROM task_question WHERE task = $t").get({ t: s.task }) as { id: number };
      expect(s.loop.answer(s.db, s.task, { version: s.t().version, answers: [{ question: q.id, choice: 0 }] }).status).toBe(202);
      await s.loop.idle(s.task);
      expect([s.part().state, s.blocked()]).toEqual(["self_reviewed", null]);
      const second = s.runCalls().filter((c) => s.modeOf(c) === "build")[1] as Call;
      expect(second.context["continue.md"]).toContain("- src/feature.ts");
      expect(second.context["continue.md"]).not.toContain("stamp.h");
      expect(second.context["continue-diff.md"]).toContain("src/feature.ts");
      expect(second.context["continue-diff.md"]).not.toContain("stamp.h");
      const builds = s.steps().filter((x) => x.kind === "implement");
      expect(detail(builds[1] as Step).dirtyBefore).toEqual(["src/feature.ts"]);
      expect(await atHead(s, "stamp.h")).toBe(BASE_STAMP);
      expect(detail(commitRows(s)[0] as Step).notes).toContain(NOTE(["stamp.h"]));
    },
    SLOW,
  );

  test(
    "Start again resets the set, so a Bash rewrite goes in; setup that changed a tracked path runs again after the reset and stays out",
    async () => {
      const make = { command: "make", files: [{ path: "repo/stamp.h", text: "// built by bash\n" }], output: "" };
      const s = await setup({
        main: { "stamp.h": BASE_STAMP },
        seq: {
          "implement:build": [
            { writes: [TEST_FILE, WORKS], ticks: TICK },
            { writes: [TEST_FILE, WORKS], ticks: TICK, bash: [make] },
          ],
        },
      });
      s.db.run("UPDATE repo_task_settings SET shell_mode = 'unrestricted'");
      withStamp(s, ["stamp.h"], true);
      const setups = () => readFileSync(join(s.root, "setups.log"), "utf8").split("\n").filter(Boolean).length;
      await s.build();
      expect([s.part().state, s.blocked()]).toEqual(["self_reviewed", null]);
      expect(readSetupMark(await s.wt())?.changed).toEqual(["README.md"]);
      expect(detail(commitRows(s)[0] as Step).notes).toContain(NOTE(["README.md", "stamp.h"]));
      expect(setups()).toBe(1);
      // Run setup again writes the same bytes, so its own made is empty. The mark still names README.md, so a reset runs setup again.
      expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "setup", part: s.part().id }).status).toBe(202);
      await until(() => !s.loop.running(s.task));
      expect(setups()).toBe(2);
      expect(
        detail(
          s
            .steps()
            .filter((x) => x.item === "setup")
            .at(-1) as Step,
        ).made,
      ).toEqual([]);
      expect(readSetupMark(await s.wt())?.changed).toEqual(["README.md"]);
      // After the restart mark, no check rewrites the stamp. Only Claude's Bash command does.
      writeFileSync(join(s.root, "stamp-off.txt"), "1\n");
      expect((await s.loop.restart(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(200);
      await s.loop.idle(s.task);
      expect([s.part().state, s.blocked()]).toEqual(["self_reviewed", null]);
      expect(setups()).toBe(3);
      expect(s.flow().filter((x) => x.startsWith("check:setup:"))).toEqual(["check:setup:ok", "check:setup:ok", "check:setup:ok"]);
      expect(await atHead(s, "stamp.h")).toBe("// built by bash\n");
      expect(await atHead(s, "README.md")).not.toBe("configured\n");
      const last = commitRows(s).at(-1) as Step;
      expect(detail(last).notes).toContain(NOTE(["README.md"]));
      expect(readFileSync(join((await s.wt()).repo, "README.md"), "utf8")).toBe("configured\n");
    },
    SLOW,
  );

  test(
    "a lock file that a Claude Bash install changed goes in, also when a check rewrites it later: a path dirty before a check is never command-made",
    async () => {
      const install = { command: "bun install", files: [{ path: "repo/deps.lock", text: "resolved left-pad 1\n" }], output: "" };
      const s = await setup({
        main: { "deps.txt": "none\n", "deps.lock": "resolved none\n" },
        seq: {
          "implement:build": [{ writes: [TEST_FILE, WORKS, { path: "repo/deps.txt", text: "left-pad\n" }], ticks: TICK, bash: [install] }],
        },
      });
      s.db.run("UPDATE repo_task_settings SET shell_mode = 'unrestricted'");
      // The build resolves the lock file again when the manifest names a new package, as a package tool does.
      const lock = `import { readFileSync, writeFileSync } from "node:fs";
if (readFileSync("deps.txt", "utf8").includes("left-pad")) writeFileSync("deps.lock", "resolved left-pad " + Math.random() + "\\n");
`;
      writeFileSync(join(s.root, "lock.ts"), lock);
      const commands = [
        { id: "b", name: "lock", kind: "build", argv: [process.execPath, join(s.root, "lock.ts")], timeoutSec: 60 },
        { id: "t", name: "test", kind: "test", argv: [process.execPath, join(s.root, "check.ts")], timeoutSec: 60 },
      ];
      s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({ c: JSON.stringify(commands) });
      await s.build();
      expect([s.part().state, s.blocked()]).toEqual(["self_reviewed", null]);
      expect(
        s
          .steps()
          .filter((x) => x.kind === "check")
          .map((x) => detail(x).made),
      ).toEqual([[], []]);
      expect(await atHead(s, "deps.txt")).toBe("left-pad\n");
      expect(await atHead(s, "deps.lock")).toStartWith("resolved left-pad ");
      expect(detail(commitRows(s)[0] as Step).notes.some((n) => n.includes("setup or check commands"))).toBe(false);
      expect(await status(await s.wt())).toEqual([]);
    },
    SLOW,
  );

  test(
    "a reset saves no command-made path in its patch, and the continue-diff.md of the next run leaves the stamp out",
    async () => {
      const fix = (n: number) => ({ writes: [{ path: "repo/src/feature.ts", text: `export const feature = 'works ${n}';\n` }] });
      const s = await setup({
        main: { "stamp.h": BASE_STAMP },
        mode: "late-red",
        runLimits: { testFixTries: 1 },
        seq: { "implement:fix": [1, 2, 3, 4].map(fix) },
      });
      withStamp(s);
      await s.build();
      expect(s.blocked()?.text).toBe("Needs you: the checks of part 1 stay red after 1 try.");
      expect(readFileSync(join((await s.wt()).repo, "stamp.h"), "utf8")).toStartWith("// built ");
      // The newest fix row reads unchecked, as after a stop before its checks, so the Continue rule resets the work.
      const last = s
        .steps()
        .filter((x) => x.kind === "fix")
        .at(-1) as Step;
      s.db
        .query("UPDATE task_step SET detail_json = json_set(detail_json, '$.checked', json('false')) WHERE id = $id")
        .run({ id: last.id });
      const before = s.runCalls().length;
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      const name = JSON.parse((s.steps().find((x) => x.id === last.id) as Step).detail_json).patch as string;
      const patch = readFileSync(join(dirname(patchFile(s.dataDir, s.db, s.task, last.id)), name), "utf8");
      expect(patch).toContain("diff --git a/src/feature.ts b/src/feature.ts");
      expect(patch).not.toContain("stamp.h");
      const next = s.runCalls()[before] as Call;
      expect(next.context["continue-diff.md"]).toContain("src/feature.ts");
      expect(next.context["continue-diff.md"]).not.toContain("stamp.h");
    },
    SLOW,
  );

  test(
    "a reset saves no new untracked file of a check in its patch; Claude's files stay, also a check file that a run with no stored written edited",
    async () => {
      // The build writes out/app.obj on each run and out/gen.ts once, as a code generator does. .gitignore lists neither.
      const OUT = `import { existsSync, mkdirSync, writeFileSync } from "node:fs";
mkdirSync("out", { recursive: true });
writeFileSync("out/app.obj", "obj " + Math.random() + "\\n");
if (!existsSync("out/gen.ts")) writeFileSync("out/gen.ts", "// generated\\n");
`;
      const fix = (n: number) => ({
        writes: [
          { path: "repo/src/feature.ts", text: `export const feature = 'works ${n}';\n` },
          { path: "repo/src/extra.ts", text: `export const extra = ${n};\n` },
          { path: "repo/out/gen.ts", text: `// edited by claude ${n}\n` },
        ],
      });
      const s = await setup({ mode: "late-red", runLimits: { testFixTries: 1 }, seq: { "implement:fix": [1, 2, 3, 4].map(fix) } });
      writeFileSync(join(s.root, "out.ts"), OUT);
      const commands = [
        { id: "b", name: "out", kind: "build", argv: [process.execPath, join(s.root, "out.ts")], timeoutSec: 60 },
        { id: "t", name: "test", kind: "test", argv: [process.execPath, join(s.root, "check.ts")], timeoutSec: 60 },
      ];
      s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({ c: JSON.stringify(commands) });
      await s.build();
      expect(s.blocked()?.text).toBe("Needs you: the checks of part 1 stay red after 1 try.");
      const repo = (await s.wt()).repo;
      expect(existsSync(join(repo, "out", "app.obj"))).toBe(true);
      expect(readFileSync(join(repo, "out", "gen.ts"), "utf8")).toBe("// edited by claude 1\n");
      const base = s.steps().find((x) => x.kind === "check" && x.item === "base") as Step;
      expect((JSON.parse(base.detail_json) as { madeNew: string[] }).madeNew.sort()).toEqual(["out/app.obj", "out/gen.ts"]);
      // Each Claude row reads as one that an app restart cut and whose check failed: it stored no written (implement.ts keepCut). Only
      // the tool calls of the runs name their files. The newest fix row reads unchecked, so the Continue rule resets the work.
      s.db
        .query(
          "UPDATE task_step SET detail_json = json_set(detail_json, '$.written', json('[]')) WHERE task = $t AND kind IN ('implement', 'fix')",
        )
        .run({ t: s.task });
      const last = s
        .steps()
        .filter((x) => x.kind === "fix")
        .at(-1) as Step;
      s.db
        .query("UPDATE task_step SET detail_json = json_set(detail_json, '$.checked', json('false')) WHERE id = $id")
        .run({ id: last.id });
      const before = s.runCalls().length;
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      const name = JSON.parse((s.steps().find((x) => x.id === last.id) as Step).detail_json).patch as string;
      const patch = readFileSync(join(dirname(patchFile(s.dataDir, s.db, s.task, last.id)), name), "utf8");
      expect(patch).toContain("diff --git a/src/feature.ts b/src/feature.ts");
      expect(patch).toContain("diff --git a/src/extra.ts b/src/extra.ts");
      expect(patch).toContain("diff --git a/out/gen.ts b/out/gen.ts");
      expect(patch).toContain("+// edited by claude 1");
      expect(patch).not.toContain("out/app.obj");
      const next = s.runCalls()[before] as Call;
      expect(next.context["step.md"]).toContain("The app reset the work of the last run. ./context/continue-diff.md holds it as a patch.");
      expect(next.context["continue-diff.md"]).toContain("diff --git a/src/extra.ts b/src/extra.ts");
      expect(next.context["continue-diff.md"]).toContain("diff --git a/out/gen.ts b/out/gen.ts");
      expect(next.context["continue-diff.md"]).not.toContain("out/app.obj");
    },
    SLOW,
  );

  test("mainPath: a Write or Edit target in each stream form names the file from the main repository root", () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-fs2-path-")));
    dirs.push(dir);
    const wt = { dir, repo: join(dir, "repo") };
    expect(mainPath(wt, "repo/src/x.ts")).toBe("src/x.ts");
    expect(mainPath(wt, "./repo/src/x.ts")).toBe("src/x.ts");
    expect(mainPath(wt, join(dir, "repo", "src", "x.ts"))).toBe("src/x.ts");
    expect(mainPath(wt, "repo/lib/lib.c")).toBe("lib/lib.c");
    // An added repository sits beside repo/, so its path from the main root starts with ../ as in dirty().
    expect(mainPath(wt, "lib/x.c")).toBe("../lib/x.c");
    expect(mainPath(wt, "../outside.txt")).toBeNull();
    if (process.platform === "win32") {
      // The real CLI streams an absolute Windows target: a drive letter and backslashes, in any case, also with \\?\ in front.
      const win = join(dir, "repo", "src", "x.ts");
      const drive = win[0] as string;
      const flip = (drive === drive.toUpperCase() ? drive.toLowerCase() : drive.toUpperCase()) + win.slice(1);
      expect(win).toMatch(/^[A-Za-z]:\\/);
      expect(mainPath(wt, flip)).toBe("src/x.ts");
      expect(mainPath(wt, win.replaceAll("\\", "/"))).toBe("src/x.ts");
      expect(mainPath(wt, `\\\\?\\${win}`)).toBe("src/x.ts");
      expect(mainPath(wt, `//?/${win.replaceAll("\\", "/")}`)).toBe("src/x.ts");
    }
  });

  test("madeSet: check rows after the restart mark, less the Write and Edit targets in any form and case", () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-fs2-set-")));
    dirs.push(dir);
    const wt = { dir, repo: join(dir, "repo") };
    const db = new Database(":memory:");
    cleanup.push(() => db.close());
    db.run("CREATE TABLE task_step (id INTEGER PRIMARY KEY, part INTEGER, kind TEXT, item TEXT, detail_json TEXT)");
    const row = db.query("INSERT INTO task_step (part, kind, item, detail_json) VALUES (1, $kind, $item, $d)");
    row.run({ kind: "check", item: "base", d: JSON.stringify({ made: ["old.h"] }) });
    row.run({ kind: "commit", item: "restart", d: "{}" });
    row.run({ kind: "check", item: "base", d: JSON.stringify({ made: ["stamp.h", "src/App.ts", "lib/lib.c"] }) });
    const abs = join(dir, "repo", "src", "app.ts");
    row.run({ kind: "implement", item: "build", d: JSON.stringify({ written: [abs, "./repo/lib/lib.c"] }) });
    row.run({ kind: "check", item: "base", d: JSON.stringify({ made: ["other.h"] }) });
    expect([...madeSet(db, 1, wt)].sort()).toEqual(["other.h", "stamp.h"]);
    expect([...madeSet(db, 2, wt)]).toEqual([]);
  });

  test("madeSet untracked: madeNew joins the set; a Write or Edit leaves it, also a call of a run with no written and of the running step", () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-fs6-set-")));
    dirs.push(dir);
    const wt = { dir, repo: join(dir, "repo") };
    const db = new Database(":memory:");
    cleanup.push(() => db.close());
    db.run("CREATE TABLE task_step (id INTEGER PRIMARY KEY, part INTEGER, kind TEXT, item TEXT, run INTEGER, detail_json TEXT)");
    db.run("CREATE TABLE run_event (run INTEGER, tool TEXT, target TEXT, status TEXT)");
    const row = db.query("INSERT INTO task_step (part, kind, item, run, detail_json) VALUES (1, $kind, $item, $run, $d)");
    const NEW = ["out/app.obj", "out/gen.ts", "out/Cut.ts", "out/run.ts"];
    row.run({ kind: "check", item: "base", run: null, d: JSON.stringify({ made: [], madeNew: ["out/old.obj"] }) });
    row.run({ kind: "commit", item: "restart", run: null, d: "{}" });
    row.run({ kind: "check", item: "base", run: null, d: JSON.stringify({ made: ["stamp.h"], madeNew: NEW }) });
    const all = (o?: Parameters<typeof madeSet>[3]) => [...madeSet(db, 1, wt, o)].sort();
    expect(all()).toEqual(["stamp.h"]);
    expect(all({ untracked: true })).toEqual([...NEW, "stamp.h"].sort());
    // A later Write reclaims out/gen.ts as Claude's file.
    row.run({ kind: "fix", item: "checks", run: 6, d: JSON.stringify({ written: ["./repo/out/gen.ts"] }) });
    // A run with no stored written: its Edit call has no result, and its target has another case. A Read call reclaims nothing.
    row.run({ kind: "implement", item: "build", run: 7, d: "{}" });
    db.run(
      "INSERT INTO run_event (run, tool, target, status) VALUES (7, 'Edit', 'repo/out/cut.ts', 'running'), (7, 'Read', 'repo/out/app.obj', 'ok')",
    );
    expect(all({ untracked: true })).toEqual(["out/app.obj", "out/run.ts", "stamp.h"]);
    expect(all({ untracked: true, written: [join(dir, "repo", "out", "run.ts")] })).toEqual(["out/app.obj", "stamp.h"]);
    // The commits keep the set of before: the tool calls do not count there.
    expect(all()).toEqual(["stamp.h"]);
  });

  test("dropFiles: the saved patch loses the sections of the given paths, also a path that git quotes", async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-fs2-patch-")));
    dirs.push(dir);
    const empty = join(dir, "empty.gitconfig");
    writeFileSync(empty, "");
    const env = { ...gitEnv(empty), ...IDENTITY };
    const files = { "a.txt": "a\n", "stamp.h": "0\n", "st\u00e4mp one.h": "0\n" };
    await git(["init", "-q", dir], { env });
    for (const [p, t] of Object.entries(files)) writeFileSync(join(dir, p), t);
    await git(["-C", dir, "add", "-A"], { env });
    await git(["-C", dir, "commit", "-q", "-m", "base"], { env });
    for (const p of Object.keys(files)) writeFileSync(join(dir, p), "1\n");
    const patch = await git(["-C", dir, "diff", "--binary", "--no-color", "HEAD"], { env });
    expect(patch).toContain('diff --git "a/st\\303\\244mp one.h" "b/st\\303\\244mp one.h"');
    const left = dropFiles(patch, ["stamp.h", "st\u00e4mp one.h"]);
    expect(left).toContain("diff --git a/a.txt b/a.txt");
    expect(left).not.toContain("stamp");
    expect(left).not.toContain("st\\303\\244mp");
    expect(dropFiles(patch, [])).toBe(patch);
  });
});

describe("commands that Claude may run (spec.md section 6.21)", () => {
  const ask = (pattern: string) => ({ pattern, command: pattern, reason: `The step runs ${pattern}.` });
  // A step that ends with allowRequest (D3): done false, the patterns, and no other change.
  const asking = (...patterns: string[]) => ({
    implement: {
      summary: "Claude Code refused a command.",
      done: false,
      tests: [],
      question: null,
      specChange: "",
      allowRequest: patterns.map(ask),
      notes: [],
      coverage: NO_COVERAGE,
    },
  });
  type S = Awaited<ReturnType<typeof setup>>;
  const allowRow = (s: S) => s.blocked()?.step ?? 0;
  const detailOf = (s: S, id: number) =>
    JSON.parse((s.steps().find((x) => x.id === id) as Step).detail_json) as {
      notes: string[];
      allowAsk: { requests: unknown[]; decisions: unknown[] } | null;
    };
  const implementCalls = (s: S) => s.runCalls().filter((c) => s.modeOf(c) === "build");
  const allowOf = (s: S, b: Omit<TaskAllowInput, "version" | "step"> & { step?: number }) =>
    s.loop.allow(s.db, s.task, { version: s.t().version, step: allowRow(s), ...b });

  test(
    "D3: allowRequest blocks with kind allow; Allow once, Refuse, and Allow for this repository each run the step again",
    async () => {
      const s = await setup({
        seq: {
          "implement:build": [
            { ...asking("make build"), writes: [TODO] },
            asking("make deploy"),
            asking("make deploy", "make lint"),
            { writes: [TEST_FILE, TODO], ticks: TICK },
          ],
        },
      });
      await s.build();
      // Attempt 1 has no Bash: the repository has no pattern yet. Its change stays in the worktree for the next attempt.
      const first = allowRow(s);
      expect(s.blocked()).toEqual({ kind: "allow", step: first, text: "Needs you: Claude asks to allow a command." });
      expect(rowStatus(taskDto(s.db, s.t()))).toEqual({ text: "Needs you: Claude asks to allow a command", needsYou: true });
      expect(taskDto(s.db, s.t()).allowAsk).toEqual({ step: first, requests: [ask("make build")], warning: true });
      expect(implementCalls(s)[0]?.argv.join(" ")).not.toContain("Bash");
      expect((await status(await s.wt())).map((e) => e.path)).toEqual(["src/feature.ts"]);
      const patches = join(s.dataDir, "tasks", readdirSync(join(s.dataDir, "tasks"))[0] as string, String(s.task), "patches");
      expect(existsSync(patches)).toBe(false);
      expect(s.loop.resume(s.db, s.task, { version: s.t().version })).toMatchObject({
        status: 409,
        error: "Pick a choice for each command first.",
      });
      // The route: zod refuses an empty pattern and an unknown choice.
      const SESSION = "s".repeat(64);
      const ORIGIN = "http://127.0.0.1:7317";
      const app = createApp({ port: 7317, token: SESSION, live: s.live, settings: s.settings, review: s.jobs });
      const post = async (decisions: unknown) => {
        const res = await app.request(`${ORIGIN}/api/tasks/${s.task}/allow`, {
          method: "POST",
          headers: { host: "127.0.0.1:7317", origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" },
          body: JSON.stringify({ version: s.t().version, step: first, decisions }),
        });
        return { status: res.status, body: (await res.json()) as { error?: string } };
      };
      expect((await post([{ pattern: " ", choice: "once" }])).status).toBe(400);
      expect((await post([{ pattern: "make build", choice: "always" }])).status).toBe(400);
      expect(await post([{ pattern: "git push *", choice: "repo" }])).toEqual({
        status: 400,
        body: { error: "Claude did not ask to allow git push *." },
      });
      expect(allowOf(s, { step: first + 100, decisions: [{ pattern: "make build", choice: "once" }] })).toMatchObject({
        status: 409,
        error: "No command waits for your choice.",
      });
      expect(allowOf(s, { decisions: [{ pattern: "git push *", choice: "once" }] })).toEqual({
        status: 400,
        error: "Claude did not ask to allow git push *.",
      });
      expect(allowOf(s, { decisions: [{ pattern: "make build", choice: "once" }] }).status).toBe(202);
      await s.loop.idle(s.task);

      // Attempt 2 gets the "Allow once" pattern and asks for another one, which the user refuses.
      const second = allowRow(s);
      expect(second).toBeGreaterThan(first);
      const call2 = implementCalls(s)[1] as Call;
      expect(call2.argv[call2.argv.indexOf("--tools") + 1]).toContain("Bash");
      // part-session.md section 2.2: attempt 2 forks the transcript of attempt 1, which knows the kept work. Its rules digest holds
      // the new pattern.
      expect(call2.argv).toContain("--resume");
      expect(call2.stdin).toContain("You can run only these commands: `make build`.");
      expect(call2.context["continue.md"]).toBeUndefined();
      expect(allowOf(s, { decisions: [{ pattern: "make deploy", choice: "refuse" }] }).status).toBe(202);
      await s.loop.idle(s.task);

      // Attempt 3: the once pattern is gone, step.md names the refused pattern, and a request for it goes only to the notes.
      const third = allowRow(s);
      const call3 = implementCalls(s)[2] as Call;
      expect(call3.argv.join(" ")).not.toContain("Bash");
      expect(call3.context["step.md"]).toContain("The user refused make deploy. Do the step without it, or set question.");
      expect(taskDto(s.db, s.t()).allowAsk?.requests).toEqual([ask("make lint")]);
      expect(detailOf(s, third).notes).toContain("Claude asked again to allow make deploy. You refused it for this task.");
      expect(allowOf(s, { decisions: [{ pattern: "make lint", choice: "repo" }] })).toEqual({
        status: 400,
        error: "Accept the warning for commands that Claude runs first.",
      });
      expect(allowOf(s, { decisions: [{ pattern: "make lint", choice: "repo" }], shellWarning: true }).status).toBe(202);
      await s.loop.idle(s.task);

      // Attempt 4 and the later steps get the pattern of the repository. The build goes on to the own review.
      expect(s.blocked()).toBeNull();
      expect(s.part().state).toBe("self_reviewed");
      const call4 = implementCalls(s)[3] as Call;
      expect(call4.stdin).toContain("You can run only these commands: `make lint`.");
      expect(call4.context["step.md"]).toContain("The user refused make deploy.");
      const fix = s.runCalls().find((c) => s.modeOf(c) === "fix") as Call;
      expect(fix.stdin).toContain("`make lint`");
      const shell = taskDto(s.db, s.t()).shell;
      expect([shell.warned, shell.allow.map((e) => [e.pattern, e.source, e.reason])]).toEqual([
        true,
        [["make lint", "request", "The step runs make lint."]],
      ]);
      expect(detailOf(s, first).allowAsk?.decisions).toEqual([{ pattern: "make build", choice: "once" }]);
      expect(detailOf(s, second).allowAsk?.decisions).toEqual([{ pattern: "make deploy", choice: "refuse" }]);
      expect(
        s
          .steps()
          .filter((x) => x.kind === "implement")
          .map((x) => x.attempt),
      ).toEqual([1, 2, 3, 4]);
      expect(allowOf(s, { step: third, decisions: [{ pattern: "make lint", choice: "once" }] }).status).toBe(409);
    },
    SLOW,
  );

  test(
    "D3: over 5 refused commands end the run; each allowlist refusal becomes a request with its exact command, and a deny refusal never does",
    async () => {
      const refused = (by: "allowlist" | "deny", commands: string[]) => commands.map((command) => ({ command, refused: by }));
      const s = await setup({
        seq: {
          "implement:build": [
            {
              bash: [
                ...refused("allowlist", ["make a", "make b"]),
                ...refused("deny", ["git status", "curl https://example.invalid"]),
                ...refused("allowlist", ["make c", "make d"]),
              ],
            },
            { writes: [TEST_FILE, TODO], ticks: TICK },
          ],
        },
      });
      const entry = { id: "a1", pattern: "echo *", reason: "Print.", source: "user", addedAt: 1 };
      s.db.query("UPDATE repo_task_settings SET allow_json = $allow, shell_warned_at = 1").run({ allow: JSON.stringify([entry]) });
      await s.build();
      const row = allowRow(s);
      expect(s.blocked()?.kind).toBe("allow");
      expect(s.t().state).toBe("implementing");
      const step = s.steps().find((x) => x.id === row) as Step;
      expect([step.kind, step.state]).toEqual(["implement", "failed"]);
      expect(taskDto(s.db, s.t()).allowAsk?.requests).toEqual(
        ["make a", "make b", "make c"].map((p) => ({ pattern: p, command: p, reason: "Claude Code refused this command in the step." })),
      );
      expect(detailOf(s, row).notes).toContain("Claude asked for more than 3 commands. The app left out make d.");
      const decisions = ["make a", "make b", "make c"].map((pattern) => ({ pattern, choice: "refuse" as const }));
      expect(allowOf(s, { decisions }).status).toBe(202);
      await s.loop.idle(s.task);
      expect(s.blocked()).toBeNull();
      expect(s.part().state).toBe("self_reviewed");
      // AC-B216: the run failed, and the next run starts a new session with the earlier work.
      expect((implementCalls(s)[1] as Call).context["step.md"]).toContain(
        "This run starts a new session. ./context/continue.md lists the earlier work on this part.",
      );
    },
    SLOW,
  );

  test(
    'AC-B104.10: "Claude may run the approved checks" gives the steps Bash and the check rules with no saved pattern; a check that is not plain words gets a note',
    async () => {
      const s = await setup();
      const slash = (p: string) => p.replaceAll("\\", "/");
      const argv = [slash(process.execPath), slash(join(s.root, "check.ts"))];
      const text = argv.join(" ");
      const commands = [
        { id: "t", name: "test", kind: "test", argv, timeoutSec: 60 },
        { id: "l", name: "lint", kind: "lint", argv: [...argv, "two words"], timeoutSec: 60 },
      ];
      s.db
        .query("UPDATE repo_task_settings SET commands_json = $commands, run_checks = 1, shell_warned_at = 1")
        .run({ commands: JSON.stringify(commands) });
      expect(taskDto(s.db, s.t()).shell).toMatchObject({ mode: "allowlist", allow: [], checks: 1 });
      await s.build();
      expect(s.part().state).toBe("self_reviewed");
      const fix = s.runCalls().find((c) => s.modeOf(c) === "fix") as Call;
      expect(fix.argv[fix.argv.indexOf("--tools") + 1]).toContain("Bash");
      expect(fix.stdin).toContain(`You can run only these commands: \`${text} *\`.`);
      expect(fix.stdin).toContain(`You can also run them yourself: \`${text}\`.`);
      expect(fix.stdin).toContain("Run the failing check first to see the failure.");
      const row = s.steps().find((x) => x.kind === "fix") as Step;
      const detail = JSON.parse(row.detail_json) as { shell: { rules: string[]; checks: string[] }; notes: string[] };
      expect([detail.shell.rules, detail.shell.checks]).toEqual([[], [text]]);
      expect(detail.notes).toContain(
        'The step cannot run the check "lint". An argument holds a character that is not a letter, a digit, or one of _ . / : = @ % + , -.',
      );
      // Control: the switch off gives the steps no Bash again.
      s.db.query("UPDATE repo_task_settings SET run_checks = 0").run();
      expect(taskDto(s.db, s.t()).shell.checks).toBe(0);
    },
    SLOW,
  );

  test(
    "D3: after 10 allow blocks in a part, the next request is the error that Claude asked for too many commands",
    async () => {
      const s = await setup({ seq: { "implement:build": [asking("make build"), asking("make other")] } });
      await s.build();
      const row = allowRow(s);
      const old = JSON.stringify({ allowAsk: { requests: [ask("make old")], decisions: [] } });
      for (let k = 0; k < 9; k++)
        s.db
          .query(
            `INSERT INTO task_step (task, part, kind, state, attempt, item, ord, detail_json, started_at, ended_at)
            VALUES ($task, $part, 'implement', 'ok', 1, 'old', $ord, $detail, 1, 1)`,
          )
          .run({ task: s.task, part: s.part().id, ord: 100 + k, detail: old });
      expect(allowOf(s, { step: row, decisions: [{ pattern: "make build", choice: "once" }] }).status).toBe(202);
      await s.loop.idle(s.task);
      expect(s.blocked()).toMatchObject({ kind: "error", text: "Needs you: Claude asked for too many commands." });
    },
    SLOW,
  );
});

// pushback.md section 6.23.4 item 5 (AC-B363): "Fix these too" judges its points as a review judging run does.
describe("Fix these too judges its points (pushback.md section 6.23)", () => {
  test(
    "AC-B363: a push-back of Fix these too gives a question with its point after the gate; Accept closes the point; the own review runs",
    async () => {
      const onTest = {
        ...point("minor"),
        path: "tests/feature.test.ts",
        anchorText: "test('feature works', () => {});",
        body: "A test point.",
      };
      const s = await setup({
        seq: {
          "implement:build": [{ writes: [TEST_FILE, WORKS], ticks: TICK }],
          "implement:fix": [
            {
              writes: [FIXED],
              pointVerdicts: [
                { verdict: "fixed" },
                { verdict: "pushback", why: "scope", reason: "Part 2 does it.", cite: "answers.md#1.1" },
              ],
            },
          ],
          review: [{ review: review([point("minor"), onTest]) }, { review: CLEAN }],
        },
      });
      await s.build();
      expect(s.part().state).toBe("self_reviewed");
      const [, minor] = (taskDto(s.db, s.t()).parts[0]?.points ?? []).map((p) => p.id) as [number, number];
      expect(s.loop.fixPoints(s.db, s.task, s.part().id, { version: s.t().version }).status).toBe(202);
      await s.loop.idle(s.task);
      const fix = s.steps().find((x) => x.kind === "fix" && x.item === "points") as Step;
      expect(s.flow().slice(-3)).toEqual(["fix:points:ok", "check:checks:ok", "commit:points:ok"]);
      expect(s.blocked()).toMatchObject({ kind: "question", cause: "claude", step: fix.id });
      const q = taskDto(s.db, s.t()).questions.find((x) => x.source === "loop" && x.answer === null);
      expect(q?.point).toMatchObject({ id: minor, reason: "Part 2 does it.", cite: "answers.md#1.1", citeFound: true });
      const call = s.runCalls().find((c) => c.stdin.includes("- Mode: fix")) as Call;
      expect(call.stdin).toContain("Give one entry in points for each point. Set verdict to fixed or pushback.");
      expect(s.loop.answer(s.db, s.task, { version: s.t().version, answers: [{ question: q?.id as number, choice: 0 }] }).status).toBe(202);
      await s.loop.idle(s.task);
      // The points row does not run again. The own review of the commit runs, and the point is closed with the reason of scope.
      expect(s.steps().filter((x) => x.kind === "fix" && x.item === "points")).toHaveLength(1);
      expect(s.flow().at(-1)).toBe("review:review:ok");
      const row = s.db.query("SELECT status, payload_json FROM review_item WHERE id = $id").get({ id: minor }) as {
        status: string;
        payload_json: string;
      };
      expect([row.status, JSON.parse(row.payload_json).discardReason]).toEqual(["discarded", { code: "place" }]);
      expect([s.part().state, s.blocked()]).toEqual(["self_reviewed", null]);
    },
    SLOW,
  );

  test(
    "Fix selected: one run gets only the picked points; a second click while it runs and an unknown point are refused",
    async () => {
      const other = { ...point("minor"), path: "src/other.ts", body: "Another point." };
      const s = await setup({
        seq: {
          "implement:build": [{ writes: [TEST_FILE, WORKS], ticks: TICK }],
          "implement:fix": [{ writes: [FIXED], pointVerdicts: [{ verdict: "fixed" }] }],
          review: [{ review: review([point("minor"), other, { ...point("minor"), path: "src/third.ts" }]) }, { review: CLEAN }],
        },
      });
      await s.build();
      const [first, second, third] = (taskDto(s.db, s.t()).parts[0]?.points ?? []).map((p) => p.id) as [number, number, number];
      const v = s.t().version;
      expect(s.loop.fixPoints(s.db, s.task, s.part().id, { version: v, points: [first, 999_999] }).status).toBe(400);
      expect(s.loop.fixPoints(s.db, s.task, s.part().id, { version: v, points: [second, third] }).status).toBe(202);
      expect(s.loop.fixPoints(s.db, s.task, s.part().id, { version: s.t().version }).status).toBe(409);
      await s.loop.idle(s.task);
      expect(s.steps().filter((x) => x.kind === "fix" && x.item === "points")).toHaveLength(1);
      const call = s.runCalls().find((c) => c.stdin.includes("- Mode: fix")) as Call;
      const failure = call.context["failure.md"] ?? "";
      expect([
        failure.includes(`## Point ${first}:`),
        failure.includes(`## Point ${second}:`),
        failure.includes(`## Point ${third}:`),
      ]).toEqual([false, true, true]);
    },
    SLOW,
  );
});

// ps5-plan.md D5 (AC-B368, AC-B380): the tick and try facts. A build, fix, or instruct run lists its new ticks, and a commit row the
// ticks of its body. A fix run of the checks holds its try of "Test-fix tries", and a judging run its round of REVIEW_FIX_TRIES. The
// running row holds the try already, and the ended row keeps it.
describe("the tick and try facts (ps5-plan.md D5)", () => {
  const detailOf = (x: Step) => JSON.parse(x.detail_json) as { ticked: string[]; tries: { n: number; of: number } | null };
  const STILL = { path: "repo/src/feature.ts", text: "export const feature = 'still todo';\n" };

  test(
    "AC-B380: the build run row and the build commit row list the ticked task; the plan commit lists none",
    async () => {
      // part-session.md section 2.19: only a small task of before PS9 has a plan commit.
      const s = await setup({ level: "plan", seq: { "implement:build": [{ writes: [TEST_FILE, WORKS], ticks: TICK }] } });
      await s.build();
      expect(s.part().state).toBe("self_reviewed");
      const rows = s.steps().filter((x) => x.kind === "implement" || x.kind === "commit");
      expect(rows.map((x) => [x.kind, x.item, detailOf(x).ticked])).toEqual([
        ["commit", "plan", []],
        ["implement", "build", ["T1.1"]],
        ["commit", "build", ["T1.1"]],
      ]);
    },
    SLOW,
  );

  test(
    "AC-B368: each fix run of red checks holds its try while it runs and after it ends; the build run holds none",
    async () => {
      const s = await setup({
        runLimits: { testFixTries: 2 },
        seq: { "implement:fix": [{ delayMs: 1500, writes: [STILL] }, { writes: [WORKS] }] },
      });
      s.loop.build(s.db, s.task);
      const running = () => s.steps().find((x) => x.kind === "fix" && x.state === "running");
      await until(() => running() !== undefined);
      expect(detailOf(running() as Step).tries).toEqual({ n: 1, of: 2 });
      await s.loop.idle(s.task);
      expect(s.part().state).toBe("self_reviewed");
      const rows = s.steps().filter((x) => x.kind === "fix" || x.kind === "implement");
      expect(rows.map((x) => [x.kind, x.item, x.state, detailOf(x).tries])).toEqual([
        ["implement", "build", "ok", null],
        ["fix", "checks", "ok", { n: 1, of: 2 }],
        ["fix", "checks", "ok", { n: 2, of: 2 }],
      ]);
    },
    SLOW,
  );

  test(
    "AC-B368: each judging run of the own review holds its round",
    async () => {
      const s = await setup({
        seq: {
          "implement:build": [{ writes: [TEST_FILE, WORKS], ticks: TICK }],
          "implement:fix": [{ writes: [FIXED] }, { writes: [WORKS] }, { writes: [FIXED] }],
          review: [{ review: review([point("blocker")]) }],
        },
      });
      await s.build();
      expect(s.blocked()?.kind).toBe("blocker");
      const rows = s.steps().filter((x) => x.kind === "fix");
      expect(rows.map((x) => [x.item, detailOf(x).tries])).toEqual([
        ["review", { n: 1, of: REVIEW_FIX_TRIES }],
        ["review", { n: 2, of: REVIEW_FIX_TRIES }],
      ]);
    },
    SLOW,
  );
});
