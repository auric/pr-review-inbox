// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/ux-audit-2026-12-22.md findings 12 and 13: which run row opens the findings, and "Show the answer" on a finished Ask row.
import { describe, expect, test } from "bun:test";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { RunDto } from "../../src/shared/dto";
import { againStart, againTell, opensFindings, runLine } from "../../src/web/review/model";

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

describe("a cancelled run (ux-review-2026-11-27.md N3)", () => {
  const html = (o: Partial<RunDto>, starting: ComponentProps<typeof RunRecord>["starting"] = {}, taskPr = false) => {
    const r = run({ kind: "review", status: "cancelled", ...o });
    const props = { meta: { runner: { name: "Claude" } }, now: 3, starting, taskPr } as unknown as ComponentProps<typeof RunRecord>;
    const row = { run: r, state: runLine(r, undefined, []), stale: null, ledger: null, refuted: null, risks: null, context: "" };
    return renderToStaticMarkup(<RunRecord {...props} part="review" rows={[row]} answered={new Set()} />);
  };

  const again = { threads: [101], findings: [] };

  test("a cancelled review, ask, reply, or fix run offers Start again, and not while a start of its kind is on its way", () => {
    for (const o of [{}, { kind: "ask", question: "Q?" }, { kind: "reply", again }, { kind: "fix", again }] as const) {
      const kind = (o as Partial<RunDto>).kind ?? "review";
      expect(html(o)).toContain(">Start again<");
      expect(html(o, { [kind]: true })).toMatch(/disabled="">Starting…</);
      expect(html(o, { describe: true })).toContain(">Start again<");
    }
    for (const o of [
      // An old run that did not store its inputs, the other kinds, and the runs that you did not cancel.
      { kind: "reply" },
      { kind: "fix" },
      { kind: "explain" },
      { status: "failed" },
      { kind: "ask", question: "Q?", status: "failed" },
      { status: "running", finishedAt: null },
    ] as const)
      expect(html(o)).not.toContain("Start again");
  });

  test("on the PR of a live task, the Task view handles the comments, so a reply or fix run offers no Start again", () => {
    for (const kind of ["reply", "fix"] as const) expect(html({ kind, again }, {}, true)).not.toContain("Start again");
    expect(html({}, {}, true)).toContain(">Start again<");
    expect(html({ kind: "ask", question: "Q?" }, {}, true)).toContain(">Start again<");
  });

  test("a follow-up fix run keeps its text, and names itself as the source of its pasted output", () => {
    const tell = { text: "The build fails.", output: 0, threads: [101], findings: [], anyway: false };
    expect(againTell(run({ kind: "fix", tell }))).toEqual({ text: "The build fails." });
    expect(againTell(run({ kind: "fix", tell: { ...tell, output: 12 } }))).toEqual({ text: "The build fails.", outputOf: 4 });
    expect(againTell(run({ kind: "fix" }))).toBeUndefined();
  });

  test("the new start keeps the kind, the profile, and the choices of the run", () => {
    expect(againStart(run({ kind: "review", profile: "deep", since: null }))).toEqual({ rereview: false, from: { profile: "deep" } });
    const setup = { volume: "thorough" } as const;
    const since = { head: "b".repeat(40), incremental: true };
    expect(againStart(run({ kind: "review", profile: "deep", since, setup }))).toEqual({
      rereview: true,
      from: { profile: "deep", setup },
    });
    expect(html({ setup })).toContain("show “Show everything”");
  });
});
