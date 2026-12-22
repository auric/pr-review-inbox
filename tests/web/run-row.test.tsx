// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/ux-audit-2026-12-22.md findings 12 and 13: which run row opens the findings, and "Show the answer" on a finished Ask row.
import { describe, expect, test } from "bun:test";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { RunDto } from "../../src/shared/dto";
import { opensFindings, runLine } from "../../src/web/review/model";

// src/web/api.ts reads the session token from the page when it loads. The components import it, so they load under this stub.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { RunRecord } = await import("../../src/web/review/RunLine");
if (stub) delete g.document;

const run = (o: Partial<RunDto>) =>
  ({
    id: 4,
    pr: 7,
    kind: "ask",
    note: "",
    profileName: "General",
    sourceHead: "a".repeat(40),
    status: "completed",
    startedAt: 1,
    finishedAt: 2,
    ...o,
  }) as RunDto;

describe("the row of an Ask run", () => {
  const html = (o: Partial<RunDto>, answered: number[]) => {
    const r = run(o);
    const props = { meta: { runner: { name: "Claude" } }, now: 3, onAsk: () => {} } as unknown as ComponentProps<typeof RunRecord>;
    const row = { run: r, state: runLine(r, undefined, []), stale: null, ledger: null, refuted: null, risks: null, context: "" };
    return renderToStaticMarkup(<RunRecord {...props} part="review" rows={[row]} answered={new Set(answered)} />);
  };

  test("a finished Ask with an answer offers Show the answer; a running one and one without an answer do not", () => {
    expect(html({}, [4])).toContain("Show the answer");
    expect(html({}, [])).not.toContain("Show the answer");
    expect(html({ status: "running", finishedAt: null }, [4])).not.toContain("Show the answer");
    expect(html({ status: "failed" }, [4])).not.toContain("Show the answer");
  });
});

describe("a click in Review runs", () => {
  test("only a finished review opens the findings", () => {
    expect(opensFindings(run({ kind: "review" }))).toBe(true);
    expect(opensFindings(run({ kind: "review", status: "incomplete" }))).toBe(true);
    for (const o of [
      { kind: "review", status: "running" },
      { kind: "review", status: "failed" },
      { kind: "ask" },
      { kind: "explain" },
    ] as const)
      expect(opensFindings(run(o))).toBe(false);
    expect(opensFindings(undefined)).toBe(false);
  });
});
