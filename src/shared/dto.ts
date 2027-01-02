// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// API request and response shapes shared by server and UI.
import { z } from "zod";
import type { BuildCounts, BuildState, BuildStatus } from "./build";
import type { ProofState, Verdict } from "./outcome";
import { TITLE_FORMAT_MAX, titleFormatError } from "./pr-title";
import {
  type Anchor,
  type AnchoredFinding,
  type Basis,
  type Carried,
  type DescribeResult,
  type DiffKind,
  type DiscussRecord,
  type DiscussResult,
  type DiscussVerdict,
  type FixedMark,
  type FixNote,
  type Judgement,
  MAX_DISCUSS_MESSAGES,
  MAX_FIX_EDITS,
  MAX_FIX_ITEMS,
  MAX_PR_DESCRIPTION,
  MAX_PR_TITLE,
  MAX_QUESTION,
  MAX_REPLY_THREADS,
  NOTE_TEXT_MAX,
  type Overtaken,
  type PlanChange,
  type Question,
  type ReplyPayload,
  type SessionMark,
  type Severity,
  type ShownExplain,
  type Side,
  severities,
  type ValidatedResult,
  type WithdrawnMark,
} from "./review";
import type { RunCut, RunErrorKind, RunEvent, RunStatus } from "./run-log";
import {
  ALLOW_CHOICES,
  ALLOW_MAX,
  ALLOW_PATTERN_MAX,
  ALLOW_REQUESTS_MAX,
  type AllowEntry,
  type AllowRequest,
  ASK_NOTE_MAX,
  type AskState,
  allowId,
  allowProposal,
  BASH_TIMEOUT_MAX_SEC,
  BUILDS_AT_ONCE_CAP,
  CI_PASTE_MAX,
  type CommandProposal,
  commandId,
  type ExternalKind,
  type ExternalOwner,
  type ExternalState,
  FAILURE_TAIL,
  FOUND_COMMANDS_MAX,
  type FoundItem,
  INTERVIEW_QUESTIONS,
  JIRA_KEY,
  MAX_INSTRUCTION,
  MAX_OPEN_CAP,
  type PartKind,
  type PartState,
  PLAN_REVIEWS,
  type PlanCheck,
  type PlanProblem,
  PREFIX_MAX,
  PREFIXES_MAX,
  type QuestionSource,
  type RepoAccess,
  type RepoRole,
  RUN_LIMITS,
  type RunLimits,
  runLimitOk,
  SHELL_MODES,
  type ShellMode,
  type SizeSource,
  type SpecResult,
  START_MODES,
  type StartMode,
  type StepDetail,
  type StepKind,
  type StepState,
  SUBTASK_PARTS_MAX,
  SUBTASKS_READ,
  TASK_DOCS,
  TASK_ENDS,
  TASK_SIZES,
  type TaskBlocked,
  type TaskCommand,
  type TaskDoc,
  type TaskEnd,
  type TaskEventKind,
  type TaskRunKind,
  type TaskSettings,
  type TaskSize,
  type TaskState,
  TEST_GLOB_MAX,
  TEST_GLOBS_MAX,
  taskCommand,
  taskNoteOver,
  textBytes,
} from "./task";
import type { ExcerptLine, IncompleteReason, Reviewer, Role, User } from "./types";

export type { ExcerptLine };

export const taskSources = ["branch", "title", "description"] as const;

export type TaskSource = (typeof taskSources)[number];

// WP2 safety caps. The worker compiles the pattern, so a syntax check needs the worker too.
export const MAX_TASK_RULES = 20;
export const MAX_PATTERN = 200;

export const taskRuleInput = z.object({
  source: z.enum(taskSources),
  pattern: z.string().min(1).max(MAX_PATTERN),
  // Allowed parts before the dash. Absent: every key.
  keys: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
});

export type TaskRule = z.infer<typeof taskRuleInput>;

// timedOut: the rule ran past the budget. Sync skips it until the user edits it.
export type TaskRuleDto = TaskRule & { timedOut: boolean };

export const MAX_NOTE = 20_000;
export const MAX_PROFILES = 20;
// Seconds between sync cycles.
export const CHECK_CHOICES = [30, 60, 120, 300, 600, 900] as const;

const profileId = z.string().regex(/^[a-z0-9-]{1,40}$/);

export const MAX_PROFILE_SKILLS = 200;
// A Claude Code skill: "<skill>" in the user skills folder, or "<plugin>:<skill>". Each part is a folder name.
export const skillId = z.string().regex(/^(?:[A-Za-z0-9][A-Za-z0-9._-]{0,63}:)?[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);

// GET /api/skills. version: the plugin version.
export type SkillDto = { id: string; name: string; description: string; source: "user" | "plugin"; version?: string };
const NOT_FOUND = "it is not found";
// The start error for an always-use skill that a run cannot get. The brief shows the same text.
export const alwaysSkillError = (id: string, reason = NOT_FOUND) =>
  `Skill ${id} is marked Always use, but ${reason}. ${reason === NOT_FOUND ? "Enable the plugin again" : "Fix the skill folder"}, or remove the Always use mark in Settings > Review profiles.`;

export const MAX_PROFILE_MCP = 10;
export const MAX_MCP_TOOLS = 100;
// A server or tool name goes into CLI flags as mcp__<server>__<tool>. src/server/review/claude.ts NAME has the same characters.
export const mcpName = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
// A server ID: the name of a user server, or <plugin>:<server> for a server of an enabled plugin. The plugin part is a skillId part.
export const mcpServerId = z.string().regex(/^(?:[A-Za-z0-9][A-Za-z0-9._-]{0,63}:)?[A-Za-z0-9_-]{1,128}$/);
// One server of the user's Claude config or of an enabled plugin, and the tools that a run may call.
export const mcpPick = z.object({
  server: mcpServerId,
  tools: z
    .array(mcpName)
    .max(MAX_MCP_TOOLS)
    .transform((l) => [...new Set(l)]),
});
export type McpPick = z.infer<typeof mcpPick>;

// The status of a claude.ai connector in Claude Code (Agent SDK McpServerStatus). The app reads another value as failed.
export const MCP_CONNECTOR_STATUSES = ["connected", "needs-auth", "failed", "pending", "disabled"] as const;
export type McpConnectorStatus = (typeof MCP_CONNECTOR_STATUSES)[number];
// GET /api/mcp-servers and POST /api/mcp-connectors. It never holds the URL, headers, command, args, or env of a server, or the
// URL or ID of a connector. name: the server ID. plugin: the plugin name of a plugin server. label and status: a claude.ai connector.
export type McpServerDto = {
  name: string;
  transport: "stdio" | "http" | "sse";
  source: "user" | "plugin" | "claudeai";
  plugin?: string;
  label?: string;
  status?: McpConnectorStatus;
};
// POST /api/mcp-servers/:name/tools. A hint is null when the server does not say.
export type McpToolDto = { name: string; description: string; readOnlyHint: boolean | null; destructiveHint: boolean | null };
// POST /api/mcp-connectors (docs/plans/review-v2/claude-connectors.md D3). label: the Claude Code name, "claude.ai <Name>". tools:
// only a connected connector has tools.
export type McpConnectorDto = McpServerDto & {
  transport: "http";
  source: "claudeai";
  label: string;
  status: McpConnectorStatus;
  tools: McpToolDto[];
};
// blocked: the server marks the tool as able to change data. No run allows it. unmarked: no readOnlyHint. The user must confirm it.
export type McpToolSafety = "blocked" | "unmarked" | "readOnly";
export const mcpToolSafety = (t: Pick<McpToolDto, "readOnlyHint" | "destructiveHint">): McpToolSafety =>
  t.destructiveHint === true || t.readOnlyHint === false ? "blocked" : t.readOnlyHint === true ? "readOnly" : "unmarked";

// The --effort choices of Claude Code 2.1.295 without "ultracode" (code.claude.com/docs/en/cli-reference).
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];
// A model alias such as opus, or a full model ID such as claude-opus-5-5 or opus[1m]. It goes into argv, so it never starts with "-".
export const modelName = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,199}$/);
// code.claude.com/docs/en/advisor.md, "Choose an advisor model": the model families from the lowest rank to the highest. An alias names
// its family, and a full model ID holds the family name.
const FAMILIES = ["haiku", "sonnet", "opus", "fable"] as const;
const familyRank = (model: string) => FAMILIES.findIndex((f) => new RegExp(`(^|[^a-z])${f}([^a-z]|$)`, "i").test(model));
// The problem of an advisor choice, or null. mains: the --model values of the profile runs. null is the user's default, which the app
// does not know. docs/plans/review-v2/advisor.md: Haiku cannot be an advisor, and the advisor must rank at or above the main model.
// shortcut: the check compares families only. The docs accept a few lower-family advisors of a newer version, such as Sonnet 5.5 for
// an Opus 4.7 main model. Compare versions when users ask for such a pair.
export function advisorProblem(advisor: string | null, mains: (string | null)[]): string | null {
  if (!advisor) return null;
  const a = familyRank(advisor);
  if (FAMILIES[a] === "haiku") return "A Haiku model cannot be an advisor.";
  const above = a < 0 ? undefined : mains.find((m) => m && familyRank(m) > a);
  return above ? `The advisor ranks below the model ${above}. Pick an advisor at or above it.` : null;
}
// auto: a review run gets rl-reviewer only for a large change (catalog.ts delegation). always: the main agent splits the changed files
// across rl-reviewer calls. off: no rl-reviewer.
export const REVIEWER_MODES = ["auto", "always", "off"] as const;
export type ReviewerMode = (typeof REVIEWER_MODES)[number];
// null model or effort: no flag and no agent field, so Claude Code uses its own default.
export const reviewerSetup = z.object({
  model: modelName.nullable().default(null),
  effort: z.enum(EFFORTS).nullable().default(null),
  mode: z.enum(REVIEWER_MODES).default("auto"),
});
export type ReviewerSetup = z.infer<typeof reviewerSetup>;
export const DEFAULT_REVIEWER: ReviewerSetup = { model: null, effort: null, mode: "auto" };

// docs/plans/review-v2/spec.md sections 1.2 to 1.4: the check sections of the finder prompt, the volume, and the verify phase.
export const MODULE_IDS = ["security", "concurrency", "performance", "tests", "api", "docs", "simplify", "rules", "intent"] as const;
export type ModuleId = (typeof MODULE_IDS)[number];
// Opt-in, except "show-unsure" and "test-pass": the shipped Review profile has them from PROFILES_VERSION 11 and 13. "obligations": docs/plans/review-v2/obligations.md WP-OB1. "stack":
// docs/plans/review-v2/stacked-prs.md WP-SK1. "submodules": docs/plans/review-v2/submodule-prs.md WP-SM2. "twice":
// docs/plans/review-v2/thorough-review.md WP-T1a.
// "lists2": docs/plans/review-v2/language-checks.md WP-LC2, hidden. "spec-focus": the miss analysis of 2026-11-28
// (docs/plans/review-v2/review-ledger.md). "show-unsure": docs/eval/results.md, section "2026-11-29 next variants".
// "blind-spots": docs/plans/review-v2/research/blind-spots-2026-12-08.md section 8.
// "request-scope": docs/plans/review-v2/tests-and-docs.md section 3, a hidden verify-only variant.
// "judge-proof": docs/plans/judge-comments.md, hidden. It changes only the fix and session runs. Reply runs always have its lines.
// "build-record": docs/plans/review-v2/build-record.md, hidden. It changes only the comment runs of a task part. A reply run on a PR
// of a live task part always has the record (probe G-BR-P).
// "test-pass": docs/plans/review-v2/test-pass.md. One more finder run for the changed tests.
// A retired name ("signal", "order", "rules2", "rereview-strict", "preexisting", "risk-check", "broad", "verify2", "security2",
// "security2-verify", "refute-issue", "runs3", "callers", "classes", "parts", "minor-fold", "codegraph", "second-look", "lenses3",
// "verify-scope", "git-history", "style55", "recheck", "recheck-plain", "architecture", "handoff", "line-history", "twice-small",
// "verify-first", "what-else") drops on read. The retired trial module "failures" drops on read too. Prompt 2.9 ships "preexisting" and
// "risk-check" as defaults.
export const VARIANTS = [
  "blind-spots",
  "build-record",
  "judge-proof",
  "lists2",
  "obligations",
  "request-scope",
  "show-unsure",
  "spec-focus",
  "stack",
  "submodules",
  "test-pass",
  "twice",
] as const;
export type Variant = (typeof VARIANTS)[number];
// The switches that turn another switch off. src/server/review/catalog.ts and the profile editor both read this table.
export const BLOCKED_BY: Partial<Record<Variant, readonly Variant[]>> = { "test-pass": ["twice"] };
// The switches of list that turn v off. Empty: v is off in list, or nothing blocks it.
export const blockersOf = (v: Variant, list: readonly Variant[]): Variant[] =>
  list.includes(v) ? (BLOCKED_BY[v] ?? []).filter((b) => list.includes(b)) : [];
export const VOLUMES = ["quiet", "balanced", "thorough"] as const;
export type Volume = (typeof VOLUMES)[number];
export const VERIFIER_MODES = ["on", "off"] as const;
// docs/plans/review-v2/spec.md section 1.8: what the app does with a refuted finding. demote: it stays in the list, last in its group.
export const VERIFIER_OUTCOMES = ["hide", "demote"] as const;
export type VerifierOutcome = (typeof VERIFIER_OUTCOMES)[number];
// null model: the profile model. null effort: medium. outcome: absent means hide. The parse drops hide, so stored profiles and their
// revisions stay as before.
export const verifierSetup = z.object({
  mode: z.enum(VERIFIER_MODES).default("on"),
  model: modelName.nullable().default(null),
  effort: z.enum(EFFORTS).nullable().default(null),
  outcome: z
    .enum(VERIFIER_OUTCOMES)
    .transform((v) => (v === "demote" ? v : undefined))
    .optional(),
});
export type VerifierSetup = z.infer<typeof verifierSetup>;
export const DEFAULT_VERIFIER: VerifierSetup = { mode: "on", model: null, effort: null };

// prompt: the profile part of both agent prompts. docs: the run gets the documentation servers.
// skills: the run gets a copy of each skill in ./skills. Absent in profiles saved before skills existed.
// mcp: servers of the user's Claude config with the chosen tools. Absent in profiles saved before this field existed.
// model, effort: --model and --effort of every run of the profile. reviewer: the rl-reviewer agent of review runs. Absent in older profiles.
// advisor: --advisor of every run of the profile. null: off. Absent in older profiles.
// advisorInReviews: false, the review runs of a PR get no advisor (docs/plans/review-v2/advisor.md). Absent before PROFILES_VERSION 12.
// alwaysSkills: chosen skills that every run reads first. A run does not start without them. Absent in older profiles.
// languageChecks: review runs get the checklists for the languages of the change. Absent in older profiles.
// jiraFamily: runs of the profile add the parent and the sub-tasks of each fetched Jira issue to task.md. Absent in older profiles.
// waitJira: a PR run waits for the Jira task text and stops without it (jira-wait-attachments.md section 2). Absent in older profiles.
// modules, volume, verifier: absent in profiles saved before PROFILES_VERSION 5. A module ID that this version does not know drops.
// variants: absent in older profiles. A variant name that this version does not know drops. The list keeps the VARIANTS order.
export const profilePrompt = z.string().trim().min(1).max(MAX_NOTE);
export const profileInput = z
  .object({
    id: profileId,
    name: z.string().trim().min(1).max(60),
    note: z.string().trim().max(200),
    prompt: profilePrompt,
    explain: z.boolean(),
    docs: z.boolean(),
    languageChecks: z.boolean().default(false),
    jiraFamily: z.boolean().default(false),
    waitJira: z.boolean().default(false),
    maxTurns: z.number().int().min(2).max(2000),
    skills: z
      .array(skillId)
      .max(MAX_PROFILE_SKILLS)
      .default([])
      .transform((l) => [...new Set(l)]),
    alwaysSkills: z
      .array(skillId)
      .max(MAX_PROFILE_SKILLS)
      .default([])
      .transform((l) => [...new Set(l)]),
    mcp: z
      .array(mcpPick)
      .max(MAX_PROFILE_MCP)
      .default([])
      .refine((l) => new Set(l.map((m) => m.server)).size === l.length, "Each MCP server can occur only once."),
    model: modelName.nullable().default(null),
    effort: z.enum(EFFORTS).nullable().default(null),
    advisor: modelName.nullable().default(null),
    advisorInReviews: z.boolean().default(true),
    reviewer: reviewerSetup.default(() => ({ ...DEFAULT_REVIEWER })),
    modules: z
      .array(z.enum(MODULE_IDS).nullable().catch(null))
      .max(50)
      .default([])
      .transform((l) => [...new Set(l.filter((m) => m !== null))]),
    volume: z.enum(VOLUMES).default("balanced"),
    verifier: verifierSetup.default(() => ({ ...DEFAULT_VERIFIER })),
    variants: z
      .array(z.enum(VARIANTS).nullable().catch(null))
      .max(20)
      .default([])
      .transform((l) => VARIANTS.filter((v) => l.includes(v))),
  })
  .refine((p) => p.alwaysSkills.every((id) => p.skills.includes(id)), {
    message: "Each always-use skill must be a chosen skill.",
    path: ["alwaysSkills"],
  });
export type ProfileInput = z.infer<typeof profileInput>;

export const profileList = z
  .array(profileInput)
  .min(1)
  .max(MAX_PROFILES)
  .refine((l) => new Set(l.map((p) => p.id)).size === l.length, "Profile IDs must be unique.");

export const settingsInput = z.object({
  baseUrl: z.string().trim().min(1),
  // Absent or empty keeps the stored token. A new origin needs a token.
  token: z.string().trim().optional(),
  // Absent or empty means no CA file.
  caFile: z.string().trim().optional(),
  notifications: z.boolean().optional(),
  // Absent keeps the stored value.
  markAi: z.boolean().optional(),
  // Absent keeps the stored value.
  markSeverity: z.boolean().optional(),
  // Absent keeps the stored rules.
  taskRules: z.array(taskRuleInput).max(MAX_TASK_RULES).optional(),
  // Absent keeps the stored template. Empty clears it.
  taskLink: z.string().trim().max(2048).optional(),
  // Absent keeps the stored value.
  checkSeconds: z
    .number()
    .refine((n) => (CHECK_CHOICES as readonly number[]).includes(n))
    .optional(),
  // Absent keeps the stored profiles. null restores the shipped profiles. The advisor rule applies to a save only, so a stored list
  // always reads back.
  profiles: profileList
    .superRefine((l, ctx) => {
      for (const [i, p] of l.entries()) {
        const message = advisorProblem(p.advisor, [p.model, p.verifier.model]);
        if (message) ctx.addIssue({ code: "custom", message: `${p.name}: ${message}`, path: [i, "advisor"] });
      }
    })
    .nullable()
    .optional(),
  // Absent keeps the stored value. docs/plans/session-consult.md part C: while it is off, the app reads no transcript.
  sessions: z.boolean().optional(),
  // Absent keeps the stored value. part-session.md section 9.4: on, a new usage reason starts armed.
  usageResume: z.boolean().optional(),
  // Absent keeps the stored value. Off records the company AI policy acknowledgement for task attachments.
  askAttachments: z.boolean().optional(),
  // Absent keeps the stored value. On needs askAttachments off. askAttachments on turns it off.
  autoAttachments: z.boolean().optional(),
  // Absent keeps the stored value. Off: a new plan gets no plan check run (spec.md section 6.22.10).
  taskPlanCheck: z.boolean().optional(),
  // Absent keeps the stored value. On: the PR texts start when a part build ends (pr-texts-per-repo.md section 2.4).
  taskPrTexts: z.boolean().optional(),
  // Absent keeps the stored list (docs/plans/review-v2/spec.md section 6.16.1).
  taskBranchPrefixes: z.lazy(() => branchPrefixList).optional(),
  // Absent keeps the stored limits. A given key replaces its stored value.
  runLimits: z.lazy(() => runLimitsInput).optional(),
});

export type SettingsInput = z.infer<typeof settingsInput>;

export type TokenStorage = "os" | "memory";

// Never holds the token.
export type SettingsDto = {
  baseUrl: string | null;
  user: string | null;
  tokenStored: boolean;
  tokenStorage: TokenStorage;
  caFile: string | null;
  notifications: boolean;
  markAi: boolean;
  markSeverity: boolean;
  taskRules: TaskRuleDto[];
  taskLink: string | null;
  checkSeconds: number;
  // With prompts. Meta lists them without.
  profiles: ProfileInput[];
  // The current shipped profiles. The editor shows and resets the edited fields of a profile with a shipped ID.
  shippedProfiles: ProfileInput[];
  // By shipped profile ID: the edited fields, and the edited fields whose shipped value changed after the edit.
  profileEdits: Record<string, { fields: string[]; newer: string[] }>;
  // baseUrl: null when Jira is not connected.
  // email: the Atlassian account email of Jira Cloud. null for Server/Data Center.
  jira: { baseUrl: string | null; caFile: string | null; email: string | null; tokenStored: boolean };
  // The CI server (part-session.md section 2.15). baseUrl: null when it is not connected.
  jenkins: { baseUrl: string | null; user: string | null; caFile: string | null; tokenStored: boolean };
  // The opt-in of "Ask your session" (docs/plans/session-consult.md part C). Default off.
  sessions: boolean;
  // "Resume by itself after a usage limit" (ps4-plan.md section 0). Default off.
  usageResume: boolean;
  // Ask the company AI policy question before a task attachment is included in runs. Default on.
  askAttachments: boolean;
  // "Include Jira attachments in pull request runs" (jira-wait-attachments.md section 3). Default off.
  autoAttachments: boolean;
  // "Check each plan with a second Claude run" (spec.md section 6.22.9). Default on.
  taskPlanCheck: boolean;
  // "Write the PR texts when the build ends" (pr-texts-per-repo.md section 2.4). Default off.
  taskPrTexts: boolean;
  // spec.md section 6.16.1: Settings > Tasks "Branch prefixes".
  taskBranchPrefixes: string[];
  // The run limits of Settings > App "Run limits" and Settings > Tasks, with the default for each unset key.
  runLimits: RunLimits;
};

export type ApiError = { error: string };

// Values of sync_checkpoint.incomplete_reason. "gap": a comment is absent from complete activities, but its GET returns 200.
export type CheckpointReason = IncompleteReason | "gap";

export type CheckpointDto = { lastCompleteAt: number | null; reason: CheckpointReason | null; error: string | null };

// offline: no request reached the server. auth: 401, paused until the settings change. unconfigured: no settings or no token, paused.
// error: a local failure; a CA file error pauses until the settings change.
export type SyncState = "idle" | "ok" | "offline" | "auth" | "unconfigured" | "error";

export type SyncStatus = {
  running: boolean;
  state: SyncState;
  // Local clock in ms: the start of the last cycle that ended "ok".
  lastCompleteAt: number | null;
  // Local clock in ms. null while a cycle runs or polling is paused.
  nextAt: number | null;
  error: string | null;
};

// The inbox reason of a row. views.ts GROUPS maps each one to a list group. "triage" needs review drafts (M2).
export type Group = "your" | "triage" | "review" | "commits" | "comments" | "waiting" | "quiet" | "closed";

// The thread that the row opens at. msg: the first unread message, else the newest live message.
// author and snippet come from the newest live message. author: the display name, else the slug.
export type Cause = { thread: number; msg: number; author: string; snippet: string };

export type PrTask = { key: string; source: TaskSource; url: string | null };

// docs/plans/ci-builds.md, Layer A: the Bitbucket build status of the synced source head. builds: at most 10, failed first, then in
// progress; null when the list read failed. readAt: ms of the read that saw the last change. A field of this type is null before the first
// read, and when the stored read has another head than the synced source head.
export type BuildDto = { head: string; state: BuildState; counts: BuildCounts; builds: BuildStatus[] | null; readAt: number };

// Metadata fields are null for a PR followed by URL until its first sync cycle.
export type PrRow = {
  id: number;
  project: string;
  repo: string;
  prId: number;
  title: string | null;
  authorSlug: string | null;
  authorName: string | null;
  role: Role | null;
  state: string | null;
  status: string | null;
  sourceBranch: string | null;
  targetBranch: string | null;
  webUrl: string | null;
  // The branch pages on the forge. The source branch of a PR from a fork is in the fork. null until a sync cycle gets them.
  sourceBranchUrl: string | null;
  targetBranchUrl: string | null;
  // The user page of the author on the forge (plan pr-view-v4 N2). null until a sync cycle gets it, or when it has another origin.
  authorUrl: string | null;
  // The server has the source and the target head. A run needs both (jobs.ts).
  synced: boolean;
  // Empty until the first sync cycle that writes the PR.
  // login: null for reviewers stored before the username was kept.
  reviewers: (Omit<Reviewer, "login"> & { login: string | null })[];
  onDashboard: boolean;
  followed: boolean;
  // Local clock in ms. null for every row of GET /api/prs.
  archivedAt: number | null;
  // 0 for an unfollowed PR.
  unread: number;
  group: Group;
  // The count of threads where it is my turn (src/shared/turn.ts).
  yourTurn: number;
  // The count of threads whose current open reply draft would post and is out of date or resolved since (src/shared/stale.ts).
  staleDrafts: number;
  // The drafts, questions, and reply drafts that wait for a decision: the N of "Check N drafts" (src/server/inbox/to-check.ts).
  // staleDrafts and toCheck leave out the reply drafts that a live task takes (PrDetail.task).
  toCheck: number;
  cause: Cause | null;
  // ms: the newest live message of the longest-waiting "wait" thread. null without a "wait" thread.
  waitSince: number | null;
  // ms: the last POST /api/prs/:id/seen. null before the first visit.
  seenAt: number | null;
  // D9: rule order, deduped, at most 10.
  tasks: PrTask[];
  // spec.md section 6.12, Inbox: the live task of a task PR (server/tasks/task-pr.ts liveTaskPart). null: no live task. part: the
  // number of the code part, null for the spec PR. parts: the count of code parts. status: shared/task-status.ts rowStatus of the task.
  taskLine: { task: number; key: string; part: number | null; parts: number; status: string; needsYou: boolean } | null;
  // ms: the newest of the PR update and the comment updates.
  lastActivity: number;
  checkpoint: CheckpointDto | null;
  build: BuildDto | null;
  // The newest review run ended with a result and the source head moved since (web/review/model.ts rereviewState). null: no re-review.
  // commits: the PR commits after the head of that run. null: the stored commit list does not hold that head.
  rereview: { commits: number | null } | null;
  // review-queue.md D14: the PR is open and has both heads, and no review runs or has a result at the current head. For the PR of another
  // person, your review must be due too. kind: "review" when no review run has a result, else "rereview". The re-review route can still
  // refuse (rereview). taskReviewed: the own review of the live task of the PR ended with a result at the current head.
  toReview: { kind: "review" | "rereview"; taskReviewed: boolean } | null;
};

// WP4 fills the optional forge fields below. The detail renders each part only when its field is present.
// type: the change type from the forge, for example ADD, MODIFY, DELETE, MOVE. srcPath: the old path of a moved or copied file.
export type ChangedFile = { path: string; srcPath: string | null; type: string };
// author: the display name. at: ms. Newest first.
export type CommitDto = { hash: string; message: string; author: string; at: number };

// A deleted comment (D8) has text null and is never unread.
export type CommentDto = {
  id: number;
  version: number;
  parentId: number | null;
  rootId: number;
  authorSlug: string;
  authorName: string | null;
  // null for comments stored before the username was kept.
  authorLogin: string | null;
  text: string | null;
  anchor: unknown;
  threadResolved: boolean;
  // Root comments of resolved threads only, when the forge sent them (integration-check.md U56).
  resolver?: User;
  resolvedAt?: number;
  createdAt: number;
  updatedAt: number;
  unread: boolean;
  deleted: boolean;
  // Root comments of inline threads only.
  excerpt?: ExcerptLine[];
  task?: "open" | "done";
  // The app posted this comment: "run" from a review finding or question, "draft" from a reply draft, "reply" from the reply composer.
  posted?: "run" | "draft" | "reply";
  // Root comments of inline threads only: ms of the sync that saw the anchor turn orphaned. Absent: not orphaned, or orphaned at first sight.
  orphanedAt?: number;
};

// sourceHead: the source head of the last sync. null before the first sync. task: the live task part of the PR (AC-B397), with the
// task_part ID as part. null: no live task part, or the main PR of the part ended (server/tasks/task-pr.ts commentPart). takes: the threads whose replies only the Task view edits and posts, and the count that
// waits for you there (server/tasks/task-pr.ts takenThreads). null: the task takes no comment of this PR. read: the linked repositories (linked-repos.md section 8).
// reviewedHead: the source head of your last review, from your posted review comments and your verdict (docs/plans/diff-since-review.md
// section 3). null: an own PR, or no such review. The value can equal sourceHead.
// "Description may be out of date" on an own open PR. commits: the source head moved past the head that the posted description was
// written for; text is "". ask: a task comment run found a reviewer request about the PR text; text holds it.
export type DescriptionStale = { why: "commits" | "ask"; text: string };

export type PrDetail = {
  pr: PrRow;
  description: string | null;
  sourceHead: string | null;
  reviewedHead: string | null;
  descriptionStale: DescriptionStale | null;
  comments: CommentDto[];
  files?: ChangedFile[];
  commits?: CommitDto[];
  task: { id: number; key: string; part: number; takes: { threads: number[]; waits: number } | null } | null;
  read: PrReadRepoDto[];
};

export type FollowState = { id: number; followed: boolean; archivedAt: number | null };

export type ClaimedEvent = {
  id: number;
  pr: number;
  kind:
    | "comment_new"
    | "commits_pushed"
    | "reviewer_added"
    | "draft_stale"
    | "build_failed"
    | "build_passed"
    | "run_finished"
    | "run_failed";
  ref: string;
  createdAt: number;
  // true: the event came after a sync gap of more than 2 check intervals. Show one summary per PR.
  digest: boolean;
  project: string;
  repo: string;
  prId: number;
  title: string | null;
  // run_finished and run_failed only: the run of ref. null: the run row is gone.
  run?: ClaimedRun | null;
};

// rereview: the run has a base run. findings: the open findings, as RunDto counts them. kind judge: the end of a Judge comments chain
// (docs/plans/judge-panel.md WP5). Its status is failed without a verdict, and incomplete when the last step gave no result.
// judge.fixes: the comments with proposed edits. judge.decide: the other comments that still wait for the user.
// made: the reply drafts of a reply run with their revisions and without "No reply needed", or the comments and findings with a proposed edit of a fix run.
export type ClaimedRun = {
  kind: "review" | "explain" | "judge" | "reply" | "fix" | "ask" | "discuss" | "describe";
  rereview: boolean;
  status: RunStatus;
  findings: number;
  error: string | null;
  judge?: { fixes: number; decide: number };
  made?: number;
};

// A task event (spec.md section 6.13). text: the status of the task list at claim time for a wait, else the sentence of the event.
export type ClaimedTaskEvent = {
  id: number;
  task: number;
  kind: TaskEventKind;
  createdAt: number;
  key: string;
  title: string;
  text: string;
};

export type Claimed = ClaimedEvent | ClaimedTaskEvent;

const positiveInt = z.number().int().positive();
const version = z.number().int().nonnegative();

export const readInput = z.object({
  pr: positiveInt,
  items: z.array(z.object({ id: positiveInt, version })).max(10_000),
});
export const followInput = z.object({ followed: z.boolean() });
export const archiveInput = z.object({ archived: z.boolean() });
// BRIEF section 9 backlog: the review status of the token user. UNAPPROVED clears it.
export const reviewStatusInput = z.object({ status: z.enum(["APPROVED", "NEEDS_WORK", "UNAPPROVED"]) });
export type ReviewStatusResult = { id: number; status: string | null };
export const followUrlInput = z.object({ url: z.string().trim().min(1).max(2048) });

// ---------- Review (plan v3 WP10) ----------

export type ProfileId = string;

// PUT /api/prs/:id/brief. POST /api/prs/:id/review runs the stored brief.
export const briefInput = z.object({ note: z.string().max(MAX_NOTE), profile: profileId });
// A profile for one run only. Absent: the brief profile. The route refuses an ID that the settings do not list.
const runProfile = profileId.optional();
// The query of POST /api/prs/:id/review.
export const reviewRunInput = z.object({ profile: runProfile });
// docs/plans/review-v2/wait-for-slot.md section 8: the page knows the 202 answer RunWaitDto, so the start can wait. Absent: 409 as before.
// A review and a re-review always can.
const waitField = z.literal(true).optional();
// The query of the explain and describe starts.
export const waitRunInput = reviewRunInput.extend({ wait: z.literal("true").optional() });
export type BriefInput = z.infer<typeof briefInput>;
// The body of the review and re-review starts: the checks and the volume that the user picked in the brief for this run only. An absent
// field keeps the value of the profile. The profile does not change.
export const runSetup = z.strictObject({
  modules: z
    .array(z.enum(MODULE_IDS))
    .max(50)
    .transform((l) => [...new Set(l)])
    .optional(),
  volume: z.enum(VOLUMES).optional(),
  languageChecks: z.boolean().optional(),
});
export type RunSetup = z.infer<typeof runSetup>;
// The choices that differ from the profile. An empty object: the run uses the profile as it is.
export function changedSetup(saved: Pick<ProfileInput, "modules" | "volume" | "languageChecks">, pick: RunSetup): RunSetup {
  const { volume, languageChecks } = pick;
  const modules = pick.modules && MODULE_IDS.filter((m) => pick.modules?.includes(m));
  return {
    ...(modules && MODULE_IDS.some((m) => modules.includes(m) !== saved.modules.includes(m)) && { modules }),
    ...(volume && volume !== saved.volume && { volume }),
    ...(languageChecks !== undefined && languageChecks !== saved.languageChecks && { languageChecks }),
  };
}
// updatedAt: null for a PR without a stored brief. The defaults then apply.
export type BriefDto = BriefInput & { updatedAt: number | null };

// The runner check without paths. kind auth: authMethod is not claude.ai.
export type RunnerCheckDto = { ok: true; version: string } | { ok: false; kind: "unavailable" | "auth"; message: string };
// The run setup of a profile for the brief. model, effort: the profile flags; null: no flag. skillCount, mcpCount: the picked items.
export type ProfileDto = {
  id: ProfileId;
  name: string;
  note: string;
  explain: boolean;
  maxTurns: number;
  model: string | null;
  effort: Effort | null;
  reviewerMode: ReviewerMode;
  skillCount: number;
  // The skill IDs that every run of the profile needs.
  alwaysSkills: string[];
  mcpCount: number;
  variants: Variant[];
};

// advisor: the advisor models from modelUsage. Absent: the run made no advisor call.
export type RunUsage = { costUsd: number; turns: number; durationMs: number; tokens: Record<string, unknown>; advisor?: string[] };
// docs/plans/review-v2/spec.md section 1.8: the verdict counts of a review run. unchecked: the candidates without a verdict, because
// the verify phase is off, failed, or gave none. failed: the verify phase ended without a result. A run with no candidates has zeros.
// recheck (spec.md section 1.11): a stored run of the removed variant "recheck" or "recheck-plain". asked: the candidates that its
// recheck process got. unsure: asked minus confirmed and refuted. Absent: no recheck process.
// off: the profile had the check step off. cut: the limit or guard that ended the check process before its result (stream.ts
// Verdict.cut). turns: the turn cap of that process, with cut "turns". second: the second check of the candidates that a failed check
// left without a verdict. asked: the candidates that it got. settled: those that got a verdict from it. Each is absent when it does not
// apply, and in runs from before 2026-12-18.
export type RecheckCounts = Record<"asked" | "confirmed" | "refuted" | "unsure", number>;
export type VerifySummary = Record<"candidates" | "confirmed" | "refuted" | "unsure" | "questions" | "duplicates" | "unchecked", number> & {
  failed?: { kind: RunErrorKind | null; text: string | null };
  recheck?: RecheckCounts;
  off?: true;
  cut?: RunCut;
  turns?: number;
  second?: { asked: number; settled: number };
};
// failed: the re-check phase only: why it did not finish (docs/plans/review-v2/recheck-findings.md section 6.8). Absent: it finished.
// second-check: the second check of a review run (VerifySummary second).
export type RunPhase = {
  name: "find" | "check" | "second-check" | "recheck";
  startedAt: number;
  endedAt: number | null;
  usage: RunUsage | null;
  failed?: string;
};
// dropped: findings that the validator could not anchor. They show as coverage only.
// volume, verify, phases: absent in summaries stored before review v2. The display uses the volume of the run, not of the profile.
export type RunSummary = Pick<ValidatedResult, "summary" | "risks" | "coverage" | "dropped"> & {
  volume?: Volume;
  verify?: VerifySummary;
  phases?: RunPhase[];
  finderQuestions?: FinderQuestions;
  finderRisks?: FinderRisks;
  obligations?: Obligations;
  // docs/plans/review-v2/thorough-review.md D3: a run of the variant "twice". copies: the findings that the merge hid as copies.
  // Absent: a one-run review.
  runs?: { count: 2; copies: number };
  // review-practice-2026-11-27.md R2: a stored run of the removed variant "second-look". found: the candidates of the second run before
  // the check. failed: why the second run gave no findings. costUsd: the cost of the second run with its salvage. Absent: no second run.
  secondLook?: { found: number; failed?: string; costUsd?: number };
  // docs/plans/review-v2/what-else.md: a stored run of the removed variant "what-else". found: the candidates of the second turn before
  // the check. failed: why the second turn gave no findings. "not sent": the first turn gave no result with structured_output. costUsd:
  // the cost of the second turn; absent when it gave no usage. Absent: no second turn.
  whatElse?: { found: number; failed?: string; costUsd?: number };
  // docs/plans/review-v2/test-pass.md section 4: a full PR review or an own review with the variant "test-pass". lines: the changed test lines. min: the limit. found:
  // the candidates of the test pass before the check. Absent: lines < min, so no test pass ran. failed: why it gave no findings.
  // costUsd: absent when it gave no usage.
  testPass?: { lines: number; min: number; found?: number; failed?: string; costUsd?: number };
  // A full review with the variant "test-pass" on, but turned off by these variants (BLOCKED_BY). Absent: nothing blocked it, the run
  // is no full review, or it is from before 2026-12-29. A stored run can name the removed variant "what-else".
  testPassOff?: (Variant | "what-else")[];
  // A stored run of the removed variant "twice-small". lines: the changed lines of the diff. ran: arm 2 started, or tried to start,
  // because lines <= max. Absent: any other run.
  twiceSmall?: { lines: number; max: number; ran: boolean };
  // A full review run: the changed files that no agent read (judge.ts unreadFiles). Absent: none, a re-review, or a run from before
  // 2026-11-28.
  unreadFiles?: number;
  // The first MAX_UNREAD_PATHS paths of unreadFiles, in diff order. Absent in runs from before 2026-12-10.
  unreadPaths?: string[];
  // docs/plans/review-v2/spec.md section 2.21: an ask run only. The place of the answer, anchored on a line that the diff shows as a
  // finding is. Absent: the answer names no place, the validator dropped it, or the run is from before 2026-12-11.
  askPlace?: AskPlace;
  // docs/plans/judge-comments.md section 5: a step of a Judge comments chain. root: the judge run of the chain. chain: on the judge run
  // only, the record of the whole chain. Absent: the run is no chain step.
  judge?: { root: number; step: JudgeStep; chain?: JudgeChainDto };
};
// docs/plans/judge-comments.md section 5. judge: the reply run of the ticked threads. second: the one reply run for the threads that the
// judge step left without a verdict. fix: the fix run for the valid and partly valid threads.
export type JudgeStep = "judge" | "second" | "fix";
// The states of the run chain (src/server/review/judge.ts chainStep). salvage: the judge step runs its salvage in the same run row.
export type ChainState = "idle" | "judging" | "salvage" | "second" | "fixing" | "done";
// The chain record of the judge run. RunDto.judge holds it from the launch of the judge step, and the server writes it again at each state
// change. The summary of the judge run gets a copy at the end of each step, in the tick that starts the next step.
// threads: the ticked threads. fix: the option "Then propose fixes for the valid comments". runs: the runs of the later steps, null
// until they start. notJudged: the threads that have no verdict after the last judge step, with the reason ("Not judged: <reason>").
// stopped: why a later step did not start, or "The app stopped during the run." after a restart, else null. The restart recovery
// sets the state of a chain that is not done to done.
export type JudgeChainDto = {
  threads: number[];
  fix: boolean;
  state: ChainState;
  runs: { second: number | null; fix: number | null };
  notJudged: { thread: number; reason: string }[];
  stopped: string | null;
};
export type AskPlace = Pick<AnchoredFinding, "path" | "side" | "line" | "lineEnd" | "anchorText" | "anchor">;
// The cap of RunSummary.unreadPaths. unreadFiles minus the list length gives the paths that the list leaves out.
export const MAX_UNREAD_PATHS = 20;
// docs/plans/review-v2/review-questions.md: the finder questions of a review run. asked = answered + findings + kept. answered: the
// check found the answer, which answers holds. findings: the answer showed a defect. Absent in runs before prompt version 2.7.
export type FinderQuestions = {
  asked: number;
  answered: number;
  findings: number;
  kept: number;
  answers: { text: string; answer: string }[];
};
// docs/plans/review-v2/risk-check.md section 4.4: the outcome of each finder risk. listed = found + asked + cleared + covered + open.
// list: one entry per finder risk, in finder order. Absent when the run had no risk check.
export const riskOutcomes = ["found", "asked", "cleared", "covered", "open"] as const;
export type RiskOutcome = (typeof riskOutcomes)[number];
export type FinderRisks = Record<RiskOutcome, number> & {
  listed: number;
  list: { text: string; outcome: RiskOutcome; note: string }[];
};
// docs/plans/review-v2/obligations.md section 4.5: the outcome of each obligation of the check. listed = met + deferred + covered + found
// + open, at most MAX_OBLIGATIONS. list: one entry per obligation, in check order. Absent when the run had no obligation check.
export const obligationOutcomes = ["met", "deferred", "covered", "found", "open"] as const;
export type ObligationOutcome = (typeof obligationOutcomes)[number];
export type Obligations = Record<ObligationOutcome, number> & {
  listed: number;
  list: { source: "surface" | "criterion"; must: string; outcome: ObligationOutcome; note: string }[];
};

// session: a direct consult of the user's own session (docs/plans/session-consult.md part C).
// explain: an Explain this PR run. discuss: one turn of a talk about a finding or a question (docs/plans/review-v2/spec.md sections 2 and 3).
// interview, spec, implement: the runs of a task (spec.md section 6.2). They have pr NULL, so no PR route gives them.
// describe: Write description, a proposed title and description for an own pull request.
// checks: a search for suggested checks (docs/plans/review-v2/suggested-checks.md section 5.1). It takes a run slot, but it has no
// review_run row, so no RunDto holds it.
export type RunKind =
  | "review"
  | "reply"
  | "ask"
  | "fix"
  | "session"
  | "explain"
  | "discuss"
  | "describe"
  | "advice"
  | "checks"
  | TaskRunKind;
// docs/plans/review-v2/wait-for-slot.md section 4: Ask and talks have their own slots, and "Runs at once" does not count them.
export const QUESTION_SLOTS = 3;
export const isQuestion = (k: RunKind) => k === "ask" || k === "discuss";
// docs/plans/review-v2/spec.md section 6.26.1: true when runs of these kinds work on one pull request at the same time. An ask, explain,
// or describe run writes only its own row and items. Two explain or two describe runs never do, because the page shows one of each.
// A search for checks holds no pull request.
const BESIDE: ReadonlySet<RunKind> = new Set(["ask", "explain", "describe"]);
export const sharesPr = (a: RunKind, b: RunKind) =>
  a === "checks" || b === "checks" || (a === b ? isQuestion(a) : BESIDE.has(a) || BESIDE.has(b));

export type RunDto = {
  id: number;
  pr: number;
  kind: RunKind;
  profile: ProfileId;
  // The profile name at the start of the run.
  profileName: string;
  // The profile explain flag at the start of the run. null for runs made before it was stored.
  explain: boolean | null;
  note: string;
  // A review run only: the choices of the brief that differ from the profile (runSetup). Absent: the run used the profile as it was.
  setup?: RunSetup;
  status: RunStatus;
  errorKind: RunErrorKind | null;
  errorText: string | null;
  sourceHead: string;
  targetHead: string;
  mergeBase: string | null;
  via: "pull-request-ref" | "branch" | null;
  sessionId: string | null;
  cliVersion: string | null;
  // The model from the init event, else the --model value of the run. null: no init event and no --model value.
  model: string | null;
  // The --effort value of the run, or "default" for no flag. null for runs made before it was stored.
  effort: string | null;
  // effort "default" or null only: the default effort of the run model. null: unknown.
  effortDefault: string | null;
  // true: the app resolved effortDefault now, because the run stored none.
  effortNow: boolean;
  usage: RunUsage | null;
  // Ended runs with a valid result only.
  summary: RunSummary | null;
  startedAt: number;
  finishedAt: number | null;
  // Computed on read: a head of the PR differs from the reviewed head. null: both heads are the same.
  stale: { source: boolean; target: boolean } | null;
  hasRaw: boolean;
  // Audit S2: the start-up cleanup cleared the raw output and the tool calls of this run of a long-archived PR.
  logCleared?: true;
  // A re-review: head is the head that the base run reviewed. incremental: false when the run fell back to the full change.
  since: { head: string; incremental: boolean } | null;
  // An ask run only.
  question: string | null;
  // Plan r3 Feature C: the fetched tasks at the start of the run. Absent for runs made before it was stored.
  tasks?: { key: string; fetchedAt: number }[];
  // The project instruction files that the run got. Absent for runs made before it was stored.
  // checks: the IDs of the kept checks in the text (suggested-checks.md section 6). Absent: none.
  instructions?: { files: InstructionFileDto[]; bytes: number; notLoaded?: string[]; checks?: number[] };
  // The skills that the run got. always: the profile marks the skill Always use. available: a task step got the skill, but the profile
  // does not tick it. Absent for runs made before it was stored.
  skills?: { id: string; always: boolean; available?: boolean }[];
  // docs/plans/review-v2/submodule-prs.md section 6: the related context that the run read, one entry per part. The run log footer shows
  // "<label>: <text>; <text>". warn: the run line shows the part too. Absent for runs made before it was stored.
  related?: { label: string; text: string; warn: boolean }[];
  // The finding items of the run that a re-review did not find fixed or outdated and the verify phase did not discard. 0 for other kinds.
  findings: number;
  // A running run: indexing builds the codegraph index of the snapshot before the CLI starts. A review run: finding is the first CLI
  // process, checking the verify phase (docs/plans/review-v2/spec.md section 1.9). rechecking: the re-check of posted findings before the
  // finder (docs/plans/review-v2/recheck-findings.md section 6.2). testing: the extra pass over the changed tests (test-pass.md).
  phase?: "indexing" | "rechecking" | "finding" | "testing" | "checking";
  // Phase checking only: the number of candidates that the verify phase checks.
  candidates?: number;
  // Phase checking only: the number of finder questions that it checks (docs/plans/review-v2/review-questions.md).
  checkQuestions?: number;
  // Phase checking only: the number of finder risks that it checks (docs/plans/review-v2/risk-check.md section 4.2).
  checkRisks?: number;
  // Phase checking only: the check also lists the obligations of the change (docs/plans/review-v2/obligations.md section 4.1).
  checkObligations?: true;
  // A step of a Judge comments chain, running or ended (docs/plans/judge-panel.md WP2). chain: on the judge run only, from its launch.
  // A run from before migration 072 gives summary.judge here.
  judge?: NonNullable<RunSummary["judge"]>;
  // A cancelled reply or fix run only: its threads and findings, and its options, for "Start again". Absent: the run did not store them.
  again?: { threads: number[]; findings: number[]; bulk?: true; anyway?: true; judge?: { fix: boolean } };
  // A follow-up fix run only ("Tell Claude", docs/plans/judge-feedback.md section 4.2).
  tell?: FixTellDto;
  // A session run only: the transcript that it forked and the text that it got, with no transcript text. tokens: sessionTokens(bytes).
  // mode: consult.ts sessionModes, absent for runs made before part D. run: on a fix run that an import made from the proposal of a
  // session run (session-consult.md part D), that session run.
  consult?: {
    session: string;
    title: string | null;
    bytes: number;
    tokens: number;
    items: number;
    textBytes: number;
    mode?: "judge" | "fix";
    run?: number;
  };
};

export type ItemStatus = "new" | "accepted" | "discarded" | "posted";

export type ReviewItemDto = {
  id: number;
  run: number;
  kind: "finding" | "question" | "reply";
  body: string;
  // finding: the AnchoredFinding as validated. question: the Question. reply: the ReplyPayload; body is empty for action none.
  // carried: the item came from the base run of a re-review. fixed: findings only, a fix commit covers the finding.
  // session: the verdict of your session (docs/plans/session-consult.md part C).
  // discardReason: the reason chip of a finding that the user discarded (docs/plans/review-v2/spec.md section 4.1).
  // withdrawn: findings only, a discuss run withdrew the finding (spec.md section 2.2).
  // fromRisk: the index of the summary.finderRisks.list entry that made the item (postable-risks.md section 4.1).
  // fromExplain: findings only, the index of the Explain risk that Add as draft made the item from (spec.md AC-B480).
  // fromAsk: the ask run whose answer the user added as this draft (spec.md section 2.21).
  payload: (AnchoredFinding | Question | ReplyPayload) & {
    carried?: Carried;
    fixed?: FixedMark;
    session?: SessionMark;
    discardReason?: { code: DiscardReason };
    withdrawn?: WithdrawnMark;
    fromRisk?: number;
    fromExplain?: number;
    fromAsk?: number;
  };
  // Findings only: the current anchor.
  anchor: (Anchor & { side: Side }) | null;
  status: ItemStatus;
  revision: number;
  edited: boolean;
  // An open reply draft of GET reply-drafts and POST /api/items/:id, or an open finding of GET /api/runs/:id and POST /api/items/:id:
  // the newest revision of it (payload revises) that waits for Use revision or Keep mine. Absent: none.
  revised?: ReviewItemDto;
  // Reply items only: the run that wrote the draft. head: the source head at the run start. finishedAt: null while it runs.
  drafted?: { kind: RunKind; startedAt: number; finishedAt: number | null; head: string };
  // GET reply-drafts only: the note suggestions of the run that name this draft (docs/plans/review-v2/spec.md section 2.9).
  notes?: NoteDto[];
};

// ---------- PR notes (docs/plans/review-v2/spec.md section 2.9) ----------

// ref: the PR that this PR waits for. state MISSING: Bitbucket gave 404. deletedAt: set only in the answer of DELETE.
export type NoteRef = {
  project: string;
  repo: string;
  prId: number;
  title: string | null;
  state: "OPEN" | "MERGED" | "DECLINED" | "MISSING" | null;
};
export type NoteDto = {
  id: number;
  text: string;
  source: "user" | "claude";
  state: "kept" | "proposed" | "dismissed";
  thread: number | null;
  run: number | null;
  item: number | null;
  ref: NoteRef | null;
  version: number;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number | null;
};
// project and repo default to the PR's own. Each is one REST path segment: no separator, no space, no dot segment.
const refSegment = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^(?!\.{1,2}$)[^\s/\\?#%]+$/, "Write a project key and a repository slug, such as PROJ/repo#45.");
const noteRefInput = z.object({ prId: positiveInt, project: refSegment.optional(), repo: refSegment.optional() });
const NOTE_EMPTY_TEXT = "Write a note.";
const NOTE_LONG_TEXT = "The note is too long. Keep it under 100,000 characters.";
const noteText = z.string().trim().min(1, NOTE_EMPTY_TEXT).max(NOTE_TEXT_MAX, NOTE_LONG_TEXT);
// POST /api/prs/:id/notes.
export const noteCreateInput = z.object({ text: noteText, ref: noteRefInput.optional() });
// PUT /api/notes/:id. ref null drops the link. state: Keep or Dismiss of a suggestion. restore: Undo of a delete.
export const noteUpdateInput = z.object({
  version,
  text: noteText.optional(),
  ref: noteRefInput.nullable().optional(),
  state: z.enum(["kept", "dismissed"]).optional(),
  restore: z.literal(true).optional(),
});
// DELETE /api/notes/:id.
export const noteDeleteInput = z.object({ version });
export type NoteCreateInput = z.infer<typeof noteCreateInput>;
export type NoteUpdateInput = z.infer<typeof noteUpdateInput>;
// A stale version: 409 with the current note.
export type NoteConflict = ApiError & { note: NoteDto };

// docs/plans/review-v2/spec.md section 4.1: the codes of payload.discardReason. Not a bug, Not worth fixing, Duplicate, Intended, Wrong place.
export const DISCARD_REASONS = ["bug", "worth", "duplicate", "intended", "place"] as const;
export type DiscardReason = (typeof DISCARD_REASONS)[number];
export const DISCARD_LABEL: Record<DiscardReason, string> = {
  bug: "Not a bug",
  worth: "Not worth fixing",
  duplicate: "Duplicate",
  intended: "Intended",
  place: "Wrong place",
};

// POST /api/items/:id. revision: the item revision on screen. A mismatch gives 409 with ItemConflict.
// Every change raises the revision. edit also accepts the item. move takes a line of moveChoices(excerpt, side).
export const itemActionInput = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["accept", "discard", "restore"]), revision: version }),
  z.object({ action: z.literal("edit"), revision: version, body: z.string().trim().min(1).max(MAX_NOTE) }),
  z.object({ action: z.literal("move"), revision: version, line: positiveInt }),
  // Reply drafts only: the tick of "Resolve after posting".
  z.object({ action: z.literal("resolve"), revision: version, resolve: z.boolean() }),
  // A "Fixed in" draft whose commit is not on the PR: drop the commit link and accept the draft, so it posts as a plain reply.
  z.object({ action: z.literal("plain"), revision: version }),
  // A revision (payload revises) of the user's draft. use-revision: the revision becomes the draft, not accepted, and the user's draft is
  // discarded. draft: the revision of the user's draft on screen. keep-mine: the revision goes, and the user's draft stays as it is.
  z.object({ action: z.literal("use-revision"), revision: version, draft: version }),
  z.object({ action: z.literal("keep-mine"), revision: version }),
  // An open reply draft: answer the newest live message of the thread with the same text. No AI run. seen: the newest message on screen.
  z.object({ action: z.literal("reply-to-newest"), revision: version, seen: positiveInt.optional() }),
  // A finding that the user discarded: store payload.discardReason {code}. The item stays discarded.
  z.object({ action: z.literal("reason"), revision: version, code: z.enum(DISCARD_REASONS) }),
  // An open pre-existing finding: remove the mark and accept the finding (spec.md AC-B483). It posts only on the Post click.
  z.object({ action: z.literal("post-anyway"), revision: version }),
]);
export type ItemActionInput = z.infer<typeof itemActionInput>;
// POST /api/prs/:id/explain/risks/:risk/draft (spec.md AC-B480). run: the explain run on screen. 201: a new finding item, 200: the item
// of an earlier call. Both give the ReviewItemDto.
export const riskDraftInput = z.object({ run: positiveInt });
// item: the current item, for a reload.
export type ItemConflict = ApiError & { item: ReviewItemDto };

// GET /api/prs/:id/post-plan (plan v3 WP12). Confirm (WP13) posts these bodies byte for byte.
// lineType: the diff kind of the line. Old-side and outside findings post in the general comment (D3).
// srcLine: the old-side line of a ctx line. Bitbucket reads the line of a CONTEXT anchor on the old side (Gate v3 U4).
// reply: parentId is the comment that the reply answers.
export type PostDestination =
  | { kind: "inline"; path: string; srcPath: string | null; line: number; lineEnd: number; lineType: "add" | "ctx"; srcLine?: number }
  | { kind: "general" }
  | { kind: "reply"; parentId: number };
export type PlannedPost = {
  run: number;
  sourceHead: string;
  targetHead: string;
  mergeBase: string | null;
  destination: PostDestination;
  body: string;
  items: { id: number; revision: number }[];
  // A live root comment by another user on the same path and line.
  duplicate: { commentId: number; author: string } | null;
  // Reply posts only: the root comment of the thread to resolve after the post. An empty body resolves without a reply.
  resolve?: number;
  // Reply posts with a body only: the thread was resolved at the draft and is resolved now, so the post reopens it first.
  // A thread resolved after the draft blocks the draft (BlockedDraft resolved-since).
  reopen?: "resolved";
};
// docs/plans/thread-outcome.md: a reply draft that confirm cannot post now. out-of-date: new messages or a deleted parent.
// resolved-since: the thread was resolved after the draft. unpushed: the fix commit is not on the PR yet. commit-gone: the clone
// branch of the fix no longer holds the fix commit, after a rebase, squash, or reset. thread: the root comment, for a reply only.
// docs/plans/review-v2/stale-drafts.md F1: older-commit is an accepted finding or question of a run whose source head is not the
// stored PR head. path, line: the place of such a finding. A question has none.
// revision: the item revision, for an item action. commit: the short hash of the fix commit, for unpushed and commit-gone, or of
// the run head, for older-commit.
export type BlockedReason = "out-of-date" | "resolved-since" | "unpushed" | "commit-gone" | "older-commit" | "older-answer";
export type BlockedDraft = {
  item: number;
  revision: number;
  thread?: number;
  reason: BlockedReason;
  commit?: string;
  path?: string;
  line?: number;
};
// posts: per run in run order, the inline comments and the replies in item order, then the general comment.
// blocked: the drafts that the plan leaves out. Absent: none.
export type PostPlanDto = { pr: number; posts: PlannedPost[]; blocked?: BlockedDraft[] };

// ---------- Outbox (plan v3 WP13a) ----------

// POST /api/prs/:id/confirm. items: every item of the confirmed posts, with the revisions on screen.
// A planned post is sent only when all of its items are here. Any other mismatch gives 409.
// task: the confirm of the Task view. Without it, the server refuses a reply that a live task takes (PrDetail.task).
export const confirmInput = z.object({
  task: z.literal(true).optional(),
  items: z
    .array(z.object({ id: positiveInt, revision: version }))
    .min(1)
    .max(1000),
});
export type ConfirmInput = z.infer<typeof confirmInput>;

// POST /api/prs/:id/replies. seen: the newest live message of the thread on screen, else 409 with ReplyConflict.
// key: a UUID made when the composer opens. The same key never sends twice.
export const replyPostInput = z.object({
  parentId: positiveInt,
  body: z.string().trim().min(1).max(MAX_NOTE),
  seen: positiveInt,
  key: z.uuid(),
});
export type ReplyPostInput = z.infer<typeof replyPostInput>;
export type ReplyConflict = ApiError & { newest: number };

// pending: not sent yet. sent: the request is out. unknown: no clear answer; the app checks the remote comments, then the user decides.
export type PostState = "pending" | "sent" | "unknown" | "failed" | "confirmed";

// One comment to send. The row binds the body, the destination, and the item revisions. run: null for a manual reply.
export type PostDto = {
  id: number;
  pr: number;
  run: number | null;
  destination: PostDestination;
  body: string;
  items: { id: number; revision: number }[];
  state: PostState;
  // The remote comment, set when the state is confirmed.
  remoteId: number | null;
  remoteVersion: number | null;
  attempts: number;
  lastError: string | null;
  // An unknown post that the app checks against the remote comments now.
  checking: boolean;
  createdAt: number;
  updatedAt: number;
  // The resolve step after the comment step. pending: it waits for the comment or runs now. A failed step never posts the reply again.
  resolve?: { root: number; state: "pending" | "done" | "failed"; error: string | null };
};

// POST /api/prs/:id/resolve: resolve or reopen a thread now. thread: the root comment. seen: the newest live message on screen.
export const threadResolveInput = z.object({ thread: positiveInt, resolved: z.boolean(), seen: positiveInt });
export type ThreadResolveInput = z.infer<typeof threadResolveInput>;
// reason: messages: new messages arrived. changed: the comment changed on the forge (HTTP 409). forbidden: no permission.
// gone: the thread is deleted. ignored: the forge took the change, but the thread state stayed.
export type ThreadResolveError = ApiError & { reason: "messages" | "changed" | "forbidden" | "gone" | "ignored" };

// warning: the target branch moved after the review (D2). The comments stay on the reviewed commits.
export type ConfirmDto = { posts: PostDto[]; warning: string | null };
// GET /api/prs/:id/live-head: the source head on the forge now. The page compares it before it sets a review status after a post.
export type LiveHeadDto = { head: string };

// POST /api/prs/:id/reply-run. Absent threads: every thread where it is my turn. A thread is the ID of its root comment.
// bulk: threads holds the threads of Draft replies that need a reply draft. The run then keeps the rules of a run without a list:
// it takes only your-turn threads, and it keeps your drafts as for no pick.
// judge: Judge comments (docs/plans/judge-comments.md section 5). The run starts the run chain: own PRs only, and fix is the option
// "Then propose fixes for the valid comments".
export const replyRunInput = z
  .object({
    threads: z.array(positiveInt).min(1).max(MAX_REPLY_THREADS).optional(),
    bulk: z.boolean().optional(),
    profile: runProfile,
    judge: z.object({ fix: z.boolean() }).optional(),
    wait: waitField,
  })
  .refine((v) => !v.judge || (v.threads !== undefined && !v.bulk), { message: "Judge comments takes the ticked threads." });

// ---------- Ask (plan r2 S-ASK) ----------

// POST /api/prs/:id/ask. GET /api/prs/:id/asks gives AskDto[], newest first, at most 20.
// parent: the ask run that this question follows (docs/plans/review-v2/spec.md section 2.15). Absent: a new conversation.
export const askInput = z.object({
  question: z.string().trim().min(1).max(MAX_QUESTION),
  profile: runProfile,
  parent: positiveInt.optional(),
  wait: waitField,
});
export type AskInput = z.infer<typeof askInput>;
// answer: null until the run ends with a valid result. parent: the parent_run of the ask run.
// draft: the item that "Add as draft" made from the answer, else null (docs/plans/review-v2/spec.md section 2.21).
export type AskDto = { run: RunDto; answer: string | null; parent: number | null; draft: number | null };
// POST /api/runs/:id/draft: "Add as draft" on an ask answer. severity: needed when the answer has a place, so the draft is a finding.
// 201 with the item. 409 with the item when the answer has a draft already.
export const askDraftInput = z.object({ severity: z.enum(severities).optional() });
export type AskDraftInput = z.infer<typeof askDraftInput>;
export const ASK_DRAFTED = "This answer is a draft already.";
// The 409 of an ask whose parent already has a follow-up. run: that follow-up.
export const MOVED_ON = "This conversation moved on in another tab. The newest turn is shown now.";
export type MovedConflict = ApiError & { moved: { run: number } };
// The 409 of a follow-up whose parent still runs (docs/plans/review-v2/spec.md section 2.15).
export const ASK_WAITS = "Claude is still answering this conversation. Follow up when the answer comes, or ask a new question.";

// ---------- Write description ----------

// GET /api/prs/:id/describe: the newest describe run. result: null until the run ends with a valid result, and after Discard or
// Update on Bitbucket. version: the PR version of the last sync, for the update. null: the PR was never synced.
// POST /api/prs/:id/describe takes reviewRunInput and gives RunDto: 202 for a new run, 200 for the running run. Own PRs only.
export type DescribeDto = { run: RunDto; result: DescribeResult | null; version: number | null };
// POST /api/prs/:id/description: the explicit user action that writes the PR title and description to Bitbucket. version: the PR
// version on screen. A stale version gives 409 with the current text, which the server stores first. run: the describe run to close.
export const describeUpdateInput = z.object({
  version,
  title: z.string().trim().min(1).max(MAX_PR_TITLE),
  description: z.string().max(MAX_PR_DESCRIPTION),
  run: positiveInt.optional(),
});
export type DescribeUpdateInput = z.infer<typeof describeUpdateInput>;
export type DescriptionConflict = ApiError & { title: string; description: string; version: number };

// ---------- Review v2: Explain and Discuss (docs/plans/review-v2/spec.md sections 2.3 and 3.2) ----------

// GET /api/prs/:id/explain: the newest explain run. result: null until the run ends with a valid result. previous: the newest run
// with a result, when the newest run has none (it runs, failed, or was cancelled). run.stale: the PR heads moved after the run.
// The server checked the result (src/server/review/judge.ts judgeExplain): each walkthrough link diff:<path>#N<a>[-<b>] or #O names a
// changed file (path percent-decoded) and lines that its diff shows on that side. A risk with a path has the lines of its code.
// POST /api/prs/:id/explain takes reviewRunInput and gives RunDto: 202 for a new run, 200 for the running run or a stored result.
export type ExplainDto = { run: RunDto; result: ShownExplain | null; previous?: { run: RunDto; result: ShownExplain } };
// POST /api/items/:id/discuss (spec.md sections 2.3 and 2.20, verdict-talk.md for a reply draft). revision: the item revision on screen. A mismatch gives 409 with
// ItemConflict. 202 with the run. 200 with the running run of the same item and message. 409: a revision, a posted question, a reply
// draft that takes no talk (review/discuss.ts verdictRefusal), MAX_DISCUSS_MESSAGES, a running turn of the same item (DISCUSS_TURN_RUNS), or no free run slot (RunConflict).
export const discussInput = z.object({ message: z.string().trim().min(1).max(MAX_QUESTION), revision: version, wait: waitField });
export type DiscussInput = z.infer<typeof discussInput>;
export const DISCUSS_FULL = `This talk has reached ${MAX_DISCUSS_MESSAGES} messages. Start a new review for a fresh look.`;
export const DISCUSS_TURN_RUNS = "Claude is still answering your last message in this talk. Send this one when the answer comes.";
// The note of a turn whose finding changed during the run (DiscussTurnDto changed).
export const DISCUSS_CHANGED = "The finding changed while Claude worked. Nothing was applied.";
export const DISCUSS_CHANGED_QUESTION = "The question changed while Claude worked. Nothing was applied.";
// The same note of a talk about a verdict (DiscussTurnDto overtaken).
export const DISCUSS_OVERTAKEN: Record<Overtaken, string> = {
  message: "The comment changed. Nothing was applied.",
  draft: "Your reply draft changed. Nothing was applied.",
  sent: "You sent this comment. Nothing was applied.",
  resolved: "The thread was resolved. Nothing was applied.",
};
export const PLAN_MISSING = "The app did not find this plan text.";
// GET /api/items/:id/discuss gives DiscussTurnDto[], oldest first. run: the discuss run. message: the user message. at: ms of the start.
// answer, verdict, reason, revision: null until the run ends with a valid result. error: the error text of a failed run.
// cites: the checked thread numbers that the answer relies on. notes: the note suggestions of the run that wait for Keep or Dismiss
// (spec.md section 2.9). applied: what the run stored: revision, the waiting revision item (the finding DTO carries it as revised);
// discarded, the finding is withdrawn; draft, the reply draft in the thread of a posted finding. changed: show DISCUSS_CHANGED.
// A talk about a verdict only: the turns are of the thread, also from its older drafts. revision: a VerdictRevision. overtaken: show
// DISCUSS_OVERTAKEN. plan: the checked plan change; it waits only while the revised DTO of the draft carries it as payload.plan.
// planMissing: show PLAN_MISSING.
export type DiscussTurnDto = {
  run: number;
  status: RunStatus;
  message: string;
  answer: string | null;
  verdict: DiscussVerdict | null;
  reason: string | null;
  revision: DiscussResult["revision"];
  at: number;
  error: string | null;
  cites: number[];
  notes: NoteDto[];
  applied: DiscussRecord["applied"];
  changed: boolean;
  overtaken?: Overtaken;
  plan?: PlanChange;
  planMissing?: true;
};

// ---------- Improve prompt (Settings > Review profiles) ----------

// POST /api/profiles/improve: the profile fields as the editor shows them, and the user's goal. Empty prompt: write a new one.
export const improveInput = z.object({
  name: z.string().trim().max(60),
  note: z.string().trim().max(200),
  prompt: z.string().trim().max(MAX_NOTE),
  explain: z.boolean(),
  docs: z.boolean(),
  languageChecks: z.boolean(),
  model: modelName.nullable(),
  effort: z.enum(EFFORTS).nullable(),
  goal: z.string().trim().max(MAX_QUESTION),
});
export type ImproveInput = z.infer<typeof improveInput>;
// GET /api/profiles/improve/:id. The server keeps only the newest proposal.
export type ImproveDto =
  | { id: number; status: "running"; startedAt: number }
  | { id: number; status: "done"; prompt: string; reasons: string[] }
  | { id: number; status: "failed"; kind: RunErrorKind; text: string }
  | { id: number; status: "cancelled" };

// ---------- Task context (plan r2 S-JIRA) ----------

export { JIRA_KEY };

// The listing of one issue attachment (plan r3 S-JMD). id: digits only. created: the timestamp text from the source.
export type AttachmentMeta = { id: string; filename: string; mimeType: string | null; size: number; created: string | null };

// created: the timestamp text from the source. commentsTotal: the comment count at the source. truncated: a size cap cut the text.
// format: "markdown" for text converted from rendered HTML. Absent: plain text (rows stored before Release 3).
export type IssueContext = {
  key: string;
  summary: string;
  status: string | null;
  description: string | null;
  comments: { author: string; created: string; body: string }[];
  commentsTotal: number;
  truncated: boolean;
  format?: "markdown";
  attachments?: AttachmentMeta[];
  // spec.md section 6.20.8. parent: the parent key of a sub-task. links: only links to other sub-tasks of the parent.
  parent?: string | null;
  subtasks?: IssueSubtask[];
  links?: IssueLink[];
  // jira-context.md section 4.2. Rows stored before WP-JC1 have none of these fields.
  type?: string | null;
  labels?: string[];
  components?: string[];
  versions?: string[];
  // Custom textarea fields with a value, in field ID order. name: the Jira field name, untrusted.
  texts?: { id: string; name: string; text: string }[];
  epic?: string | null;
  // Every issue link. text: the link phrase of this side, as in "<this key> <text> <key>".
  related?: IssueRelated[];
  // The parent text, else the epic text. null: the read failed. Absent: no parent and no epic, or a row stored before WP-JC1.
  parentIssue?: IssueParent | null;
  // jira-context.md section 3.7: the full text of Duplicate and Cloners links, duplicates first, at most CAPS.linked. Absent: no such
  // link was read, or a row stored before this field.
  linkedFull?: IssueLinked[];
  // The origin of the Jira that gave the text. Attachment IDs are valid only there. Absent: a row stored before this field.
  origin?: string;
};
export type IssueParent = Pick<IssueContext, "key" | "summary" | "status" | "description" | "truncated" | "format">;
// The text of an issue without attachments or links. comments: the newest ones, oldest first. text: the link phrase, as in IssueRelated.
export type IssueLinkedText = Pick<
  IssueContext,
  "key" | "summary" | "status" | "description" | "comments" | "commentsTotal" | "truncated" | "format"
>;
export type IssueLinked = IssueLinkedText & { relation: "duplicate" | "clone"; text: string };
export type IssueRelated = {
  key: string;
  text: string;
  // The link type name, such as "Duplicate". Absent: a row stored before this field.
  name?: string | null;
  summary: string;
  status: string | null;
  category: IssueSubtask["category"];
  type: string | null;
};
// category: statusCategory.key of Jira. null when absent or another value.
export type IssueSubtask = { key: string; summary: string; status: string | null; category: "new" | "indeterminate" | "done" | null };
// text: the link text of the server, as in "ABC-13 is blocked by ABC-12".
export type IssueLink = { text: string; key: string };

// A downloaded attachment (plan r3 S-ATT). include: the file goes to context/attachments/ of each run. downloadedAt: ms.
// image, text, pdf: from the file bytes (attachments.ts store).
export type AttachmentDto = {
  id: string;
  filename: string;
  size: number;
  sha256: string;
  image: boolean;
  text: boolean;
  pdf: boolean;
  include: boolean;
  // PR files only: the user cleared the box, so the Settings switch autoAttachments leaves the file out. Absent: a task file.
  excluded?: boolean;
  downloadedAt: number;
  // A file of a Jira sub-task (spec.md section 6.20.3): the sub-task key. Absent: the task key.
  issue?: string;
};
// fetchedAt: ms. files: the downloaded attachments.
export type TaskContextDto = IssueContext & { source: "jira"; fetchedAt: number; files: AttachmentDto[] };

// The :att route parameter.
export const ATT_ID = /^[0-9]{1,18}$/;
// PUT /api/prs/:id/task-context/:key/files/:att.
export const attachmentInput = z.object({ include: z.boolean() });

// Plan r3 caps. Per file and per PR on disk, then the run inclusion caps.
export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;
export const MAX_PR_ATTACHMENT_BYTES = 500 * 1024 * 1024;
export const RUN_IMAGE_BYTES = 5 * 1024 * 1024;
export const RUN_IMAGES = 20;
export const RUN_TEXT_BYTES = 256 * 1024;
export const RUN_TEXT_TOTAL = 1024 * 1024;
// docs/plans/review-v2/spec.md section 6.17: PDFs go to runs as files. The Read tool of the CLI reads them page by page.
export const RUN_PDF_BYTES = RUN_IMAGE_BYTES;
export const RUN_PDF_TOTAL = 20 * 1024 * 1024;

const RASTER_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const ONLY_KINDS = "Listed only: only images, PDFs, and text files go to runs.";

// spec.md section 6.17: the kind of a listed attachment before its download, from the listed media type. text: a text/* type or a
// JSON or XML MIME type (WHATWG MIME Sniffing, section 4.6, "MIME type groups"). null: runs never get it. After the download, the
// file bytes decide (task-file.ts).
export function listedKind(mimeType: string | null): "image" | "pdf" | "text" | null {
  const essence = (mimeType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const sub = essence.slice(essence.indexOf("/") + 1);
  if (RASTER_TYPES.has(essence)) return "image";
  if (essence === "application/pdf") return "pdf";
  if (essence.startsWith("text/") || essence === "application/json" || sub.endsWith("+json")) return "text";
  if (essence === "application/xml" || sub.endsWith("+xml")) return "text";
  return null;
}

// Why a listed attachment cannot go to runs, or null when a task can give it to Claude. The run caps can still leave it out.
export function listedOnly(a: Pick<AttachmentMeta, "mimeType" | "size">): string | null {
  const kind = listedKind(a.mimeType);
  if (!kind) return ONLY_KINDS;
  if (a.size > MAX_ATTACHMENT_BYTES) return `Listed only: the file is over ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB.`;
  if (kind === "image" && a.size > RUN_IMAGE_BYTES) return `Listed only: runs get images up to ${RUN_IMAGE_BYTES / 1024 / 1024} MB.`;
  if (kind === "pdf" && a.size > RUN_PDF_BYTES) return `Listed only: runs get PDFs up to ${RUN_PDF_BYTES / 1024 / 1024} MB.`;
  return null;
}

// Why a downloaded file cannot go to runs, or null. The file bytes decide, with the same caps as task-file.ts.
export function fileOnly(f: Pick<AttachmentDto, "image" | "pdf" | "text" | "size">): string | null {
  if (f.image) return f.size > RUN_IMAGE_BYTES ? `Listed only: runs get images up to ${RUN_IMAGE_BYTES / 1024 / 1024} MB.` : null;
  if (f.pdf) return f.size > RUN_PDF_BYTES ? `Listed only: runs get PDFs up to ${RUN_PDF_BYTES / 1024 / 1024} MB.` : null;
  return f.text ? null : ONLY_KINDS;
}

// PUT /api/settings/jira. Empty baseUrl disconnects Jira and clears the token. Absent or empty token keeps the stored token.
// An email selects Jira Cloud. Absent or empty email selects Server/Data Center.
export const jiraSettingsInput = z.object({
  baseUrl: z.string().trim().max(2048),
  token: z.string().trim().optional(),
  caFile: z.string().trim().optional(),
  email: z
    .string()
    .trim()
    .pipe(z.union([z.literal(""), z.email()]))
    .optional(),
});
export type JiraSettingsInput = z.infer<typeof jiraSettingsInput>;

// PUT /api/settings/jenkins and POST /api/settings/jenkins/test. Empty baseUrl on PUT disconnects and clears the token.
// Absent or empty token keeps the stored token of the same origin.
export const jenkinsSettingsInput = z.object({
  baseUrl: z.string().trim().max(2048),
  user: z.string().trim().max(256).optional(),
  token: z.string().trim().optional(),
  caFile: z.string().trim().optional(),
});
export type JenkinsSettingsInput = z.infer<typeof jenkinsSettingsInput>;
// POST /api/settings/jenkins/test: the user name that the CI server reports.
export type JenkinsTestDto = { user: string };

// ---------- Diff (plan r2 S-DIFF) ----------

export const DIFF_PAGE_ROWS = 1000;

// Same shape as DiffRow in src/server/review/diffmap.ts.
export type DiffRowDto = { kind: DiffKind; old: number; new: number; text: string };
// path: null for a deleted file. oldPath: null for an added file. rows: the row count of the file, or null when the full diff is over the
// size cap. Then the file pages give the count in total.
export type DiffFileDto = {
  path: string | null;
  oldPath: string | null;
  binary: boolean;
  added: number;
  removed: number;
  rows: number | null;
};
// The changes since a reviewed commit (docs/plans/diff-since-review.md section 4). head: the requested commit.
// ready: base is the left side: head itself, or the hash of a tree. Send it as base to /diff/file. No files: no net change.
// conflict: the reviewed version conflicts with the new base, so files can hold changes that you saw.
// missing: the cache does not hold the commit. After POST /diff/fetch: the server did not give it either. failed: git gave no range.
export type DiffSinceDto =
  | { head: string; state: "ready"; base: string; conflict: boolean; files: DiffFileDto[] }
  | { head: string; state: "missing" | "failed" };
// GET /api/prs/:id/diff and POST /api/prs/:id/diff/fetch. files: always the full diff. since: only for a request with ?since=<commit hash>.
export type DiffIndexDto = { sourceHead: string; targetHead: string; mergeBase: string; files: DiffFileDto[]; since?: DiffSinceDto };
// GET /api/prs/:id/diff/file?path=&start=&base=. next: the start of the next page, or null on the last page.
// base: DiffSinceDto.base. Absent: the merge base. The old line numbers and the old text then belong to that base.
export type DiffPageDto = {
  path: string | null;
  oldPath: string | null;
  binary: boolean;
  start: number;
  next: number | null;
  // The row count of the file.
  total: number;
  rows: DiffRowDto[];
};
// GET /api/prs/:id/diff gives 409 with this body when the cache does not hold the PR heads.
export type DiffFetchNeeded = ApiError & { fetch: true };

// ---------- Fix it (plan r3) ----------

// POST /api/prs/:id/fix-run. findings: review item IDs. Absent threads and findings: the newest valid or partly reply draft of each thread.
// docs/plans/fix-ux.md WP3: one run takes at most MAX_FIX_ITEMS threads and findings together. The route shows the refine message.
// anyway: "Fix anyway" (docs/plans/thread-outcome.md). The user wants edits despite a decision or risk note. It names its targets:
// one run takes every refused row (docs/plans/judge-comments.md section 3).
// tell: "Tell Claude" (docs/plans/judge-feedback.md section 4.2), a follow-up on the earlier results of the named targets. text: the
// user's message. output: pasted build or test output, at most FAILURE_TAIL UTF-8 bytes. outputOf: an earlier follow-up run of the pull
// request. The server takes the pasted output of that run and ignores output.
const fixTargets = z.array(positiveInt).min(1).max(MAX_FIX_ITEMS).optional();
export const fixTellInput = z.object({
  text: z.string().trim().min(1).max(MAX_QUESTION),
  output: z
    .string()
    .refine((s) => textBytes(s) <= FAILURE_TAIL, {
      message: `The pasted output is longer than ${FAILURE_TAIL / 1024} KB. Paste its last part.`,
    })
    .optional(),
  outputOf: positiveInt.optional(),
});
export const fixRunInput = z
  .object({
    threads: fixTargets,
    findings: fixTargets,
    profile: runProfile,
    anyway: z.boolean().optional(),
    tell: fixTellInput.optional(),
    wait: waitField,
  })
  .refine((v) => (v.threads?.length ?? 0) + (v.findings?.length ?? 0) <= MAX_FIX_ITEMS, {
    message: `Pick at most ${MAX_FIX_ITEMS} threads and findings for one run.`,
  })
  .refine((v) => !v.anyway || (v.threads?.length ?? 0) + (v.findings?.length ?? 0) > 0, {
    message: "Fix anyway takes the threads or findings to fix.",
  })
  .refine((v) => !v.tell || (v.threads?.length ?? 0) + (v.findings?.length ?? 0) > 0, {
    message: "Tell Claude takes the threads or findings to rework.",
  });
export type FixTellInput = z.infer<typeof fixTellInput>;
// RunDto.tell of a follow-up fix run, from review_run.fix_input_json. output: the UTF-8 bytes of the pasted output, 0 for none. The
// output text stays on the server.
export type FixTellDto = { text: string; output: number; threads: number[]; findings: number[]; anyway: boolean };

// One stored edit. Exactly one of thread and finding is set. added, removed: the line counts of rows.
export type FixEditDto = {
  id: number;
  thread?: number;
  finding?: number;
  path: string;
  added: number;
  removed: number;
  rows: DiffRowDto[];
};

export const fixModes = ["clone", "cache"] as const;
export type FixMode = (typeof fixModes)[number];
export type FixCommitState = "committed" | "staged" | "undone";

// edits: the fix_edit IDs. before: the head before the commit, or the parent in cache mode.
// fetch: cache mode only. The UI builds the git fetch command from it.
export type FixCommitDto = {
  id: number;
  run: number;
  mode: FixMode;
  edits: number[];
  branch: string | null;
  before: string;
  commit: string | null;
  short: string | null;
  state: FixCommitState;
  fetch: { cache: string; ref: string } | null;
  createdAt: number;
};

// POST /api/fix-commits/:id/check: the app looks for a staged fix that the user committed by hand, and finishes the row.
// moved: HEAD moved, and it is not that commit. close: a moved row ends as undone. Nothing in the clone changes.
export const fixCheckInput = z.object({ close: z.boolean() });
export type FixCheckDto = { state: FixCommitState | "moved" };

// GET /api/prs/:id/fixes gives FixDto[], newest first: the newest 10 fix runs without a follow-up text, the follow-ups between them, and
// each older run with a fix commit that is not undone. Each note names exactly one of thread and finding. base: the FixCommitDto.id of
// the unpushed fix commit that the run read, so the edits stand on it. Absent: the run read the PR head (run.sourceHead). When that
// commit is undone, the server refuses the edits.
export type FixDto = {
  run: RunDto;
  base?: number;
  threads: FixNote[];
  edits: FixEditDto[];
  commits: FixCommitDto[];
};

// GET /api/prs/:id/threads/:thread/history (docs/plans/thread-outcome.md section 10). The client merges it with the thread messages.
// at: ms. exact false: the time of the run, not of the draft itself ("Won't fix" from a decline).
// replacedBy: the item that replaced a discarded draft, else null. edits: the edits of this thread in the commit. of: the edits of this
// thread in the fix run. pushed: the PR commits list the commit. undoneAt: ms of the undo, else null.
// posts: replies in the thread, resolves of the thread, and the post that started the thread. error: last_error of the post.
export type ThreadHistoryDto = {
  thread: number;
  drafts: { at: number; exact: boolean; item: ReviewItemDto; replacedBy: number | null }[];
  fixes: { at: number; run: number; note: FixNote }[];
  // docs/plans/judge-feedback.md section 4.5: the follow-up fix runs that name the thread, oldest first. Absent when there is none. at:
  // the run start. output: the bytes of the pasted output. fixes holds the note of a run that answered. error: the run error text.
  tells?: { at: number; run: number; text: string; output: number; status: RunStatus; error: string | null }[];
  commits: {
    at: number;
    id: number;
    run: number;
    short: string | null;
    state: FixCommitState;
    edits: number;
    of: number;
    pushed: boolean;
    undoneAt: number | null;
  }[];
  posts: {
    at: number;
    id: number;
    run: number | null;
    kind: PostDestination["kind"];
    state: PostState;
    error: string | null;
    remoteId: number | null;
    updatedAt: number;
    resolve: NonNullable<PostDto["resolve"]> | null;
  }[];
};

// POST /api/fix-runs/:run/commit. The server checks only the message length.
export const fixCommitInput = z.object({
  edits: z.array(positiveInt).min(1).max(MAX_FIX_EDITS),
  message: z.string().min(1).max(5000),
  mode: z.enum(fixModes),
  // The folder that the Apply dialog showed (CloneDto.path). Clone mode refuses an absent or another folder.
  path: z.string().max(4096).optional(),
});
export type FixCommitInput = z.infer<typeof fixCommitInput>;

// docs/plans/thread-outcome.md "Don't fix": decline the proposal of a fix run for one thread or one finding.
// reason: the text of the "Won't fix" reply draft.
export const fixDeclineInput = z
  .object({
    run: positiveInt,
    thread: positiveInt.optional(),
    finding: positiveInt.optional(),
    reason: z.string().trim().min(1).max(MAX_NOTE),
  })
  .refine((v) => (v.thread === undefined) !== (v.finding === undefined), { message: "Name exactly one thread or one finding." });
export type FixDeclineInput = z.infer<typeof fixDeclineInput>;
// Undo of a decline: the same run and target.
export const fixUndeclineInput = z
  .object({ run: positiveInt, thread: positiveInt.optional(), finding: positiveInt.optional() })
  .refine((v) => (v.thread === undefined) !== (v.finding === undefined), { message: "Name exactly one thread or one finding." });
export type FixUndeclineInput = z.infer<typeof fixUndeclineInput>;

export const cloneProblems = [
  "not_set",
  "missing",
  "not_repo",
  "detached",
  "branch",
  "several",
  "no_base",
  "behind",
  "diverged",
  "dirty",
  "busy",
  "identity",
  "patch",
] as const;
export type CloneProblem = (typeof cloneProblems)[number];

// GET, PUT /api/prs/:id/clone. text: a fixed text per kind. clone: the configured folder.
// path: the worktree of the clone that has the PR source branch checked out, else the clone (docs/plans/pr-worktree.md).
export type CloneDto = {
  path: string | null;
  clone: string | null;
  problems: { kind: CloneProblem; text: string }[];
  branch: string | null;
  head: string | null;
};
// GET /api/clones: one row per repository with a clone folder. pr: a PR of the repository, for the /prs/:id/clone routes.
// missing: the folder does not exist now.
export type CloneRowDto = { project: string; repo: string; path: string; pr: number; missing: boolean };
// POST /api/fix-runs/:run/commit gives 409 with this body when a clone check fails.
export type FixConflict = ApiError & { problems: CloneDto["problems"] };
export const cloneInput = z.object({ path: z.string().trim().min(1).max(4096) });
export type CloneInput = z.infer<typeof cloneInput>;
// POST /api/prs/:id/clone/open-folder. worktree: open the folder of the PR (CloneDto.path), not the configured clone.
export const cloneOpenQuery = z.object({ worktree: z.literal("1").optional() });

// Project instructions per repository. The app reads these clone files only at the clone root.
// code.claude.com/docs/en/memory, "When Claude Code reads AGENTS.md" (CLI 2.1.277): the target branch root files that load only when
// neither CLAUDE.md nor .claude/CLAUDE.md exists there.
export const TARGET_AGENTS_FILES = ["AGENTS.md", ".claude/AGENTS.md"] as const;
export const CLONE_INSTRUCTION_FILES = ["CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md", "AGENTS.md"] as const;
export const EXTRA_INSTRUCTIONS_MAX = 20_000;
export const instructionsInput = z.object({
  target: z.boolean(),
  local: z.array(z.enum(CLONE_INSTRUCTION_FILES)).max(CLONE_INSTRUCTION_FILES.length),
  extra: z.string().max(EXTRA_INSTRUCTIONS_MAX),
});
export type InstructionsInput = z.infer<typeof instructionsInput>;
// GET /api/instructions: one row per repository of a stored PR or a task. pr: the newest PR of the repository, null when only tasks
// name it. clone: null when not set. PUT /api/repos/:project/:repo/instructions saves by repository.
// read: the repositories that the runs of PRs in this repository may read (docs/plans/review-v2/linked-repos.md section 7.2).
export type InstructionRepoDto = {
  project: string;
  repo: string;
  pr: number | null;
  clone: string | null;
  settings: InstructionsInput;
  read: ReadRepo[];
  // titleFormat: the PR title format of task PRs that the user set. Empty: the app uses titleDetected, the form of recent PR titles or
  // the default format.
  titleFormat: string;
  titleDetected: string;
};
// PUT /api/repos/:project/:repo/title-format. An empty format clears it.
export const titleFormatInput = z.object({
  format: z
    .string()
    .trim()
    .refine((f) => f === "" || titleFormatError(f) === null, `Use {key}, one {title}, and at most ${TITLE_FORMAT_MAX} characters.`),
});
// The project key and slug rule of the repository routes.
export const REPO_NAME = /^[A-Za-z0-9~_][A-Za-z0-9._~-]{0,254}$/;
export const READ_REPOS_MAX = 10;
// linked-repos.md section 4: the branch rule of an entry. Each rule falls back to the default branch. A stored entry without a rule
// reads as default.
export const READ_RULES = ["default", "sameBranch", "jiraKey"] as const;
export type ReadRule = (typeof READ_RULES)[number];
// PUT /api/repos/:project/:repo/read-repos replaces the list. The route checks the cap, so the schema has none.
export const readReposInput = z.object({
  repos: z.array(
    z.object({ project: z.string().regex(REPO_NAME), repo: z.string().regex(REPO_NAME), rule: z.enum(READ_RULES).default("default") }),
  ),
});
export type ReadRepo = z.infer<typeof readReposInput>["repos"][number];
// PUT /api/prs/:id/read-ref (linked-repos.md section 8): the branch of a linked repository for one PR. null clears it. The route
// checks the branch name after the list check, so the schema takes any short string.
export const readRefInput = z.object({
  project: z.string().regex(REPO_NAME),
  repo: z.string().regex(REPO_NAME),
  branch: z.string().max(255).nullable(),
});
// PrDetail.read and the PUT read-ref answer: each linked repository of the PR repository, in list order. override: the branch that
// the user picked for this PR. null: the rule applies.
export type PrReadRepoDto = ReadRepo & { override: string | null };
// path: from the repository or clone root. Empty for the settings text and the kept checks.
// path: from the config folder for the global source. The file name in the memory folder for a feedback memory.
// scope: the folder of a CLAUDE.md of a changed folder on the target branch. The file applies to <scope>/** only. Absent: all files.
// importedBy: the path of the file that imports this file. Absent: a root file.
export type InstructionFileDto = {
  source: "global" | "target" | "clone" | "settings" | "memory" | "checks";
  path: string;
  bytes: number;
  scope?: string;
  importedBy?: string;
};
// GET and PUT /api/instructions/global: the switches for the global instruction file of the runner config folder (on) and for the
// feedback memories of each clone (memories). They apply to every repository. A PUT changes only the switches that it names.
// path: the file that runs read when the switch is on.
export const globalInstructionsInput = z.object({ on: z.boolean().optional(), memories: z.boolean().optional() });
export type GlobalInstructionsDto = { on: boolean; path: string; memories: boolean };
// GET /api/prs/:id/instructions/preview. found: the clone files that exist now. target "no-cache": no run fetched the target branch yet.
// onTarget: the found files that exist at the same path on the target branch head. Empty unless target is "read".
export type InstructionPreviewDto = {
  readAt: number;
  found: string[];
  onTarget: string[];
  target: "read" | "no-cache" | "off";
  files: InstructionFileDto[];
  bytes: number;
  text: string;
  notLoaded: string[];
};

// ---------- Suggested checks (docs/plans/review-v2/suggested-checks.md) ----------
export const CHECKS_MAX = 10;
export const CHECK_TEXT_MAX = 300;
// A suggestion needs threads from this many PRs. With fewer PRs, the search starts no Claude run.
export const CHECK_MIN_PRS = 2;
// The characters that a page does not show: controls, bidi marks, default-ignorable characters, and the empty Braille pattern.
export const INVISIBLE = /[\p{C}\p{Zl}\p{Zp}\p{DI}\u2800]/u;
// One line without invisible characters, because the text goes into the prompts of later runs. An emoji can end with U+FE0F, so that goes.
export const checkText = z
  .string()
  .overwrite((t) => t.replaceAll("\ufe0f", ""))
  .trim()
  .min(1)
  .max(CHECK_TEXT_MAX)
  .refine((t) => !INVISIBLE.test(t));
// POST /api/repo-checks/:id/keep. text: the edited text. Absent: the check as it is.
export const keepCheckInput = z.strictObject({ text: checkText.optional() });
export type KeepCheckInput = z.infer<typeof keepCheckInput>;
// One thread behind a check. pr and comment: the IDs on the server. state missed: a Claude review read the file before the comment and
// showed nothing there. unknown: the app cannot tell. quote: the start of the comment. url: the comment on the server, null when unknown.
export type CheckSource = {
  pr: number;
  comment: number;
  path: string;
  line: number;
  state: "missed" | "unknown";
  quote: string;
  url: string | null;
};
// A kept check with at least one finished PR review that had it. since: the start of the first one. posted and discarded: what the user
// did with the found ones.
export type CheckCounts = { reviews: number; since: number; found: number; posted: number; discarded: number };
// decidedAt: the click on Keep, Dismiss, or Remove. null: a suggestion.
export type RepoCheckDto = {
  id: number;
  text: string;
  why: string;
  sources: CheckSource[];
  decidedAt: number | null;
  counts?: CheckCounts;
};
// toRead: the merged PRs that the search reads, 0 until it has the list. read: those that it is done with. unread: those of read that
// failed. threads and prs: the comments that can support a check, and their PRs. covered: the comments left out, because Claude showed
// their point. found: the suggestions that the search stored. left: those that the app left out. Each one has a log line.
export type CheckSearchCounts = Record<"toRead" | "read" | "unread" | "threads" | "prs" | "covered" | "found" | "left", number>;
export type CheckSearchDto = {
  state: "running" | "done" | "failed" | "stopped";
  errorKind: RunErrorKind | null;
  error: string | null;
  counts: CheckSearchCounts;
  log: { at: number; text: string }[];
  usage: RunUsage | null;
  startedAt: number;
  finishedAt: number | null;
};
// GET /api/repos/:project/:repo/checks. search null: no search ran yet. A search that waits for a slot is in GET /api/runs/slots.
// proposed: the strongest first. kept: the oldest first. dismissed: the newest first.
export type RepoChecksDto = { search: CheckSearchDto | null; proposed: RepoCheckDto[]; kept: RepoCheckDto[]; dismissed: RepoCheckDto[] };

// GET /api/runs/:id. events: the run log in seq order.
export type RunDetail = { run: RunDto; events: RunEvent[]; items: ReviewItemDto[] };

// A run start gives 409 with this body while a run holds its PR or its slots are full (A14, spec.md section 6.26).
// running: the run of the PR, else the oldest run of the full slots. pr null: a task run, and task names its task. full: the limit of
// these slots, set only for full slots. It is the limit of the question slots when running is an ask or discuss run.
export type RunConflict = ApiError & {
  running: { run: number; pr: number | null; kind: RunKind; task?: number; repo?: RepoRef };
  full?: number;
};
// repo: the repository of a search for checks. Its run is 0, because it has no run row.
export type RepoRef = { project: string; repo: string };
export type SlotRunDto = RunConflict["running"] & { taskKey?: string };

// GET /api/runs/slots (spec.md section 6.26): the run limit and the pool runs, oldest first. taskKey: the Jira key of a task run.
// questions: the slots of Ask and talks. limit and running count only the other runs (wait-for-slot.md section 4).
// stops: every run of the app, in the pool and beside it. A save of a new Bitbucket URL or user stops them all (jobs.ts).
export type RunSlotsDto = {
  limit: number;
  running: SlotRunDto[];
  questions: { limit: number; running: SlotRunDto[] };
  stops: number;
  queue?: ReviewQueueDto;
};

// docs/plans/review-v2/review-queue.md: the starts that wait, in start order, and the starts that did not start. wait-for-slot.md
// section 8: id names one entry. rereview and profile: a review. judge: Judge comments, a run of the kind reply. item: a talk. text: the
// text that the user typed. output: the build output that he pasted with it. at: the click. holds: the kind of the run that holds the PR,
// absent while only a slot is missing.
// why: the end of a sentence with its period, for example "it merged.". run: this run started without the targets that why names. Absent:
// nothing started. Absent queue: both lists are empty.
// pr null: a search for checks, and repo names its repository.
type QueueLine = {
  id: number;
  pr: number | null;
  repo?: RepoRef;
  kind: RunKind;
  judge?: true;
  item?: number;
  text?: string;
  output?: string;
};
export type ReviewQueueDto = {
  waiting: (QueueLine & { rereview?: boolean; profile?: ProfileId; at: number; holds?: RunKind })[];
  left: (QueueLine & { why: string; run?: number })[];
};
// The 202 body of a start that waits. place: 1 is the next one. of: the count of the entries.
// without: sentences that name the picked findings and threads that the entry leaves out, because another start of the kind has them.
export type RunWaitDto = { waiting: { id: number; place: number; of: number; at: number; without?: string } };
// POST /api/runs/queue, the click of the confirm. The order is the start order.
export const reviewQueueInput = z.object({
  profile: profileId,
  prs: z
    .array(z.object({ pr: z.number().int().positive(), rereview: z.boolean() }))
    .min(1)
    .max(50)
    .refine((l) => new Set(l.map((x) => x.pr)).size === l.length),
});
export type ReviewQueueInput = z.infer<typeof reviewQueueInput>;
// POST /api/runs/queue/cancel. id: one wait or one line of any kind. The others touch only reviews. pr: those of one PR. left: every line.
// An empty object: every wait.
export const queueCancelInput = z.union([
  z.strictObject({ id: z.number().int().positive() }),
  z.strictObject({ pr: z.number().int().positive() }),
  z.strictObject({ left: z.literal(true) }),
  z.strictObject({}),
]);
export type QueueCancelInput = z.infer<typeof queueCancelInput>;

// model: the model of a run without --model, from ANTHROPIC_MODEL. null: the Claude Code default, which the app cannot see.
// effort: the effort of a run without --effort, by model choice. Key "": no --model. The other keys: each alias and each profile model text.
// An absent key: unknown.
export type RunnerDefaults = { model: string | null; effort: Record<string, string> };

// GET /api/meta. Product names, and the default model and effort of the runner. No other setting value.
export type MetaDto = {
  // The package.json version. commit: the commit of a compiled binary, null when Bun runs the source.
  app: { version: string; commit: string | null };
  forge: { name: string };
  // check: the cached runner check. null before the first check. Each run refreshes it.
  // login: the command that signs the runner in with the subscription. models: the model aliases that the settings offer.
  // modelExample: a full model ID for the placeholder of the model ID field. advisors: the advisor aliases.
  runner: {
    name: string;
    short: string;
    initials: string;
    login: string;
    models: string[];
    advisors: string[];
    modelExample: string;
    // The remote connectors of the runner account (docs/plans/review-v2/claude-connectors.md D6). prefix: the start of each connector
    // ID. login: the command that signs in to one connector.
    connectors: { name: string; prefix: string; login: string };
    check: RunnerCheckDto | null;
    // defaults: from the run env and the runner docs. Runs ignore the user settings file of the runner (--restricted).
    defaults: RunnerDefaults;
  };
  // Run log labels, keyed by RunEvent.tool.
  tools: Record<string, string>;
  profiles: ProfileDto[];
  // Context sources (plan r2). Each source is listed whether it is set up or not. configured: the source has settings.
  context: { id: string; name: string; configured: boolean }[];
};

// POST /api/settings/task-rules/preview. Absent prs: the first 20 listed PRs.
export const taskPreviewInput = z.object({
  rules: z.array(taskRuleInput).max(MAX_TASK_RULES),
  sample: z.object({ branch: z.string().optional(), title: z.string().optional(), description: z.string().optional() }).optional(),
  prs: z.array(positiveInt).max(20).optional(),
});

export type TaskPreviewInput = z.infer<typeof taskPreviewInput>;

export type FoundTask = { key: string; source: TaskSource };

// Index i of rules belongs to rule i of the request. A 400 carries the same rules array with the syntax errors.
export type TaskPreviewDto = {
  rules: { error: string | null; timedOut: boolean }[];
  sample: FoundTask[] | null;
  prs: { id: number; project: string; repo: string; prId: number; title: string | null; tasks: FoundTask[] }[];
};

export type TaskPreviewError = ApiError & { rules: TaskPreviewDto["rules"] };

// ---------- Review quality (docs/plans/review-v2/spec.md section 4.2) ----------

// GET /api/stats/review?days=30: the review runs that started in the last `days` days.
export const reviewStatsInput = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) });
// One row per profile name and prompt version. A finding counts once, in the run that first found it. A re-review copy gives
// the later outcome of its source. shown: in the main list of the run volume. accepted: accepted or posted. acceptedShown: the
// accepted ones that are shown, so it never exceeds shown. edited: accepted with your text. discarded: by you only, not by the
// check, a fix commit, a re-review, or your session. byReason: per reason code;
// "none" counts discards without a chip. addressed: posted, and its thread is resolved or has a "Fixed in" draft. outdated: posted,
// and its root comment turned orphaned after the post. medianMinutes: of the run time; null without an ended run.
// usage: the sum over the runs that report it.
export type ReviewStatsDto = {
  profile: string;
  promptVersion: string;
  runs: number;
  candidates: number;
  refuted: number;
  unsure: number;
  shown: number;
  accepted: number;
  acceptedShown: number;
  edited: number;
  discarded: { total: number; byReason: Record<DiscardReason | "none", number> };
  posted: number;
  addressed: number;
  outdated: number;
  // Posted findings per severity (review-ideas.md candidate A). open: counted, not addressed.
  outcomes: Record<Severity, PostOutcomes>;
  medianMinutes: number | null;
  usage: { costUsd: number; turns: number };
  // The sums of summary.finderQuestions. runs: the runs with that key.
  questions: Omit<FinderQuestions, "answers"> & { runs: number };
  // docs/plans/review-v2/risk-check.md section 4.6: the sums of summary.finderRisks, and the posted and discarded findings of category
  // risk. runs: the runs with that key. questions: the question items with fromRisk (postable-risks.md Q3). discarded counts only
  // discards by you. Absent: the group has no run with finderRisks and no risk item.
  risks?: Omit<FinderRisks, "list"> & {
    runs: number;
    posted: number;
    discarded: number;
    questions: { posted: number; discarded: number };
  };
  // docs/plans/review-v2/obligations.md section 4.7: the sums of summary.obligations, and the posted and discarded findings of category
  // obligation. runs: the runs with that key. Absent until stats.ts fills it (WP-OB4).
  obligations?: Omit<Obligations, "list"> & { runs: number; posted: number; discarded: number };
};
// withdrawn: a posted finding that the user withdrew in its thread (docs/plans/review-v2/recheck-findings.md section 6.12). It is
// neither addressed nor open.
export type PostOutcomes = { addressed: number; open: number; pending: number; withdrawn: number };

export type FileKind = "product" | "test" | "document";
// GET /api/stats/decisions?days=30: what you did with the findings of the review runs that started in the last `days` days.
// 0: all time.
export const decisionStatsInput = z.object({ days: z.coerce.number().int().min(0).max(365).default(30) });
export const DECISION_SPLITS = ["outcome", "severity", "file", "check"] as const;
export type DecisionSplit = (typeof DECISION_SPLITS)[number];
// The keys of the splits. outcome: the verdict of the check step. check: the check section that found it. core: no section.
export const DECISION_KEYS = {
  outcome: ["confirmed", "unsure", "refuted", "unchecked"],
  severity: severities,
  file: ["product", "test", "document"],
  check: ["core", ...MODULE_IDS],
} as const;
// A finding counts once, as in ReviewStatsDto. shown: in the main list of the run volume. posted: shown, on the forge, and not withdrawn.
// discarded: shown, and discarded or withdrawn by you. The other shown ones are not decided. more: the ones from a fold, which are not in
// shown. A split has only the rows with a count.
export type DecisionRow = { key: string; shown: number; posted: number; discarded: number; more: { posted: number; discarded: number } };
export type DecisionStatsDto = Record<DecisionSplit, DecisionRow[]>;

// ---------- Build a Jira task (docs/plans/review-v2/spec.md sections 6.3 and 6.11) ----------

// spec.md section 6.11. JIRA_KEY above is the rule of a Jira fetch.
export const TASK_KEY = /^[A-Z][A-Z0-9_]+-[0-9]+$/;
export const MAX_TASK_REVIEWERS = 20;
export const MAX_TASK_COMMANDS = 20;
export const MAX_TASK_DOC = 120_000;
export const MAX_TASK_ANSWER = 100_000;

// git-check-ref-format for a branch name (git-scm.com/docs/git-check-ref-format). git also refuses a branch that starts with "-".
const refOk = (b: string) =>
  ![...b].some((ch) => ch <= " " || ch === "\x7f" || "~^:?*[\\".includes(ch)) &&
  !b.includes("..") &&
  !b.includes("@{") &&
  !b.includes("//") &&
  b !== "@" &&
  !b.startsWith("-") &&
  !b.startsWith("/") &&
  !b.endsWith("/") &&
  !b.endsWith(".") &&
  !b.split("/").some((c) => c.startsWith(".") || c.endsWith(".lock"));
export const branchName = z.string().min(1).max(255).refine(refOk, "Invalid branch name.");
// spec.md section 6.16.1: a prefix is valid when <prefix>x is a valid branch name.
export const branchPrefix = z
  .string()
  .min(1, "Invalid branch prefix.")
  .max(PREFIX_MAX, "Invalid branch prefix.")
  .refine((p) => refOk(`${p}x`), "Invalid branch prefix.");
// The run limits of Settings > App "Run limits" and Settings > Tasks (limits.md decision 3). Each key is optional. A key with off also takes NO_LIMIT.
const runLimit = (k: keyof typeof RUN_LIMITS) =>
  z
    .number()
    .refine((n) => runLimitOk(k, n), `Type a whole number from ${RUN_LIMITS[k].min} to ${RUN_LIMITS[k].max}.`)
    .optional();
export const runLimitsInput = z.object({
  reviewMinutes: runLimit("reviewMinutes"),
  interviewRounds: runLimit("interviewRounds"),
  testFixTries: runLimit("testFixTries"),
  planTurns: runLimit("planTurns"),
  runsAtOnce: runLimit("runsAtOnce"),
  sessionContextCap: runLimit("sessionContextCap"),
  sessionTurns: runLimit("sessionTurns"),
});
export const branchPrefixList = z
  .array(branchPrefix)
  .min(1, "Keep at least one prefix.")
  .max(PREFIXES_MAX, `At most ${PREFIXES_MAX} prefixes.`)
  .refine((l) => new Set(l).size === l.length, "This prefix is already in the list.");
const repoName = z.string().trim().min(1).max(255);
const taskReviewers = z.array(z.string().trim().min(1).max(255)).max(MAX_TASK_REVIEWERS);
const taskSize = z.enum(TASK_SIZES);

// POST /api/tasks. 201 with the new task, or 200 with the open task of the same key. files: the attachment IDs that Claude gets
// (spec.md section 6.17). Absent: every file that can go to runs when the setting askAttachments is off, else none. profile: the
// review profile of every step (spec.md section 6.2). Absent: the preselection of GET /api/tasks/profile.
// The note of a task: one custom issue, so the 400 body names the size (routes.ts body).
const taskNoteText = z
  .string()
  .trim()
  .superRefine((s, ctx) => {
    const over = taskNoteOver(s);
    if (over) ctx.addIssue({ code: "custom", message: over });
  });
export const taskCreateInput = z.object({
  project: repoName,
  repo: repoName,
  key: z.string().regex(TASK_KEY),
  originPr: positiveInt.optional(),
  files: z.array(z.string().regex(ATT_ID)).max(200).optional(),
  profile: profileId.optional(),
  // spec.md section 6.20.1. true: build the sub-tasks of the key, one PR each. false: one task. Absent: sub-tasks when one is not done.
  // subtaskFiles: the ticked files of each open sub-task. Absent: the rule of files for each sub-task.
  subtasks: z.boolean().optional(),
  subtaskFiles: z
    .array(z.object({ key: z.string().regex(JIRA_KEY), files: z.array(z.string().regex(ATT_ID)).max(200) }))
    .max(SUBTASKS_READ)
    .optional(),
  // docs/plans/review-v2/writing-subagents.md R6: the workflow that the task pins, such as "preset". Absent: App steps.
  workflow: z.string().min(1).max(64).optional(),
  // The note of the user for every Claude step of the task. Empty or absent: no note.
  note: taskNoteText.optional(),
});
// GET /api/tasks/profile: the profile that the Build form preselects for a repository (spec.md section 6.2).
export const taskProfileInput = z.object({ project: repoName, repo: repoName });
export type TaskProfileDto = { profile: ProfileId };
// GET /api/tasks/repos: the repositories that the token can push to, for the Build form. complete: false when REPO_LIST_MAX cut it.
export type TaskRepoListDto = { repos: { project: string; repo: string }[]; complete: boolean };
// access: "read" lists the repositories that the token can read (docs/plans/review-v2/linked-repos.md section 7.2). Absent: write.
// q: the text of a search past REPO_LIST_MAX, as "PROJECT/name" or a name. The cap fits a project key, a slash, and a name.
export const taskRepoListInput = z.object({
  access: z.enum(["write", "read"]).optional(),
  q: z.string().trim().min(2).max(511).optional(),
});
// POST /api/tasks/issue: the issue of a key before the task exists (spec.md section 6.17). One Jira read on the user's click.
export const taskIssueInput = z.object({ key: z.string().regex(TASK_KEY) });
// subtasks: the sub-tasks of the key in Jira order, from the same read (spec.md section 6.20.1).
export type TaskIssueDto = {
  key: string;
  summary: string;
  status: string | null;
  attachments: AttachmentMeta[];
  subtasks: IssueSubtask[];
};
// GET /api/tasks.
export const taskListInput = z.object({ state: z.enum(["open", "all"]).default("open") });
// POST /api/tasks/:id/answers. question: a task_question ID. choice: the index of an option. recommended: use every recommended answer.
export const taskAnswersInput = z.object({
  version,
  answers: z
    .array(
      z.object({ question: positiveInt, choice: z.number().int().min(0).optional(), text: z.string().max(MAX_TASK_ANSWER).optional() }),
    )
    .max(INTERVIEW_QUESTIONS[0]),
  recommended: z.literal(true).optional(),
});
// PUT /api/tasks/:id/docs. 422 with the line of a parse error.
export const taskDocInput = z.object({ version, doc: z.enum(TASK_DOCS), text: z.string().max(MAX_TASK_DOC) });
// POST /api/tasks/:id/plan. warning: the first-use warning of the repository is accepted.
export const taskPlanInput = z.object({
  version,
  size: taskSize,
  // An ID picks an offered command as it is. A whole command is one that the user edited or added on the plan screen. Its ID is an
  // offered ID or starts with "new-".
  commands: z.array(z.union([commandId, taskCommand])).max(MAX_TASK_COMMANDS),
  warning: z.literal(true).optional(),
  // spec.md section 6.21 (D2): the picked command patterns, by the same ID rules as commands. The approval adds them to the list of the
  // repository. Absent: the list stays. shellWarning: the first-use warning of the commands that Claude runs is accepted.
  allow: z
    .array(z.union([allowId, allowProposal.extend({ id: allowId })]))
    .max(ALLOW_MAX)
    .optional(),
  shellWarning: z.literal(true).optional(),
  // spec.md section 6.16. Absent prefix: the first prefix of Settings > Tasks. Absent existing: continue. bases: the base pick of each
  // repository of the task (section 6.16.3); each one must be the base that the plan was written on. Absent: the stored bases.
  prefix: branchPrefix.optional(),
  existing: z.enum(["continue", "new"]).optional(),
  bases: z
    .array(z.object({ taskRepo: positiveInt, branch: branchName }))
    .max(100)
    .optional(),
  // self-approved-plans.md section 3.2: who reviews a large plan. Absent with size large: "spec-pr".
  review: z.enum(PLAN_REVIEWS).optional(),
  // spec.md section 6.38: the tick "Open the PRs when they are ready". Absent: off. The approval of "Add to plan" can only turn it off.
  // True while the grant is switched off: 400.
  autoOpen: z.boolean().optional(),
  // spec.md section 6.20.5: the plan of a sub-task task. parts: the start of each plan part n; after names a part number or a tracked
  // sub-task key. existing: the found branch of the part key. track: the PR that the app follows for a sub-task with several open PRs.
  // buildsAtOnce (section 6.20.6): the parts that build at the same time. Absent: the stored value.
  subtasks: z
    .object({
      parts: z
        .array(
          z.object({
            n: positiveInt,
            start: z.enum(START_MODES),
            after: z.string().max(40).nullable(),
            existing: z.enum(["continue", "new"]).optional(),
          }),
        )
        .max(SUBTASK_PARTS_MAX),
      track: z.array(z.object({ key: z.string().regex(JIRA_KEY), pr: positiveInt })).max(SUBTASKS_READ),
      maxOpen: z.number().int().min(1).max(MAX_OPEN_CAP),
      buildsAtOnce: z.number().int().min(1).max(BUILDS_AT_ONCE_CAP).optional(),
    })
    .optional(),
});
// POST /api/tasks/:id/plan-again (spec.md section 6.20.12): the spec run starts again with text as an answer line. add: plan the sub-tasks
// that are new in Jira (section 6.20.14).
export const taskPlanAgainInput = z.object({
  version,
  text: z.string().trim().min(1).max(MAX_TASK_ANSWER),
  add: z.literal(true).optional(),
});
// GET /api/repos/:project/:repo/branches (spec.md section 6.16.3).
export const branchSearchInput = z.object({ filter: z.string().max(255).default("") });
export type BranchSearchDto = { defaultBranch: string | null; branches: { name: string; isDefault: boolean }[]; more: boolean };
// GET /api/tasks/:id/branch (spec.md section 6.16.4). Absent prefix: the stored pick, else the first prefix of Settings > Tasks.
export const branchCheckInput = z.object({ prefix: branchPrefix.optional() });
// exists: the repositories with access edit where name exists, with the remote head. taskRepo: null for the main repository. openPr: the
// synced open PR of the main repository from name to the base. nextFree: the first name with a suffix that no repository has.
// blockedBy: a server branch whose path blocks name, so git cannot create it (worktree.ts pathBlock). null: none. A branch above name comes
// before a branch below it, because it blocks nextFree too. blockedRepo:
// "PROJ/lib" when that branch is not in the main repository, else null. ruled: "PROJ/lib" when a branch rule there forbids pushes to name.
export type BranchCheckDto = {
  name: string;
  exists: { taskRepo: number | null; project: string; repo: string; head: string }[];
  openPr: number | null;
  nextFree: string;
  blockedBy: string | null;
  blockedRepo: string | null;
  ruled?: string;
};
// PUT /api/tasks/:id/base (spec.md section 6.16.3): 200, or 202 when the plan runs again on the new base. taskRepo: the repository of
// the pick (task_repo.id). Absent: the main repository.
export const taskBaseInput = z.object({ version, taskRepo: positiveInt.optional(), branch: branchName });
// spec.md section 6.12, the PR text: the title and the description of the open-PR dialog, without the key prefix and the app lines. The
// server adds them. Absent: the template text.
const prOwnText = {
  title: z.string().trim().min(1).max(MAX_PR_TITLE).optional(),
  description: z.string().max(MAX_PR_DESCRIPTION).optional(),
};
// POST /api/tasks/:id/parts/:part/pr.
export const taskPrInput = z.object({ version, reviewers: taskReviewers, ...prOwnText });
// POST /api/tasks/:id/parts/:part/prs (spec.md section 6.16.8): the rows of "Push and open PRs". One row is a retry. The cap bounds the
// request only. Each row carries the title and the description of its own PR (pr-texts-per-repo.md section 2.1).
export const taskPrsInput = z.object({
  version,
  rows: z
    .array(z.object({ taskRepo: positiveInt, reviewers: taskReviewers, ...prOwnText }))
    .min(1)
    .max(100),
});
// POST /api/tasks/:id/parts/:part/describe (spec.md section 6.12). again: a new run after a run that did not give a text. taskRepo: the
// repository of the PR (task_repo.id). Absent: the main repository.
export const taskDescribeInput = z.object({ again: z.boolean(), taskRepo: positiveInt.optional() });
// GET /api/tasks/:id/parts/:part/describe?taskRepo=N.
export const taskDescribeQuery = z.object({ taskRepo: z.coerce.number().int().positive().optional() });
// GET and POST /api/tasks/:id/parts/:part/describe: the PR text of the open-PR dialog. prefix: the fixed key part of the title. title
// and description: the template text without the prefix and the app lines. proposal: the newest run at head, null before its start.
export type TaskPrTextDto = {
  head: string;
  prefix: string;
  // The formatted title around the title field (shared/pr-title.ts titleEnds).
  before: string;
  after: string;
  title: string;
  description: string;
  proposal:
    | { state: "running"; run: number }
    | { state: "done"; run: number; title: string; description: string }
    | { state: "failed"; run: number; error: string }
    | null;
};
// POST /api/tasks/:id/repos/:taskRepo (spec.md section 6.16.5): Add (true) or Skip (false) of a proposed repository.
export const taskRepoChoiceInput = z.object({ version, add: z.boolean() });
// POST /api/tasks/:id/prs/:taskPr/pointer (spec.md section 6.16.8). newest: the user confirmed the newest base commit, because
// Bitbucket named no merge commit. leave: PointerLeave.head, when the user confirmed that these commits stay out.
export const taskPointerInput = z.object({ version, newest: z.literal(true).optional(), leave: z.string().max(64).optional() });
// The commits of the submodule branch that are in no merged PR: they are not in the merge commit and not in the source of its PR.
// head: the branch head that the server read. commits: the newest ones, at most POINTER_LEAVE_SHOWN. count: all of them.
export type PointerLeave = { head: string; count: number; commits: { hash: string; subject: string }[] };
// POST /api/tasks/:id/build. override: start without the approval of the spec PR.
export const taskBuildInput = z.object({ version, override: z.literal(true).optional() });
// POST /api/tasks/:id/parts/:part/push. force: the confirmed rebase push. It keeps the lease.
export const taskPushInput = z.object({ version, force: z.literal(true).optional() });
// POST /api/tasks/:id/size.
export const taskSizeInput = z.object({ version, size: taskSize });
// POST /api/tasks/:id/spec-change/:step.
export const specChangeInput = z.object({ version, accept: z.boolean() });
// POST /api/tasks/:id/parts/:part/fix: "Fix all" or "Fix selected" of the own review points. points: the picked open points. Absent: all.
export const taskFixInput = z.object({ version, points: z.array(z.number().int().positive()).min(1).max(500).optional() });
// POST /api/tasks/:id/stop, /parts/:part/update, /parts/:part/their-commits, /parts/:part/update/undo (spec.md section
// 6.18.6), and the other part actions.
export const taskVersionInput = z.object({ version });
// POST /api/tasks/:id/close (task-stops.md section 3.5).
export const taskCloseInput = z.object({ version, as: z.enum(TASK_ENDS) });
export type TaskCloseInput = z.infer<typeof taskCloseInput>;
// PUT /api/tasks/:id/note: the note of the user for the next Claude steps. An empty text removes the note.
export const taskNoteInput = z.object({ version, note: taskNoteText });
// POST /api/tasks/:id/resume (build-redesign.md section 2.2). Absent option: Continue applies the Continue rule. ps4-plan.md section 4:
// "leave" restores the reason before a follow-up in ready, "disarm" cancels an armed usage resume, and part names a held part.
// ps5-plan.md D3: "without" is "Go on without these fixes" of the reason blocker. D2: "setup" is "Run setup again" of the part in part.
// fix-setup-checks.md section 5.3: "repair" is "Let Claude find a fix" of the part in part. "checks" is "Run the checks again" of a reason
// in CHECK_STOPS: the checks run, and no fix run starts.
const PART_OPTIONS = new Set(["setup", "repair"]);
export const taskResumeInput = z
  .object({
    version,
    option: z.enum(["leave", "disarm", "without", "setup", "repair", "checks"]).optional(),
    part: z.number().int().positive().optional(),
  })
  .refine((v) => !PART_OPTIONS.has(v.option ?? "") || v.part !== undefined, { message: "Give the part of the option." })
  // task-commands.md section 3.5: checks with a part is "Run the checks again" of a built part.
  .refine((v) => v.option === undefined || PART_OPTIONS.has(v.option) || v.option === "checks" || v.part === undefined, {
    message: "Give a part or an option, not both.",
  });
export type TaskResumeInput = z.infer<typeof taskResumeInput>;
// POST /api/tasks/:id/parts/:part/skip-check (skip-check.md section 7). skip true: "Skip for this part" of a red check. step: the step of
// the reason (TaskBlocked.step). skip false: Undo. command: the ID of the command.
export const taskSkipCheckInput = z
  .object({ version, step: z.number().int().positive().optional(), command: z.string().min(1).max(200), skip: z.boolean() })
  .refine((v) => !v.skip || v.step !== undefined, { message: "Give the step of the reason." });
export type TaskSkipCheckInput = z.infer<typeof taskSkipCheckInput>;
// spec.md section 6.20.12: "Start <key> now" overrides the review of the lower part. "Move" with push pushes first.
export const taskStartInput = z.object({ version, override: z.literal(true) });
export const taskMoveInput = z.object({ version, push: z.literal(true).optional() });
// spec-pr-path.md SP-6: move is the confirm of "Build without a spec PR" that moves the PR of code part 1 from the spec branch.
export const taskDropInput = z.object({ version, move: z.literal(true).optional() });
// POST /api/tasks/:id/jira/:key/transitions (spec.md section 6.20.12): the transition that the user confirmed in "Move in Jira".
export const taskTransitionInput = z.object({ id: z.string().regex(/^\d{1,10}$/) });
// GET /api/tasks/:id/jira/:key/transitions. to: the status name after the move, null when Jira names none.
export type TaskTransitionsDto = { transitions: { id: string; name: string; to: string | null }[] };
// The answer of the move. status: the new status of the issue.
export type TaskJiraMoveDto = { status: string | null; task: TaskDto };
// POST /api/tasks/:id/instructions (spec.md section 6.18.6): "Tell Claude". part: absent takes the part of the current state.
export const taskInstructionsInput = z.object({
  version,
  part: positiveInt.optional(),
  text: z.string().trim().min(1).max(MAX_INSTRUCTION),
});
// POST /api/tasks/:id/parts/:part/comments (docs/plans/review-v2/ps6-ps7-plan.md section 3): the threads that go to Claude, with an
// open draft on a PR of the part. Two PRs can hold the same thread ID (build-record.md section 15.1).
export const taskCommentsInput = z.object({
  version,
  prs: z
    .array(
      z.object({
        pr: positiveInt,
        threads: z
          .array(positiveInt)
          .min(1)
          .max(MAX_REPLY_THREADS)
          .refine((t) => new Set(t).size === t.length, { message: "Give each thread once." }),
      }),
    )
    .min(1)
    .refine((p) => new Set(p.map((x) => x.pr)).size === p.length, { message: "Give each PR once." }),
});
export type TaskCommentsInput = z.infer<typeof taskCommentsInput>;
// POST /api/tasks/:id/parts/:part/ci (jenkins-logs.md section 5, JL-1): "Let Claude find the cause". pr: the pull_request row of an open PR
// of the part. build: the key of the failed build, or its name when the status has no key; null when the app holds no list of the builds,
// then the first failed one counts. log: the end of its log, as the user pasted it. Absent (JL-3): the app reads the log from the CI server.
export const taskCiInput = z.object({
  version,
  pr: z.number().int().positive(),
  build: z.string().min(1).max(1000).nullable(),
  log: z.string().trim().min(1).max(CI_PASTE_MAX).optional(),
});
export type TaskCiInput = z.infer<typeof taskCiInput>;
// POST /api/tasks/:id/parts/:part/ci/fix: "Let Claude fix it" and "Fix it anyway". step: the row of the finding (PartCiDto.step).
export const taskCiFixInput = z.object({ version, step: z.number().int().positive() });
export type TaskCiFixInput = z.infer<typeof taskCiFixInput>;
// jenkins-logs.md section 4: the state of one red build at the commit of the PR. looking: the read-only run works or waits. failed: it
// ended with no finding. change, other, unclear: the finding. fixing, fixed, no_change: the fix that the user started. A red build
// without a row, a green build, and a build of an older commit have no state.
export type CiState = "looking" | "failed" | "change" | "other" | "unclear" | "fixing" | "fixed" | "no_change";
// step: the row of the look. pr: the pull_request row. why and lines: the finding. target: the builds of the target branch at the look as
// one sentence, null when Bitbucket did not answer. error: only in state failed. summary: only in state no_change, Claude's own words.
export type PartCiDto = {
  step: number;
  pr: number;
  head: string;
  build: { key?: string | undefined; name: string; url: string | null };
  state: CiState;
  why: string | null;
  lines: string[];
  target: string | null;
  error: string | null;
  summary: string | null;
};
// POST /api/tasks/:id/allow (spec.md section 6.21): one choice for each pattern that the step asks for. shellWarning: the first-use
// warning of the commands that Claude runs is accepted.
export const taskAllowInput = z.object({
  version,
  step: positiveInt,
  decisions: z
    .array(z.object({ pattern: z.string().trim().min(1).max(ALLOW_PATTERN_MAX), choice: z.enum(ALLOW_CHOICES) }))
    .min(1)
    .max(ALLOW_REQUESTS_MAX),
  shellWarning: z.literal(true).optional(),
});
export type TaskAllowInput = z.infer<typeof taskAllowInput>;
// POST /api/tasks/:id/repo-ask (docs/plans/review-v2/add-repo.md section 5.3): the answer to the repository request of the step. base: the
// base branch in the added repository. Absent: the app picks it.
export const taskRepoAskInput = z.discriminatedUnion("choice", [
  z.object({ version, step: positiveInt, choice: z.literal("refuse") }),
  z.object({
    version,
    step: positiveInt,
    choice: z.literal("add"),
    project: z.string().regex(REPO_NAME),
    repo: z.string().regex(REPO_NAME),
    base: branchName.optional(),
  }),
]);
export type TaskRepoAskInput = z.infer<typeof taskRepoAskInput>;
// POST /api/tasks/:id/commands/:step (fix-setup-checks.md section 8): Approve or Discard for each command change of the step. n: the
// index of the change. The argv comes from the stored change, never from this input. find-commands.md section 2.5: a finder row has up
// to FOUND_COMMANDS_MAX changes, and a repair row fewer.
export const taskCommandsInput = z.object({
  version,
  decisions: z
    .array(
      z.object({
        n: z
          .number()
          .int()
          .min(0)
          .max(FOUND_COMMANDS_MAX - 1),
        choice: z.enum(["approve", "discard"]),
      }),
    )
    .min(1)
    .max(FOUND_COMMANDS_MAX),
  // task-commands.md R8: "Also save it for new tasks of <repo>".
  defaults: z.boolean().optional(),
});
export type TaskCommandsInput = z.infer<typeof taskCommandsInput>;
// PUT /api/tasks/:id/commands (task-commands.md R3): the whole command list of the task. defaults: R8, as above.
export const taskCommandListInput = z.object({
  version,
  commands: z.array(taskCommand).max(MAX_TASK_COMMANDS),
  defaults: z.boolean().optional(),
});
export type TaskCommandListInput = z.infer<typeof taskCommandListInput>;
// POST /api/tasks/:id/limit: lineBudget, "Change the limit" for this task (ps5-plan.md D1).
export const taskLimitInput = z.object({ version, lineBudget: z.number().int().min(1).max(100_000) });
// PUT /api/repos/:project/:repo/task-settings. spec_dir: a relative folder; {key} stands for the Jira key.
export const repoTaskSettingsInput = z.object({
  specDir: z
    .string()
    .min(1)
    .max(200)
    .refine((d) => !/^[/\\]|^[A-Za-z]:|\\/.test(d) && !d.split("/").includes(".."), "Use a relative folder with / separators."),
  lineBudget: z.number().int().min(1).max(100_000),
  maxOpen: z.number().int().min(1).max(20),
  approvals: z.number().int().min(0).max(20),
  commands: z.array(taskCommand).max(MAX_TASK_COMMANDS),
  // NULL: DEFAULT_TEST_GLOBS and the tests that the plan names (spec.md section 6.7, AC-B161).
  testGlobs: z.array(z.string().trim().min(1).max(TEST_GLOB_MAX)).max(TEST_GLOBS_MAX).nullable(),
  excludeGlobs: z.array(z.string().min(1).max(200)).max(50).nullable(),
  isolateHome: z.boolean(),
  // spec.md section 6.21. Absent: the stored value stays. allow: the whole list; an entry with a stored pattern keeps its ID and source.
  // shellWarning: the warning of the first list, or of a switch to Most commands or to Unrestricted, is accepted.
  shellMode: z.enum(SHELL_MODES).optional(),
  allow: z.array(allowProposal).max(ALLOW_MAX).optional(),
  bashTimeoutSec: z.number().int().min(1).max(BASH_TIMEOUT_MAX_SEC).optional(),
  shellWarning: z.literal(true).optional(),
  // spec.md section 6.3: each app-run command gets REVIEW_LOOP_TASK_CACHE, one folder per task. Absent: the stored value stays.
  taskCache: z.boolean().optional(),
  // spec.md section 6.21.1: "Claude may run the approved checks". Absent: the stored value stays. The switch to on needs shellWarning
  // while the repository has no accepted shell warning.
  runChecks: z.boolean().optional(),
});
export type TaskCreateInput = z.infer<typeof taskCreateInput>;
export type TaskAnswersInput = z.infer<typeof taskAnswersInput>;
export type TaskPlanInput = z.infer<typeof taskPlanInput>;
export type TaskPlanAgainInput = z.infer<typeof taskPlanAgainInput>;
export type RepoTaskSettingsInput = z.infer<typeof repoTaskSettingsInput>;
// warnedAt: the first-use warning of the repository was accepted then. shellWarnedAt: the same for the commands that Claude runs
// (spec.md section 6.21).
export type RepoTaskSettingsDto = Omit<
  RepoTaskSettingsInput,
  "shellMode" | "allow" | "bashTimeoutSec" | "shellWarning" | "taskCache" | "runChecks"
> & {
  project: string;
  repo: string;
  warnedAt: number | null;
  shellMode: ShellMode;
  allow: AllowEntry[];
  bashTimeoutSec: number;
  shellWarnedAt: number | null;
  taskCache: boolean;
  runChecks: boolean;
};

// task-comments.md section 3.3: one reply run on a PR of the task. prId: its number on the forge. threads: the count of its threads.
export type TaskSortDto = {
  run: number;
  project: string;
  repo: string;
  prId: number;
  status: RunStatus;
  threads: number;
  startedAt: number;
  error: string | null;
};

export type TaskAdviceDto = {
  run: number;
  part: number;
  status: "running" | "completed" | "incomplete" | "failed" | "cancelled";
  error: string | null;
  current: boolean;
  startedAt: number;
  finishedAt: number | null;
};

export type TaskQuestionDto = {
  id: number;
  source: QuestionSource;
  round: number;
  ord: number;
  text: string;
  why: string;
  kind: "choice" | "text";
  options: { label: string; detail: string }[];
  recommended: number | null;
  answer: { choice: number | null; text: string } | null;
  // docs/plans/task-builder-v2.md section 11.3. An assumption has recommended null when Claude took its text itself.
  state: AskState;
  step: number | null;
  // A push-back question (ps4-plan.md section 5, ps5-plan.md section 4.4): the review_item, the reason of its check step, Claude's
  // reason, the proof, and whether the app found the place of the proof. null for other questions and after the item is gone.
  point: { id: number; check: string | null; reason: string; cite: string; citeFound: boolean } | null;
  // pushback.md section 6.23.12: the second opinion on a push-back question. null: none yet. It never answers the question.
  advice: { recommend: "accept" | "fix"; reason: string; cite: string; run: number } | null;
  askedAt: number;
  answeredAt: number | null;
};

// docs/plans/review-v2/task-comments.md section 3.1: the state of a listed thread. choose: a sort draft answers the newest message.
// again: a reviewer wrote after the draft. decide: a revision waits on your draft. claude: a comment run works on it, or its fix waits
// for the commit. ready: a final reply, which only posts. none: you discarded the draft, or the sort found that no reply is needed. posting:
// the post of the reply is on its way. failed: that post did not go out, or the app does not know. late: a failed post whose thread has a
// newer message, so it never posts again. unresolved: the post went out, and its resolve of the thread failed.
export type CommentState = "choose" | "again" | "decide" | "claude" | "ready" | "none" | "posting" | "failed" | "late" | "unresolved";
// Why a sent thread came back. stopped: the run stopped or failed, or the app reset its work. cannot: Claude could not fix it. objection:
// Claude found new proof against the fix (section 3.7).
export type CommentBack = "stopped" | "cannot" | "objection" | "no-change" | "no-answer";
// found: the file of the cite, or the task text, holds the quote.
export type Objection = { cite: string; quote: string; found: boolean };
// docs/plans/review-v2/verdict-talk.md section 3: what a push-back rests on. decision: the sort left the point to the user.
export type PlanSource = "plan" | "answers" | "decision";
// Section 4.3 of the same plan: why the plan file keeps the old text. no-text: Fix without a talk gives no new text. missing, many: no
// match, or more than one. code: a code block holds it. format: the new text breaks the format of the file.
export type PlanKept = "no-text" | "missing" | "many" | "code" | "format";

// TaskPartDto.comments: one PR of the part. sort: the newest reply run while it runs, or after it failed while a thread waits. sort.threads: the
// count of its threads, which are also in fresh.
// groups: the threads with an open draft. key: stable while the group lives. n: the shown number. backReason: Claude's reason for cannot and
// objection. plan: the text that Fix goes against. changedAt: the user replaced this text already, else null. last: the newest message of the
// thread. change: the plan change of the user that a comment of this thread caused, while it counts (verdict-talk.md section 4.2). quote: the
// replaced text, "" for a decision. undo: DELETE /api/tasks/:id/plan-changes/:change takes it while the part and the task are open and no
// run works. file: the plan file of the branch. path: it holds the new text. why: it keeps the old one. Both null: the next comment run tries it.
// push: no push came after that. null: nothing to say. talks: the running turns of the talks about verdicts, also of a thread that groups does not list. post: the post of a posting, failed, late, or unresolved reply, with the text that it sends. unknown: it may be on the server. head: the synced source head of the PR. A thread with a failed post can be in fresh too.
export type PartCommentsDto = {
  pr: number;
  project: string;
  repo: string;
  prId: number;
  head: string | null;
  sort: { run: number; state: "running" | "failed"; threads: number; startedAt: number; error: string | null } | null;
  talks: { run: number; thread: number; place: string; startedAt: number }[];
  groups: {
    key: string;
    n: number;
    threads: {
      thread: number;
      last: number;
      state: CommentState;
      post: { id: number; body: string; error: string | null; unknown: boolean } | null;
      back: CommentBack | null;
      backReason: string | null;
      objection: Objection | null;
      comment: { author: string; text: string } | null;
      place: string;
      judgement: Judgement | null;
      verdict: Verdict | null;
      proof: ProofState;
      at: string | null;
      basis: Basis | null;
      plan: { source: PlanSource; changedAt: number | null } | null;
      change: {
        id: number;
        source: PlanSource;
        quote: string;
        now: string;
        undo: boolean;
        file: { path: string | null; why: PlanKept | null; push: boolean } | null;
      } | null;
      draft: ReviewItemDto;
    }[];
  }[];
  fresh: number[];
};

// pushed: the lease of the next push. prState and waiting: the synced PR row of pr (OPEN, MERGED, DECLINED), and the names of its
// reviewers who have not approved yet. null and [] before the first sync of the PR. A part in review without a main PR (pr null) has the
// names and the gate of the open PRs of its other repositories (no-main-pr.md).
export type TaskPartDto = {
  id: number;
  ord: number;
  kind: PartKind;
  title: string;
  branch: string;
  baseBranch: string;
  pr: number | null;
  remotePr: number | null;
  state: PartState;
  head: string | null;
  pushed: string | null;
  lines: number | null;
  usage: RunUsage | null;
  prState: string | null;
  waiting: string[];
  build: BuildDto | null;
  // spec.md section 6.20.8: the sub-task keys, the start, the part ID that it starts after, a PR that the app did not create, and the
  // plan folder (null: TaskDto.specDir). A part of a task without sub-tasks has keys [] and start null.
  keys: string[];
  start: StartMode | null;
  after: number | null;
  adopted: boolean;
  specDir: string | null;
  // spec.md sections 6.20.6 and 6.20.8. bases: the base check of this built part, as TaskDto.bases. lower: the merge of the lower part,
  // null until it merged. gate: the part gate of a part with a PR, null without a gate result. wait: the reason of the scheduler for a
  // planned part.
  bases: TaskBaseDto[];
  lower: { key: string; how: "merge" | "squash" | "other" } | null;
  gate: { pass: boolean; why: string } | null;
  wait: string | null;
  // The cause of wait, when it is the review of the lower part or another repository of a part below.
  waitKind?: StartWait;
  // The points of the own reviews of this part that "Fix all" fixes while the part waits for its PR. They stay while the PR is open.
  // Empty after the next commit of Claude's work, until its own review.
  points: TaskPointDto[];
  // spec.md section 6.25: the reason that waits in this part row while TaskDto.blocked holds the reason of another part.
  blocked: TaskBlocked | null;
  // ps4-plan.md WP-7 (part-session.md section 2.9): how a Tell Claude send of this part goes while the loop works (loop.ts instructRun).
  // live: into the stdin of the session run of the part now. queued: as the waiting message that the next run of the part reads. null:
  // no session run of the part takes a send now; canInstruct then decides.
  instructRun: "live" | "queued" | null;
  // ps6-ps7-plan.md section 4, PS6-B, and build-record.md section 15: the PR comments of each PR of a live task part, submodules deepest
  // first and the main PR last. Before the main PR opens, only the open PRs of the other repositories. null: no such PR. prId: the number on the forge. verdict, proof: outcome.ts replyVerdict and proofState of the draft. at: "path:line" of a found proof, else null. basis: null
  // without one. fresh: the threads that wait for a sort. The routes set it.
  comments: PartCommentsDto[] | null;
  // jenkins-logs.md section 5, JL-1: the state of each red build of the PRs of the part that the user asked about, newest first.
  ci: PartCiDto[];
  // The PR of the part: "Description may be out of date". null: no PR or no chip.
  descriptionStale: DescriptionStale | null;
  // spec.md section 6.38, AC-PRG31: why the app waits for the user's click on this part and what to look at, as ready sentences. Absent:
  // the PR grant is off, the app still works, the part has its PR, or the wait needs no reason. A failed push has its text in the error of
  // its row (TaskDto.prs). The routes set it from tasks/grant.ts.
  grantHold?: string;
  // spec.md AC-PRG41 and AC-PRG44: what the own review of the newest commit leaves open, only while grantHold names one of the two lists.
  // grantQuestions: its open questions. grantProblems: the titles of the blocker and major points that its check step could not settle.
  grantQuestions?: string[];
  grantProblems?: string[];
  // The folder of the app that holds the files of the sentence, only while grantHold names new files that are not in the commit.
  grantFolder?: string;
  // The folders of the part that exist on disk now, the main repository first. The routes set it from tasks/folders.ts.
  folders?: TaskFolderDto[];
  // merged-below.md: PR pr of the part merged into the branch into of another part, lower ("ABC-11"), and the target does not have the
  // code. waits: lower did not merge. checks: the app has not read its commits yet. gone: lower merged without the code. Absent: none of
  // them. reverted: the commit in the PR of lower that takes the change out again. loop: the PRs of the parts merged into each other, so only
  // "Move" ends the wait.
  away?: { pr: number; into: string; lower: string; state: "waits" | "checks" | "gone"; reverted?: string; loop?: true };
  // spec.md AC-PRG197: the part has no PR and its base is the target already. "Move" ends it as merged when the target has its change.
  canSettle?: true;
  // spec.md AC-PRG118: the app got no answer to a push of the part, so its commits can be on the server.
  lostPush?: true;
  // spec.md AC-PRG194: the sentence about the commits of a merged part that no server has, also in a done task.
  unsent?: string;
  // no-main-pr.md section 6: each PR of a part without a main PR ended, and the last base check still keeps the part open. uncommitted: the
  // user must look at the folder or the branch of the part. theirs: a task branch on the server has commits that the part does not have.
  // unread: the app could not read a repository, and it tries again.
  hold?: PartHold;
  // skip-check.md section 7: the checks whose failure the user skipped for this part. notRun: the names of the tests and lints that do not
  // run after a skipped build. Absent: no skip.
  skips?: { command: string; name: string; notRun: string[] }[];
};
// record: "Run the checks again" ends this hold, or "Run setup again" for a task without a check command.
export type PartHold = { kind: "uncommitted" | "theirs" | "unread"; text: string; record?: true };

// GET /api/tasks/:id/parts/:part/uncommitted: the repositories ("PROJ/lib") with changes that no commit holds. A push does not send them.
export type UncommittedDto = { repos: string[] };

// The worktree of one repository of a part. taskRepo: TaskRepoDto.id. branch: null for a repository on no branch, as a read-only one is.
export type TaskFolderDto = { taskRepo: number; project: string; repo: string; branch: string | null; access: RepoAccess; path: string };

// GET /api/tasks/:id/copies: the patches folder of a task, with the only backup of the work that the app moved out of the worktrees.
export type TaskCopiesDto = { path: string; files: number; bytes: number };

// A repository of the task (spec.md section 6.16.5). path: from the main repository root, null for main. project and repo: null for a
// submodule that maps to no Bitbucket repository. reason: why the task cannot change it. proposal: a repository of role added that a
// spec run proposed ("Add" and "Skip"), with Claude's reason; only proposal added is in the task.
export type TaskRepoDto = {
  id: number;
  role: RepoRole;
  project: string | null;
  repo: string | null;
  path: string | null;
  depth: number;
  access: RepoAccess;
  reason: string | null;
  baseBranch: string | null;
  proposal: "proposed" | "added" | "skipped" | null;
  proposalReason: string | null;
};

// spec.md section 6.16.9: task_pr.state. The main repository row takes it from its part.
export type TaskPrState = "changed" | "pushed" | "pr_open" | "merged" | "declined" | "failed";

// One row of "Push and open PRs" (spec.md section 6.16.8): a changed repository of a part, the submodules deepest first and the main
// repository last. id: task_pr.id for the pointer route, null for the main repository. error: the sentence of the last failed push,
// create, or pointer move. running: the step of the row that runs now. pointer: the gitlink of the parent after the PR of a submodule
// merged. reviewers: the first reviewer chips, as TaskDto.reviewers for this repository.
export type TaskPrDto = {
  // spec.md AC-PRG43: the own review of this commit failed REVIEW_TRIES times and none is complete, so the build goes on without one.
  noReview?: true;
  // spec.md AC-PRG69: one line for the user: the PR opened at another commit than the pushed one. Absent after the next push of the app.
  otherHead?: string;
  // spec.md AC-PRG84: the branch was at an older commit than the pushed one, and the click of the user sent the newer commits again. The
  // next push ends the line.
  movedBack?: string;
  // spec.md AC-PRG122: the app opened this PR by itself, and the user did not open its page in the app since then.
  appOpened?: true;
  id: number | null;
  part: number;
  taskRepo: number;
  role: RepoRole;
  project: string;
  repo: string;
  path: string | null;
  branch: string;
  baseBranch: string;
  head: string | null;
  pushed: string | null;
  // The changed files and lines of the row's diff (spec.md section 6.1, Counting). null before the first line count.
  files: number | null;
  lines: number | null;
  pr: number | null;
  remotePr: number | null;
  state: TaskPrState;
  error: string | null;
  running: "push" | "pr" | null;
  pointer: "task_branch" | "merged_commit" | null;
  // The changed submodule of this row that is not on the server yet, as "PROJ/lib". The push of this row waits for it (pr.ts pushRows).
  waits: string | null;
  // The head is the base commit or is in the merged PR, so this row has no commit for a PR. On the main row (no-main-pr.md rule 1): it has no
  // PR, and its head is the base commit, or its target has the change already and another repository of the part has one.
  same?: true;
  // no-main-pr.md rule 1: same is true, because the target has the change already. The head is not the base commit.
  landed?: true;
  // library-again.md section 3: the PR merged, and the row has new commits that are in no PR. The next base check starts a new round.
  again?: true;
  // library-again.md section 5: the merged PRs of this repository and part before the PR of the row, the oldest first. Absent: none.
  earlier?: { pr: number | null; remotePr: number | null }[];
  reviewers: string[];
  build: BuildDto | null;
};

// A point of the newest own review of a part that the loop does not fix: not a confirmed blocker or major (spec.md section 6.7).
// "Fix all" or "Fix selected" fixes them.
export type TaskPointDto = { id: number; severity: string; path: string; line: number | null; text: string };

// GET /api/tasks/:id/parts/:part/diff: the part diff from the base commit to the part head. more: the rows that the answer leaves out.
// subs: each changed submodule with access edit, from the old to the new commit of its gitlink. path: the folder in the main
// repository. error: the cache cannot give the diff. A part without a changed submodule has no subs. parent: the task repository whose
// commit moves the gitlink (task_repo.id).
export type TaskDiffFileDto = Omit<DiffFileDto, "rows"> & { rows: DiffRowDto[]; more: number };
export type TaskDiffDto = {
  base: string;
  head: string;
  files: TaskDiffFileDto[];
  subs?: {
    path: string;
    project: string;
    repo: string;
    base: string;
    head: string;
    parent: number | null;
    files: TaskDiffFileDto[];
    error?: string;
  }[];
};

// GET /api/tasks/:id/spec-change/:step: the change to the plan files that waits for the answer. A path of the step can be absent.
export type SpecDiffDto = { files: TaskDiffFileDto[] };

export type TaskStepDto = {
  id: number;
  part: number | null;
  ord: number;
  kind: StepKind;
  run: number | null;
  state: StepState;
  attempt: number;
  item: string | null;
  // made, madeNew, and newFiles stay in the database (fix-setup-checks.md section 4.2). A check can make many files.
  detail: Omit<StepDetail, "made" | "madeNew" | "newFiles">;
  // An own review only (docs/plans/review-v2/test-pass-more.md section 4): the extra pass over the changed tests. "running": it works
  // now. Absent: it is off, or the run did not come to it.
  testPass?: "running" | NonNullable<RunSummary["testPass"]>;
  startedAt: number;
  endedAt: number | null;
};

// The wait of one part (spec.md section 6.12, the part wait table; shared/task-status.ts partWait).
// large-repos.md table 7.3. review: "Start now" ends the wait. open, declined, pointer: another repository of a part below did not merge, its
// PR is declined, or that part does not point at the merged commit.
export type StartWait = "review" | "open" | "declined" | "pointer";
export type PartWaitKind =
  | "declined"
  | "spec-declined"
  | "lower"
  | "open-failed"
  | "pointer"
  | "base"
  | "open-pr"
  // no-main-pr.md section 7: the build ended, and no repository of the part has a change.
  | "no-change"
  | "conflicts"
  | "asked"
  | "late-pr"
  | "theirs"
  | "push"
  // no-main-pr.md section 6: each PR of a part without a main PR ended, and its folder has changes that no commit holds.
  | "uncommitted"
  | "replies"
  | "sorted"
  | "comments"
  | "build"
  | "changes"
  // large-repos.md section 7.3: the declined PR of another repository of the part holds the parts on top.
  | "other-declined";
// part: the task_part ID. n: the count of open-failed, late-pr, replies, sorted, and comments, and of the rewritten branches of theirs. head: the commit of a failed build.
// auto (spec.md section 6.38, AC-PRG38): only for open-pr. The PR grant still opens the PRs of the part by itself, so the user does nothing.
export type PartWait = { part: number; kind: PartWaitKind; n: number | null; head: string | null; auto?: true };

// GET /api/tasks. A row of the Tasks view. progress: the facts of the status line (spec.md section 6.12, Inbox). part: the ordinal of
// the first code part that did not merge, 0 before the build. waits: the parts that wait for the
// user, first the one that the Task view shows. working: a step of a part waits or runs. merged: every PR of the
// task merged. building: the ordinals of the code parts in their build, in order. Several parts can build at the same time (spec.md
// section 6.20.6). checklist: the open steps outside Claude (task-builder-v2.md section 5.2). spec: the state of the spec part
// (spec-pr-path.md section 3.3), null without one.
export type TaskRowDto = {
  id: number;
  project: string;
  repo: string;
  key: string;
  title: string;
  state: TaskState;
  size: TaskSize | null;
  blocked: TaskBlocked | null;
  // spec.md section 6.25: the number of part reasons that wait behind blocked.
  queued: number;
  version: number;
  updatedAt: number;
  closedAt: number | null;
  // spec.md section 6.35: the state before Close. null: the task takes no Reopen.
  closedFrom: TaskState | null;
  // task-stops.md section 3.5: null while the task is open, when its PRs merged, and when it closed before migration 082.
  closedAs?: TaskEnd | null;
  // held: the number of parts on hold (ps5-plan.md D6).
  progress: {
    planReady: boolean;
    // spec.md section 6.22.5: the plan check or its repair waits or runs.
    checking: boolean;
    part: number;
    parts: number;
    waits: PartWait[];
    working: boolean;
    merged: boolean;
    building: number[];
    held: number;
    checklist: number;
    // The last base check could not read what it needs to end a part or the task.
    unread?: true;
    spec: PartState | null;
  };
};

// The newest interview result (spec.md section 6.5) of round round. done false: the answers start round 2 when it is left.
export type TaskInterviewDto = { round: number; summary: string; unknowns: string[]; done: boolean };

// The checked plan of the newest spec run (spec.md sections 6.1 and 6.4). proposed: the size of Claude. minimum: the lowest size that
// the app rules allow; rules gives their lines. missing: the map entries that name no code at base. commands: the saved commands of the
// repository and the proposed ones, in run order. warning: the approval needs the first-use warning. approved: a medium or large plan
// waits for its spec PR.
export type TaskPlanDto = {
  proposed: TaskSize;
  minimum: TaskSize;
  rules: string[];
  budget: number;
  missing: number;
  base: string;
  // timeoutReason: why Claude proposes a longer time limit (spec.md section 6.3). task-builder-v2.md section 6.1: unused, a saved command
  // that the plan does not keep, starts unticked. local: argv[0] runs here, is missing, or is a refused cmd.exe script. null: only the
  // run can judge it, such as a path in the repository.
  commands: (TaskCommand & {
    saved: boolean;
    timeoutReason?: string;
    unused: boolean;
    local: "runs" | "missing" | "refused" | null;
  })[];
  warning: boolean;
  approved: boolean;
  // spec.md section 6.20.4, sub-task mode only (else null and []). maxOpen: the open PRs at once that Claude proposes. starts: the start
  // of each plan part with Claude's reason; skip: the part builds no open sub-task without a PR. notes: the lines of the app checks for the plan screen.
  maxOpen: { value: number; reason: string } | null;
  // title and lines: the plan part of the start, for the plan screen rows.
  starts: {
    n: number;
    keys: string[];
    start: StartMode;
    after: string | null;
    reason: string;
    skip: boolean;
    title: string;
    lines: number | null;
  }[];
  notes: string[];
  // spec.md section 6.20.14: a changed plan with parts for sub-tasks that are new in Jira waits for the approval. starts, notes, and
  // maxOpen then hold that changed plan only.
  adding: boolean;
  // spec.md section 6.22: the contracts and risks of the plan, and the app checks with the IDs a1 and up.
  contracts: SpecResult["contracts"];
  risks: SpecResult["risks"];
  checks: PlanProblem[];
  // spec.md section 6.22.7: the plan check of the plan. null: no check ran.
  check: Omit<PlanCheck, "version"> | null;
  // spec.md section 6.21 (D2): the saved command patterns of the repository (saved true, "approved before"), then the proposals of the
  // plan with the IDs "new-1" and up. warning: the text for an interpreter pattern. shellWarning: picks need the first-use warning.
  allow: { id: string; pattern: string; reason: string; saved: boolean; warning: string | null }[];
  shellWarning: boolean;
  // spec.md section 6.38, the tick "Open the PRs when they are ready". It has no first value here, because it is off each time.
  // reviewers: whom the app invites now, for each repository that the task can change. The opening reads them again.
  // null: the grant is switched off (tasks.ts PR_GRANT), so the page shows no tick.
  grant: { reviewers: { project: string; repo: string; logins: string[] }[] } | null;
};

// spec.md section 6.21: the commands that Claude may run in the repository of the task. warned: the first-use warning was accepted.
// checks: the approved checks that a shell step of the repository may run now (spec.md section 6.21.1), 0 while the switch is off.
export type TaskShellDto = { mode: ShellMode; allow: AllowEntry[]; bashTimeoutSec: number; warned: boolean; checks: number };
// The request of the step that waits on blocked kind allow. warning: "Allow for this repository" needs the first-use warning.
export type TaskAllowAskDto = { step: number; requests: AllowRequest[]; warning: boolean };
// add-repo.md section 5.2: the open repository request of the step. repo, why: the words of Claude, so plain text only.
export type TaskRepoAskDto = { step: number; repo: string; why: string };
// fix-setup-checks.md section 7: the command changes of the repair row that the reason command names. n of a decision is the index in
// proposals. stale: the approved command changed since the run, so Approve gives 409.
export type TaskCommandAskDto = { step: number; proposals: (CommandProposal & { stale: boolean })[] };
// find-commands.md section 2.5: "Find the commands" of the task. run: the running search, for Stop and Run log. ask: the open changes
// of the newest search row, for Approve and Discard through POST /api/tasks/:id/commands/:step. last: the newest search row as one
// line. The line is its summary, or the first note of a search with no change. The step detail holds all notes.
export type TaskCommandFindDto = {
  run: number | null;
  ask: TaskCommandAskDto | null;
  last: { state: "ok" | "failed" | "cancelled"; text: string } | null;
};

// One Jira sub-task of a task (spec.md section 6.20.8). statusAt: ms of the last status read. found: the branches and PRs that name the
// key. parts: the task_part IDs that build or follow it. added, removed: ms of the status read that found the key new or gone.
export type SubtaskDto = {
  key: string;
  summary: string;
  status: string | null;
  category: IssueSubtask["category"];
  statusAt: number | null;
  links: IssueLink[];
  found: FoundItem[];
  parts: number[];
  attachments: AttachmentMeta[];
  added: number | null;
  removed: number | null;
};

// GET /api/tasks/:id. docs: the plan files before their first push, null before the spec run. strip: the step strip (stepStrip).
export type TaskDto = TaskRowDto & {
  interview: TaskInterviewDto | null;
  plan: TaskPlanDto | null;
  strip: { steps: string[]; current: number };
  originPr: number | null;
  // The stored profile ID (spec.md section 6.2). null: a task made before profiles. taskProfileId gives the profile of the steps.
  profile: ProfileId | null;
  // The name of the pinned workflow (writing-subagents.md R6). null: App steps.
  workflow: string | null;
  // The note of the user for every Claude step. null: no note.
  note: string | null;
  // The PR title format of the task repository (shared/pr-title.ts), set or detected.
  titleFormat: string;
  stoppedFrom: TaskState | null;
  sizeBy: SizeSource | null;
  targetBranch: string;
  baseCommit: string | null;
  specDir: string;
  specBranch: string | null;
  estimate: SpecResult["estimate"] | null;
  settings: TaskSettings;
  docs: (Partial<Record<TaskDoc, string>> & { version: number }) | null;
  parts: TaskPartDto[];
  // Every repository of the task, the main one first.
  repos: TaskRepoDto[];
  // The rows of each built part (spec.md section 6.16.8).
  prs: TaskPrDto[];
  questions: TaskQuestionDto[];
  // pushback.md section 6.23.12: the second-opinion runs of the task, newest first. current: the run covers the open push-backs of
  // its part now. The Log tab lists every run, and the Questions form reads the newest current run of a part.
  advice: TaskAdviceDto[];
  // The reply runs on the PRs of the task, newest first, for the Log tab.
  sorts: TaskSortDto[];
  // docs/plans/task-builder-v2.md section 7.3: the details and choices that Claude decided itself, with Confirm and Change.
  assumptions: TaskQuestionDto[];
  steps: TaskStepDto[];
  createdAt: number;
  // The reviewers that the open-PR confirm starts with (spec.md section 6.9): settings.reviewers, else the reviewers of your newest
  // PR in this repository.
  reviewers: string[];
  // The build loop works on the task now, also between two steps.
  working: boolean;
  // The patches folder of the task exists (TaskCopiesDto). The routes set it.
  copies?: true;
  // spec.md section 6.17: the attachments that the issue of the task lists, and the files that the task downloaded. A file with
  // include true goes to ./context/attachments/ of each Claude step.
  attachments: AttachmentMeta[];
  files: AttachmentDto[];
  // spec.md section 6.18.6. bases: each repository of the building part that the update would change, with the commits of its base
  // since the branch point (the newest base check) and a Bitbucket PR that reports conflicts. needsBase: the newest Claude step asked for
  // the newest base, and no update ran after it. canInstruct: the Tell Claude box can send. canUndoUpdate: "Undo the update" can run.
  // canSetup: the repository has a setup command, so "Run setup again" can run on a part with a worktree (spec.md section 6.7).
  bases: TaskBaseDto[];
  needsBase: { reason: string } | null;
  canInstruct: boolean;
  canUndoUpdate: boolean;
  canSetup: boolean;
  // task-commands.md section 3.5: the list of the task has a check command, so "Run the checks again" can run on a built part.
  canChecks: boolean;
  // spec.md section 6.20: the sub-tasks in Jira order. null: the task builds no sub-tasks.
  subtasks: SubtaskDto[] | null;
  // spec.md section 6.20.9: the Jira status of the task key from the newest read, for the parent row hint. null: not known.
  issueStatus: string | null;
  // docs/plans/task-builder-v2.md section 4: the manifest lines of the build runs, for "What Claude can do in this task". They name no host.
  capabilities: string[];
  // spec.md section 6.21. allowAsk: null unless the task waits on blocked kind allow.
  shell: TaskShellDto;
  allowAsk: TaskAllowAskDto | null;
  // add-repo.md section 5.2. null unless the task waits on blocked kind repo.
  repoAsk: TaskRepoAskDto | null;
  // fix-setup-checks.md section 7. null unless the task waits on blocked kind command.
  commandAsk: TaskCommandAskDto | null;
  commandFind: TaskCommandFindDto;
  // docs/plans/task-builder-v2.md section 5.2: the checklist of the steps outside Claude, in order. Empty before the approval.
  external: TaskExternalDto[];
  // task-commands.md section 3.1: the command list of the task in run order. Before the plan approval: the defaults of the repository.
  commands: TaskCommand[];
};

// One task_external row. part: the plan part that the step follows, null for the whole task. planTask: the plan task that a build run
// moved here, null for a step of the approved plan. by and at: the last state change.
export type TaskExternalDto = {
  id: number;
  part: number | null;
  kind: ExternalKind;
  owner: ExternalOwner;
  title: string;
  why: string;
  host: string;
  planTask: string | null;
  state: ExternalState;
  by: "user" | "app" | null;
  at: number | null;
};

// POST /api/tasks/:id/external/:item (task-builder-v2.md section 11.4): done (DONE), waive (WAIVE), or reopen (REOPEN).
export const taskExternalInput = z.object({ version: z.number().int().nonnegative(), action: z.enum(["done", "waive", "reopen"]) });
export type TaskExternalInput = z.infer<typeof taskExternalInput>;
// POST /api/tasks/:id/asks/:ask (docs/plans/task-builder-v2.md section 11.3): change an assumption to another option or a note. A change
// queues one Tell Claude run. A row that an earlier confirm answered stays answered.
export const taskAskInput = z.object({
  version: z.number().int().nonnegative(),
  action: z.enum(["change"]),
  option: z.number().int().nonnegative().optional(),
  text: z.string().trim().max(ASK_NOTE_MAX).optional(),
});
export type TaskAskInput = z.infer<typeof taskAskInput>;
// POST /api/tasks/:id/plan-changes (docs/plans/review-v2/verdict-talk.md section 4.2): "Change the plan and fix". item, revision: the
// waiting verdict of a talk. draft: the revision of the draft that it replaces.
export const taskPlanChangeInput = z.object({
  version: z.number().int().nonnegative(),
  item: positiveInt,
  revision: z.number().int().nonnegative(),
  draft: z.number().int().nonnegative(),
});
export type TaskPlanChangeInput = z.infer<typeof taskPlanChangeInput>;

// taskRepo: task_repo.id. branch: the base branch that the user picked for the repository. changed: "Pick a base branch" set the branch
// after commits on the old base, so the update must run before the PR (spec.md section 6.16.7). theirs: absent when the task branch on the
// server has no commit that the task can get. rewrote: what the user does by hand after somebody rewrote that branch (AC-PRG178).
export type TaskBaseDto = {
  taskRepo: number;
  branch: string;
  newCommits: number;
  conflicted: boolean;
  changed: boolean;
  theirs?: TheirCommitsDto;
  rewrote?: string;
};
// spec.md AC-PRG97: the commits on the task branch of the server that the task does not have. newest: at most five, the newest first. hash:
// the first 12 characters. author and title: free text of other people, as one short line without control characters.
export type TheirCommitsDto = { count: number; newest: { hash: string; author: string; title: string }[] };

// 409 of a task mutation: the version is old, or the state takes no such change. task: the current task.
// field "branch": a server branch blocks a planned branch name, so the form moves the focus to the branch type.
// leave: the move of a pointer waits for a confirm. paste: the app could not read the build log, so the user can paste it.
export type TaskConflict = ApiError & { task: TaskDto; field?: "branch"; leave?: PointerLeave; paste?: true };
