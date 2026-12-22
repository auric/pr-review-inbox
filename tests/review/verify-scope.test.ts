// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The miss analysis of 2026-11-28 (docs/plans/review-v2/review-ledger.md): the opt-in variant "spec-focus" (finder prompts only). The
// variant "verify-scope" was removed on 2026-12-11 (experimental-switches.md ES3). Pure parts only. The default prompt bytes stay pinned
// in prompt.test.ts.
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
  verifierAgent,
  verifyAgent,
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

describe("the removed variant verify-scope (experimental-switches.md ES3)", () => {
  test("a profile that still lists it gets the default verify prompts, finder prompts, and prompt version", () => {
    for (const p of reviews) {
      const on = withV(p, "verify-scope" as Variant);
      for (const c of CONTEXTS) {
        for (const [q, r] of flags) {
          expect(verifyAgent(on, c, q, r).prompt).toBe(verifyAgent(p, c, q, r).prompt);
          expect(verifierAgent(on, c, q, r).prompt).toBe(verifierAgent(p, c, q, r).prompt);
        }
        expect(mainAgent(on, c).prompt).toBe(mainAgent(p, c).prompt);
        expect(reviewerAgent(on, c).prompt).toBe(reviewerAgent(p, c).prompt);
      }
    }
    expect(DO_NOT_FLAG[0]).toBe("style, naming, formatting, or comment wording");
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

  test("the prompt version gets +spec-focus, and the variants sort", () => {
    expect(promptVersion(withV(general, "spec-focus"))).toBe(`${REVIEW_PROMPT_VERSION}+show-unsure+spec-focus`);
    expect(promptVersion(withV(general, "spec-focus", "architecture"))).toBe(
      `${REVIEW_PROMPT_VERSION}+architecture+show-unsure+spec-focus`,
    );
  });
});

test("ASD-STE100: every new line has at most 20 words in a sentence", () => {
  const all = [...SPEC_FOCUS_LINES];
  const long = all.flatMap((l) => l.split(/(?<=[.!?:])\s+/)).filter((s) => s.split(/\s+/).length > 20);
  expect(long).toEqual([]);
});
