// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The note of a task (066_task_note.sql): the Build form field, its input check, and the note in the Task view header.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { taskCreateInput, taskNoteInput } from "../../src/shared/dto";
import { MAX_INSTRUCTION } from "../../src/shared/task";
import { NOTE_FOLD, noteEditable, noteFolds, noteHelp } from "../../src/web/tasks/model";
import { TaskNote } from "../../src/web/tasks/TaskNote";

for (const m of ["web/tasks/model", "web/tasks/TaskNote", "shared/dto"])
  console.log(`task-note.test.tsx imported from ${Bun.resolveSync(`../../src/${m}`, import.meta.dir)}`);

const html = (note: string | null, editable = true) =>
  renderToStaticMarkup(<TaskNote note={note} runner="Claude" editable={editable} onSave={async () => {}} />);

describe("the note of a task in the web", () => {
  test("the Build form input takes a note up to MAX_INSTRUCTION characters after the trim, and the help names the use", () => {
    const base = { project: "P", repo: "r", key: "ABC-1" };
    expect(taskCreateInput.parse({ ...base, note: "  Read the ponytail skill first. " }).note).toBe("Read the ponytail skill first.");
    expect(taskCreateInput.safeParse({ ...base, note: "x".repeat(MAX_INSTRUCTION) }).success).toBe(true);
    expect(taskCreateInput.safeParse({ ...base, note: "x".repeat(MAX_INSTRUCTION + 1) }).success).toBe(false);
    expect(taskNoteInput.safeParse({ version: 1, note: "" }).success).toBe(true);
    expect(taskNoteInput.safeParse({ note: "a" }).success).toBe(false);
    expect(noteHelp("Claude", "Jira")).toBe(
      "Claude reads this note in every step of the task. Use it for rules that the Jira task does not hold, for example: Read the ponytail skill first.",
    );
  });

  test("the header shows a short note open, folds a long one, offers Edit only on an open task, and shows nothing for a closed task without a note", () => {
    const short = html("Read the ponytail skill first.");
    expect(short).toContain("Note for Claude: </span>Read the ponytail skill first.");
    expect(short).not.toContain("<details");
    expect(short).toContain("Edit the note");
    const long = html("x".repeat(NOTE_FOLD + 1));
    expect(long).toContain("<details");
    expect(noteFolds("a\nb")).toBe(true);
    expect(noteFolds("x".repeat(NOTE_FOLD))).toBe(false);
    expect(html(null)).toContain("Add a note for Claude");
    expect(html("Keep it.", false)).not.toContain("Edit the note");
    expect(html(null, false)).toBe("");
    expect([noteEditable({ state: "implementing" }), noteEditable({ state: "done" }), noteEditable({ state: "failed" })]).toEqual([
      true,
      false,
      false,
    ]);
  });
});
