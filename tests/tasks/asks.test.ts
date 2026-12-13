// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/task-builder-v2.md sections 7.3, 7.5, and 11.3 (TB-5a, AC-TB13, AC-TB14): Claude's asks and assumptions in a build run
// result, Change of an assumption through POST /api/tasks/:id/asks/:ask, and the answers of the other tasks of the same Jira key in
// answers.md. The fake CLI and a temp git remote. No test starts the real CLI or reaches a forge or Jira.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/server/app";
import {
  ANSWERS_FIRST_RULE,
  ASK_ONLY_RULE,
  decideRules,
  INTERVIEW_ANSWERS_RULE,
  interviewAgent,
  SHIPPED_PROFILES,
  specRules,
} from "../../src/server/review/catalog";
import { openDb } from "../../src/server/storage/db";
import { askRow, changeOf } from "../../src/server/tasks/asks";
import { implementPrompt } from "../../src/server/tasks/implement";
import { answersFile } from "../../src/server/tasks/interview";
import { stepAnswers, taskDto } from "../../src/server/tasks/tasks";
import type { TaskDto } from "../../src/shared/dto";
import { asksOf, implementResult } from "../../src/shared/task";
import { type Call, cleanupAll, NO_COVERAGE, QUESTION, SLOW, setup, TEST_FILE, TICK, TODO, until, WORKS } from "./loop-fixture";

for (const m of ["tasks/asks", "tasks/loop", "tasks/tasks", "tasks/routes", "tasks/interview"])
  console.log(`asks.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

afterEach(cleanupAll);

const SESSION = "s".repeat(64);
const ORIGIN = "http://127.0.0.1:7317";
const HEADERS = { host: "127.0.0.1:7317", origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" };

const LEVEL = {
  decision: "Which log level does the new call use?",
  why: "The task does not say.",
  options: [
    { label: "info", effect: "Logs each call." },
    { label: "debug", effect: "Logs only in debug mode." },
  ],
  recommended: 0,
  blocking: false,
};
const DEFAULT = {
  text: "The flag stays on by default.",
  why: "The task keeps the old behavior.",
  instead: "Turn the flag off by default.",
};
const result = (o: Record<string, unknown>) => ({
  summary: "Done.",
  done: true,
  tests: [],
  question: null,
  specChange: "",
  notes: [],
  coverage: NO_COVERAGE,
  ...o,
});

describe("asks of a run result (section 7.3)", () => {
  test("the old question is one blocking ask; a non-blocking ask and each assumption are assumed; a bad recommended waits", () => {
    const r = implementResult.parse(
      result({
        question: QUESTION.question,
        asks: [LEVEL, { ...LEVEL, decision: "Which name?", recommended: 7 }, { ...LEVEL, decision: "Which table?", blocking: true }],
        assumptions: [DEFAULT],
      }),
    );
    const a = asksOf(r);
    expect(a.blocking.map((x) => [x.text, x.recommended])).toEqual([
      ["Keep the old name?", 0],
      ["Which name?", null],
      ["Which table?", 0],
    ]);
    expect(a.assumed).toEqual([
      { text: LEVEL.decision, why: LEVEL.why, options: LEVEL.options.map((o) => ({ label: o.label, detail: o.effect })), recommended: 0 },
      { text: DEFAULT.text, why: DEFAULT.why, options: [{ label: "Instead", detail: DEFAULT.instead }], recommended: null },
    ]);
    // A result of before TB-5a parses with no asks and no assumptions.
    expect(asksOf(implementResult.parse(result({})))).toEqual({ blocking: [], assumed: [] });
    // An assumption of before the why field parses with no reason.
    const old = implementResult.parse(result({ assumptions: [{ text: DEFAULT.text, instead: DEFAULT.instead }] }));
    expect(asksOf(old).assumed.map((a) => a.why)).toEqual([""]);
  });

  test("a change needs another option or a note; its Tell Claude text names the decision, the pick, and the note", () => {
    const row = {
      text: DEFAULT.text,
      options_json: JSON.stringify([{ label: "Instead", detail: DEFAULT.instead }]),
      recommended: null,
    } as Parameters<typeof changeOf>[0];
    expect(changeOf(row, {})).toEqual({ error: "Pick another option or write a note." });
    expect(changeOf(row, { option: 1 })).toEqual({ error: "This decision has no option 1." });
    expect(changeOf({ ...row, recommended: 0 }, { option: 0 })).toEqual({ error: "Pick another option or write a note." });
    expect(changeOf(row, { option: 0, text: " Keep the old default. " })).toEqual({
      answer: { choice: 0, text: "Keep the old default." },
      text: [
        `The user changed your decision: ${DEFAULT.text}`,
        `The user picked: Instead. ${DEFAULT.instead}`,
        "The note of the user:",
        "",
        "    Keep the old default.",
        "Change your work to match.",
      ].join("\n"),
    });
  });

  test("answers.md leaves out an open assumption and shows a confirmed or changed one as an answer of the user", () => {
    const base = { round: 1, why: "", kind: "choice" as const, blocking: 0 };
    const options = JSON.stringify([{ label: "Instead", detail: DEFAULT.instead }]);
    const f = answersFile(
      [
        { ...base, id: 1, ord: 0, text: "Open one.", options_json: options, recommended: null, answer_json: null, state: "assumed" },
        { ...base, id: 2, ord: 1, text: "Kept one.", options_json: options, recommended: null, answer_json: '{"choice":null,"text":""}' },
        { ...base, id: 3, ord: 2, text: DEFAULT.text, options_json: options, recommended: null, answer_json: '{"choice":0,"text":""}' },
      ],
      null,
    );
    expect(f?.text).not.toContain("Open one.");
    expect(f?.text).toContain("### Assumption: Kept one.\n\n- Answer: the user confirmed it.\n");
    expect(f?.text).toContain(`### Assumption: ${DEFAULT.text}\n\n- Answer: Instead. ${DEFAULT.instead}\n`);
    expect(
      answersFile(
        [{ ...base, id: 1, ord: 0, text: "Open.", options_json: options, recommended: null, answer_json: null, state: "assumed" }],
        null,
      ),
    ).toBeNull();
  });
});

describe("the decide-yourself lines (sections 7.3 and 7.5)", () => {
  const DECIDE = "Write each such decision in assumptions. In why, give your reason in one sentence. In instead, give the other way.";
  test("build, fix, and message runs decide details and ask only for big choices; a resolve step gets none of it", () => {
    const of = (mode: "implement" | "fix" | "instruct" | "resolve") =>
      implementPrompt(mode, "specs/K-1/", false, false, "x", "", { skills: [], mcp: [] }, null, {
        ord: 1,
        tasksFile: "./repo/specs/K-1/plan.md",
        resume: null,
        purpose: "build",
      }).split("\n");
    for (const mode of ["implement", "fix", "instruct"] as const) {
      const l = of(mode);
      expect({ mode, lines: l.filter((x) => x.startsWith("Decide a detail") || x === DECIDE || x === ASK_ONLY_RULE) }).toEqual({
        mode,
        lines: [...decideRules("the code, the plan, or the answers"), ASK_ONLY_RULE],
      });
      expect(l).toContain("Put such a choice in asks. Set blocking to false when you take the recommended option and go on.");
    }
    expect(of("resolve").filter((x) => x === DECIDE || x === ASK_ONLY_RULE)).toEqual([]);
  });

  test("the interview and spec rules decide details; a run with answers.md does not ask what it answers", () => {
    const decide = decideRules("the code, the task text, or the answers");
    expect(decide[0]).toBe(
      "Decide a detail yourself when the code, the task text, or the answers settle it. Also decide it when a later change is cheap.",
    );
    for (const x of [...decide, ANSWERS_FIRST_RULE, ASK_ONLY_RULE]) expect(specRules(400)).toContain(x);
    const p = SHIPPED_PROFILES[0] as (typeof SHIPPED_PROFILES)[number];
    const lines = (round: number, answers?: boolean) => interviewAgent(p, round, false, [], answers).prompt.split("\n");
    for (const x of decide) expect(lines(1)).toContain(x);
    // Round 1 has answers.md only with the answers of an earlier task of the same key.
    expect([lines(1), lines(1, true), lines(2)].map((l) => [l.includes(ANSWERS_FIRST_RULE), l.includes(INTERVIEW_ANSWERS_RULE)])).toEqual([
      [false, false],
      [true, false],
      [true, true],
    ]);
  });
});

describe("answers per Jira key (section 7.5, AC-TB13)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
  });
  const open = () => {
    const dir = mkdtempSync(join(tmpdir(), "rl-asks-"));
    dirs.push(dir);
    return openDb(join(dir, "db.sqlite"));
  };
  const addTask = (db: Database, repo: string, key: string, state: string) =>
    (
      db
        .query(`INSERT INTO task (project, repo, key, title, state, target_branch, spec_dir, created_at, updated_at)
          VALUES ('PROJ', $repo, $key, 'T', $state, 'main', 'specs/x/', 1, 1) RETURNING id`)
        .get({ repo, key, state }) as { id: number }
    ).id;
  const ask = (db: Database, task: number, text: string, state: string, answer: string | null, blocking = 1) =>
    db
      .query(`INSERT INTO task_question (task, source, round, ord, text, why, kind, answer_json, asked_at, answered_at, state, blocking)
        VALUES ($task, 'interview', 1, 0, $text, 'W.', 'text', $answer, 1, $at, $state, $blocking)`)
      .run({ task, text, state, answer, at: answer === null ? null : 2, blocking });

  test("answers.md of a new task holds the answered and changed asks of every other task of the same project, repository, and key", () => {
    const db = open();
    try {
      const done = addTask(db, "repo", "K-1", "done");
      ask(db, done, "Which cache size?", "answered", '{"choice":null,"text":"Use 64 MB."}');
      ask(db, done, "The cache is per user.", "overridden", '{"choice":null,"text":"Share one cache."}', 0);
      ask(db, done, "Not answered.", "open", null);
      ask(db, done, "Still assumed.", "assumed", null, 0);
      ask(db, addTask(db, "repo", "K-2", "done"), "Other key.", "answered", '{"choice":null,"text":"No."}');
      ask(db, addTask(db, "other", "K-1", "done"), "Other repository.", "answered", '{"choice":null,"text":"No."}');
      const now = addTask(db, "repo", "K-1", "implementing");
      const text = stepAnswers(db, now)?.text ?? "";
      expect(text).toContain("## Earlier answers for K-1\n\nThe user gave these answers in an earlier task of the same Jira key.\n");
      expect(text).toContain("### Question: Which cache size?\n\n- Why: W.\n- Answer of the user:\n\n    Use 64 MB.\n");
      expect(text).toContain("### Assumption: The cache is per user.");
      expect(text).toContain("    Share one cache.");
      for (const x of ["Not answered.", "Still assumed.", "Other key.", "Other repository."])
        expect({ x, in: text.includes(x) }).toEqual({ x, in: false });
      // The first task reads no answer of its own under the earlier answers.
      expect(stepAnswers(db, done)?.text ?? "").not.toContain("## Earlier answers");
    } finally {
      db.close();
    }
  });
});

describe("assumptions of a build run (sections 7.3 and 11.3, AC-TB14)", () => {
  test(
    "a non-blocking ask and an assumption go on beside the build; confirm is refused, and Change sends one Tell Claude run",
    async () => {
      const s = await setup({
        seq: {
          "implement:build": [{ writes: [TEST_FILE, WORKS], ticks: TICK, implement: result({ asks: [LEVEL], assumptions: [DEFAULT] }) }],
          "implement:instruct": [{ implement: result({ summary: "The flag is off by default now." }) }],
        },
      });
      await s.build();
      expect([s.part().state, s.blocked()]).toEqual(["self_reviewed", null]);
      const dto = taskDto(s.db, s.t());
      expect(dto.questions).toEqual([]);
      expect(dto.assumptions.map((a) => [a.text, a.state, a.recommended, a.options.length])).toEqual([
        [LEVEL.decision, "assumed", 0, 2],
        [DEFAULT.text, "assumed", null, 1],
      ]);
      type Row = NonNullable<ReturnType<typeof askRow>>;
      const [level, flag] = dto.assumptions.map((a) => askRow(s.db, s.task, a.id)) as [Row, Row];
      expect([level, flag].map((x) => [x?.cause, x?.blocking, x?.part, x?.source])).toEqual([
        ["decision", 0, s.part().id, "loop"],
        ["decision", 0, s.part().id, "loop"],
      ]);
      const app = createApp({ port: 7317, token: SESSION, live: s.live, settings: s.settings, review: s.jobs });
      const send = async (ask: number, body: Record<string, unknown>, headers: Record<string, string> = HEADERS) => {
        const res = await app.request(`${ORIGIN}/api/tasks/${s.task}/asks/${ask}`, {
          method: "POST",
          headers,
          body: JSON.stringify({ version: s.t().version, ...body }),
        });
        return { status: res.status, body: (await res.json().catch(() => ({}))) as TaskDto & { error?: string } };
      };
      // The server rules of every task route: the session token and the origin.
      const { "x-rl-session": _, ...noToken } = HEADERS;
      const note = { action: "change", text: "Use debug." };
      expect((await send(level.id, note, noToken)).status).toBe(403);
      expect((await send(level.id, note, { ...HEADERS, origin: "http://evil.example" })).status).toBe(403);
      expect((await send(level.id, { action: "maybe" })).status).toBe(400);
      expect((await send(level.id + 99, note)).status).toBe(404);
      // Confirm was removed: the route refuses it and writes nothing.
      const v = s.t().version;
      expect((await send(level.id, { action: "confirm" })).status).toBe(400);
      expect([s.t().version, askRow(s.db, s.task, level.id)?.state]).toEqual([v, "assumed"]);

      const steps = s.steps().length;
      const changed = await send(flag.id, { action: "change", option: 0, text: "Keep it off in tests too." });
      expect([changed.status, changed.body.assumptions.map((a) => a.state)]).toEqual([202, ["assumed", "overridden"]]);
      // The send wrote its one instruct row before the answer.
      expect(s.steps().length).toBe(steps + 1);
      await until(() => s.flow().includes("instruct:I1:ok"));
      expect(s.steps().length).toBe(steps + 1);
      const calls = s.runCalls().filter((c) => s.modeOf(c) === "instruct");
      expect(calls.length).toBe(1);
      const call = calls[0] as Call;
      expect(call.stdin).toContain(`The user changed your decision: ${DEFAULT.text}\nThe user picked: Instead. ${DEFAULT.instead}`);
      expect(call.context["answers.md"]).toContain(
        `### Assumption: ${DEFAULT.text}\n\n- Why: ${DEFAULT.why}\n- Answer: Instead. ${DEFAULT.instead}`,
      );
      // A decision that the user did not change is no answer of the user.
      expect(call.context["answers.md"]).not.toContain(LEVEL.decision);
      const twice = await send(flag.id, { action: "change", option: 0 });
      expect([twice.status, twice.body.error]).toEqual([409, "You changed this decision already."]);
      expect(s.runCalls().filter((c) => s.modeOf(c) === "instruct").length).toBe(1);
    },
    SLOW,
  );

  test(
    "the old question and a blocking ask wait as questions; the answer leaves the assumption open; a refused Change writes nothing",
    async () => {
      const s = await setup({
        seq: {
          "implement:build": [
            { writes: [TODO], implement: { ...QUESTION, asks: [{ ...LEVEL, blocking: true }], assumptions: [DEFAULT] } },
            { writes: [TEST_FILE, WORKS], ticks: TICK },
          ],
        },
      });
      await s.build();
      expect(s.blocked()).toMatchObject({ kind: "question", text: "Needs you: Claude has 2 questions." });
      const dto = taskDto(s.db, s.t());
      expect(dto.questions.map((q) => [q.text, q.state])).toEqual([
        ["Keep the old name?", "open"],
        [LEVEL.decision, "open"],
      ]);
      expect(dto.questions.map((q) => askRow(s.db, s.task, q.id)?.cause)).toEqual(["decision", "decision"]);
      const flag = dto.assumptions[0] as TaskDto["assumptions"][number];
      expect([dto.assumptions.length, flag.state]).toEqual([1, "assumed"]);
      // A Change while the question waits: Tell Claude refuses, so the assumption stays and no step row comes.
      const before = { version: s.t().version, steps: s.steps().length };
      const refused = s.loop.changeAsk(s.db, s.task, flag.id, { version: before.version, action: "change", option: 0 });
      expect(refused.status).toBe(409);
      expect([askRow(s.db, s.task, flag.id)?.state, s.t().version, s.steps().length]).toEqual(["assumed", before.version, before.steps]);
      // The answer form holds the two questions only. The asks of one run share one round.
      expect(dto.questions.map((q) => [q.round, q.ord])).toEqual([
        [flag.round, 0],
        [flag.round, 1],
      ]);
      expect(flag.ord).toBe(2);
      const answers = dto.questions.map((q) => ({ question: q.id, choice: 0 }));
      expect(s.loop.answer(s.db, s.task, { version: s.t().version, answers }).status).toBe(202);
      await s.loop.idle(s.task);
      expect(s.part().state).toBe("self_reviewed");
      expect(taskDto(s.db, s.t()).questions.map((q) => q.state)).toEqual(["answered", "answered"]);
      expect(askRow(s.db, s.task, flag.id)?.state).toBe("assumed");
    },
    SLOW,
  );
});
