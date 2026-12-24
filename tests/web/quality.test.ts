// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Addressed rate of posted findings (docs/plans/review-v2/spec.md AC-R30): the rows and texts of Settings, Review quality.
import { describe, expect, test } from "bun:test";
import { DECISION_KEYS, DECISION_SPLITS, type PostOutcomes, type ReviewStatsDto } from "../../src/shared/dto";
import {
  addressedRows,
  addressedText,
  keyLabel,
  pendingText,
  severityText,
  shareText,
  undecided,
  withdrawnText,
} from "../../src/web/settings/quality";

const ZERO: PostOutcomes = { addressed: 0, open: 0, pending: 0, withdrawn: 0 };
const stats = (profile: string, promptVersion: string, outcomes: Partial<ReviewStatsDto["outcomes"]>) =>
  ({ profile, promptVersion, outcomes: { blocker: ZERO, major: ZERO, minor: ZERO, nit: ZERO, ...outcomes } }) as ReviewStatsDto;

describe("addressed rate model (AC-R30)", () => {
  test("joins profiles per prompt version, sums severities, drops versions without posts, newest first", () => {
    const rows = addressedRows([
      stats("General", "2.5", { major: { addressed: 1, open: 1, pending: 0, withdrawn: 0 } }),
      stats("Security", "2.5", {
        major: { addressed: 1, open: 0, pending: 1, withdrawn: 0 },
        nit: { addressed: 0, open: 1, pending: 0, withdrawn: 0 },
      }),
      stats("General", "2.10", { blocker: { addressed: 1, open: 0, pending: 0, withdrawn: 0 } }),
      stats("General", "1", {}),
    ]);
    expect(rows.map((r) => r.promptVersion)).toEqual(["2.10", "2.5"]);
    const v25 = rows[1];
    expect(v25?.all).toEqual({ addressed: 2, open: 2, pending: 1, withdrawn: 0 });
    expect(v25?.bySeverity.major).toEqual({ addressed: 2, open: 1, pending: 1, withdrawn: 0 });
    expect(v25?.bySeverity.blocker).toEqual(ZERO);
  });

  test("texts leave pending out of the share", () => {
    expect(addressedText({ addressed: 2, open: 2, pending: 1, withdrawn: 0 })).toBe("Addressed: 2 of 4 posted findings (50%)");
    expect(addressedText({ addressed: 0, open: 0, pending: 3, withdrawn: 0 })).toBe("Addressed: 0 of 0 posted findings");
    expect(pendingText({ addressed: 0, open: 0, pending: 3, withdrawn: 0 })).toBe("3 pending");
    expect(pendingText(ZERO)).toBe("");
    expect(severityText({ addressed: 1, open: 2, pending: 0, withdrawn: 0 })).toBe("1 of 3 (33%)");
    expect(severityText(ZERO)).toBe("–");
  });

  // docs/plans/review-v2/recheck-findings.md section 6.12.
  test("withdrawn findings sum per version, stay out of the share, and keep a version with no other posted finding", () => {
    const rows = addressedRows([
      stats("General", "2.10", { major: { addressed: 1, open: 1, pending: 0, withdrawn: 2 } }),
      stats("Security", "2.10", { nit: { ...ZERO, withdrawn: 1 } }),
      stats("General", "2.9", { minor: { ...ZERO, withdrawn: 1 } }),
    ]);
    expect(rows.map((r) => [r.promptVersion, r.all.withdrawn])).toEqual([
      ["2.10", 3],
      ["2.9", 1],
    ]);
    const all = rows[0]?.all as PostOutcomes;
    expect([addressedText(all), withdrawnText(all)]).toEqual(["Addressed: 1 of 2 posted findings (50%)", "3 withdrawn"]);
    expect([severityText({ ...ZERO, withdrawn: 1 }), withdrawnText(ZERO)]).toEqual(["–", ""]);
  });
});

describe("the decisions table", () => {
  test("a share shows no percent below 10 findings", () => {
    expect(shareText(3, 9)).toBe("3");
    expect(shareText(3, 10)).toBe("3 (30%)");
    expect(shareText(0, 0)).toBe("0");
  });

  test("each key has plain words, and the undecided ones are the rest of the shown ones", () => {
    for (const split of DECISION_SPLITS) for (const key of DECISION_KEYS[split]) expect(keyLabel(split, key)).not.toBe(key);
    expect(undecided({ key: "major", shown: 12, posted: 5, discarded: 4, more: { posted: 2, discarded: 0 } })).toBe(3);
  });
});
