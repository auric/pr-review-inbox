// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The Tell box offers "Update from <base>" for a git update request (model.ts asksGitUpdate and gitNote).
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TaskBaseDto } from "../../src/shared/dto";
import { asksGitUpdate, type GitNote, gitNote } from "../../src/web/tasks/model";
import { TellClaude } from "../../src/web/tasks/TellClaude";

describe("asksGitUpdate", () => {
  const yes = [
    "rebase on develop",
    "Rebase onto origin/main please",
    "merge develop into this",
    "Merge the latest develop into this branch.",
    "update from main",
    "Update this branch from master first",
    "pull the latest master",
    "pull in develop and fix the tests",
    "sync with upstream",
    "bring in the latest changes from develop",
    "resolve the conflicts with the base",
    "Fix the conflict with the target branch",
    "rebase on release/2.1",
    "Please merge release/2.1 in.",
    "Rename the flag. Then rebase onto develop.",
    "updating from the base branch now",
  ];
  for (const s of yes) test(`matches: ${s}`, () => expect(asksGitUpdate(s, "release/2.1")).toBe(true));

  const no = [
    "fix the merge function",
    "use merge sort for the rows",
    "the merge of two maps loses keys",
    "update the docs",
    "update main.ts",
    "rename main() to run",
    "update the main menu",
    "update the base class",
    "sync the target platform list",
    "pull request title is wrong",
    "fix the conflict between the two flags",
    "resolve the conflicts",
    "merge(main, other) drops keys",
    "rebase the pointer to the base address",
    "the upstream code is wrong",
    "merge the two main loops",
    "update release/2.10",
  ];
  for (const s of no) test(`does not match: ${s}`, () => expect(asksGitUpdate(s, "release/2.1")).toBe(false));
});

describe("gitNote", () => {
  const base = (o: Partial<TaskBaseDto> = {}): TaskBaseDto => ({
    taskRepo: 1,
    branch: "develop",
    newCommits: 0,
    conflicted: false,
    changed: false,
    ...o,
  });
  const part = (o: { state?: "implementing" | "self_reviewed" | "pr_open"; bases?: TaskBaseDto[] } = {}) => ({
    branch: "task/ABC-1-x",
    baseBranch: "develop",
    state: o.state ?? "self_reviewed",
    bases: o.bases ?? [base()],
  });
  const free = { blocked: null };
  const ask = "rebase on develop";

  test("no request or no box gives no note", () => {
    expect(gitNote(free, part(), "open", "rename the flag", "Claude")).toBeNull();
    expect(gitNote(free, part(), "none", ask, "Claude")).toBeNull();
    expect(gitNote(free, null, "open", ask, "Claude")).toBeNull();
  });
  test("a moved, conflicted, or changed base offers the update", () => {
    for (const b of [{ newCommits: 3 }, { conflicted: true }, { changed: true }])
      expect(gitNote(free, part({ bases: [base(b)] }), "open", ask, "Claude")).toEqual({ kind: "offer", base: "develop" });
  });
  test("a base without new commits says that the branch has it", () => {
    expect(gitNote(free, part(), "open", ask, "Claude")).toEqual({ kind: "current", branch: "task/ABC-1-x", base: "develop" });
  });
  test("the reasons of tasks.ts updateTarget, in its order", () => {
    const moved = part({ bases: [base({ newCommits: 1 })] });
    const red = { blocked: { kind: "red" as const, step: 5, text: "Needs you: red." } };
    expect(gitNote(red, moved, "open", ask, "Claude")).toEqual({
      kind: "refused",
      text: "Claude does not run git. Update from develop cannot start now. Needs you: red.",
    });
    const update = { blocked: { kind: "update" as const, step: 5, text: "The update stopped." } };
    expect(gitNote(update, moved, "open", ask, "Claude")).toEqual({ kind: "offer", base: "develop" });
    for (const box of ["busy", "live", "queued"] as const)
      expect(gitNote(free, moved, box, ask, "Claude")).toEqual({
        kind: "refused",
        text: "Claude does not run git. Update from develop cannot start now. Claude or the checks are working.",
      });
    expect(gitNote(free, part({ state: "implementing", bases: [] }), "open", ask, "Claude")).toEqual({
      kind: "refused",
      text: "Claude does not run git. Update from develop cannot start now. This part is not built yet.",
    });
  });
});

describe("TellClaude shows the note of its text", () => {
  const html = (note: GitNote | null) =>
    renderToStaticMarkup(
      createElement(TellClaude, {
        draft: { task: 1, part: 0 },
        runner: "Claude",
        box: "open",
        pending: false,
        restore: { id: 1, text: "rebase on develop" },
        onSend: async () => {},
        gitNote: (text) => (text === "rebase on develop" ? note : null),
        onUpdate: async () => {},
      }),
    );
  test("offer: the note, Update from <base>, and Send anyway", () => {
    const h = html({ kind: "offer", base: "develop" });
    expect(h).toContain(
      "Claude does not run git. Use Update from develop to bring develop into this branch. Claude resolves the conflicts.",
    );
    expect(h).toContain(">Update from develop</button>");
    expect(h).toContain("Send to Claude anyway</button>");
  });
  test("current and refused: the line, and the usual Send", () => {
    const h = html({ kind: "current", branch: "task/ABC-1-x", base: "develop" });
    expect(h).toContain("task/ABC-1-x already has the newest develop.");
    expect(h).not.toContain("Update from");
    expect(h).toContain("Send to Claude</button>");
    expect(html({ kind: "refused", text: "Claude does not run git. Update from develop cannot start now. X." })).toContain(
      "cannot start now. X.",
    );
    expect(html(null)).not.toContain("data-git-note");
  });
});
