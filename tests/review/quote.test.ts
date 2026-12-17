// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { describe, expect, test } from "bun:test";
import { checkQuotes, quoteIn } from "../../src/server/review/quote";

const list = { id: 2, text: "Two points:\n- keep the cache key per branch\n- drop the retry loop after three tries\n- agreed" };
const prose = { id: 3, text: "We keep the old default for now. Use a - b here, and step 1. comes later." };
const found = (evidence: string) => checkQuotes([evidence], [list, prose]).found;

describe("quote check of settled answers", () => {
  test("a joined quote of a bulleted message without its markers and with a short last part is found", () => {
    expect(found('message 2 "keep the cache key per branch ... drop the retry loop after three tries ... agreed"')).toBe(true);
  });

  test("a message quote with a quote of a file citation after it is found", () => {
    expect(found('message 3 "We keep the old default" and docs/a.md:3 says "default: off"')).toBe(true);
    expect(found('message 3 "We keep the old default", but `src/x.ts:12` reads "const on = false"')).toBe(true);
    expect(found('message 3 "We keep the old default"; file.cpp line 40: "int x = 0;"')).toBe(true);
  });

  test("a joined quote with a part of 2 characters is not found", () => {
    expect(found('message 2 "keep the cache key per branch ... ag"')).toBe(false);
  });

  test("an invented quote is not found", () => {
    expect(found('message 2 "remove the cache key"')).toBe(false);
    expect(found('message 3 "We keep the old default" and docs/a.md:3 says "default: off" and "we drop it"')).toBe(false);
  });

  test("a quote of a file citation alone is not found", () => {
    expect(found('message 3: docs/a.md:3 says "We keep the old default"')).toBe(false);
  });

  test("markers inside a line stay", () => {
    expect(found('message 3 "Use a b here"')).toBe(false);
    expect(found('message 3 "step comes later"')).toBe(false);
    expect(found('message 3 "Use a - b here, and step 1. comes later"')).toBe(true);
  });

  test("quoteIn keeps 8 characters for each part by default", () => {
    expect(quoteIn("keep the cache ... agreed", ["keep the cache key agreed"])).toBe(false);
    expect(quoteIn("keep the cache ... agreed", ["keep the cache key agreed"], 3)).toBe(true);
  });
});
