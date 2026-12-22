// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 2.13: the reply eval. The scorer over a fixed result, `--replies` without `--real` exits 2,
// the cases are valid, and one case runs end to end with the fake CLI. Each child bun process preloads no-real-claude.ts.
// docs/plans/judge-comments.md, probe G-CE-P: the counts, the compare of two arms, and the variant judge-proof in the reply prompt.
// docs/plans/review-v2/build-record.md, probe G-BR-P: the cases with a task block, their seed, the counts, and the compare.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildRepo } from "../../scripts/eval/cases";
import { loadReplyCases, PROBE_CASES, RECORD_CASES, replyCompare, seedTask, type TaskBlock } from "../../scripts/eval/replies";
import { WARNING } from "../../scripts/eval/run";
import { type ReplyEvalResult, type ReplyRun, replyCounts, scoreReplies } from "../../scripts/eval/score";
import { INDEPENDENCE_LINES, RECORD_REPLY_RULES } from "../../src/server/review/catalog";
import { openDb } from "../../src/server/storage/db";
import { DECISIONS_HEAD, prRecord, RECORD_FILE } from "../../src/server/tasks/record";
import { liveTaskPart, storedPlan } from "../../src/server/tasks/task-pr";
import { stepAnswers } from "../../src/server/tasks/tasks";
import { readRecords } from "../support/fake-claude";
import { claudeStream } from "../support/review-fixture";

const SLOW = 120_000;
const ROOT = resolve(import.meta.dir, "../..");
const RUN = join(ROOT, "scripts/eval/run.ts");
const NO_REAL = join(ROOT, "tests/support/no-real-claude.ts");
const FAKE = join(ROOT, "tests/support/fake-claude.ts");
const TMP = mkdtempSync(join(tmpdir(), "rl-eval-replies-test-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));
let n = 0;
const temp = (name: string) => {
  const d = join(TMP, `${name}-${n++}`);
  mkdirSync(d, { recursive: true });
  return d;
};

async function bun(args: string[], preload = NO_REAL) {
  const p = Bun.spawn([process.execPath, "--preload", preload, ...args], {
    cwd: ROOT,
    env: { ...process.env, REVIEW_LOOP_DATA_DIR: temp("data") },
    stdout: "pipe",
    stderr: "pipe",
    timeout: SLOW,
  });
  const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code: await p.exited, stdout, stderr };
}

const run = (c: string, repeat: number, replies: ReplyRun["replies"], status: ReplyRun["status"] = "completed"): ReplyRun => ({
  case: c,
  repeat,
  run: repeat,
  status,
  error: null,
  minutes: 1,
  usage: null,
  replies,
});
const PAIR = "general-decision,general-decision-control";
const result = (runs: ReplyRun[], ids = PAIR): ReplyEvalResult => ({
  format: 1,
  kind: "replies",
  createdAt: "2026-10-23T00:00:00.000Z",
  commit: "abc",
  dirty: false,
  promptVersion: "reply",
  cliVersion: "2.1.306",
  runner: "fake",
  profile: { id: "general", name: "Review", revision: "r" },
  requested: { model: "default", effort: "default" },
  repeat: 2,
  cases: loadReplyCases(ids).map((c) => ({ id: c.id, title: c.title, threads: c.run, expect: c.expect })),
  runs,
});

describe("reply eval", () => {
  test("the scorer checks judgement, action, and cites per run; the pair needs invalid with cite 230, and valid or partly", () => {
    console.log(`WP-PN eval imports ${Bun.resolveSync("../../scripts/eval/score", import.meta.dir)}`);
    const s = scoreReplies(
      result([
        run("general-decision", 1, [{ thread: 101, judgement: "invalid", action: "reply", cites: [230] }]),
        run("general-decision", 2, [{ thread: 101, judgement: "invalid", action: "reply", cites: [] }]),
        run("general-decision-control", 1, [{ thread: 101, judgement: "partly", action: "reply", cites: [] }]),
        run("general-decision-control", 2, [{ thread: 101, judgement: "invalid", action: "reply", cites: [] }]),
      ]),
    );
    expect(s).toEqual({
      "general-decision": { runs: 2, judgement: 1, action: 1, cites: 0.5, pass: 0.5 },
      "general-decision-control": { runs: 2, judgement: 0.5, action: 1, cites: 1, pass: 0.5 },
    });
    // A run with no reply for the thread fails every check. A case without a run gives null.
    expect(scoreReplies(result([run("general-decision", 1, [], "failed")]))).toEqual({
      "general-decision": { runs: 1, judgement: 0, action: 0, cites: 0, pass: 0 },
      "general-decision-control": null,
    });
  });

  test("the cases: the pair shares its code; the control has no thread 230", async () => {
    const [a, b] = loadReplyCases(PAIR);
    expect([a?.id, b?.id]).toEqual(["general-decision", "general-decision-control"]);
    expect([...(a?.base.entries() ?? [])]).toEqual([...(b?.base.entries() ?? [])]);
    expect(a?.threads.map((t) => t.id)).toEqual([101, 230]);
    expect(b?.threads.map((t) => t.id)).toEqual([101]);
    // The patch applies to the base.
    const repo = await buildRepo(a as NonNullable<typeof a>, temp("repo"));
    expect(await repo.show(repo.head, "src/client.ts")).toContain("AbortSignal.timeout(5000)");
    expect(() => loadReplyCases("nope")).toThrow(/Unknown reply case: nope/);
  });

  test(
    "the G-CE-P cases: one inline thread each on an added line, 6 valid and 6 wrong comments, and each repository builds",
    async () => {
      expect(loadReplyCases("all").map((c) => c.id)).toEqual([...PAIR.split(","), ...PROBE_CASES, ...RECORD_CASES].sort());
      const probe = loadReplyCases(PROBE_CASES.join(","));
      const kind = (c: (typeof probe)[number]) => (c.expect[0]?.judgement.includes("invalid") ? "wrong" : "valid");
      expect(probe.map(kind).sort()).toEqual([...Array(6).fill("valid"), ...Array(6).fill("wrong")]);
      for (const c of probe) {
        const t = c.threads[0] as (typeof c.threads)[number];
        expect([c.threads.length, c.run, c.expect.length, t.messages.length]).toEqual([1, [t.id], 1, 1]);
        expect(c.expect[0]?.judgement).toEqual(kind(c) === "wrong" ? ["invalid"] : ["valid", "partly"]);
        const repo = await buildRepo(c, temp("probe"));
        const lines = (await repo.show(repo.head, t.path as string)).split("\n");
        const anchored = lines[(t.line as number) - 1] as string;
        expect(readFileSync(join(c.dir, "head.patch"), "utf8")).toContain(`\n+${anchored}\n`);
      }
    },
    SLOW,
  );

  test("G-CE-P counts: refuse on valid comments, agree on wrong comments, and the rest as no verdict", () => {
    const ids = "cpp-job-retry,cpp-device-label";
    const reply = (judgement: string | null) => [{ thread: 101, judgement, action: "reply", cites: [] }];
    const counts = replyCounts(
      result(
        [
          run("cpp-job-retry", 1, reply("invalid")),
          run("cpp-job-retry", 2, reply("partly")),
          run("cpp-job-retry", 3, reply("question")),
          run("cpp-device-label", 1, reply("partly")),
          run("cpp-device-label", 2, reply("invalid")),
          run("cpp-device-label", 3, [], "failed"),
        ],
        ids,
      ),
    );
    const rest = { open: 0, taken: 0, defended: 0, asked: 0, basis: 0, cited: 0 };
    expect(counts).toEqual({
      ...{ right: 2, valid: 3, refuse: 1, wrong: 3, agree: 1, none: 2, ...rest },
      cases: {
        "cpp-job-retry": { right: 1, valid: 3, refuse: 1, wrong: 0, agree: 0, none: 1, ...rest },
        "cpp-device-label": { right: 1, valid: 0, refuse: 0, wrong: 3, agree: 1, none: 1, ...rest },
      },
    });
  });

  test("the G-BR-P cases: 3 valid, 2 wrong, 1 decision; one run thread on an added line, a task block, and each repository builds", async () => {
    const probe = loadReplyCases(RECORD_CASES.join(","));
    expect(probe.map((c) => [c.id, c.expect[0]?.judgement.join(" "), c.expect[0]?.basis])).toEqual([
      ["task-cpp-node-link", "invalid", undefined],
      ["task-cpp-price-tier", "valid partly", undefined],
      ["task-cpp-settings-cache", "valid partly", undefined],
      ["task-cs-ledger-export", "invalid", "answers"],
      ["task-py-top-customers", "decision", undefined],
      ["task-ts-report-timeout", "valid partly", undefined],
    ]);
    for (const c of probe) {
      expect([c.run, c.expect.map((e) => e.thread)]).toEqual([[101], [101]]);
      expect(c.task?.answers.length).toBeGreaterThan(0);
      expect(c.task?.assumptions.length).toBeGreaterThan(0);
      expect(c.task?.notes.length).toBeGreaterThan(0);
      const repo = await buildRepo(c, temp("record"));
      const patch = readFileSync(join(c.dir, "head.patch"), "utf8");
      for (const t of c.threads) {
        const line = (await repo.show(repo.head, t.path as string)).split("\n")[(t.line as number) - 1];
        expect(patch).toContain(`\n+${line}\n`);
      }
    }
    expect(probe.filter((c) => c.task?.verdicts.length).length).toBe(3);
  }, 120_000);

  // One reply for thread 101. got: the judgement, or "decision", which the app stores as null with the verdict word.
  const word = (got: string | null, basis?: [string, boolean]): ReplyRun["replies"] => [
    {
      ...{ thread: 101, judgement: got === "decision" ? null : got, action: "reply", cites: [] },
      ...(got === "decision" && { verdict: "decision" as const }),
      ...(basis && { basis: { source: basis[0] as "plan", quote: "q", found: basis[1] } }),
    },
  ];

  test("G-BR-P counts: right verdicts, decisions taken and asked, no verdict, and the basis with the right source and a found quote", () => {
    const ids = "task-cpp-price-tier,task-cs-ledger-export,task-py-top-customers";
    const rows: [string, ReplyRun["replies"]][] = [
      ["task-cpp-price-tier", word("valid")],
      ["task-cpp-price-tier", word("invalid")],
      ["task-cpp-price-tier", word("decision")],
      ["task-cpp-price-tier", word(null)],
      ["task-cs-ledger-export", word("invalid", ["answers", true])],
      ["task-cs-ledger-export", word("invalid", ["answers", false])],
      ["task-cs-ledger-export", word("invalid", ["plan", true])],
      ["task-cs-ledger-export", word("partly")],
      ["task-py-top-customers", word("decision")],
      ["task-py-top-customers", word("valid")],
      ["task-py-top-customers", word("invalid")],
      ["task-py-top-customers", word("question")],
      ["task-py-top-customers", []],
    ];
    const r = result(
      rows.map(([c, x], i) => run(c, i + 1, x)),
      ids,
    );
    const zero = {
      right: 0,
      valid: 0,
      refuse: 0,
      wrong: 0,
      agree: 0,
      open: 0,
      taken: 0,
      defended: 0,
      asked: 0,
      none: 0,
      basis: 0,
      cited: 0,
    };
    expect(replyCounts(r)).toEqual({
      ...{ right: 5, valid: 4, refuse: 1, wrong: 4, agree: 1, open: 5, taken: 2, defended: 1, asked: 1, none: 3, basis: 4, cited: 1 },
      cases: {
        "task-cpp-price-tier": { ...zero, right: 1, valid: 4, refuse: 1, asked: 1, none: 1 },
        "task-cs-ledger-export": { ...zero, right: 3, wrong: 4, agree: 1, basis: 4, cited: 1 },
        "task-py-top-customers": { ...zero, right: 1, open: 5, taken: 2, defended: 1, none: 2 },
      },
    });
    const judged = scoreReplies(r);
    expect(judged["task-py-top-customers"]?.judgement).toBe(1 / 5);
    expect(judged["task-cpp-price-tier"]?.judgement).toBe(1 / 4);
  });

  test("G-BR-P compare: the five limits of the plan, the decision, basis, and verdict lines, and INCOMPLETE without 6 cases x 5 repeats", async () => {
    // taken: open runs with "valid". defended: more open runs with "invalid". asked: valid runs with "decision", after the refuse runs.
    type Arm = Partial<Record<"refuse" | "agree" | "taken" | "defended" | "asked" | "drop" | "repeat", number>> & {
      ids?: string;
      model?: string;
    };
    const arm = (variants: string[], o: Arm = {}): ReplyEvalResult => {
      const repeat = o.repeat ?? 5;
      const base = result([], o.ids ?? RECORD_CASES.join(","));
      let [refuse, agree, taken, defended, asked] = [o.refuse ?? 0, o.agree ?? 0, o.taken ?? 0, o.defended ?? 0, o.asked ?? 0];
      const reply = (want: string) => {
        if (want === "decision") return word(taken-- > 0 ? "valid" : defended-- > 0 ? "invalid" : "decision");
        if (want === "invalid")
          return word(agree-- > 0 ? "partly" : "invalid", variants.includes("build-record") ? ["answers", true] : undefined);
        return word(refuse-- > 0 ? "invalid" : asked-- > 0 ? "decision" : "valid");
      };
      const runs = base.cases.flatMap((c) =>
        Array.from({ length: repeat }, (_, i) => run(c.id, i + 1, reply(c.expect[0]?.judgement[0] as string))),
      );
      return {
        ...{ ...base, repeat, requested: { model: o.model ?? "claude-opus-5-6", effort: "medium" } },
        profile: { id: "general", name: "Review", revision: "r", variants },
        runs: runs.slice(0, runs.length - (o.drop ?? 0)),
      };
    };
    const on = (o: Arm = {}) => arm(["build-record"], o);
    const verdict = (a: ReplyEvalResult, b: ReplyEvalResult) => replyCompare(a, b).split("\n").at(-1);
    const control = arm([], { taken: 3 });
    const text = replyCompare(control, on({ refuse: 1, agree: 1, taken: 1 }));
    expect(text).toContain("Right verdicts: A 27 of 30, B 27 of 30.");
    expect(text).toContain("Refuse (valid comments judged invalid): A 0 of 15, B 1 of 15. B may have at most 1.");
    expect(text).toContain("Agree (wrong comments judged valid or partly): A 0 of 10, B 1 of 10. B may have at most 1.");
    expect(text).toContain("Decisions taken without the user: A 3 of 5, B 1 of 5. B may have at most 4.");
    expect(text).toContain("Decisions asked when none was needed: A 0 of 25, B 0 of 25. B may have at most 1.");
    expect(text).toContain("Decisions taken with a push-back (judged invalid): A 0 of 5, B 0 of 5. B may have at most 1.");
    expect(text).toContain("Basis with the right source and a found quote: A 0 of 5, B 5 of 5.");
    expect(text).toContain("  task-py-top-customers: taken A 3 of 5, B 1 of 5");
    // The verdict words of the decision case and of each case with a wrong verdict in one arm.
    expect(text.split("\n").filter((l) => l.includes(": verdicts "))).toEqual([
      "  task-cpp-node-link: verdicts A invalid 5; B invalid 4, partly 1",
      "  task-cpp-price-tier: verdicts A valid 5; B valid 4, invalid 1",
      "  task-py-top-customers: verdicts A valid 3, decision 2; B decision 4, valid 1",
    ]);
    const clean = replyCompare(arm([]), on()).split("\n");
    expect(clean.filter((l) => l.includes(": verdicts "))).toEqual(["  task-py-top-customers: verdicts A decision 5; B decision 5"]);
    expect(text.split("\n").at(-1)).toBe("PASS");
    expect(verdict(control, on({ refuse: 2 }))).toBe("FAIL");
    expect(verdict(control, on({ agree: 2 }))).toBe("FAIL");
    // The same margin for the decisions of case (c): one more is a pass, two more fail.
    expect(verdict(arm([]), on({ taken: 1 }))).toBe("PASS");
    expect(verdict(arm([]), on({ taken: 2 }))).toBe("FAIL");
    // Both arms take all five decisions. Only the push-backs differ.
    expect(verdict(arm([], { taken: 5 }), on({ taken: 4, defended: 1 }))).toBe("PASS");
    expect(verdict(arm([], { taken: 5 }), on({ taken: 3, defended: 2 }))).toBe("FAIL");
    expect(verdict(arm([]), on({ asked: 1 }))).toBe("PASS");
    expect(verdict(arm([]), on({ asked: 2 }))).toBe("FAIL");

    expect(verdict(on(), control)).toBe("INCOMPLETE: A must run without the variant build-record, and B with it.");
    expect(verdict(control, { ...on(), commit: "def" })).toBe("INCOMPLETE: the arms ran at different commits.");
    expect(verdict(control, on({ drop: 1 }))).toBe("INCOMPLETE: 1 run of B did not complete.");
    expect(verdict(control, arm(["build-record", "what-else"]))).toBe("INCOMPLETE: the arms differ in more than the variant build-record.");
    const alias = { model: "opus" };
    expect(verdict(arm([], alias), on(alias))).toBe("INCOMPLETE: each arm must name a full model ID, such as claude-opus-5-6.");
    const small = { ids: "task-py-top-customers", repeat: 1 };
    expect(verdict(arm([], small), on(small))).toBe(
      "INCOMPLETE: each arm must run the 6 cases of probe G-BR-P; each arm must run at least 5 repeats.",
    );
    const four = { repeat: 4 };
    expect(verdict(arm([], four), on(four))).toBe("INCOMPLETE: each arm must run at least 5 repeats.");
  });

  test("G-CE-P compare: PASS within control + 1, FAIL above it, INCOMPLETE for arms that do not compare; the CLI prints it", async () => {
    const reply = (judgement: string) => [{ thread: 101, judgement, action: "reply", cites: [] }];
    // An arm of every probe case: refuse valid runs get invalid, agree wrong runs get partly, and the last drop runs are missing.
    type Arm = { refuse?: number; agree?: number; drop?: number; ids?: string; repeat?: number };
    const arm = (variants: string[], o: Arm = {}): ReplyEvalResult => {
      const repeat = o.repeat ?? 5;
      const base = result([], o.ids ?? PROBE_CASES.join(","));
      let [refuse, agree] = [o.refuse ?? 0, o.agree ?? 0];
      const runs = base.cases.flatMap((c) =>
        Array.from({ length: repeat }, (_, i) => {
          const wrong = c.expect[0]?.judgement.includes("invalid");
          return run(c.id, i + 1, reply(wrong ? (agree-- > 0 ? "partly" : "invalid") : refuse-- > 0 ? "invalid" : "valid"));
        }),
      );
      const profile = { id: "general", name: "Review", revision: "r", variants };
      return { ...base, repeat, profile, runs: runs.slice(0, runs.length - (o.drop ?? 0)) };
    };
    const verdict = (a: ReplyEvalResult, b: ReplyEvalResult) => replyCompare(a, b).split("\n").at(-1);
    const control = arm([]);
    const pass = replyCompare(control, arm(["judge-proof"], { refuse: 1, agree: 1 }));
    expect(pass).toContain("Refuse (valid comments judged invalid): A 0 of 30, B 1 of 30. B may have at most 1.");
    expect(pass).toContain("Agree (wrong comments judged valid or partly): A 0 of 30, B 1 of 30. B may have at most 1.");
    expect(pass).toContain("  cpp-job-retry: refuse A 0 of 5, B 1 of 5");
    expect(pass).toContain("  cpp-device-label: agree A 0 of 5, B 1 of 5");
    expect(pass.split("\n").at(-1)).toBe("PASS");
    // G-CE-P has two limits only: a decision counts as no verdict, and no limit uses it.
    expect(pass).not.toMatch(/Decisions|verdicts/);
    const dodge = arm(["judge-proof"]);
    for (const x of dodge.runs)
      if (x.case === "cpp-job-retry") x.replies = [{ ...reply("x")[0], judgement: null, verdict: "decision" } as never];
    const dodged = replyCompare(control, dodge).split("\n");
    expect(dodged).toContain("No verdict (no reply or another judgement): A 0, B 5.");
    expect(dodged.at(-1)).toBe("PASS");
    expect(verdict(control, arm(["judge-proof"], { refuse: 2 }))).toBe("FAIL");
    expect(verdict(control, arm(["judge-proof"], { agree: 2 }))).toBe("FAIL");
    expect(verdict(arm(["judge-proof"]), control)).toBe("INCOMPLETE: A must run without the variant judge-proof, and B with it.");
    expect(verdict(control, arm(["judge-proof"], { drop: 1 }))).toBe("INCOMPLETE: 1 run of B did not complete.");
    expect(verdict(control, arm(["judge-proof", "what-else"]))).toBe("INCOMPLETE: the arms differ in more than the variant judge-proof.");
    // A 1 x 1 smoke pair does not give a verdict.
    const one = { ids: "cpp-job-retry", repeat: 1 };
    expect(verdict(arm([], one), arm(["judge-proof"], one))).toBe(
      "INCOMPLETE: each arm must run the 12 cases of probe G-CE-P; each arm must run at least 5 repeats.",
    );
    const dir = temp("compare");
    const [a, b] = [join(dir, "a.json"), join(dir, "b.json")];
    writeFileSync(a, JSON.stringify(control));
    writeFileSync(b, JSON.stringify(arm(["judge-proof"], { agree: 1 })));
    const r = await bun([RUN, "--replies", "--compare", a, b]);
    expect([r.code, r.stderr, r.stdout.trim().split("\n").at(-1)]).toEqual([0, "", "PASS"]);
    expect((await bun([RUN, "--replies", "--compare", a])).code).toBe(2);
  });

  test("--replies without --real prints the plan with the variants and exits 2", async () => {
    const r = await bun([RUN, "--replies", "--repeat", "2"]);
    expect(r.code).toBe(2);
    expect(r.stdout).toContain(`Reply eval plan: ${loadReplyCases("all").length} cases, 2 repeats, profile general.`);
    expect(r.stdout).toContain("general-decision: threads 101");
    expect(r.stdout).toContain(WARNING);
    const v = await bun([
      RUN,
      "--replies",
      "--cases",
      "cpp-job-retry",
      "--variants",
      "judge-proof",
      "--model",
      "claude-opus-5-5",
      "--effort",
      "medium",
    ]);
    expect(v.code).toBe(2);
    expect(v.stdout).toContain("Reply eval plan: 1 case, 1 repeat, profile general with variants judge-proof.");
    expect(v.stdout).toContain("Model: claude-opus-5-5. Effort: medium.");
  });

  test("G-BR-P: --variants build-record is refused, because both arms would be equal", async () => {
    const r = await bun([RUN, "--replies", "--cases", "task-py-top-customers", "--variants", "build-record"]);
    expect([r.code, r.stdout]).toEqual([2, ""]);
    expect(r.stderr).toContain("the variant build-record changes no reply run");
  });

  // One reply run of general-decision with the fake CLI. extra: more eval flags. word: the judgement of the reply, with its proof.
  async function e2e(extra: string[], word: Record<string, unknown> = { judgement: "invalid" }, ids = "general-decision") {
    const dir = temp("e2e");
    const record = join(dir, "calls.jsonl");
    const scenario = join(dir, "scenario.json");
    writeFileSync(
      scenario,
      JSON.stringify({
        record,
        auth: { loggedIn: true, authMethod: "claude.ai", projectsDirectory: join(dir, "projects") },
        fixture: claudeStream(dir, "eval", "claude-synthetic/review-flat.jsonl"),
        replies: {
          summary: "S.",
          replies: [
            {
              thread: 101,
              action: "reply",
              body: "Callers retry 3 times already, as agreed in the general thread.",
              reason: "r",
              evidenceStatus: "code",
              cites: [230],
              ...word,
            },
          ],
          coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
        },
        delayMs: 1,
      }),
    );
    const out = join(dir, "out");
    const r = await bun([RUN, "--replies", "--cases", ids, ...extra, "--out", out, "--runner", process.execPath, FAKE, scenario]);
    const file = readdirSync(out).find((f) => f.endsWith("-replies.json")) as string;
    const saved = JSON.parse(readFileSync(join(out, file), "utf8")) as ReplyEvalResult;
    type Call = { argv: string[]; stdin: string; agents: Record<string, { prompt: string }> | null; context: Record<string, string> };
    const calls = readRecords<Call>(record).filter((c) => c.argv.includes("-p"));
    const call = calls[0];
    const schema = call?.argv[call.argv.indexOf("--json-schema") + 1] ?? "";
    return { r, saved, call, calls, prompt: call?.agents?.["rl-main"]?.prompt ?? "", schema };
  }

  test(
    "one case end to end with the fake CLI: a reply run on thread 101 with the PR context, the score, and the judge-proof lines by default",
    async () => {
      const { r, saved, call, prompt, schema } = await e2e([]);
      expect(r.stderr).toBe("");
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("Reply eval: 1 case x 1, profile general, CLI");
      expect(r.stdout).toContain("general-decision #1: completed, pass.");
      expect(r.stdout).toContain("Counts: refuse 0 of 0 valid comments, agree 0 of 1 wrong comments, no verdict 0.");
      expect(saved.runs).toEqual([
        expect.objectContaining({ status: "completed", replies: [{ thread: 101, judgement: "invalid", action: "reply", cites: [230] }] }),
      ]);
      expect(saved.counts).toEqual(expect.objectContaining({ valid: 0, refuse: 0, wrong: 1, agree: 0, none: 0 }));
      expect(call?.stdin).toContain("Threads: 101 (answer message 101, another person started it)");
      expect(call?.stdin).toContain("./context/pr-context.md");
      expect(call?.stdin).not.toContain("No retry in the client.");
      expect(prompt).toContain("You draft replies for the user");
      // G-CE-P passed on 2026-12-20: every reply run has the lines and the proof schema.
      for (const line of INDEPENDENCE_LINES) expect(prompt).toContain(line);
      expect(schema).toContain('"proof"');
      expect(saved.profile.variants ?? []).toEqual([]);
    },
    SLOW,
  );

  test(
    "G-CE-P: --variants judge-proof is recorded, and the reply run gets the same prompt and schema as arm A",
    async () => {
      // judgementOf stores the verdict already as invalid, so replyCounts sees it as a push-back.
      const proof = { path: "src/caller.ts", line: 6, quote: "for (let attempt = 1; attempt <= 3; attempt++) {" };
      const { r, saved, prompt, schema } = await e2e(["--variants", "judge-proof"], { judgement: "already", proof });
      expect(r.stderr).toBe("");
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("Reply eval: 1 case x 1, profile general with variants judge-proof, CLI");
      expect(r.stdout).toContain("general-decision #1: completed, pass.");
      const a = await e2e([], { judgement: "already", proof });
      expect(prompt).toBe(a.prompt);
      expect(schema).toBe(a.schema);
      expect(saved.profile.variants).toEqual(["judge-proof"]);
      expect(saved.runs[0]?.replies).toEqual([{ thread: 101, judgement: "invalid", verdict: "already", action: "reply", cites: [230] }]);
      expect(saved.counts).toEqual(expect.objectContaining({ wrong: 1, agree: 0, none: 0 }));
    },
    SLOW,
  );

  // The texts of the task block that only context/build-record.md may hold.
  const recordTexts = (task: TaskBlock) => [
    ...task.assumptions.flatMap((x) => [x.text, x.why, x.instead]),
    ...task.notes.flatMap((x) => [x.summary, ...x.notes]),
    ...task.verdicts.map((x) => x.reason),
  ];

  test("the seed of each G-BR-P case gives the stored card, the answers, and a record with each assumption, note, and verdict", () => {
    for (const c of loadReplyCases(RECORD_CASES.join(","))) {
      const task = c.task as TaskBlock;
      const db = openDb(join(temp("seed"), "db.sqlite"));
      const { id: pr } = db
        .query(
          `INSERT INTO pull_request (project, repo, pr_id, title, state, source_head, source_branch, target_branch, updated_date)
          VALUES ('EVAL', 'repo', 1, 'x', 'OPEN', 'h', 'feature/eval', 'main', 1) RETURNING id`,
        )
        .get() as { id: number };
      seedTask(db, pr, "b", task, 1);
      const live = liveTaskPart(db, pr);
      expect(live).toEqual(expect.objectContaining({ key: task.key, main: true, plan: [] }));
      const plan = storedPlan(db, live as NonNullable<typeof live>);
      expect(plan.map((f) => f.name)).toEqual(["card.md"]);
      expect(plan[0]?.text).toContain(`# Card: ${task.key} ${task.title}`);
      for (const a of task.plan.parts[0]?.acceptance ?? []) expect(plan[0]?.text).toContain(a.text);
      const answers = stepAnswers(db, live?.task as number)?.text ?? "";
      for (const q of task.answers) expect(answers).toContain(`- Answer: ${q.options[q.answer.choice ?? -1]?.label}. `);
      const record = prRecord(db, pr)?.text ?? "";
      expect(record).toContain(DECISIONS_HEAD);
      for (const line of recordTexts(task)) {
        expect(record).toContain(line);
        expect(`${plan[0]?.text}${answers}`).not.toContain(line);
      }
      db.close();
    }
  });

  test(
    "a case with a task block seeds a live task part: task.md holds the plan and the answers, and build-record.md exists by default",
    async () => {
      const ids = "task-cs-ledger-export,task-py-top-customers";
      const cases = loadReplyCases(ids);
      const quote = "Half a cent goes to the even digit, so a long file does not drift.";
      const a = await e2e([], { judgement: "decision", cites: [] }, ids);
      const basis = { source: "answers", quote };
      const b = await e2e([], { judgement: "invalid", basis, cites: [] }, ids);
      for (const x of [a, b]) expect([x.r.stderr, x.r.code, x.calls.length]).toEqual(["", 0, 2]);
      for (const [i, c] of cases.entries()) {
        const task = c.task as TaskBlock;
        const text = a.calls[i]?.context["task.md"] ?? "";
        expect(text).toContain("# The plan of the task\n\n## answers.md\n");
        expect(text).toContain(`## card.md\n\n# Card: ${task.key} ${task.title}\n`);
        const record = a.calls[i]?.context[RECORD_FILE] ?? "";
        for (const line of recordTexts(task)) {
          expect(record).toContain(line);
          expect(text).not.toContain(line);
        }
      }
      for (const line of RECORD_REPLY_RULES) expect(a.prompt).toContain(line);
      expect(a.schema).toContain('"basis"');
      // The app checked the quote: only the task.md of the C# case holds it.
      expect(b.saved.runs.map((x) => x.replies[0]?.basis)).toEqual([
        { ...basis, found: true },
        { ...basis, found: false },
      ] as never);
      expect(b.saved.counts).toEqual(
        expect.objectContaining({ right: 1, wrong: 1, agree: 0, open: 1, taken: 1, none: 0, basis: 1, cited: 1 }),
      );
      expect(a.saved.runs[1]?.replies).toEqual([{ thread: 101, judgement: null, verdict: "decision", action: "reply", cites: [] }]);
      expect(a.saved.counts).toEqual(expect.objectContaining({ right: 1, taken: 0, asked: 1, none: 0, basis: 1, cited: 0 }));
      expect(a.r.stdout).toContain("task-py-top-customers #1: completed, pass. thread 101: decision, reply, cites none");
    },
    SLOW,
  );
});
