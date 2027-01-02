// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Demo: the app on 127.0.0.1:7399 against a fake Bitbucket with synthetic data. No real server, data folder, or credential store.
// Reviews run the fake Claude Code CLI against a temp git remote. No real CLI and no network.
// The data covers every inbox group and every thread turn. Task IDs use the fictional key ABC. A fake Jira serves each ABC task.
// My PR 1004 shows Judge comments: verdicts with checked quotes, fix edits, and Apply into a temp clone that the demo makes and deletes.
import "../tests/support/no-real-claude";
import type { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { serveStatic } from "hono/bun";
import { writeConfig } from "../src/server/config";
import { setFollowed } from "../src/server/inbox/queries";
import { createLive } from "../src/server/live";
import { startServer } from "../src/server/main";
import { SHIPPED_PROFILES } from "../src/server/review/catalog";
import { editRows, type Located, locate } from "../src/server/review/edits";
import { git, gitEnv } from "../src/server/review/git";
import { saveReadRef, saveReadRepos } from "../src/server/review/instructions";
import { createReviewJobs } from "../src/server/review/jobs";
import { fetchInto } from "../src/server/review/workspace";
import { createSecrets } from "../src/server/secrets";
import { createSettings } from "../src/server/settings";
import { createSyncEngine } from "../src/server/sync/engine";
import { insertStep, patchStep } from "../src/server/tasks/implement";
import { type Docs, renderDocs, toPlan } from "../src/server/tasks/plan";
import { repoAskText, specResult } from "../src/shared/task";
import {
  addPastPrs,
  buildStatuses,
  FAKE_TOKEN,
  FAKE_USER,
  fixture,
  key,
  prLists,
  repoWrites,
  reviewWrites,
  startFakeBitbucket,
} from "../tests/support/fake-bitbucket";
import { JIRA_TOKEN, logOf, pngOf, startFakeJira } from "../tests/support/fake-jira";
import { CONNECTOR_STATUS, claudeStream, fakeRunner, REVIEW_RESULT, reviewRemote, stubListTools } from "../tests/support/review-fixture";
import * as S from "../tests/support/scenarios";
import { taskRepoSet } from "../tests/support/task-repos";

// No import reads these at load time. Every call below also gets the folder and the memory store explicitly.
const dataDir = mkdtempSync(join(tmpdir(), "review-loop-demo-"));
process.env.REVIEW_LOOP_DATA_DIR = dataDir;
process.env.REVIEW_LOOP_SECRETS = "memory";
// The check children inherit this env. With GITHUB_ACTIONS set, bun test adds "::error" lines that hold the received value, so the error
// lines of the part base and of the task differ. A user's computer has no such variable.
delete process.env.GITHUB_ACTIONS;

// Fix it (plan r3): the result of each fix run. It fixes threads 2000 and 2010 of PR 1004. Each old text is unique in the source
// head (tests/support/review-fixture.ts). A fix run on another PR drops every edit as unrequested.
const FIX = {
  summary: "The lock release moves into a finally block, and the README notes the lock order.",
  threads: [
    { thread: 2000, fixed: true, reason: "Release the lock in a `finally` block." },
    { thread: 2010, fixed: true, reason: "Note the lock order in the README." },
  ],
  edits: [
    {
      thread: 2000,
      path: "src/cache/flush.ts",
      old: "    write(entry);\n    lock.release();\n",
      new: "    try {\n      write(entry);\n    } finally {\n      lock.release();\n    }\n",
    },
    { thread: 2010, path: "README.md", old: "# Sample\n", new: "# Sample\n\nflush() takes the write lock once per entry.\n" },
  ],
  coverage: { read: ["src/cache/flush.ts", "README.md"], skipped: [], unavailable: [], notChecked: [] },
};

// Judge comments (docs/plans/judge-comments.md) on PR 1004: 2000 is valid, 2010 is partly valid, and 2020 is not valid. Every reply
// run checks the proofs. The fix run checks proofs only with the hidden switch judge-proof, which scripts/screenshots.ts turns on for
// its judge shots. 2000 and 2020 have a found
// quote, a line of src/cache/flush.ts at the source head (tests/support/review-fixture.ts FLUSH_HEAD), and README.md does not hold the
// quote of 2010. Every reply run gets this result, so a reply run on another PR drops each reply as unrequested.
const judged = (thread: number, o: Record<string, unknown>) => ({
  thread,
  action: "reply",
  evidenceStatus: "code",
  resolve: false,
  resolveEvidence: "",
  cites: [],
  group: null,
  ...o,
});
const REPLIES = {
  summary: "Judged 3 comments.",
  replies: [
    judged(2000, {
      body: "Good catch. I will release the lock in a `finally` block.",
      reason: "write() can throw before the release, and the lock then stays held.",
      judgement: "valid",
      proof: { path: "src/cache/flush.ts", line: 5, quote: "lock.release();" },
    }),
    judged(2010, {
      body: "I will add one line about the lock order to the README.",
      reason: "The README has no word about locks. One line is enough.",
      judgement: "partly",
      proof: { path: "README.md", line: 3, quote: "flush() takes the write lock once per entry." },
    }),
    judged(2020, {
      body: "The PR takes the lock per entry on purpose, so the readers can run between two entries.",
      reason: "The description asks for a lock per entry, so a long flush does not block the readers.",
      judgement: "invalid",
      proof: { path: "src/cache/flush.ts", line: 3, quote: "const lock = cache.lock();" },
    }),
  ],
  coverage: { read: ["src/cache/flush.ts", "README.md"], skipped: [], unavailable: [], notChecked: [] },
  notes: [],
};

// The comments on the PR of the first sub-task (TASK_COMMENTS_MS after it opens), and the sort of them in the Task view.
const TASK_COMMENTS_MS = 45_000;
const TASK_ASK = "Please say in a comment why the loop takes the lock again for each entry. The next reader will want to move it out.";
const TASK_DOUBT =
  "Can we keep one lock for the whole flush? With a lock per entry, a reader can see a cache that is only partly flushed.\n\nWe had this case in the sync worker last year. A reader took the old value of one entry and the new value of the next one, and the totals did not match. It took us two days to find it, so I want to be sure that nobody reads both entries together here.";
const TASK_REPLIES = {
  ...REPLIES,
  summary: "Sorted 2 comments.",
  replies: [
    judged(2900, {
      body: "Agreed. I will add a comment above the lock.",
      reason: "The code does not say why the lock is inside the loop.",
      judgement: "valid",
      group: 1,
      proof: { path: "src/cache/flush.ts", line: 3, quote: "const lock = cache.lock();" },
    }),
    judged(2910, {
      body: "Nobody reads two entries together: each caller asks for one key. So a reader never sees a mix of old and new entries.",
      reason: "The task asks for a lock per entry, and no caller reads two entries.",
      judgement: "invalid",
      group: 2,
      proof: { path: "src/cache/flush.ts", line: 2, quote: "for (const entry of cache.dirty()) {" },
    }),
  ],
};

// The talk about the verdict of TASK_DOUBT (docs/plans/review-v2/verdict-talk.md): a new verdict that waits for the click of the user.
const TASK_TALK = {
  answer:
    "No caller in this repository reads two entries together, so the lock per entry is safe today. But no comment says that a flush is not one step. Alex is right that a new caller can miss this.",
  reason: "The code is safe today, but it does not state the rule.",
  revision: {
    judgement: "partly",
    body: "The lock per entry stays, because each caller asks for one key. I will add a comment that a flush is not one step.",
    proof: { path: "src/cache/flush.ts", line: 2, quote: "for (const entry of cache.dirty()) {" },
  },
  coverage: { read: ["src/cache/flush.ts"], skipped: [], unavailable: [], notChecked: [] },
};

// The fake CLI, its stream, and the git remote. PR 81 has new commits, so its head is the "next" commit.
const claudeDir = mkdtempSync(join(tmpdir(), "review-loop-demo-claude-"));
const runner = fakeRunner(claudeDir);

// A synthetic Claude Code config folder, so Settings never lists the skills, plugins, or MCP servers of the real one.
// Two user skills, one plugin with a skill and an MCP server, one user MCP server, and a global CLAUDE.md. Both MCP servers run fake-mcp.ts.
const claudeConfig = join(claudeDir, "config");
const skill = (dir: string, name: string, description: string) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\nCheck each changed function.\n`);
};
skill(join(claudeConfig, "skills", "test-check"), "test-check", "Finds changed code without a test.");
skill(join(claudeConfig, "skills", "lock-order"), "lock-order", "Checks that locks are taken in one order.");
const pluginDir = join(claudeConfig, "plugins", "cache", "demo-market", "review-kit", "1.0.0");
skill(join(pluginDir, "skills", "naming"), "naming", "Checks the naming style of new code.");
const fakeMcp = (extra: string[] = []) => ({
  command: process.execPath,
  args: [join(import.meta.dir, "../tests/support/fake-mcp.ts"), ...extra],
});
writeFileSync(join(pluginDir, ".mcp.json"), JSON.stringify({ mcpServers: { docs: fakeMcp() } }));
writeFileSync(join(claudeConfig, "settings.json"), JSON.stringify({ enabledPlugins: { "review-kit@demo-market": true } }));
writeFileSync(
  join(claudeConfig, "plugins", "installed_plugins.json"),
  JSON.stringify({ version: 2, plugins: { "review-kit@demo-market": [{ scope: "user", installPath: pluginDir, version: "1.0.0" }] } }),
);
writeFileSync(join(claudeConfig, ".claude.json"), JSON.stringify({ mcpServers: { "team-wiki": fakeMcp(["--extra=page_history"]) } }));
writeFileSync(join(claudeConfig, "CLAUDE.md"), "Name each lock in a comment where it is taken.\n");
process.env.CLAUDE_CONFIG_DIR = claudeConfig;

// The answers to the questions that an earlier run of PR 1001 posted in threads 1100 and 1150 (seeded below). A review of another
// PR drops both entries into its coverage, because those threads hold no question of the user there.
const ANSWERED = [
  {
    thread: 1100,
    question: null,
    outcome: "settled",
    evidence: 'Message 1101: "It takes the cache lock itself now."',
    reply: "Thanks, clear.",
    finding: null,
  },
  {
    thread: 1150,
    question: null,
    outcome: "followup",
    evidence: 'Message 1151: "The timer can start it, though."',
    reply: "Thanks. When the timer starts trim() during evict(), which of the two takes the lock first?",
    finding: null,
  },
];
// The verdicts of the check phase for the REVIEW_RESULT candidates: the blocker on flush.ts line 3, the minor on line 6, and the
// README nit (docs/plans/review-v2/spec.md section 1.6). They show a confirmed point, a refuted one, and an unsure one.
const verdict = (candidate: number, v: string, severity: string, reason: string, evidence: string) => ({
  candidate,
  verdict: v,
  severity,
  reason,
  evidence,
  duplicateOf: null,
  question: "",
});
const VERIFY = {
  verdicts: [
    verdict(1, "confirmed", "blocker", "`write()` reads the batch between two entries without the lock.", "src/cache/flush.ts:4"),
    verdict(2, "refuted", "minor", "The caller releases the lock in a `finally` block.", "src/cache/flush.ts:9"),
    verdict(3, "unsure", "nit", "No reader of the README depends on the flush order.", "README.md:1"),
    // The finder risks of DEMO_RESULT are blocks 5 to 8, after the three candidates and the question (risk-check.md section 4.2).
    { ...verdict(5, "duplicate", "blocker", "Candidate 1 reports the same lock scope.", "src/cache/flush.ts:3"), duplicateOf: 1 },
    {
      ...verdict(6, "confirmed", "major", "A reader runs between two entries and sees a partial batch.", "src/cache/flush.ts:3"),
      finding: {
        path: "src/cache/flush.ts",
        side: "new",
        line: 3,
        lineEnd: null,
        anchorText: "const lock = cache.lock();",
        title: "A reader can see a partly flushed batch",
        body: "A reader of the cache runs between two entries and gets old and new entries mixed. Keep one lock for the whole batch.",
      },
    },
    verdict(7, "refuted", "minor", "The cache owner calls `flush()` from one worker only.", "src/cache/worker.ts:12"),
    verdict(8, "unsure", "nit", "No file of this run names the flush order. The README owner can say if it matters.", ""),
  ],
  coverage: { read: ["src/cache/flush.ts"], skipped: [], unavailable: [], notChecked: [] },
};
// The finder result of each demo review: REVIEW_RESULT with two more risks, so the run line shows each risk outcome.
const DEMO_RESULT = {
  ...REVIEW_RESULT,
  risks: [...REVIEW_RESULT.risks, "`flush()` can run on two threads at once.", "The README does not name the flush order."],
};
// The result of each Explain run (docs/plans/review-v2/spec.md section 3.3). Its links and risks name lines of the flush.ts diff of
// the source commit (tests/support/review-fixture.ts), so the app keeps them on every PR with that commit.
const EXPLAIN = {
  summary: "flush() now takes the cache lock once for each entry, not once for the whole batch.",
  walkthrough: [
    "## The lock moves into the loop",
    "",
    "Before the change, `flush()` took the cache lock before the loop and released it after the last entry ([old lines 2 to 6](diff:src/cache/flush.ts#O2-O6)).",
    "Now each entry takes the lock, writes, and releases it ([new lines 3 to 5](diff:src/cache/flush.ts#N3-N5)).",
    "",
    "```mermaid",
    "flowchart TD",
    '  A["flush(cache)"] --> B["Next dirty entry"]',
    '  B --> C["cache.lock()"]',
    '  C --> D["write(entry)"]',
    '  D --> E["lock.release()"]',
    "  E --> B",
    "```",
    "",
    "## What this means for readers",
    "",
    "A writer can now run between two entries, so a reader can see a partly flushed batch. The write call itself stays the same ([line 4](diff:src/cache/flush.ts#N4)).",
  ].join("\n"),
  order: [{ path: "src/cache/flush.ts", why: "The only changed file. Read the loop first, then the lock calls inside it." }],
  files: [{ path: "src/cache/flush.ts", role: "core", summary: "Takes the lock for each entry instead of for the whole batch." }],
  risks: [
    {
      text: "A reader can see a partial batch between two entries.",
      path: "src/cache/flush.ts",
      side: "new",
      line: 3,
      lineEnd: 5,
      anchorText: "const lock = cache.lock();",
    },
    {
      text: "`lock.release()` does not run when `write()` throws.",
      path: "src/cache/flush.ts",
      side: "new",
      line: 5,
      lineEnd: null,
      anchorText: "lock.release();",
    },
  ],
  glossary: [
    { term: "Dirty entry", meaning: "A cache entry with changes that the store does not have yet." },
    { term: "Batch", meaning: "All dirty entries of one flush." },
  ],
  questions: [{ text: "Must readers see each batch as a whole?", why: "The description does not say if a partial batch is allowed." }],
  coverage: { read: ["src/cache/flush.ts"], skipped: [], unavailable: [], notChecked: [] },
};
// The answer of each talk about a finding (docs/plans/review-v2/spec.md section 2.1). It changes the blocker on flush.ts line 3 of
// REVIEW_RESULT to a major point with a new title and text, so the card shows the word diff.
const DISCUSS = {
  answer: [
    "The callers of `flush()` are not part of this change, so the snapshot cannot show that each one holds the cache lock.",
    "",
    "Each `write()` stays whole, so no entry is lost. A reader can still see a partial batch between two entries. That is worth fixing, but it is not a blocker.",
  ].join("\n"),
  verdict: "revised",
  reason: "No entry is lost, but a reader can see a partial batch.",
  revision: {
    severity: "major",
    title: "A reader can see a partial batch",
    body: "The lock now covers one entry at a time. Another writer can run between two entries, so a reader can see a partial batch. Take the lock once, before the loop, if readers need whole batches.",
  },
  reply: "",
  coverage: { read: ["src/cache/flush.ts"], skipped: [], unavailable: [], notChecked: [] },
};
// Build a Jira task (docs/plans/review-v2/spec.md sections 6.5 and 7.2) for ABC-10688 of my PR 1004: the questions, a small plan
// for src/cache/flush.ts of main, the files of each build step, and an own review with no point. The approved command is "bun test".
const READ_FLUSH = { read: ["src/cache/flush.ts"], skipped: [], unavailable: [], notChecked: [] };
const TASK_INTERVIEW = {
  done: true,
  summary:
    "flush() holds the write lock for the whole batch, so a long flush blocks every reader. The task asks for one lock per entry. I plan to move cache.lock() into the loop and add a test for the lock order.",
  questions: [
    {
      id: "q1",
      text: "May a reader see a partly flushed batch?",
      why: "With one lock per entry, a reader can run between two entries.",
      kind: "choice",
      options: [
        { label: "Yes, entries are independent", detail: "Readers never need a whole batch." },
        { label: "No, keep batches whole", detail: "Then the lock stays around the loop, and the task needs another design." },
      ],
      recommended: 0,
    },
    {
      id: "q2",
      text: "Must flush() release the lock when write() throws?",
      why: "Today a throw leaves the lock held.",
      kind: "choice",
      options: [
        { label: "Yes, in a finally block", detail: "One more block per entry." },
        { label: "No, keep the current behavior", detail: "Out of scope for this task." },
      ],
      recommended: 0,
    },
  ],
  unknowns: [],
  coverage: READ_FLUSH,
};
const TESTING = { commands: [{ name: "test", kind: "test", argv: ["bun", "test"] }], services: [], notes: "" };
const TASK_SPEC = {
  title: "Release the write lock after each entry",
  size: "small",
  estimate: { parts: 1, lines: 30, files: 2, modules: ["cache"], db: false, api: false, unknowns: [] },
  map: [
    { path: "src/cache/flush.ts", line: 2, symbol: "flush", kind: "change", what: "Move the lock into the loop." },
    { path: "src/cache/flush.ts", line: 6, symbol: "flush", kind: "change", what: "Release the lock after each entry." },
  ],
  change:
    "flush() takes the write lock for one entry at a time, so a long flush no longer blocks the readers. A reader can see a partly flushed batch, as the answers allow.",
  design: null,
  spec: null,
  parts: [
    {
      n: 1,
      kind: "part",
      title: "Lock per entry",
      goal: "flush() holds the write lock for one entry at a time.",
      lines: 30,
      acceptance: [{ id: "A1", text: "flush() takes the lock inside the loop." }],
      tests: [{ test: "tests/flush.test.ts", proves: ["A1"] }],
      tasks: [
        {
          id: "T1",
          title: "Take the lock inside the loop",
          files: ["src/cache/flush.ts"],
          run: ["tests/flush.test.ts"],
          done: "tests/flush.test.ts passes.",
          proof: { command: "test", test: "" },
        },
      ],
    },
  ],
  // docs/plans/task-builder-v2.md section 5.1: the steps for the app and the user go to the checklist of the Task view.
  external: [
    {
      id: "E1",
      kind: "manual_verify",
      title: "Watch the readers during a long flush on staging",
      after: 1,
      host: "",
      why: "Only a person sees the staging readers.",
    },
    { id: "E2", kind: "jira_move", title: "Move the Jira task to review", after: null, host: "", why: "" },
  ],
  testing: {
    ...TESTING,
    // spec.md section 6.21.3: the commands that the steps run themselves. The plan screen offers them with ticks.
    allow: [
      { pattern: "bun run bench:flush *", reason: "The bench shows that a long flush no longer blocks the readers." },
      { pattern: "ssh build1 *", reason: "The deploy-build skill runs the load test on the Linux build host." },
    ],
  },
  flag: null,
  questions: [],
  coverage: READ_FLUSH,
};
const TASK_TEST = `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

test("flush takes the write lock for each entry", () => {
  const src = readFileSync("src/cache/flush.ts", "utf8");
  expect(src.indexOf("cache.lock()")).toBeGreaterThan(src.indexOf("for (const entry"));
});
`;
const TASK_FLUSH = [
  "export function flush(cache: Cache) {",
  "  for (const entry of cache.dirty()) {",
  "    const lock = cache.lock();",
  "    try {",
  "      write(entry);",
  "    } finally {",
  "      lock.release();",
  "    }",
  "  }",
  "}",
  "",
].join("\n");

const BENCH = "hyperfine 'bun run bench:flush'";
// The test of the screenshot message. It fails, so the checks go red. Its matcher toBe gives the error line of the base test.
const THROW_TEST = `import { expect, test } from "bun:test";

test("flush releases the lock when write throws", () => {
  expect("held").toBe("released");
});
`;

// A task of several repositories (docs/plans/review-v2/spec.md section 6.16): ABC-10720 on PROJ1/app, which holds the submodule PROJ1/lib.
// The plan changes lib/lock.c in the submodule and adds a test in the main repository, and the spec run proposes PROJ1/sample-repo-4.
// The fake CLI gives the Nth run of a kind the Nth seq entry, so these entries follow the ABC-10688 runs of scripts/screenshots.ts.
const MULTI_KEY = "ABC-10720";
const MULTI_SPEC = {
  ...TASK_SPEC,
  title: "Count the lock waits",
  estimate: { parts: 1, lines: 12, files: 2, modules: ["lock"], db: false, api: false, unknowns: [] },
  map: [{ path: "lib/lock.c", line: 1, symbol: "lock_waits", kind: "change", what: "Count each wait for the lock." }],
  change: "The lock library counts each wait, so the cache can report long lock waits.",
  parts: [
    {
      n: 1,
      kind: "part",
      title: "Count the waits",
      goal: "lock_waits() returns the number of waits.",
      lines: 12,
      acceptance: [{ id: "A1", text: "lock_wait() adds one to the count." }],
      tests: [{ test: "tests/lock.test.ts", proves: ["A1"] }],
      tasks: [
        {
          id: "T1",
          title: "Count each wait",
          files: ["lib/lock.c"],
          run: ["tests/lock.test.ts"],
          done: "tests/lock.test.ts passes.",
          proof: { command: "test", test: "" },
        },
      ],
    },
  ],
  testing: TESTING,
  repos: [{ project: "PROJ1", repo: "sample-repo-4", reason: "The flush code that reads the wait count lives there." }],
  coverage: { read: ["lib/lock.c"], skipped: [], unavailable: [], notChecked: [] },
};
const MULTI_TEST = `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

test("lock_wait counts each wait", () => expect(readFileSync("lib/lock.c", "utf8")).toContain("waits++"));
`;
const MULTI_LOCK = "static int waits;\n\nint lock_waits(void) { return waits; }\n\nvoid lock_wait(void) { waits++; }\n";

// A task with sub-tasks (docs/plans/review-v2/spec.md section 6.20): the parent ABC-10730 on PROJ1/sample-repo-4. ABC-10731 is done,
// ABC-10732 builds first, ABC-10733 starts after it merges, and ABC-10734 builds on top of it. The task comes after ABC-10720, so the
// fake CLI gives it the third spec run and the fourth build run. Only the first part builds in the demo.
const SUB_KEY = "ABC-10730";
const subPart = (n: number, key: string, title: string, start: string, after: string | null, reason: string) => ({
  ...TASK_SPEC.parts[0],
  n,
  title,
  goal: `${title}.`,
  lines: 40 * n,
  keys: [key],
  start,
  after,
  startReason: reason,
});
const SUB_SPEC = {
  ...TASK_SPEC,
  title: "Split the cache work into sub-tasks",
  estimate: { parts: 3, lines: 240, files: 4, modules: ["cache"], db: false, api: false, unknowns: [] },
  parts: [
    subPart(1, "ABC-10732", "Lock per entry", "base", null, "It needs no other sub-task."),
    subPart(2, "ABC-10733", "Report the lock wait", "merge", "1", "It reads the lock of ABC-10732 (link: is blocked by ABC-10732)."),
    subPart(3, "ABC-10734", "Test the flush order", "stack", "1", "Its tests call the new lock of ABC-10732."),
  ],
  testing: TESTING,
  maxOpen: 2,
  maxOpenReason: "Two sub-tasks can run side by side, and your PRs take about 2 days to merge.",
};

// A medium task that colleagues review first as a spec PR (docs/plans/review-v2/spec-pr-path.md): ABC-10740 on PROJ1/sample-repo-4. The
// approval commits the plan, and the spec PR opens on the click. No build run starts before the review. The task comes after
// ABC-10730, so the fake CLI gives it the fifth spec run.
const SPEC_PR_KEY = "ABC-10740";
// A task whose build asks for another repository (docs/plans/review-v2/add-repo.md section 2). The demo seeds it at the end of this file.
const ASK_KEY = "ABC-10750";
const ASK_TITLE = "Report the lock waits of a flush";
// A task whose PR has two failed builds (docs/plans/review-v2/jenkins-logs.md section 2). The demo seeds it at the end of this file.
// DEMO_RED_BUILDS=0 leaves it and its PR out: scripts/screenshots.ts keeps the counts of its pictures.
const RED_KEY = "ABC-10760";
const RED_TITLE = "Let the readers run during a flush";
const RED_BRANCH = `task/${RED_KEY}-let-the-readers-run-during-a-flush`;
const RED_WHY = "the build machine cannot reach the package mirror, so the install step stops before the code of this PR compiles";
const RED_LINES = ["ERROR: cannot reach the package mirror mirror.example.test", "Install failed after 3 tries."];
const withRed = process.env.DEMO_RED_BUILDS !== "0";
// The fake CLI merges a match entry over the seq entry, so this one replaces the bash and implement fields of the ABC-10688 run.
const ASK_DONE = {
  bash: [],
  implement: {
    summary: "flush() reports its lock waits.",
    done: true,
    tests: [],
    question: null,
    specChange: "",
    notes: [],
    coverage: READ_FLUSH,
  },
  ticks: { path: "*", ids: ["*"] },
};
const SPEC_PR_SPEC = {
  ...TASK_SPEC,
  title: "Report the flush time of each batch",
  size: "medium",
  estimate: { parts: 1, lines: 180, files: 3, modules: ["cache", "metrics"], db: false, api: false, unknowns: [] },
  map: [
    { path: "src/cache/flush.ts", line: 1, symbol: "flush", kind: "change", what: "Time each batch." },
    { path: "src/cache/flush.ts", line: 2, symbol: "flush", kind: "pattern", what: "The loop over the dirty entries." },
  ],
  change: "",
  design: {
    decision: "flush() measures each batch with one timer and reports the time to the metrics registry.",
    alternatives: "A timer per entry gives too many samples for a batch of 5000 entries.",
    risks: "No flag. A batch without entries reports nothing.",
  },
  spec: {
    behavior: "Each flush reports one sample with the batch size and the time in milliseconds.",
    edgeCases: "An empty batch reports no sample. A write that throws still reports the time up to the throw.",
    outOfScope: "Dashboards and alerts.",
  },
  parts: [
    {
      n: 1,
      kind: "part",
      title: "Report the batch time",
      goal: "flush() reports the time of each batch.",
      lines: 180,
      acceptance: [
        { id: "A1", text: "A flush of 3 entries reports one sample with the size 3." },
        { id: "A2", text: "An empty flush reports no sample." },
      ],
      tests: [{ test: "tests/flush-metrics.test.ts", proves: ["A1", "A2"] }],
      tasks: [
        {
          id: "T1",
          title: "Time each batch",
          files: ["src/cache/flush.ts", "src/cache/metrics.ts"],
          run: ["tests/flush-metrics.test.ts"],
          done: "tests/flush-metrics.test.ts passes.",
          proof: { command: "test", test: "" },
        },
      ],
    },
  ],
  external: [],
  testing: TESTING,
};

// docs/plans/review-v2/spec.md sections 6.22.5 and 6.22.6: the plan check of ABC-10688 finds a major problem, so its plan gets one
// repair. Each other plan check finds one minor problem.
const CHECK_MAJOR = {
  summary: "The map misses the release of the lock on a throw.",
  problems: [
    {
      id: "p1",
      severity: "major",
      part: 1,
      path: "src/cache/flush.ts",
      line: 6,
      text: "The plan does not say that write() can throw while the entry holds the lock.",
      fix: "Release the lock in a finally block, as the answers ask.",
    },
  ],
  coverage: READ_FLUSH,
};
const CHECK_MINOR = {
  summary: "The plan fits the code.",
  problems: [
    {
      id: "p1",
      severity: "minor",
      part: 1,
      path: "",
      line: null,
      text: "The plan names no test for an empty input.",
      fix: "Add a test for an empty input.",
    },
  ],
  coverage: READ_FLUSH,
};
const TASK_REPAIRED = {
  ...TASK_SPEC,
  repairs: [{ id: "p1", fixed: true, note: "T1 now releases the lock in a finally block." }],
};

// Write description on the own PR "Release the write lock after each entry".
const DESCRIBE = {
  title: "[ABC-10688] Release the write lock after each entry",
  description: [
    "## What changed and why",
    "",
    "`flush()` now takes the cache lock for each entry and releases it after the write. Before, one lock covered the whole batch, so a slow write blocked every reader.",
    "",
    "## How to test",
    "",
    "- Run `bun test tests/cache/flush.test.ts`.",
    "- Flush a batch of 1000 entries and read the cache in parallel. Reads no longer wait for the whole batch.",
    "",
    "## Risks",
    "",
    "- A reader can see a part of a batch. No caller relies on a whole batch today.",
  ].join("\n"),
  coverage: READ_FLUSH,
};

// spec.md section 6.12: the PR text of a task part, from the open-PR dialog. The sub-task part "Lock per entry" gets TASK_DESCRIBE,
// and the task "Count the lock waits" gets MULTI_DESCRIBE (SCENARIO match on its context/pr.md).
const TASK_DESCRIBE = {
  title: "Take the cache lock for each entry",
  description: [
    "## What changed and why",
    "",
    "`flush()` takes the cache lock for each entry and releases it after the write. A slow write no longer blocks every reader.",
    "",
    "## How to test",
    "",
    "- Run `bun test tests/cache/flush.test.ts`.",
    "- Flush a large batch and read the cache at the same time. The reads do not wait for the whole batch.",
    "",
    "## Risks",
    "",
    "- A reader can see a part of a batch. No caller relies on a whole batch today.",
  ].join("\n"),
  coverage: READ_FLUSH,
};
const MULTI_DESCRIBE = {
  title: "Count each wait for the lock",
  description: [
    "## What changed and why",
    "",
    "`lock_waits()` counts each wait for the lock, so the cache can report long lock waits. The app repository points at the new lib commit.",
    "",
    "## How to test",
    "",
    "- Run `make test` in lib.",
    "",
    "## Risks",
    "",
    "None found.",
  ].join("\n"),
  coverage: { read: ["lib/lock.c"], skipped: [], unavailable: [], notChecked: [] },
};

// The verify phase of a review run gets one tool call and no subagent (docs/plans/review-v2/spec.md section 1.6).
const NO_AGENTS = claudeStream(claudeDir, "check", "claude-synthetic/review-flat.jsonl");
const SCENARIO: Parameters<typeof runner.write>[0] = {
  fixture: claudeStream(claudeDir, "tree", "claude-synthetic/review-agent-tree.jsonl", DEMO_RESULT),
  // Two synthetic claude.ai connectors in the profile MCP dialog.
  mcpStatus: CONNECTOR_STATUS,
  replies: REPLIES,
  fix: FIX,
  answered: ANSWERED,
  verify: VERIFY,
  explain: EXPLAIN,
  describe: DESCRIBE,
  taskDescribe: TASK_DESCRIBE,
  discuss: DISCUSS,
  verdict: TASK_TALK,
  interview: TASK_INTERVIEW,
  spec: TASK_SPEC,
  planCheck: CHECK_MINOR,
  // suggested-checks.md section 7: the search for checks of PROJ2/web-app. The newest comment is thread 1.
  suggest: {
    checks: [
      {
        when: "a change adds a request to another server",
        look: "the request has a time limit",
        threads: [3, 4],
        why: "Without a limit, the page waits for a server that does not answer.",
      },
      {
        when: "a view shows a list from the server",
        look: "an empty list has its own text",
        threads: [1, 2],
        why: "The user could not tell an empty list from a list that still loads.",
      },
    ],
  },
  // find-commands.md section 2.3: "Find the commands" proposes the lint command of the CI configuration.
  findCommands: {
    summary: "The CI configuration runs the tests and the lint. The list of the task lacks the lint.",
    changes: [
      {
        op: "add",
        id: null,
        kind: "lint",
        name: "lint",
        argv: ["bun", "run", "lint"],
        timeoutSec: null,
        why: ".github/workflows/ci.yml:18 runs bun run lint.",
      },
    ],
    coverage: { read: [".github/workflows/ci.yml", "package.json"], skipped: [], unavailable: [], notChecked: [] },
  },
  taskReview: { summary: "The lock moves into the loop.", risks: [], questions: [], findings: [], coverage: READ_FLUSH },
  seq: {
    // The repair of ABC-10688 counts as the second spec run. Its result comes from match.
    spec: [{ spec: TASK_SPEC }, { spec: TASK_REPAIRED }, { spec: MULTI_SPEC }, { spec: SUB_SPEC }, { spec: SPEC_PR_SPEC }],
    "implement:build": [
      // ABC-10688 asks to allow one command (spec.md section 6.21.4). Its next try runs it.
      {
        bash: [{ command: BENCH, refused: "allowlist" }],
        implement: {
          summary: "Claude Code refused a command.",
          done: false,
          tests: [],
          question: null,
          specChange: "",
          allowRequest: [
            { pattern: "hyperfine *", command: BENCH, reason: "The step compares the flush time before and after the change." },
          ],
          notes: [],
          coverage: READ_FLUSH,
        },
      },
      {
        bash: [
          { command: BENCH, output: "Benchmark 1: bun run bench:flush\n  Time (mean ± σ):     41.2 ms ±   1.3 ms" },
          { command: "bun run bench:flush --entries 5000", output: "flush 5000 entries: 41 ms, longest lock hold: 0.2 ms" },
        ],
        writes: [
          { path: "repo/tests/flush.test.ts", text: TASK_TEST },
          { path: "repo/src/cache/flush.ts", text: TASK_FLUSH },
          // docs/plans/task-builder-v2.md section 7.6: a file for the user in ./out. The Log tab lists it with Download.
          { path: "out/flush-bench.md", text: "# Flush bench\n\n5000 entries: 41 ms. Longest lock hold: 0.2 ms.\n" },
        ],
        ticks: { path: "*", ids: ["*"] },
        // docs/plans/task-builder-v2.md section 7.3: Claude decides two details itself and goes on. The Task view lists them.
        implement: {
          summary: "Echo: the step is done.",
          done: true,
          tests: [],
          question: null,
          specChange: "",
          notes: [],
          coverage: READ_FLUSH,
          asks: [
            {
              decision: "How many entries does one flush batch take?",
              why: "The task names no batch size.",
              options: [
                { label: "500 entries", effect: "The lock waits at most 0.2 ms." },
                { label: "1000 entries", effect: "Fewer batches, longer lock holds." },
              ],
              recommended: 0,
              blocking: false,
            },
          ],
          assumptions: [
            {
              text: "The flush keeps its old log line.",
              why: "The task does not ask for new log output.",
              instead: "Log the batch count in each flush line.",
            },
          ],
        },
      },
      {
        writes: [
          { path: "repo/tests/lock.test.ts", text: MULTI_TEST },
          { path: "repo/lib/lock.c", text: MULTI_LOCK },
        ],
        ticks: { path: "*", ids: ["*"] },
      },
      {
        writes: [
          { path: "repo/tests/flush.test.ts", text: TASK_TEST },
          { path: "repo/src/cache/flush.ts", text: TASK_FLUSH },
        ],
        ticks: { path: "*", ids: ["*"] },
      },
    ],
    "implement:fix": [{ writes: [{ path: "repo/src/cache/flush.ts", text: TASK_FLUSH }] }],
    // fix-setup-checks.md section 5.3: the message of scripts/screenshots.ts adds a test that fails. "bun test" also failed on the part
    // base with the same error line (scripts/screenshots.ts LOCK_TEST), so the part stops at red_before with "Let Claude find a fix".
    "implement:instruct": [{ writes: [{ path: "repo/tests/throw.test.ts", text: THROW_TEST }] }],
    // fix-setup-checks.md section 5.2: "Let Claude find a fix" names a code cause and quotes the failed test of the output.
    "implement:repair": [
      {
        implement: {
          summary:
            "The command runs, and the new test of this part fails. The test expects the released lock state. The fix belongs in the code.",
          done: true,
          tests: [],
          question: null,
          specChange: "",
          notes: [],
          checkCause: { cause: "code", quote: "(fail) flush releases the lock when write throws" },
          coverage: READ_FLUSH,
        },
      },
      // fix-setup-checks.md section 5.4: the second "Let Claude find a fix" proposes a change of the approved test command. The plan
      // approval stored it as cmd1. scripts/screenshots.ts leaves the change open.
      {
        implement: {
          summary: "The new test waits for a slow write and reaches the default test time limit of bun.",
          done: true,
          tests: [],
          question: null,
          specChange: "",
          notes: [],
          commandChange: [
            {
              id: "cmd1",
              kind: "test",
              name: "test",
              argv: ["bun", "test", "--timeout", "20000", "tests/"],
              timeoutSec: 1200,
              why: "The lock test waits for a slow write. Give each test 20 s, and run only the tests folder, not the bench files.",
            },
          ],
          coverage: READ_FLUSH,
        },
      },
    ],
  },
  // The repair run holds the problems of the check, so it matches first.
  match: [
    { when: "## Problems of the plan check", seq: { spec: [{ spec: TASK_REPAIRED }] } },
    { when: "# Plan check of ABC-10688", seq: { planCheck: [{ planCheck: CHECK_MAJOR }] } },
    { when: TASK_ASK, seq: { reply: [{ replies: TASK_REPLIES }] } },
    // add-repo.md section 2: after "Add the repository", the run of ABC-10750 changes both repositories.
    {
      when: "repos/PROJ1/lib",
      seq: {
        "implement:build": [
          {
            writes: [
              { path: "repo/tests/flush.test.ts", text: TASK_TEST },
              { path: "repo/src/cache/flush.ts", text: TASK_FLUSH },
              { path: "repos/PROJ1/lib/lock.c", text: MULTI_LOCK },
            ],
            ...ASK_DONE,
          },
        ],
      },
    },
    // "Let Claude find the cause" of the failed QA build of ABC-10760. The log that the user pastes does not show the cause.
    {
      when: RED_KEY,
      seq: {
        "implement:look": [
          {
            implement: {
              summary: "The log does not show the cause.",
              done: true,
              tests: [],
              question: null,
              specChange: "",
              notes: [],
              coverage: READ_FLUSH,
              ci: { caused: "unclear", why: "The end of the log names no failed test and no error.", lines: [] },
            },
          },
        ],
      },
    },
    // The same task without the added repository.
    {
      when: ASK_KEY,
      seq: {
        "implement:build": [
          {
            writes: [
              { path: "repo/tests/flush.test.ts", text: TASK_TEST },
              { path: "repo/src/cache/flush.ts", text: TASK_FLUSH },
            ],
            ...ASK_DONE,
          },
        ],
      },
    },
    { when: "The app builds it for task ABC-10720 on the branch", seq: { describe: [{ taskDescribe: MULTI_DESCRIBE }] } },
  ],
  // The task runs and the re-check of posted findings get no subagent, as the verify phase.
  bySchema: Object.fromEntries(
    (["verify", "interview", "spec", "planCheck", "findCommands", "suggest", "implement", "recheck"] as const).map((k) => [
      k,
      { fixture: NO_AGENTS },
    ]),
  ),
};
runner.write(SCENARIO);
const SOURCE_PRS = [1001, 1002, 31, 210, 212, 77, 74, 33, 215, 9, 5, 2, 1004];
const remote = await reviewRemote(claudeDir, { ...Object.fromEntries(SOURCE_PRS.map((id) => [id, "source" as const])), 81: "next" });
// A task builds on the target branch of its PR (docs/plans/review-v2/spec.md section 6.2). The recorded PRs name topic/sample-4.
await git(["--git-dir", remote.remote, "update-ref", "refs/heads/topic/sample-4", remote.target], {
  env: gitEnv(join(claudeDir, "empty.gitconfig")),
});

// DEMO_PORT: scripts/screenshots.ts runs the demo on a spare port.
const PORT = Number(process.env.DEMO_PORT ?? 7399);
const WEB_DIR = resolve(import.meta.dir, "../dist/web");
const index = join(WEB_DIR, "index.html");
if (!existsSync(index)) {
  console.error(`Missing ${index}. Run "bun run build" first.`);
  process.exit(1);
}

type User = ReturnType<typeof S.secondUser>;
type Pr = S.RawPr & Record<string, unknown>;

const NOW = Date.now();
const min = (m: number) => NOW - m * 60_000;
const alex = S.secondUser();
const person = (slug: string, displayName: string): User => ({
  ...S.clone(alex),
  slug,
  name: slug,
  displayName,
  emailAddress: `${slug}@example.test`,
});
const maria = person("mlopez", "Maria Lopez");
const kenji = person("kito", "Kenji Ito");
const me = { ...S.clone(alex), slug: FAKE_USER, name: FAKE_USER, displayName: "Jordan Doe", emailAddress: `${FAKE_USER}@example.test` };

const fake = startFakeBitbucket();
const API = "/rest/api/1.0";
const prPath = (project: string, repo: string, id: number) => `${API}/projects/${project}/repos/${repo}/pull-requests/${id}`;

type Spec = {
  project: string;
  repo: string;
  id: number;
  title: string;
  author: User;
  reviewers: { user: User; status: string; lastReviewedCommit?: string }[];
  head: string;
  branch: string;
  minutes: number;
  description?: string;
};

function makePr(o: Spec): Pr {
  const pr = S.reviewPr() as Pr;
  const refs = [pr.fromRef, pr.toRef] as { displayId: string; repository: { slug: string; project: { key: string }; links: unknown } }[];
  for (const r of refs) {
    r.repository.slug = o.repo;
    r.repository.project.key = o.project;
    r.repository.links = { self: [{ href: `${fake.url}/projects/${o.project}/repos/${o.repo}/browse` }] };
  }
  Object.assign(pr, {
    id: o.id,
    title: o.title,
    description: o.description ?? "Synthetic demo data.",
    state: "OPEN",
    updatedDate: min(o.minutes),
    author: { user: o.author, role: "AUTHOR", approved: false, status: "UNAPPROVED" },
    reviewers: o.reviewers.map((r) => ({ role: "REVIEWER", approved: r.status === "APPROVED", ...r })),
    links: { self: [{ href: `${fake.url}/projects/${o.project}/repos/${o.repo}/pull-requests/${o.id}` }] },
  });
  pr.fromRef.latestCommit = o.head;
  (pr.toRef as { latestCommit: string }).latestCommit = remote.target;
  Object.assign(refs[0] as object, { id: `refs/heads/${o.branch}`, displayId: o.branch });
  return pr;
}

const HEAD_A = remote.source;
const HEAD_B = remote.next;
// I review with this status. A last reviewed commit equal to the head means no new commits.
const reviewing = (user: User, status = "UNAPPROVED", lastReviewedCommit?: string) => [
  { user: me, status, lastReviewedCommit },
  { user, status: "UNAPPROVED" },
];

const prs = {
  // Your turn: an unread reply in my inline thread. Also a resolved thread and a thread between others.
  yourTurn: makePr({
    project: "PROJ1",
    repo: "sample-repo-2",
    id: 1001,
    title: "[ABC-10145] Take the cache lock inside evict",
    author: alex,
    reviewers: reviewing(maria, "NEEDS_WORK", HEAD_A),
    head: HEAD_A,
    branch: "bugfix/ABC-10145-evict-takes-cache-lock",
    minutes: 8,
    description: "evict() now takes the cache lock itself. The trim pass runs after the lock ends.",
  }),
  // Review requested, with a thread between two others.
  requested: makePr({
    project: "PROJ1",
    repo: "sample-repo-2",
    id: 1002,
    title: "Add retry budget to the upload client",
    author: maria,
    reviewers: reviewing(kenji),
    head: HEAD_A,
    branch: "feature/ABC-10620-retry-budget",
    minutes: 95,
  }),
  // New commits since my review. My last reply waits.
  commits: makePr({
    project: "PROJ1",
    repo: "sample-repo-3",
    id: 81,
    title: "Batch cache writes in the sync worker",
    author: alex,
    reviewers: reviewing(maria, "NEEDS_WORK", HEAD_A),
    head: HEAD_B,
    branch: "feature/ABC-10613-batch-writes",
    minutes: 50,
  }),
  // New comments between others on a PR that I approved. The description holds a key that the rules skip.
  comments: makePr({
    project: "PROJ2",
    repo: "api",
    id: 31,
    title: "Paginate the audit log query",
    author: alex,
    reviewers: reviewing(kenji, "APPROVED", HEAD_A),
    head: HEAD_A,
    branch: "feature/audit-paging",
    minutes: 600,
    description: "Part of ABC-10598. Keeps UTF-8 user names intact.",
  }),
  // Waiting on others: my reply is the newest message.
  waiting: makePr({
    project: "PROJ2",
    repo: "web-app",
    id: 210,
    title: "Show build status on the release page",
    author: kenji,
    reviewers: reviewing(alex, "NEEDS_WORK", HEAD_A),
    head: HEAD_A,
    branch: "feature/build-status",
    minutes: 170,
  }),
  // Quiet: one resolved thread.
  quiet: makePr({
    project: "PROJ2",
    repo: "web-app",
    id: 212,
    title: "Cache the release notes per tag",
    author: maria,
    reviewers: reviewing(kenji, "NEEDS_WORK", HEAD_A),
    head: HEAD_A,
    branch: "chore/ABC-10577-notes-cache",
    minutes: 2000,
  }),
  // D1: merged after a reply to me, so it stays in Needs you with "Merged." first.
  merging: makePr({
    project: "PROJ1",
    repo: "sample-repo-3",
    id: 77,
    title: "Drop the legacy export endpoint",
    author: kenji,
    reviewers: reviewing(maria, "APPROVED", HEAD_A),
    head: HEAD_A,
    branch: "chore/drop-export",
    minutes: 300,
  }),
  // Declined with no new message: Done.
  declined: makePr({
    project: "PROJ1",
    repo: "sample-repo-3",
    id: 74,
    title: "Inline the export helper",
    author: alex,
    reviewers: reviewing(kenji, "APPROVED", HEAD_A),
    head: HEAD_A,
    branch: "chore/ABC-10544-inline-export",
    minutes: 4000,
  }),
  // The activities fail in phase 2: the row shows an incomplete check.
  broken: makePr({
    project: "PROJ2",
    repo: "api",
    id: 33,
    title: "Index the audit log by user",
    author: maria,
    reviewers: reviewing(alex),
    head: HEAD_A,
    branch: "feature/ABC-10640-audit-index",
    minutes: 700,
  }),
  // My PR: two read threads by a reviewer, so it is my turn in two threads.
  authored: makePr({
    project: "PROJ2",
    repo: "web-app",
    id: 215,
    title: "Move date formatting into one helper",
    author: me,
    reviewers: [{ user: kenji, status: "NEEDS_WORK" }],
    head: HEAD_A,
    branch: "chore/ABC-10655-date-helper",
    minutes: 2900,
  }),
  // On the dashboard, but unfollowed below. It shows only in Reviewing.
  unfollowed: makePr({
    project: "PROJ3",
    repo: "tools",
    id: 9,
    title: "Pin the linter version",
    author: kenji,
    reviewers: reviewing(maria),
    head: HEAD_A,
    branch: "chore/pin-linter",
    minutes: 3100,
  }),
};
const own = Object.assign(S.ownPr() as Pr, {
  title: "[ABC-10701] Replace the polling timer with a scheduler",
  updatedDate: min(12),
  reviewers: [{ user: alex, role: "REVIEWER", approved: false, status: "NEEDS_WORK" }],
  links: { self: [{ href: `${fake.url}/users/${FAKE_USER}/repos/sample-repo-1/pull-requests/2` }] },
});
own.fromRef.latestCommit = remote.source;
for (const r of [own.fromRef, own.toRef] as unknown as { repository: { links: unknown } }[])
  r.repository.links = { self: [{ href: `${fake.url}/users/${FAKE_USER}/repos/sample-repo-1/browse` }] };
(own.toRef as { latestCommit: string }).latestCommit = remote.target;
// Judge comments: my PR. The reviewer asks for three changes. The judge run finds them valid, partly valid, and not valid (REPLIES).
// The demo clone below is the clone of PROJ1/sample-repo-4, so Apply commits there.
const fixing = makePr({
  project: "PROJ1",
  repo: "sample-repo-4",
  id: 1004,
  title: "[ABC-10688] Release the write lock after each entry",
  author: me,
  reviewers: [{ user: alex, status: "NEEDS_WORK" }],
  head: HEAD_A,
  branch: "fix/ABC-10688-flush-lock",
  minutes: 20,
  description: "flush() takes the write lock per entry, so a long flush no longer blocks the readers.",
});
// The PR of ABC-10760. It has its own head commit, because the builds belong to a commit.
const redHead = await (async () => {
  const id = { name: "Jordan Doe", email: `${FAKE_USER}@example.test` };
  const env = {
    ...gitEnv(join(claudeDir, "empty.gitconfig")),
    ...{ GIT_AUTHOR_NAME: id.name, GIT_AUTHOR_EMAIL: id.email, GIT_COMMITTER_NAME: id.name, GIT_COMMITTER_EMAIL: id.email },
  };
  const g = async (args: string[]) => (await git(["--git-dir", remote.remote, ...args], { env })).trim();
  const head = await g(["commit-tree", `${HEAD_A}^{tree}`, "-p", remote.target, "-m", `${RED_KEY} ${RED_TITLE}`]);
  for (const ref of [`refs/heads/${RED_BRANCH}`, "refs/pull-requests/1060/from"]) await g(["update-ref", ref, head]);
  return head;
})();
const red = makePr({
  project: "PROJ1",
  repo: "sample-repo-4",
  id: 1060,
  title: `[${RED_KEY}] ${RED_TITLE}`,
  author: me,
  reviewers: [{ user: alex, status: "UNAPPROVED" }],
  head: redHead,
  branch: RED_BRANCH,
  minutes: 30,
  description: "flush() takes the write lock per entry, so the readers run between two entries.",
});
// Not on the dashboard. Paste its URL into the filter to follow it.
const extra = makePr({
  project: "PROJ3",
  repo: "tools",
  id: 5,
  title: "Lint the release scripts",
  author: maria,
  reviewers: [{ user: alex, status: "UNAPPROVED" }],
  head: HEAD_A,
  branch: "chore/lint-scripts",
  minutes: 45,
});

const pathOf = (p: Pr) => {
  const to = p.toRef as { repository: { slug: string; project: { key: string } } };
  return prPath(to.repository.project.key, to.repository.slug, p.id);
};

// Phase 1 is the first import: everything counts as read. Phase 2 adds new activity.
let phase = 1;
const base = () => S.activities("activities-nested-reply.json");
const ROOT = 1000003;

function reply(list: S.Activity[], parent: number, id: number, user: User, minutes: number, text: string) {
  const out = S.addReply(list, parent, id, user);
  const c = S.findComment(out, id);
  Object.assign(c, { text, createdDate: min(minutes), updatedDate: min(minutes) });
  return out;
}

// code: 7 lines around the commented line. The middle line is the commented, added line. task: a BLOCKER task in that state.
type ThreadOpts = { path?: string; line?: number; resolved?: boolean; code?: string[]; task?: "OPEN" | "RESOLVED" };

// The activity diff of an inline comment, in the shape of fixtures/bitbucket/activities-v3-after-write.json.
function diffOf(line: number, code: string[]) {
  const at = (i: number) => ({ source: line - 3 + (i > 3 ? i - 1 : i), destination: line - 3 + i, line: code[i] ?? "", truncated: false });
  const seg = (type: string, from: number, to: number) => ({
    type,
    lines: code
      .slice(from, to)
      .map((_, k) => at(from + k))
      .filter((l) => l.destination > 0),
    truncated: false,
  });
  return {
    hunks: [{ segments: [seg("CONTEXT", 0, 3), seg("ADDED", 3, 4), seg("CONTEXT", 4, code.length)], truncated: false }],
    truncated: false,
  };
}

// A new root comment. A path gives an inline comment on an added line.
function thread(list: S.Activity[], id: number, user: User, minutes: number, text: string, o: ThreadOpts = {}): S.Activity[] {
  const root = S.clone(S.findComment(base(), ROOT));
  Object.assign(root, { id, version: 0, text, author: user, createdDate: min(minutes), updatedDate: min(minutes), comments: [] });
  if (o.path) root.anchor = { path: o.path, line: o.line, lineType: "ADDED", fileType: "TO" };
  if (o.resolved) root.threadResolved = true;
  if (o.task) Object.assign(root, { severity: "BLOCKER", state: o.task, version: o.task === "RESOLVED" ? 1 : 0 });
  const diff = o.code && o.line ? { diff: diffOf(o.line, o.code) } : {};
  return [...S.clone(list), { id: id + 9_000_000, action: "COMMENTED", commentAction: "ADDED", comment: root, ...diff }];
}

const none = (): S.Activity[] => [];

// Thread history (docs/plans/thread-outcome.md section 10) of my PR "Replace the polling timer": a reply run drafts, I edit the
// draft, a fix commit revises it, I use the revision, post it, and resolve the thread. The fix commit is the PR head, so it is pushed.
const HISTORY = 3000;
const HISTORY_SHORT = HEAD_A.slice(0, 7);
const HISTORY_AI = "Right. I will stop the timer in dispose().";
const HISTORY_MINE = "Right. dispose() now stops the timer before the scheduler starts.";
const HISTORY_POSTED = `${HISTORY_MINE}\n\nFixed in ${HISTORY_SHORT}: dispose() clears the timer first.`;

// The re-check of posted findings (docs/plans/review-v2/recheck-findings.md): an earlier review run of PR 1001 posted this finding as
// thread RECHECK. The finding is wrong: line 3 of the source head takes the lock before line 4. FLUSH_LINES are lines 1 to 7 of
// src/cache/flush.ts at the source head (tests/support/review-fixture.ts FLUSH_HEAD).
const RECHECK = 1160;
const FLUSH_LINES = [
  "export function flush(cache: Cache) {",
  "  for (const entry of cache.dirty()) {",
  "    const lock = cache.lock();",
  "    write(entry);",
  "    lock.release();",
  "  }",
  "}",
];
const WRONG = {
  path: "src/cache/flush.ts",
  side: "new",
  line: 4,
  lineEnd: null,
  anchorText: "write(entry);",
  severity: "major",
  category: "Concurrency",
  title: "write() runs without the cache lock",
  body: "`write(entry)` runs without the cache lock. A reader can see a half-written entry.",
  evidence: "",
  evidenceStatus: "code",
  confidence: "medium",
  agent: null,
  trigger: "A reader gets an entry while `write()` changes it.",
  cause: null,
  anchor: { state: "exact", path: "src/cache/flush.ts", oldPath: null, line: 4, lineEnd: null, excerpt: [] },
};
const WITHDRAW = {
  verdict: "invalid",
  reason: "src/cache/flush.ts:3 takes the lock before `write(entry)` on line 4, and line 5 releases it.",
  reply:
    "I checked this again. Line 3 takes the cache lock before `write(entry)`, and line 5 releases it. My earlier point was wrong. Thanks.",
};

const activities = new Map<Pr, () => S.Activity[]>([
  [
    prs.yourTurn,
    () => {
      let t = thread(none(), 1100, me, 300, "Does evict() still need the caller to hold the lock?", {
        path: "src/cache/evict.ts",
        line: 42,
        code: [
          "export function evict(cache: Cache, budget: number) {",
          "  let freed = 0;",
          "  for (const key of cache.oldest()) {",
          "    cache.lock.acquire();",
          "    freed += cache.drop(key);",
          "    if (freed >= budget) break;",
          "  }",
        ],
      });
      // A posted question of an earlier review run (seeded below). The answer is partial, so a review drafts a follow-up question.
      t = thread(t, 1150, me, 298, "Does trim() still run while evict() holds the lock?");
      // A posted finding of the same run that nobody answered. The next review re-checks it (seeded below).
      t = thread(t, RECHECK, me, 297, `**Major:** ${WRONG.body}`, { path: WRONG.path, line: WRONG.line, code: FLUSH_LINES });
      t = reply(t, 1150, 1151, kenji, 290, "Usually not. The timer can start it, though.");
      t = thread(t, 1140, maria, 275, "Add a test for an empty cache before this merges.", { task: "OPEN" });
      t = thread(t, 1110, maria, 280, "Typo in the comment above trim().", { path: "src/cache/trim.ts", line: 8, resolved: true });
      t = reply(t, 1110, 1111, alex, 270, "Fixed.");
      t = thread(t, 1120, maria, 260, "Can the eviction policy own the budget?");
      // A read side branch of 3 messages folds to one row.
      t = reply(t, 1120, 1130, kenji, 258, "The budget also feeds the stats page.");
      t = reply(t, 1130, 1131, maria, 257, "Then the stats page reads it from the policy.");
      t = reply(t, 1131, 1132, kenji, 256, "Fine with me.");
      // A main line deeper than 4 levels: the middle folds, and replies below level 4 quote their parent.
      t = reply(t, 1120, 1121, alex, 250, "Yes. That comes in the next pull request.");
      t = reply(t, 1121, 1122, me, 240, "Then keep the budget field private until then.");
      t = reply(t, 1122, 1123, alex, 230, "It is private now. The config reads it through a getter.");
      t = reply(t, 1123, 1124, maria, 220, "The getter copies the struct on every call.");
      t = reply(t, 1124, 1125, alex, 210, "It returns a const reference now.");
      return phase === 1 ? t : reply(t, 1100, 1101, alex, 8, "It takes the cache lock itself now. Callers must not lock.");
    },
  ],
  [
    prs.requested,
    () => reply(thread(none(), 1200, kenji, 90, "Is the budget per request or per upload?"), 1200, 1201, maria, 85, "Per upload."),
  ],
  [
    prs.commits,
    () => {
      let t = thread(none(), 1300, me, 400, "Flush the batch before the write lock?", {
        path: "src/sync/worker.ts",
        line: 118,
        code: [
          "  async run(batch: Write[]) {",
          "    const lock = await this.store.writeLock();",
          "    try {",
          "      await this.flush(batch);",
          "      await this.store.commit();",
          "    } finally {",
          "      lock.release();",
        ],
      });
      t = reply(t, 1300, 1301, alex, 380, "Done in the next push.");
      return reply(t, 1300, 1302, me, 370, "Thanks. I will look again after the push.");
    },
  ],
  [
    prs.comments,
    () => {
      if (phase === 1) return none();
      const t = thread(none(), 1400, kenji, 40, "The cursor skips rows with equal timestamps.", { path: "src/audit/query.ts", line: 57 });
      return reply(t, 1400, 1401, alex, 25, "Good catch. I add the row ID as a tiebreak.");
    },
  ],
  [
    prs.waiting,
    () => {
      let t = thread(none(), 1500, me, 200, "Does the badge update without a reload?");
      t = reply(t, 1500, 1501, kenji, 180, "Yes, through the poll.");
      return reply(t, 1500, 1502, me, 170, "Then show the time of the last poll next to it.");
    },
  ],
  [
    prs.quiet,
    () =>
      reply(thread(none(), 1600, kenji, 2100, "Is the cache size capped?", { resolved: true }), 1600, 1601, me, 2050, "Yes, at 50 tags."),
  ],
  [
    prs.merging,
    () => {
      const t = thread(none(), 1700, me, 400, "Is any client still on the export endpoint?");
      return phase === 1 ? t : reply(t, 1700, 1701, kenji, 15, "None in the logs since May. Merged. Thanks for the quick review.");
    },
  ],
  [prs.declined, () => thread(none(), 1800, me, 4100, "This moves the helper back into three files. Is that the plan?")],
  [prs.broken, none],
  [
    prs.authored,
    () => {
      const t = thread(none(), 1900, kenji, 2800, "Use Intl.DateTimeFormat here.", { path: "src/date/format.ts", line: 12 });
      return thread(t, 1910, kenji, 2790, "Please add a test for the leap day.", { task: "RESOLVED" });
    },
  ],
  [prs.unfollowed, none],
  [
    fixing,
    () => {
      let t = thread(none(), 2000, alex, 45, "Release the lock in a `finally` block, so a throwing `write()` cannot leave it held.", {
        path: "src/cache/flush.ts",
        line: 5,
        code: [
          "  for (const entry of cache.dirty()) {",
          "    const lock = cache.lock();",
          "    write(entry);",
          "    lock.release();",
          "  }",
          "}",
          "",
        ],
      });
      t = thread(t, 2010, alex, 40, "Note the lock order in the README, so the next change keeps it.");
      return thread(t, 2020, alex, 35, "Take the lock once, before the loop. Another writer can run between two entries.");
    },
  ],
  [
    own,
    () => {
      // Thread history (seeded below): Alex asks for a change, my reply from a PR Review Inbox draft answers, and I resolve the thread.
      let t = thread(base(), HISTORY, alex, 150, "Stop the old timer in dispose(). It still fires after the scheduler takes over.");
      t = S.resolveThread(reply(t, HISTORY, HISTORY + 1, me, 110, HISTORY_POSTED), HISTORY, me, min(109));
      if (phase === 1) return t;
      return reply(
        reply(t, ROOT, 1000040, alex, 6, "The scheduler drops a tick on wake."),
        ROOT,
        1000041,
        kenji,
        3,
        "Seen the same on my laptop.",
      );
    },
  ],
  [extra, base],
  ...(withRed ? [[red, none] as const] : []),
]);

// Commits and changed files of each PR (plan v3 WP4). PR 81 has one commit after my review.
// Every PR head is HEAD_A, HEAD_B, or redHead of the demo remote, and every target head is remote.target.
const [recorded] = fixture<{ values: Record<string, unknown>[] }>("pull-request-commits-page.json").body.values;
const commit = (id: string, parent: string, message: string, author: User, minutes: number) => ({
  ...S.clone(recorded),
  id,
  displayId: id.slice(0, 11),
  message,
  author,
  committer: author,
  authorTimestamp: min(minutes),
  committerTimestamp: min(minutes),
  parents: [{ id: parent, displayId: parent.slice(0, 11) }],
});
// The changed files as Bitbucket lists them: the diff from the merge base to the source head, read from the demo remote.
// So the forge list and the git diff of Files give the same files.
const CHANGE_TYPE: Record<string, string> = { A: "ADD", M: "MODIFY", D: "DELETE", R: "MOVE", C: "COPY", T: "MODIFY" };
async function changesOf(head: string) {
  const g = async (args: string[]) => git(["--git-dir", remote.remote, ...args], { env: gitEnv(join(claudeDir, "empty.gitconfig")) });
  const base = (await g(["merge-base", remote.target, head])).trim();
  const out = (await g(["diff", "--name-status", "-z", "-M", base, head])).split("\0").filter(Boolean);
  const list: { path: { toString: string }; srcPath?: { toString: string }; type: string }[] = [];
  for (let i = 0; i < out.length; ) {
    const kind = (out[i++] ?? "")[0] ?? "";
    const src = kind === "R" || kind === "C" ? out[i++] : undefined;
    const path = out[i++] ?? "";
    list.push({ path: { toString: path }, ...(src && { srcPath: { toString: src } }), type: CHANGE_TYPE[kind] ?? "MODIFY" });
  }
  return list;
}
const CHANGES = new Map([
  [HEAD_A, await changesOf(HEAD_A)],
  [HEAD_B, await changesOf(HEAD_B)],
  [redHead, await changesOf(redHead)],
]);

// Merged and declined in phase 2. Both leave the dashboard and stay followed.
const closed = new Map<Pr, string>([
  [prs.merging, "MERGED"],
  [prs.declined, "DECLINED"],
]);

let firstId = 5_000_000;
for (const [pr, list] of activities) {
  // Posted comments and replies show in the next sync (plan v3 WP13a).
  const posts = S.commentPosts(pathOf(pr), list, me, firstId);
  firstId += 10_000;
  Object.assign(fake.routes, posts.routes);
  fake.routes[key("GET", `${pathOf(pr)}/activities`)] = () =>
    phase === 2 && pr === prs.broken
      ? { status: 500, body: { errors: [{ message: "Internal error." }] } }
      : { status: 200, body: S.onePage(posts.activities()) };
  const author = (pr.author as { user: User }).user;
  const head = pr.fromRef.latestCommit;
  const title = String(pr.title).replace(/^\[[A-Z0-9-]+\] /, "");
  const commits =
    head === HEAD_B
      ? [commit(HEAD_B, HEAD_A, "Flush the batch before the write lock", author, 60), commit(HEAD_A, remote.target, title, author, 500)]
      : [commit(head, remote.target, title, author, 500)];
  fake.routes[key("GET", `${pathOf(pr)}/commits`)] = { status: 200, body: S.onePage(commits) };
  fake.routes[key("GET", `${pathOf(pr)}/changes`)] = { status: 200, body: S.onePage(CHANGES.get(head) ?? []) };
  reviewWrites(fake, pathOf(pr), pr as unknown as Parameters<typeof reviewWrites>[2]);
  fake.routes[key("GET", pathOf(pr))] = () => {
    const state = phase === 2 ? closed.get(pr) : undefined;
    return { status: 200, body: state ? { ...pr, state, updatedDate: min(15) } : pr };
  };
  // Write description: Update on Bitbucket. Version + 1, or 409 on a stale version, as Gate G4 recorded it.
  fake.routes[key("PUT", pathOf(pr))] = async (req) => {
    const body = (await req.json()) as { version?: number; title?: string; description?: string };
    const cur = pr as unknown as { version: number; title: string; description?: string };
    if (body.version !== cur.version) return { status: 409, body: { errors: [{ message: "The pull request version is out of date." }] } };
    Object.assign(cur, { title: body.title ?? cur.title, description: body.description ?? cur.description, version: cur.version + 1 });
    return { status: 200, body: pr };
  };
}

fake.routes[key("GET", S.DASHBOARD_PATH)] = (req) => {
  const role = new URL(req.url).searchParams.get("role");
  const open = Object.values(prs).filter((p) => p !== prs.authored && !(phase === 2 && closed.has(p)));
  return { status: 200, body: S.onePage(role === "AUTHOR" ? [own, prs.authored, fixing, ...(withRed ? [red] : [])] : open) };
};

// The fake Jira serves every ABC task of the listed PRs, with the PR title as the summary. Each task lists the fixture
// attachments screenshot.png and sync-worker.log (fixtures/jira/README.md). ABC-10688 adds a dump that runs list by name only.
const jira = startFakeJira();
for (const p of [...Object.values(prs), fixing]) {
  const k = JSON.stringify(p).match(/ABC-\d+/)?.[0];
  if (k) jira.addIssue(k, String(p.title).replace(/^\[ABC-\d+\]\s*/, ""));
}
const dump = Buffer.concat([Buffer.from("MDMP", "latin1"), Buffer.alloc(4092)]);
jira.attach("ABC-10688", { id: "10102", filename: "flush-hang.dmp", mimeType: "application/octet-stream", body: dump });

// "Open the PR" of a task (docs/plans/review-v2/spec.md section 6.9): the PR create of PROJ1/sample-repo-4. The repository GET stays
// absent, as before. The open-PR list of each repository shows its demo PRs (PR context peers). A new PR gets an empty activity page.
// A task builds on the default branch of the repository (spec.md section 6.16.3), the target of the recorded PRs.
const taskWrites = repoWrites(fake, "PROJ1", "sample-repo-4", { defaultBranch: "topic/sample-4" });
Object.assign(fake.routes, prLists(fake, [...activities.keys()].map(pathOf)));
// suggested-checks.md section 3: the merged PRs of PROJ2/web-app, each with one comment whose line changed later.
addPastPrs(
  fake.routes,
  "PROJ2",
  "web-app",
  (
    [
      [188, "src/api/releases.ts", 42, "This request has no time limit. When the build server hangs, the page never loads."],
      [195, "src/api/statuses.ts", 18, "Same as for the release list: please add a time limit to this call."],
      [201, "src/ui/TagPicker.tsx", 77, 'An empty answer shows a blank list. Please show "No tags yet".'],
      [204, "src/ui/BuildList.tsx", 31, "Without builds, this shows nothing. I cannot tell if it still loads."],
    ] as const
  ).map(([id, path, line, text]) => ({
    id,
    closed: Date.now(),
    comments: [{ id: 8600 + id, text, anchor: { path, line }, excerpt: false }],
  })),
);
delete fake.routes[key("GET", taskWrites.path)];
// A real server answers a PR create with the pushed commit and the time. Without them, the new PR looks old, and "Description may be out of
// date" shows.
const realPrs = (writes: typeof taskWrites, dir: string) => {
  const k = key("POST", `${writes.path}/pull-requests`);
  const create = fake.routes[k];
  fake.routes[k] = async (req) => {
    const res = typeof create === "function" ? await create(req) : { status: 404 };
    const id = "body" in res ? (res.body as { id?: number } | undefined)?.id : undefined;
    const pr = id === undefined ? undefined : writes.prs.get(id);
    if (!pr) return res;
    const g = (args: string[]) => git(["--git-dir", dir, ...args], { env: gitEnv(join(claudeDir, "empty.gitconfig")) });
    for (const ref of [pr.fromRef, pr.toRef]) ref.latestCommit = (await g(["rev-parse", ref.id])).trim();
    // The PR ref follows each push to the source branch, as on a real server.
    await g(["symbolic-ref", `refs/pull-requests/${id}/from`, pr.fromRef.id]);
    pr.createdDate = pr.updatedDate = Date.now();
    return res;
  };
};
realPrs(taskWrites, remote.remote);
const createTaskPr = fake.routes[key("POST", `${taskWrites.path}/pull-requests`)];
fake.routes[key("POST", `${taskWrites.path}/pull-requests`)] = async (req) => {
  const res = typeof createTaskPr === "function" ? await createTaskPr(req) : { status: 404 };
  const id = "body" in res ? (res.body as { id?: number } | undefined)?.id : undefined;
  if ("status" in res && res.status === 201 && id !== undefined) {
    const path = `${taskWrites.path}/pull-requests/${id}`;
    fake.routes[key("GET", `${path}/activities`)] = { status: 200, body: S.onePage([]) };
    const pr = taskWrites.prs.get(id);
    if (pr?.fromRef.id.includes("ABC-10732"))
      setTimeout(() => {
        const asks = thread([], 2900, kenji, 0, TASK_ASK, {
          path: "src/cache/flush.ts",
          line: 3,
          code: ["", ...TASK_FLUSH.split("\n").slice(0, 6)],
        });
        const posts = S.commentPosts(path, () => thread(asks, 2910, alex, 0, TASK_DOUBT), me, 5_900_001);
        Object.assign(fake.routes, posts.routes);
        fake.routes[key("GET", `${path}/activities`)] = () => ({ status: 200, body: S.onePage(posts.activities()) });
        pr.version++;
        pr.updatedDate = Date.now();
        void sync.syncNow();
      }, TASK_COMMENTS_MS).unref();
  }
  return res;
};

// The task of several repositories: PROJ1/app with the submodule PROJ1/lib and a submodule of another server, each in a temp remote.
const multi = await taskRepoSet(claudeDir, fake, "PROJ1", {
  app: { "README.md": "# Cache service\n", "src/cache/wait.ts": "export const maxWaitMs = 50;\n" },
  lib: { "lock.c": "int lock_waits(void) { return 0; }\n" },
});
realPrs(multi.forges.app, multi.app.remote);
realPrs(multi.forges.lib, multi.lib.remote);
jira.addIssue(MULTI_KEY, "Count the lock waits");
jira.addIssue(SPEC_PR_KEY, SPEC_PR_SPEC.title);
jira.addIssue(ASK_KEY, ASK_TITLE);
jira.addIssue(RED_KEY, RED_TITLE);
// The task with sub-tasks: ABC-10733 is blocked by ABC-10732 in the tracker.
jira.addSubtasks(
  SUB_KEY,
  [
    { key: "ABC-10731", summary: "Batch the cache writes", category: "done" },
    { key: "ABC-10732", summary: "Take the lock per entry", category: "indeterminate" },
    { key: "ABC-10733", summary: "Report the lock wait", category: "new" },
    { key: "ABC-10734", summary: "Test the flush order", category: "new" },
  ],
  [["ABC-10733", "ABC-10732"]],
);
// Jira gives each attachment its own ID, but addIssue lists the parent fixture files on each sub-task. So the sub-tasks list their own
// files instead: ABC-10732 a log, ABC-10733 an image, and ABC-10734 none (spec.md section 6.20.3).
for (const k of ["ABC-10731", "ABC-10732", "ABC-10733", "ABC-10734"]) {
  const res = jira.routes[key("GET", `/rest/api/2/issue/${k}`)];
  if (res && typeof res !== "function" && "body" in res) (res.body as { fields: { attachment: unknown[] } }).fields.attachment.length = 0;
}
jira.attach("ABC-10732", { id: "10110", filename: "lock-trace.log", mimeType: "text/plain", body: logOf(768) });
jira.attach("ABC-10733", { id: "10111", filename: "wait-chart.png", mimeType: "image/png", body: pngOf(1536) });

// docs/plans/ci-builds.md, Layer A: the build statuses by commit. PR 81 alone has HEAD_B, so its build fails and the others pass.
// repoWrites replaces the stats route, so this comes after the last call.
const ciUrl = (job: string, n: number) => `https://ci.example.test/job/${job}/${n}/`;
const builds = buildStatuses(fake);
builds.set(HEAD_A, [
  { key: "lint", state: "SUCCESSFUL", name: "lint", url: ciUrl("lint", 412) },
  { key: "unit", state: "SUCCESSFUL", name: "unit tests", url: ciUrl("unit", 977) },
]);
builds.set(HEAD_B, [
  { key: "unit", state: "FAILED", name: "unit tests", url: ciUrl("unit", 978) },
  { key: "lint", state: "SUCCESSFUL", name: "lint", url: ciUrl("lint", 413) },
  { key: "e2e", state: "INPROGRESS", name: "e2e", url: ciUrl("e2e", 120) },
]);

// ABC-10760: the app build also fails on the target branch, so the PR did not break it.
const RED_BUILD = { key: "app", name: "app build", url: ciUrl("app", 231) };
builds.set(redHead, [
  { ...RED_BUILD, state: "FAILED" },
  { key: "qa", state: "FAILED", name: "QA tests", url: ciUrl("qa", 58) },
  { key: "lint", state: "SUCCESSFUL", name: "lint", url: ciUrl("lint", 414) },
]);
builds.set(remote.target, [
  { ...RED_BUILD, state: "FAILED", url: ciUrl("app", 230) },
  { key: "qa", state: "SUCCESSFUL", name: "QA tests", url: ciUrl("qa", 57) },
]);

// The user's clone of PROJ1/sample-repo-4: a temp clone of the demo remote on the PR source branch at its head, outside the data
// folder. Its own identity and no signing, so a commit never waits for a prompt. The commit runs the user's hooks, as Apply does.
const cloneDir = realpathSync.native(mkdtempSync(join(tmpdir(), "review-loop-demo-clone-")));
const cloneEnv = gitEnv(join(claudeDir, "empty.gitconfig"));
const inClone = (args: string[]) => git(["-C", cloneDir, ...args], { env: cloneEnv });
await git(["clone", "-q", "--no-checkout", remote.remote, cloneDir], { env: cloneEnv });
await inClone(["fetch", "-q", "origin", `+refs/pull-requests/${fixing.id}/from:refs/remotes/origin/pr/${fixing.id}`]);
await inClone(["checkout", "-q", "-B", "fix/ABC-10688-flush-lock", HEAD_A]);
const cloneConfig: [string, string][] = [
  ["user.name", "Jordan Doe"],
  ["user.email", `${FAKE_USER}@example.test`],
  ["commit.gpgsign", "false"],
];
for (const [k, v] of cloneConfig) await inClone(["config", k, v]);

// The prototype rules: every source, the default pattern, only the fictional key ABC.
const pattern = String.raw`[A-Z][A-Z0-9]+-\d+`;
writeConfig(dataDir, {
  baseUrl: fake.url,
  userSlug: FAKE_USER,
  notifications: false,
  taskRules: (["branch", "title", "description"] as const).map((source) => ({ source, pattern, keys: ["ABC"] })),
  taskLink: "https://tracker.example.test/browse/{key}",
  jira: { baseUrl: jira.url },
  // The demo remote has a branch "feature", so a "feature/" task branch cannot exist there (git refs are paths).
  taskBranchPrefixes: ["task/", "bugfix/", "hotfix/"],
  // General gets skills and an MCP server of the synthetic config, so the brief, the run setup, and Settings show them.
  // Its edited turn cap shows the field reset in the Settings screenshot.
  profiles: SHIPPED_PROFILES.map((p) =>
    p.id === "general"
      ? {
          ...p,
          maxTurns: 150,
          skills: ["test-check", "review-kit:naming"],
          alwaysSkills: ["test-check"],
          mcp: [{ server: "team-wiki", tools: ["search", "lookup"] }],
        }
      : p,
  ),
});
const secrets = createSecrets(null);
await secrets.set(FAKE_TOKEN);
const jiraSecrets = createSecrets(null, "jira-token");
await jiraSecrets.set(JIRA_TOKEN);
const settings = createSettings({ dir: dataDir, secrets, jiraSecrets });
const live = createLive();
const sync = createSyncEngine({ settings, live });
const review = createReviewJobs({
  settings,
  live,
  dataDir,
  runnerCommand: runner.command,
  listTools: stubListTools,
  // The recorded PRs share one source and target. The PR of a task has its own branches.
  gitRemote: async (ref) => {
    const at = await remote.gitRemote();
    const pr = ref.project === "PROJ1" && ref.repo === "sample-repo-4" ? taskWrites.prs.get(ref.id) : undefined;
    return pr ? { ...at, sourceRef: pr.fromRef.id, targetRef: pr.toRef.id } : at;
  },
  // A task pushes its branch to the demo remote, on "Open the PR" only. PROJ1/app and PROJ1/lib have their own remotes.
  repoRemote: async (project, repo) => ({ url: multi.remotes[`${project}/${repo}`] ?? remote.remote, config: [] }),
  // docs/plans/review-v2/recheck-findings.md section 12 Q4: the re-check of posted findings ships on. The demo shows it as shipped.
  recheck: true,
});

await sync.syncNow();
const db = settings.db();
const hidden = db?.query("SELECT id FROM pull_request WHERE project = 'PROJ3' AND pr_id = 9").get() as { id: number } | null;
if (db && hidden) setFollowed(db, hidden.id, false);
db?.query("INSERT INTO repo_clone (project, repo, path, updated_at) VALUES ('PROJ1', 'sample-repo-4', $path, $now)").run({
  path: cloneDir,
  now: Date.now(),
});
// "Description may be out of date" on PR 1004: a task comment run found a reviewer request about the PR text.
db?.query(
  `INSERT INTO pr_description (pr, head, ask) SELECT id, source_head, $ask FROM pull_request
  WHERE project = 'PROJ1' AND repo = 'sample-repo-4' AND pr_id = 1004`,
).run({ ask: "Name the lock timeout in the description." });
// The clone of PROJ1/app gives the commits of ABC-10720 their identity. It sits in the folder of the fake CLI, which the stop removes.
const appClone = join(claudeDir, "app-clone");
await git(["clone", "-q", "--no-checkout", multi.app.remote, appClone], { env: cloneEnv });
for (const [k, v] of cloneConfig) await git(["-C", appClone, "config", k, v], { env: cloneEnv });
db?.query("INSERT INTO repo_clone (project, repo, path, updated_at) VALUES ('PROJ1', 'app', $path, $now)").run({
  path: appClone,
  now: Date.now(),
});
// Linked repositories (docs/plans/review-v2/linked-repos.md sections 7.1 and 8): the runs of PROJ2/web-app read PROJ1/app on the same
// branch name and PROJ1/lib on its default branch. PR 210 reads release/2.4 of PROJ1/app, which the user picked for that PR.
await multi.app.g(["update-ref", "refs/heads/release/2.4", "refs/heads/main"]);
multi.forges.app.branches.names.push("release/2.4");
if (db) {
  saveReadRepos(db, { project: "PROJ2", repo: "web-app" }, [
    { project: "PROJ1", repo: "app", rule: "sameBranch" },
    { project: "PROJ1", repo: "lib", rule: "default" },
  ]);
  const release = db.query("SELECT id FROM pull_request WHERE project = 'PROJ2' AND pr_id = 210").get() as { id: number } | null;
  if (release) saveReadRef(db, release.id, { project: "PROJ1", repo: "app" }, "release/2.4");
}
phase = 2;
await sync.syncNow();

// An earlier review run of PR 1001 posted one question in each of threads 1100 and 1150 (docs/plans/thread-outcome.md section 9).
// The other person answered both, so the next review drafts the replies of ANSWERED.
const evictPr = db?.query("SELECT id FROM pull_request WHERE project = 'PROJ1' AND pr_id = 1001").get() as { id: number } | null;
if (db && evictPr) {
  const { id: run } = db
    .query(
      `INSERT INTO review_run (pr, profile, note, idem_key, source_head, target_head, status, kind, summary_json, started_at, finished_at)
      VALUES ($pr, 'general', '', 'demo-earlier', $head, $target, 'completed', 'review', $summary, $at, $at) RETURNING id`,
    )
    .get({
      pr: evictPr.id,
      head: HEAD_A,
      target: remote.target,
      summary: JSON.stringify({
        summary: "Two questions about the lock.",
        risks: [],
        coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
        dropped: [],
      }),
      at: min(320),
    }) as { id: number };
  for (const [root, kind, text] of [
    [1100, "inline", "Does evict() still need the caller to hold the lock?"],
    [1150, "general", "Does trim() still run while evict() holds the lock?"],
  ] as const) {
    const { id } = db
      .query(
        "INSERT INTO review_item (run, kind, payload_json, body, status) VALUES ($run, 'question', $payload, $text, 'posted') RETURNING id",
      )
      .get({ run, payload: JSON.stringify({ text, why: "The lock order decides the fix." }), text }) as { id: number };
    db.query(
      `INSERT INTO post (pr, run, kind, idem_key, body, destination_json, items_json, state, remote_id, remote_version, created_at, updated_at)
      VALUES ($pr, $run, $kind, $key, $text, '{}', $items, 'confirmed', $root, 0, $at, $at)`,
    ).run({ pr: evictPr.id, run, kind, key: `demo-post-${root}`, text, items: JSON.stringify([{ id, revision: 0 }]), root, at: min(320) });
  }
  // The same run posted the finding WRONG as thread RECHECK. The re-check of the next review withdraws it.
  const { id: wrong } = db
    .query(
      `INSERT INTO review_item (run, kind, payload_json, body, status, path, side, line, anchor_state)
      VALUES ($run, 'finding', $payload, $body, 'posted', $path, 'new', $line, 'exact') RETURNING id`,
    )
    .get({ run, payload: JSON.stringify(WRONG), body: WRONG.body, path: WRONG.path, line: WRONG.line }) as { id: number };
  db.query(
    `INSERT INTO post (pr, run, kind, idem_key, body, destination_json, items_json, state, remote_id, remote_version, created_at, updated_at)
    VALUES ($pr, $run, 'inline', 'demo-post-recheck', $body, '{}', $items, 'confirmed', $root, 0, $at, $at)`,
  ).run({ pr: evictPr.id, run, body: WRONG.body, items: JSON.stringify([{ id: wrong, revision: 0 }]), root: RECHECK, at: min(320) });
  runner.write({ ...SCENARIO, recheck: { rechecked: [{ id: wrong, ...WITHDRAW }] } });

  // A reply run drafted an answer to message 1124 of thread 1120, and I accepted it. Alex wrote 1125 later, so the draft is out of
  // date and the row shows the badge (docs/plans/thread-outcome.md section 11).
  const { id: replyRun } = db
    .query(
      `INSERT INTO review_run (pr, profile, note, idem_key, source_head, target_head, status, kind, summary_json, started_at, finished_at)
      VALUES ($pr, 'general', '', 'demo-reply-1120', $head, $target, 'completed', 'reply', $summary, $start, $end) RETURNING id`,
    )
    .get({
      pr: evictPr.id,
      head: HEAD_A,
      target: remote.target,
      summary: JSON.stringify({
        summary: "One reply about the budget getter.",
        risks: [],
        coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
        dropped: [],
      }),
      start: min(218),
      end: min(217),
    }) as { id: number };
  const body = "Agreed. Return a const reference, so a call copies nothing.";
  db.query(
    "INSERT INTO review_item (run, kind, payload_json, body, status, thread, edited) VALUES ($run, 'reply', $payload, $body, 'accepted', 1120, 0)",
  ).run({
    run: replyRun,
    body,
    payload: JSON.stringify({
      thread: 1120,
      action: "reply",
      body,
      reason: "Message 1124 is right: the getter returns the struct by value.",
      evidenceStatus: "code",
      judgement: "valid",
      resolve: false,
      resolveEvidence: "",
      replyTo: 1124,
      origin: "reply",
      threadOpen: true,
      touchedAt: min(214),
    }),
  });
}

// The PR Review Inbox side of thread HISTORY: the runs, the drafts, the fix edits and commit, and the confirmed post with its resolve.
const ownPr = db?.query("SELECT id FROM pull_request WHERE title = $title").get({ title: own.title }) as { id: number } | null;
if (db && ownPr) {
  const run = (kind: string, key: string, start: number, end: number, text: string, fix: unknown = null) =>
    (
      db
        .query(
          `INSERT INTO review_run (pr, profile, note, idem_key, source_head, target_head, status, kind, summary_json, started_at, finished_at, fix_json)
          VALUES ($pr, 'general', '', $key, $head, $target, 'completed', $kind, $summary, $start, $end, $fix) RETURNING id`,
        )
        .get({
          pr: ownPr.id,
          key,
          head: HEAD_A,
          target: remote.target,
          kind,
          summary: JSON.stringify({
            summary: text,
            risks: [],
            coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
            dropped: [],
          }),
          start: min(start),
          end: min(end),
          fix: fix === null ? null : JSON.stringify(fix),
        }) as { id: number }
    ).id;
  const item = (r: number, status: string, body: string, edited: number, payload: Record<string, unknown>) =>
    (
      db
        .query(
          `INSERT INTO review_item (run, kind, payload_json, body, status, thread, edited)
          VALUES ($run, 'reply', $payload, $body, $status, $thread, $edited) RETURNING id`,
        )
        .get({
          run: r,
          payload: JSON.stringify({ thread: HISTORY, action: "reply", replyTo: HISTORY, ...payload }),
          body,
          status,
          thread: HISTORY,
          edited,
        }) as {
        id: number;
      }
    ).id;
  const replyRun = run("reply", "demo-history-reply", 140, 139, "One reply about the timer.");
  const mine = item(replyRun, "discarded", HISTORY_MINE, 1, {
    body: HISTORY_AI,
    reason: "The comment is right: dispose() leaves the timer running.",
    evidenceStatus: "code",
    judgement: "valid",
    resolve: false,
    resolveEvidence: "",
    threadOpen: true,
    origin: "reply",
    touchedAt: min(135),
    discardedBy: "user",
  });
  const fixRun = run("fix", "demo-history-fix", 130, 127, "One fix for the timer.", [
    {
      thread: HISTORY,
      fixed: true,
      reason: "Clear the timer in dispose(), before the scheduler starts.",
      why: null,
      reply: "dispose() clears the timer first.",
    },
  ]);
  const file =
    "export class Poller {\n  private timer = setInterval(() => this.tick(), 1000);\n\n  dispose() {\n    this.scheduler.start();\n  }\n}\n";
  const edits = [
    ["  dispose() {\n    this.scheduler.start();", "  dispose() {\n    clearInterval(this.timer);\n    this.scheduler.start();"],
    ["  private timer = setInterval", "  private readonly timer = setInterval"],
  ].map(([old, next], ord) => {
    const at = locate(file, old as string, next as string) as Located;
    return (
      db
        .query(
          `INSERT INTO fix_edit (run, ord, thread, path, old, new, start, rows_json)
          VALUES ($run, $ord, $thread, 'src/poller.ts', $old, $new, $start, $rows) RETURNING id`,
        )
        .get({
          run: fixRun,
          ord,
          thread: HISTORY,
          old: at.old,
          new: at.new,
          start: at.start,
          rows: JSON.stringify(editRows(file, at)),
        }) as {
        id: number;
      }
    ).id;
  });
  const { id: commit } = db
    .query(
      `INSERT INTO fix_commit (pr, run, idem_key, edits_json, mode, before_head, commit_hash, short_hash, state, message, created_at, updated_at)
      VALUES ($pr, $run, $key, $edits, 'clone', $before, $hash, $short, 'committed', 'Clear the timer in dispose()', $at, $at) RETURNING id`,
    )
    .get({
      pr: ownPr.id,
      run: fixRun,
      key: `${fixRun}:clone:${edits.join(",")}`,
      edits: JSON.stringify(edits),
      before: remote.target,
      hash: HEAD_A,
      short: HISTORY_SHORT,
      at: min(120),
    }) as { id: number };
  const used = item(fixRun, "posted", HISTORY_POSTED, 0, {
    body: HISTORY_POSTED,
    reason: "The app committed the fix.",
    evidenceStatus: "code",
    judgement: null,
    fix: { id: commit, commit: HEAD_A, replaced: [mine] },
    resolve: true,
    resolveEvidence: `Commit ${HISTORY_SHORT} changes src/poller.ts.`,
    resolveTick: true,
    threadOpen: true,
    origin: "fix",
    revisionOf: mine,
    touchedAt: min(112),
  });
  db.query(
    `INSERT INTO post (pr, run, kind, idem_key, body, destination_json, items_json, state, remote_id, remote_version, created_at, updated_at,
      resolve_root, resolve_state)
    VALUES ($pr, $run, 'reply', 'demo-history-post', $body, $dest, $items, 'confirmed', $remote, 0, $at, $done, $root, 'done')`,
  ).run({
    pr: ownPr.id,
    run: fixRun,
    body: HISTORY_POSTED,
    dest: JSON.stringify({ kind: "reply", parentId: HISTORY }),
    items: JSON.stringify([{ id: used, revision: 0 }]),
    remote: HISTORY + 1,
    at: min(110),
    done: min(109),
    root: HISTORY,
  });
}

// PR notes (docs/plans/review-v2/spec.md section 2.7) of my PR "Replace the polling timer": one kept note that waits for a merged PR,
// and a reply draft in thread ROOT that cites thread HISTORY and suggests a note.
if (db && ownPr) {
  const peer = db
    .query("SELECT project, repo, pr_id, title, state FROM pull_request WHERE id <> $id ORDER BY state = 'MERGED' DESC, id LIMIT 1")
    .get({ id: ownPr.id }) as { project: string; repo: string; pr_id: number; title: string | null; state: string | null } | null;
  const note = db.query(
    `INSERT INTO pr_note (pr, text, source, state, thread, run, item, ref_project, ref_repo, ref_pr, ref_title, ref_state, ref_checked_at, created_at,
      updated_at) VALUES ($pr, $text, $source, $state, $thread, $run, $item, $project, $repo, $ref, $title, $refState, $checked, $at, $at)`,
  );
  note.run({
    pr: ownPr.id,
    text: "Ship after the scheduler PR. Keep the old timer until it merges.",
    source: "user",
    state: "kept",
    thread: null,
    run: null,
    item: null,
    project: peer?.project ?? null,
    repo: peer?.repo ?? null,
    ref: peer?.pr_id ?? null,
    title: peer?.title ?? null,
    refState: peer?.state ?? null,
    checked: peer ? min(5) : null,
    at: min(100),
  });
  const { id: replyRun } = db
    .query(
      `INSERT INTO review_run (pr, profile, note, idem_key, source_head, target_head, status, kind, summary_json, started_at, finished_at)
      VALUES ($pr, 'general', '', 'demo-notes-reply', $head, $target, 'completed', 'reply', $summary, $start, $end) RETURNING id`,
    )
    .get({
      pr: ownPr.id,
      head: HEAD_A,
      target: remote.target,
      summary: JSON.stringify({
        summary: "One reply about the dropped tick.",
        risks: [],
        coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
        dropped: [],
      }),
      start: min(2),
      end: min(1),
    }) as { id: number };
  const body = "The old timer stops in dispose() now, so the scheduler gets every tick. See the fix in Alex's thread.";
  const { id: draft } = db
    .query(
      "INSERT INTO review_item (run, kind, payload_json, body, status, thread, edited) VALUES ($run, 'reply', $payload, $body, 'new', $thread, 0) RETURNING id",
    )
    .get({
      run: replyRun,
      body,
      thread: ROOT,
      payload: JSON.stringify({
        thread: ROOT,
        action: "reply",
        body,
        reason: "Thread 3000 settled the timer: dispose() clears it first.",
        evidenceStatus: "code",
        judgement: "invalid",
        resolve: false,
        resolveEvidence: "",
        cites: [HISTORY],
        replyTo: 1000041,
        origin: "reply",
        threadOpen: true,
      }),
    }) as { id: number };
  note.run({
    pr: ownPr.id,
    text: "dispose() stops the old timer before the scheduler starts.",
    source: "claude",
    state: "proposed",
    thread: ROOT,
    run: replyRun,
    item: draft,
    project: null,
    repo: null,
    ref: null,
    title: null,
    refState: null,
    checked: null,
    at: min(1),
  });
}

// A seeded small task of PROJ1/sample-repo-4 with one part and an approved plan.
type Seed = { key: string; title: string; state: string; branch: string; at: number };
function seedTask(db: Database, o: Seed) {
  const plan = toPlan(specResult.parse({ ...TASK_SPEC, title: o.title }), remote.target, [], []);
  const docs: Docs = { ...renderDocs(o.key, o.title, "small", plan), version: 1, parsed: plan, approved: true };
  const { id: task } = db
    .query(
      `INSERT INTO task (project, repo, key, title, state, size, size_by, target_branch, base_commit, spec_dir, docs_json, commands_json,
        created_at, updated_at)
      VALUES ('PROJ1', 'sample-repo-4', $key, $title, $state, 'small', 'claude', 'topic/sample-4', $base, $dir, $docs, $commands, $at, $at)
      RETURNING id`,
    )
    .get({
      commands: JSON.stringify([{ id: "cmd1", name: "test", kind: "test", argv: ["bun", "test"], timeoutSec: 600 }]),
      key: o.key,
      title: o.title,
      state: o.state,
      base: remote.target,
      dir: `specs/${o.key}/`,
      docs: JSON.stringify(docs),
      at: o.at,
    }) as { id: number };
  const { id: part } = db
    .query(
      `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
      VALUES ($task, 1, 'single', $title, $branch, 'topic/sample-4', 'implementing', $at, $at) RETURNING id`,
    )
    .get({ task, title: o.title, branch: o.branch, at: o.at }) as { id: number };
  // The approval of the plan accepted the warning about app-run commands.
  db.query(
    "INSERT OR IGNORE INTO repo_task_settings (project, repo, commands_json, warned_at, updated_at) VALUES ('PROJ1', 'sample-repo-4', '[]', $at, $at)",
  ).run({ at: o.at });
  return { task, part };
}
// The next run opens its worktree from the cached copy of the app.
const cacheRefs = (refs: string[]) => fetchInto(dataDir, "PROJ1", "sample-repo-4", { url: remote.remote, config: [] }, refs);

// ABC-10750 waits on a repository request (add-repo.md section 5.4). DEMO_REPO_ASK=0 leaves it out: scripts/screenshots.ts keeps the task
// counts of its pictures.
if (db && process.env.DEMO_REPO_ASK !== "0") {
  const at = min(12);
  const branch = `task/${ASK_KEY}-report-the-lock-waits-of-a-flush`;
  const { task, part } = seedTask(db, { key: ASK_KEY, title: ASK_TITLE, state: "implementing", branch, at });
  const step = insertStep(db, { task, part, kind: "implement", item: "build", state: "ok" }, at);
  const repo = "PROJ1/lib";
  const why = "flush() can report its lock waits only when the lock library counts them. lock_waits() in lock.c always returns 0.";
  patchStep(db, step, { repoAsk: { repo, why, state: "open" } });
  db.query("UPDATE task_step SET ended_at = $end WHERE id = $step").run({ step, end: min(9) });
  db.query("UPDATE task SET blocked_json = $b WHERE id = $task").run({
    task,
    b: JSON.stringify({ kind: "repo", step, text: repoAskText(repo) }),
  });
  await cacheRefs([`+refs/heads/topic/sample-4:refs/rl/task/${task}/remote`]);
}

// ABC-10760 has an open PR with two failed builds. Claude found the cause of the app build, and nobody asked about the QA build.
const redPr = db?.query("SELECT id FROM pull_request WHERE project = 'PROJ1' AND repo = 'sample-repo-4' AND pr_id = $id").get({
  id: red.id,
}) as { id: number } | null;
if (db && withRed && redPr) {
  const at = min(30);
  const { task, part } = seedTask(db, { key: RED_KEY, title: RED_TITLE, state: "ready", branch: RED_BRANCH, at });
  db.query("UPDATE task_part SET state = 'pr_open', pr = $pr, remote_pr = $remote, head = $head, pushed = $head WHERE id = $part").run({
    pr: redPr.id,
    remote: red.id,
    head: redHead,
    part,
  });
  const look = insertStep(db, { task, part, kind: "question", item: "ci", state: "ok" }, min(6));
  const target = "On topic/sample-4: app build failed, QA tests passed.";
  patchStep(db, look, {
    look: {
      pr: redPr.id,
      head: redHead,
      build: RED_BUILD,
      log: `${look}.log`,
      facts: [],
      target,
      result: { caused: "other", why: RED_WHY, lines: RED_LINES },
      error: null,
    },
  });
  db.query("UPDATE task_step SET ended_at = $end WHERE id = $look").run({ look, end: min(5) });
  await cacheRefs([`+refs/heads/topic/sample-4:refs/rl/task/${task}/remote`, `+refs/heads/${RED_BRANCH}:refs/heads/${RED_BRANCH}`]);
}

const server = startServer({
  port: PORT,
  token: randomBytes(32).toString("hex"),
  live,
  settings,
  sync,
  review,
  indexHtml: readFileSync(index, "utf8"),
  assets: serveStatic({ root: WEB_DIR }),
});
sync.start();
void review.start();

console.log(`PR Review Inbox demo: http://127.0.0.1:${server.port}/ (pid ${process.pid})`);
console.log(`Fake Bitbucket: ${fake.url}. Fake Jira: ${jira.url}. Data: ${dataDir}`);
console.log(`Follow by URL: paste ${fake.url}/projects/PROJ3/repos/tools/pull-requests/5 into the filter.`);
console.log(`Judge comments: open "Release the write lock after each entry" and press F. Apply commits in ${cloneDir}.`);
console.log(`A repository request: open ${ASK_KEY} in the Tasks view.`);
console.log(`Failed builds of a PR: open ${RED_KEY} in the Tasks view.`);
console.log(`Several repositories: scripts/screenshots.ts builds ${MULTI_KEY} of PROJ1/app through the API, after ABC-10688.`);

async function stop() {
  sync.stop();
  await review.stop();
  server.stop(true);
  fake.stop();
  jira.stop();
  db?.close();
  for (const dir of [dataDir, claudeDir, cloneDir])
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  process.exit(0);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
