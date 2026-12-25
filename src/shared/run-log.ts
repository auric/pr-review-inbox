// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Run log types. The stream shapes follow sdk.d.ts of @anthropic-ai/claude-agent-sdk 0.3.295 (Claude Code 2.1.295).
// They list only the fields the app reads. The CLI sends more.

export type RunStatus = "running" | "completed" | "incomplete" | "failed" | "cancelled";
export type RunErrorKind = "usage_limit" | "auth" | "max_turns" | "schema" | "tool_check" | "workspace" | "process" | "restart";
// docs/plans/review-v2/part-session.md sections 2.2 and 2.10: why a run ended before its result. stall and loop: the guards of the
// runner. turns: the turn cap. time: the run time limit or RUN_TIME_MAX_MS.
export type RunCut = "stall" | "loop" | "turns" | "time";
// docs/plans/review-v2/spec.md section 1.6, limit hints: the setting that raises a limit. A message names it with this exact text, and
// the web links each text to its Settings section (src/web/lib/route.ts LIMIT_SECTIONS). Old run rows have no hint.
export const LIMIT_HINTS = {
  time: "Raise the Run time limit in Settings, Run limits.",
  turns: "Raise the turn cap of the profile in Settings, Review profiles.",
  session: "Raise Session run turns in Settings, Task defaults, Advanced limits.",
} as const;
export type LimitHint = keyof typeof LIMIT_HINTS;

// One tool call in the run log. id is the tool_use id. parent is the id of the Agent call that made it.
export type RunEventStatus = "running" | "ok" | "error" | "stopped";
export type RunEvent = {
  id: string;
  seq: number;
  parent: string | null;
  // The CLI tool name. The agent tool is always "Agent".
  tool: string;
  // A path relative to the run cwd, a search pattern, or the Agent description.
  target: string;
  status: RunEventStatus;
  note: string | null;
  // Agent calls only: the subagent name.
  agent: string | null;
  // Agent calls only: the model of the subagent, and its total tokens so far (Gate B fixtures: resolvedModel, totalTokens, usage.total_tokens).
  model: string | null;
  tokens: number | null;
  // Agent calls only: the run did not define this agent. It comes from the CLI or the user's Claude config.
  builtin: boolean;
  startedAt: number;
  endedAt: number | null;
};

// The note of a Bash call keeps the last OUTPUT_BYTES bytes of its output (spec.md section 6.21, D7).
export const OUTPUT_BYTES = 4096;

// docs/plans/review-v2/spec.md section 6.21.4: the note of a Bash call that Claude Code refused, by what refused it. check: a Claude Code
// safety check, which also refuses in Most commands mode. The run log shows it as text, not as command output.
export const REFUSED_NOTE: Record<"allowlist" | "deny" | "check", string> = {
  allowlist: "Refused by the allowlist",
  deny: "Refused by the deny list",
  check: "Refused by a Claude Code safety check",
};
// integration-check.md SU14 (Gate B30a): the safety check that refuses `cd <dir> && <command>` in every mode. The label stays check.
export const CD_REFUSED_NOTE = "Claude Code refuses a command that starts with cd. Claude should give paths instead.";
export const REFUSED_NOTES: readonly string[] = [...Object.values(REFUSED_NOTE), CD_REFUSED_NOTE];
// The CLI texts of the refusals that the run sandbox gives by design (integration-check.md): a file tool outside the run folder (B8,
// fixtures/claude-synthetic/review-agent-tree.jsonl), a tool outside --tools (U86, U89), and an agent outside the agent list (B2).
const SANDBOX_TEXTS = [
  "--restricted confines the file tools to the working directory",
  "No such tool available",
  "not found. Available agents:",
];
// A failed call whose note is a sandbox refusal. The run log shows it as blocked by design, not as an error. A Bash refusal
// (REFUSED_NOTES) stays an error: in a task step, the user acts on it in Settings, Repository commands and rules.
export const sandboxRefusal = (note: string | null) => note !== null && SANDBOX_TEXTS.some((t) => note.includes(t));

// docs/plans/review-v2/design.md section 5.1: the events of the verify phase share the run with the finder events. Their id and parent
// carry this prefix, so the tool_use ids of two processes never collide, and their seq follows the last finder event.
export const CHECK_EVENT = "check:";
// The events of a salvage run (docs/plans/review-v2/spec.md section 1.6) get this prefix. They count as finder events. The salvage
// run of a check gets CHECK_EVENT first ("check:salvage:", or "check:pass<k>:salvage:"), so its events count as check events.
export const SALVAGE_EVENT = "salvage:";
// The stored events of the second run of the removed variant "second-look" (review-practice-2026-11-27.md R2) carry this prefix. They
// count as finder events.
export const SECOND_LOOK_EVENT = "second:";
// The events of the run of the variant "test-pass" (test-pass.md) get this prefix. They count as finder events.
export const TEST_PASS_EVENT = "test:";
// thorough-review.md D4: each event of arm k of a Thorough review gets this prefix. A one-run review stays untagged. Stored runs of the
// removed variant "lenses3" carry it for passes 1 to 3. The events of a pass count as finder events.
export const passEvent = (k: number) => `pass${k}:`;
// docs/plans/review-v2/recheck-findings.md section 6.2: the events of the re-check phase get this prefix. Their seq is below 0, so they
// sort before the finder events. They are no finder events: the opened-file counts leave them out.
export const RECHECK_EVENT = "recheck:";
export const eventPhase = (e: Pick<RunEvent, "id">): "recheck" | "find" | "check" =>
  e.id.startsWith(CHECK_EVENT) ? "check" : e.id.startsWith(RECHECK_EVENT) ? "recheck" : "find";

// ---------- stream-json messages (SDKMessage) ----------

export type ContentBlock = {
  type: string;
  text?: string;
  // tool_use
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  // tool_result
  tool_use_id?: string;
  content?: string | { type: string; text?: string }[];
  is_error?: boolean;
};

export type SDKAssistantMessageError =
  | "authentication_failed"
  | "oauth_org_not_allowed"
  | "account_on_hold"
  | "verification_required"
  | "billing_error"
  | "rate_limit"
  | "overloaded"
  | "invalid_request"
  | "model_not_found"
  | "server_error"
  | "unknown"
  | "max_output_tokens"
  | "cloud_credential_error";

// The token counts of one API call (fixtures/claude-synthetic/review-agent-tree.jsonl). The CLI sends more fields.
export type SDKMessageUsage = { input_tokens?: unknown; cache_read_input_tokens?: unknown; cache_creation_input_tokens?: unknown };

export type SDKAssistantMessage = {
  type: "assistant";
  message: { content: ContentBlock[]; model?: string; usage?: SDKMessageUsage };
  parent_tool_use_id: string | null;
  error?: SDKAssistantMessageError;
  session_id: string;
};

// tool_use_result: the result of an Agent call carries the subagent model and, when it ran in the foreground, its token total.
export type SDKUserMessage = {
  type: "user";
  message: { content: string | ContentBlock[] };
  parent_tool_use_id: string | null;
  tool_use_result?: { resolvedModel?: unknown; totalTokens?: unknown } | string;
  session_id: string;
};

export type SDKSystemMessage = {
  type: "system";
  subtype: "init";
  cwd: string;
  tools: string[];
  mcp_servers: { name: string; status: string }[];
  model: string;
  permissionMode: string;
  claude_code_version: string;
  agents?: string[];
  session_id: string;
};

export type SDKTaskStartedMessage = {
  type: "system";
  subtype: "task_started";
  task_id: string;
  tool_use_id?: string;
  description: string;
  subagent_type?: string;
  is_backgrounded?: boolean;
};

export type SDKTaskUpdatedMessage = {
  type: "system";
  subtype: "task_updated";
  task_id: string;
  patch: { status?: "pending" | "running" | "completed" | "failed" | "killed" | "paused"; error?: string };
};

export type SDKTaskNotificationMessage = {
  type: "system";
  subtype: "task_notification";
  task_id: string;
  tool_use_id?: string;
  status: "completed" | "failed" | "stopped";
  output_file: string;
  summary: string;
  usage?: SDKTaskUsage;
};

export type SDKTaskUsage = { total_tokens?: number; tool_uses?: number; duration_ms?: number };

export type SDKTaskProgressMessage = {
  type: "system";
  subtype: "task_progress";
  task_id: string;
  tool_use_id?: string;
  usage?: SDKTaskUsage;
};

// A refused tool call (Gates B1, B3, B17). decision_reason_type: for example "other" or "asyncAgent".
export type SDKPermissionDeniedMessage = {
  type: "system";
  subtype: "permission_denied";
  tool_name: string;
  tool_use_id?: string;
  decision_reason_type?: string;
  decision_reason?: string;
  message?: string;
};

export type SDKRateLimitEvent = {
  type: "rate_limit_event";
  rate_limit_info: { status: "allowed" | "allowed_warning" | "rejected"; resetsAt?: number; rateLimitType?: string };
};

export type SDKResultMessage = {
  type: "result";
  subtype: "success" | "error_during_execution" | "error_max_turns" | "error_max_budget_usd" | "error_max_structured_output_retries";
  is_error: boolean;
  // success only: the final text, or the error text when is_error is true.
  result?: string;
  // error subtypes only.
  errors?: string[];
  structured_output?: unknown;
  terminal_reason?: string;
  api_error_status?: number | null;
  num_turns: number;
  duration_ms: number;
  total_cost_usd: number;
  usage: Record<string, unknown>;
  modelUsage: Record<string, unknown>;
  session_id: string;
  // A result of a background task has origin.kind "task-notification".
  origin?: { kind: string };
};
