// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/tests-and-docs.md section 2: the second text of the opt-in variant "blind-spots". It keeps P3, P5, and P8 of
// research/blind-spots-2026-12-08.md. Pure parts only. The default prompts keep the bytes of 99149c8, so a fresh
// control of the probe is a real control.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  BLIND_SPOTS_DO_NOT_FLAG,
  BLIND_SPOTS_LINES,
  BLIND_SPOTS_RISK,
  BLIND_SPOTS_RISK_BLOCK,
  BLIND_SPOTS_TRIGGER,
  blindSpots,
  DO_NOT_FLAG,
  mainAgent,
  NO_CONTEXT,
  promptVersion,
  type ReviewContext,
  reviewerAgent,
  SHIPPED_PROFILES,
  salvageAgent,
  sharedRules,
  verifierAgent,
  verifyAgent,
} from "../../src/server/review/catalog";
import { VARIANTS, type Variant } from "../../src/shared/dto";
import { REVIEW_PROMPT_VERSION } from "../../src/shared/review";
import { EXPERIMENTAL } from "../../src/web/settings/profiles";

console.log(`blind-spots.test.ts imported from ${Bun.resolveSync("../../src/server/review/catalog", import.meta.dir)}`);

type Shipped = (typeof SHIPPED_PROFILES)[number];
const general = SHIPPED_PROFILES[0] as Shipped;
const unchecked: Shipped = { ...general, verifier: { ...general.verifier, mode: "off" } };
const withV = (p: Shipped, ...v: Variant[]) => ({ ...p, variants: [...p.variants, ...v] });
const lines = (prompt: string) => prompt.split("\n");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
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
const flags = [
  [false, false],
  [true, false],
  [false, true],
  [true, true],
] as const;
const FIRST = /^Report every problem that you find/;
const P4 = "behavior that the pull request text or the task asks for";
const P5 = "a missing test, unless the Tests check is on";
const ASSERT = "- An assert that can fail for a cause outside the tested code.";
// The trigger lines of the finder rules, then the lines after the finder rules.
const FINDER_RULES = [BLIND_SPOTS_RISK, ...BLIND_SPOTS_TRIGGER];
const TRIGGER = "In trigger, give a concrete case: the input or state, the path through the code, and the wrong result.";
const NEW_ITEMS = Object.values(BLIND_SPOTS_DO_NOT_FLAG).map((l) => `- ${l}`);
// The variant prompt with each replaced item put back.
const back = (got: string[]) =>
  got.map((l) => {
    const old = Object.entries(BLIND_SPOTS_DO_NOT_FLAG).find(([, v]) => l === `- ${v}`)?.[0];
    return old ? `- ${old}` : l;
  });
function onlyAdded(base: string[], got: string[], added: string[]) {
  for (const x of added) expect(got.filter((y) => y === x)).toHaveLength(1);
  expect(back(got).filter((x) => !added.includes(x))).toEqual(base);
}

// Each default prompt form that the variant can touch, joined per builder.
const forms = (p: Shipped) => ({
  main: CONTEXTS.map((c) => mainAgent(p, c).prompt),
  reviewer: CONTEXTS.map((c) => reviewerAgent(p, c).prompt),
  verify: CONTEXTS.flatMap((c) => flags.map(([q, r]) => verifyAgent(p, c, q, r).prompt)),
  verifier: CONTEXTS.flatMap((c) => flags.map(([q, r]) => verifierAgent(p, c, q, r).prompt)),
  salvage: [salvageAgent(p).prompt],
  shared: sharedRules(p),
});
const hashes = (p: Shipped) => Object.fromEntries(Object.entries(forms(p)).map(([k, v]) => [k, sha(v.join("\n---\n"))]));

describe("variant blind-spots (blind-spots-2026-12-08.md section 8)", () => {
  test("it is opt-in: no shipped profile has it, and the Experimental fold has a switch for it", () => {
    expect(VARIANTS).toContain("blind-spots");
    for (const p of SHIPPED_PROFILES) expect(blindSpots(p)).toBe(false);
    expect(EXPERIMENTAL.some(([v]) => v === "blind-spots")).toBe(true);
  });

  test("off: each default prompt keeps the bytes of 99149c8", () => {
    expect(hashes(general)).toEqual({
      main: "ed5e3f8ac21f8d554474551e7bfe18ca1bd74ce9850e8a6e2275960d519a87d1",
      reviewer: "b28a2a0dceaf2c9a81bf46c31e005b1045bcea583e7b827e686d5a2048a62550",
      verify: "a524bd2ec54eb52e7e6b1d45c7bf81efd41eb52de9063b384aeeb82cec84294c",
      verifier: "299b1b85dea3ff7ee6462c8c4e3175de7f3b7b17c4f51c3921482e6c9048e17c",
      salvage: "8fe3a823a5727f3e5fb7b185bc040883aebe8164da52c926d0785799230cedd5",
      shared: "1a87739b5ec113e82d2b9ea14a1947c69d1ae2e063b06a468b9897c8a314c7e6",
    });
    expect(hashes(unchecked)).toEqual({
      main: "cebbc038b321a6b89962c6729bf17087ad3514babe062b7f46a58af2f0bf7712",
      reviewer: "3481fbc2d3c6c742a07d36f865a4caa68bc9b63c20f1d93f2380f20338fb725d",
      verify: "e393092734f9667506246fd540aba285621bf431d4e257b3f8bf3ea76128a9dd",
      verifier: "ab482f162c7a3b598fe072da8721232eb7de4793d115ab292118d43e0f788d9d",
      salvage: "e5bd8ec6db379ba2479795a7abaed27ad426bde85a4745e302657a757a7a2784",
      shared: "b6dc2ec2dd9b26d72019f27bbef479fa06440b83d9569aca470dc5f63c882c05",
    });
  });

  test("on: rl-main and rl-reviewer get P3 after the first rule, the wrong results after the trigger rule, P5 in the list, and the rest before the list", () => {
    for (const p of [general, unchecked])
      for (const c of CONTEXTS)
        for (const build of [(x: Shipped) => mainAgent(x, c), (x: Shipped) => reviewerAgent(x, c)]) {
          const base = lines(build(p).prompt);
          const got = lines(build(withV(p, "blind-spots")).prompt);
          const r = got.indexOf(BLIND_SPOTS_RISK);
          expect(got[r - 1]).toMatch(FIRST);
          const t = got.indexOf(TRIGGER);
          expect(got.slice(t + 1, t + 1 + BLIND_SPOTS_TRIGGER.length)).toEqual(BLIND_SPOTS_TRIGGER);
          const k = got.indexOf(BLIND_SPOTS_LINES[0] as string);
          expect(got.slice(k, k + BLIND_SPOTS_LINES.length)).toEqual(BLIND_SPOTS_LINES);
          expect(got[k + BLIND_SPOTS_LINES.length]).toMatch(/^Do not report the points below/);
          for (const l of NEW_ITEMS) expect(got).toContain(l);
          expect(got).toContain(`- ${P4}`);
          expect(got).not.toContain(`- ${P5}`);
          expect(got).not.toContain(ASSERT);
          expect(got.some((l) => l.includes(`${P4},`))).toBe(false);
          onlyAdded(base, got, [...FINDER_RULES, ...BLIND_SPOTS_LINES]);
        }
  });

  test("on: both verify prompts get the P5 item in their do-not-flag list, with risks the document line, and nothing else", () => {
    for (const p of [general, unchecked])
      for (const c of CONTEXTS)
        for (const [q, r] of flags)
          for (const build of [(x: Shipped) => verifyAgent(x, c, q, r), (x: Shipped) => verifierAgent(x, c, q, r)]) {
            const base = lines(build(p).prompt);
            const got = lines(build(withV(p, "blind-spots")).prompt);
            const list = got.indexOf("The do-not-flag list:");
            expect(got.slice(list + 1, list + 1 + DO_NOT_FLAG.length)).toEqual(
              DO_NOT_FLAG.map((l) => `- ${BLIND_SPOTS_DO_NOT_FLAG[l] ?? l}`),
            );
            for (const l of NEW_ITEMS) expect(got).toContain(l);
            expect(got).toContain(`- ${P4}`);
            expect(got).not.toContain(BLIND_SPOTS_RISK);
            onlyAdded(base, got, r ? [BLIND_SPOTS_RISK_BLOCK] : []);
            if (r)
              expect(got[got.indexOf(BLIND_SPOTS_RISK_BLOCK) - 1]).toBe(
                "The change must also touch that code or make the text false. Such a false text is no comment wording.",
              );
            else expect(got).not.toContain(BLIND_SPOTS_RISK_BLOCK);
          }
  });

  test("on: the salvage prompt gets P3 and the trigger lines, and the Improve rules get them and P5", () => {
    for (const p of [general, unchecked]) {
      const got = lines(salvageAgent(withV(p, "blind-spots")).prompt);
      onlyAdded(lines(salvageAgent(p).prompt), got, FINDER_RULES);
      const rules = sharedRules(withV(p, "blind-spots"));
      for (const l of NEW_ITEMS) expect(rules).toContain(l);
      onlyAdded(sharedRules(p), rules, FINDER_RULES);
    }
  });

  test("on: each line of the plan is in rl-main and rl-reviewer, and P5 is in both verify prompts", () => {
    const finder = [
      // P3
      "A point that the code, or two texts of the change, prove is a finding, not a risk. A risk is a point that you could not check.",
      // P5
      "- a missing test, unless the Tests check is on. A defect in a changed test is a finding, not a missing test",
      "In a test, the wrong result is a hang, leftover state, a false failure, or a false pass.",
      "In a document, the wrong result is the wrong code or action of a reader who follows the text.",
      "Review changed test code as code. Look for these defects:",
      "- A step or an assertion fails, and the test then hangs, skips its cleanup, or hides the error.",
      "- The test needs a port, path, locale, time zone, or test order that it does not set. Name the supported machine or run order that breaks it.",
      "- An assertion that cannot fail, or a test that passes without reaching its assertion.",
      "An assertion that is only weak or narrow is no defect.",
      "For a defect in a test, set category to test and module to core. Set severity to minor, unless it stops the build or hides a wrong result of the change.",
      // P8
      "When the change has two or more spec, design, or plan documents, compare the documents with each other.",
      "List each mode, case, and requirement of one document. Check that each other document covers it.",
      "Also check each document alone for two passages that disagree, and for a rule that it uses but never defines.",
      "Report an undefined rule only when two readers can build different things from the text.",
      "Give path:line of both passages, or of the use without a definition. Report it as a finding. Do not ask the author which passage is right.",
      "For a defect in a document, set category to doc and module to core.",
    ];
    const on = withV(general, "blind-spots");
    // Every variant line is in the list above, and P9 (called functions) is gone.
    expect([...FINDER_RULES, ...NEW_ITEMS, ...BLIND_SPOTS_LINES].toSorted()).toEqual(finder.toSorted());
    expect(BLIND_SPOTS_RISK_BLOCK).toBe("Two changed documents that disagree also confirm it.");
    for (const c of CONTEXTS) {
      for (const l of finder) {
        expect(lines(mainAgent(on, c).prompt)).toContain(l);
        expect(lines(reviewerAgent(on, c).prompt)).toContain(l);
      }
      for (const l of finder.slice(1, 2)) {
        expect(lines(verifyAgent(on, c).prompt)).toContain(l);
        expect(lines(verifierAgent(on, c).prompt)).toContain(l);
      }
    }
  });

  test("the prompt version names the second text, and it stays the same without the variant", () => {
    expect(promptVersion(withV(general, "blind-spots"))).toBe(`${REVIEW_PROMPT_VERSION}+blind-spots.2+show-unsure+test-pass`);
    expect(promptVersion(general)).toBe(`${REVIEW_PROMPT_VERSION}+show-unsure+test-pass`);
  });

  test("ASD-STE100: every new line has at most 20 words in a sentence", () => {
    const all = [...FINDER_RULES, BLIND_SPOTS_RISK_BLOCK, ...BLIND_SPOTS_LINES, ...Object.values(BLIND_SPOTS_DO_NOT_FLAG)];
    const long = all.flatMap((l) => l.split(/(?<=[.!?:])\s+/)).filter((s) => s.split(/\s+/).length > 20);
    expect(long).toEqual([]);
  });
});
