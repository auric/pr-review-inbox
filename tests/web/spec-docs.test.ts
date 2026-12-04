// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { describe, expect, test } from "bun:test";
import { allDocsText } from "../../src/web/tasks/model";

describe("Copy all of the Spec tab", () => {
  test("joins the listed files in plan order, each under its name, with one blank line between them", () => {
    const docs = { tasks: "# Tasks\n\n- T1\n\n", design: "# Design\n", spec: "# Spec\n", plan: null };
    expect(allDocsText({ docs } as never)).toBe("# design.md\n\n# Design\n\n# spec.md\n\n# Spec\n\n# tasks.md\n\n# Tasks\n\n- T1\n");
  });

  test("a small task copies plan.md only", () => {
    expect(allDocsText({ docs: { plan: "# Plan\n" } } as never)).toBe("# plan.md\n\n# Plan\n");
  });
});
