// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The task rules of a repository in Settings, Repository commands and rules: plan folder, approvals, excluded files, line budget, and
// open PRs. The checks are the bounds of repoTaskSettingsInput, so a value that passes here passes the save route. The route gives only
// a general error for a bound, so each field names its own problem here.
import { type RepoTaskSettingsDto, repoTaskSettingsInput } from "../../shared/dto";
import { MODE_TEXT } from "../tasks/allow";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// docs/plans/settings-redesign.md section 2.2: the line of a closed repository row, such as "3 commands, Allowlist, 2 patterns". The
// patterns count only in the Allowlist mode, as in the task header (allow.ts shellText).
export const commandsSummary = (s: Pick<RepoTaskSettingsDto, "commands" | "shellMode" | "allow">) =>
  [
    s.commands.length ? count(s.commands.length, "command", "commands") : "No commands",
    MODE_TEXT[s.shellMode],
    ...(s.shellMode === "allowlist" ? [count(s.allow.length, "pattern", "patterns")] : []),
  ].join(", ");

export type RuleRows = { specDir: string; approvals: string; exclude: string; budget: string; maxOpen: string };
export type Rules = Pick<RepoTaskSettingsDto, "specDir" | "approvals" | "excludeGlobs" | "lineBudget" | "maxOpen">;
export type RuleProblems = Partial<Record<keyof RuleRows, string>>;

const shape = repoTaskSettingsInput.shape;

export const ruleRows = (s: Rules): RuleRows => ({
  specDir: s.specDir,
  approvals: String(s.approvals),
  exclude: (s.excludeGlobs ?? []).join("\n"),
  budget: String(s.lineBudget),
  maxOpen: String(s.maxOpen),
});

// The bounds come from the schema, so the text names the numbers that the server checks.
function whole(
  text: string,
  schema: { minValue: number | null; maxValue: number | null; safeParse: (v: unknown) => { success: boolean } },
) {
  const n = Number(text.trim());
  return text.trim() && schema.safeParse(n).success ? n : `Enter a whole number from ${schema.minValue} to ${schema.maxValue}.`;
}

// The values to save, and the problem of each field that cannot save. A field with a problem keeps its value of base.
export function parseRules(r: RuleRows, base: Rules): { rules: Rules; problems: RuleProblems } {
  const rules: Rules = { ...base };
  const problems: RuleProblems = {};
  const dir = shape.specDir.safeParse(r.specDir.trim());
  if (dir.success) rules.specDir = dir.data;
  else problems.specDir = r.specDir.trim() ? (dir.error.issues[0]?.message ?? "") : "Enter a folder.";
  const globs = r.exclude
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const exclude = shape.excludeGlobs.safeParse(globs.length ? globs : null);
  if (exclude.success) rules.excludeGlobs = exclude.data;
  else problems.exclude = "Enter 50 globs at most, each with 200 characters at most.";
  for (const [field, key] of [
    ["approvals", "approvals"],
    ["budget", "lineBudget"],
    ["maxOpen", "maxOpen"],
  ] as const) {
    const v = whole(r[field], shape[key]);
    if (typeof v === "number") rules[key] = v;
    else problems[field] = v;
  }
  return { rules, problems };
}
