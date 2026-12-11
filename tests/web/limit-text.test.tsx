// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 1.6, limit hints (AC-R75): each limit message names the setting that raises the limit, and the
// web links that name to its Settings section.
import { describe, expect, test } from "bun:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { REVIEW_TIME_TEXT, salvageLine } from "../../src/server/review/jobs";
import { TIME_LIMIT_TEXT } from "../../src/server/review/stream";
import { LIMIT_HINTS } from "../../src/shared/run-log";
import { LIMIT_SECTIONS, limitLink, SETTINGS_SECTIONS } from "../../src/web/lib/route";
import { LimitText } from "../../src/web/review/LimitText";

for (const m of ["web/lib/route", "web/review/LimitText", "server/review/jobs"])
  console.log(`limit-text.test.tsx imported from ${Bun.resolveSync(`../../src/${m}`, import.meta.dir)}`);

const href = (text: string, profile: string | null = null) =>
  /href="([^"]+)"/.exec(renderToStaticMarkup(<LimitText text={text} profile={profile} onOpen={() => {}} />))?.[1] ?? null;

describe("limit messages", () => {
  test("each message names its setting, and the link opens the right Settings section", () => {
    expect(REVIEW_TIME_TEXT).toBe(`${TIME_LIMIT_TEXT} Raise the Run time limit in Settings, Run limits.`);
    expect(href(REVIEW_TIME_TEXT)).toBe("/settings/limits");
    const turns = salvageLine("turns", "The review", 100, "These");
    expect(turns).toBe(
      "The review reached its turn cap (100). These findings come from its notes so far. Raise the turn cap of the profile in Settings, Review profiles.",
    );
    expect(href(turns, "general")).toBe("/settings/profiles/general");
    const time = salvageLine("time", "Pass 2 of 3 (tests)", 100, "Its");
    expect(time).toBe(
      "Pass 2 of 3 (tests) passed its time limit. A short salvage run read its notes after the limit. Its findings come from these notes. Raise the Run time limit in Settings, Run limits.",
    );
    expect(href(time, "general")).toBe("/settings/limits");
    expect(href(`Needs you: the runs of part 1 reached their turn cap twice. ${LIMIT_HINTS.session}`)).toBe("/settings/tasks");
  });

  test("every hint has a Settings section of SETTINGS_SECTIONS", () => {
    expect(Object.keys(LIMIT_SECTIONS).sort()).toEqual(Object.keys(LIMIT_HINTS).sort());
    for (const s of Object.values(LIMIT_SECTIONS)) expect(SETTINGS_SECTIONS).toContain(s);
  });

  test("limitLink splits the text around the first hint; a text without a hint gives null", () => {
    expect(limitLink(`A. ${LIMIT_HINTS.turns} B.`, "p1")).toEqual({
      before: "A. ",
      hint: LIMIT_HINTS.turns,
      after: " B.",
      route: { kind: "settings", section: "profiles", profile: "p1" },
    });
    expect(limitLink(LIMIT_HINTS.time, "p1")?.route).toEqual({ kind: "settings", section: "limits", profile: null });
    expect(limitLink(TIME_LIMIT_TEXT, "p1")).toBeNull();
  });
});

describe("LimitText", () => {
  test("a text without a hint stays plain; two hints give two links", () => {
    expect(renderToStaticMarkup(<LimitText text={TIME_LIMIT_TEXT} onOpen={() => {}} />)).toBe(TIME_LIMIT_TEXT);
    const html = renderToStaticMarkup(<LimitText text={`${LIMIT_HINTS.turns} ${LIMIT_HINTS.time}`} profile="p1" onOpen={() => {}} />);
    expect(html.match(/<a /g)?.length).toBe(2);
    expect(html).toContain(`href="/settings/profiles/p1"`);
    expect(html).toContain(`href="/settings/limits"`);
  });

  test("a plain click opens the section in the app; a click with a modifier key keeps the browser default", () => {
    const opened: [string, string | null][] = [];
    const el = LimitText({ text: `Failed. ${LIMIT_HINTS.turns}`, profile: "p1", onOpen: (s, p) => opened.push([s, p]) }) as ReactElement<{
      children: ReactElement<{ onClick: (e: object) => void }>[];
    }>;
    const a = el.props.children[1] as ReactElement<{ onClick: (e: object) => void }>;
    let prevented = 0;
    const click = (o: object) =>
      a.props.onClick({
        button: 0,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        preventDefault: () => prevented++,
        ...o,
      });
    click({ ctrlKey: true });
    expect([opened, prevented]).toEqual([[], 0]);
    click({});
    expect([opened, prevented]).toEqual([[["profiles", "p1"]], 1]);
  });
});
