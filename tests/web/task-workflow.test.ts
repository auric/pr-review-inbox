// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/writing-subagents.md R8 (AW3a): the Workflow select of the Build form offers App steps and each workflow that
// the server can pin, by the same ID and name.
import { describe, expect, test } from "bun:test";
import { SHIPPED_PROFILES } from "../../src/server/review/catalog";
import { PRESET_WORKFLOW, pinWorkflow, presetAgents } from "../../src/server/tasks/agents";
import { taskCreateInput } from "../../src/shared/dto";
import { WORKFLOW_CHOICES } from "../../src/web/tasks/model";

const profile = SHIPPED_PROFILES[0] as (typeof SHIPPED_PROFILES)[number];

describe("the Workflow select of the Build form", () => {
  test("App steps comes first and sends no workflow; each other choice is a workflow that the server pins under its name", () => {
    const [none, ...pinned] = WORKFLOW_CHOICES;
    expect(none).toEqual({ id: "", name: "App steps" });
    expect(taskCreateInput.safeParse({ project: "P", repo: "r", key: "ABC-1", workflow: none?.id }).success).toBe(false);
    expect(pinned).toEqual([{ id: PRESET_WORKFLOW.id, name: PRESET_WORKFLOW.name }]);
    for (const w of pinned) {
      expect(taskCreateInput.safeParse({ project: "P", repo: "r", key: "ABC-1", workflow: w.id }).success).toBe(true);
      expect(pinWorkflow(w.id, presetAgents(profile))?.name).toBe(w.name);
    }
  });
});
