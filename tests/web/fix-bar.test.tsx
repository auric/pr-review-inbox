// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/ui-polish-design.md section 6: the bottom bar has no Apply part beside the open Judge comments panel, and "Proof not found"
// is a warning in each place. Static markup.
import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { PlanRow } from "../../src/shared/consult";
import type { FixDto, PrRow } from "../../src/shared/dto";
import { leadAttrs, leadOf } from "../../src/web/pr/lead";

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

// step: what the user did. The server renderer takes a state change during the render, so each step runs before the markup.
function Bar({ steps }: { steps: ("open" | "close")[] }) {
  const ui = useFix(pr, {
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
  });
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

const render = (fixes: FixDto[], ...steps: ("open" | "close")[]) => {
  const old = { document: g.document, HTMLElement: g.HTMLElement };
  g.document = { activeElement: null, body: null, getElementById: () => null, querySelector: () => null };
  g.HTMLElement = class {};
  try {
    const qc = new QueryClient();
    qc.setQueryData(fixesKey(pr.id), fixes);
    return renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <Bar steps={steps} />
      </QueryClientProvider>,
    );
  } finally {
    for (const k of ["document", "HTMLElement"] as const) {
      if (old[k] === undefined) delete g[k];
      else g[k] = old[k];
    }
  }
};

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
