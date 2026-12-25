// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import type { RunDto } from "../../src/shared/dto";
import { kindRuns } from "../../src/web/review/model";

const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { getRun, showStarted } = await import("../../src/web/review/data");
if (stub) delete g.document;

const run = (id: number, status: RunDto["status"]) => ({ id, pr: 4, kind: "ask", status, stale: null }) as unknown as RunDto;
test("a started ask does not show a run again whose detail already shows its end", () => {
  const qc = new QueryClient();
  qc.setQueryData(["runs", "pr", 4], [run(1, "running")]);
  qc.setQueryData(["run", 1], { run: run(1, "cancelled"), events: [], items: [] });
  showStarted(qc, 4, run(2, "running"));
  expect(kindRuns(qc.getQueryData(["runs", "pr", 4])).map((r) => r.id)).toEqual([2]);
});
test("an ask that still runs keeps its row", () => {
  const qc = new QueryClient();
  qc.setQueryData(["runs", "pr", 4], [run(1, "running")]);
  qc.setQueryData(["run", 1], { run: run(1, "running"), events: [], items: [] });
  showStarted(qc, 4, run(2, "running"));
  expect(kindRuns(qc.getQueryData(["runs", "pr", 4])).map((r) => r.id)).toEqual([2, 1]);
});

test.each([
  ["cancelled", true],
  ["completed", true],
  ["running", false],
] as const)("a run detail with %s refetches the asks list that shows the run as running: %s", async (status, stale) => {
  const qc = new QueryClient();
  const asks = ["pr", 4, "asks"];
  qc.setQueryData(asks, [{ run: run(1, "running"), answer: null, parent: null, draft: null }]);
  const real = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ run: run(1, status), events: [], items: [] })) as unknown as typeof fetch;
  try {
    await getRun(qc, 1);
  } finally {
    globalThis.fetch = real;
  }
  expect(qc.getQueryState(asks)?.isInvalidated).toBe(stale);
});
