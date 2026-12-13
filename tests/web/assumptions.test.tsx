// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/task-builder-v2.md sections 7.3 and 11.3 (TB-5a): the list of Claude's assumptions on the Task view. One element tree
// per case.
import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { TaskDto, TaskQuestionDto } from "../../src/shared/dto";

// src/web/api.ts reads the session token of the page at import.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { Assumptions } = await import("../../src/web/tasks/Assumptions");
if (stub) delete g.document;

console.log(`assumptions.test.tsx imported from ${Bun.resolveSync("../../src/web/tasks/Assumptions", import.meta.dir)}`);

const row = (id: number, o: Partial<TaskQuestionDto> = {}): TaskQuestionDto => ({
  id,
  source: "loop",
  round: 1,
  ord: id,
  text: `Decision ${id}.`,
  why: "",
  kind: "choice",
  options: [{ label: "Instead", detail: `Other way ${id}.` }],
  recommended: null,
  answer: null,
  state: "assumed",
  step: 3,
  point: null,
  askedAt: 1,
  answeredAt: null,
  ...o,
});
const LEVEL = row(1, {
  text: "Which log level?",
  why: "The task does not say.",
  options: [
    { label: "info", detail: "Logs each call." },
    { label: "debug", detail: "Logs only in debug mode." },
  ],
  recommended: 0,
});

const decode = (h: string) => h.replaceAll("<!-- -->", "").replaceAll("&quot;", '"').replaceAll("&#x27;", "'");
const markup = (state: TaskDto["state"], assumptions: TaskQuestionDto[]) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <Assumptions t={{ id: 1, version: 4, state, assumptions } as unknown as TaskDto} runner="Claude" />
    </QueryClientProvider>,
  );
const html = (state: TaskDto["state"], assumptions: TaskQuestionDto[]) => decode(markup(state, assumptions));
// Each button: its label and whether it is disabled.
const buttons = (state: TaskDto["state"], assumptions: TaskQuestionDto[]) =>
  [...markup(state, assumptions).matchAll(/<button([^>]*)>/g)].map((m) => {
    const attrs = m[1] ?? "";
    return [decode(/aria-label="([^"]*)"/.exec(attrs)?.[1] ?? ""), /\sdisabled=""/.test(attrs)];
  });

describe("Claude's assumptions on the Task view", () => {
  test("no assumption shows nothing", () => {
    expect(html("implementing", [])).toBe("");
  });

  test("an open assumption shows what Claude took, the other way, and Confirm and Change", () => {
    const h = html("implementing", [LEVEL, row(2)]);
    expect(h).toContain("Claude's assumptions");
    expect(h).toContain("2 to check. Claude went on with each one.");
    expect(h).toContain("Why: The task does not say.");
    expect(h).toContain("Claude took: info. Logs each call.");
    expect(h).toContain("Other way: debug. Logs only in debug mode.");
    expect(h).toContain("Instead: Other way 2.");
    expect(buttons("implementing", [LEVEL, row(2)])).toEqual([
      ['Confirm "Which log level?"', false],
      ['Change "Which log level?"', false],
      ['Confirm "Decision 2."', false],
      ['Change "Decision 2."', false],
    ]);
  });

  test("Change waits for the build or ready; a final task locks both buttons", () => {
    const interview = html("interview", [row(2)]);
    expect(buttons("interview", [row(2)])).toEqual([
      ['Confirm "Decision 2."', false],
      ['Change "Decision 2."', true],
    ]);
    expect(interview).toContain("You can change an assumption while Claude builds the task or when the task is ready.");
    expect(buttons("done", [row(2)])).toEqual([
      ['Confirm "Decision 2."', true],
      ['Change "Decision 2."', true],
    ]);
  });

  test("a confirmed row says Confirmed; a changed row says Changed with the pick and the note", () => {
    const rows: TaskQuestionDto[] = [
      { ...LEVEL, state: "answered", answer: { choice: 0, text: "" } },
      row(2, { state: "overridden", answer: { choice: 0, text: "Keep it off in tests." } }),
    ];
    const h = html("ready", rows);
    expect(h).toContain("You checked each one.");
    expect(h).toContain(">Confirmed<");
    expect(h).toContain(">Changed<");
    expect(h).toContain("Your change: Instead. Other way 2. Keep it off in tests.");
    expect(h).not.toContain("Other way: debug");
    expect(buttons("ready", rows)).toEqual([]);
  });
});
