// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The plain one-line text of a Markdown comment for snippets.
import { describe, expect, test } from "bun:test";
import { mdPlain, mdSnippet } from "../../src/shared/outcome";

describe("mdPlain", () => {
  test("removes the Markdown marks and keeps the text", () => {
    expect(mdPlain("**Blocker:** see [the docs](https://example.test/a) and ![chart](x.png)")).toBe("Blocker: see the docs and chart");
    expect(mdPlain("*em* _em_ __strong__ ~~gone~~ ***both***")).toBe("em em strong gone both");
    expect(mdPlain("a [ref link][1] here")).toBe("a ref link here");
    expect(mdPlain("## Heading ##\n\n> quoted\n> > deeper")).toBe("Heading quoted deeper");
    expect(mdPlain("- one\n* two\n+ three\n1. four\n2) five\n- [ ] open\n- [x] done")).toBe("one two three four five open done");
    expect(mdPlain("Line<br>next <b>bold</b> <!-- note -->end")).toBe("Line next bold end");
    expect(mdPlain("a\n\n---\n\nb\n===")).toBe("a b");
    expect(mdPlain("a \\*literal\\* star")).toBe("a *literal* star");
    expect(mdPlain("<https://example.test/a>")).toBe("https://example.test/a");
  });

  test("keeps code text as written", () => {
    expect(mdPlain("Call `f(**kwargs)` and `a_b_c`")).toBe("Call f(**kwargs) and a_b_c");
    expect(mdPlain("Text\n```py\n# not a heading\n- not a list\nx = **y**\n```\nafter")).toBe(
      "Text # not a heading - not a list x = **y** after",
    );
    expect(mdPlain("~~~\n``` inner\n~~~\nend")).toBe("``` inner end");
  });

  test("does not damage plain text that looks like Markdown", () => {
    expect(mdPlain("snake_case_names and a__b__c stay")).toBe("snake_case_names and a__b__c stay");
    expect(mdPlain("a * b and 2*3")).toBe("a * b and 2*3");
    // CommonMark makes intraword stars emphasis, so the Markdown view shows "3 and x" in italics.
    expect(mdPlain("2*3 and x*y")).toBe("23 and xy");
    expect(mdPlain("src/**/*.ts and C:\\dev\\a_b\\c.ts")).toBe("src/**/*.ts and C:\\dev\\a_b\\c.ts");
    expect(mdPlain("see https://example.test/a_b_c/d*e and issue #12")).toBe("see https://example.test/a_b_c/d*e and issue #12");
    expect(mdPlain("Vec<String>, Map<i, j> and a < b > c")).toBe("Vec<String>, Map<i, j> and a < b > c");
    expect(mdPlain('a<br/>b <a href="x">link</a>')).toBe("a b link");
    expect(mdPlain("#12 is not a heading")).toBe("#12 is not a heading");
  });

  test("collapses whitespace and handles empty input", () => {
    expect(mdPlain("first  \r\nsecond\n\n\tthird")).toBe("first second third");
    expect(mdPlain(null)).toBe("");
    expect(mdSnippet("**Nit:** abcdefgh", 10)).toBe("Nit: abcd…");
  });
});
