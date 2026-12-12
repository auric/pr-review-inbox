// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/linked-repos.md sections 7.1 and 8: the list edits of Settings, the choices of its search field, and the value of
// each PR view line.
import { describe, expect, test } from "bun:test";
import type { ReadRepo } from "../../src/shared/dto";
import { addRead, dropRead, RULE_NAME, readAt, readChoices, readEmpty, ruleRead, ruleText } from "../../src/web/pr/read-repos";
import { repoMatches } from "../../src/web/tasks/model";

const app: ReadRepo = { project: "PROJ", repo: "app", rule: "sameBranch" };
const lib: ReadRepo = { project: "PROJ", repo: "lib", rule: "default" };

describe("Settings list edits", () => {
  test("add appends a new entry with the default rule, and a stored entry stays as it is", () => {
    expect(addRead({ project: "PROJ", repo: "lib" })([app])).toEqual([app, lib]);
    const list = [app];
    expect(addRead({ project: "PROJ", repo: "app" })(list)).toBe(list);
  });

  test("remove and rule change touch only the named entry and keep the order", () => {
    expect(dropRead("PROJ/app")([app, lib])).toEqual([lib]);
    expect(ruleRead("PROJ/lib", "jiraKey")([app, lib])).toEqual([app, { ...lib, rule: "jiraKey" }]);
    expect(ruleRead("PROJ/old", "jiraKey")([app])).toEqual([app]);
  });

  test("a change applies to the newest stored list, so two quick changes both reach the server", () => {
    const first = ruleRead("PROJ/app", "default");
    const second = dropRead("PROJ/lib");
    expect(second(first([app, lib]))).toEqual([{ ...app, rule: "default" }]);
  });
});

describe("search field choices", () => {
  test("the PR repository and the listed entries are no choice", () => {
    const listed = [
      { project: "PROJ", repo: "tests" },
      { project: "PROJ", repo: "app" },
      { project: "PROJ", repo: "lib" },
      { project: "OTHER", repo: "app" },
    ];
    expect(readChoices([], listed, "PROJ/tests", [app]).map((c) => c.key)).toEqual(["PROJ/lib", "OTHER/app"]);
  });

  test("known repositories come first and reach the choices when the cut forge list lacks them", () => {
    const known = [
      { project: "PROJ", repo: "tests" },
      { project: "PROJ", repo: "repo_name" },
      { project: "PROJ", repo: "app" },
    ];
    const choices = readChoices(known, [{ project: "OTHER", repo: "lib" }], "PROJ/tests", [app]);
    expect(choices.map((c) => c.key)).toEqual(["PROJ/repo_name", "OTHER/lib"]);
    expect(repoMatches(choices, "proj/repo").items.map((c) => c.key)).toEqual(["PROJ/repo_name"]);
  });

  test("the own repository and a listed entry get their own sentence instead of no match", () => {
    expect(readEmpty(" proj/TESTS ", "PROJ/tests", [app])).toBe("This is the repository of these runs.");
    expect(readEmpty("proj/app", "PROJ/tests", [app])).toBe("PROJ/app is already in the list.");
    expect(readEmpty("PROJ/other", "PROJ/tests", [app])).toBeNull();
  });
});

describe("PR view line", () => {
  test("an override shows the branch, else the rule name in a sentence", () => {
    expect(readAt({ rule: "sameBranch", override: "feature/x" })).toEqual({ branch: "feature/x", text: "feature/x" });
    expect(readAt({ rule: "default", override: null })).toEqual({ branch: null, text: "default branch" });
    expect(readAt({ rule: "jiraKey", override: null }).text).toBe("only branch that names a task ID of the pull request");
  });

  test("every rule has a name, and the sentence form keeps the rest of the name", () => {
    for (const rule of ["default", "sameBranch", "jiraKey"] as const) {
      expect(RULE_NAME[rule].length).toBeGreaterThan(0);
      expect(ruleText(rule).slice(1)).toBe(RULE_NAME[rule].slice(1));
    }
  });
});
