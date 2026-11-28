// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The run log shows the refusals of the run sandbox as blocked by design. The texts come from the gate facts in integration-check.md.
import { expect, test } from "bun:test";
import { CD_REFUSED_NOTE, REFUSED_NOTE, sandboxRefusal } from "../../src/shared/run-log";

test("the recorded sandbox refusals count; a real tool failure does not", () => {
  // stream.ts note(): the tool_use_error tags go, and the white space folds to one space.
  const notes = [
    "C:\\rl-synthetic\\app\\secret.txt is outside C:\\rl-synthetic\\work; --restricted confines the file tools to the working directory.",
    "Error: No such tool available: Write",
    "No such tool available: Edit. Edit is disabled for this session",
    "Agent type 'general-purpose' not found. Available agents: rl-reviewer",
  ];
  for (const n of notes) expect(sandboxRefusal(n)).toBe(true);
  // A Bash refusal of a task step needs the user, so it stays an error.
  for (const n of [null, "", "File does not exist.", "ENOENT: no such file or directory", ...Object.values(REFUSED_NOTE), CD_REFUSED_NOTE])
    expect(sandboxRefusal(n)).toBe(false);
});
