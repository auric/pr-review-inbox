// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2 AC-M2 and AC-M3: the eval harness refuses to run without --real, the fixture cases are valid, and one case runs
// end to end with the fake CLI. Each child bun process preloads no-real-claude.ts, so a lookup of the real CLI ends it with exit 1.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import {
  buildRepo,
  bundleRepo,
  type EvalCase,
  FIXTURE_SUFFIX,
  type FixtureSet,
  INSTRUCTION_FILE,
  loadCase,
  loadCases,
  MANIFEST_FILE,
  rereviewDir,
  SETS,
  setDir,
} from "../../scripts/eval/cases";
import { compareText, readResult } from "../../scripts/eval/compare";
import {
  callKind,
  callsDir,
  caseInfo,
  DEFAULT_MODEL_WARNING,
  EVAL_PROFILE_VERSION,
  evalProfile,
  finderChange,
  type Options,
  parseOptions,
  recorder,
  replayRefusal,
  runFacts,
  VERIFY_ONLY,
  WARNING,
} from "../../scripts/eval/run";
import { type EvalResult, score } from "../../scripts/eval/score";
import { estimate, profileChanges, storedClass } from "../../scripts/eval/verdict";
import { PROFILES_VERSION } from "../../src/server/config";
import { profileRevision, promptVersion, SHIPPED_PROFILES, shippedProfileAt } from "../../src/server/review/catalog";
import type { RunOutcome } from "../../src/server/review/claude";
import { git } from "../../src/server/review/git";
import { RECHECK_POSTED, type Runner } from "../../src/server/review/jobs";
import { createStreamParser } from "../../src/server/review/stream";
import { movedGitlinks } from "../../src/server/review/submodules";
import { DEFAULT_REVIEWER, DEFAULT_VERIFIER } from "../../src/shared/dto";
import { REVIEW_PROMPT_VERSION, reviewJsonSchema, testPassJsonSchema, verifyJsonSchema } from "../../src/shared/review";
import { CHECK_EVENT, type RunEvent } from "../../src/shared/run-log";
import { readRecords, schemaKind } from "../support/fake-claude";
import { claudeStream } from "../support/review-fixture";

const SLOW = 120_000;
const ROOT = resolve(import.meta.dir, "../..");
const RUN = join(ROOT, "scripts/eval/run.ts");
const COMPARE = join(ROOT, "scripts/eval/compare.ts");
const RESCORE = join(ROOT, "scripts/eval/rescore.ts");
const NO_REAL = join(ROOT, "tests/support/no-real-claude.ts");
const FAKE = join(ROOT, "tests/support/fake-claude.ts");

const TMP = mkdtempSync(join(tmpdir(), "rl-eval-test-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));
let n = 0;
const temp = (name: string) => {
  const d = join(TMP, `${name}-${n++}`);
  mkdirSync(d, { recursive: true });
  return d;
};

// The child gets the preload guard and no data folder of the user.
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

describe("eval harness without --real (AC-M2)", () => {
  test("prints the plan and the quota warning, exits 2, and starts no process", async () => {
    // Any spawn ends the child with exit 3, any lookup of claude with exit 1.
    const guard = join(temp("guard"), "guard.ts");
    writeFileSync(
      guard,
      [
        `import ${JSON.stringify(NO_REAL)};`,
        "const stop = () => { console.error('guard: a process started'); process.exit(3); };",
        "Bun.spawn = stop as never;",
        "Bun.spawnSync = stop as never;",
      ].join("\n"),
    );
    const r = await bun([RUN, "--cases", "all", "--repeat", "2"], guard);
    expect(r.stderr).toBe("");
    expect(r.code).toBe(2);
    expect(r.stdout).toContain(`Eval plan: ${loadCases("all").length} cases, 2 repeats, profile general, set v1.`);
    expect(r.stdout).toContain(WARNING);
    expect(r.stdout).toContain(DEFAULT_MODEL_WARNING);
    expect(r.stdout).toContain("Model: the Claude Code default. Effort: medium.");
    const hard = await bun([RUN, "--set", "hard"], guard);
    expect(hard.code).toBe(2);
    expect(hard.stdout).toContain(`Eval plan: ${loadCases("all", SETS.hard).length} cases, 1 repeat, profile general, set hard.`);
    const v4 = await bun([RUN, "--set", "hard", "--profile-version", "4"], guard);
    expect(v4.code).toBe(2);
    expect(v4.stdout).toContain("profile general of profile version 4, set hard.");
    expect(v4.stdout).toContain(`Model: the Claude Code default. Effort: the Claude Code default. ${DEFAULT_MODEL_WARNING}`);
  });

  test("--set picks the case folder, and --cases works within it", () => {
    expect(parseOptions([])).toMatchObject({ set: "v1", cases: "all" });
    expect(parseOptions(["--set", "hard", "--cases", "a,b"])).toMatchObject({ set: "hard", cases: "a,b" });
    expect(parseOptions(["--set", "toString"])).toHaveProperty("error");
    const [first] = loadCases("all", SETS.hard);
    if (!first) throw new Error("The hard set is empty.");
    expect(loadCases(first.id, SETS.hard).map((c) => c.id)).toEqual([first.id]);
    expect(() => loadCases(first.id)).toThrow("Unknown case");
  });

  test("--profile-version rebuilds the shipped general profile of the first baseline", () => {
    expect(parseOptions([])).toMatchObject({ profileVersion: null });
    expect(parseOptions(["--profile-version", "4"])).toMatchObject({ profileVersion: 4 });
    for (const bad of ["0", String(PROFILES_VERSION + 1), "4.5", "x"])
      expect(parseOptions(["--profile-version", bad])).toHaveProperty("error");
    const v4 = shippedProfileAt("general", 4);
    expect(v4).toMatchObject({ name: "General", effort: null, modules: [], volume: "balanced", verifier: DEFAULT_VERIFIER });
    // The revision of the first baseline file (commit 9391ec4, prompt version 1).
    expect(profileRevision(v4 as NonNullable<typeof v4>)).toBe("3a4df4727d3b45ecb2b399e811d6bc1a9d379877122c4137d88e672f6c6789d8");
    expect(v4?.advisor).toBeNull();
    // Versions 5 to 7 shipped the finder and rl-reviewer efforts high (FORMER[7]). Versions 1 to 8 shipped no advisor (FORMER[8]).
    // Versions 1 to 9 shipped jiraFamily off (FORMER[9]). Versions 1 to 10 shipped no variant (FORMER[10]).
    // Versions 1 to 11 gave reviews the advisor of the profile (FORMER[11]).
    // Versions 11 and 12 shipped no test pass (FORMER[12]).
    const v12 = { ...(SHIPPED_PROFILES[0] as NonNullable<typeof v4>), variants: ["show-unsure" as const] };
    const v11 = { ...v12, advisorInReviews: true };
    const v10 = { ...v11, variants: [] };
    const v9 = { ...v10, jiraFamily: false };
    const v8 = { ...v9, advisor: null };
    const v7 = { ...v8, ...({ effort: "high", reviewer: { model: null, effort: "high", mode: "auto" } } as const) };
    expect(shippedProfileAt("general", 5)).toEqual(v7);
    expect(shippedProfileAt("general", 7)).toEqual(v7);
    expect(shippedProfileAt("general", 8)).toEqual(v8);
    expect(shippedProfileAt("general", 9)).toEqual(v9);
    expect(shippedProfileAt("general", 10)).toEqual(v10);
    expect(shippedProfileAt("general", 11)).toEqual(v11);
    expect(shippedProfileAt("general", 12)).toEqual(v12);
    expect(shippedProfileAt("general", PROFILES_VERSION)).toEqual(SHIPPED_PROFILES[0] as NonNullable<typeof v4>);
  });

  test("a measurement keeps the setup of the stored controls: no show-unsure and no test-pass, unless the arm asks for it", () => {
    expect([EVAL_PROFILE_VERSION, SHIPPED_PROFILES[0]?.variants]).toEqual([10, ["show-unsure", "test-pass"]]);
    const variants = (args: string[]) => {
      const p = evalProfile(parseOptions(args) as Options);
      if ("error" in p) throw new Error(p.error);
      return [p.profile.variants, promptVersion(p.profile)];
    };
    expect(variants([])).toEqual([[], REVIEW_PROMPT_VERSION]);
    expect(variants(["--variants", "spec-focus"])).toEqual([["spec-focus"], `${REVIEW_PROMPT_VERSION}+spec-focus`]);
    expect(variants(["--variants", "test-pass"])).toEqual([["test-pass"], `${REVIEW_PROMPT_VERSION}+test-pass`]);
    expect(variants(["--profile-version", "11"])).toEqual([["show-unsure"], `${REVIEW_PROMPT_VERSION}+show-unsure`]);
  });

  test("parses --model and --effort with the profile rules of the app", () => {
    expect(parseOptions([])).toMatchObject({ model: null, effort: null });
    expect(parseOptions(["--model", "haiku", "--effort", "xhigh"])).toMatchObject({ model: "haiku", effort: "xhigh" });
    expect(parseOptions(["--model", "claude-opus-5-5"])).toMatchObject({ model: "claude-opus-5-5", effort: null });
    expect(parseOptions(["--model", "opus[1m]", "--effort", "max"])).toMatchObject({ model: "opus[1m]", effort: "max" });
    expect(parseOptions(["--model", "bad name"])).toHaveProperty("error");
    expect(parseOptions(["--effort", "ultracode"])).toHaveProperty("error");
  });

  test("--reviewer-effort sets only the rl-reviewer effort of the run profile (docs/plans/review-v3.md WP-V13)", () => {
    expect(parseOptions([])).toMatchObject({ reviewerEffort: null });
    expect(parseOptions(["--reviewer-effort", "bogus"])).toHaveProperty("error");
    const p = evalProfile(parseOptions(["--reviewer-effort", "xhigh"]) as Options);
    if ("error" in p) throw new Error(p.error);
    expect(p.profile.reviewer).toEqual({ ...(SHIPPED_PROFILES[0]?.reviewer as typeof p.profile.reviewer), effort: "xhigh" });
    expect(p.profile.effort).toBe(SHIPPED_PROFILES[0]?.effort ?? null);
  });

  test("the two reviewer flags and the two verifier flags survive together (review-quality-2026.md E2)", () => {
    // None of the four values is the shipped one, so a flag that drops another shows.
    const o = parseOptions([
      ...["--reviewer-effort", "xhigh", "--reviewer-mode", "off"],
      ...["--verifier", "off", "--verifier-effort", "high"],
    ]);
    if ("error" in o) throw new Error(o.error);
    const p = evalProfile(o);
    if ("error" in p) throw new Error(p.error);
    expect(p.profile.reviewer).toEqual({ model: null, effort: "xhigh", mode: "off" });
    expect(p.profile.verifier).toEqual({ mode: "off", model: null, effort: "high" });
    const one = evalProfile(parseOptions(["--reviewer-mode", "always", "--verifier-effort", "low"]) as Options);
    if ("error" in one) throw new Error(one.error);
    expect(one.profile.reviewer).toEqual({ ...(SHIPPED_PROFILES[0]?.reviewer as typeof one.profile.reviewer), mode: "always" });
    expect(one.profile.verifier).toEqual({ ...DEFAULT_VERIFIER, ...SHIPPED_PROFILES[0]?.verifier, effort: "low" });
    expect(parseOptions(["--reviewer-mode", "bogus"])).toMatchObject({ error: expect.stringContaining("--reviewer-mode must be") });
    expect(parseOptions(["--verifier-effort", "bogus"])).toMatchObject({ error: expect.stringContaining("--verifier-effort must be") });
  });

  test("--verifier-model sets only the verify model of the run profile and refuses a bad name (review-quality-2026.md item 6b)", () => {
    const o = parseOptions(["--verifier-model", "sonnet", "--verifier-effort", "high"]);
    if ("error" in o) throw new Error(o.error);
    expect(o.verifierModel).toBe("sonnet");
    const p = evalProfile(o);
    if ("error" in p) throw new Error(p.error);
    expect(p.profile.verifier).toEqual({ ...DEFAULT_VERIFIER, ...SHIPPED_PROFILES[0]?.verifier, model: "sonnet", effort: "high" });
    expect(p.profile.model).toBe(SHIPPED_PROFILES[0]?.model ?? null);
    expect((parseOptions([]) as Options).verifierModel).toBeNull();
    for (const bad of ["bad name", ""])
      expect(parseOptions(["--verifier-model", bad])).toMatchObject({ error: expect.stringContaining("--verifier-model must be") });
  });

  test("--advisor off changes only the advisor of the run profile, --verifier-advisor off changes no profile field, and only off is a value", () => {
    const base = evalProfile(parseOptions([]) as Options);
    const off = evalProfile(parseOptions(["--advisor", "off"]) as Options);
    const check = evalProfile(parseOptions(["--verifier-advisor", "off"]) as Options);
    if ("error" in base || "error" in off || "error" in check) throw new Error("No profile.");
    // The stored baselines ran reviews with the advisor, so a rebuilt version 10 profile does too.
    expect([base.profile.advisor, base.profile.advisorInReviews]).toEqual(["fable", true]);
    const shipped = evalProfile(parseOptions(["--profile-version", "12"]) as Options);
    expect("error" in shipped ? shipped : shipped.profile).toMatchObject({ advisor: "fable", advisorInReviews: false });
    expect(off.profile).toEqual({ ...base.profile, advisor: null });
    expect(check.profile).toEqual(base.profile);
    for (const f of ["--advisor", "--verifier-advisor"])
      for (const bad of ["opus", ""]) expect(parseOptions([f, bad])).toEqual({ error: `${f} takes only the value off.` });
  });

  test("finderChange names the finder fields, and leaves out the verifier effort and model", () => {
    const p = evalProfile(parseOptions([]) as Options);
    if ("error" in p) throw new Error(p.error);
    const base = { ...p.profile, revision: "a" };
    expect(
      finderChange(base, { ...p.profile, revision: "b", verifier: { ...p.profile.verifier, effort: "max", model: "sonnet" } }),
    ).toEqual([]);
    expect(finderChange(base, { ...p.profile, verifier: { ...p.profile.verifier, mode: "off" } })).toEqual(["verifier"]);
    expect(finderChange(base, { ...p.profile, effort: "low", reviewer: { ...p.profile.reviewer, mode: "off" } })).toEqual([
      "effort",
      "reviewer",
    ]);
    expect(finderChange(base, { ...p.profile, variants: ["spec-focus"] })).toEqual(["variants"]);
    // focused-passes.md section 5.4: the removed lenses3 changed the finder, so an old recording with it cannot replay. The removed style55
    // changed the finder too.
    expect(finderChange(base, { ...p.profile, variants: ["lenses3"] })).toEqual(["variants"]);
    expect(finderChange(base, { ...p.profile, variants: ["style55"] })).toEqual(["variants"]);
    // review-practice-2026-11-27.md R2: the removed second-look added a finder run, so an old recording with it cannot replay.
    expect(finderChange(base, { ...p.profile, variants: ["second-look"] })).toEqual(["variants"]);
    // what-else.md: what-else adds a finder turn, so --replay-find and --candidate-replay refuse it like second-look.
    expect(finderChange(base, { ...p.profile, variants: ["what-else"] })).toEqual(["variants"]);
    // The removed verify-only variants stay in VERIFY_ONLY, so an old recording with one of them still replays.
    expect(VERIFY_ONLY).toEqual([
      "obligations",
      "request-scope",
      "show-unsure",
      "verify-first",
      "recheck",
      "recheck-plain",
      "verify-scope",
      "refute-issue",
      "security2-verify",
      "verify2",
    ]);
    // spec.md section 1.11: the removed recheck variants kept the bytes of the finder and the first check.
    expect(finderChange(base, { ...p.profile, variants: ["recheck", "show-unsure"] })).toEqual([]);
    expect(finderChange(base, { ...p.profile, variants: ["recheck-plain", "show-unsure"] })).toEqual([]);
    expect(finderChange(base, { ...p.profile, variants: ["show-unsure"] })).toEqual([]);
    expect(finderChange(base, { ...p.profile, variants: ["twice-small"] })).toEqual(["variants"]);
    // The miss analysis of 2026-11-28: verify-scope changes only the verify prompts. spec-focus changes the finder.
    expect(finderChange(base, { ...p.profile, variants: ["verify-scope"] })).toEqual([]);
    expect(finderChange(base, { ...p.profile, variants: ["spec-focus"] })).toEqual(["variants"]);
    // blind-spots-2026-12-08.md section 8: blind-spots changes the finder and the check, so it cannot replay.
    expect(finderChange(base, { ...p.profile, variants: ["blind-spots"] })).toEqual(["variants"]);
    expect(finderChange(base, { ...p.profile, variants: ["refute-issue"] })).toEqual([]);
    expect(finderChange(base, { ...p.profile, variants: ["refute-issue", "spec-focus"] })).toEqual(["variants"]);
    expect(finderChange(base, { ...p.profile, variants: ["verify2"] })).toEqual([]);
    // obligations.md section 8: the obligation check changes only the verify prompts.
    expect(finderChange(base, { ...p.profile, variants: ["obligations"] })).toEqual([]);
    // The removed verify-first changed only the prompt of the first check, so an old recording with it still replays.
    expect(finderChange(base, { ...p.profile, variants: ["verify-first"] })).toEqual([]);
    // tests-and-docs.md WP-TD3: request-scope changes only the verify rules.
    expect(finderChange(base, { ...p.profile, variants: ["request-scope"] })).toEqual([]);
    // test-pass.md WP-TP2: the test pass runs after the finder. It is no verify-only variant, so its class is addon.
    expect(finderChange(base, { ...p.profile, variants: ["test-pass"] })).toEqual([]);
    expect(finderChange(base, { ...p.profile, variants: ["test-pass", "spec-focus"] })).toEqual(["variants"]);
    expect(callKind({ schema: testPassJsonSchema() })).toBe("tests");
    // A replay runs each verify call live, also one with the obligations schema.
    expect(callKind({ schema: verifyJsonSchema() })).toBe("verify");
    expect(callKind({ schema: verifyJsonSchema(true) })).toBe("verify");
    expect(callKind({ schema: reviewJsonSchema() })).toBe("find");
    expect(callKind({})).toBe("find");
    expect(finderChange(base, { ...p.profile, variants: ["security2-verify"] })).toEqual([]);
    // A removed finder variant in an old recording still counts as a finder change.
    expect(finderChange(base, { ...p.profile, variants: ["security2"] })).toEqual(["variants"]);
    expect(finderChange(base, { ...p.profile, variants: ["broad", "verify2"] })).toEqual(["variants"]);
  });

  test("a recorded profile without a later field compares as the profileInput default of the field", () => {
    const p = evalProfile(parseOptions([]) as Options);
    if ("error" in p) throw new Error(p.error);
    const { waitJira: _w, advisorInReviews: _a, reviewer, ...rest } = p.profile;
    const { mode: _m, ...oldReviewer } = reviewer;
    const old = { ...rest, reviewer: oldReviewer, revision: "a" };
    expect(p.profile.waitJira).toBe(false);
    expect(reviewer.mode).toBe(DEFAULT_REVIEWER.mode);
    expect(finderChange(old, p.profile)).toEqual([]);
    expect(profileChanges(old, p.profile)).toEqual([]);
    expect(finderChange(old, { ...p.profile, waitJira: true })).toEqual(["waitJira"]);
    expect(profileChanges(old, { ...p.profile, waitJira: true })).toEqual(["waitJira"]);
    expect(finderChange(old, { ...p.profile, reviewer: { ...reviewer, mode: "off" } })).toEqual(["reviewer"]);
    // A field that this version does not know still counts as a change.
    expect(finderChange({ ...old, removedField: true }, p.profile)).toEqual(["removedField"]);
  });

  test("the result case keeps the case fields clean, group, hasTask, large, and task", () => {
    const [c] = loadCases("ts-cache-race");
    if (!c) throw new Error("The case ts-cache-race is missing.");
    const info = caseInfo({ ...c, clean: true, group: "pr1", hasTask: true, large: false, task: "Task text." }, "b", "h");
    expect(info).toMatchObject({
      id: c.id,
      base: "b",
      head: "h",
      clean: true,
      group: "pr1",
      hasTask: true,
      large: false,
      task: "Task text.",
    });
    const plain = JSON.parse(JSON.stringify(caseInfo({ ...c, task: undefined }, "b", "h")));
    for (const k of ["clean", "group", "hasTask", "large", "task"]) expect(plain).not.toHaveProperty(k);
  });

  test("runFacts counts rl-reviewer calls and the repository files that the finder opened, never a context file", () => {
    const cwd = join(TMP, "run");
    const parser = createStreamParser({ cwd, allowedTools: new Set() });
    const use = (id: string, name: string, input: Record<string, unknown>) => ({ type: "tool_use", id, name, input });
    const say = (parent: string | null, ...content: unknown[]) =>
      parser.line(JSON.stringify({ type: "assistant", parent_tool_use_id: parent, session_id: "s", message: { content } }));
    const done = (id: string, isError = false) =>
      parser.line(
        JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "x", is_error: isError }] } }),
      );
    const git = (t: string) => `mcp__rl-git__${t}`;
    say(null, use("m1", "Read", { file_path: join(cwd, "context", "pr.md") }));
    say(null, use("a1", "Agent", { subagent_type: "rl-reviewer", description: "Part 1" }));
    say(null, use("a2", "Agent", { subagent_type: "rl-reviewer", description: "Part 2" }));
    say(
      "a1",
      use("r1", "Read", { file_path: join(cwd, "repo", "src", "a.ts") }),
      use("r2", git("git_diff"), { path: "src/b.ts" }),
      use("r3", git("git_diff"), { stat_only: true }),
      use("r4", "Read", { file_path: "./repo/src/c.ts" }),
      use("r5", "Read", { file_path: join(cwd, "context", "task.md") }),
    );
    say(
      "a2",
      use("s1", git("git_blame"), { path: "src/d.ts", rev: "HEAD" }),
      use("s2", git("git_show"), { rev: "HEAD" }),
      use("s3", git("git_show"), { rev: "abcd", path: "lib/e.ts" }),
      use("s4", "Read", { file_path: join(cwd, "repo", "src", "f.ts") }),
    );
    say(null, use("m2", "Read", { file_path: join(cwd, "repo", "src", "g.ts") }), use("m3", "Agent", { subagent_type: "other" }));
    for (const id of ["m1", "r1", "r2", "r3", "r4", "r5", "s1", "s2", "s3", "a1", "a2", "m2", "m3"]) done(id);
    done("s4", true);
    const events = [...parser.events(), { ...(parser.events()[0] as RunEvent), id: `${CHECK_EVENT}c1`, target: "repo/src/h.ts" }];
    expect(runFacts(events)).toEqual({
      agentCalls: 2,
      opened: ["lib/e.ts", "src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/g.ts"],
      toolsPerCall: 5,
    });
    expect(runFacts([])).toEqual({ agentCalls: 0, opened: [], toolsPerCall: 0 });
  });

  test("--verifier sets the verify mode of the run profile and keeps its verifier model and effort", () => {
    expect(parseOptions([])).toMatchObject({ verifier: null });
    expect(parseOptions(["--verifier", "bad"])).toHaveProperty("error");
    const profileOf = (argv: string[]) => {
      const p = evalProfile(parseOptions(argv) as Options);
      if ("error" in p) throw new Error(p.error);
      return p.profile;
    };
    expect(profileOf([]).verifier).toEqual(SHIPPED_PROFILES[0]?.verifier as typeof DEFAULT_VERIFIER);
    expect(profileOf(["--verifier", "off"]).verifier).toEqual({ ...SHIPPED_PROFILES[0]?.verifier, mode: "off" } as typeof DEFAULT_VERIFIER);
    expect(profileOf(["--verifier", "on", "--profile-version", "4"]).verifier).toEqual(DEFAULT_VERIFIER);
  });

  test("--variants sets the variants of the run profile; without it the profile keeps its own (docs/plans/review-v3.md WP-V2)", () => {
    const profileOf = (argv: string[]) => {
      const p = evalProfile(parseOptions(argv) as Options);
      if ("error" in p) throw new Error(p.error);
      return p.profile;
    };
    expect(parseOptions([])).toMatchObject({ variants: null });
    expect(parseOptions(["--variants", "spec-focus, lists2"])).toMatchObject({ variants: ["spec-focus", "lists2"] });
    // review-quality-2026.md WP-R1: the retired variants are unknown names.
    const retired = ["signal", "order", "rules2", "rereview-strict", "preexisting", "risk-check"];
    const removed = ["broad", "verify2", "security2", "security2-verify", "refute-issue", "runs3"];
    // Removed 2026-11-28.
    removed.push("callers", "classes", "parts", "minor-fold", "codegraph");
    // Removed 2026-12-11 (experimental-switches.md ES1).
    removed.push("second-look", "lenses3", "verify-scope");
    // Removed 2026-12-25 (experimental-switches.md section 10).
    removed.push("architecture", "handoff", "line-history", "twice-small", "verify-first");
    for (const bad of ["bogus", ...retired, ...removed, "spec-focus,", ""])
      expect(parseOptions(["--variants", bad])).toHaveProperty("error");
    expect(profileOf([]).variants).toEqual([]);
    expect(profileOf(["--variants", "spec-focus,lists2"]).variants).toEqual(["lists2", "spec-focus"]);
    expect(profileOf(["--variants", "obligations", "--rereview", "--profile-version", "4"]).variants).toEqual(["obligations"]);
  });

  test("--modules takes only module IDs of this app version, so a typo never runs a profile without the check", () => {
    expect(parseOptions(["--modules", "security, intent"])).toMatchObject({ modules: ["security", "intent"] });
    expect(parseOptions(["--modules", ""])).toMatchObject({ modules: [] });
    // "failures": the trial module removed on 2026-11-28.
    for (const bad of ["failure", "failures", "security,", "core"]) expect(parseOptions(["--modules", bad])).toHaveProperty("error");
    const p = evalProfile(parseOptions(["--modules", "security,concurrency,api,rules,intent"]) as Options);
    if ("error" in p) throw new Error(p.error);
    expect(p.profile.modules).toEqual(["security", "concurrency", "api", "rules", "intent"]);
  });

  test("an invalid --model, --effort, --modules, or --variants exits 2 with the usage text", async () => {
    for (const [flag, value, message] of [
      ["--effort", "huge", "--effort must be one of"],
      ["--reviewer-effort", "bogus", "--reviewer-effort must be one of"],
      ["--model", "bad name", "--model must be a model alias"],
      [
        "--variants",
        "rules2",
        "--variants must be a comma list of blind-spots, build-record, judge-proof, lists2, obligations, request-scope, show-unsure, spec-focus, stack, submodules, test-pass, twice, what-else.",
      ],
      ["--modules", "failure", "--modules must be a comma list of security, concurrency,"],
    ] as const) {
      const r = await bun([RUN, flag, value, "--runner", process.execPath, FAKE, "none.json"]);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(message);
      expect(r.stderr).toContain("Usage: bun run eval");
    }
  });

  test("refuses --real together with --runner", async () => {
    const r = await bun([RUN, "--real", "--runner", process.execPath, FAKE, "none.json"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("Pass --real or --runner, not both.");
  });

  test("--recheck and --no-recheck set the re-check phase; without either the app default applies; both together refuse", () => {
    const of = (more: string[]) => {
      const o = parseOptions(more);
      return "error" in o ? o.error : o.recheck;
    };
    expect([of([]), of(["--recheck"]), of(["--no-recheck"])]).toEqual([RECHECK_POSTED, true, false]);
    expect(of(["--recheck", "--no-recheck"])).toBe("Pass --recheck or --no-recheck, not both.");
  });
});

// The bug, trap, and changed-line limits of each set (fixtures/eval/README.md).
const LIMITS: Record<FixtureSet, { bugs: [number, number]; traps: [number, number]; lines: [number, number] }> = {
  v1: { bugs: [1, 3], traps: [1, 2], lines: [150, 500] },
  hard: { bugs: [0, 3], traps: [3, 4], lines: [150, 1500] },
  probe: { bugs: [0, 1], traps: [1, 2], lines: [10, 200] },
  posted: { bugs: [0, 1], traps: [1, 2], lines: [10, 200] },
};
const within = (n: number, [lo, hi]: [number, number]) => n >= lo && n <= hi;

describe("eval cases", () => {
  const cases = loadCases("all");
  const sets = Object.entries(SETS).map(([set, dir]) => [set as FixtureSet, loadCases("all", dir)] as const);
  let instructionFiles = 0;

  test(
    "each case applies to its base, and each bug, trap, alt, and extra range holds text on its side",
    async () => {
      for (const [set, all] of sets)
        for (const c of all as EvalCase[]) {
          const repo = await buildRepo(c, temp(c.id));
          const numstat = await git(["--git-dir", repo.url, "diff", "--numstat", "--no-renames", repo.base, repo.head], { env: repo.env });
          const counted = numstat
            .trim()
            .split("\n")
            .reduce((s, l) => s + Number(l.split("\t")[0]) + Number(l.split("\t")[1]), 0);
          expect({ id: c.id, lines: c.changedLines }).toEqual({ id: c.id, lines: counted });
          // A submodule case can move only the gitlink: its 2 changed lines are the "Subproject commit" lines.
          const lim = c.submodule ? { ...LIMITS[set], lines: [2, LIMITS[set].lines[1]] as [number, number] } : LIMITS[set];
          expect({ id: c.id, lines: within(c.changedLines, lim.lines), bugs: within(c.bugs.length, lim.bugs) }).toEqual({
            id: c.id,
            lines: true,
            bugs: true,
          });
          expect({ id: c.id, traps: within(c.traps.length, lim.traps) }).toEqual({ id: c.id, traps: true });
          const extras = (c.extras ?? []).map((x, n) => ({ ...x, id: `extra ${n + 1}`, alt: undefined }));
          for (const p of [...c.bugs, ...c.traps, ...extras])
            for (const [i, s] of [p, ...(p.alt ?? [])].entries()) {
              const place = i ? `${p.id} alt ${i}` : p.id;
              const text = (await repo.show(s.side === "new" ? repo.head : repo.base, s.path)).split("\n");
              if (text.at(-1) === "") text.pop();
              expect({ id: c.id, place, inside: s.lines[1] <= text.length }).toEqual({ id: c.id, place, inside: true });
              const lines = text
                .slice(s.lines[0] - 1, s.lines[1])
                .join("")
                .trim();
              expect({ id: c.id, place, empty: lines === "" }).toEqual({ id: c.id, place, empty: false });
            }
          // Each stored instruction file lands in the base commit under its real name, byte for byte.
          for (const stored of new Bun.Glob(`**/*${FIXTURE_SUFFIX}`).scanSync(join(c.dir, "base"))) {
            const path = stored.replaceAll("\\", "/").slice(0, -FIXTURE_SUFFIX.length);
            const built = Buffer.from(await repo.show(repo.base, path));
            expect({ id: c.id, path, same: built.equals(readFileSync(join(c.dir, "base", stored))) }).toEqual({
              id: c.id,
              path,
              same: true,
            });
            instructionFiles++;
          }
        }
      expect(instructionFiles).toBeGreaterThan(0);
    },
    // It builds each case repository one by one: 80 s alone on 2026-11-23, and more on a loaded machine.
    SLOW * 5,
  );

  test("no file under fixtures has a name that Claude Code loads as instructions", () => {
    const loaded = [...new Bun.Glob("fixtures/**").scanSync({ cwd: ROOT, dot: true })].filter((p) =>
      INSTRUCTION_FILE.test(p.replaceAll("\\", "/").split("/").at(-1) ?? ""),
    );
    expect(loaded).toEqual([]);
  });

  test("no file under fixtures has a manifest name that the GitHub dependency graph reads", () => {
    const manifests = [...new Bun.Glob("fixtures/**").scanSync({ cwd: ROOT, dot: true })].filter((p) =>
      MANIFEST_FILE.test(p.replaceAll("\\", "/").split("/").at(-1) ?? ""),
    );
    expect(manifests).toEqual([]);
  });

  test("the set has 4 cases per language and one case of about 500 changed lines", () => {
    const per = Object.groupBy(cases, (c) => c.language);
    expect({ typescript: per.typescript?.length, cpp: per.cpp?.length, python: per.python?.length }).toEqual({
      typescript: 4,
      cpp: 4,
      python: 4,
    });
    expect(Math.max(...cases.map((c) => c.changedLines))).toBeGreaterThanOrEqual(450);
  });

  test("the hard set has 8 to 10 cases in all three languages, 1 or 2 cases with no bug, and a diff of 800 lines or more", () => {
    const hard = loadCases("all", SETS.hard);
    expect(hard.length).toBeGreaterThanOrEqual(8);
    expect(hard.length).toBeLessThanOrEqual(10);
    expect(new Set(hard.map((c) => c.language)).size).toBe(3);
    expect([1, 2]).toContain(hard.filter((c) => c.bugs.length === 0).length);
    expect(Math.max(...hard.map((c) => c.changedLines))).toBeGreaterThanOrEqual(800);
    // Case IDs are unique over all sets, so eval:rescore finds each case by its ID.
    const ids = sets.flatMap(([, all]) => all.map((c) => c.id));
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("eval harness with the fake CLI (AC-M3)", () => {
  test(
    "one case runs end to end, scores, and compare reads the result file",
    async () => {
      const [c] = loadCases("ts-cache-race");
      if (!c) throw new Error("The case ts-cache-race is missing.");
      const dir = temp("fake");
      const repo = await buildRepo(c, temp("repo"));
      const line = async (path: string, n: number) => ((await repo.show(repo.head, path)).split("\n")[n - 1] ?? "").trim();
      const at = async (path: string, lines: [number, number], severity: string) => ({
        path,
        side: "new",
        line: lines[0],
        lineEnd: lines[1],
        anchorText: await line(path, lines[0]),
        severity,
        category: "logic",
        body: "A finding of the fake CLI.",
        evidence: `${path}:${lines[0]}`,
        evidenceStatus: "code",
        confidence: "high",
        agent: null,
      });
      const trap = c.traps[0];
      if (!trap) throw new Error("The case has no trap.");
      // One finding per seeded bug, one on the first trap, and one on a changed line with neither.
      const findings = [
        ...(await Promise.all(c.bugs.map((b) => at(b.path, b.lines, b.severityMin)))),
        await at(trap.path, [trap.lines[0], trap.lines[0]], "minor"),
        // Not a nit: volume balanced folds an unchecked nit, and then noise counts nothing.
        await at("src/users/cache.ts", [1, 1], "minor"),
      ];
      const structured = {
        summary: "Fake review.",
        risks: [],
        questions: [],
        coverage: { read: ["src/users/service.ts"], skipped: [], unavailable: [], notChecked: [] },
        findings,
      };
      const record = join(dir, "calls.jsonl");
      const scenario = join(dir, "scenario.json");
      writeFileSync(
        scenario,
        JSON.stringify({
          record,
          auth: { loggedIn: true, authMethod: "claude.ai", projectsDirectory: join(dir, "projects") },
          fixture: claudeStream(dir, "eval", "claude-synthetic/review-agent-tree.jsonl", structured),
          delayMs: 1,
        }),
      );
      const out = join(dir, "out");
      const r = await bun([RUN, "--cases", c.id, "--out", out, "--runner", process.execPath, FAKE, scenario]);
      expect(r.stderr).toBe("");
      expect(r.code).toBe(0);
      expect(r.stdout).toContain(`[1/1] ${c.id} #1: completed`);

      const files = readdirSync(out).filter((f) => f.endsWith(".json"));
      expect(files).toHaveLength(1);
      const file = join(out, files[0] as string);
      const result = JSON.parse(readFileSync(file, "utf8")) as EvalResult;
      expect(result).toMatchObject({ format: 1, promptVersion: REVIEW_PROMPT_VERSION, runner: "fake", repeat: 1, volume: "balanced" });
      // Shipped efforts: no --effort flag runs the finder and the verify call at medium.
      expect(result.requested).toEqual({
        model: "default",
        effort: "medium",
        verifier: "on",
        verifierEffort: "medium",
        reviewerMode: "auto",
        recheck: true,
      });
      expect(result.profileVersion).toBe(EVAL_PROFILE_VERSION);
      expect(r.stdout).toContain(DEFAULT_MODEL_WARNING);
      expect(result.cliVersion).toContain("2.1.302");
      expect(result.profile).toMatchObject({ id: "general" });
      expect(result.cases.map((x) => [x.id, x.head])).toEqual([[c.id, repo.head]]);
      const [run] = result.runs;
      expect(run).toMatchObject({ case: c.id, repeat: 1, status: "completed", error: null, questions: 0 });
      expect(run?.finderQuestions).toEqual({ asked: 0, answered: 0, findings: 0, kept: 0 });
      expect(run?.agentCalls).toBeNumber();
      expect(run?.toolsPerCall).toBeNumber();
      expect(run?.opened).toBeArray();
      // The echo check confirms each candidate.
      expect(run?.items.map((i) => [i.path, i.line, i.anchorState, i.verdict, i.check, i.group])).toEqual(
        findings.map((f) => [f.path, f.line, "exact", "confirmed", "checked", "main"]),
      );
      expect(run?.verify).toEqual({
        candidates: findings.length,
        confirmed: findings.length,
        refuted: 0,
        unsure: 0,
        questions: 0,
        duplicates: 0,
        unchecked: 0,
      });
      expect(run?.phases?.map((p) => p.name)).toEqual(["find", "check"]);
      const phaseCost = (run?.phases ?? []).reduce((sum, p) => sum + (p.usage?.costUsd ?? 0), 0);
      expect(phaseCost).toBeGreaterThan(0);
      expect(run?.usage?.costUsd).toBeCloseTo(phaseCost, 10);
      const s = score(result).suite;
      expect(s.recall?.mean).toBe(1);
      expect(s.candidateRecall?.mean).toBe(1);
      expect(s.precision?.mean).toBe(c.bugs.length / findings.length);
      expect(s.trapRate?.mean).toBe(1 / c.traps.length);
      expect(s.noise?.mean).toBe(1);
      expect(s.severityOk?.mean).toBe(1);

      // The auth route check ran. The review ran two processes, finder and check, with the fake CLI. The finder got the task file and
      // the project rules of the case.
      const calls = readRecords<{ argv: string[]; stdin: string }>(record);
      expect(calls.some((x) => x.argv[0] === "auth" && x.argv[1] === "status")).toBe(true);
      const runs = calls.filter((x) => x.argv.includes("-p"));
      expect(runs).toHaveLength(2);
      expect(runs.map((x) => JSON.parse(x.argv[x.argv.indexOf("--json-schema") + 1] ?? "{}").properties?.verdicts !== undefined)).toEqual([
        false,
        true,
      ]);
      expect(calls.some((x) => x.argv.includes("--bare"))).toBe(false);
      const stdin = runs[0]?.stdin ?? "";
      expect(stdin).toContain("- ./context/task.md holds the text of the linked tasks");
      expect(stdin).toContain("- Task IDs from the pull request fields: APP-1 (branch)");
      expect(stdin).toContain(c.instructions ?? "no instructions in the case");

      const cmp = await bun([COMPARE, file, file]);
      expect(cmp.code).toBe(0);
      expect(cmp.stdout).toMatch(/all cases\s+100\.0%\s+100\.0%\s+\+0\.0 pts/);
      expect(cmp.stdout).not.toContain("used different");

      // The fixture did not change, so a re-score finds the same head and gives the same numbers.
      const rescored = join(dir, "rescored.json");
      const re = await bun([RESCORE, file, "--out", rescored]);
      expect(re.stderr).toBe("");
      expect(re.code).toBe(0);
      expect(re.stdout).toContain("No case has new bugs, traps, or extras.");
      expect(re.stdout).not.toContain("the fixture head is");
      const again = JSON.parse(readFileSync(rescored, "utf8")) as EvalResult;
      expect(again.rescoredAt).toBeString();
      expect(score(again)).toEqual(score(result));
      // The variant show-unsure: the flag reaches showUnsure and marks the file.
      const unsureOut = join(dir, "unsure.json");
      const shown = await bun([RESCORE, file, "--show-unsure", "--out", unsureOut]);
      expect(shown.code).toBe(0);
      expect(shown.stdout).toMatch(/Unsure findings moved from fold to main: \d+\./);
      expect((JSON.parse(readFileSync(unsureOut, "utf8")) as EvalResult).unsureShown).toBe(true);

      // focused-passes.md WP-L2: each item of a Thorough review run carries its arm as pass. The calls record 2 finder and 2 verify calls.
      const twiceOut = join(dir, "twice");
      const twiced = await bun([
        RUN,
        "--cases",
        c.id,
        "--variants",
        "twice",
        "--out",
        twiceOut,
        "--runner",
        process.execPath,
        FAKE,
        scenario,
      ]);
      expect(twiced.code).toBe(0);
      const twiceFile = join(twiceOut, readdirSync(twiceOut).find((f) => f.endsWith(".json")) as string);
      const twiceResult = JSON.parse(readFileSync(twiceFile, "utf8")) as EvalResult;
      expect(twiceResult.promptVersion).toBe(`${REVIEW_PROMPT_VERSION}+twice`);
      const passes = twiceResult.runs[0]?.items.map((i) => i.pass) ?? [];
      expect(passes).toEqual([...findings.map(() => 1), ...findings.map(() => 2)]);
      const recorded = readdirSync(callsDir(twiceFile))
        .map((f) => (JSON.parse(readFileSync(join(callsDir(twiceFile), f), "utf8")) as { kind: string }).kind)
        .sort();
      expect(recorded).toEqual(["find", "find", "verify", "verify"]);
      expect(result.runs[0]?.items.some((i) => i.pass !== undefined)).toBe(false);
    },
    SLOW,
  );

  test(
    "a finding that the check refutes is hidden from shown items but counts in candidate recall",
    async () => {
      const [c] = loadCases("ts-cache-race");
      const bug = c?.bugs[0];
      if (!c || !bug) throw new Error("The case ts-cache-race or its first bug is missing.");
      const dir = temp("refute");
      const repo = await buildRepo(c, temp("repo"));
      const at = async (path: string, line: number, severity: string) => ({
        path,
        side: "new",
        line,
        lineEnd: line,
        anchorText: ((await repo.show(repo.head, path)).split("\n")[line - 1] ?? "").trim(),
        severity,
        category: "logic",
        body: "A finding of the fake CLI.",
        evidence: `${path}:${line}`,
        evidenceStatus: "code",
        confidence: "high",
        agent: null,
      });
      // Candidate 1 is on the bug, candidate 2 on a line with no bug and no trap.
      const findings = [await at(bug.path, bug.lines[0], bug.severityMin), await at("src/users/cache.ts", 1, "minor")];
      const verdict = (candidate: number, v: string, severity: string) => ({
        candidate,
        verdict: v,
        severity,
        reason: `The fake check gives candidate ${candidate} the verdict ${v}.`,
        evidence: `${findings[candidate - 1]?.path}:${findings[candidate - 1]?.line}`,
        duplicateOf: null,
        question: "",
      });
      const scenario = join(dir, "scenario.json");
      writeFileSync(
        scenario,
        JSON.stringify({
          record: join(dir, "calls.jsonl"),
          auth: { loggedIn: true, authMethod: "claude.ai", projectsDirectory: join(dir, "projects") },
          fixture: claudeStream(dir, "eval", "claude-synthetic/review-agent-tree.jsonl", {
            summary: "Fake review.",
            risks: [],
            questions: [],
            coverage: { read: ["src/users/service.ts"], skipped: [], unavailable: [], notChecked: [] },
            findings,
          }),
          bySchema: {
            verify: {
              verify: {
                verdicts: [verdict(1, "refuted", bug.severityMin), verdict(2, "confirmed", "minor")],
                coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
              },
            },
          },
          delayMs: 1,
        }),
      );
      const out = join(dir, "out");
      const r = await bun([RUN, "--cases", c.id, "--out", out, "--runner", process.execPath, FAKE, scenario]);
      expect(r.stderr).toBe("");
      expect(r.code).toBe(0);
      expect(r.stdout).toContain(`[1/1] ${c.id} #1: completed`);
      expect(r.stdout).toContain(", 1 shown, 0/");
      const files = readdirSync(out).filter((f) => f.endsWith(".json"));
      const result = JSON.parse(readFileSync(join(out, files[0] as string), "utf8")) as EvalResult;
      const [run] = result.runs;
      expect(run?.items.map((i) => [i.line, i.verdict, i.check, i.group])).toEqual([
        [bug.lines[0], "refuted", "unchecked", "hidden"],
        [1, "confirmed", "checked", "main"],
      ]);
      // verifier-rule.md AC-R59: each finding item keeps the verify reason.
      expect(run?.items.map((i) => i.checkReason)).toEqual([
        "The fake check gives candidate 1 the verdict refuted.",
        "The fake check gives candidate 2 the verdict confirmed.",
      ]);
      expect(run?.verify).toMatchObject({ candidates: 2, confirmed: 1, refuted: 1, unchecked: 0 });
      const s = score(result).suite;
      expect(s.recall?.mean).toBe(0);
      expect(s.candidateRecall?.mean).toBe(1 / c.bugs.length);
      expect(s.noise?.mean).toBe(1);
    },
    SLOW,
  );

  test(
    "the model notes alone keep a run completed; the run records its coverage, and its run line names the skipped and unavailable entries",
    async () => {
      const [c] = loadCases("cpp-job-queue");
      if (!c) throw new Error("The case cpp-job-queue is missing.");
      const dir = temp("coverage");
      const record = join(dir, "calls.jsonl");
      const scenario = join(dir, "scenario.json");
      const coverage = {
        read: ["src/thread_pool.cpp"],
        skipped: ["tests/thread_pool_test.cpp: over the read limit"],
        unavailable: ["third_party/: not in the snapshot"],
        notChecked: ["the CMake files"],
      };
      writeFileSync(
        scenario,
        JSON.stringify({
          record,
          auth: { loggedIn: true, authMethod: "claude.ai", projectsDirectory: join(dir, "projects") },
          fixture: claudeStream(dir, "eval", "claude-synthetic/review-agent-tree.jsonl", {
            summary: "Partial.",
            risks: [],
            questions: [],
            coverage,
            findings: [],
          }),
          delayMs: 1,
        }),
      );
      const out = join(dir, "out");
      const r = await bun([RUN, "--cases", c.id, "--out", out, "--runner", process.execPath, FAKE, scenario]);
      expect(r.stderr).toBe("");
      expect(r.code).toBe(0);
      expect(r.stdout).toContain(`[1/1] ${c.id} #1: completed`);
      expect(r.stdout).toContain("    skipped: tests/thread_pool_test.cpp: over the read limit\n");
      expect(r.stdout).toContain("    unavailable: third_party/: not in the snapshot\n");
      const files = readdirSync(out).filter((f) => f.endsWith(".json"));
      const result = JSON.parse(readFileSync(join(out, files[0] as string), "utf8")) as EvalResult;
      expect(result.set).toBe("v1");
      // The case has no project rules, so the app adds the spec 1.3 line to notChecked.
      expect(result.runs[0]).toMatchObject({
        status: "completed",
        coverage: { ...coverage, notChecked: [...coverage.notChecked, "Project rules: no instructions loaded."] },
      });
    },
    SLOW,
  );

  test(
    "a stored root CLAUDE.md reaches the run as a project instruction of the target branch",
    async () => {
      const [c] = loadCases("ts-settings-api");
      if (!c) throw new Error("The case ts-settings-api is missing.");
      const rules = readFileSync(join(c.dir, "base", `CLAUDE.md${FIXTURE_SUFFIX}`), "utf8");
      const dir = temp("rules");
      const record = join(dir, "calls.jsonl");
      const scenario = join(dir, "scenario.json");
      const empty = {
        summary: "No findings.",
        risks: [],
        questions: [],
        coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
        findings: [],
      };
      writeFileSync(
        scenario,
        JSON.stringify({
          record,
          auth: { loggedIn: true, authMethod: "claude.ai", projectsDirectory: join(dir, "projects") },
          fixture: claudeStream(dir, "eval", "claude-synthetic/review-agent-tree.jsonl", empty),
          delayMs: 1,
        }),
      );
      const r = await bun([RUN, "--cases", c.id, "--out", join(dir, "out"), "--runner", process.execPath, FAKE, scenario]);
      expect(r.code).toBe(0);
      const stdin = readRecords<{ argv: string[]; stdin: string }>(record).find((x) => x.argv.includes("-p"))?.stdin ?? "";
      expect(stdin).toContain("## From the target branch: CLAUDE.md");
      for (const l of rules.split("\n").filter(Boolean)) expect(stdin).toContain(l);
    },
    SLOW,
  );

  test(
    "--model and --effort reach the CLI, the result file records them with the --variants prompt version, and compare warns on a mismatch",
    async () => {
      const [c] = loadCases("ts-cache-race");
      if (!c) throw new Error("The case ts-cache-race is missing.");
      const dir = temp("flags");
      const record = join(dir, "calls.jsonl");
      const scenario = join(dir, "scenario.json");
      const empty = {
        summary: "No findings.",
        risks: [],
        questions: [],
        coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
        findings: [],
      };
      writeFileSync(
        scenario,
        JSON.stringify({
          record,
          auth: { loggedIn: true, authMethod: "claude.ai", projectsDirectory: join(dir, "projects") },
          fixture: claudeStream(dir, "eval", "claude-synthetic/review-agent-tree.jsonl", empty),
          delayMs: 1,
        }),
      );
      const out = join(dir, "out");
      const args = [
        "--cases",
        c.id,
        "--model",
        "haiku",
        "--effort",
        "low",
        "--verifier",
        "off",
        "--variants",
        "spec-focus,lists2",
        "--out",
        out,
      ];
      const r = await bun([RUN, ...args, "--runner", process.execPath, FAKE, scenario]);
      expect(r.stderr).toBe("");
      expect(r.code).toBe(0);
      const version = `${REVIEW_PROMPT_VERSION}+lists2+spec-focus`;
      expect(r.stdout).toContain(
        `with variants spec-focus, lists2, model haiku, effort low, reviewer mode auto, verifier off, verifier effort medium, prompt version ${version}`,
      );
      expect(r.stdout).not.toContain(DEFAULT_MODEL_WARNING);
      const argv = readRecords<{ argv: string[] }>(record).find((x) => x.argv.includes("-p"))?.argv ?? [];
      expect(argv[argv.indexOf("--model") + 1]).toBe("haiku");
      expect(argv[argv.indexOf("--effort") + 1]).toBe("low");

      const files = readdirSync(out).filter((f) => f.endsWith(".json"));
      const a = JSON.parse(readFileSync(join(out, files[0] as string), "utf8")) as EvalResult;
      expect(a.requested).toEqual({
        model: "haiku",
        effort: "low",
        verifier: "off",
        verifierEffort: "medium",
        reviewerMode: "auto",
        recheck: true,
      });
      expect(a.profile).toMatchObject({ model: "haiku", effort: "low", verifier: { mode: "off" }, variants: ["lists2", "spec-focus"] });
      expect(a.promptVersion).toBe(version);
      const [run] = a.runs;
      expect(run).toMatchObject({ status: "completed", effort: "low" });
      expect(run?.models?.length).toBeGreaterThan(0);
      expect(run?.models).toContain(run?.model as string);

      expect(compareText(a, a)).not.toContain("used different");
      // An old result file whose profile names removed variants still reads, scores, and compares.
      const oldFile = join(dir, "old.json");
      const oldProfile = { ...a.profile, variants: ["broad", "verify2", "security2", "security2-verify", "refute-issue"] };
      writeFileSync(oldFile, JSON.stringify({ ...a, promptVersion: `${REVIEW_PROMPT_VERSION}+broad+verify2`, profile: oldProfile }));
      const old = readResult(oldFile);
      expect(old.profile.variants).toEqual(oldProfile.variants);
      expect(score(old)).toEqual(score(a));
      expect(compareText(old, a)).toContain(`${REVIEW_PROMPT_VERSION}+broad+verify2`);
      const b: EvalResult = {
        ...a,
        requested: { model: "opus", effort: "low" },
        runs: a.runs.map((x) => ({ ...x, model: "claude-opus-5-5", models: ["claude-opus-5-5"] })),
      };
      const text = compareText(a, b);
      expect(text).toContain("A and B used different models.");
      expect(text).not.toContain("used different efforts");
      expect(compareText(a, { ...a, requested: { model: "haiku", effort: "high" } })).toContain("A and B used different efforts.");
      expect(compareText(a, { ...a, requested: { model: "haiku", effort: "low", verifier: "on" } })).toContain(
        "A and B used different verify modes: off and on. The numbers do not compare.",
      );
      expect(text).toContain("reviewer mode auto, verifier off, verifier effort medium, fake CLI");
      expect(compareText(a, { ...a, requested: { model: "haiku", effort: "low" } })).toContain(
        "reviewer mode not recorded, verifier off, verifier effort not recorded, fake CLI",
      );
    },
    SLOW,
  );

  test(
    "a run records its calls, --replay-find runs only the verify calls, and a missing recording gives an error run with no live finder",
    async () => {
      const dir = temp("replay");
      const [task] = loadCases("probe-task-csv-quoting", SETS.probe);
      const bug = task?.bugs[0];
      if (!task || !bug) throw new Error("The case probe-task-csv-quoting or its bug is missing.");
      const repo = await buildRepo(task, temp("repo"));
      const text = (await repo.show(repo.head, bug.path)).split("\n");
      const finding = {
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
      const scenario = (name: string, findings: unknown[], risks: string[], extra: Record<string, unknown>) => {
        const file = join(dir, `${name}.json`);
        const structured = {
          summary: "Fake review.",
          risks,
          questions: [],
          coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
          findings,
        };
        writeFileSync(
          file,
          JSON.stringify({
            record: join(dir, `${name}-calls.jsonl`),
            auth: { loggedIn: true, authMethod: "claude.ai", projectsDirectory: join(dir, "projects") },
            fixture: claudeStream(dir, name, "claude-synthetic/review-agent-tree.jsonl", structured),
            delayMs: 1,
            ...extra,
          }),
        );
        return file;
      };
      // The --json-schema kind and the --effort value of each model call of a scenario.
      const calls = (name: string) =>
        readRecords<{ argv: string[] }>(join(dir, `${name}-calls.jsonl`))
          .filter((x) => x.argv.includes("-p"))
          .map((x) => [
            schemaKind(JSON.parse(x.argv[x.argv.indexOf("--json-schema") + 1] ?? "{}").properties ?? {}),
            x.argv[x.argv.indexOf("--effort") + 1],
          ]);
      const run = async (name: string, findings: unknown[], args: string[], risks: string[] = [], extra: Record<string, unknown> = {}) => {
        const out = join(dir, `out-${name}`);
        const r = await bun([
          RUN,
          "--set",
          "probe",
          ...args,
          "--out",
          out,
          "--runner",
          process.execPath,
          FAKE,
          scenario(name, findings, risks, extra),
        ]);
        // A refused run makes no out folder.
        const names = r.code === 0 ? readdirSync(out, { withFileTypes: true }) : [];
        const file = join(out, names.find((f) => f.isFile() && f.name.endsWith(".json"))?.name ?? "none");
        return { ...r, file };
      };
      const ids = `probe-clean-axis-ticks,${task.id}`;
      // risk-check.md WP-RC3: since prompt 2.9, each run checks its finder risks. A run with only a risk starts the verify phase.
      const RISK = "A secret risk text of the fake CLI.";
      const rec = await run("record", [finding], ["--cases", ids], [RISK]);
      expect(rec.stderr).toBe("");
      expect(rec.code).toBe(0);
      const a = readResult(rec.file);
      // review-quality-2026.md E5: the slices read the case fields from the result file.
      expect(a.cases.find((c) => c.id === "probe-clean-axis-ticks")).toMatchObject({ clean: true });
      expect(a.cases.find((c) => c.id === task.id)?.task).toBe(task.task as string);
      // The clean case has no file of the finding, so its verify call checks only the risk.
      expect(readdirSync(callsDir(rec.file)).sort()).toEqual([
        "probe-clean-axis-ticks-1-1.json",
        "probe-clean-axis-ticks-1-2.json",
        `${task.id}-1-1.json`,
        `${task.id}-1-2.json`,
      ]);
      expect(calls("record").sort()).toEqual([
        ["review", "medium"],
        ["review", "medium"],
        ["verify", "medium"],
        ["verify", "medium"],
      ]);
      const found = (r: EvalResult) => r.runs.find((x) => x.case === task.id)?.items.map((i) => [i.path, i.line, i.verdict]);
      expect(found(a)).toEqual([[bug.path, bug.lines[0], "confirmed"]]);
      // The echo check gives no risk verdict, so each risk stays open.
      const open = { listed: 1, found: 0, asked: 0, cleared: 0, covered: 0, open: 1 };
      expect(a.runs.map((x) => x.finderRisks)).toEqual([open, open]);

      // A live finder of this scenario finds nothing, so the found item comes from the recording.
      const replay = await run(
        "replay",
        [],
        ["--cases", ids, "--replay-find", rec.file, "--verifier-effort", "high", "--verifier-model", "sonnet"],
      );
      expect(replay.stderr).toBe("");
      expect(replay.code).toBe(0);
      expect(replay.stdout).toContain(`Replay: the finder and salvage calls come from ${basename(rec.file)}.`);
      const b = readResult(replay.file);
      expect(b.requested).toMatchObject({
        replayOf: basename(rec.file),
        verifierEffort: "high",
        verifierModel: "sonnet",
        reviewerMode: "auto",
      });
      expect(replay.stdout).toContain(", verifier model sonnet, ");
      // review-quality-2026.md item 6b: the picked model reaches each verify call. The recording ran the main model.
      const models = (name: string) =>
        readRecords<{ argv: string[] }>(join(dir, `${name}-calls.jsonl`))
          .filter((x) => x.argv.includes("-p"))
          .map((x) => (x.argv.includes("--model") ? x.argv[x.argv.indexOf("--model") + 1] : null));
      expect(models("replay")).toEqual(["sonnet", "sonnet"]);
      expect(models("record")).not.toContain("sonnet");
      expect(compareText(a, b)).toContain(", verifier effort high, verifier model sonnet, finder replayed from ");
      expect(compareText(a, a)).not.toContain("verifier model");
      expect(found(b)).toEqual(found(a));
      expect(calls("replay")).toEqual([
        ["verify", "high"],
        ["verify", "high"],
      ]);
      // The replay records its calls too, so a later replay can use it.
      expect(readdirSync(callsDir(replay.file)).sort()).toEqual(readdirSync(callsDir(rec.file)).sort());
      expect(b.runs.map((x) => x.finderRisks)).toEqual([open, open]);
      // risk-check.md section 7: the result file holds the counts, never the risk text.
      expect(readFileSync(replay.file, "utf8")).not.toContain(RISK);
      expect(replay.stdout).toContain("Finder risks, all runs: 2 listed, 0 found, 0 asked, 0 cleared, 0 same as a finding, 2 open.");
      expect(replay.stdout).toContain("Question items per case run, per repeat (all question items): 1: 0/2 = 0.00. Spread: 0.00.");
      expect(b.runs.map((x) => x.obligations)).toEqual([undefined, undefined]);

      // obligations.md section 8: the obligation check changes only the verify prompts, so a replay can switch it on. Its verify call
      // has its own schema, and the replay must still run it live.
      const MUST = "A secret obligation text of the fake CLI.";
      const obligation = (status: string) => ({
        source: "surface",
        must: MUST,
        consumer: "A reader of docs/guide.md.",
        cite: { path: "docs/guide.md", quote: "x" },
        status,
        evidence: "docs/guide.md:1",
        severity: "minor",
        duplicateOf: null,
        finding: null,
      });
      const verify = {
        verdicts: [],
        coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
        obligations: [obligation("met"), obligation("unsure")],
      };
      const obliged = await run(
        "obliged",
        [],
        ["--cases", "probe-clean-axis-ticks", "--replay-find", rec.file, "--variants", "obligations"],
        [],
        { verify },
      );
      expect(obliged.stderr).toBe("");
      expect(obliged.code).toBe(0);
      const o = readResult(obliged.file);
      // O1 gives met, O8 gives open. The clean case has no candidate, so the check starts with zero blocks.
      expect(o.runs.map((x) => x.obligations)).toEqual([{ listed: 2, met: 1, deferred: 0, covered: 0, found: 0, open: 1 }]);
      expect(calls("obliged")).toEqual([["verify", "medium"]]);
      expect(readFileSync(obliged.file, "utf8")).not.toContain(MUST);
      expect(obliged.stdout).toContain("Obligations, all runs: 2 listed, 1 met, 0 deferred, 0 same as a finding, 0 found, 1 open.");

      // docs/plans/review-v2/advisor.md: the advisor of each CLI call. The off switch of claude.ts advisorEnv is in the env.
      const advisors = (name: string) =>
        readRecords<{ argv: string[]; env: Record<string, string>; agents: Record<string, unknown> | null }>(
          join(dir, `${name}-calls.jsonl`),
        )
          .filter((x) => x.argv.includes("-p"))
          .map(({ argv, env, agents }) => ({
            kind: schemaKind(JSON.parse(argv[argv.indexOf("--json-schema") + 1] ?? "{}").properties ?? {}),
            advisor: argv.includes("--advisor") ? argv[argv.indexOf("--advisor") + 1] : null,
            off: env.CLAUDE_CODE_DISABLE_ADVISOR_TOOL ?? null,
            helper: !!agents?.["rl-verifier"],
          }));
      const none = { advisor: null, off: "1" };
      expect(advisors("record")).toHaveLength(4);
      for (const x of advisors("record")) expect(x).toMatchObject({ advisor: "fable", off: null });
      const quiet = await run("no-check-advisor", [], ["--cases", ids, "--replay-find", rec.file, "--verifier-advisor", "off"]);
      expect(quiet.stderr).toBe("");
      expect(quiet.stdout).toContain("without an advisor in the check, model");
      expect(advisors("no-check-advisor").map((x) => x.kind)).toEqual(["verify", "verify"]);
      for (const x of advisors("no-check-advisor")) expect(x).toMatchObject(none);
      const q = readResult(quiet.file);
      expect(q.requested).toMatchObject({ verifierAdvisor: "off", replayOf: basename(rec.file) });
      expect(q.requested).not.toHaveProperty("advisor");
      expect(compareText(a, q)).toContain("A and B used different advisors: fable and fable (off in the check).");
      expect(compareText(a, b)).not.toContain("different advisors");

      // A finding and 13 risks are more than VERIFY_SPLIT, so the check gets its rl-verifier helpers. Its result does not fit the schema,
      // so a second check runs.
      const many = Array.from({ length: 13 }, (_, k) => `Risk ${k} of the fake CLI.`);
      const big = ["--cases", task.id];
      const split = await run("split", [finding], [...big, "--verifier-advisor", "off"], many, { verify: { verdicts: "none" } });
      expect(split.stderr).toBe("");
      const [find, check, ...later] = advisors("split");
      expect(find).toMatchObject({ kind: "review", advisor: "fable", off: null });
      expect(check).toEqual({ kind: "verify", helper: true, ...none });
      expect(later.length).toBeGreaterThan(0);
      for (const x of later) expect(x).toEqual({ kind: "verify", helper: false, ...none });
      const whole = await run("no-advisor", [finding], [...big, "--advisor", "off"], many, { verify: { verdicts: "none" } });
      expect(whole.stderr).toBe("");
      expect(advisors("no-advisor").map((x) => x.kind)).toEqual(advisors("split").map((x) => x.kind));
      for (const x of advisors("no-advisor")) expect(x).toMatchObject(none);
      const w = readResult(whole.file);
      expect([w.requested?.advisor, w.profile.advisor, w.requested?.verifierAdvisor]).toEqual(["off", null, undefined]);
      expect(compareText(a, w)).toContain("A and B used different advisors: fable and off.");

      // Another mode, set, repeat count, or finder prompt version is refused.
      const refusal = (args: string[], r: EvalResult = a) => {
        const o = parseOptions(["--set", "probe", "--replay-find", rec.file, ...args]);
        if ("error" in o) throw new Error(o.error);
        const p = evalProfile(o);
        if ("error" in p) throw new Error(p.error);
        return replayRefusal(r, o, p.profile);
      };
      expect(refusal([])).toBeNull();
      expect(refusal(["--verifier-effort", "max"])).toBeNull();
      expect(refusal(["--verifier-model", "haiku"])).toBeNull();
      expect(refusal(["--verifier-advisor", "off"])).toBeNull();
      expect(refusal(["--advisor", "off"])).toContain("this run changes the finder setup of the recording: advisor.");
      expect(refusal(["--rereview"])).toContain("the recording ran the other mode");
      // A PR note changes the finder prompt.
      expect(refusal(["--notes"])).toContain("the recording ran without --notes");
      expect(refusal([], { ...a, requested: { model: "default", effort: "default", ...a.requested, notes: true } })).toContain(
        "the recording ran with --notes",
      );
      expect(refusal(["--set", "hard"])).toContain("the recording ran set probe, but this run has set hard");
      expect(refusal(["--repeat", "2"])).toContain("the recording has 1 repeats, but this run asks for 2");
      expect(refusal([], { ...a, promptVersion: "2.0" })).toContain("the recording ran finder prompt version 2.0");
      expect(refusal(["--verifier", "off"])).toContain("changes the finder setup of the recording: verifier.");
      // obligations changes only the verify prompts. spec-focus changes the finder.
      expect(refusal(["--variants", "obligations"])).toBeNull();
      expect(refusal(["--variants", "spec-focus"])).toContain("the recording ran finder prompt version");
      // what-else.md: what-else adds a finder turn, so it cannot replay.
      expect(refusal(["--variants", "what-else"])).toContain("the recording ran finder prompt version");
      // An old recording with a removed verify-only variant replays. One with a removed finder variant is refused.
      const removed = (v: string) => ({ ...a, promptVersion: `${a.promptVersion}+${v}`, profile: { ...a.profile, variants: [v] } });
      for (const v of ["verify2", "refute-issue", "security2-verify"]) expect(refusal([], removed(v))).toBeNull();
      // Removed 2026-12-11 (experimental-switches.md ES1): second-look added a finder run.
      expect(refusal([], removed("second-look"))).toContain(`the recording ran finder prompt version ${a.promptVersion}+second-look`);
      // Removed 2026-12-11 (experimental-switches.md ES3): verify-scope changed only the verify prompts, so its recording replays.
      expect(refusal([], removed("verify-scope"))).toBeNull();
      expect(refusal(["--variants", "obligations"], removed("verify-scope"))).toBeNull();
      // Removed 2026-12-25 (experimental-switches.md section 10): verify-first changed only the first check. The others changed the finder.
      expect(refusal([], removed("verify-first"))).toBeNull();
      for (const v of ["architecture", "handoff", "line-history"])
        expect(refusal([], removed(v))).toContain(`the recording ran finder prompt version ${a.promptVersion}+${v}`);
      // thorough-review.md section 9: twice in the recording or in this run is refused, also when both have it.
      const twice = "a Thorough review (variant twice or twice-small) cannot replay";
      expect(refusal(["--variants", "twice"])).toContain(twice);
      expect(refusal([], removed("twice-small"))).toContain(twice);
      // show-unsure changes only the display after the check, so it replays.
      expect(refusal(["--variants", "show-unsure"])).toBeNull();
      const twiceRec = { ...a, promptVersion: `${a.promptVersion}+twice`, profile: { ...a.profile, variants: ["twice"] } };
      expect(refusal([], twiceRec)).toContain(twice);
      expect(refusal(["--variants", "twice"], twiceRec)).toContain(twice);
      expect(refusal([], removed("broad"))).toContain(`the recording ran finder prompt version ${a.promptVersion}+broad`);
      // Removed 2026-11-28: a recording with one of these variants gives a refusal, not a throw.
      for (const v of ["callers", "classes", "parts", "minor-fold", "codegraph"])
        expect(refusal([], removed(v))).toContain(`the recording ran finder prompt version ${a.promptVersion}+${v}`);

      // A flag that changes the finder exits 2 before any run.
      const flag = await run("flag", [], ["--cases", ids, "--replay-find", rec.file, "--effort", "low"]);
      expect(flag.code).toBe(2);
      expect(flag.stderr).toContain("Refused: --replay-find: this run changes the finder setup of the recording: effort.");
      expect(calls("flag")).toEqual([]);

      // A missing recording and a case that the recording has no run of give error runs. No finder runs live.
      rmSync(join(callsDir(rec.file), `${task.id}-1-1.json`));
      const gap = await run("gap", [finding], ["--cases", `${ids},probe-claim-single-thread`, "--replay-find", rec.file]);
      expect(gap.stderr).toBe("");
      expect(gap.code).toBe(0);
      const g = readResult(gap.file);
      const runOf = (r: EvalResult, id: string) => r.runs.find((x) => x.case === id);
      expect(runOf(g, task.id)).toMatchObject({ status: "error", error: `The recording has no finder call ${task.id}-1-1.json.` });
      expect(runOf(g, "probe-claim-single-thread")).toMatchObject({
        status: "error",
        error: "The recording has no run of this case at this head.",
      });
      expect(runOf(g, "probe-clean-axis-ticks")?.status).toBe(runOf(a, "probe-clean-axis-ticks")?.status);
      // Only the clean case runs its verify call live, for its recorded risk.
      expect(calls("gap")).toEqual([["verify", "medium"]]);
    },
    SLOW,
  );

  // test-pass.md WP-TP2. The case has more than 200 changed test lines. B1 is in a source file, and B2 is in a test file.
  test(
    "test-pass: --replay-find replays the finder, runs the test pass and the check live, and refuses or fails on a wrong recording",
    async () => {
      const dir = temp("test-pass");
      const [task] = loadCases("ts-session-split", SETS.hard);
      if (!task) throw new Error("The case ts-session-split is missing.");
      const repo = await buildRepo(task, temp("repo"));
      const finding = async (id: string) => {
        const b = task.bugs.find((x) => x.id === id);
        if (!b) throw new Error(`The bug ${id} is missing.`);
        const text = (await repo.show(repo.head, b.path)).split("\n");
        return {
          path: b.path,
          side: "new",
          line: b.lines[0],
          lineEnd: b.lines[1],
          anchorText: (text[b.lines[0] - 1] ?? "").trim(),
          severity: "major",
          category: "logic",
          body: `The bug ${id}.`,
          evidence: `${b.path}:${b.lines[0]}`,
          evidenceStatus: "code",
          confidence: "high",
          agent: null,
        };
      };
      const run = async (name: string, findings: unknown[], args: string[]) => {
        const scenario = join(dir, `${name}.json`);
        writeFileSync(
          scenario,
          JSON.stringify({
            record: join(dir, `${name}-calls.jsonl`),
            auth: { loggedIn: true, authMethod: "claude.ai", projectsDirectory: join(dir, "projects") },
            fixture: claudeStream(dir, name, "claude-synthetic/review-agent-tree.jsonl", {
              summary: "Fake review.",
              risks: [],
              questions: [],
              coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
              findings,
            }),
            delayMs: 1,
          }),
        );
        const out = join(dir, `out-${name}`);
        const r = await bun([
          RUN,
          "--set",
          "hard",
          "--cases",
          task.id,
          ...args,
          "--out",
          out,
          "--runner",
          process.execPath,
          FAKE,
          scenario,
        ]);
        const file = join(out, (existsSync(out) ? readdirSync(out) : []).find((f) => f.endsWith(".json")) ?? "none");
        const live = existsSync(join(dir, `${name}-calls.jsonl`))
          ? readRecords<{ argv: string[] }>(join(dir, `${name}-calls.jsonl`))
              .filter((x) => x.argv.includes("-p"))
              .map((x) => callKind({ schema: JSON.parse(x.argv[x.argv.indexOf("--json-schema") + 1] ?? "{}") }))
          : [];
        return { ...r, file, live };
      };
      const kinds = (file: string) =>
        [1, 2, 3].flatMap((k) => {
          const at = join(callsDir(file), `${task.id}-1-${k}.json`);
          return existsSync(at) ? [JSON.parse(readFileSync(at, "utf8")).kind as string] : [];
        });
      const rec = await run("record", [await finding("B1")], []);
      expect(rec.stderr).toBe("");
      expect(rec.live).toEqual(["find", "verify"]);
      const a = readResult(rec.file);
      expect(a.runs[0]).not.toHaveProperty("testPass");

      const args = ["--replay-find", rec.file, "--variants", "test-pass"];
      const replay = await run("replay", [await finding("B2")], args);
      expect(replay.stderr).toBe("");
      expect(replay.code).toBe(0);
      expect(replay.live).toEqual(["tests", "verify"]);
      expect(kinds(replay.file)).toEqual(["find", "tests", "verify"]);
      const b = readResult(replay.file);
      expect(b.runs[0]?.status).toBe("completed");
      expect(b.runs[0]?.testPass).toEqual({ lines: 476, min: 200, found: 1, costUsd: expect.any(Number) });
      const [b1, b2] = ["B1", "B2"].map((id) => task.bugs.find((x) => x.id === id)?.path);
      expect(b.runs[0]?.items.map((i) => [i.path, i.pass]).sort()).toEqual(
        [
          [b1, 1],
          [b2, 2],
        ].sort(),
      );
      // The recorded finder cost is on both sides, so only the test pass and the check change the run cost.
      const find = (r: EvalResult) => r.runs[0]?.phases?.find((p) => p.name === "find")?.usage?.costUsd ?? 0;
      expect(find(b)).toBeCloseTo(find(a) + (b.runs[0]?.testPass?.costUsd ?? Number.NaN), 9);
      const e = estimate({ r: a }, { r: b }, storedClass(a, b));
      expect(e.cls).toBe("addon");
      expect(e.addOn?.credited).toEqual([1]);
      expect(e.warnings).toEqual([]);

      // A recording that holds the test pass gives its finder to a replay with and without the variant.
      const again = await run("again", [], ["--replay-find", replay.file]);
      expect(again.live).toEqual(["verify"]);
      expect(readResult(again.file).runs[0]?.items.map((i) => i.path)).toEqual([b1 as string]);

      // The control of the plan: a replay that also changes the finder prompt is refused before any call.
      const other = await run("other", [], ["--replay-find", rec.file, "--variants", "test-pass,spec-focus"]);
      expect(other.code).toBe(2);
      expect(other.stderr).toContain("the recording ran finder prompt version");
      expect(other.live).toEqual([]);

      // A recorded finder call at the number of the test pass: the replay skipped it. The run is an error run without items.
      const at = join(callsDir(rec.file), `${task.id}-1-2.json`);
      writeFileSync(at, JSON.stringify({ ...JSON.parse(readFileSync(at, "utf8")), kind: "find" }));
      const moved = readResult((await run("moved", [await finding("B2")], args)).file);
      expect(moved.runs[0]).toMatchObject({
        status: "error",
        error: `The recording has a finder call ${task.id}-1-2.json that the replay did not use.`,
        items: [],
      });
      expect(() => estimate({ r: a }, { r: moved }, "addon")).not.toThrow();
      expect(estimate({ r: a }, { r: moved }, "addon")).toMatchObject({ ids: [], dropped: 1, d: null });
    },
    SLOW * 2,
  );

  test("test-pass: the recorder replays the salvage before the test pass, and a skipped salvage sets the error of the run", async () => {
    const [from, to] = [temp("from"), temp("to")];
    const outcome = (text: string) => ({ text, events: [] }) as unknown as RunOutcome;
    ["find", "find", "verify"].forEach((kind, i) => {
      writeFileSync(join(from, `c-1-${i + 1}.json`), JSON.stringify({ kind, outcome: outcome(`recorded ${i + 1}`) }));
    });
    const specs = { find: { schema: reviewJsonSchema() }, tests: { schema: testPassJsonSchema() }, verify: { schema: verifyJsonSchema() } };
    const play = async (order: (keyof typeof specs)[], replay = true) => {
      const live: unknown[] = [];
      const missing: { error: string | null } = { error: null };
      const stub = {
        run: async (spec: object) => {
          live.push(spec);
          return outcome("live");
        },
      } as unknown as Runner;
      const ctx = { calls: to, replay: replay ? { dir: from, heads: new Map() } : null, verifierAdvisor: null };
      const r = recorder({ id: "c" }, 1, ctx, missing)(stub);
      const got: string[] = [];
      for (const k of order)
        got.push(
          await r.run(specs[k] as unknown as Parameters<Runner["run"]>[0]).then(
            (o) => o.text ?? "",
            () => "thrown",
          ),
        );
      return { got, live: live.length, error: missing.error };
    };
    expect(await play(["find", "find", "tests", "verify"])).toEqual({
      got: ["recorded 1", "recorded 2", "live", "live"],
      live: 2,
      error: null,
    });
    expect(await play(["find", "tests"])).toEqual({
      got: ["recorded 1", "thrown"],
      live: 0,
      error: "The recording has a finder call c-1-2.json that the replay did not use.",
    });
    // A finder call after the test pass has a moved number, so it has no recording.
    expect((await play(["find", "find", "tests", "find"])).error).toBe("The recording has no finder call c-1-4.json.");
    // Without a replay, no recording is read.
    expect(await play(["find", "tests"], false)).toEqual({ got: ["live", "live"], live: 2, error: null });
  });

  test(
    "a result item names the agent of its verdict in checkBy",
    async () => {
      const dir = temp("check-by");
      const [task] = loadCases("probe-task-csv-quoting", SETS.probe);
      const bug = task?.bugs[0];
      if (!task || !bug) throw new Error("The case probe-task-csv-quoting or its bug is missing.");
      const repo = await buildRepo(task, temp("repo"));
      const text = (await repo.show(repo.head, bug.path)).split("\n");
      const finding = {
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
      const coverage = { read: [], skipped: [], unavailable: [], notChecked: [] };
      // One eval run of the case. kinds: the --json-schema kind of each model call. run: its run in the result file.
      const run = async (name: string, findings: unknown[], args: string[], extra: Record<string, unknown> = {}) => {
        const record = join(dir, `${name}-calls.jsonl`);
        const scenario = join(dir, `${name}.json`);
        const structured = { summary: "Fake review.", risks: [], questions: [], coverage, findings };
        writeFileSync(
          scenario,
          JSON.stringify({
            record,
            auth: { loggedIn: true, authMethod: "claude.ai", projectsDirectory: join(dir, "projects") },
            fixture: claudeStream(dir, name, "claude-synthetic/review-agent-tree.jsonl", structured),
            delayMs: 1,
            ...extra,
          }),
        );
        const out = join(dir, `out-${name}`);
        const r = await bun([
          RUN,
          "--set",
          "probe",
          "--cases",
          task.id,
          ...args,
          "--out",
          out,
          "--runner",
          process.execPath,
          FAKE,
          scenario,
        ]);
        expect(r.stderr).toBe("");
        expect(r.code).toBe(0);
        const file = join(
          out,
          readdirSync(out, { withFileTypes: true }).find((f) => f.isFile() && f.name.endsWith(".json"))?.name ?? "none",
        );
        const kinds = readRecords<{ argv: string[] }>(record)
          .filter((x) => x.argv.includes("-p"))
          .map((x) => schemaKind(JSON.parse(x.argv[x.argv.indexOf("--json-schema") + 1] ?? "{}").properties ?? {}));
        return { file, kinds, run: readResult(file).runs[0] };
      };
      const rec = await run("record", [finding], []);
      expect(rec.kinds).toEqual(["review", "verify"]);
      expect(rec.run?.items.map((i) => [i.verdict, i.checkBy])).toEqual([["confirmed", "rl-verify"]]);
    },
    SLOW,
  );
});

type Call = { argv: string[]; stdin: string; context: Record<string, string>; agents: unknown; mcp: Record<string, { args?: string[] }> };
const sha = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");
// A fake eval run of probe cases. Without findings, one finder call per case and no verify call. Each call answers with findings.
async function fakeEval(ids: string, variants: string[] = [], findings: unknown[] = [], more: object = {}) {
  const dir = temp("probe");
  const record = join(dir, "calls.jsonl");
  const scenario = join(dir, "scenario.json");
  const structured = {
    summary: "Fake review.",
    risks: [],
    questions: [],
    coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
    findings,
    ...more,
  };
  writeFileSync(
    scenario,
    JSON.stringify({
      record,
      auth: { loggedIn: true, authMethod: "claude.ai", projectsDirectory: join(dir, "projects") },
      fixture: claudeStream(dir, "eval", "claude-synthetic/review-agent-tree.jsonl", structured),
      delayMs: 1,
    }),
  );
  const r = await bun([
    RUN,
    "--set",
    "probe",
    "--cases",
    ids,
    ...variants,
    "--out",
    join(dir, "out"),
    "--runner",
    process.execPath,
    FAKE,
    scenario,
  ]);
  expect(r.stderr).toBe("");
  expect(r.code).toBe(0);
  const out = join(dir, "out");
  const file = readdirSync(out).find((f) => f.endsWith(".json")) as string;
  return {
    calls: readRecords<Call>(record).filter((x) => x.argv?.includes("-p")),
    result: JSON.parse(readFileSync(join(out, file), "utf8")) as EvalResult,
  };
}
const fakeRun = async (ids: string, variants: string[] = []) => (await fakeEval(ids, variants)).calls;
const prompt = (c: Call) => JSON.stringify(c.agents) + c.stdin;

// docs/plans/review-v2/stacked-prs.md WP-SK3: the probe cases of the variant "stack". The pins come from the harness before WP-SK3.
describe("stacked probe cases with the fake CLI (WP-SK3)", () => {
  console.log(`Code under test: ${Bun.resolveSync("../../scripts/eval/run.ts", import.meta.dir)}`);
  const parentBase = (c: Call) => c.mcp["rl-git"]?.args?.find((a) => a.startsWith("--parent-base="));

  test(
    "a case without stack or submodule keeps its repository, prompt, and context files, also with the variant stack or submodules",
    async () => {
      const [c] = loadCases("probe-obl-criterion-deferred", SETS.probe);
      if (!c) throw new Error("The case probe-obl-criterion-deferred is missing.");
      // Naming 1: the label and re-score tools build the commits of a result with the old names.
      const repo = await buildRepo(c, temp("repo"), 1);
      expect([repo.base, repo.head]).toEqual(["3dea3d52b9ae35f29d3eb47dc9efe6dfda0f25e3", "bb323f6520d9a4ba0e13e9ccb0cdad8a032af7c4"]);
      const ref = (name: string) => git(["--git-dir", repo.url, "rev-parse", "--verify", "-q", name], { env: repo.env }).catch(() => "");
      expect(await ref("refs/heads/parent")).toBe("");
      const [plain] = await fakeRun(c.id);
      const [variant] = await fakeRun(c.id, ["--variants", "stack"]);
      // submodule-prs.md AC-SM2: without a moved gitlink, the variant "submodules" changes no byte.
      const [sub] = await fakeRun(c.id, ["--variants", "submodules"]);
      // A probe case has no note.md, so --notes changes no byte.
      const [notes] = await fakeRun(c.id, ["--notes"]);
      const pins = {
        stdin: "d6a4ba69babe4a7ec079298fcd1ac62c1006b8dca0ac3e657ae0f05f73e08956",
        prContext: "1176489b713b9c8edb1873a0428960ff4d9de17a543379c437206605c25236ff",
        pr: "c1ff1987e95a10ee4309506a2bbd27ab39c470f78080166b2c1f611b84e9a838",
        // A prompt change of catalog.ts changes this pin.
        agents: "26d79267f825fb89532da6ad8ec4e9904c58973676171b4efe9b7490949f20a0",
      };
      // --naming 1 gives the bytes of the harness before the neutral names.
      const oldPins = {
        ...pins,
        stdin: "8146d0b96eed6e046b8708d996584e1c5e80b5a1471185849442b93a9a842d56",
        prContext: "c2a6d3d041135f89ac1b4127f72cea904a9cd796f5d4cecd7d2e178a070a119a",
        pr: "bb514415e70b2ac1c35a280b5af825236a885ac1a438060cb2d9499d637a8110",
      };
      const [old] = await fakeRun(c.id, ["--naming", "1"]);
      for (const [x, want] of [...[plain, variant, sub, notes].map((y) => [y, pins] as const), [old, oldPins] as const]) {
        if (!x) throw new Error("No finder call.");
        // task.md holds the fetch time, so it is left out.
        expect({
          stdin: sha(x.stdin),
          prContext: sha(x.context["pr-context.md"] ?? ""),
          pr: sha(x.context["pr.md"] ?? ""),
          agents: sha(JSON.stringify(x.agents)),
        }).toEqual(want);
        expect(prompt(x)).not.toContain("stacked");
        expect(parentBase(x)).toBeUndefined();
        expect(Object.keys(x.context)).not.toContain("submodules.md");
      }
    },
    SLOW,
  );

  test(
    "a stack case builds the parent branch, and the variant gives the section, the prompt lines, and PARENT_BASE",
    async () => {
      const [c] = loadCases("probe-stack-relies", SETS.probe);
      if (!c) throw new Error("The case probe-stack-relies is missing.");
      const repo = await buildRepo(c, temp("repo"));
      const ref = (name: string) => git(["--git-dir", repo.url, "rev-parse", name], { env: repo.env }).then((s) => s.trim());
      const main = await ref("refs/heads/main");
      // base is the parent head, the child of main. The head is the child of the parent head.
      expect(await ref("refs/heads/parent")).toBe(repo.base);
      expect(await ref(`${repo.base}^`)).toBe(main);
      expect(await ref(`${repo.head}^`)).toBe(repo.base);
      expect(await repo.show(repo.base, "src/config/quota.ts")).toContain("export function parseQuota");
      expect(await repo.show(main, "src/api/limits.ts")).toContain("return DEFAULT_QUOTA;");

      const [stacked] = await fakeRun(c.id, ["--variants", "stack"]);
      const file = stacked?.context["pr-context.md"] ?? "";
      expect(file).toContain(`- Source: feature/change at ${repo.head.slice(0, 7)}. Target: parent at ${repo.base.slice(0, 7)}.`);
      expect(file).toContain(
        [
          "## Stacked pull requests",
          "",
          '### Parent #2 "Add parseQuota for quota settings" by Author, open',
          `- Source: parent at ${repo.base.slice(0, 7)}. Target: main.`,
          "- Changed paths (1): src/config/quota.ts.",
        ].join("\n"),
      );
      expect(file).not.toContain("### Child");
      expect(prompt(stacked as Call)).toContain("This pull request is stacked.");
      expect(prompt(stacked as Call)).toContain("git_diff from PARENT_BASE to TARGET shows the change of the parent pull request.");
      expect(parentBase(stacked as Call)).toBe(`--parent-base=${main}`);

      // The control: the same repository with no stack facts.
      const [plain] = await fakeRun(c.id);
      expect(plain?.context["pr-context.md"]).not.toContain("## Stacked pull requests");
      expect(prompt(plain as Call)).not.toContain("stacked");
      expect(parentBase(plain as Call)).toBeUndefined();
    },
    SLOW,
  );

  test(
    "the parent of probe-stack-meaning flips the order of customerOrders, and only the variant gives the parent facts",
    async () => {
      const [c] = loadCases("probe-stack-meaning", SETS.probe);
      if (!c) throw new Error("The case probe-stack-meaning is missing.");
      const repo = await buildRepo(c, temp("repo"));
      const ref = (name: string) => git(["--git-dir", repo.url, "rev-parse", name], { env: repo.env }).then((s) => s.trim());
      const main = await ref("refs/heads/main");
      expect(await ref("refs/heads/parent")).toBe(repo.base);
      expect(await ref(`${repo.head}^`)).toBe(repo.base);
      expect(await repo.show(main, "src/orders/store.ts")).toContain('ORDER BY created_at"');
      expect(await repo.show(repo.base, "src/db/queries.ts")).toContain("ORDER BY created_at DESC");
      // The comment keeps the old meaning, so the head alone looks right.
      expect(await repo.show(repo.head, "src/orders/store.ts")).toContain("// The orders of a customer, oldest first.");
      const changed = await git(["--git-dir", repo.url, "diff", "--name-only", repo.base, repo.head], { env: repo.env });
      expect(changed.trim()).toBe("src/billing/loyalty.ts");

      const [stacked] = await fakeRun(c.id, ["--variants", "stack"]);
      expect(stacked?.context["pr-context.md"]).toContain(
        [
          '### Parent #2 "Move the order SQL into src/db/queries.ts" by Author, open',
          `- Source: parent at ${repo.base.slice(0, 7)}. Target: main.`,
          "- Changed paths (3): src/account/page.ts, src/db/queries.ts, src/orders/store.ts.",
        ].join("\n"),
      );
      expect(parentBase(stacked as Call)).toBe(`--parent-base=${main}`);
      const [plain] = await fakeRun(c.id);
      expect(plain?.context["pr-context.md"]).not.toContain("## Stacked pull requests");
      expect(parentBase(plain as Call)).toBeUndefined();
    },
    SLOW,
  );

  test(
    "the case title reaches no input of a stack run, and a task case without taskSummary keeps its task.md bytes",
    async () => {
      const stackIds = ["probe-stack-child-fills", "probe-stack-meaning", "probe-stack-relies", "probe-stack-unreached"];
      const all = loadCases([...stackIds, "probe-obl-criterion-deferred"].join(","), SETS.probe);
      const fetched = (s: string) => s.replace(/^- Fetched: .*$/m, "- Fetched: (time)");
      for (const variants of [[], ["--variants", "stack"]]) {
        const calls = await fakeRun(all.map((c) => c.id).join(","), variants);
        expect(calls).toHaveLength(5);
        for (const [i, c] of all.entries()) {
          const x = calls[i] as Call;
          // Each call holds the stdin, every context file, the agents, and the MCP arguments.
          if (stackIds.includes(c.id)) expect({ id: c.id, leak: JSON.stringify(x).includes(c.title) }).toEqual({ id: c.id, leak: false });
          const task = x.context["task.md"];
          if (c.id === "probe-stack-child-fills") expect(task).toContain("## Task APP-1: Add a rate limit to the public API\n");
          // The pin comes from the harness before taskSummary, with the task key of naming 1.
          if (c.id === "probe-obl-criterion-deferred")
            expect(sha(fetched(task ?? "").replaceAll("APP-1", "EVAL-1"))).toBe(
              "afa70b1c70f1bf6dc8114192ffc11f506a048d434279c315bd749e1b40a1cb04",
            );
        }
      }
    },
    SLOW,
  );

  test(
    "expectMention: a question that names the child sets mentioned, and a run without one clears it",
    async () => {
      const q = (text: string) => ({ questions: [{ text, why: "The task asks for the header." }] });
      const hit = await fakeEval(
        "probe-stack-child-fills",
        ["--variants", "stack"],
        [],
        q("Does the child PR #3 add the Retry-After header?"),
      );
      expect(hit.result.runs.map((r) => r.mentioned)).toEqual([true]);
      const miss = await fakeEval("probe-stack-child-fills", [], [], q("Where is the Retry-After header?"));
      expect(miss.result.runs.map((r) => r.mentioned)).toEqual([false]);
      // A case without expectMention has no flag.
      const none = await fakeEval("probe-stack-relies");
      expect(none.result.runs.map((r) => "mentioned" in r)).toEqual([false]);
    },
    SLOW,
  );

  test(
    "a fake run of the 3 stack cases shows the section in each, and a child with no parent gives no PARENT_BASE",
    async () => {
      const ids = ["probe-stack-child-fills", "probe-stack-relies", "probe-stack-unreached"];
      const calls = await fakeRun(ids.join(","), ["--variants", "stack"]);
      expect(calls).toHaveLength(3);
      const files = calls.map((x) => x.context["pr-context.md"] ?? "");
      for (const f of files) expect(f).toContain("## Stacked pull requests");
      const [fills, relies, unreached] = calls;
      expect(files[0]).toContain('### Child #3 "Add the Retry-After header" by Author, open');
      expect(files[0]).toContain("- Source: feature/change-child-1. Target: feature/change, the source branch of this pull request.");
      expect(files[0]).toContain("- Changed paths (2): src/api/limit.ts, src/api/server.ts.");
      expect(files[0]).not.toContain("### Parent");
      expect(files[0]).toContain("Target: main at");
      expect(prompt(fills as Call)).toContain("A child pull request builds on this change.");
      expect(parentBase(fills as Call)).toBeUndefined();
      expect(files[2]).toContain('### Parent #2 "Add backoffMs for retry waits"');
      for (const x of [relies, unreached]) expect(parentBase(x as Call)).toMatch(/^--parent-base=[0-9a-f]{40}$/);
    },
    SLOW,
  );
});

// docs/plans/review-v2/submodule-prs.md WP-SM3: the probe cases of the variant "submodules".
describe("submodule probe cases with the fake CLI (WP-SM3)", () => {
  console.log(`Code under test: ${Bun.resolveSync("../../scripts/eval/run.ts", import.meta.dir)}`);
  const IDS = ["probe-sub-caller", "probe-sub-signature", "probe-sub-unreached"];
  const load = (id: string) => {
    const [c] = loadCases(id, SETS.probe);
    if (!c?.submodule) throw new Error(`The submodule case ${id} is missing.`);
    return { ...c, submodule: c.submodule };
  };

  test(
    "a submodule case builds the submodule repository, and the main head moves the gitlink",
    async () => {
      const c = load("probe-sub-signature");
      const repo = await buildRepo(c, temp("repo"));
      if (!repo.sub) throw new Error("No submodule repository.");
      const sub = repo.sub;
      const g = (dir: string, args: string[]) => git(["--git-dir", dir, ...args], { env: repo.env }).then((s) => s.trim());
      expect(await g(sub.url, ["rev-parse", "refs/heads/main"])).toBe(sub.head);
      expect(await g(sub.url, ["rev-parse", `${sub.head}^`])).toBe(sub.base);
      expect(await g(sub.url, ["log", "-1", "--format=%s", sub.head])).toBe(c.submodule.title);
      expect(await g(sub.url, ["show", `${sub.base}:src/clamp.ts`])).toContain("clamp(value: number, min: number, max: number)");
      expect(await g(sub.url, ["show", `${sub.head}:src/clamp.ts`])).toContain("clamp(min: number, max: number, value: number)");
      expect(await repo.show(repo.base, ".gitmodules")).toBe(
        '[submodule "vendor/mathlib"]\n\tpath = vendor/mathlib\n\turl = ../mathlib.git\n',
      );
      // ls-tree: "<mode> <type> <object>\t<path>".
      const link = (commit: string) => g(repo.url, ["ls-tree", commit, "vendor/mathlib"]);
      expect(await link(repo.base)).toBe(`160000 commit ${sub.base}\tvendor/mathlib`);
      expect(await link(repo.head)).toBe(`160000 commit ${sub.head}\tvendor/mathlib`);
      expect(await movedGitlinks(repo.url, repo.env, repo.base, repo.head)).toEqual([
        { path: "vendor/mathlib", old: sub.base, new: sub.head },
      ]);
      // An empty head.patch moves only the gitlink.
      const caller = await buildRepo(load("probe-sub-caller"), temp("repo"));
      expect(await g(caller.url, ["diff", "--name-only", caller.base, caller.head])).toBe("vendor/configkit");
    },
    SLOW,
  );

  test(
    "a fake run of the 3 cases gives submodules.md and the prompt lines with the variant, and neither without it",
    async () => {
      const calls = await fakeRun(IDS.join(","), ["--variants", "submodules"]);
      expect(calls).toHaveLength(3);
      for (const [i, x] of calls.entries()) {
        const c = load(IDS[i] as string);
        const file = x.context["submodules.md"] ?? "";
        expect(file).toContain("# Submodule changes");
        expect(file).toMatch(new RegExp(`## Diff of ${c.submodule.path}: git diff [0-9a-f]{12} [0-9a-f]{12}`));
        expect(file).toContain(c.submodule.title);
        expect(prompt(x)).toContain("./context/submodules.md shows what the new commit brings.");
      }
      expect(calls[0]?.context["submodules.md"]).toContain('+  if (raw === "unlimited") return null;');
      expect(calls[1]?.context["submodules.md"]).toContain("+export function clamp(min: number, max: number, value: number): number {");
      expect(calls[2]?.context["submodules.md"]).toContain("+  if (size < 0) return Math.round(size * factor);");

      // The control: the same repositories with no submodule facts.
      const plain = await fakeRun(IDS.join(","));
      expect(plain).toHaveLength(3);
      for (const x of plain) {
        expect(Object.keys(x.context)).not.toContain("submodules.md");
        expect(prompt(x)).not.toContain("submodules.md");
      }
    },
    SLOW * 2,
  );

  test(
    "a must-find on an unchanged caller with its cause on the gitlink line stays and scores as found only with the variant",
    async () => {
      const c = load("probe-sub-caller");
      const bug = c.bugs[0];
      if (!bug) throw new Error("The case has no bug.");
      const repo = await buildRepo(c, temp("repo"));
      if (!repo.sub) throw new Error("No submodule repository.");
      // The must-find is on unchanged code: the main change touches no line of its file.
      expect(await git(["--git-dir", repo.url, "diff", "--name-only", repo.base, repo.head, "--", bug.path], { env: repo.env })).toBe("");
      const text = (await repo.show(repo.head, bug.path)).split("\n");
      const finding = {
        path: bug.path,
        side: "new",
        line: bug.lines[0],
        lineEnd: bug.lines[1],
        anchorText: text.slice(bug.lines[0] - 1, bug.lines[1]).join("\n"),
        severity: "major",
        category: "logic",
        body: "A finding of the fake CLI.",
        evidence: `${bug.path}:${bug.lines[0]}`,
        evidenceStatus: "code",
        confidence: "high",
        agent: null,
        // ./repo has no file of the gitlink, so the finder gives an empty quote for its line (Gate SM-P).
        cause: { path: c.submodule.path, side: "new", line: 1, lineEnd: null, anchorText: "" },
        preexisting: false,
      };
      const kept = await fakeEval(c.id, ["--variants", "submodules"], [finding]);
      const [run] = kept.result.runs;
      expect(run?.status).toBe("completed");
      expect(run?.items.map((i) => [i.path, i.line, i.lineEnd])).toEqual([[bug.path, bug.lines[0], bug.lines[1]]]);
      expect(score(kept.result).suite.recall?.mean).toBe(1);
      // Without the variant, the judge has no gitlinks, so the finding drops as unchanged.
      const dropped = await fakeEval(c.id, [], [finding]);
      expect(dropped.result.runs[0]?.items).toEqual([]);
      expect(score(dropped.result).suite.recall?.mean).toBe(0);
    },
    SLOW * 2,
  );

  // SD3 premise: no case of the local set moves a gitlink, so the variant changes nothing there. The local set is private, so the check
  // prints and compares counts only. It runs only with REVIEW_LOOP_GITLINK_CHECK=1, so bun run check never reads eval-local.
  test.skipIf(process.env.REVIEW_LOOP_GITLINK_CHECK !== "1" || !existsSync(setDir("local")))(
    "no case of the local set moves a gitlink (skipped without REVIEW_LOOP_GITLINK_CHECK=1 and eval-local)",
    async () => {
      const root = temp("local");
      const bundles = new Map<string, string>();
      let checked = 0;
      let moved = 0;
      let failed = 0;
      for (const dir of [setDir("local"), rereviewDir()]) {
        if (!existsSync(dir)) continue;
        for (const f of readdirSync(dir).filter((x) => existsSync(join(dir, x, "case.json")))) {
          try {
            const c = loadCase(join(dir, f));
            if (!c.local) throw new Error("Not a local case.");
            const repo = await bundleRepo(c.local, root, bundles);
            const ranges: [string, string][] = [[repo.base, repo.head]];
            if (repo.since && repo.sinceBase) ranges.push([repo.sinceBase, repo.since]);
            let hit = false;
            for (const [from, to] of ranges) {
              // A review run reads the gitlinks from the merge base to the head (submodules.ts movedGitlinks).
              const base = (await git(["--git-dir", repo.url, "merge-base", from, to], { env: repo.env })).trim();
              if ((await movedGitlinks(repo.url, repo.env, base, to)).length) hit = true;
            }
            checked++;
            if (hit) moved++;
          } catch {
            failed++;
          }
        }
      }
      console.log(`Local set gitlink check: ${checked} cases checked, ${moved} move a gitlink, ${failed} not read.`);
      expect({ checked: checked > 0, moved, failed }).toEqual({ checked: true, moved: 0, failed: 0 });
    },
    SLOW * 5,
  );
});

// The measurement plan MS2: each run of the result copies the summary fields that the add-on estimator reads. The variants exclude
// each other, so each field needs its own run.
describe("summary fields in the result (measurement plan MS2)", () => {
  const ID = "probe-clean-axis-ticks";
  test(
    "twice copies runs and unreadFiles; what-else copies its counts with costUsd",
    async () => {
      const both = (await fakeEval(ID, ["--variants", "twice"])).result.runs[0];
      expect(both?.status).toBe("completed");
      expect(both?.runs).toEqual({ count: 2, copies: 0 });
      expect(both?.unreadFiles).toBe(3);
      expect(both?.whatElse).toBeUndefined();
      const more = (await fakeEval(ID, ["--variants", "what-else"])).result.runs[0];
      expect(more?.whatElse).toEqual({ found: 0, costUsd: expect.any(Number) });
      expect(more?.runs).toBeUndefined();
    },
    SLOW,
  );
});
