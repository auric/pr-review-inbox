// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/ui-polish-design.md sections 1 and 2: the section order of the detail, the closed line "How this review ran", the severity
// weights, and the check chips. Pure rules and static markup.
import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReviewItemDto, RunDto, RunSummary } from "../../src/shared/dto";
import { draftGroups, howLine, ledgerParts, runLine, sectionOrder } from "../../src/web/review/model";

console.log(`review-record.test.tsx imported from ${Bun.resolveSync("../../src/web/review/model", import.meta.dir)}`);

// src/web/api.ts reads the session token from the page when it loads. The components import it, so they load under this stub.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { RunRecord } = await import("../../src/web/review/RunLine");
const { CheckChip, Drafts, Severity } = await import("../../src/web/review/Drafts");
const { useTriage } = await import("../../src/web/review/useTriage");
if (stub) delete g.document;

const VERIFY = { candidates: 1, confirmed: 1, refuted: 0, unsure: 0, questions: 0, duplicates: 0, unchecked: 0 };
const DROP = { path: "a.ts", line: 1, anchorText: "x", body: "B.", agent: null, reason: "match" as const };
const summary = (o: { skipped?: string[]; read?: string[]; dropped?: number; verify?: boolean } = {}) =>
  ({
    summary: "The change adds a queue.",
    risks: [],
    coverage: { read: o.read ?? [], skipped: o.skipped ?? [], unavailable: [], notChecked: [] },
    dropped: Array.from({ length: o.dropped ?? 0 }, () => DROP),
    ...(o.verify && { verify: VERIFY }),
  }) as unknown as RunSummary;
const run = (o: Partial<RunDto> = {}) =>
  ({
    id: 4,
    pr: 7,
    kind: "review",
    note: "",
    profileName: "General",
    sourceHead: "a".repeat(40),
    status: "completed",
    startedAt: 1,
    finishedAt: 2,
    summary: summary(),
    ...o,
  }) as RunDto;
const finding = (id: number, o: Partial<ReviewItemDto> = {}, payload: object = {}) =>
  ({
    id,
    run: 4,
    kind: "finding",
    body: "The queue grows without a limit.",
    payload: { path: "a.ts", side: "new", line: 1, severity: "major", body: "B.", confidence: "high", ...payload },
    anchor: null,
    status: "new",
    ...o,
  }) as unknown as ReviewItemDto;
type Triage = ReturnType<typeof useTriage>;
function Probe({ onTriage, ...p }: { items: ReviewItemDto[]; summary: RunSummary; onTriage: (t: Triage) => void }) {
  const o = { ...p, meta: {}, replyItems: [], threads: [], announce() {}, focusAfter() {}, onVerdict() {} };
  onTriage(useTriage({ id: 7 } as Parameters<typeof useTriage>[0], o as unknown as Parameters<typeof useTriage>[1]));
  return null;
}
// The text as the page shows it.
const text = (html: string) => html.replace(/<[^>]+>/g, "").replaceAll("&#x27;", "'");

describe("howLine: the warning parts of the closed line", () => {
  const gap = ["The file big.bin is too large."];
  const line = (o: Partial<RunDto>, repeat = false) => howLine(run(o), repeat).map((p) => `${p.text}${p.warn ? " (warn)" : ""}`);

  test("a complete run without gaps has no part", () => {
    expect(line({})).toEqual([]);
    expect(line({ summary: null })).toEqual([]);
  });
  test("an incomplete run, gaps, and dropped findings each have one part", () => {
    expect(line({ status: "incomplete" })).toEqual(["Incomplete (warn)"]);
    expect(line({ summary: summary({ skipped: gap }) })).toEqual(["Not checked: 1 (warn)"]);
    expect(line({ summary: summary({ dropped: 1 }) })).toEqual(["1 finding dropped (warn)"]);
  });
  test("all three show in one order", () => {
    expect(line({ status: "incomplete", summary: summary({ skipped: [...gap, "B."], dropped: 2 }) })).toEqual([
      "Incomplete (warn)",
      "Not checked: 2 (warn)",
      "2 findings dropped (warn)",
    ]);
  });
  test("gaps that a row above lists stay in the line without the warning", () => {
    expect(line({ summary: summary({ skipped: gap }) }, true)).toEqual(["Not checked: 1"]);
  });
});

describe("the section order", () => {
  test("with a review the drafts come right after it; without one the description leads", () => {
    expect(sectionOrder(true)).toEqual(["run", "drafts", "runs", "about", "notes"]);
    expect(sectionOrder(false)).toEqual(["about", "notes", "run", "runs", "drafts"]);
  });
});

describe("RunRecord", () => {
  const record = (part: "review" | "rest", runs: RunDto[], row: object = {}) => {
    const props = { meta: { runner: { name: "Claude", initials: "Cl", defaults: {} } }, now: 3, answered: new Set() };
    const rows = runs.map((r) => ({
      run: r,
      state: runLine(r, undefined, []),
      stale: null,
      ledger: null,
      refuted: null,
      risks: null,
      context: "",
      ...row,
    }));
    return renderToStaticMarkup(<RunRecord {...(props as unknown as ComponentProps<typeof RunRecord>)} part={part} rows={rows} />);
  };
  const reply = run({ id: 5, kind: "reply" });

  test("beside a review row the other kinds have their own section, and only the newest run has the Log ID", () => {
    const first = record("review", [reply, run()]);
    expect(first).toContain('id="runline"');
    expect(first).toContain('data-run-kind="review"');
    expect(first).not.toContain('data-run-kind="reply"');
    expect(first).not.toContain('id="runline-log"');
    const rest = record("rest", [reply, run()]);
    expect(rest).toContain('id="runs"');
    expect(rest).toContain("Other runs");
    expect(rest).toContain('data-run-kind="reply"');
    expect(rest).not.toContain('data-run-kind="review"');
    expect(rest).toContain('id="runline-log"');
    expect(record("rest", [run()])).toBe("");
  });

  test("without a review row one section keeps every row", () => {
    const html = record("review", [reply]);
    expect(html).toContain('id="runline"');
    expect(html).toContain("Last run");
    expect(html).toContain('data-run-kind="reply"');
    expect(record("rest", [reply])).toBe("");
  });

  test("the closed line names the gaps and hides their list; the check failure stays outside", () => {
    const s = {
      ...summary({ skipped: ["The file big.bin is too large."], dropped: 1 }),
      verify: { ...VERIFY, unchecked: 2, failed: { kind: "exit" } },
    };
    const html = record("review", [run({ status: "incomplete", summary: s as unknown as RunSummary })]);
    const button = /<button[^>]*aria-expanded="false"[^>]*aria-controls="rv-4-how"[^>]*>(.*?)<\/button>/s.exec(html)?.[1] ?? "";
    expect(text(button)).toBe("How this review ran · Incomplete · Not checked: 1 · 1 finding dropped");
    const [outside = "", inside = ""] = html.split('id="rv-4-how"');
    expect(inside).toMatch(/^ hidden=""/);
    expect(inside).toContain("The file big.bin is too large.");
    expect(outside).not.toContain("The file big.bin is too large.");
    expect(outside).toContain("data-check-failed");
  });

  test("a review with nothing to tell has no line; read files alone give it without a warning", () => {
    expect(record("review", [run()])).not.toContain("How this review ran");
    const html = record("review", [run({ summary: summary({ read: ["src/a.ts"] }) })]);
    expect(html).toContain("How this review ran");
    expect(html).not.toContain("text-warn");
  });
});

describe("severity and check chips", () => {
  const sev = (s: ComponentProps<typeof Severity>["s"]) => renderToStaticMarkup(<Severity s={s} />);
  test("each severity keeps its word and has its own weight", () => {
    expect(sev("major")).toMatch(/text-major.*>Major</);
    expect(sev("minor")).toMatch(/font-medium.*>Minor</);
    expect(sev("nit")).toMatch(/text-muted-foreground.*>Nit</);
    expect(sev("blocker")).toContain("text-destructive");
  });

  test("a checked finding has no chip; the other three states have one", () => {
    expect(renderToStaticMarkup(<CheckChip label="Checked" />)).toBe("");
    for (const label of ["Low confidence", "Not checked", "Refuted"])
      expect(renderToStaticMarkup(<CheckChip label={label} />)).toContain(`data-check="${label}"`);
  });

  const drafts = (items: ReviewItemDto[], s: RunSummary) => {
    const groups = draftGroups(items, s);
    const props = {
      groups,
      questions: [],
      ledger: ledgerParts(groups, null),
      onDraft: () => {},
      isOpen: () => false,
      triage: { open: null, busy: new Set(), chips: null },
      cards: new Map(),
      talks: new Map(),
      ctx: { meta: { runner: { short: "Claude" } }, checked: groups.checked, why: null, explainRun: 9 },
    } as unknown as ComponentProps<typeof Drafts>;
    return renderToStaticMarkup(<Drafts {...props} />);
  };

  test("a run without a check says so in the head, because its rows have no chip", () => {
    const html = drafts([finding(1)], summary());
    expect(html).not.toContain("data-check=");
    expect(html).toContain("This run had no check.");
  });
  test("a checked run and drafts from Explain or Ask only do not say it; Checked stays in the row name", () => {
    const checked = drafts(
      [finding(1, {}, { verify: { verdict: "confirmed", severity: "major", reason: "R.", evidence: "" } })],
      summary({ verify: true }),
    );
    expect(checked).not.toContain("This run had no check.");
    expect(checked).toMatch(/aria-label="Draft from Claude\. Major\.[^"]* Checked\."/);
    expect(drafts([finding(1, { run: 9 }), finding(2, {}, { fromAsk: 3 })], summary())).not.toContain("This run had no check.");
  });
  test("each count of the head is a button to its first draft", () => {
    const html = drafts([finding(1), finding(2, {}, { severity: "nit" })], summary({ verify: true }));
    expect(text(/<p[^>]*data-drafts-ledger[^>]*>(.*?)<\/p>/s.exec(html)?.[1] ?? "")).toBe("1 major · 1 nit");
    expect(html).toContain('data-ledger="major"');
    expect(html).toContain('data-ledger="nit"');
  });
  // The next draft after Accept or Discard comes from the list of useTriage. The keys j and k follow the rows on the page.
  test("AC-R25: the rows, the next draft, the open draft, and the counts use one order", () => {
    const items = [
      finding(1, {}, { severity: "minor", category: "Concurrency" }),
      finding(2),
      finding(3, {}, { category: "Security" }),
      finding(4, {}, { severity: "blocker" }),
    ];
    const s = summary({ verify: true });
    let tr: Triage | undefined;
    renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <Probe
          items={items}
          summary={s}
          onTriage={(t) => {
            tr = t;
          }}
        />
      </QueryClientProvider>,
    );
    const order = [4, 3, 2, 1];
    expect(tr?.list.map((i) => i.id)).toEqual(order);
    expect(items.filter((i) => tr?.isDraftOpen(i)).map((i) => i.id)).toEqual([4]);
    expect([...drafts(items, s).matchAll(/data-draft="(\d+)"/g)].map((m) => Number(m[1]))).toEqual(order);
    expect(ledgerParts(draftGroups(items, s), null).map((p) => p.first)).toEqual([4, 3, 1]);
  });
});
