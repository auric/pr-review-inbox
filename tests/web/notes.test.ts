// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 2.7: the chip of a linked PR and the "From the thread of" line of a suggestion.
import { describe, expect, test } from "bun:test";
import type { CommentDto } from "../../src/shared/dto";
import {
  chipText,
  fromText,
  parseWaitsFor,
  THREAD_DELETED,
  WAITS_BAD,
  WAITS_NO_SERVER,
  WAITS_OTHER_SERVER,
  waitsFill,
  waitsText,
} from "../../src/web/pr/notes-model";
import { buildThreads } from "../../src/web/pr/threads";

const own = { project: "PROJ", repo: "repo" };
const c = (id: number, o: Partial<CommentDto> = {}): CommentDto =>
  ({
    id,
    version: 0,
    parentId: null,
    rootId: id,
    authorSlug: "anna",
    authorName: "Anna Kim",
    authorLogin: "anna",
    text: "t",
    createdAt: id,
    updatedAt: id,
    threadResolved: false,
    deleted: false,
    unread: false,
    ...o,
  }) as CommentDto;

describe("notes model", () => {
  test("the chip names the state of the linked PR, and the repository of another one", () => {
    expect(chipText({ ...own, prId: 45, title: "T", state: "OPEN" }, own)).toBe("PR #45 open");
    expect(chipText({ ...own, prId: 45, title: "T", state: "MERGED" }, own)).toBe("PR #45 merged");
    expect(chipText({ ...own, prId: 45, title: "T", state: "DECLINED" }, own)).toBe("PR #45 declined");
    expect(chipText({ ...own, prId: 45, title: null, state: "MISSING" }, own)).toBe("PR #45 not found");
    expect(chipText({ project: "OTHER", repo: "api", prId: 3, title: null, state: null }, own)).toBe("PR OTHER/api#3");
  });

  test("the thread line names the starter and the place; a deleted thread says so", () => {
    const threads = buildThreads(
      [
        c(40, { anchor: { path: "src/build.ts", line: 40, lineType: "ADDED", fileType: "TO" } }),
        c(50, { authorSlug: "jdoe", authorName: "J Doe", authorLogin: "jdoe" }),
        c(60, { deleted: true, text: null as unknown as string }),
      ],
      new Set(),
      "jdoe",
      { role: "REVIEWER", authorSlug: "anna", authorName: "Anna Kim" },
    );
    expect(fromText({ thread: 40 }, threads)).toBe("From the thread of Anna Kim on src/build.ts line 40");
    expect(fromText({ thread: 50 }, threads)).toBe("From your thread");
    expect(fromText({ thread: 60 }, threads)).toBe(THREAD_DELETED);
    expect(fromText({ thread: 99 }, threads)).toBe(THREAD_DELETED);
    expect(fromText({ thread: null }, threads)).toBeNull();
  });

  test("the Waits for PR field takes a number, PROJ/repo#N, or a PR link of the connected server", () => {
    console.log(`notes model tests import ${Bun.resolveSync("../../src/web/pr/notes-model", import.meta.dir)}`);
    const base = "https://git.example.test/bb";
    const w = (s: string, b: string | null = base) => parseWaitsFor(s, own, b);
    expect(w("")).toEqual({ ref: null });
    expect(w("  ")).toEqual({ ref: null });
    expect(w("45")).toEqual({ ref: { prId: 45 } });
    expect(w(" #45 ")).toEqual({ ref: { prId: 45 } });
    expect(w("OTHER/api#3")).toEqual({ ref: { project: "OTHER", repo: "api", prId: 3 } });
    expect(w("~JDOE/tools#7")).toEqual({ ref: { project: "~JDOE", repo: "tools", prId: 7 } });
    // Own repository in another case: a plain number goes out.
    expect(w("proj/REPO#45")).toEqual({ ref: { prId: 45 } });
    expect(w(`${base}/projects/OTHER/repos/api/pull-requests/3/overview`)).toEqual({ ref: { project: "OTHER", repo: "api", prId: 3 } });
    expect(w(`${base}/users/jdoe/repos/tools/pull-requests/7`)).toEqual({ ref: { project: "~JDOE", repo: "tools", prId: 7 } });
    expect(w(`${base}/projects/PROJ/repos/repo/pull-requests/45`)).toEqual({ ref: { prId: 45 } });
    for (const bad of [
      "0",
      "#0",
      "-1",
      "4.5",
      "abc",
      "OTHER/api",
      "OTHER/api#",
      "OTHER/api#0",
      "a/b/c#1",
      "OTHER api#3",
      "99999999999999999999",
    ])
      expect(w(bad)).toEqual({ error: WAITS_BAD });
    expect(w(`${base}/projects/OTHER/repos/api/browse`)).toEqual({ error: WAITS_BAD });
    expect(w("https://elsewhere.example.test/projects/OTHER/repos/api/pull-requests/3")).toEqual({ error: WAITS_OTHER_SERVER });
    expect(w(`${base}/projects/OTHER/repos/api/pull-requests/3`, null)).toEqual({ error: WAITS_NO_SERVER });
  });

  test("the field text of a stored link names another repository only", () => {
    expect(waitsText(null, own)).toBe("");
    expect(waitsText({ ...own, prId: 45 }, own)).toBe("45");
    expect(waitsText({ project: "OTHER", repo: "api", prId: 3 }, own)).toBe("OTHER/api#3");
    expect(chipText({ project: "proj", repo: "REPO", prId: 45, title: null, state: null }, own)).toBe("PR #45");
  });

  test("a PR link in the note text fills the empty field until the user changes the field", () => {
    const base = "https://git.example.test/bb";
    const url = (n: number, repo = "api") => `${base}/projects/OTHER/repos/${repo}/pull-requests/${n}`;
    const self = { ...own, prId: 2 };
    const fill = (text: string, o: { field?: string; was?: string; waits?: string; touched?: boolean; base?: string | null } = {}) =>
      waitsFill(
        o.field ?? "",
        text,
        { text: o.was ?? "", waits: o.waits ?? "" },
        o.touched ?? false,
        self,
        o.base === undefined ? base : o.base,
      );
    expect(fill(`Ship after ${url(45)}.`)).toBe("OTHER/api#45");
    expect(fill(`(see ${url(45)}/overview), then go`)).toBe("OTHER/api#45");
    expect(fill(`[the rename](${url(45)})`)).toBe("OTHER/api#45");
    expect(fill(`${base}/projects/PROJ/repos/repo/pull-requests/45`)).toBe("45");
    // Typing the number digit by digit updates the filled value.
    expect(fill(url(45), { field: "OTHER/api#4" })).toBe("OTHER/api#45");
    expect(fill("No link", { field: "OTHER/api#45" })).toBe("");
    // The first link to another PR of this server counts. The server refuses a wait for the own PR.
    expect(fill(`${base}/projects/PROJ/repos/repo/pull-requests/2 and ${url(3)}`)).toBe("OTHER/api#3");
    for (const t of ["PROJ/api#3", "https://elsewhere.example.test/projects/OTHER/repos/api/pull-requests/3", `${base}/projects/OTHER`])
      expect(fill(t)).toBe("");
    expect(fill(url(3), { base: null })).toBe("");
    // A typed value and a cleared field stay.
    expect(fill(url(3), { field: "77", touched: true })).toBe("77");
    expect(fill(url(3), { field: "", touched: true })).toBe("");
    // An edit of a stored note: a stored wait stays, and a link that the text already had fills nothing.
    expect(fill(url(3), { field: "77", waits: "77" })).toBe("77");
    expect(fill(`${url(3)} soon`, { was: url(3) })).toBe("");
    expect(fill(url(4), { was: url(3) })).toBe("OTHER/api#4");
  });
});
