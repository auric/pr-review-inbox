// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// spec.md section 6.20.15: over SUBTASKS_READ sub-tasks, the done ones go out first, and the note names what the app leaves out.
import { describe, expect, test } from "bun:test";
import { SUBTASKS_READ, subtasksCutText, subtasksKept } from "../../src/shared/task";

const subs = (cats: string[]) => cats.map((c, i) => ({ key: `ABC-${i + 1}`, category: c === "d" ? "done" : "new" }));

describe("subtasksKept", () => {
  test("a short list stays whole, in Jira order", () => {
    const list = subs(["d", "o", "d", "o"]);
    expect(subtasksKept(list)).toEqual(list);
    expect(subtasksCutText("ABC-1", list)).toBeNull();
  });

  test("done sub-tasks at the start do not use up the places of the open ones", () => {
    const list = subs([...Array(15).fill("d"), ...Array(10).fill("o")]);
    const kept = subtasksKept(list);
    expect(kept).toHaveLength(SUBTASKS_READ);
    expect(kept.filter((s) => s.category !== "done")).toHaveLength(10);
    // The done ones that stay are the first ones, and the order is the Jira order.
    expect(kept.map((s) => s.key)).toEqual([...list.slice(0, 10), ...list.slice(15)].map((s) => s.key));
    expect(subtasksCutText("ABC-1", list)).toBe("ABC-1 has 25 sub-tasks. The app reads 20. It leaves out 5 done sub-tasks.");
  });

  test("more than 20 open sub-tasks: the first 20 open ones, no done one", () => {
    const list = subs(["d", ...Array(22).fill("o"), "d"]);
    const kept = subtasksKept(list);
    expect(kept.map((s) => s.key)).toEqual(list.slice(1, 21).map((s) => s.key));
    expect(subtasksCutText("ABC-1", list)).toBe("ABC-1 has 24 sub-tasks. The app reads 20. It leaves out 2 done and 2 open sub-tasks.");
  });
});
