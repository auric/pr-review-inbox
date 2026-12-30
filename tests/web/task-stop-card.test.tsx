// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/task-stops.md section 2: the card of a stop holds the status, the form, and the buttons in one place. Static markup.
import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { MetaDto, TaskDiffFileDto, TaskDto, TaskQuestionDto } from "../../src/shared/dto";
import { stepDetail } from "../../src/shared/task";
import type { TaskAt } from "../../src/web/tasks/model";
import { part, step, task } from "../support/task-samples";

// src/web/api.ts reads the session token from the page when it loads, so the module loads under this stub.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { TaskView } = await import("../../src/web/tasks/TaskView");
const { SpecChangeBody } = await import("../../src/web/tasks/SpecChange");
if (stub) delete g.document;

console.log(`task-stop-card.test.tsx imported from ${Bun.resolveSync("../../src/web/tasks/TaskView", import.meta.dir)}`);

const meta = {
  runner: { short: "Claude" },
  forge: { name: "Bitbucket" },
  context: [],
  profiles: [{ id: "general", name: "General", kind: "review" }],
} as unknown as MetaDto;

function page(o: Partial<TaskDto>, at: TaskAt | null = null) {
  const client = new QueryClient();
  client.setQueryData(["task", 1], task(o));
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TaskView id={1} meta={meta} at={at} onPr={() => {}} onSection={() => {}} />
    </QueryClientProvider>,
  );
}
// The markup of the first element that has the attribute, to its end tag.
function element(html: string, attr: string) {
  const at = html.indexOf(attr);
  if (at < 0) return null;
  const start = html.lastIndexOf("<", at);
  const tag = /^<(\w+)/.exec(html.slice(start))?.[1];
  let depth = 0;
  for (const m of html.slice(start).matchAll(new RegExp(`<(/?)${tag}\\b`, "g"))) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(start, start + m.index);
  }
  return null;
}
const card = (html: string) => element(html, "data-task-stop");
const visible = (html: string) => {
  const away = element(html, 'hidden=""');
  return away ? html.replace(away, "") : html;
};

const question: TaskQuestionDto = {
  id: 1,
  source: "loop",
  round: 1,
  ord: 0,
  text: "Keep the old behavior?",
  why: "",
  kind: "choice",
  options: [
    { label: "Keep it", detail: "" },
    { label: "Drop it", detail: "" },
  ],
  recommended: 0,
  answer: null,
  state: "open",
  step: 9,
  point: null,
} as TaskQuestionDto;
const PROPOSAL = {
  ...{
    n: 0,
    id: "test",
    repo: null,
    name: "Unit tests",
    kind: "test",
    old: null,
    argv: ["bun", "test"],
    timeoutSec: 600,
    why: "",
    stale: false,
  },
};
const CHANGE = step({
  id: 9,
  kind: "implement",
  part: 7,
  detail: stepDetail.parse({ specChange: { paths: ["design.md"], hashes: {} }, notes: ["The limit is 10."] }),
});
const building = { state: "implementing" as const, parts: [part({ state: "implementing" })] };
const at = (kind: string, text: string, o: object = {}) =>
  ({ ...building, blocked: { kind, step: 9, text: `Needs you: ${text}` }, ...o }) as unknown as Partial<TaskDto>;
// The stop, the mark of its form, and the main button.
const STOPS: [string, Partial<TaskDto>, string, string][] = [
  ["question", at("question", "Claude asks: x", { questions: [question] }), 'id="task-questions"', "Send answers"],
  ["change", at("spec_change", "Claude proposes a change.", { steps: [CHANGE] }), 'aria-label="Change to the plan"', "Accept the change"],
  [
    "allow",
    at("allow", "Claude asks to allow a command.", {
      allowAsk: { step: 9, requests: [{ pattern: "bun *", command: "bun x", reason: "" }], warning: false },
    }),
    'id="task-allow"',
    "Continue",
  ],
  [
    "command",
    at("command", "Claude proposes a command.", { commandAsk: { step: 9, proposals: [PROPOSAL] } }),
    'id="task-commands"',
    "Continue",
  ],
  [
    "repo",
    at("repo", "Claude needs another repository: PROJ/lib.", { repoAsk: { step: 9, repo: "PROJ/lib", why: "x" } }),
    'id="task-repo-ask"',
    "Add the repository",
  ],
];

describe("AC-PRG303: one card with the status, the form, and the buttons", () => {
  test.each(STOPS)("%s", (_, o, form, main) => {
    const html = page(o);
    const c = card(html) ?? "";
    const text = o.blocked?.text ?? "none";
    const places = [c.indexOf('id="task-status"'), c.indexOf(text), c.indexOf(form), c.indexOf("data-primary")];
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(places).not.toContain(-1);
    expect(c.slice(c.indexOf("data-primary"))).toContain(`>${main}</button>`);
    // The card stands directly under the title. The steps and the task setup come below it.
    expect(html.indexOf('aria-label="Steps"')).toBeGreaterThan(html.indexOf(c) + c.length);
    // The form shows one time, and the status line says the stop one time.
    expect(html.split(form)).toHaveLength(2);
    expect(html).not.toContain("data-task-state");
    // AC-PRG305: the one send button of the form is the main button.
    const sends = c.match(/<button[^>]* type="submit"/g) ?? [];
    expect(sends.length).toBe(form === 'aria-label="Change to the plan"' ? 0 : 1);
  });

  test("a stop without a form, and the checklist of a merged task, stand in the card too", () => {
    const red = card(page(at("red", "the tests fail."))) ?? "";
    expect(red).toContain("Needs you: the tests fail.");
    expect(red).toContain("data-primary");
    const row = { id: 1, part: 1, kind: "merge", owner: "user", title: "Merge the lib PR", why: "", host: "", planTask: null };
    const merged = page({
      state: "ready",
      parts: [part({ state: "pr_open", remotePr: 101, prState: "MERGED" })],
      external: [{ ...row, state: "open", by: null, at: null }],
    } as unknown as Partial<TaskDto>);
    expect(card(merged)).toContain("Merge the lib PR");
    expect(merged.replace(card(merged) ?? "", "")).not.toContain("Merge the lib PR");
  });

  test("a task that does not wait for the user has no card", () => {
    expect(card(page({ ...building, working: true }))).toBeNull();
  });
});

describe("AC-PRG304: a form shows only beside its main button", () => {
  const parts = [
    part({ keys: ["ABC-11"], state: "implementing" }),
    part({ id: 8, ord: 2, keys: ["ABC-12"], branch: "feature/ABC-12-other", state: "implementing" }),
  ];
  test.each(STOPS)("%s: the focus on another part hides the form", (_, o, form, main) => {
    const two = { ...o, parts, subtasks: [], blocked: { ...o.blocked, part: 7 } } as Partial<TaskDto>;
    const first = page(two);
    expect(visible(first)).toContain(form);
    expect(first).toContain(`>${main}</button>`);
    const other = visible(page(two, { part: 8, pr: 1, by: null }));
    expect(other).not.toContain(form);
    expect(other).toMatch(/data-primary[^>]*>Go to ABC-11/);
  });
});

describe("AC-PRG316: the card shows the changed text of the plan before the answer", () => {
  const P = "specs/ABC-1/plan.md";
  const file = (o: Partial<TaskDiffFileDto>, lines = 1): TaskDiffFileDto => ({
    path: P,
    oldPath: P,
    binary: false,
    added: lines,
    removed: 0,
    rows: Array.from({ length: lines }, (_, k) => ({ kind: "add" as const, old: 1, new: k + 1, text: `Line ${k + 1} <img src=x>` })),
    more: 0,
    ...o,
  });
  const body = (o: Partial<Parameters<typeof SpecChangeBody>[0]>) =>
    renderToStaticMarkup(<SpecChangeBody runner="Claude" paths={[P]} error={null} {...o} />);
  const plain = (html: string) => html.replace(/<[^>]*>/g, "|").replace(/\|+/g, "|");

  test("a short change shows directly, as plain text", () => {
    const html = body({ files: [file({})] });
    expect(plain(html)).toStartWith("|Claude changed 1 plan file, 1 line.|");
    expect(plain(html)).toContain("Line 1 &lt;img src=x&gt;");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("overflow-y-auto");
  });

  test("a long change stands in one box with its own scroll, which the keyboard reaches", () => {
    const html = body({
      paths: [P, "specs/ABC-1/notes.md"],
      files: [file({}, 20), file({ path: "specs/ABC-1/notes.md", oldPath: null, more: 3 }, 20)],
    });
    expect(plain(html)).toContain("Claude changed 2 plan files, 40 lines. Scroll in the box to read all of it.");
    expect(html.split("overflow-y-auto").length).toBe(2);
    expect(html).toContain('tabindex="0"');
    expect(plain(html)).toContain("|specs/ABC-1/notes.md|New file, +20 −0|");
    expect(plain(html)).toContain("|3 more lines are not shown.|");
    // One paragraph that fills the screen.
    const tall = file({ rows: [{ kind: "add", old: 1, new: 1, text: "word ".repeat(500) }] });
    expect(body({ files: [tall] })).toContain("overflow-y-auto");
  });

  test("a deleted, a moved, a binary, and a missing file each have one sentence", () => {
    const text = plain(
      body({
        paths: ["a.md", "b.md", "c.png", "d.md"],
        files: [
          file({ path: null, oldPath: "a.md", added: 0, removed: 1 }),
          file({ path: "e.md", oldPath: "b.md" }),
          file({ path: "c.png", oldPath: "c.png", binary: true, rows: [] }),
        ],
      }),
    );
    expect(text).toContain("|a.md|Deleted, +0 −1|");
    expect(text).toContain("|b.md|This file is now e.md.|");
    expect(text).toContain("|c.png|Binary file. The diff has no lines to show.|");
    expect(text).toContain("|d.md|The app cannot show the change to this file.|");
  });

  test("the read runs, or it fails: the paths stay, and the card keeps both buttons", () => {
    expect(body({})).toContain('aria-label="Loading the change"');
    const text = plain(body({ error: "The folder is gone." }));
    expect(text).toContain("The app cannot show the changed text. The folder is gone. You can still answer.");
    expect(text).toContain(P);
    const html = page({
      state: "implementing",
      parts: [part({ state: "implementing" })],
      steps: [step({ id: 9, part: 1, kind: "spec_change", detail: stepDetail.parse({ specChange: { paths: [P] } }) })],
      blocked: { kind: "spec_change", step: 9, text: "Needs you: Claude proposes a change to the spec." },
    });
    expect(card(html)).toContain(P);
    expect(card(html)).toContain("Accept the change");
    expect(card(html)).toContain("Reject");
  });
});
