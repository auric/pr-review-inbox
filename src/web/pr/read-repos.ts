// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Linked repositories (docs/plans/review-v2/linked-repos.md sections 7.1 and 8): the rule names, the edits of the Settings list, the
// choices of its search field, and the value of each PR view line.
import type { PrReadRepoDto, ReadRepo, ReadRule } from "../../shared/dto";
import { type RepoChoice, repoChoices } from "../tasks/model";

// The rule jiraKey reads the task IDs of the PR (pr_task), which Settings > Task IDs finds.
export const RULE_NAME: Record<ReadRule, string> = {
  default: "Default branch",
  sameBranch: "Same branch name as the pull request",
  jiraKey: "Only branch that names a task ID of the pull request",
};

export const repoKey = (r: { project: string; repo: string }) => `${r.project}/${r.repo}`;

// One change of the stored list. Each PUT sends the change applied to the newest stored list.
export type ReadEdit = (list: ReadRepo[]) => ReadRepo[];

export const addRead =
  (r: { project: string; repo: string }): ReadEdit =>
  (list) =>
    list.some((x) => repoKey(x) === repoKey(r)) ? list : [...list, { project: r.project, repo: r.repo, rule: "default" }];
export const dropRead =
  (key: string): ReadEdit =>
  (list) =>
    list.filter((x) => repoKey(x) !== key);
export const ruleRead =
  (key: string, rule: ReadRule): ReadEdit =>
  (list) =>
    list.map((x) => (repoKey(x) === key ? { ...x, rule } : x));

// The search field leaves out the PR repository and the entries of the list (section 7.1). known: the repositories of the stored PRs
// and of the tasks come first, so the field finds them past the cap of the forge list.
export function readChoices(
  known: { project: string; repo: string }[],
  listed: { project: string; repo: string }[],
  self: string,
  list: ReadRepo[],
): RepoChoice[] {
  const used = new Set([self, ...list.map(repoKey)]);
  const free = (r: { project: string; repo: string }) => !used.has(repoKey(r));
  return repoChoices(known.filter(free), listed.filter(free));
}

// The sentence of the search field when the text names the PR repository or an entry of the list, case-insensitive. null: neither.
export function readEmpty(text: string, self: string, list: ReadRepo[]): string | null {
  const t = text.trim().toLowerCase();
  if (t === self.toLowerCase()) return "This is the repository of these runs.";
  const hit = list.find((x) => repoKey(x).toLowerCase() === t);
  return hit ? `${repoKey(hit)} is already in the list.` : null;
}

// The rule name inside a sentence. Only the first letter changes, so "ID" stays.
export const ruleText = (rule: ReadRule) => RULE_NAME[rule].charAt(0).toLowerCase() + RULE_NAME[rule].slice(1);

// The value of a PR view line: the branch picked for this PR, or the rule.
export function readAt(r: Pick<PrReadRepoDto, "rule" | "override">): { branch: string | null; text: string } {
  return r.override !== null ? { branch: r.override, text: r.override } : { branch: null, text: ruleText(r.rule) };
}
