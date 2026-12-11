// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { describe, expect, test } from "bun:test";
import { allDocsText, docPath, SIZE_LINE } from "../../src/web/tasks/model";

describe("Copy all of the Spec tab", () => {
  test("joins the listed files in plan order, each under its name, with one blank line between them", () => {
    const docs = { tasks: "# Tasks\n\n- T1\n\n", design: "# Design\n", spec: "# Spec\n", plan: null };
    expect(allDocsText({ docs } as never)).toBe("# design.md\n\n# Design\n\n# spec.md\n\n# Spec\n\n# tasks.md\n\n# Tasks\n\n- T1\n");
  });

  test("a small task copies card.md only; a small task of before PS9 copies plan.md; a medium task copies brief.md", () => {
    expect(allDocsText({ docs: { card: "# Card\n" } } as never)).toBe("# card.md\n\n# Card\n");
    expect(allDocsText({ docs: { plan: "# Plan\n" } } as never)).toBe("# plan.md\n\n# Plan\n");
    expect(allDocsText({ docs: { brief: "# Brief\n" } } as never)).toBe("# brief.md\n\n# Brief\n");
  });
});

// part-session.md section 2.19 and section 3 item 9.
describe("plan levels on the plan screen", () => {
  test("the card shows without the spec folder, because it stays outside the repository", () => {
    expect(docPath("specs/K-1/", "card")).toBe("card.md");
    expect(docPath("specs/K-1/", "brief")).toBe("specs/K-1/brief.md");
    expect(docPath("specs/K-1", "tasks")).toBe("specs/K-1/tasks.md");
  });

  test("the size lines name the card and the brief", () => {
    expect(SIZE_LINE).toEqual({
      small: "Small: one PR whose description is the task card.",
      medium: "Medium: one PR with a short brief and the code.",
      large: "Large: the code comes in small PRs, one after another.",
    });
  });
});
