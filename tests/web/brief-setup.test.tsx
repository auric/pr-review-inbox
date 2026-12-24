// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// ux-review-2026-11-27.md S15 and N6: the brief says if a choice counts for this run or for the profile, and one confirm of the plan
// names every first-use warning. Static markup.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { changedSetup, type ProfileInput, type RunSetup } from "../../src/shared/dto";

// src/web/api.ts reads the session token from the page when it loads, so the modules load under this stub.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { Setup } = await import("../../src/web/review/Brief");
const { BuildWarning } = await import("../../src/web/tasks/AllowEditor");
if (stub) delete g.document;

const saved = { name: "Review", modules: ["security", "api"], volume: "balanced", languageChecks: true } as unknown as ProfileInput;
const html = (patch: RunSetup) =>
  renderToStaticMarkup(<Setup profile={saved} explain={false} patch={patch} onChange={() => {}} onSave={() => {}} />);

describe("the choices of the brief", () => {
  test("without a change: the profile name, one run only, and no save button", () => {
    const h = html({});
    expect(h).toContain("These are the choices of the Review profile. A change here applies to this run only.");
    expect(h).not.toContain("Save to the");
  });

  test("a change shows in the controls, stays out of the profile, and offers the save", () => {
    const h = html({ volume: "thorough" });
    expect(h).toContain("Changed for this run only. The Review profile stays as it is.");
    expect(h).toContain("Save to the Review profile</button>");
    expect(h).toContain("Show everything: also nits and low-confidence points.");
  });

  test("changedSetup keeps only the differences, in any order of the checks", () => {
    expect(changedSetup(saved, { modules: ["api", "security"], volume: "balanced", languageChecks: true })).toEqual({});
    expect(changedSetup(saved, { modules: [], languageChecks: false })).toEqual({ modules: [], languageChecks: false });
  });
});

describe("the first-use confirm of the plan", () => {
  const names = { runner: "Claude", cli: "Claude Code", tracker: "Jira", forge: "Bitbucket" };
  const warning = (patterns: boolean) =>
    renderToStaticMarkup(<BuildWarning names={names} commands={["bun test", "bun run lint"]} patterns={patterns} />);

  test("it names the app commands and their risk, and the patterns only when they are new", () => {
    expect(warning(false)).toContain("bun test, bun run lint");
    expect(warning(false)).toContain("On Windows nothing limits what that code can read or reach.");
    expect(warning(false)).not.toContain("Commands that Claude runs");
    expect(warning(true)).toContain("bun test, bun run lint");
    expect(warning(true)).toContain("Commands that Claude runs");
    expect(warning(true)).toContain("The deny list and the Log tab only reduce mistakes.");
  });
});
