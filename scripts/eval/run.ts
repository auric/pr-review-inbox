// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The review eval harness (docs/plans/review-v2/spec.md section 4.3). fixtures/eval/README.md gives the commands, docs/eval/local.md
// those of the local set.
// Each case runs the review pipeline of this checkout: a temp git remote, a temp data folder, a temp database with one PR row, and
// memory secrets. No run reaches Bitbucket or the user's data folder. The real CLI runs only with --real.
// Exit codes: 0 done, 1 a failed CLI check or a harness error, 2 a usage error, a refusal, or no --real.
import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { RepoInfo } from "../../src/server/bitbucket/provider";
import { PROFILES_VERSION, writeConfig } from "../../src/server/config";
import { createLive } from "../../src/server/live";
import { removePathSync } from "../../src/server/remove";
import {
  type ListTools,
  type Profile,
  profileOf,
  profileRevision,
  promptVersion,
  REVIEWER,
  SHIPPED_PROFILES,
  sameValue,
  shippedProfileAt,
  verifierEffort,
} from "../../src/server/review/catalog";
import { createClaudeRunner, type RunOutcome } from "../../src/server/review/claude";
import type { Stack, StackPr } from "../../src/server/review/context-files";
import { parseDiff } from "../../src/server/review/diffmap";
import { git, gitEnv } from "../../src/server/review/git";
import { saveInstructionSettings } from "../../src/server/review/instructions";
import { createReviewJobs, RECHECK_POSTED, type ReviewJobs, type ReviewJobsOptions, type Runner } from "../../src/server/review/jobs";
import { openedFiles } from "../../src/server/review/judge";
import { SQL as RUN_SQL } from "../../src/server/review/run-rows";
import { diffArgs, type GitRemote, syncCache } from "../../src/server/review/workspace";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import {
  EFFORTS,
  type Effort,
  type IssueContext,
  MODULE_IDS,
  modelName,
  profileInput,
  profileList,
  REVIEWER_MODES,
  type ReviewerMode,
  type RunDetail,
  VARIANTS,
  type Variant,
  VERIFIER_MODES,
  type VerifierSetup,
} from "../../src/shared/dto";
import { isMe } from "../../src/shared/me";
import {
  checkOf,
  displayGroup,
  type FindingPayload,
  type Question,
  REVIEW_PROMPT_VERSION,
  type ReplyPayload,
  recheckJsonSchema,
  testPassJsonSchema,
  verifyJsonSchema,
} from "../../src/shared/review";
import { eventPhase, type RunEvent } from "../../src/shared/run-log";
import { byThread, type TurnMsg, threadTurn } from "../../src/shared/turn";
import { stubListTools } from "../../tests/support/review-fixture";
import {
  buildRepo,
  bundleRepo,
  type CaseNames,
  caseNames,
  EVAL_AUTHOR,
  EVAL_USER,
  type EvalCase,
  type EvalEarlier,
  type EvalSet,
  type EvalThreadComment,
  loadCases,
  localDir,
  mapSpot,
  NAMING,
  namingOf,
  PARENT_PATCH,
  pointRefs,
  rereviewDir,
  SET_NAMES,
  setDir,
  setFingerprint,
  targetBranch,
  tasksOverlay,
} from "./cases";
import { readResult, summaryText } from "./compare";
import {
  type CaseRun,
  type EarlierInfo,
  type EvalCaseInfo,
  type EvalItem,
  type EvalResult,
  keptRun,
  LOCAL_TOLERANCE,
  mustFind,
  score,
  type Volume,
} from "./score";

const REPO = resolve(import.meta.dir, "../..");
export const WARNING = "Each case runs your Claude CLI and uses your plan quota.";
export const DEFAULT_MODEL_WARNING = "The result depends on the Claude Code default. The runs ignore your Claude Code settings file.";
const CLI_DEFAULT = "the Claude Code default";
// The model and effort of the main run: the profile value after the flags, else the CLI default.
export const runSetup = (p: { model: string | null; effort: string | null }) =>
  `Model: ${p.model ?? CLI_DEFAULT}. Effort: ${p.effort ?? CLI_DEFAULT}.${p.model === null || p.effort === null ? ` ${DEFAULT_MODEL_WARNING}` : ""}`;
const VOLUMES = ["quiet", "balanced", "thorough"] as const;
const MAX_REPEAT = 10;
// No request goes to this origin: the gitRemote option serves the repository.
const BASE_URL = "https://bitbucket.example.invalid";
const PROMPT_VERSION = REVIEW_PROMPT_VERSION;

// The PROFILES_VERSION that a measurement runs. Version 13 only turned on the add-on "test-pass": stored controls ran without it, and
// --variants test-pass gives an arm the pass. Version 12 only turned the advisor off in reviews: stored controls ran with it, and
// --advisor off gives the shipped setup. Version 11 only turned on the display switch "show-unsure". Stored controls ran without
// it, and --variants replaces the variants of the profile, so version 11 would give the control the switch and its arms not. Raise this
// number when a later version changes a value that reaches a prompt. eval:rescore --show-unsure gives the numbers of the shipped display.
export const EVAL_PROFILE_VERSION = 10;

export const USAGE = `Usage: bun run eval -- [--replies] [--real] [--set ${SET_NAMES.join("|")}] [--cases all|id,id] [--rereview] [--profile general] [--profile-version ${PROFILES_VERSION}] [--modules security,api]
  [--volume balanced] [--model opus] [--effort ${EFFORTS.join("|")}] [--reviewer-effort ${EFFORTS.join("|")}] [--reviewer-mode ${REVIEWER_MODES.join("|")}] [--verifier ${VERIFIER_MODES.join("|")}] [--verifier-effort ${EFFORTS.join("|")}]
  [--verifier-model sonnet] [--advisor off] [--verifier-advisor off] [--variants ${VARIANTS.join(",")}] [--notes] [--recheck | --no-recheck] [--jira-family] [--naming 1|2] [--tasks-overlay <tasks-overlay.json>] [--repeat 2] [--out <folder>] [--keep] [--ordinals] [--replay-find <result.json>] [--resume <result.json>] [--runner <command> <args...>]
--jira-family turns on the profile option "Include the Jira parent and sub-tasks". --tasks-overlay seeds the task rows of eval:refetch-tasks in place of the stored rows of the local cases (Gate JC-A). It refuses --replay-find.
--naming 1 gives the reviewer the old names, with the case ID in them. 2 is the default: neutral names. --resume and --replay-find take the naming of the stored result, and they refuse another --naming.
--advisor off runs the whole review without the advisor of the profile. --verifier-advisor off runs only the check calls, the re-check call, and the test pass (variant test-pass) without it, so it can replay the finder (docs/plans/review-v2/advisor.md).
--real runs the claude CLI on PATH. --runner runs the given CLI instead and must come last. Without both, the plan prints and the exit code is 2.
--rereview runs the re-review cases of the set: each case seeds its earlier run, then runs a re-review as the app does.
--notes gives each local case the PR note of its source run, as the app did. Without it, each run has an empty note.
--recheck turns on the re-check of your posted findings without an answer (docs/plans/review-v2/recheck-findings.md). --no-recheck turns it off. Without either flag, the default of the app applies: on since Gate G-RK3.
--ordinals prints "case 1", "case 2" in place of the case IDs, and no error or coverage text of a run. The result file keeps them.
Each run records its CLI calls in <result>.calls/. --replay-find takes the finder and salvage calls from the recording of that result and runs only the verify calls, the re-check call, and the test pass (variant test-pass). It refuses a change of the finder setup and the variant twice.
--resume continues a cut result and writes to that file. It keeps the completed and incomplete runs and runs the other case runs. It refuses a change of the run setup.
--replies --compare <control.json> <variant.json> prints the counts and the verdict of probe G-CE-P (docs/plans/judge-comments.md), or of probe G-BR-P (docs/plans/review-v2/build-record.md) for its cases.`;

export type Options = {
  real: boolean;
  runner: string[] | null;
  set: EvalSet;
  cases: string;
  profile: string;
  // The PROFILES_VERSION whose shipped profile values run. null: EVAL_PROFILE_VERSION.
  profileVersion: number | null;
  modules: string[] | null;
  volume: Volume | null;
  // null: no flag, so the CLI default applies.
  model: string | null;
  effort: Effort | null;
  // null: no flag, so the rl-reviewer effort of the profile applies (docs/plans/review-v3.md WP-V13).
  reviewerEffort: Effort | null;
  // null: no flag, so the rl-reviewer mode of the profile applies. off: no rl-reviewer.
  reviewerMode: ReviewerMode | null;
  // null: no flag, so the verify mode of the profile applies.
  verifier: VerifierSetup["mode"] | null;
  // null: no flag, so the verify effort of the profile applies.
  verifierEffort: Effort | null;
  // null: no flag, so the verify model of the profile applies (review-quality-2026.md item 6b).
  verifierModel: string | null;
  // null: no flag, so the advisor of the profile applies. verifierAdvisor: the check calls and the re-check call only (recorder).
  advisor: "off" | null;
  verifierAdvisor: "off" | null;
  // The result file whose recorded finder and salvage calls this run replays. null: the finder runs.
  replayFind: string | null;
  // The cut result file that this run continues and writes. null: a new result file in out.
  resume: string | null;
  // null: no flag, so the variants of the profile apply (docs/plans/review-v3.md WP-V2).
  variants: Variant[] | null;
  // docs/plans/review-v3.md WP-V3: run the re-review cases as re-reviews.
  rereview: boolean;
  // Give a local case its note.md in the brief. false: an empty note, as before this flag.
  notes: boolean;
  // jira-context.md Gate JC-A: the profile option jiraFamily, and the tasks-overlay.json file. null: the stored task rows.
  jiraFamily: boolean;
  // cases.ts caseNames. null: no flag, so the naming of the stored result, or NAMING, applies.
  naming: number | null;
  tasksOverlay: string | null;
  // docs/plans/review-v2/recheck-findings.md: the re-check phase on or off (ReviewJobsOptions.recheck). --recheck, --no-recheck, or
  // RECHECK_POSTED.
  recheck: boolean;
  // eval:ab: the output names no case. Case IDs, run errors, and coverage text can hold names from the user's own repositories.
  ordinals: boolean;
  repeat: number;
  out: string;
  keep: boolean;
};

export function parseOptions(argv: string[]): Options | { error: string } {
  const at = argv.indexOf("--runner");
  const runner = at < 0 ? null : argv.slice(at + 1);
  if (runner?.length === 0) return { error: "--runner needs a command." };
  const parse = (args: string[]) =>
    parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: {
        real: { type: "boolean", default: false },
        set: { type: "string", default: "v1" },
        cases: { type: "string", default: "all" },
        profile: { type: "string", default: "general" },
        "profile-version": { type: "string" },
        modules: { type: "string" },
        volume: { type: "string" },
        model: { type: "string" },
        effort: { type: "string" },
        "reviewer-effort": { type: "string" },
        "reviewer-mode": { type: "string" },
        verifier: { type: "string" },
        "verifier-effort": { type: "string" },
        "verifier-model": { type: "string" },
        advisor: { type: "string" },
        "verifier-advisor": { type: "string" },
        "replay-find": { type: "string" },
        resume: { type: "string" },
        variants: { type: "string" },
        "jira-family": { type: "boolean", default: false },
        naming: { type: "string" },
        "tasks-overlay": { type: "string" },
        rereview: { type: "boolean", default: false },
        notes: { type: "boolean", default: false },
        recheck: { type: "boolean", default: false },
        "no-recheck": { type: "boolean", default: false },
        ordinals: { type: "boolean", default: false },
        repeat: { type: "string", default: "1" },
        out: { type: "string" },
        keep: { type: "boolean", default: false },
      },
    });
  let v: ReturnType<typeof parse>["values"];
  try {
    v = parse(at < 0 ? argv : argv.slice(0, at)).values;
  } catch (e) {
    return { error: (e as Error).message };
  }
  if (v.real && runner) return { error: "Pass --real or --runner, not both." };
  if (v.recheck && v["no-recheck"]) return { error: "Pass --recheck or --no-recheck, not both." };
  if (v.naming !== undefined && v.naming !== "1" && v.naming !== "2") return { error: "--naming must be 1 or 2." };
  const set = v.set ?? "v1";
  if (!(SET_NAMES as readonly string[]).includes(set)) return { error: `--set must be one of ${SET_NAMES.join(", ")}.` };
  const repeat = Number(v.repeat);
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > MAX_REPEAT) return { error: `--repeat must be 1 to ${MAX_REPEAT}.` };
  const profileVersion = v["profile-version"] === undefined ? null : Number(v["profile-version"]);
  if (profileVersion !== null && !(Number.isInteger(profileVersion) && profileVersion >= 1 && profileVersion <= PROFILES_VERSION))
    return { error: `--profile-version must be 1 to ${PROFILES_VERSION}.` };
  const volume = v.volume ?? null;
  if (volume !== null && !(VOLUMES as readonly string[]).includes(volume))
    return { error: `--volume must be one of ${VOLUMES.join(", ")}.` };
  const model = v.model === undefined ? null : modelName.safeParse(v.model);
  if (model && !model.success) return { error: "--model must be a model alias such as opus, or a full model ID such as claude-opus-5-5." };
  const effort = v.effort ?? null;
  if (effort !== null && !(EFFORTS as readonly string[]).includes(effort))
    return { error: `--effort must be one of ${EFFORTS.join(", ")}.` };
  const reviewerEffort = v["reviewer-effort"] ?? null;
  if (reviewerEffort !== null && !(EFFORTS as readonly string[]).includes(reviewerEffort))
    return { error: `--reviewer-effort must be one of ${EFFORTS.join(", ")}.` };
  const reviewerMode = v["reviewer-mode"] ?? null;
  if (reviewerMode !== null && !(REVIEWER_MODES as readonly string[]).includes(reviewerMode))
    return { error: `--reviewer-mode must be one of ${REVIEWER_MODES.join(", ")}.` };
  const verifier = v.verifier ?? null;
  if (verifier !== null && !(VERIFIER_MODES as readonly string[]).includes(verifier))
    return { error: `--verifier must be one of ${VERIFIER_MODES.join(", ")}.` };
  const verifierEffort = v["verifier-effort"] ?? null;
  if (verifierEffort !== null && !(EFFORTS as readonly string[]).includes(verifierEffort))
    return { error: `--verifier-effort must be one of ${EFFORTS.join(", ")}.` };
  const verifierModel = v["verifier-model"] === undefined ? null : modelName.safeParse(v["verifier-model"]);
  if (verifierModel && !verifierModel.success)
    return { error: "--verifier-model must be a model alias such as sonnet, or a full model ID such as claude-opus-5-5." };
  for (const f of ["advisor", "verifier-advisor"] as const)
    if (v[f] !== undefined && v[f] !== "off") return { error: `--${f} takes only the value off.` };
  // An empty value runs no check section.
  const modules = v.modules === undefined ? null : v.modules.trim() ? v.modules.split(",").map((s) => s.trim()) : [];
  if (modules?.some((x) => !(MODULE_IDS as readonly string[]).includes(x)))
    return { error: `--modules must be a comma list of ${MODULE_IDS.join(", ")}.` };
  const variants = v.variants === undefined ? null : v.variants.split(",").map((s) => s.trim());
  if (variants?.some((x) => !(VARIANTS as readonly string[]).includes(x)))
    return { error: `--variants must be a comma list of ${VARIANTS.join(", ")}.` };
  const rereview = v.rereview ?? false;
  if (v["tasks-overlay"] !== undefined && v["replay-find"] !== undefined)
    return { error: "--tasks-overlay changes the finder input, so --replay-find cannot replay it." };
  return {
    real: v.real ?? false,
    runner,
    set: set as EvalSet,
    cases: v.cases ?? "all",
    profile: v.profile ?? "general",
    profileVersion,
    modules,
    volume: volume as Volume | null,
    model: model?.data ?? null,
    effort: effort as Effort | null,
    reviewerEffort: reviewerEffort as Effort | null,
    reviewerMode: reviewerMode as ReviewerMode | null,
    verifier: verifier as VerifierSetup["mode"] | null,
    verifierEffort: verifierEffort as Effort | null,
    verifierModel: verifierModel?.data ?? null,
    advisor: v.advisor ? "off" : null,
    verifierAdvisor: v["verifier-advisor"] ? "off" : null,
    replayFind: v["replay-find"] === undefined ? null : resolve(v["replay-find"]),
    resume: v.resume === undefined ? null : resolve(v.resume),
    variants: variants as Variant[] | null,
    rereview,
    notes: v.notes ?? false,
    jiraFamily: v["jira-family"] ?? false,
    naming: v.naming === undefined ? null : Number(v.naming),
    tasksOverlay: v["tasks-overlay"] === undefined ? null : resolve(v["tasks-overlay"]),
    recheck: v.recheck ? true : v["no-recheck"] ? false : RECHECK_POSTED,
    ordinals: v.ordinals ?? false,
    repeat,
    out: resolve(v.out ?? join(REPO, "eval-results")),
    keep: v.keep ?? false,
  };
}

// The profile of the run with the --modules, --volume, --model, --effort, --reviewer-effort, --reviewer-mode, --verifier,
// --verifier-effort, --verifier-model, --advisor, and --variants values. A field that this app version does not know is an error, so a result file never names a
// setup that did not run.
export function evalProfile(o: Options) {
  const shipped = SHIPPED_PROFILES.some((p) => p.id === o.profile) && shippedProfileAt(o.profile, o.profileVersion ?? EVAL_PROFILE_VERSION);
  if (!shipped) return { error: `Unknown profile ${o.profile}. Shipped profiles: ${SHIPPED_PROFILES.map((p) => p.id).join(", ")}.` };
  // One spread per object, so one flag never drops the value of another.
  const reviewer = { ...(o.reviewerEffort && { effort: o.reviewerEffort }), ...(o.reviewerMode && { mode: o.reviewerMode }) };
  const verifier = {
    ...(o.verifier && { mode: o.verifier }),
    ...(o.verifierEffort && { effort: o.verifierEffort }),
    ...(o.verifierModel && { model: o.verifierModel }),
  };
  const extra = {
    ...(o.modules && { modules: o.modules }),
    ...(o.volume && { volume: o.volume }),
    ...(o.model && { model: o.model }),
    ...(o.effort && { effort: o.effort }),
    ...((o.reviewerEffort || o.reviewerMode) && { reviewer: { ...shipped.reviewer, ...reviewer } }),
    ...((o.verifier || o.verifierEffort || o.verifierModel) && { verifier: { ...shipped.verifier, ...verifier } }),
    ...(o.advisor && { advisor: null }),
    ...(o.variants && { variants: o.variants }),
    ...(o.jiraFamily && { jiraFamily: true }),
  };
  const list = profileList.safeParse(SHIPPED_PROFILES.map((p) => (p.id === o.profile ? { ...shipped, ...extra } : p)));
  if (!list.success) return { error: `Invalid profile: ${list.error.issues.map((i) => i.message).join("; ")}` };
  const profile = profileOf(list.data, o.profile);
  const lost = Object.keys(extra).filter((k) => !(k in profile));
  if (lost.length) return { error: `This app version has no profile field ${lost.join(", ")} (prompt version ${PROMPT_VERSION}).` };
  if (profile.explain) return { error: `Profile ${o.profile} gives no findings. Pick a review profile.` };
  return { list: list.data, profile };
}

// The CLI calls of a result file X.json: X.calls/<case>-<repeat>-<k>.json, k from 1 in call order. The re-check call of a run is
// X.calls/<case>-<repeat>-recheck.json: it runs before the finder, and it must not move the numbers of the finder calls.
export const callsDir = (result: string) => result.replace(/\.json$/, ".calls");
// tests: the extra run of the variant "test-pass".
type Recorded = { kind: "find" | "verify" | "recheck" | "tests"; outcome: RunOutcome };
// obligations.md section 8: the variants that change only the verify prompt or the display after the check. A replay can change them. The removed verify-only
// variants "verify-first", "recheck", "recheck-plain", "verify-scope", "refute-issue", "security2-verify", and "verify2" stay in the list, so a recording made with one of them still replays.
export const VERIFY_ONLY: readonly string[] = [
  ...(["obligations", "request-scope", "show-unsure"] satisfies Variant[]),
  "verify-first",
  "recheck",
  "recheck-plain",
  "verify-scope",
  "refute-issue",
  "security2-verify",
  "verify2",
];
// The variants that leave the finder and salvage calls as they are. The test pass (test-pass.md) is a run of its own after them, so it is
// no verify-only variant: verdict.ts classOf reads VERIFY_ONLY.
const FINDER_SAFE: readonly string[] = [...VERIFY_ONLY, ...(["test-pass"] satisfies Variant[])];
// A recorded profile with the profileInput default of each field, top level or one level down, that its app version did not have. The
// recorded values win, so a removed field and an unknown module or variant still count as a change. A profile that does not parse stays as it is.
export function withDefaults(p: Record<string, unknown>): Record<string, unknown> {
  const r = profileInput.safeParse(p);
  if (!r.success) return p;
  const d: Record<string, unknown> = r.data;
  const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  return Object.fromEntries(
    [...new Set([...Object.keys(d), ...Object.keys(p)])].map((k) => {
      const [x, y] = [d[k], p[k]];
      return [k, y === undefined ? x : plain(x) && plain(y) ? { ...x, ...y } : y];
    }),
  );
}

// The profile fields of a and b that differ and reach a finder or salvage call. catalog.ts checked(): the verify mode changes the finder
// prompt. The verifier effort, model, and outcome, and the verify-only variants, reach only the verify call.
// The test pass reads the main model and effort, so those still count as a change.
export function finderChange(a: Record<string, unknown>, b: Record<string, unknown>): string[] {
  const side = (p: Record<string, unknown>): Record<string, unknown> => ({
    ...withDefaults(p),
    revision: undefined,
    verifier: (p.verifier as { mode?: string } | undefined)?.mode,
    variants: ((p.variants as string[] | undefined) ?? []).filter((x) => !FINDER_SAFE.includes(x)),
  });
  const x = side(a);
  const y = side(b);
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => !sameValue(x[k], y[k])).sort();
}

const finderVersion = (v: string) =>
  v
    .split("+")
    .filter((x) => !FINDER_SAFE.includes(x))
    .join("+");

// --replay-find: why the recorded result cannot give the finder calls of this run, or null. The heads of the cases are checked per case.
export function replayRefusal(rec: EvalResult, o: Options, profile: Profile): string | null {
  const it = "Refused: --replay-find";
  if (!o.replayFind || !existsSync(callsDir(o.replayFind))) return `${it}: the result has no recorded calls.`;
  if (!!rec.rereview !== o.rereview) return `${it}: the recording ran the other mode.`;
  if (!!rec.requested?.notes !== o.notes) return `${it}: the recording ran ${o.notes ? "without" : "with"} --notes.`;
  if (o.naming !== null && o.naming !== namingOf(rec))
    return `${it}: the recording ran naming ${namingOf(rec)}, but this run has naming ${o.naming}.`;
  if ((rec.set ?? "v1") !== o.set) return `${it}: the recording ran set ${rec.set ?? "v1"}, but this run has set ${o.set}.`;
  if (o.repeat > rec.repeat) return `${it}: the recording has ${rec.repeat} repeats, but this run asks for ${o.repeat}.`;
  // thorough-review.md section 9: the recorder numbers a salvage call of "twice" in end order, so a replay can read the wrong call.
  // A recording of the removed variant "twice-small" has the same two arms on a small diff.
  const twice = (v: unknown) => Array.isArray(v) && (v.includes("twice") || v.includes("twice-small"));
  if (twice(rec.profile.variants) || twice(profile.variants))
    return `${it}: a Thorough review (variant twice or twice-small) cannot replay. Its salvage calls have no stable order.`;
  const was = finderVersion(rec.promptVersion);
  const now = finderVersion(promptVersion(profile));
  if (was !== now) return `${it}: the recording ran finder prompt version ${was}, but this run has ${now}.`;
  const changed = finderChange(rec.profile, profile);
  if (changed.length)
    return `${it}: this run changes the finder setup of the recording: ${changed.join(", ")}. A replay can change only the verifier and the test pass.`;
  return null;
}

// The models that the kept runs of a result ran. CaseRun.model holds the model of the init event, so "default" or an alias gives the
// model that it resolved to. Empty: no kept run records a model.
export const ranModels = (r: EvalResult) => new Set(r.runs.flatMap((x) => (keptRun(x) && x.model ? [x.model] : [])));

// --resume: why the saved result cannot continue in this run, or null. now: the header of this run. ids: its case IDs. Only the kept
// runs must fit in ids x now.repeat, because the other runs run again. A different commit or CLI version is allowed: Claude Code
// updates itself almost daily, and a baseline can take more than a day. eval-suite-code-review-2026-12-18.md A4: when the saved runs
// record their model, the requested model string is not compared here. main compares the model of each new run with ranModels.
export function resumeRefusal(saved: EvalResult, now: EvalResult, ids: string[]): string | null {
  const it = "Refused: --resume";
  const ran = ranModels(saved).size > 0;
  const asked = (r: EvalResult) => ({ recheck: false, ...r.requested, ...(ran && { model: undefined }) }) as Record<string, unknown>;
  const fields: [string, unknown, unknown][] = [
    ["prompt version", saved.promptVersion, now.promptVersion],
    ["profile version", saved.profileVersion, now.profileVersion],
    ["profile revision", saved.profile.revision, now.profile.revision],
    ["runner", saved.runner, now.runner],
    ["set", saved.set ?? "v1", now.set ?? "v1"],
    ["set fingerprint", saved.fingerprint, now.fingerprint],
    ["naming", namingOf(saved), namingOf(now)],
    ["mode", saved.rereview ? "re-review" : "review", now.rereview ? "re-review" : "review"],
    ["volume", saved.volume, now.volume],
    ["tolerance", saved.tolerance ?? 0, now.tolerance ?? 0],
    ...[...new Set([...Object.keys(asked(saved)), ...Object.keys(asked(now))])]
      .sort()
      .map((k): [string, unknown, unknown] => [`requested ${k}`, asked(saved)[k], asked(now)[k]]),
  ];
  // A hash shows its first 12 characters.
  const show = (name: string, v: unknown) =>
    v === undefined || v === null ? "none" : name.endsWith("revision") || name.endsWith("fingerprint") ? String(v).slice(0, 12) : String(v);
  for (const [name, a, b] of fields)
    if (!sameValue(a ?? null, b ?? null)) return `${it}: the saved result ran ${name} ${show(name, a)}, but this run has ${show(name, b)}.`;
  const known = new Set(ids);
  const out = saved.runs.filter((r) => keptRun(r) && (!known.has(r.case) || r.repeat > now.repeat)).length;
  if (out) return `${it}: ${out} finished runs of the saved result are outside ${ids.length} cases x ${now.repeat} repeats.`;
  return null;
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export const profileText = (o: Options) =>
  `profile ${o.profile}${o.profileVersion === null ? "" : ` of profile version ${o.profileVersion}`}${o.variants?.length ? ` with variants ${o.variants.join(", ")}` : ""}${o.advisor ? " without an advisor" : o.verifierAdvisor ? " without an advisor in the check" : ""}`;

function plan(o: Options, cases: EvalCase[], profile: { model: string | null; effort: string | null }) {
  const lines = [
    `Eval plan: ${count(cases.length, "case")}, ${count(o.repeat, "repeat")}, ${profileText(o)}, set ${o.set}${o.rereview ? ", re-reviews" : ""}.`,
  ];
  const w = Math.max(...cases.map((c) => c.id.length));
  for (const c of cases)
    lines.push(
      `  ${c.id.padEnd(w)}  ${c.language.padEnd(10)}  ${String(c.changedLines).padStart(4)} changed lines  ${count(c.bugs.length, "bug")}  ${count(c.traps.length, "trap")}${c.human ? `  ${count(c.human.length, "own comment")}` : ""}${o.rereview && c.rereview ? `  ${count(c.rereview.earlier.length, "earlier finding")}` : ""}`,
    );
  lines.push(runSetup(profile), WARNING, "Add --real to run it.");
  return lines.join("\n");
}

export async function checkoutState() {
  const env = gitEnv("/dev/null");
  try {
    const commit = (await git(["-C", REPO, "rev-parse", "--short=12", "HEAD"], { env })).trim();
    const dirty = (await git(["--no-optional-locks", "-C", REPO, "status", "--porcelain"], { env })).trim() !== "";
    return { commit, dirty };
  } catch {
    return { commit: "unknown", dirty: false };
  }
}

// docs/plans/review-v3.md WP-V13: the rl-reviewer calls and the files that the finder opened (judge.ts openedFiles). The verify
// phase does not count.
export function runFacts(events: RunEvent[]): {
  agentCalls: number;
  opened: string[];
  toolsPerCall: number;
} {
  const find = events.filter((e) => eventPhase(e) === "find");
  const calls = find.filter((e) => e.tool === "Agent" && e.agent === REVIEWER);
  return {
    agentCalls: calls.length,
    opened: [...openedFiles(find)].sort(),
    toolsPerCall: Math.max(0, ...calls.map((c) => find.filter((e) => e.parent === c.id).length)),
  };
}

// volume: the volume of the run summary, as the app reads it (stats.ts).
function items(d: RunDetail, volume: Volume | undefined): EvalItem[] {
  return d.items.flatMap((it) => {
    if (it.kind !== "finding") return [];
    const p = it.payload as FindingPayload;
    const a = it.anchor ?? { ...p.anchor, side: p.side };
    return [
      {
        path: a.path,
        side: a.side,
        line: a.line,
        lineEnd: a.lineEnd,
        anchorState: a.state,
        severity: p.severity,
        finderSeverity: p.finderSeverity ?? p.severity,
        verdict: p.verify?.verdict ?? null,
        ...(p.verify?.reason !== undefined && { checkReason: p.verify.reason }),
        ...(p.verify?.by !== undefined && { checkBy: p.verify.by }),
        check: checkOf(p),
        group: displayGroup(p, volume),
        status: it.status,
        title: p.title ?? "",
        body: p.body,
        category: p.category,
        module: p.module ?? null,
        trigger: p.trigger ?? null,
        confidence: p.confidence,
        evidenceStatus: p.evidenceStatus,
        agent: p.agent,
        evidence: p.evidence,
        anchorText: p.anchorText,
        ...(p.cause && {
          cause: { path: p.cause.path, side: p.cause.side, line: p.cause.line, lineEnd: p.cause.lineEnd, anchorText: p.cause.anchorText },
        }),
        ...((p as { carried?: unknown }).carried !== undefined && { carried: true }),
        ...(p.polish === true && { polish: true }),
        ...(p.pass !== undefined && { pass: p.pass }),
      },
    ];
  });
}

// docs/plans/review-v3.md WP-V3: the earlier run of a re-review case, as the app stored it when the re-review started. A posted finding
// gets a confirmed inline post and an open thread of yours, so the re-review lists it as posted. Returns the earlier ID by thread root.
function seedEarlier(
  db: Database,
  pr: number,
  profile: string,
  at: { since: string; sinceBase: string },
  earlier: EvalEarlier[],
  user: string,
): Map<number, string> {
  const now = Date.now();
  const { id: run } = db
    .query(
      `INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, merge_base, status, started_at, finished_at, explain)
        VALUES ($pr, 'review', $profile, '', 'eval-earlier', $head, $base, $base, 'completed', $now, $now, 0) RETURNING id`,
    )
    .get({ pr, profile, head: at.since, base: at.sinceBase, now }) as { id: number };
  const roots = new Map<number, string>();
  const status = { open: "new", posted: "posted", discarded: "discarded", dropped: "discarded" } as const;
  for (const [k, e] of earlier.entries()) {
    const { id: item } = db
      .query(
        `INSERT INTO review_item (run, kind, payload_json, body, path, side, line, line_end, status)
          VALUES ($run, 'finding', $payload, $body, $path, $side, $line, $end, $status) RETURNING id`,
      )
      .get({
        run,
        payload: JSON.stringify(e.payload),
        body: e.body,
        path: e.path,
        side: e.side,
        line: e.lines[0],
        end: e.lines[1],
        status: status[e.status],
      }) as { id: number };
    if (e.status !== "posted") continue;
    const root = k + 1;
    db.query(
      `INSERT INTO post (pr, run, kind, idem_key, body, destination_json, items_json, state, remote_id, created_at, updated_at)
        VALUES ($pr, $run, 'inline', $key, $body, '{}', $items, 'confirmed', $root, $now, $now)`,
    ).run({ pr, run, key: `eval-earlier-${item}`, body: e.body, items: JSON.stringify([{ id: item, revision: 0 }]), root, now });
    const anchor = {
      path: e.path,
      line: e.lines[0],
      lineType: e.side === "new" ? "ADDED" : "REMOVED",
      fileType: e.side === "new" ? "TO" : "FROM",
      diffType: "EFFECTIVE",
      fromHash: at.sinceBase,
      toHash: at.since,
    };
    db.query(
      `INSERT INTO comment (pr, comment_id, version, parent_id, root_id, author_slug, text, anchor_json, created_at, updated_at)
        VALUES ($pr, $root, 0, NULL, $root, $user, $body, $anchor, $now, $now)`,
    ).run({ pr, root, user, body: e.body, anchor: JSON.stringify(anchor), now });
    roots.set(root, e.id);
  }
  return roots;
}

// The PR threads of a local case (local.ts caseThreads), as sync stores them. loadPrContext then lists them in pr-context.md.
// offset: the comment IDs before the first thread ID, so no ID meets a root of seedEarlier. An anchor numbers a new-side range with
// multilineSpan (shared/types.ts anchorSpan) and an old-side comment with its first line. roots: the seedEarlier roots by earlier ID.
function seedThreads(
  db: Database,
  pr: number,
  at: { head: string; base: string },
  threads: EvalThreadComment[],
  offset: number,
  roots: Map<string, number>,
  names: CaseNames,
) {
  // The set stores EVAL_AUTHOR and EVAL_USER as the placeholders of the two people, in the author field and in the text.
  const named = (s: string) => s.replaceAll(EVAL_AUTHOR, names.author).replaceAll(EVAL_USER, names.user);
  for (const c of threads) {
    const anchor =
      c.id !== c.root || c.path === undefined
        ? null
        : {
            path: c.path,
            ...(c.lines &&
              (c.side === "old"
                ? { line: c.lines[0], lineType: c.lineType ?? "REMOVED", fileType: "FROM" }
                : {
                    line: c.lines[1],
                    lineType: "ADDED",
                    fileType: "TO",
                    ...(c.lines[1] > c.lines[0] && { multilineSpan: { dstSpanStart: c.lines[0], dstSpanEnd: c.lines[1] } }),
                  })),
            diffType: "EFFECTIVE",
            fromHash: at.base,
            toHash: at.head,
          };
    const earlier = c.earlier === undefined ? undefined : roots.get(c.earlier);
    if (c.earlier !== undefined && earlier === undefined) continue;
    const root = earlier ?? offset + c.root;
    // seedEarlier dates its roots now. A reply must come after its root, or the thread turn is wrong.
    if (earlier !== undefined)
      db.query(
        "UPDATE comment SET created_at = MIN(created_at, $at - 1), updated_at = MIN(updated_at, $at - 1) WHERE pr = $pr AND comment_id = $root",
      ).run({
        pr,
        root,
        at: c.at,
      });
    db.query(
      `INSERT INTO comment (pr, comment_id, version, parent_id, root_id, author_slug, text, anchor_json, thread_resolved, created_at,
        updated_at, tombstoned_at) VALUES ($pr, $id, 0, $parent, $root, $author, $text, $anchor, $resolved, $at, $at, $deleted)`,
    ).run({
      pr,
      id: offset + c.id,
      parent: c.id === c.root && earlier === undefined ? null : root,
      root,
      author: named(c.author),
      text: named(c.text),
      anchor: anchor && JSON.stringify(anchor),
      resolved: c.resolved ? 1 : 0,
      at: c.at,
      deleted: c.deleted ? c.at : null,
    });
  }
}

// docs/plans/review-v2/recheck-findings.md section 4.1, as jobs.ts unanswered() applies it to the same rows: the posted earlier
// findings whose seeded thread is open. The user wrote its live root and its newest live message. roots: seedEarlier.
function unansweredRoots(db: Database, pr: number, roots: ReadonlyMap<number, string>, user: string): Set<string> {
  type Row = Omit<TurnMsg, "deleted" | "threadResolved"> & { deleted: number; threadResolved: number };
  const rows = db.query(RUN_SQL.turns).all({ pr }) as Row[];
  const threads = byThread(rows.map((m): TurnMsg => ({ ...m, deleted: m.deleted === 1, threadResolved: m.threadResolved === 1 })));
  const out = new Set<string>();
  for (const [root, id] of roots) {
    const msgs = threads.get(root) ?? [];
    const first = msgs.find((m) => m.id === root);
    const mine = !!first && !first.deleted && isMe({ slug: first.authorSlug, login: first.authorLogin }, user);
    if (mine && threadTurn(msgs, user, false) === "wait") out.add(id);
  }
  return out;
}
// Only a posted earlier finding has a seeded thread, so only it gets the mark.
const withTurns = (earlier: EarlierInfo[], unanswered: ReadonlySet<string>): EarlierInfo[] =>
  earlier.map((e) => (e.status === "posted" ? { ...e, unanswered: unanswered.has(e.id) } : e));

// The earlier findings at the head of the case. New-side lines move with the diff from the earlier head to the head, old-side lines
// with the diff from the earlier merge base to the merge base.
async function earlierAt(
  repo: { url: string; env: Record<string, string>; base: string; head: string; since: string; sinceBase: string },
  earlier: EvalEarlier[],
): Promise<EarlierInfo[]> {
  const diff = async (from: string, to: string) =>
    from === to ? [] : parseDiff(await git(["--git-dir", repo.url, "diff", ...diffArgs, from, to], { env: repo.env }));
  const sides = { new: await diff(repo.since, repo.head), old: await diff(repo.sinceBase, repo.base) };
  return earlier.map((e) => {
    const m = mapSpot(sides[e.side], e);
    return { id: e.id, path: m?.path ?? e.path, side: e.side, lines: m?.lines ?? null, status: e.status, resolved: e.resolved };
  });
}

const errorRun = (c: EvalCase, repeat: number, error: string): CaseRun => ({
  case: c.id,
  repeat,
  run: null,
  status: "error",
  errorKind: null,
  error,
  model: null,
  effort: null,
  effortDefault: null,
  models: [],
  startedAt: null,
  finishedAt: null,
  minutes: null,
  usage: null,
  coverage: null,
  verify: null,
  phases: [],
  items: [],
  dropped: [],
  questions: 0,
});

type Context = {
  tmp: string;
  runner: string[] | undefined;
  listTools: ListTools | undefined;
  profiles: ReturnType<typeof profileList.parse>;
  profile: string;
  keep: boolean;
  onJobs: (j: ReviewJobs | null) => void;
  // bundleRepo: the bare repository of each bundle file.
  bundles: Map<string, string>;
  rereview: boolean;
  notes: boolean;
  recheck: boolean;
  verifierAdvisor: "off" | null;
  // callsDir of the result file: the run writes each CLI call there.
  calls: string;
  // --replay-find: the callsDir of the recording, and the head of each recorded case by case ID.
  replay: { dir: string; heads: Map<string, string> } | null;
  // cases.ts NAMING, or the naming of the result that the run continues or replays.
  naming: number;
  // --tasks-overlay: the IssueContext JSON by task key, by "<case ID> <head>".
  overlay: Map<string, Record<string, string>>;
};

// The case of a result file. The case fields serve the slices of review-quality-2026.md E5.
export function caseInfo(c: EvalCase, base: string, head: string, earlier?: EarlierInfo[]): EvalCaseInfo {
  const { clean, group, hasTask, large, split, task } = c;
  // An undefined field stays out of the JSON file.
  return {
    id: c.id,
    title: c.title,
    language: c.language,
    changedLines: c.changedLines,
    base,
    head,
    bugs: c.bugs,
    traps: c.traps,
    extras: c.extras ?? [],
    ...(c.human && { human: c.human }),
    ...(earlier && { earlier }),
    clean,
    group,
    hasTask,
    large,
    split,
    task,
  };
}

// The variant obligations gives the verify call its own schema (review.ts verifyJsonSchema). The re-check phase of posted findings has
// its own schema too (recheck-findings.md section 6.6). The check salvage and the second check of a failed check (jobs.ts verifyPhase)
// have the verify schema, so a replay runs them live. The test pass has its own schema and runs live too. Each other schema is a finder or salvage call.
export const callKind = (spec: object): Recorded["kind"] => {
  if (!("schema" in spec)) return "find";
  if (sameValue(spec.schema, recheckJsonSchema())) return "recheck";
  if (sameValue(spec.schema, testPassJsonSchema())) return "tests";
  return [false, true].some((o) => sameValue(spec.schema, verifyJsonSchema(o))) ? "verify" : "find";
};

// Records each CLI call of one case run in ctx.calls. With ctx.replay, a finder or salvage call returns its recorded outcome, and
// only a verify call, the re-check call, and the test pass run the CLI. A call without a recording sets missing and fails the run, so no
// finder runs live. The test pass also fails the run when the recording has a finder or salvage call at its number: the replay did not
// use that call, so the numbers do not fit. jobs.ts testPhase catches a throw of the test pass, so only missing fails the run. The re-check call has its own file name, so a recording replays with and without the re-check phase.
export function recorder(
  c: Pick<EvalCase, "id">,
  repeat: number,
  ctx: Pick<Context, "calls" | "replay" | "verifierAdvisor">,
  missing: { error: string | null },
) {
  let k = 0;
  return (r: Runner): Runner => ({
    ...r,
    run: async (spec, onEvents) => {
      const kind = callKind(spec);
      const name = `${c.id}-${repeat}-${kind === "recheck" ? "recheck" : ++k}.json`;
      let outcome: RunOutcome;
      const recorded = () => {
        const at = ctx.replay ? join(ctx.replay.dir, name) : null;
        return at !== null && existsSync(at) ? (JSON.parse(readFileSync(at, "utf8")) as Recorded) : null;
      };
      if (kind === "tests" && recorded()?.kind === "find") {
        missing.error = `The recording has a finder call ${name} that the replay did not use.`;
        throw new Error("The recording has another finder call at the number of the test pass.");
      }
      if (ctx.replay && kind === "find") {
        const rec = recorded();
        if (rec?.kind !== "find") {
          missing.error = `The recording has no finder call ${name}.`;
          // jobs.ts logs this text to stdout. The case ID stays out, as --ordinals needs.
          throw new Error("The recording has no finder call for this run.");
        }
        outcome = rec.outcome;
        onEvents?.(outcome.events);
        // claude.ts advisorEnv: null sets no --advisor flag and turns the advisor off for the process, so its rl-verifier helpers have none.
      } else outcome = await r.run(kind !== "find" && ctx.verifierAdvisor ? { ...spec, advisor: null } : spec, onEvents);
      // The outcome only: a run spec can hold the secrets of an MCP server entry (claude.ts UserMcpEntry).
      writeFileSync(join(ctx.calls, name), JSON.stringify({ kind, outcome } satisfies Recorded));
      return outcome;
    },
  });
}

// docs/plans/review-v2/stacked-prs.md WP-SK3: the stack of a case for the stackReader of the variant "stack". The parent is PR 2 from
// branch parent into main at parentHead, with the paths of parent.patch. The children are PRs 3 and up into the source branch.
export function caseStack(c: EvalCase, parentHead: string, names = caseNames(c.id, NAMING)): Stack | null {
  if (!c.stack) return null;
  const pr = (prId: number, p: { title: string; description: string }, more: Partial<StackPr>): StackPr => ({
    prId,
    title: p.title,
    description: p.description,
    author: names.authorName,
    mine: false,
    state: "OPEN",
    source: "",
    target: "",
    sourceHead: null,
    updated: null,
    paths: null,
    ...more,
  });
  const { parent, children = [] } = c.stack;
  return {
    parents: parent
      ? [
          pr(2, parent, {
            source: "parent",
            target: "main",
            targetRef: "refs/heads/main",
            sourceHead: parentHead,
            paths: parseDiff(readFileSync(join(c.dir, PARENT_PATCH), "utf8")).flatMap((f) => f.path ?? f.oldPath ?? []),
          }),
        ]
      : [],
    children: children.map((x, i) => pr(3 + i, x, { source: `${names.branch}-child-${i + 1}`, target: names.branch, paths: x.paths })),
    childrenLeft: 0,
    notes: [],
  };
}

// docs/plans/review-v2/submodule-prs.md WP-SM3: the Bitbucket reads of a submodule case for the variant "submodules". Each repository
// has the clone link <BASE_URL>/scm/<project>/<slug>.git, so the relative URL of .gitmodules maps. The fetch goes to the local bare
// repository of the submodule. No PR has the new commit as its head.
export function caseSubmodule(subUrl: string): Pick<ReviewJobsOptions, "submoduleReader" | "repoRemote"> {
  const info = (project: string, slug: string): RepoInfo => ({
    project,
    slug,
    name: slug,
    clone: [{ name: "http", href: `${BASE_URL}/scm/${project.toLowerCase()}/${slug}.git` }],
  });
  return {
    submoduleReader: {
      origin: BASE_URL,
      repository: async (project, slug) => info(project, slug),
      readableRepos: async () => ({ repos: [], complete: true }),
      defaultBranch: async () => "main",
      getPullRequest: async () => {
        throw new Error("The eval stores no submodule pull request.");
      },
      listOpenPullRequests: async () => ({ items: [], complete: true }),
    },
    repoRemote: async () => ({ url: subUrl, config: [] }),
  };
}

async function runCase(
  c: EvalCase,
  repeat: number,
  ctx: Context,
): Promise<{ run: CaseRun; head: string; base: string; earlier?: EarlierInfo[] }> {
  const names = caseNames(c.id, ctx.naming);
  const root = mkdtempSync(join(ctx.tmp, `${names.repo}-${repeat}-`));
  let base = "";
  let head = "";
  try {
    mkdirSync(join(root, "remote"));
    const repo = c.local ? await bundleRepo(c.local, ctx.tmp, ctx.bundles) : await buildRepo(c, join(root, "remote"), ctx.naming);
    base = repo.base;
    head = repo.head;
    const { since, sinceBase } = repo;
    const rr = ctx.rereview && c.rereview && since && sinceBase ? { ...repo, since, sinceBase, earlier: c.rereview.earlier } : null;
    if (ctx.rereview && !rr) return { run: errorRun(c, repeat, "The case has no earlier run."), head, base };
    if (ctx.replay && ctx.replay.heads.get(c.id) !== head)
      return { run: errorRun(c, repeat, "The recording has no run of this case at this head."), head, base };
    const before = rr ? await earlierAt(rr, rr.earlier) : undefined;
    const dir = join(root, "data");
    writeConfig(dir, { baseUrl: BASE_URL, userSlug: names.user, notifications: false, profiles: ctx.profiles });
    const settings = createSettings({ dir, secrets: createSecrets(null), jiraSecrets: createSecrets(null, "jira-token") });
    const db = settings.db();
    if (!db) throw new Error("The temp database did not open.");
    // jira-context.md U-JC5: an eval run never reads Jira. The run-start task read of jobs.ts needs these settings to give a source.
    if (await settings.jira()) throw new Error("The eval settings have Jira settings. An eval run must never read Jira.");
    const remote: GitRemote = {
      url: repo.url,
      sourceUrl: repo.url,
      sourceRef: "refs/heads/feature",
      targetRef: `refs/heads/${targetBranch(c)}`,
      fetchConfig: [],
    };
    const missing: { error: string | null } = { error: null };
    const stack = caseStack(c, base, names);
    const jobs = createReviewJobs({
      ...(stack && { stackReader: async () => stack }),
      ...("sub" in repo && repo.sub && caseSubmodule(repo.sub.url)),
      settings,
      live: createLive(),
      dataDir: dir,
      runnerCommand: ctx.runner,
      listTools: ctx.listTools,
      gitRemote: async () => remote,
      runnerWrap: recorder(c, repeat, ctx, missing),
      recheck: ctx.recheck,
    });
    ctx.onJobs(jobs);
    try {
      // The app fetched the earlier head into its cache when it reviewed it. A rebase can drop that head from the new source branch.
      if (rr) {
        await pointRefs(rr.url, rr.env, rr.sinceBase, rr.since);
        await syncCache({
          dataDir: dir,
          pr: { ref: { project: names.project, repo: names.repo, id: 1 }, sourceHead: rr.since, targetHead: rr.sinceBase },
          remote,
        });
        await pointRefs(rr.url, rr.env, base, head);
      }
      const { id: pr } = db
        .query(
          `INSERT INTO pull_request (project, repo, pr_id, title, description, author_slug, author_name, my_role, state, source_head,
            target_head, source_branch, target_branch, web_url, updated_date, on_dashboard, followed)
          VALUES ($project, $repo, 1, $title, $description, $author, $name, 'REVIEWER', 'OPEN', $head, $base, $source,
            $target, $web, $now, 1, 1) RETURNING id`,
        )
        .get({
          source: names.branch,
          target: targetBranch(c),
          project: names.project,
          repo: names.repo,
          title: c.pr.title,
          description: c.pr.description,
          author: names.author,
          name: names.authorName,
          head,
          base,
          web: `${BASE_URL}/projects/${names.project}/repos/${names.repo}/pull-requests/1`,
          now: Date.now(),
        }) as { id: number };
      if (c.task !== undefined) {
        const issue: IssueContext = {
          key: names.task,
          summary: c.taskSummary ?? c.title,
          status: "In Progress",
          description: c.task,
          comments: [],
          commentsTotal: 0,
          truncated: false,
        };
        db.query("INSERT INTO pr_task (pr, key, source, url, ord) VALUES ($pr, $key, 'branch', NULL, 0)").run({ pr, key: names.task });
        db.query("INSERT INTO task_context (pr, key, source, json, fetched_at) VALUES ($pr, $key, 'jira', $json, $now)").run({
          pr,
          key: names.task,
          json: JSON.stringify(issue),
          now: Date.now(),
        });
      }
      // A local case: the stored task rows of the PR. The attachment files stay out, so task.md lists them without their files.
      // --tasks-overlay replaces the text of each key that it holds for this case and head.
      const overlay = ctx.overlay.get(`${c.id} ${head}`) ?? {};
      for (const [ord, stored] of (c.tasks ?? []).entries()) {
        const t = { ...stored, json: overlay[stored.key] ?? stored.json };
        db.query("INSERT INTO pr_task (pr, key, source, url, ord) VALUES ($pr, $key, $source, NULL, $ord)").run({
          pr,
          key: t.key,
          source: t.source,
          ord,
        });
        if (t.json !== null)
          db.query("INSERT INTO task_context (pr, key, source, json, fetched_at) VALUES ($pr, $key, 'jira', $json, $now)").run({
            pr,
            key: t.key,
            json: t.json,
            now: Date.now(),
          });
      }
      if (c.instructions !== undefined)
        saveInstructionSettings(db, { project: names.project, repo: names.repo }, { target: true, local: [], extra: c.instructions });
      jobs.saveBrief(db, pr, { note: ctx.notes ? (c.note ?? "") : "", profile: ctx.profile });
      const roots = rr ? seedEarlier(db, pr, ctx.profile, rr, rr.earlier, names.user) : new Map<number, string>();
      const earlierRoots = new Map([...roots].map(([root, id]) => [id, root]));
      seedThreads(db, pr, { head, base }, c.threads ?? [], rr ? rr.earlier.length : 0, earlierRoots, names);
      const earlier = before && withTurns(before, unansweredRoots(db, pr, roots, names.user));
      const started = rr ? jobs.rereview(db, pr) : jobs.review(db, pr);
      if (started.status !== 202) {
        const why = "error" in started ? started.error : "conflict" in started ? started.conflict.error : `status ${started.status}`;
        return { run: errorRun(c, repeat, `The run did not start: ${why}`), head, base, earlier };
      }
      await jobs.wait();
      if (missing.error) return { run: errorRun(c, repeat, missing.error), head, base, earlier };
      const d = jobs.run(db, started.run.id);
      if (!d) return { run: errorRun(c, repeat, "The run row is missing."), head, base, earlier };
      const r = d.run;
      // The proposals to resolve the thread of a posted earlier finding, by writer. resolves: origin resolve. The re-check phase
      // writes it (rereview.ts recheckProposals). Before the phase existed, a fixed verdict of the finder wrote it. answerCloses: an
      // answer draft of the finder that proposes the resolve (thread-outcome.md section 9).
      const closes = (origin: ReplyPayload["origin"]) =>
        d.items.flatMap((i) => {
          const p = i.kind === "reply" ? (i.payload as ReplyPayload) : null;
          const id = p && p.origin === origin && p.resolve === true ? roots.get(p.thread) : undefined;
          return id === undefined ? [] : [id];
        });
      const resolves = closes("resolve");
      const answerCloses = closes("review");
      const fq = r.summary?.finderQuestions;
      const fr = r.summary?.finderRisks;
      const ob = r.summary?.obligations;
      const found = items(d, r.summary?.volume);
      const said = [
        ...found.filter((i) => i.group === "main").map((i) => [i.title, i.body, i.trigger ?? ""].join("\n")),
        ...d.items.flatMap((i) => (i.kind === "question" ? [`${(i.payload as Question).text}\n${(i.payload as Question).why}`] : [])),
        ...(r.summary?.risks ?? []),
        ...(fr?.list ?? []).filter((x) => x.outcome === "open").map((x) => `${x.text}\n${x.note}`),
      ].map((s) => s.toLowerCase());
      return {
        earlier,
        run: {
          case: c.id,
          repeat,
          run: r.id,
          status: r.status,
          errorKind: r.errorKind,
          error: r.errorText,
          model: r.model,
          effort: r.effort,
          effortDefault: r.effortDefault,
          models: [...new Set([r.model, ...d.events.map((e) => e.model)].filter((m): m is string => m !== null))],
          startedAt: r.startedAt,
          finishedAt: r.finishedAt,
          minutes: r.finishedAt === null ? null : (r.finishedAt - r.startedAt) / 60_000,
          usage: r.usage,
          coverage: r.summary?.coverage ?? null,
          verify: r.summary?.verify ?? null,
          phases: r.summary?.phases ?? [],
          items: found,
          dropped: (r.summary?.dropped ?? []).map((x) => ({
            path: x.path,
            side: x.side,
            line: x.line,
            lineEnd: x.lineEnd,
            severity: x.severity,
            reason: x.reason,
          })),
          questions: d.items.filter((i) => i.kind === "question").length,
          // Counts only: answers holds text.
          ...(fq && { finderQuestions: { asked: fq.asked, answered: fq.answered, findings: fq.findings, kept: fq.kept } }),
          // Counts only: list holds text.
          ...(fr && {
            finderRisks: { listed: fr.listed, found: fr.found, asked: fr.asked, cleared: fr.cleared, covered: fr.covered, open: fr.open },
          }),
          // Counts only: list holds text.
          ...(ob && {
            obligations: { listed: ob.listed, met: ob.met, deferred: ob.deferred, covered: ob.covered, found: ob.found, open: ob.open },
          }),
          ...(r.summary?.runs !== undefined && { runs: r.summary.runs }),
          ...(r.summary?.whatElse !== undefined && { whatElse: r.summary.whatElse }),
          ...(r.summary?.testPass !== undefined && { testPass: r.summary.testPass }),
          ...(r.summary?.unreadFiles !== undefined && { unreadFiles: r.summary.unreadFiles }),
          ...runFacts(d.events),
          ...(rr && { resolves, answerCloses }),
          // A flag only: the result file keeps the run text out.
          ...(c.expectMention && { mentioned: c.expectMention.some((m) => said.some((s) => s.includes(m.toLowerCase()))) }),
        },
        head,
        base,
      };
    } finally {
      ctx.onJobs(null);
      await jobs.stop();
      settings.close();
    }
  } catch (e) {
    return { run: errorRun(c, repeat, (e as Error).message), head, base };
  } finally {
    if (!ctx.keep) removePathSync(root);
  }
}

function save(file: string, r: EvalResult) {
  writeFileSync(`${file}.tmp`, `${JSON.stringify(r, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

// eval-suite-code-review-2026-12-18.md A12: removes the runs that drop() picks from a result file. The next --resume runs them again and
// removes their calls. Returns the count.
export function dropRuns(file: string, drop: (r: CaseRun) => boolean): number {
  const r = readResult(file);
  const left = r.runs.filter((x) => !drop(x));
  if (left.length < r.runs.length) save(file, { ...r, runs: left });
  return r.runs.length - left.length;
}

export async function main(argv: string[]): Promise<number> {
  // spec.md section 2.13: the reply cases of fixtures/eval/replies.
  if (argv.includes("--replies")) return (await import("./replies")).mainReplies(argv.filter((a) => a !== "--replies"));
  const o = parseOptions(argv);
  if ("error" in o) {
    console.error(`${o.error}\n${USAGE}`);
    return 2;
  }
  let cases: EvalCase[];
  try {
    // eval:local writes MANIFEST.json last, so a failed build gives no set.
    if (o.set === "local" && !existsSync(join(localDir(), "MANIFEST.json")))
      throw new Error(
        "No local set. Build it with bun run eval:local, and point REVIEW_LOOP_EVAL_LOCAL at its folder (docs/eval/local.md).",
      );
    const dir = o.rereview && o.set === "local" ? rereviewDir() : setDir(o.set);
    if (!existsSync(dir))
      throw new Error("The local set has no re-review cases. Build it again with bun run eval:local (docs/eval/local.md).");
    cases = loadCases(o.cases, dir);
    if (o.rereview) {
      const plain = cases.filter((c) => !c.rereview).map((c) => c.id);
      if (o.cases !== "all" && plain.length) throw new Error(`No re-review case: ${plain.join(", ")}.`);
      cases = cases.filter((c) => c.rereview);
      if (!cases.length) throw new Error(`Set ${o.set} has no re-review case. fixtures/eval/README.md gives the case format.`);
    }
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
  const p = evalProfile(o);
  if ("error" in p) {
    console.error(p.error);
    return 2;
  }
  let replay: Context["replay"] = null;
  // A resumed result and a replay keep the names of the stored runs, so all runs of a file, and an arm and its recording, have one input.
  let naming = o.naming ?? NAMING;
  if (o.replayFind) {
    try {
      const rec = readResult(o.replayFind);
      const refused = replayRefusal(rec, o, p.profile);
      if (refused) throw new Error(refused);
      naming = namingOf(rec);
      replay = { dir: callsDir(o.replayFind), heads: new Map(rec.cases.map((c) => [c.id, c.head])) };
    } catch (e) {
      console.error((e as Error).message);
      return 2;
    }
  }
  const overlay: Context["overlay"] = new Map();
  let overlayHash: string | null = null;
  if (o.tasksOverlay) {
    try {
      const text = readFileSync(o.tasksOverlay, "utf8");
      for (const e of tasksOverlay.parse(JSON.parse(text)).cases) overlay.set(`${e.id} ${e.head}`, e.tasks);
      overlayHash = createHash("sha256").update(text).digest("hex").slice(0, 12);
    } catch (e) {
      console.error(`--tasks-overlay: ${(e as Error).message}`);
      return 2;
    }
  }
  if (!o.real && !o.runner) {
    console.log(plan(o, cases, p.profile));
    return 2;
  }

  let saved: EvalResult | null = null;
  if (o.resume) {
    try {
      saved = readResult(o.resume);
    } catch (e) {
      console.error(`--resume: ${(e as Error).message}`);
      return 2;
    }
    if (!replay && o.naming === null) naming = namingOf(saved);
  }

  // claude.ts childEnv gives the environment to the CLI. These variables hold the folder of the set and the name of this script.
  const hidden = naming < 2 ? [] : Object.entries(process.env).filter(([k]) => /^(REVIEW_LOOP_EVAL_|npm_lifecycle_)/i.test(k));
  for (const [k] of hidden) delete process.env[k];
  // The run sets these before any app module reads them. A missed option then still lands in the temp folder, never in the
  // user's data folder or secret store.
  const tmp = mkdtempSync(join(tmpdir(), naming < 2 ? "rl-eval-" : "pr-"));
  process.env.REVIEW_LOOP_DATA_DIR = tmp;
  process.env.REVIEW_LOOP_SECRETS = "memory";
  let jobs: ReviewJobs | null = null;
  let stopping = false;
  const onSigint = () => {
    if (stopping) process.exit(130);
    stopping = true;
    console.error("Stopping after this case. Press Ctrl+C again to quit at once.");
    void jobs?.stop();
  };
  process.on("SIGINT", onSigint);
  try {
    const runner = o.runner ?? undefined;
    // The auth route check of the app: authMethod must be claude.ai (claude.ts).
    const checked = await createClaudeRunner({ command: runner }).check();
    if (!checked.ok) {
      console.error(`The Claude CLI check failed: ${checked.message}`);
      return 1;
    }
    const { commit, dirty } = await checkoutState();
    const profile = p.profile;
    const volume = ((profile as { volume?: Volume }).volume ?? null) as Volume | null;
    const requested = {
      model: profile.model ?? "default",
      effort: profile.effort ?? "default",
      verifier: profile.verifier.mode,
      verifierEffort: verifierEffort(profile),
      // Only a set model, so a result made before this field still resumes. Absent: the verify call runs the main model.
      ...(profile.verifier.model && { verifierModel: profile.verifier.model }),
      // The profile revision does not cover the advisor, so --resume compares these.
      ...(o.advisor && { advisor: o.advisor }),
      ...(o.verifierAdvisor && { verifierAdvisor: o.verifierAdvisor }),
      reviewerMode: profile.reviewer.mode,
      ...(o.replayFind && { replayOf: basename(o.replayFind) }),
      ...(o.notes && { notes: true as const }),
      ...(overlayHash && { tasksOverlay: overlayHash }),
      // resumeRefusal reads an absent value as false: the phase was off by default before Gate G-RK3.
      recheck: o.recheck,
    };
    let result: EvalResult = {
      format: 1,
      createdAt: new Date().toISOString(),
      commit,
      dirty,
      promptVersion: promptVersion(profile),
      profileVersion: o.profileVersion ?? EVAL_PROFILE_VERSION,
      cliVersion: checked.version,
      runner: o.real ? "real" : "fake",
      profile: { ...profile, revision: profileRevision(profile) },
      volume,
      requested,
      set: o.set,
      tolerance: o.set === "local" ? LOCAL_TOLERANCE : 0,
      ...(o.set === "local" && {
        fingerprint: setFingerprint(cases.flatMap((c) => (c.local ? [{ id: c.id, hash: c.local.hash }] : []))),
      }),
      ...(naming > 1 && { naming }),
      ...(o.rereview && { rereview: true }),
      repeat: o.repeat,
      cases: [],
      runs: [],
    };
    let file = join(o.out, `${new Date().toISOString().replace(/[:.]/g, "-")}-${commit}.json`);
    let resumed = "";
    if (o.resume && saved) {
      const ids = cases.map((c) => c.id);
      // A4: when the saved runs record their model, the model that ran decides, so the --model value leaves the revision check too.
      const asRan = ranModels(saved).size
        ? {
            ...result,
            profile: {
              ...result.profile,
              revision: profileRevision({ ...profile, model: (saved.profile.model as string | null) ?? null }),
            },
          }
        : result;
      const refused = resumeRefusal(saved, asRan, ids);
      if (refused) {
        console.error(refused);
        return 2;
      }
      const last = saved.resumes?.at(-1) ?? saved;
      if (last.commit !== commit || last.dirty !== dirty)
        console.log(
          `Warning: the saved result ran at commit ${last.commit}${last.dirty ? " (uncommitted changes)" : ""}. This run continues it at commit ${commit}${dirty ? " (uncommitted changes)" : ""}.`,
        );
      if (last.cliVersion !== checked.version)
        console.log(`Warning: the saved result ran CLI ${last.cliVersion}. This run continues it with CLI ${checked.version}.`);
      const kept = saved.runs.filter(keptRun);
      result = {
        ...saved,
        resumes: [...(saved.resumes ?? []), { commit, dirty, cliVersion: checked.version, at: new Date().toISOString() }],
        repeat: o.repeat,
        cases: saved.cases.filter((c) => ids.includes(c.id)),
        runs: kept,
      };
      file = o.resume;
      // The calls of each run that does not stay go, also the calls of a cut run with no entry. Its next run records them again.
      const pairs = new Set(kept.map((r) => `${r.case}\n${r.repeat}`));
      mkdirSync(callsDir(file), { recursive: true });
      for (const f of readdirSync(callsDir(file))) {
        const m = /^(.*)-(\d+)-(?:\d+|recheck)\.json$/.exec(f);
        if (m && !pairs.has(`${m[1]}\n${m[2]}`)) rmSync(join(callsDir(file), f), { force: true });
      }
      save(file, result);
      const dropped = saved.runs.length - kept.length;
      resumed = `Resume: ${kept.length} of ${cases.length * o.repeat} runs are done.${dropped ? ` It drops ${count(dropped, "saved run")} that did not finish or hit the usage limit.` : ""}`;
    } else {
      mkdirSync(o.out, { recursive: true });
      mkdirSync(callsDir(file));
    }
    const info = new Map<string, EvalCaseInfo>(result.cases.map((c) => [c.id, c]));
    const ctx: Context = {
      tmp,
      runner,
      // The fake CLI reaches no documentation server. A real run lists their tools as the app does.
      listTools: o.real ? undefined : stubListTools,
      profiles: p.list,
      profile: profile.id,
      keep: o.keep,
      onJobs: (j) => {
        jobs = j;
      },
      bundles: new Map(),
      rereview: o.rereview,
      recheck: o.recheck,
      verifierAdvisor: o.verifierAdvisor,
      notes: o.notes,
      calls: callsDir(file),
      replay,
      naming,
      overlay,
    };
    console.log(
      `Eval: set ${o.set}${o.rereview ? " (re-reviews)" : ""}, ${count(cases.length, "case")} x ${o.repeat}, ${profileText(o)}, model ${requested.model}, effort ${requested.effort}, reviewer mode ${requested.reviewerMode}, verifier ${requested.verifier}, verifier effort ${requested.verifierEffort}${requested.verifierModel ? `, verifier model ${requested.verifierModel}` : ""}, prompt version ${result.promptVersion}, CLI ${checked.version}.`,
    );
    if (requested.replayOf)
      console.log(`Replay: the finder and salvage calls come from ${requested.replayOf}. The verify calls run the CLI.`);
    console.log(
      o.notes
        ? `PR notes: on. Cases with a note: ${cases.filter((c) => c.note?.trim()).length} of ${cases.length}.`
        : "PR notes: off. Each run has an empty note.",
    );
    if (overlayHash) console.log(`Task rows: the overlay ${overlayHash} gives ${overlay.size} case heads.`);
    console.log(runSetup(profile));
    if (o.real) console.log(WARNING);
    if (resumed) console.log(resumed);
    const total = cases.length * o.repeat;
    const name = (id: string) => (o.ordinals ? `case ${cases.findIndex((c) => c.id === id) + 1}` : id);
    const done = new Set(result.runs.map((r) => `${r.case}\n${r.repeat}`));
    const ran = o.resume ? ranModels(result) : new Set<string>();
    let n = 0;
    for (let repeat = 1; repeat <= o.repeat && !stopping; repeat++)
      for (const c of cases) {
        if (stopping) break;
        n++;
        if (done.has(`${c.id}\n${repeat}`)) continue;
        const { run, head, base, earlier } = await runCase(c, repeat, ctx);
        if (ran.size && run.model && !ran.has(run.model)) {
          console.error(
            `Refused: --resume: the saved result ran model ${[...ran].join(", ")}, but this run ran ${run.model}. The file keeps the saved runs.`,
          );
          return 2;
        }
        if (!info.has(c.id) && head && (earlier || !o.rereview)) {
          info.set(c.id, caseInfo(c, base, head, earlier));
          result.cases = [...info.values()];
        }
        result.runs.push(run);
        save(file, result);
        const s = info.has(c.id) ? score({ ...result, runs: [run] }).cases[c.id] : undefined;
        const counted = mustFind(c, result.volume).length;
        const recall = counted === 0 ? "no seeded bug" : s?.recall ? `${Math.round(s.recall.mean * counted)}/${counted} bugs` : "no score";
        const time = run.minutes === null ? "" : `, ${run.minutes.toFixed(1)} min`;
        const shown = run.items.filter((i) => i.group === "main").length;
        // The skipped and unavailable lines of each run. judge.ts: only the lines that the app adds make a run incomplete.
        const cov = run.coverage ?? null;
        const gaps = cov
          ? (["skipped", "unavailable"] as const)
              .map((k) => (!cov[k].length ? "" : o.ordinals ? `, ${cov[k].length} ${k}` : `\n    ${k}: ${cov[k].join("; ")}`))
              .join("")
          : "";
        const error = !run.error ? "" : o.ordinals ? " (an error: the result file holds it)" : ` (${run.error})`;
        const mention = run.mentioned === undefined ? "" : `, mention ${run.mentioned ? "yes" : "no"}`;
        console.log(`[${n}/${total}] ${name(c.id)} #${repeat}: ${run.status}${time}, ${shown} shown, ${recall}${mention}${error}${gaps}`);
      }
    console.log(`\n${summaryText(result, score(result), name)}\nResult: ${file}`);
    return stopping ? 130 : 0;
  } catch (e) {
    console.error(`The eval failed: ${(e as Error).stack ?? e}`);
    return 1;
  } finally {
    process.off("SIGINT", onSigint);
    Object.assign(process.env, Object.fromEntries(hidden));
    if (!o.keep) removePathSync(tmp);
    else console.log(`Kept the temp folders in ${tmp}.`);
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
