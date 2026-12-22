// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// bun run eval -- --resume: a cut result continues in its own file with the fake CLI. A test cuts a result by an edit of its JSON, as a
// stop between two case runs leaves it. Each child bun process preloads no-real-claude.ts.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildRepo, loadCases, NAMING, SETS } from "../../scripts/eval/cases";
import { refusal } from "../../scripts/eval/compare";
import { callsDir, resumeRefusal } from "../../scripts/eval/run";
import type { CaseRun, EvalResult } from "../../scripts/eval/score";
import { claudeStream } from "../support/review-fixture";

const SLOW = 180_000;
const ROOT = resolve(import.meta.dir, "../..");
const RUN = join(ROOT, "scripts/eval/run.ts");
const NO_REAL = join(ROOT, "tests/support/no-real-claude.ts");
const FAKE = join(ROOT, "tests/support/fake-claude.ts");
const TMP = mkdtempSync(join(tmpdir(), "rl-eval-resume-test-"));
const CLEAN = "probe-clean-axis-ticks";
const TASK = "probe-task-csv-quoting";
afterAll(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));

async function bun(args: string[]) {
  const p = Bun.spawn([process.execPath, "--preload", NO_REAL, ...args], {
    cwd: ROOT,
    env: { ...process.env, REVIEW_LOOP_DATA_DIR: join(TMP, "data"), REVIEW_LOOP_EVAL_SEEDS: "seeds", npm_lifecycle_event: "eval" },
    stdout: "pipe",
    stderr: "pipe",
    timeout: SLOW,
  });
  const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code: await p.exited, stdout, stderr };
}

// A fake CLI scenario with one finding on the bug of the task case. version: the CLI version that `claude --version` prints.
let finding: Record<string, unknown>;
function scenario(name: string, version?: string) {
  const file = join(TMP, `${name}.json`);
  writeFileSync(
    file,
    JSON.stringify({
      record: join(TMP, `${name}-calls.jsonl`),
      ...(version && { version }),
      auth: { loggedIn: true, authMethod: "claude.ai", projectsDirectory: join(TMP, "projects") },
      fixture: claudeStream(TMP, name, "claude-synthetic/review-agent-tree.jsonl", {
        summary: "Fake review.",
        risks: [],
        questions: [],
        coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
        findings: [finding],
      }),
      delayMs: 1,
    }),
  );
  return file;
}
const modelCalls = (name: string) =>
  readFileSync(join(TMP, `${name}-calls.jsonl`), "utf8")
    .split("\n")
    .filter((l) => l.includes('"-p"')).length;

beforeAll(async () => {
  console.log(`Code under test: ${Bun.resolveSync("../../scripts/eval/run.ts", import.meta.dir)}`);
  mkdirSync(join(TMP, "data"));
  mkdirSync(join(TMP, "repo"));
  const [task] = loadCases(TASK, SETS.probe);
  const bug = task?.bugs[0];
  if (!task || !bug) throw new Error(`The case ${TASK} or its bug is missing.`);
  const repo = await buildRepo(task, join(TMP, "repo"));
  const text = (await repo.show(repo.head, bug.path)).split("\n");
  finding = {
    path: bug.path,
    side: "new",
    line: bug.lines[0],
    lineEnd: bug.lines[1],
    anchorText: (text[bug.lines[0] - 1] ?? "").trim(),
    severity: "major",
    category: "logic",
    body: "A finding of the fake CLI.",
    evidence: `${bug.path}:${bug.lines[0]}`,
    evidenceStatus: "code",
    confidence: "high",
    agent: null,
  };
}, SLOW);

const pairs = (r: EvalResult) => r.runs.map((x) => `${x.case} #${x.repeat}`);
const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as EvalResult;

describe("eval --resume with the fake CLI", () => {
  const base = ["--set", "probe", "--cases", `${CLEAN},${TASK}`];
  let file = "";
  let full: EvalResult;

  test(
    "a cut result resumes in its file: the kept runs stay, a failed run and the lost runs run again, and stale calls go",
    async () => {
      const s = scenario("record");
      const out = join(TMP, "out");
      const r0 = await bun([RUN, ...base, "--repeat", "2", "--out", out, "--runner", process.execPath, FAKE, s]);
      expect(r0.stderr).toBe("");
      expect(r0.code).toBe(0);
      file = join(out, readdirSync(out).find((f) => f.endsWith(".json")) as string);
      full = read(file);
      expect(pairs(full)).toEqual([`${CLEAN} #1`, `${TASK} #1`, `${CLEAN} #2`, `${TASK} #2`]);
      const calls = callsDir(file);
      const keptCalls = readFileSync(join(calls, `${CLEAN}-1-1.json`), "utf8");

      // The cut: the run of the task case in repeat 1 failed, and the stop lost both runs of repeat 2. Their calls stay on disk, and
      // two stray calls stand for the partial calls of a cut run.
      const failed: CaseRun = { ...(full.runs[1] as CaseRun), status: "failed", errorKind: "process", items: [] };
      writeFileSync(file, JSON.stringify({ ...full, runs: [full.runs[0], failed] }));
      writeFileSync(join(calls, `${TASK}-1-9.json`), "{}");
      writeFileSync(join(calls, `${CLEAN}-2-9.json`), "{}");
      // A12: the re-check calls of the runs that run again go too. The re-check call of the kept run stays.
      writeFileSync(join(calls, `${TASK}-1-recheck.json`), "{}");
      writeFileSync(join(calls, `${CLEAN}-2-recheck.json`), "{}");
      writeFileSync(join(calls, `${CLEAN}-1-recheck.json`), "{}");
      const before = modelCalls("record");

      const r = await bun([RUN, ...base, "--repeat", "2", "--resume", file, "--runner", process.execPath, FAKE, s]);
      expect(r.stderr).toBe("");
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("Resume: 1 of 4 runs are done. It drops 1 saved run that did not finish or hit the usage limit.");
      expect(r.stdout).not.toContain("[1/4]");
      for (const line of [`[2/4] ${TASK} #1: completed`, `[3/4] ${CLEAN} #2: completed`, `[4/4] ${TASK} #2: completed`])
        expect(r.stdout).toContain(line);
      expect(r.stdout).toContain(`Result: ${file}`);
      // Same commit as the cut run: no warning.
      expect(r.stdout).not.toContain("Warning: the saved result ran at commit");
      // The clean case asks no verify call: 1 + 2 + 1 + 2 calls for the four runs, of which 2 + 1 + 2 run again.
      expect(modelCalls("record") - before).toBe(5);

      expect(readdirSync(join(TMP, "out")).filter((f) => f.endsWith(".json"))).toEqual([file.split(/[\\/]/).at(-1) as string]);
      const after = read(file);
      expect(after.runs).toHaveLength(4);
      expect(new Set(pairs(after)).size).toBe(4);
      expect(after.runs[0]).toEqual(full.runs[0] as CaseRun);
      expect(after.runs.find((x) => x.case === TASK && x.repeat === 1)).toMatchObject({ status: "completed", errorKind: null });
      expect(after.cases).toEqual(full.cases);
      expect(after).toMatchObject({ createdAt: full.createdAt, commit: full.commit, dirty: full.dirty, repeat: 2 });
      expect(after.resumes).toEqual([{ commit: full.commit, dirty: full.dirty, cliVersion: full.cliVersion, at: expect.any(String) }]);
      // The calls of the kept run stay as they were. The stray calls are gone, and each run that ran again has its calls.
      expect(readFileSync(join(calls, `${CLEAN}-1-1.json`), "utf8")).toBe(keptCalls);
      expect(readdirSync(calls).sort()).toEqual(
        [
          `${CLEAN}-1-1.json`,
          `${CLEAN}-1-recheck.json`,
          `${CLEAN}-2-1.json`,
          `${TASK}-1-1.json`,
          `${TASK}-1-2.json`,
          `${TASK}-2-1.json`,
          `${TASK}-2-2.json`,
        ].sort(),
      );
    },
    SLOW,
  );

  test(
    "a lower --repeat resumes when the finished runs fit, and is refused when they do not",
    async () => {
      expect(file).not.toBe("");
      const s = scenario("repeat");
      const bytes = readFileSync(file, "utf8");
      const low = await bun([RUN, ...base, "--repeat", "1", "--resume", file, "--runner", process.execPath, FAKE, s]);
      expect(low.code).toBe(2);
      expect(low.stderr).toContain("Refused: --resume: 2 finished runs of the saved result are outside 2 cases x 1 repeats.");
      expect(readFileSync(file, "utf8")).toBe(bytes);

      // Repeat 1 finished. A failed run of repeat 2 is dropped, so it does not block --repeat 1.
      const cut = read(file);
      const failed = { ...(cut.runs[3] as CaseRun), status: "failed", errorKind: "usage_limit" } as CaseRun;
      writeFileSync(file, JSON.stringify({ ...cut, runs: [cut.runs[0], cut.runs[1], failed] }));
      const fit = await bun([RUN, ...base, "--repeat", "1", "--resume", file, "--runner", process.execPath, FAKE, s]);
      expect(fit.stderr).toBe("");
      expect(fit.code).toBe(0);
      expect(fit.stdout).toContain("Resume: 2 of 2 runs are done. It drops 1 saved run that did not finish or hit the usage limit.");
      expect(modelCalls("repeat")).toBe(0);
      const after = read(file);
      expect(after.repeat).toBe(1);
      expect(after.runs).toEqual([cut.runs[0], cut.runs[1]] as CaseRun[]);
      expect(readdirSync(callsDir(file)).some((f) => f.includes("-2-"))).toBe(false);
    },
    SLOW,
  );

  test(
    "another CLI version gives a warning, and the result records it in its resumes and keeps the CLI version of the first run",
    async () => {
      expect(file).not.toBe("");
      const before = read(file);
      const r = await bun([RUN, ...base, "--resume", file, "--runner", process.execPath, FAKE, scenario("cli", "9.9.9 (Claude Code)")]);
      expect(r.stderr).toBe("");
      expect(r.code).toBe(0);
      expect(r.stdout).toContain(`Warning: the saved result ran CLI ${full.cliVersion}. This run continues it with CLI 9.9.9.`);
      expect(r.stdout).not.toContain("Warning: the saved result ran at commit");
      expect(r.stdout).toContain("(CLI 9.9.9), set probe");
      expect(modelCalls("cli")).toBe(0);
      const after = read(file);
      expect(after.cliVersion).toBe(full.cliVersion);
      expect(after.runs).toEqual(before.runs);
      expect(after.resumes?.at(-1)).toMatchObject({ commit: full.commit, cliVersion: "9.9.9" });
      expect(after.resumes).toHaveLength((before.resumes?.length ?? 0) + 1);
    },
    SLOW,
  );

  test(
    "A4: the model that ran decides: a full model ID resumes a default run of that model, and a new run of another model is refused",
    async () => {
      expect(file).not.toBe("");
      // The fake CLI reports claude-haiku-5-5 in its init event. The saved result asked for default. Each copy keeps one run, so the
      // resume runs one case.
      const cut = read(file);
      expect(cut.requested?.model).toBe("default");
      expect(new Set(cut.runs.map((x) => x.model))).toEqual(new Set(["claude-haiku-5-5"]));
      const copy = (name: string, f: (x: CaseRun) => CaseRun) => {
        const dir = join(TMP, name);
        mkdirSync(dir);
        const to = join(dir, "r.json");
        writeFileSync(to, JSON.stringify({ ...cut, runs: cut.runs.slice(0, 1).map(f) }));
        return to;
      };
      const same = copy("model-same", (x) => x);
      const ok = await bun([
        RUN,
        ...base,
        "--resume",
        same,
        "--model",
        "claude-haiku-5-5",
        "--runner",
        process.execPath,
        FAKE,
        scenario("model-same"),
      ]);
      expect(ok.stderr).toBe("");
      expect(ok.code).toBe(0);
      expect(read(same).runs).toHaveLength(2);

      const other = copy("model-other", (x) => ({ ...x, model: "claude-opus-5-5" }));
      const no = await bun([RUN, ...base, "--resume", other, "--runner", process.execPath, FAKE, scenario("model-other")]);
      expect(no.code).toBe(2);
      expect(no.stderr).toContain(
        "Refused: --resume: the saved result ran model claude-opus-5-5, but this run ran claude-haiku-5-5. The file keeps the saved runs.",
      );
      expect(read(other).runs).toHaveLength(1);
    },
    SLOW,
  );
});

describe("the case names of a stored result", () => {
  test(
    "a result of the old names resumes with them and stays without naming, and its replay keeps them too",
    async () => {
      const dir = join(TMP, "old-names");
      mkdirSync(dir);
      const s = scenario("old-names");
      const args = ["--set", "probe", "--cases", TASK, "--runner", process.execPath, FAKE, s];
      const run = async (out: string, more: string[] = []) => {
        const r = await bun([RUN, ...more, ...(out.endsWith(".json") ? ["--resume", out] : ["--out", out]), ...args]);
        expect([r.code, r.stderr]).toEqual([0, ""]);
        return out.endsWith(".json") ? out : join(out, readdirSync(out).find((f) => f.endsWith(".json")) as string);
      };
      const calls = () =>
        readFileSync(join(TMP, "old-names-calls.jsonl"), "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as { argv: string[]; cwd: string; env: Record<string, string> })
          .filter((x) => x.argv.includes("-p"));
      const cwds = () => calls().map((x) => x.cwd);
      // cases.ts naming 1 keeps these variables, as before the neutral names. Naming 2 hides them.
      const evalEnv = () => calls().map((x) => [x.env.REVIEW_LOOP_EVAL_SEEDS, x.env.npm_lifecycle_event]);
      const file = await run(join(dir, "out"));
      const { naming, ...rest } = read(file);
      expect(naming).toBe(NAMING);
      expect(cwds().filter((c) => c.includes(TASK) || c.includes("rl-eval-"))).toEqual([]);
      for (const e of evalEnv()) expect(e).toEqual([undefined, undefined]);

      writeFileSync(file, JSON.stringify({ ...rest, cases: [], runs: [] }));
      const before = cwds().length;
      await run(file);
      expect(read(file).naming).toBeUndefined();
      expect(read(file).runs).toMatchObject([{ status: "completed", error: null }]);
      const replayed = await run(join(dir, "replay"), ["--replay-find", file]);
      expect(read(replayed).naming).toBeUndefined();
      expect(read(replayed).runs).toMatchObject([{ status: "completed", error: null }]);
      const old = cwds().slice(before);
      expect(old).toHaveLength(3);
      for (const e of evalEnv().slice(before)) expect(e).toEqual(["seeds", "eval"]);
      // Another --naming than the stored one is a mix.
      for (const [flag, why] of [
        ["--resume", "the saved result ran naming 1, but this run has 2."],
        ["--replay-find", "the recording ran naming 1, but this run has naming 2."],
      ] as const) {
        const mix = await bun([RUN, "--naming", "2", flag, file, "--out", join(dir, "mix"), ...args]);
        expect([mix.code, mix.stderr.includes(why)]).toEqual([2, true]);
      }
      for (const c of old) expect(c).toMatch(new RegExp(`rl-eval-[^\\\\/]+[\\\\/]${TASK}-1-`));
      // The two namings do not compare.
      expect(refusal(read(file), { ...read(file), naming: NAMING })).toContain("naming 1 and 2");
    },
    SLOW,
  );
});

describe("resumeRefusal", () => {
  const run = (id: string, repeat: number, status = "completed", model?: string) =>
    ({ case: id, repeat, status, errorKind: null, ...(model && { model }) }) as CaseRun;
  const saved = (): EvalResult => ({
    format: 1,
    createdAt: "2026-11-14T00:00:00.000Z",
    commit: "abc",
    dirty: true,
    promptVersion: "2.7",
    profileVersion: 9,
    cliVersion: "2.1.302",
    runner: "real",
    profile: { id: "general", name: "Review", revision: "a".repeat(64) },
    volume: "balanced",
    requested: { model: "default", effort: "high", verifier: "on", verifierEffort: "medium", reviewerMode: "auto" },
    set: "local",
    tolerance: 3,
    fingerprint: "f".repeat(64),
    repeat: 3,
    cases: [],
    runs: [run("a", 1), run("b", 1), run("a", 2, "failed")],
  });
  const now = (o: Partial<EvalResult> = {}): EvalResult => ({ ...saved(), commit: "def", dirty: false, runs: [], ...o });
  const it = "Refused: --resume: the saved result ran";

  test("the same setup passes, also at another commit and with a dirty checkout", () => {
    expect(resumeRefusal(saved(), now(), ["a", "b"])).toBeNull();
  });

  test("each field of the run setup is refused when it differs", () => {
    const refused = (o: Partial<EvalResult>) => resumeRefusal(saved(), now(o), ["a", "b"]);
    // Claude Code updates itself almost daily. run.ts warns on a new CLI version and records it.
    expect(refused({ cliVersion: "2.1.400" })).toBeNull();
    expect(refused({ fingerprint: "e".repeat(64) })).toBe(`${it} set fingerprint ffffffffffff, but this run has eeeeeeeeeeee.`);
    // The check compares the whole hash. The text shows its first 12 characters.
    expect(refused({ fingerprint: `${"f".repeat(63)}0` })).toBe(`${it} set fingerprint ffffffffffff, but this run has ffffffffffff.`);
    expect(refused({ profile: { id: "general", name: "Review", revision: `${"a".repeat(63)}0` } })).toContain("profile revision");
    expect(refused({ promptVersion: "2.8" })).toBe(`${it} prompt version 2.7, but this run has 2.8.`);
    // A saved result with a variant removed on 2026-11-27 gives a refusal, not a throw.
    const removed = { ...saved(), promptVersion: "2.7+verify2", profile: { ...saved().profile, variants: ["verify2"] } };
    expect(resumeRefusal(removed, now(), ["a", "b"])).toBe(`${it} prompt version 2.7+verify2, but this run has 2.7.`);
    // The same for the variants removed on 2026-11-28 and 2026-12-11, and for the retired trial module.
    for (const v of ["callers", "classes", "parts", "minor-fold", "codegraph", "second-look", "lenses3", "verify-scope"]) {
      const old = { ...saved(), promptVersion: `2.7+${v}`, profile: { ...saved().profile, variants: [v] } };
      expect(resumeRefusal(old, now(), ["a", "b"])).toBe(`${it} prompt version 2.7+${v}, but this run has 2.7.`);
    }
    const trial = { ...saved(), profile: { ...saved().profile, modules: ["failures"] } };
    expect(() => resumeRefusal(trial, now(), ["a", "b"])).not.toThrow();
    expect(refused({ profileVersion: 10 })).toContain(`${it} profile version 9`);
    expect(refused({ profile: { id: "general", name: "Review", revision: "b".repeat(64) } })).toContain(
      `${it} profile revision aaaaaaaaaaaa`,
    );
    expect(refused({ runner: "fake" })).toContain(`${it} runner real`);
    expect(refused({ set: "probe" })).toContain(`${it} set local`);
    expect(refused({ rereview: true })).toBe(`${it} mode review, but this run has re-review.`);
    expect(refused({ volume: "thorough" })).toContain(`${it} volume balanced`);
    expect(refused({ tolerance: 0 })).toContain(`${it} tolerance 3`);
    const asked = saved().requested as NonNullable<EvalResult["requested"]>;
    // A result made before Gate G-RK3 has no requested.recheck: the phase was off.
    expect(refused({ requested: { ...asked, recheck: false } })).toBeNull();
    expect(refused({ requested: { ...asked, recheck: true } })).toBe(`${it} requested recheck false, but this run has true.`);
    expect(refused({ requested: { ...asked, effort: "low" } })).toBe(`${it} requested effort high, but this run has low.`);
    expect(refused({ requested: { ...asked, replayOf: "x.json" } })).toBe(`${it} requested replayOf none, but this run has x.json.`);
    expect(refused({ requested: { ...asked, notes: true } })).toBe(`${it} requested notes none, but this run has true.`);
  });

  test("A4: with recorded run models, the requested model string is not compared; without them, it is", () => {
    const asked = saved().requested as NonNullable<EvalResult["requested"]>;
    const ran = { ...saved(), runs: [run("a", 1, "completed", "claude-opus-5-5"), run("b", 1)] };
    expect(resumeRefusal(ran, now({ requested: { ...asked, model: "claude-opus-5-5" } }), ["a", "b"])).toBeNull();
    expect(resumeRefusal(saved(), now({ requested: { ...asked, model: "claude-opus-5-5" } }), ["a", "b"])).toBe(
      `${it} requested model default, but this run has claude-opus-5-5.`,
    );
    // A failed run does not count as the model that ran.
    const failed = { ...saved(), runs: [run("a", 1, "failed", "claude-opus-5-5")] };
    expect(resumeRefusal(failed, now({ requested: { ...asked, model: "sonnet" } }), ["a", "b"])).toContain("requested model default");
  });

  test("the finished runs must fit the cases and the repeats of this run; a failed run need not", () => {
    // The failed run of repeat 2 runs again, so a repeat of 1 fits.
    expect(resumeRefusal(saved(), now({ repeat: 1 }), ["a", "b"])).toBeNull();
    expect(resumeRefusal(saved(), now({ repeat: 1 }), ["a"])).toBe(
      "Refused: --resume: 1 finished runs of the saved result are outside 1 cases x 1 repeats.",
    );
    const two = { ...saved(), runs: [run("a", 1), run("a", 2)] };
    expect(resumeRefusal(two, now({ repeat: 1 }), ["a", "b"])).toBe(
      "Refused: --resume: 1 finished runs of the saved result are outside 2 cases x 1 repeats.",
    );
  });
});
