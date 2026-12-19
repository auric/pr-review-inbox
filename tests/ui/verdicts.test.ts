// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/measurement.md B6: the recorded verdicts and the generated help texts of the Experimental fold.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { VARIANTS } from "../../src/shared/dto";
import {
  entryText,
  ledgerBlock,
  STATES,
  VERDICTS,
  type VerdictEntry,
  verdictChip,
  verdictsFile,
  verdictText,
} from "../../src/shared/verdicts";
import { EXPERIMENTAL, SWITCHES } from "../../src/web/settings/profiles";

const ROOT = resolve(import.meta.dir, "../..");
// The hand-written status words of the help texts before MS1. A description may hold none of them.
const STATUS = /measured|proven|usage|gain|times the/i;
const words = (s: string) => s.trim().split(/\s+/).length;
const sentences = (s: string) => s.split(/(?<=[.!?])\s+/);

describe("verdicts.json (measurement.md B6)", () => {
  test("has one valid entry per VARIANTS name, in VARIANTS order, and no case ID or path outside the result files", () => {
    const raw = readFileSync(join(ROOT, "src/shared/verdicts.json"), "utf8");
    const file = verdictsFile.parse(JSON.parse(raw));
    expect(Object.keys(file)).toEqual([...VARIANTS]);
    // record stores the result file paths below eval-results/ (eval-suite-code-review-2026-12-18.md WP-M2), and nothing else.
    const rest = JSON.stringify(Object.values(file).map(({ files: _, ...v }) => v));
    expect(rest).not.toMatch(/[\\/]|\.json|case-\d/);
    for (const f of Object.values(file).flatMap((v) => (v.files ? Object.values(v.files).flatMap((x) => x.split(",")) : [])))
      expect(f).toMatch(/^(?!\.\.?\/)[\w.-]+(\/[\w.-]+)*\.json(#\d+)?$/);
    for (const [name, v] of Object.entries(file)) {
      if (v.state === "not-measured") {
        expect(v.reason, name).not.toBeNull();
        expect(words(v.reason ?? ""), name).toBeLessThanOrEqual(12);
      } else expect(v.cases, name).toBeGreaterThan(0);
    }
  });

  test("the review-ledger.md block is the one record writes from verdicts.json", () => {
    const ledger = readFileSync(join(ROOT, "docs/plans/review-v2/review-ledger.md"), "utf8");
    expect(ledger).toContain(ledgerBlock(VERDICTS));
  });
});

describe("the Experimental help texts", () => {
  test("each help is its description plus the verdict sentence, and no description holds a hand-written status", () => {
    for (const [v, , help] of EXPERIMENTAL) {
      const verdict = verdictText(v);
      expect(help.endsWith(` ${verdict}`), v).toBe(true);
      const description = help.slice(0, -verdict.length - 1);
      expect(description, v).not.toMatch(STATUS);
      expect(description.length, v).toBeGreaterThan(0);
    }
  });

  test("no fold entry has the state pass, and no fold help says pass", () => {
    for (const [v, , help] of EXPERIMENTAL) {
      expect(VERDICTS[v]?.state, v).not.toBe("pass");
      expect(verdictText(v), v).not.toMatch(/\bpass\b/i);
      expect(help, v).not.toMatch(/\bproven gain\b(?<!no proven gain)/i);
    }
  });

  test("no switch anywhere has a fail state, and no fold switch has the state pass (experimental-switches.md section 4)", () => {
    const fold = EXPERIMENTAL.map(([v]) => v);
    const all = SWITCHES.map(([v]) => v);
    expect(new Set(all).size).toBe(all.length);
    for (const v of all) expect(VERDICTS[v]?.state ?? "not-measured", v).not.toStartWith("fail");
    for (const v of fold) expect(VERDICTS[v]?.state, v).not.toBe("pass");
    // Each help of every switch ends with the verdict sentence, as in the fold.
    for (const [v, , help] of SWITCHES) expect(help.endsWith(` ${verdictText(v)}`), v).toBe(true);
  });

  test("each verdict sentence has at most 20 words, gives the case count with each number, and never says Claude", () => {
    for (const v of VARIANTS) {
      const t = verdictText(v);
      for (const s of sentences(t)) expect(words(s), `${v}: ${s}`).toBeLessThanOrEqual(20);
      if (VERDICTS[v]?.state !== "not-measured") expect(t, v).toMatch(/^Measured on \d+ cases: /);
      else expect(VERDICTS[v]?.reason ?? "", v).not.toMatch(/\d/);
      expect(t, v).not.toMatch(/claude/i);
    }
  });

  test("the text of each state, with the longest numbers, stays within 20 words per sentence", () => {
    const x = { value: -0.123, low: -0.456, high: 0.789 };
    const base: VerdictEntry = {
      state: "inconclusive",
      class: "arms",
      d: x,
      c: { value: 12.34, low: 1.5, high: 20 },
      j: x,
      costKind: "whole run",
      cases: 41,
      repeats: 2,
      design: false,
      recorded: "2026-12-02",
      source: "stored",
      reason: null,
    };
    for (const state of STATES.filter((x) => x !== "not-measured")) {
      const t = entryText({ ...base, state });
      for (const s of sentences(t)) expect(words(s), t).toBeLessThanOrEqual(20);
      expect(t).toContain("on 41 cases");
      expect(t).toContain(
        " Compared with the review without it: known problems found -12.3 points (90% range -45.6 to +78.9), usage 12.34 times.",
      );
    }
    expect(entryText({ ...base, state: "fail-cost", d: null })).toBe(
      "Measured on 41 cases: too much usage. Compared with the review without it: usage 12.34 times.",
    );
    expect(entryText({ ...base, c: null })).toBe(
      "Measured on 41 cases: gain not proven yet. Compared with the review without it: known problems found -12.3 points (90% range -45.6 to +78.9).",
    );
    expect(entryText({ ...base, d: null, c: null })).toBe("Measured on 41 cases: gain not proven yet.");
    expect(entryText({ ...base, state: "pass" })).toStartWith("Measured on 41 cases: proven gain.");
    // eval-suite-code-review-2026-12-18.md C1, C3, C4, and C5.
    expect(entryText({ ...base, state: "equal-cheaper" })).toStartWith("Measured on 41 cases: same results for less usage.");
    expect(entryText({ ...base, state: "target", goal: "target", slice: "large" })).toStartWith(
      "Measured on 41 cases: gain on its target cases.",
    );
    expect(entryText({ ...base, state: "trade-off" })).toStartWith("Measured on 41 cases: more problems found, with more false findings.");
    const futile = entryText({ ...base, futility: 1, level: 0.95 });
    expect(futile).toBe(
      "Measured on 41 cases: gain not proven yet. The measurement stopped after block 1 because the result could not reach the limit. Compared with the review without it: known problems found -12.3 points (95% range -45.6 to +78.9), usage 12.34 times.",
    );
    for (const s of sentences(futile)) expect(words(s), futile).toBeLessThanOrEqual(20);
    expect(verdictChip("architecture", { architecture: { ...base, state: "trade-off" } })).toBe(
      "More problems found, with more false findings. Usage 12.34 times.",
    );
    // Class addon: d is the credit of the extra step, never a difference to the review without it.
    const addon = { ...base, class: "addon" as const, costKind: "add-on" as const };
    expect(entryText(addon)).toBe(
      "Measured on 41 cases: gain not proven yet. The extra step added known problems found -12.3 points (90% range -45.6 to +78.9). Usage 12.34 times the review without it.",
    );
    expect(entryText({ ...addon, d: null })).toBe("Measured on 41 cases: gain not proven yet. Usage 12.34 times the review without it.");
    expect(entryText({ ...addon, c: null })).not.toContain("Usage");
    expect(entryText({ ...addon, d: null, c: null })).toBe("Measured on 41 cases: gain not proven yet.");
    for (const state of ["pass", "inconclusive", "no-gain", "harm", "fail-cost", "fail-fp"] as const)
      for (const s of sentences(entryText({ ...addon, state }))) expect(words(s), s).toBeLessThanOrEqual(20);
    // A zero-width range of d has no range text (user decision 2026-12-04).
    const flat = { value: 0, low: 0, high: 0 };
    expect(entryText({ ...addon, d: flat, c: { value: 1.15, low: 1.1, high: 1.2 } })).toBe(
      "Measured on 41 cases: gain not proven yet. The extra step added known problems found +0.0 points, the same in every run. Usage 1.15 times the review without it.",
    );
    expect(entryText({ ...base, d: flat })).toBe(
      "Measured on 41 cases: gain not proven yet. Compared with the review without it: known problems found +0.0 points, the same in every run, usage 12.34 times.",
    );
    // settings-redesign.md 3.6: the chip has the state words and the usage factor only.
    const one = (e: VerdictEntry) => verdictChip("twice", { twice: e });
    expect(one(base)).toBe("Gain not proven yet. Usage 12.34 times.");
    expect(one({ ...base, state: "fail-cost", c: null })).toBe("Too much usage.");
    expect(one({ ...base, state: "not-measured", reason: "No run yet." })).toBe("Not measured.");
    expect(verdictChip("twice", {})).toBe("Not measured.");
    // A probe sentence follows the status.
    const probe = "On its probe set it found 6 of 8 omissions in each of 3 repeats.";
    expect(entryText({ ...base, probe })).toEndWith(` ${probe}`);
    expect(entryText({ ...base, state: "not-measured", reason: "No run on real pull requests yet.", probe })).toBe(
      `Not measured. No run on real pull requests yet. ${probe}`,
    );
  });
});
