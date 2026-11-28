// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The miss analysis of 2026-11-28 (docs/plans/review-v2/review-ledger.md): the opt-in variants "verify-scope" (verify prompts only)
// and "spec-focus" (finder prompts only). Pure parts only. The default prompt bytes stay pinned in prompt.test.ts.
import { describe, expect, test } from "bun:test";
import {
  architecture,
  DO_NOT_FLAG,
  mainAgent,
  NO_CONTEXT,
  promptVersion,
  type ReviewContext,
  reviewerAgent,
  SHIPPED_PROFILES,
  SPEC_FOCUS_LINES,
  salvageAgent,
  sharedRules,
  specFocus,
  VERIFY_SCOPE_DOCS,
  VERIFY_SCOPE_UNSURE,
  verifierAgent,
  verifyAgent,
  verifyScope,
} from "../../src/server/review/catalog";
import type { Variant } from "../../src/shared/dto";
import { REVIEW_PROMPT_VERSION } from "../../src/shared/review";

console.log(`verify-scope.test.ts imported from ${Bun.resolveSync("../../src/server/review/catalog", import.meta.dir)}`);

type Shipped = (typeof SHIPPED_PROFILES)[number];
const general = SHIPPED_PROFILES[0] as Shipped;
const withV = (p: Shipped, ...v: Variant[]) => ({ ...p, variants: [...p.variants, ...v] });
const lines = (prompt: string) => prompt.split("\n");
const FULL: ReviewContext = {
  taskFile: true,
  attachments: true,
  history: true,
  questions: true,
  rereview: false,
  instructions: true,
  goal: true,
  prContext: true,
  notes: true,
  plan: false,
};
const CONTEXTS = [NO_CONTEXT, FULL, { ...FULL, rereview: true }];
const UNSURE = "unsure: the code that you can read neither confirms nor refutes it. In reason, name what is missing.";
const LAST_ITEM = `- ${DO_NOT_FLAG.at(-1)}`;
const reviews = SHIPPED_PROFILES.filter((p) => !p.explain);
const flags = [
  [false, false],
  [true, false],
  [false, true],
  [true, true],
] as const;

// got minus added equals base, and each added line comes once.
function onlyAdded(base: string[], got: string[], added: string[]) {
  for (const x of added) expect(got.filter((y) => y === x)).toHaveLength(1);
  expect(got.filter((x) => !added.includes(x))).toEqual(base);
  expect(got).toHaveLength(base.length + added.length);
}

describe("variant verify-scope (miss analysis 2026-11-28)", () => {
  test("no shipped profile has it", () => {
    for (const p of SHIPPED_PROFILES) expect(verifyScope(p)).toBe(false);
  });

  test("both verify prompts get the unsure lines after the unsure line and the doc lines after the do-not-flag list", () => {
    for (const p of reviews)
      for (const c of CONTEXTS)
        for (const [q, r] of flags)
          for (const build of [(x: Shipped) => verifyAgent(x, c, q, r), (x: Shipped) => verifierAgent(x, c, q, r)]) {
            const base = lines(build(p).prompt);
            const got = lines(build(withV(p, "verify-scope")).prompt);
            const u = got.indexOf(UNSURE);
            expect(got.slice(u + 1, u + 1 + VERIFY_SCOPE_UNSURE.length)).toEqual(VERIFY_SCOPE_UNSURE);
            const d = got.indexOf(LAST_ITEM);
            expect(got.slice(d + 1, d + 1 + VERIFY_SCOPE_DOCS.length)).toEqual(VERIFY_SCOPE_DOCS);
            onlyAdded(base, got, [...VERIFY_SCOPE_UNSURE, ...VERIFY_SCOPE_DOCS]);
          }
  });

  test("it touches no finder prompt and keeps the do-not-flag list", () => {
    for (const p of reviews) {
      const on = withV(p, "verify-scope");
      for (const c of CONTEXTS) {
        expect(mainAgent(on, c).prompt).toBe(mainAgent(p, c).prompt);
        expect(reviewerAgent(on, c).prompt).toBe(reviewerAgent(p, c).prompt);
      }
      expect(salvageAgent(on).prompt).toBe(salvageAgent(p).prompt);
      expect(sharedRules(on)).toEqual(sharedRules(p));
    }
    expect(DO_NOT_FLAG[0]).toBe("style, naming, formatting, or comment wording");
  });

  test("the prompt version gets +verify-scope", () => {
    expect(promptVersion(withV(general, "verify-scope"))).toBe(`${REVIEW_PROMPT_VERSION}+verify-scope`);
  });
});

describe("variant spec-focus (miss analysis 2026-11-28)", () => {
  test("no shipped profile has it", () => {
    for (const p of SHIPPED_PROFILES) expect(specFocus(p)).toBe(false);
  });

  test("rl-main and rl-reviewer get the lines last among the variant lines, before the do-not-flag list", () => {
    for (const p of reviews)
      for (const c of CONTEXTS)
        for (const extra of [[], ["architecture"]] as Variant[][])
          for (const build of [(x: Shipped) => mainAgent(x, c), (x: Shipped) => reviewerAgent(x, c)]) {
            const base = lines(build(withV(p, ...extra)).prompt);
            const got = lines(build(withV(p, ...extra, "spec-focus")).prompt);
            const k = got.indexOf(SPEC_FOCUS_LINES[0] as string);
            expect(got[k + SPEC_FOCUS_LINES.length]).toMatch(/^Do not report the points below/);
            expect(got.slice(k, k + SPEC_FOCUS_LINES.length)).toEqual(SPEC_FOCUS_LINES);
            onlyAdded(base, got, SPEC_FOCUS_LINES);
            expect(architecture(withV(p, ...extra))).toBe(extra.length > 0);
          }
  });

  test("it touches no verify prompt, no salvage prompt, and no Improve rules", () => {
    for (const p of reviews) {
      const on = withV(p, "spec-focus");
      for (const c of CONTEXTS)
        for (const [q, r] of flags) {
          expect(verifyAgent(on, c, q, r).prompt).toBe(verifyAgent(p, c, q, r).prompt);
          expect(verifierAgent(on, c, q, r).prompt).toBe(verifierAgent(p, c, q, r).prompt);
        }
      expect(salvageAgent(on).prompt).toBe(salvageAgent(p).prompt);
      expect(sharedRules(on)).toEqual(sharedRules(p));
    }
  });

  test("the prompt version gets +spec-focus, and both variants sort", () => {
    expect(promptVersion(withV(general, "spec-focus"))).toBe(`${REVIEW_PROMPT_VERSION}+spec-focus`);
    expect(promptVersion(withV(general, "verify-scope", "spec-focus"))).toBe(`${REVIEW_PROMPT_VERSION}+spec-focus+verify-scope`);
  });
});

test("ASD-STE100: every new line has at most 20 words in a sentence", () => {
  const all = [...VERIFY_SCOPE_UNSURE, ...VERIFY_SCOPE_DOCS, ...SPEC_FOCUS_LINES];
  const long = all.flatMap((l) => l.split(/(?<=[.!?:])\s+/)).filter((s) => s.split(/\s+/).length > 20);
  expect(long).toEqual([]);
});
