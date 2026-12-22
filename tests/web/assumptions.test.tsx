// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/task-builder-v2.md sections 7.3 and 11.3 (TB-5a): the decisions that Claude made, on the Task view. One element tree
// per case.
import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { TaskDto, TaskQuestionDto } from "../../src/shared/dto";
import { task } from "../support/task-samples";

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
  advice: null,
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
      <Assumptions t={task({ version: 4, state, assumptions })} runner="Claude" />
    </QueryClientProvider>,
  );
const html = (state: TaskDto["state"], assumptions: TaskQuestionDto[]) => decode(markup(state, assumptions));
// Each button: its label and whether it is disabled.
const buttons = (state: TaskDto["state"], assumptions: TaskQuestionDto[]) =>
  [...markup(state, assumptions).matchAll(/<button([^>]*)>/g)].map((m) => {
    const attrs = m[1] ?? "";
    return [decode(/aria-label="([^"]*)"/.exec(attrs)?.[1] ?? ""), /\sdisabled=""/.test(attrs)];
  });

// The text of each element whose class list holds cls.
const withClass = (h: string, cls: string) =>
  [...h.matchAll(/<span class="([^"]*)">([^<]*)<\/span>/g)].flatMap((m) => ((m[1] ?? "").split(" ").includes(cls) ? [m[2]] : []));

describe("decisions of Claude on the Task view", () => {
  test("no decision shows nothing", () => {
    expect(html("implementing", [])).toBe("");
  });

  test("an open decision shows what Claude took, its reason, the muted other way, and Change only", () => {
    const rows = [LEVEL, row(2), row(3, { why: "It reads one file." })];
    const h = html("implementing", rows);
    expect(h).toContain(">Decisions Claude made</h3>");
    expect(h).toContain("Claude chose these to keep going. Nothing waits for you. Change one if you disagree.");
    expect(h).not.toContain("to check");
    expect(h).toContain("Claude took: info. Logs each call.");
    // The reason is plain secondary text. The other way is muted and smaller.
    expect(withClass(h, "text-ink-2")).toEqual(["Why: The task does not say.", "Why: It reads one file."]);
    expect(withClass(h, "text-muted-foreground")).toEqual([
      "Instead: debug. Logs only in debug mode.",
      "Instead: Other way 2.",
      "Instead: Other way 3.",
    ]);
    // A row of before the why field has no reason line.
    expect(h.match(/Why:/g)?.length).toBe(2);
    expect(h).not.toContain("Confirm");
    expect(buttons("implementing", rows)).toEqual([
      ['Change "Which log level?"', false],
      ['Change "Decision 2."', false],
      ['Change "Decision 3."', false],
    ]);
  });

  test("Change waits for the build or ready; a final task locks it and drops the hint", () => {
    const interview = html("interview", [row(2)]);
    expect(buttons("interview", [row(2)])).toEqual([['Change "Decision 2."', true]]);
    expect(interview).toContain("Nothing waits for you. You can change one while Claude builds the task or when the task is ready.");
    const done = html("done", [row(2)]);
    expect(buttons("done", [row(2)])).toEqual([['Change "Decision 2."', true]]);
    expect(done).toContain("Claude chose these to keep going. Nothing waits for you.</p>");
  });

  test("a row confirmed before says Confirmed; a changed row says Changed with the pick and the note", () => {
    const rows: TaskQuestionDto[] = [
      { ...LEVEL, state: "answered", answer: { choice: 0, text: "" } },
      row(2, { state: "overridden", answer: { choice: 0, text: "Keep it off in tests." } }),
    ];
    const h = html("ready", rows);
    expect(h).toContain("Claude chose these to keep going. Nothing waits for you.</p>");
    expect(h).toContain(">Confirmed<");
    expect(h).toContain(">Changed<");
    expect(h).toContain("Your change: Instead. Other way 2. Keep it off in tests.");
    expect(h).not.toContain("Instead: debug");
    expect(buttons("ready", rows)).toEqual([]);
  });

  test("more than 3 decisions fold behind Show all", () => {
    const five = [1, 2, 3, 4, 5].map((i) => row(i));
    const h = html("implementing", five);
    expect(["Decision 1.", "Decision 3.", "Decision 4.", "Decision 5."].map((x) => h.includes(x))).toEqual([true, true, false, false]);
    expect(buttons("implementing", five).at(-1)).toEqual(["", false]);
    expect(markup("implementing", five)).toMatch(/<button[^>]*aria-expanded="false"[^>]*>Show all 5<\/button>/);
    expect(html("implementing", five.slice(0, 3))).not.toContain("Show all");
  });
});
