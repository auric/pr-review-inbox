// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/ui-polish-design.md section 6: the bottom bar has no Apply part beside the open Judge comments panel, and "Proof not found"
// is a warning in each place. Static markup.
import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PlanRow } from "../../src/shared/consult";
import type { FixDto, PrRow } from "../../src/shared/dto";
import { leadAttrs, leadOf } from "../../src/web/pr/lead";
import type { ThreadModel } from "../../src/web/pr/threads";

// src/web/api.ts reads the session token from the page when it loads, so the modules load under this stub.
const g = globalThis as { document?: unknown; HTMLElement?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { useFix } = await import("../../src/web/fix/FixBar");
const { fixesKey } = await import("../../src/web/fix/data");
const { ProofLine } = await import("../../src/web/fix/Judged");
const { JudgedCell } = await import("../../src/web/consult/Consult");
if (stub) delete g.document;

console.log(`fix-bar.test.tsx imported from ${Bun.resolveSync("../../src/web/fix/FixBar", import.meta.dir)}`);

const pr = { id: 7, project: "PROJ", repo: "app", prId: 3, role: "AUTHOR" } as PrRow;
const fix = (id: number, status: string, edits: object[]) =>
  ({ run: { id, pr: 7, kind: "fix", status }, threads: [], findings: [], edits, commits: [] }) as unknown as FixDto;
// The edit of a finding, so the choices of Judge comments do not matter.
const DONE = fix(50, "completed", [{ id: 1, finding: 5, path: "src/a.ts", added: 1, removed: 1, rows: [] }]);
const RUNNING = fix(51, "running", []);
const nothing = () => {};

const OPTIONS: Parameters<typeof useFix>[1] = {
  meta: { runner: { short: "Claude", login: "claude" }, tools: {} } as never,
  hints: {} as never,
  threads: [],
  replies: [],
  findings: [],
  profile: { id: "general", name: "General", explain: false },
  busy: null,
  synced: true,
  announce: nothing,
  focusAfter: nothing,
  onLog: nothing,
  slotTaken: nothing,
  refused: () => "",
  show: nothing,
  showFindings: nothing,
  onConsult: nothing,
  onSession: nothing,
  onTask: null,
};

// step: what the user did. The server renderer takes a state change during the render, so each step runs before the markup.
function Bar({ steps }: { steps: ("open" | "close")[] }) {
  const ui = useFix(pr, OPTIONS);
  const step = steps.shift();
  if (step === "open") ui.openWith([]);
  if (step === "close") ui.closeSheet();
  const lead = leadOf({ open: 0, posts: 0, reviewing: false, own: true, edits: ui.ready, need: ui.need, rereview: false });
  return (
    <footer data-lead={lead} data-open={ui.sheetOpen}>
      {ui.bar(leadAttrs("apply", lead, true))}
    </footer>
  );
}

const markup = (fixes: FixDto[], el: ReactElement) => {
  const old = { document: g.document, HTMLElement: g.HTMLElement };
  g.document = { activeElement: null, body: null, getElementById: () => null, querySelector: () => null };
  g.HTMLElement = class {};
  try {
    const qc = new QueryClient();
    qc.setQueryData(fixesKey(pr.id), fixes);
    return renderToStaticMarkup(<QueryClientProvider client={qc}>{el}</QueryClientProvider>);
  } finally {
    for (const k of ["document", "HTMLElement"] as const) {
      if (old[k] === undefined) delete g[k];
      else g[k] = old[k];
    }
  }
};

const render = (fixes: FixDto[], ...steps: ("open" | "close")[]) => markup(fixes, <Bar steps={steps} />);

describe("the bottom bar beside the Judge comments panel", () => {
  test("the panel is closed: the bar has Apply, and Apply leads", () => {
    const html = render([DONE]);
    expect(html).toContain('data-lead="apply" data-open="false"');
    expect(html).toContain('id="fix-apply-50"');
  });

  test("the panel is open: no Apply part, and Apply does not lead", () => {
    const html = render([DONE], "open");
    expect(html).toContain('data-lead="review" data-open="true"');
    expect(html).not.toContain("data-fixbar");
  });

  test("the panel closes: the part and the lead come back", () => {
    const html = render([DONE], "open", "close");
    expect(html).toContain('data-lead="apply" data-open="false"');
    expect(html).toContain('id="fix-apply-50"');
  });

  test("the running part stays beside the open panel", () => {
    const html = render([RUNNING, DONE], "open");
    expect(html).toContain('data-open="true"');
    expect(html).toContain("Fix: checking the points and proposing edits");
    expect(html).not.toContain("fix-apply-");
  });
});

// Two threads wait for the user, and one waits for the reviewer.
const threads = ["your", "your", "theirs"].map((turn, i) => ({ id: 10 + i, turn })) as unknown as ThreadModel[];
function TaskButton({ onTask, act }: { onTask: ((finding: boolean) => void) | null; act?: (ui: ReturnType<typeof useFix>) => void }) {
  const ui = useFix(pr, { ...OPTIONS, threads, onTask });
  act?.(ui);
  return <div data-need={ui.need}>{ui.button(leadAttrs("judge", "judge", true))}</div>;
}

// build-record.md section 15.8: the PR of a live task.
describe("the button of a task PR", () => {
  test("the name, the count of the comments that wait, and the lead", () => {
    const html = markup([], <TaskButton onTask={nothing} />);
    expect(html).toContain('data-need="2"');
    expect(html).toContain('aria-label="Comments in the task, 2 comments wait for you"');
    expect(html).not.toContain("Judge comments");
  });

  test("the tooltip says why the click opens the task", () => {
    let label = "";
    markup(
      [],
      <TaskButton
        onTask={nothing}
        act={(ui) => {
          const hint = ui.button(leadAttrs("judge", "judge", true));
          if (isValidElement<{ label: string }>(hint)) label = hint.props.label;
        }}
      />,
    );
    expect(label).toBe("Claude works on this branch only in the task. Opens the task at this pull request. Key: F.");
  });

  test("on another PR the button stays Judge comments", () => {
    const html = markup([], <TaskButton onTask={null} />);
    expect(html).toContain("Judge comments");
    expect(html).not.toContain("Comments in the task");
  });

  test("the button and key F open the task, and only Fix of a finding says so", () => {
    const calls: boolean[] = [];
    markup(
      [],
      <TaskButton
        onTask={(finding) => calls.push(finding)}
        act={(ui) => {
          ui.open();
          ui.open(10, true);
          ui.openFinding(5);
        }}
      />,
    );
    expect(calls).toEqual([false, false, true]);
  });
});

describe("the proof line", () => {
  const row = (found: boolean): PlanRow => ({
    n: 1,
    id: "T10",
    verdict: "reject",
    reason: "R",
    reply: null,
    item: null,
    act: "reject",
    text: "",
    proof: { path: "src/a.ts", line: 5, quote: "q", found },
  });

  test("a missing proof is a warning with its icon, in the panel and in the session answer", () => {
    for (const el of [<ProofLine key="p" r={{ proof: "missing", at: null }} />, <JudgedCell key="c" r={row(false)} />])
      expect(renderToStaticMarkup(el)).toMatch(/font-semibold text-warn"><svg[^>]*lucide-triangle-alert.*<\/svg>Proof not found/);
  });

  test("a found proof names its place and is no warning", () => {
    for (const el of [<ProofLine key="p" r={{ proof: "found", at: "src/a.ts:5" }} />, <JudgedCell key="c" r={row(true)} />]) {
      const html = renderToStaticMarkup(el);
      expect(html.replace(/<[^>]+>/g, "")).toContain("Quote found at src/a.ts:5");
      expect(html).not.toContain("text-warn");
    }
  });
});
