// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The line at a review switch that is on but blocked by another switch, and the rule that the server uses for the same switch.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SHIPPED_PROFILES, testPass, twice, whatElse } from "../../src/server/review/catalog";
import { type ProfileInput, VARIANTS, type Variant } from "../../src/shared/dto";
import { blockedText, SWITCHES, toDrafts } from "../../src/web/settings/profiles";

// src/web/api.ts reads the session token from the page when it loads. The components import it, so they load under this stub.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { SwitchToggle } = await import("../../src/web/settings/ReviewProfiles");
const { TooltipProvider } = await import("../../src/web/components/ui/tooltip");
if (stub) delete g.document;

console.log(`switch-blocked.test.tsx imported from ${Bun.resolveSync("../../src/web/settings/ReviewProfiles", import.meta.dir)}`);

const PASS = "Does not run while";

describe("blocked review switches", () => {
  test("each pair, all blockers, and no line for a switch that is off or alone", () => {
    expect(blockedText("test-pass", ["test-pass", "twice"])).toBe(`${PASS} Thorough review is on.`);
    expect(blockedText("test-pass", ["test-pass", "what-else"])).toBe(`${PASS} What else? is on.`);
    expect(blockedText("test-pass", ["test-pass", "twice", "what-else"])).toBe(`${PASS} Thorough review or What else? is on.`);
    expect(blockedText("what-else", ["twice", "what-else"])).toBe(`${PASS} Thorough review is on.`);
    expect(blockedText("test-pass", ["test-pass"])).toBeNull();
    expect(blockedText("test-pass", ["twice", "what-else"])).toBeNull();
    expect(blockedText("what-else", ["test-pass", "what-else"])).toBeNull();
    for (const v of VARIANTS.filter((x) => x !== "test-pass" && x !== "what-else")) expect(blockedText(v, VARIANTS)).toBeNull();
  });

  test("the page and the server agree for each set of the three switches", () => {
    const runs = { twice, "what-else": whatElse, "test-pass": testPass };
    const names = Object.keys(runs) as (keyof typeof runs)[];
    for (let bits = 0; bits < 8; bits++) {
      const variants = names.filter((_, i) => bits & (1 << i));
      for (const v of names) expect(runs[v]({ variants }), `${v} in ${variants}`).toBe(variants.includes(v) && !blockedText(v, variants));
    }
  });

  test("the row shows the line, describes the box with it, and keeps the box usable", () => {
    const row = (v: Variant, variants: Variant[]) => {
      const [d] = toDrafts([{ ...(SHIPPED_PROFILES[0] as ProfileInput), variants }]);
      const s = SWITCHES.find(([x]) => x === v);
      if (!d || !s) throw new Error("no row");
      return renderToStaticMarkup(
        <TooltipProvider>
          <SwitchToggle s={s} p={{ d, i: 0, onChange: () => {} }} />
        </TooltipProvider>,
      );
    };
    const on = row("test-pass", ["test-pass", "what-else"]);
    expect(on).toContain(`${PASS} What else? is on.</p>`);
    expect(on).toContain('aria-describedby="profile-0-test-pass-blocked profile-0-test-pass-help"');
    expect(on).toContain('checked=""');
    expect(on).not.toContain('disabled=""');
    expect(row("test-pass", ["test-pass"])).not.toContain(PASS);
  });
});
