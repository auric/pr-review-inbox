// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 2.13: the reply eval. The scorer over a fixed result, `--replies` without `--real` exits 2,
// the cases are valid, and one case runs end to end with the fake CLI. Each child bun process preloads no-real-claude.ts.
// docs/plans/judge-comments.md, probe G-CE-P: the counts, the compare of two arms, and the variant judge-proof in the reply prompt.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildRepo } from "../../scripts/eval/cases";
import { loadReplyCases, PROBE_CASES, replyCompare } from "../../scripts/eval/replies";
import { WARNING } from "../../scripts/eval/run";
import { type ReplyEvalResult, type ReplyRun, replyCounts, scoreReplies } from "../../scripts/eval/score";
import { INDEPENDENCE_LINES } from "../../src/server/review/catalog";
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
      expect(loadReplyCases("all").map((c) => c.id)).toEqual([...PAIR.split(","), ...PROBE_CASES].sort());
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
    expect(counts).toEqual({
      valid: 3,
      refuse: 1,
      wrong: 3,
      agree: 1,
      none: 2,
      cases: {
        "cpp-job-retry": { valid: 3, refuse: 1, wrong: 0, agree: 0, none: 1 },
        "cpp-device-label": { valid: 0, refuse: 0, wrong: 3, agree: 1, none: 1 },
      },
    });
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

  // One reply run of general-decision with the fake CLI. extra: more eval flags. word: the judgement of the reply, with its proof.
  async function e2e(extra: string[], word: Record<string, unknown> = { judgement: "invalid" }) {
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
              ...word,
              cites: [230],
            },
          ],
          coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
        },
        delayMs: 1,
      }),
    );
    const out = join(dir, "out");
    const r = await bun([
      RUN,
      "--replies",
      "--cases",
      "general-decision",
      ...extra,
      "--out",
      out,
      "--runner",
      process.execPath,
      FAKE,
      scenario,
    ]);
    const file = readdirSync(out).find((f) => f.endsWith("-replies.json")) as string;
    const saved = JSON.parse(readFileSync(join(out, file), "utf8")) as ReplyEvalResult;
    type Call = { argv: string[]; stdin: string; agents: Record<string, { prompt: string }> | null };
    const call = readRecords<Call>(record).find((c) => c.argv.includes("-p"));
    const schema = call?.argv[call.argv.indexOf("--json-schema") + 1] ?? "";
    return { r, saved, call, prompt: call?.agents?.["rl-main"]?.prompt ?? "", schema };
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
      expect(saved.runs[0]?.replies).toEqual([{ thread: 101, judgement: "invalid", action: "reply", cites: [230] }]);
      expect(saved.counts).toEqual(expect.objectContaining({ wrong: 1, agree: 0, none: 0 }));
    },
    SLOW,
  );
});
