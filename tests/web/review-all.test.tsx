// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The line above the list, the confirm, and the waiting state on the page (docs/plans/review-v2/review-queue.md sections 4 to 6).
import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  type MetaDto,
  type ProfileDto,
  type PrRow,
  type ReviewQueueDto,
  type RunDto,
  type RunSlotsDto,
  reviewQueueInput,
} from "../../src/shared/dto";
import { waitLines } from "../../src/web/review/wait-model";
import {
  confirmText,
  firstProfile,
  goneText,
  leftLines,
  MAX_PICKS,
  offerText,
  reviewPicks,
  rowMarks,
  usageText,
  waitText,
} from "../../src/web/shell/review-all";

// src/web/api.ts reads the session token from the page when it loads, so the modules load under this stub.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { ReviewAll } = await import("../../src/web/shell/ReviewAll");
const { ListPane } = await import("../../src/web/shell/ListPane");
const { WaitNote } = await import("../../src/web/review/Waits");
const { BriefComposer } = await import("../../src/web/review/Brief");
const { waitStarted } = await import("../../src/web/review/data");
if (stub) delete g.document;

console.log(`review-all.test.tsx imported from ${Bun.resolveSync("../../src/web/shell/review-all", import.meta.dir)}`);

const FIRST = { kind: "review", taskReviewed: false } as const;
const AGAIN = { kind: "rereview", taskReviewed: false } as const;
const pr = (id: number, o: Partial<PrRow> = {}) =>
  ({
    id,
    project: "PROJ",
    repo: "repo",
    prId: id,
    title: `Change ${id}`,
    role: "REVIEWER",
    toReview: FIRST,
    tasks: [],
    reviewers: [],
    lastActivity: 1,
    ...o,
  }) as unknown as PrRow;
const own = (id: number, o: Partial<PrRow> = {}) => pr(id, { role: "AUTHOR", ...o });
const slot = (run: number, id: number | null, kind = "review") => ({ run, pr: id, kind }) as RunSlotsDto["running"][number];
const slots = (o: Partial<RunSlotsDto> = {}): RunSlotsDto => ({
  limit: 3,
  running: [],
  questions: { limit: 3, running: [] },
  stops: 0,
  ...o,
});
const queue = (waiting: number[], left: { pr: number; why: string }[] = []): ReviewQueueDto => ({
  waiting: waiting.map((pr, i) => ({ id: i + 1, pr, kind: "review", rereview: false, profile: "general", at: 1 })),
  left: left.map((l, i) => ({ id: i + 100, kind: "review", ...l })),
});
const never = () => false;
const text = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

describe("reviewPicks", () => {
  test("two groups in inbox order, with a note and a tick for each PR", () => {
    const p = reviewPicks(
      [
        own(1),
        pr(2, { toReview: AGAIN }),
        pr(3, { toReview: null }),
        pr(4),
        own(5, { toReview: { kind: "review", taskReviewed: true } }),
        own(6),
        own(7, { toReview: AGAIN }),
      ],
      slots(),
      // A dismissed hint counts for own PRs only.
      (id) => id === 6 || id === 4,
    );
    const rows = (l: typeof p.own) => l.map((x) => [x.pr.id, x.rereview, x.note, x.ticked]);
    expect(rows(p.others)).toEqual([
      [2, true, "New commits", true],
      [4, false, "First review", true],
    ]);
    expect(rows(p.own)).toEqual([
      [1, false, "First review", true],
      [5, false, "Its task reviewed this commit", false],
      [6, false, "You dismissed the hint", false],
      [7, true, "New commits", true],
    ]);
  });
  test("a PR that Claude reviews now or that waits is not offered again", () => {
    const s = slots({ running: [slot(9, 1), slot(10, 2, "explain")], queue: queue([3]) });
    expect(reviewPicks([pr(1), pr(2), pr(3)], s, never).others.map((x) => x.pr.id)).toEqual([2]);
  });
  test("at most 50 ticks, as the server takes", () => {
    const p = reviewPicks(
      [...Array.from({ length: 30 }, (_, i) => own(i + 1)), ...Array.from({ length: 30 }, (_, i) => pr(i + 101))],
      undefined,
      never,
    );
    expect(p.others.filter((x) => x.ticked)).toHaveLength(30);
    expect(p.own.map((x) => x.ticked)).toEqual(Array.from({ length: 30 }, (_, i) => i < 20));
    const body = (n: number) => ({ profile: "general", prs: Array.from({ length: n }, (_, i) => ({ pr: i + 1, rereview: false })) });
    expect(reviewQueueInput.safeParse(body(MAX_PICKS)).success).toBe(true);
    expect(reviewQueueInput.safeParse(body(MAX_PICKS + 1)).success).toBe(false);
  });
});

test("offerText counts only the ticked PRs", () => {
  const offer = (...prs: PrRow[]) => offerText(reviewPicks(prs, slots(), never));
  expect(offer(pr(1), pr(2), pr(3), own(4), own(5))).toBe(
    "3 pull requests wait for your review. 2 of yours have no review of the newest commit.",
  );
  expect(offer(pr(1), own(4))).toBe("1 pull request waits for your review. 1 of yours has no review of the newest commit.");
  expect(offer(own(4))).toBe("1 of your pull requests has no review of the newest commit.");
  expect(offer(own(4, { toReview: { kind: "review", taskReviewed: true } }))).toBeNull();
  expect(offer()).toBeNull();
});

test("waitText and rowMarks", () => {
  const s = slots({ running: [slot(9, 1), slot(10, 2), slot(11, 8, "explain"), slot(12, null, "implement")], queue: queue([3, 4]) });
  expect(waitText(s)).toBe("2 reviews run, 2 wait.");
  expect(waitText(slots({ running: [slot(9, 1)], queue: queue([3]) }))).toBe("1 review runs, 1 waits.");
  expect(waitText(slots({ running: [slot(9, 1, "explain")], queue: queue([3]) }))).toBe("1 review waits.");
  expect(waitText(slots({ running: [slot(9, 1)], queue: queue([], [{ pr: 3, why: "it merged." }]) }))).toBeNull();
  expect([...rowMarks(s)]).toEqual([
    [3, "Waits 1 of 2"],
    [4, "Waits 2 of 2"],
    [1, "Reviewing"],
    [2, "Reviewing"],
  ]);
  expect(rowMarks(undefined).size).toBe(0);
});

test("leftLines: one line per reason, with the name of a single PR", () => {
  const limit = "your Claude usage limit is reached.";
  const left = [
    { pr: 1, why: limit },
    { pr: 2, why: "it merged." },
    { pr: 3, why: limit },
    { pr: 9, why: "you archived it." },
  ];
  expect(leftLines(queue([], left), [pr(1), pr(2), pr(3)])).toEqual([
    "2 reviews did not start: your Claude usage limit is reached.",
    "PROJ/repo #2 did not start: it merged.",
    "1 review did not start: you archived it.",
  ]);
});

test("confirmText names the reviews at one time, and says who can take the free slot", () => {
  const free =
    "They leave one run slot free for your fixes. Questions have their own slots. A review that you start yourself can take that slot. Nothing posts to Forge.";
  expect(confirmText("Claude", "Forge", 3)).toBe(`Claude reviews them from top to bottom, at most 2 at a time. ${free}`);
  expect(confirmText("Claude", "Forge", 2)).toBe(`Claude reviews them from top to bottom, one at a time. ${free}`);
  expect(confirmText("Claude", "Forge", 1)).toStartWith("Claude reviews them one after the other. Runs at once is 1,");
  expect(confirmText("Claude", "Forge", 1)).toEndWith("Nothing posts to Forge.");
});

describe("usageText", () => {
  const run = (tokens: number | null, min: number, o: Partial<RunDto> = {}) =>
    ({
      kind: "review",
      profile: "general",
      status: "completed",
      startedAt: 0,
      finishedAt: min * 60_000,
      usage: tokens === null ? null : { tokens: { input_tokens: tokens } },
      ...o,
    }) as unknown as RunDto;
  test("the median of the ended reviews with this profile, and the time with one slot free", () => {
    const runs = [
      run(1_400_000, 8),
      run(1_300_000, 7),
      run(9_000_000, 60),
      run(5, 1, { kind: "ask" }),
      run(5, 1, { profile: "security" }),
      run(5, 1, { status: "failed" }),
      run(5, 1, { status: "running", finishedAt: null }),
      run(null, 1),
    ];
    expect(usageText(runs, "general", 8, 3)).toBe(
      "Rough usage: about 11M tokens and 32 minutes. Your last 3 reviews with this profile used about 1.4M tokens and 8 minutes each.",
    );
    expect(usageText(runs, "general", 0, 3)).toBe("Your last 3 reviews with this profile used about 1.4M tokens and 8 minutes each.");
  });
  test("one review, small numbers, and the limit 1", () => {
    expect(usageText([run(41_000, 0.2)], "general", 3, 1)).toBe(
      "Rough usage: about 123k tokens and 1 minute. Your last review with this profile used about 41k tokens and 1 minute.",
    );
  });
  test("no data gives no estimate", () =>
    expect(usageText([run(5, 1)], "security", 3, 3)).toBe("No review with this profile in your last 50 runs, so there is no estimate."));
});

test("firstProfile: the last used profile, never an Explain profile", () => {
  const p = (id: string, explain = false) => ({ id, explain }) as ProfileDto;
  const all = [p("explain", true), p("general"), p("security")];
  expect(firstProfile(all, "security")?.id).toBe("security");
  expect(firstProfile(all, "explain")?.id).toBe("general");
  expect(firstProfile(all, null)?.id).toBe("general");
  expect(firstProfile([p("explain", true)], null)).toBeUndefined();
});

test("a fix that waits is no review: the line, the picks, and the badge leave it out, and the badge has the place of the PR page", () => {
  const q = queue([3], [{ pr: 5, why: "finding 12 is fixed." }]);
  const s = slots({
    queue: {
      waiting: [{ id: 9, pr: 1, kind: "fix", at: 1 }, { id: 8, pr: 1, kind: "ask", text: "Why?", at: 1 }, ...q.waiting],
      left: q.left.map((l) => ({ ...l, kind: "fix" })),
    },
  });
  expect(waitText(s)).toBe("1 review waits.");
  expect(leftLines(s.queue, [])).toEqual([]);
  expect([...rowMarks(s)]).toEqual([[3, "Waits 2 of 2"]]);
  expect(waitLines(s, 3, "Claude")[0]?.text).toStartWith("The review waits, place 2 of 2.");
  expect(reviewPicks([pr(1), pr(3)], s, never).others.map((p) => p.pr.id)).toEqual([1]);
});

test("goneText", () => {
  expect(goneText([])).toBe("");
  expect(goneText(["review"])).toBe(" 1 waiting review is gone. Start it again.");
  expect(goneText(["review", "review"])).toBe(" 2 waiting reviews are gone. Start them again.");
  expect(goneText(["review", "fix"])).toBe(" 2 waiting runs are gone. Start them again.");
});

test("waitLines: the place, the reason, or nothing", () => {
  const q = queue([3, 4], [{ pr: 5, why: "you approved it." }]);
  const lines = (id: number) => waitLines(slots({ queue: q }), id, "Claude").map((l) => [l.state, l.text]);
  expect(lines(4)).toEqual([
    ["waits", "The review waits, place 2 of 2. It starts when a run ends. Claude runs 3 runs at once, your limit."],
  ]);
  expect(lines(5)).toEqual([["left", "The review did not start: you approved it."]]);
  expect(lines(6)).toEqual([]);
  expect(waitLines(undefined, 6, "Claude")).toEqual([]);
});

describe("waitStarted", () => {
  const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  test("a 202 holds a run or a place in the waiting list", async () => {
    const waiting = { id: 4, place: 2, of: 3, at: 1 };
    expect(await waitStarted(res(202, { waiting }))).toEqual({ waiting });
    expect(await waitStarted(res(202, { id: 7 }))).toEqual({ run: { id: 7 } as RunDto });
    expect(await waitStarted(res(200, { id: 7 }))).toEqual({ run: { id: 7 } as RunDto });
  });
  test("a 409 names a run, or it is an error with the text of the server", async () => {
    const conflict = { error: "busy", running: { run: 1, pr: 2, kind: "ask" } };
    expect(await waitStarted(res(409, conflict))).toEqual({ conflict } as never);
    await expect(waitStarted(res(409, { error: "50 reviews wait already. Start this one later." }))).rejects.toThrow(
      "50 reviews wait already. Start this one later.",
    );
  });
});

const profile = (id: string, explain = false) =>
  ({
    id,
    name: id,
    note: "",
    explain,
    alwaysSkills: [],
    skillCount: 0,
    mcpCount: 0,
    variants: [],
    reviewerMode: "auto",
  }) as unknown as ProfileDto;
const meta = {
  runner: { short: "Claude", name: "Claude Code", defaults: null },
  forge: { name: "Forge" },
  profiles: [profile("explain", true), profile("general")],
  context: [],
} as unknown as MetaDto;
const render = (s: RunSlotsDto | undefined, el: ReactNode) => {
  const qc = new QueryClient();
  if (s) qc.setQueryData(["runs", "slots"], s);
  return renderToStaticMarkup(<QueryClientProvider client={qc}>{el}</QueryClientProvider>);
};

describe("the line above the list", () => {
  const prs = [pr(1), own(2)];
  const line = (s: RunSlotsDto | undefined, offer = true, m = meta) => render(s, <ReviewAll prs={prs} runs={[]} meta={m} offer={offer} />);
  test("it offers the confirm, and it waits for the slots", () => {
    expect(text(line(slots()))).toBe("1 pull request waits for your review. 1 of yours has no review of the newest commit. Review them…");
    expect(text(line(undefined))).toBe("");
    expect(text(line(slots(), false))).toBe("");
    expect(text(line(slots(), true, { ...meta, profiles: [profile("explain", true)] }))).toBe("");
  });
  test("waiting and stopped reviews show in every list, and they replace the offer", () => {
    expect(text(line(slots({ running: [slot(9, 1)], queue: queue([2]) }), false))).toBe(
      "Reviews wait for a free run slot. 1 review runs, 1 waits. Cancel all",
    );
    const why = "PROJ/repo #2 did not start: it merged.";
    const stopped = slots({ queue: queue([], [{ pr: 2, why: "it merged." }]) });
    expect(text(line(stopped, false))).toBe(`${why} ${why} OK`);
    expect(line(stopped)).not.toContain("Review them");
  });
  test("the status text holds no count and no place", () => {
    const status = (html: string) => /<div role="status"[^>]*>(.*?)<\/div>/.exec(html)?.[1];
    expect(status(line(slots({ queue: queue([2]) })))).toBe(status(line(slots({ queue: queue([2, 1]) }))) as string);
  });
});

test("the row shows its state before the why-line, and a running row of Review runs shows it once", () => {
  const row = pr(1, {
    group: "review",
    authorName: "Ann",
    unread: 0,
    followed: true,
    taskLine: null,
    toCheck: 0,
    staleDrafts: 0,
    checkpoint: {},
  } as Partial<PrRow>);
  const list = (marks: Map<number, string>, runs: Map<number, RunDto> | null = null) => {
    const props = { title: "Needs you", count: 1, updated: 0, query: "", groups: [{ id: "flat", label: "", rows: [row] }], marks, runs };
    return renderToStaticMarkup(<ListPane {...(props as unknown as ComponentProps<typeof ListPane>)} />);
  };
  expect(text(list(new Map([[1, "Waits 3 of 6"]])))).toContain("Waits 3 of 6 Ann asked for your review.");
  expect(list(new Map())).not.toContain("data-review-mark");
  const running = {
    kind: "review",
    status: "running",
    startedAt: 1,
    finishedAt: null,
    summary: null,
    usage: null,
    profileName: "x",
  } as unknown as RunDto;
  expect(list(new Map([[1, "Reviewing"]]), new Map([[1, running]]))).not.toContain("data-review-mark");
});

test("the note of the PR page has one button: Cancel while the review waits, OK after a stop", () => {
  const note = (q: RunSlotsDto["queue"]) =>
    text(render(undefined, <WaitNote lines={waitLines(slots({ queue: q }), 3, "Claude")} onDone={() => {}} />));
  expect(note(queue([3]))).toBe(
    "The review waits for a free run slot. The review waits, place 1 of 1. It starts when a run ends. Claude runs 3 runs at once, your limit. Cancel",
  );
  expect(note(queue([], [{ pr: 3, why: "you approved it." }]))).toEndWith("The review did not start: you approved it. OK");
  expect(note(undefined)).toBe("");
});

describe("the brief with every run slot in use", () => {
  const full = "Claude runs 3 runs at once, your limit.";
  const brief = (chosen: string, o: { waits?: string; note?: string; blocked?: string; refusal?: string }) =>
    render(
      undefined,
      <BriefComposer
        {...({
          pr: 3,
          brief: { profile: chosen, note: "", updatedAt: 1 },
          tasks: [],
          meta,
          mode: { kind: "review" },
          blocked: null,
          starting: false,
          ...o,
        } as unknown as ComponentProps<typeof BriefComposer>)}
      />,
    );
  const start = (html: string) => /<button[^>]*data-primary[^>]*>/.exec(html)?.[0] ?? "";
  test("a review can start: it waits", () => {
    const waits = `${full} Your review starts when a run ends.`;
    const html = brief("general", { waits, note: full });
    expect(text(html)).toEndWith(waits);
    expect(start(html)).toContain("data-primary");
    expect(start(html)).not.toContain('aria-disabled="true"');
  });
  test("the reason of a refused start stays above Start review, and the button names it", () => {
    const html = brief("general", { refusal: "The review did not start: The disk is full." });
    expect(text(html)).toContain("The review did not start: The disk is full.");
    expect(html).toContain('role="alert" id="brief-refusal"');
    expect(start(html)).toContain('aria-describedby="brief-refusal brief-foot"');
  });
  test("an Explain profile cannot start", () => {
    const html = brief("explain", { waits: `${full} Your review starts when a run ends.`, note: full });
    expect(text(html)).toEndWith(full);
    expect(start(html)).toContain('aria-disabled="true"');
  });
  test("a run on this PR still holds the start back", () => {
    const html = brief("general", { blocked: "Claude is reviewing this pull request." });
    expect(start(html)).toContain('aria-disabled="true"');
  });
});
