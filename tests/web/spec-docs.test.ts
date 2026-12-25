// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { describe, expect, test } from "bun:test";
import { parseCard, renderDocs, toPlan } from "../../src/server/tasks/plan";
import { specResult } from "../../src/shared/task";
import { allDocsText, docPath, docView, SIZE_LINE } from "../../src/web/tasks/model";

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

// spec.md section 6.4: the plan files hold a line grammar. The view turns it into lists.
describe("the tasks grammar in the Spec tab", () => {
  const part = {
    n: 1,
    kind: "part",
    title: "Lock",
    goal: "One lock per entry.",
    lines: 10,
    acceptance: [{ id: "A1", text: "The lock is in the loop." }],
    tests: [{ test: "a.test.ts", proves: ["A1"] }],
    tasks: ["First", "Second"].map((title, i) => ({ id: `T${i + 1}`, title, files: ["a.ts"], run: ["a.test.ts"], done: "It passes." })),
  };
  const spec = specResult.parse({
    title: "T",
    size: "small",
    estimate: { parts: 1, lines: 10, files: 1, modules: ["cache"], db: false, api: false, unknowns: [] },
    map: [{ path: "a.ts", line: 1, symbol: "", kind: "change", what: "The loop." }],
    change: "C",
    design: null,
    spec: null,
    parts: [part],
    external: [{ id: "E1", kind: "manual_verify", title: "Watch staging", after: 1, host: "", why: "Only a person sees it." }],
    testing: { commands: [], services: [], notes: "" },
    flag: null,
    questions: [],
    coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
  });
  const card = renderDocs("K-1", "T", "small", toPlan(spec, "a".repeat(40), [], [])).card as string;

  test("each header line, task, task line, and Why line of a real card is a list item", () => {
    expect("error" in parseCard(card, [])).toBe(false);
    expect(docView("card", card)).toBe(`# Card: K-1 T

## Tasks

- Size: small
- Estimate: 1 part, about 10 changed lines, 1 file, modules: cache
- Flags: none
- Unknowns: none

## Part 1: Lock (kind: part)

Goal: One lock per entry.

Acceptance:
- [ ] A1.1 The lock is in the loop.

Tests:
- a.test.ts: proves A1.1


Tasks:

- [ ] T1.1 First
  - Files: a.ts
  - Run: a.test.ts
  - Done when: It passes.
- [ ] T1.2 Second
  - Files: a.ts
  - Run: a.test.ts
  - Done when: It passes.

## Outside Claude

- E1 [you] Watch staging (manual_verify, after part 1)  
  Why: Only a person sees it.
`);
  });

  test("a done task keeps its tick, a moved task says so, and Windows line ends work", () => {
    const text = "# Tasks: K-1 T\r\n\r\n### [x] T1.1 First\r\nRun: a\r\n\r\n### [-] T1.2 Second\r\nRun: b\r\n";
    expect(docView("tasks", text)).toContain("- [x] T1.1 First\n  - Run: a\n- T1.2 Second (moved to the outside steps)\n  - Run: b\n");
  });

  test("text outside the tasks grammar stays as it is", () => {
    const text = "# Plan: K-1 T\n\n## Change\n\nSize: a word\nWhy: a reason\n";
    expect(docView("design", `${text}\n## Tasks\n\nSize: small\n`)).toBe(`${text}\n## Tasks\n\nSize: small\n`);
    expect(docView("plan", text)).toBe(text);
    expect(docView("brief", `${text}\n## Tasks\n\nSize: small`)).toBe(`${text}\n## Tasks\n\n- Size: small`);
  });
});
