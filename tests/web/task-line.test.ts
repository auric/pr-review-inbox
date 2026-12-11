// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The meta line of a task PR row (docs/plans/review-v2/spec.md section 6.12, Inbox; AC-UX9).
import { expect, test } from "bun:test";
import { taskLineText } from "../../src/web/shell/model";

console.log(`task-line.test.ts imported from ${Bun.resolveSync("../../src/web/shell/model", import.meta.dir)}`);

const line = { task: 1, key: "ABC-1", part: 2, parts: 4, status: "Waiting for review", needsYou: false };

test("a code part shows its number and the task status in lower case", () => {
  expect(taskLineText(line)).toBe("Task ABC-1: part 2 of 4 · waiting for review");
  expect(taskLineText({ ...line, status: "Needs you: tests stay red", needsYou: true })).toBe(
    "Task ABC-1: part 2 of 4 · needs you: tests stay red",
  );
});

test("the spec PR shows no part number", () => {
  expect(taskLineText({ ...line, part: null, status: "Waiting for colleagues" })).toBe("Task ABC-1 · waiting for colleagues");
});
