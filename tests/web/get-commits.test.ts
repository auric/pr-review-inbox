// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/get-commits.md section 5 (GC3, AC-PRG113): the texts and buttons of "Get their commits" for one part, sub-tasks, and
// several repositories.
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SubtaskDto, TaskDto, TaskPartDto, TaskPrDto, TaskRepoDto } from "../../src/shared/dto";
import { stepDetail, type TaskBlocked } from "../../src/shared/task";
import { partWait } from "../../src/shared/task-status";
import { LogTab } from "../../src/web/tasks/LogTab";
import {
  commentsLine,
  gitNote,
  type PartCommits,
  shownView,
  stepSentence,
  stoppedAt,
  subtaskRows,
  type TaskView,
  uncommittedText,
} from "../../src/web/tasks/model";
import { TheirCommits } from "../../src/web/tasks/TheirCommits";
import { draft, NOW, part, prComments, prRow, step, task, thread } from "../support/task-samples";

const B = "feature/ABC-12-trim-spaces-in-user-names";
const OPTS = { runner: "Claude", forge: "Forge", tracker: "Tracker", now: NOW };
const GET = "Get their commits";
const two = `${B} has 2 commits on the server that this task does not have.`;

type Base = TaskDto["bases"][number];
const commit = (n: number) => ({ hash: `${n}`.padStart(40, "0"), author: "Anna Lee", title: `Fix ${n}` });
const theirs = (count = 2, o: Partial<Base> = {}): Base => ({
  taskRepo: 1,
  branch: "main",
  newCommits: 0,
  conflicted: false,
  changed: false,
  theirs: { count, newest: Array.from({ length: Math.min(count, 5) }, (_, i) => commit(count - i)) },
  ...o,
});
const A = "a".repeat(40);
const OPEN: Partial<TaskPartDto> = { state: "pr_open", pr: 5, remotePr: 101, prState: "OPEN", pushed: A, waiting: ["Anna Lee"] };
const AHEAD = { ...OPEN, head: "d".repeat(40) };

// One part. The server gives the bases of the part on the task too.
const one = (p: Partial<TaskPartDto>, o: Partial<TaskDto> = {}) => {
  const bases = p.bases ?? [theirs()];
  return task({ state: "ready", size: "small", parts: [part({ bases, ...p })], bases, canInstruct: true, ...o });
};
const show = (t: TaskDto, focus: number | null = null) => shownView(t, focus, OPTS).view;
const shape = (v: TaskView) => ({
  status: v.status,
  primary: v.primary?.label ?? null,
  more: v.more.map((a) => a.label),
  needsYou: v.needsYou,
});

describe("one part", () => {
  test("the PR only waits for the review: the main button, and no Needs you", () => {
    const v = show(one(OPEN));
    expect(shape(v)).toEqual({
      status: `Waiting for Anna Lee's review. ${two}`,
      primary: GET,
      more: ["Go to the PR", "Commands of this task", "Finish the task", "Abandon the task"],
      needsYou: false,
    });
    expect(v.primary?.kind).toBe("get-commits");
    expect(v.theirs).toEqual({ text: null, lists: [{ name: null, commits: [commit(2), commit(1)], more: 0 }] });
  });

  test("one commit, and the newest five of nine", () => {
    expect(show(one({ ...OPEN, bases: [theirs(1)] })).status).toEndWith(`${B} has 1 commit on the server that this task does not have.`);
    const v = show(one({ ...OPEN, bases: [theirs(9)] }));
    expect(v.theirs?.lists[0]?.commits).toHaveLength(5);
    expect(v.theirs?.lists[0]?.more).toBe(4);
  });

  test("it replaces the push, and the user must act", () => {
    expect(shape(show(one(AHEAD)))).toEqual({
      status: two,
      primary: GET,
      more: ["Show the diff", "Go to the PR", "Commands of this task", "Finish the task", "Abandon the task"],
      needsYou: true,
    });
  });

  test("it replaces the push of the PR buttons and of a conflict, and the update stays in More", () => {
    const built = show(one({ state: "self_reviewed", pushed: A }, { state: "implementing" }));
    expect(shape(built)).toEqual({
      status: two,
      primary: GET,
      more: ["Show the diff", "Commands of this task", "Finish the task", "Abandon the task"],
      needsYou: true,
    });
    expect(built.screen).toBe("ready");
    const conflict = show(one({ ...OPEN, bases: [theirs(2, { conflicted: true, newCommits: 1 })] }));
    expect(conflict.primary?.label).toBe(GET);
    expect(conflict.more.map((a) => a.label)).toContain("Update from main");
  });

  test("in each other wait it is in More, and the page still lists the commits", () => {
    const fresh = [prComments({ pr: 5, repo: "repo", prId: 101, head: A, fresh: [201] })];
    const waits: [string, Partial<TaskPartDto>][] = [
      ["comments", { ...OPEN, comments: fresh }],
      ["changes", { ...OPEN, state: "changes_requested" }],
      ["base", { ...OPEN, bases: [theirs(2, { changed: true })] }],
    ];
    for (const [kind, p] of waits) {
      const t = one(p);
      const v = show(t);
      expect([kind, v.primary?.label === GET, v.more.filter((a) => a.label === GET).length]).toEqual([kind, false, 1]);
      expect(v.theirs?.text).toBe(two);
      expect(v.more.slice(-2).map((a) => a.label)).toEqual(["Finish the task", "Abandon the task"]);
    }
  });

  test("the sorted groups keep their button beside it", () => {
    const groups = [{ key: "g1", threads: [thread(3, { judgement: "valid", draft: draft() })] }] as never;
    const t = one({ ...AHEAD, comments: [prComments({ pr: 5, repo: "repo", prId: 101, head: A, groups })] });
    const v = show(t);
    expect([v.primary?.label, v.second?.label]).toEqual([GET, "Send 1 group to Claude"]);
    expect(commentsLine(t, t.parts[0] as TaskPartDto, v)).toBeNull();
  });

  test("a merged part, a PR outside the app, a waiting reason, and a running step have no offer", () => {
    const none = (t: TaskDto) => {
      const v = show(t);
      expect([v.primary, ...v.more].filter((a) => a?.kind === "get-commits")).toEqual([]);
      expect(v.theirs).toBeUndefined();
    };
    const lib = prRow({ taskRepo: 2, repo: "lib", state: "pr_open", remotePr: 9, pushed: A });
    none(one({ ...OPEN, state: "merged", prState: "MERGED" }, { prs: [prRow({ taskRepo: 1, repo: "repo", state: "merged" }), lib] }));
    none(one({ ...OPEN, adopted: true }));
    none(one(OPEN, { blocked: { kind: "red", step: null, text: "Needs you: the tests fail." } }));
    none(one(OPEN, { steps: [step({ id: 9, kind: "check", part: 7, state: "running", endedAt: null })] }));
    none(one({ ...OPEN, bases: [] }));
  });
});

describe("the other cases without the button", () => {
  test("AC-PRG178: a rewritten branch gives its sentence in the place of the push, and Check again", () => {
    const text = `Somebody rewrote ${B} of PROJ/repo. It lost 1 commit that this task has.`;
    const { theirs: _, ...none } = theirs();
    const bases = [{ ...none, rewrote: text }];
    const v = show(one({ ...AHEAD, bases }));
    expect([v.status, v.primary?.kind, v.needsYou, v.theirs]).toEqual([text, "check-again", true, undefined]);
    expect(v.more.map((a) => a.kind)).not.toContain("get-commits");
    const waits = show(one({ ...OPEN, bases }));
    expect([waits.primary?.kind, waits.detail]).toEqual(["go-pr", text]);
    // Another repository with commits to get: the server refuses the action for all repositories.
    const both = show(one({ ...AHEAD, bases: [...bases, theirs(2, { taskRepo: 2 })] }));
    expect([both.status, both.primary?.kind, both.theirs]).toEqual([text, "check-again", undefined]);
  });

  test("AC-PRG202: a spec part with a rewritten branch keeps the button in More, because its text names it", () => {
    const text = `Somebody rewrote ${B} of PROJ/repo. It lost 1 commit that this task has.`;
    const { theirs: _, ...none } = theirs();
    const large = { size: "large", settings: { planReview: "spec-pr" } } as const;
    const v = show(one({ ...OPEN, kind: "spec", bases: [{ ...none, rewrote: text }] }, large));
    expect([v.primary?.kind, v.detail, v.more.filter((a) => a.kind === "get-commits").length]).toEqual(["go-pr", text, 1]);
  });

  test("AC-PRG175: the note about a file with one side shows with the push button", () => {
    const note = "In a.ts, the result has the version of this task. It has none of the changes of a colleague.";
    const got = row({ endedAt: 2 });
    const v = show(one({ ...AHEAD, bases: [] }, { steps: [{ ...got, detail: { ...got.detail, aside: [note] } }] }));
    expect([v.primary?.kind, v.detail]).toEqual(["push", note]);
  });
});

// The update row of the action (server loop.ts beginUpdate and driveUpdate).
const row = (o: Partial<TaskDto["steps"][number]> & { repos?: boolean; undone?: boolean } = {}) => {
  const { repos = true, undone = false, ...rest } = o;
  return step({
    id: 40,
    kind: "update",
    part: 7,
    item: "U1",
    ...rest,
    detail: stepDetail.parse({
      updateFrom: "branch",
      update: {
        repos: repos ? [{ taskRepo: 1, base: B, mode: "merge", newBaseHead: "c".repeat(40) }] : [],
        preHeads: [],
        undone,
        result: rest.state === "failed" ? "aborted" : rest.state === "running" ? null : "green",
      },
    }),
  });
};

describe("while it runs and after it", () => {
  test("running: the sentence, with Stop", () => {
    const run = (repos: boolean) => one(OPEN, { steps: [row({ state: "running", endedAt: null, repos })] });
    expect(shape(show(run(true)))).toMatchObject({
      status: `Getting the new commits of ${B}: merging.`,
      primary: null,
      more: ["Stop", "Abandon the task"],
    });
    expect(show(run(true)).running).toBe(true);
    expect(show(run(false)).status).toBe(`Getting the new commits of ${B}.`);
    expect(stepSentence(run(true), run(true).steps[0] as never, "Claude")).toContain("merging");
    expect(stoppedAt(one(OPEN, { steps: [row({ state: "failed" })] }))).toBe("Stopped at: the new commits of the branch.");
  });

  test("running: the resolve run of a conflict, with Stop and its log; the run of an update from the base keeps its own sentence", () => {
    const paths = ["src/a.ts", "src/b.ts"];
    const detail = stepDetail.parse({ resolve: { taskRepo: 1, paths } });
    const resolve = step({ id: 41, kind: "resolve", part: 7, item: "U1", state: "running", endedAt: null, run: 5, detail });
    const claude = "Claude resolves the conflicts in src/a.ts and 1 more file.";
    const v = show(one(OPEN, { steps: [resolve, row({ state: "running", endedAt: null })] }));
    expect(shape(v)).toMatchObject({
      status: `Getting the new commits of ${B}: ${claude}`,
      primary: null,
      more: ["Stop", "Abandon the task"],
    });
    const own = step({ id: 40, kind: "update", part: 7, state: "running", endedAt: null });
    expect(show(one(OPEN, { steps: [resolve, own, row({ id: 30 })] })).status).toBe(claude);
  });

  test("red: the commits stay, and More has the undo with its own name", () => {
    const blocked: TaskBlocked = { kind: "red", step: 41, text: `Needs you: the tests fail with the new commits of ${B}.` };
    const steps = [step({ id: 41, kind: "check", part: 7, state: "failed" }), row()];
    const v = show(one(OPEN, { blocked, steps, canUndoUpdate: true }));
    expect([v.status, v.primary?.label]).toEqual([blocked.text, "Continue"]);
    expect(v.more.find((a) => a.kind === "undo-update")?.label).toBe("Leave their commits out");
    // An update from the base after it has its own name.
    const base = step({ id: 42, kind: "update", part: 7 });
    const later = show(one(OPEN, { blocked, steps: [base, ...steps], canUndoUpdate: true }));
    expect(later.more.find((a) => a.kind === "undo-update")?.label).toBe("Undo the update");
  });

  const refused: TaskBlocked = {
    kind: "update",
    step: 40,
    text: `The app did not get the commits of ${B}: you stopped it. The branch is as it was.`,
  };
  test("refused: the reason of the server, Try again, and Leave it", () => {
    const v = show(one(OPEN, { blocked: refused, steps: [row({ state: "failed" })] }));
    expect(v.status).toBe(refused.text);
    expect(v.primary).toEqual({ kind: "update", label: "Try again", part: 7 });
    expect(v.more.map((a) => a.label)).toContain("Leave it");
  });

  test("while the reason waits, no text offers the update from the base, because the server would get the commits again", () => {
    const p = part({ ...OPEN, bases: [theirs(2, { newCommits: 1 })] });
    const t = one(p, { blocked: refused, steps: [row({ state: "failed" })] });
    const ask = "merge main into this branch";
    expect(gitNote(t, p, "open", ask, "Claude")).toEqual({
      kind: "refused",
      text: `Claude does not run git. Update from main cannot start now. ${refused.text}`,
    });
    const own = { ...t, steps: [step({ id: 40, kind: "update", part: 7, state: "failed" })] };
    expect(gitNote(own, p, "open", ask, "Claude")).toEqual({ kind: "offer", base: "main" });
  });

  test("the Log row", () => {
    const html = (s: TaskDto["steps"][number]) =>
      renderToStaticMarkup(createElement(LogTab, { t: one(OPEN, { steps: [s] }), runner: "Claude", onRunLog: () => {} }));
    expect(html(row())).toContain(GET);
    expect(html(row())).toContain(`Got the new commits of ${B}.`);
    expect(html(row({ undone: true }))).toContain(`The new commits of ${B} are out of the task again.`);
    expect(html(row({ state: "failed" }))).not.toContain("Got the new commits");
    expect(html(step({ id: 1, kind: "update" }))).toContain("Update from the base");
  });
});

const repo = (id: number, name: string): TaskRepoDto => ({
  id,
  role: id === 1 ? "main" : "submodule",
  project: "PROJ",
  repo: name,
  path: id === 1 ? null : name,
  depth: id === 1 ? 0 : 1,
  access: "edit",
  reason: null,
  baseBranch: "main",
  proposal: null,
  proposalReason: null,
});
const REPOS = [repo(1, "repo"), repo(2, "lib")];
const row1 = (o: Partial<TaskPrDto> = {}) => prRow({ taskRepo: 1, repo: "repo", state: "pr_open", remotePr: 101, pr: 5, pushed: A, ...o });
const row2 = (o: Partial<TaskPrDto> = {}) =>
  prRow({ taskRepo: 2, repo: "lib", state: "pr_open", remotePr: 9, pr: 6, pushed: A, pointer: "task_branch", ...o });

describe("several repositories", () => {
  test("the sum in the sentence, and one list per repository", () => {
    const bases = [theirs(2), theirs(1, { taskRepo: 2 })];
    const v = show(one({ ...OPEN, bases }, { repos: REPOS, prs: [row1(), row2()] }));
    expect(v.status).toEndWith(`${B} has 3 commits on the server that this task does not have.`);
    expect(v.theirs?.lists.map((l) => l.name)).toEqual(["PROJ/repo · 2 commits", "PROJ/lib · 1 commit"]);
  });

  test("only the submodule has them: the list names it", () => {
    const v = show(one({ ...OPEN, bases: [theirs(1, { taskRepo: 2 })] }, { repos: REPOS, prs: [row1(), row2()] }));
    expect(v.theirs?.lists.map((l) => l.name)).toEqual(["PROJ/lib · 1 commit"]);
  });

  test("a PR that did not open: only when its own push would be refused", () => {
    const failed = row2({ state: "failed", remotePr: null, pr: null });
    const at = (taskRepo: number) => show(one({ ...OPEN, bases: [theirs(1, { taskRepo })] }, { repos: REPOS, prs: [row1(), failed] }));
    expect(at(2)).toMatchObject({ primary: { label: GET }, needsYou: true, screen: "pr" });
    expect(at(1).primary?.label).toBe("Try again for PROJ/lib");
    expect(at(1).more.map((a) => a.label)).toContain(GET);
  });

  test("a merged submodule: the pointer push goes to the main repository, so the commits come first and the pointer waits for them", () => {
    const prs = [row1(), row2({ state: "merged" })];
    const v = show(one(OPEN, { repos: REPOS, prs }));
    // The server refuses that click until then (AC-PRG96).
    expect([v.primary?.label, v.more.map((a) => a.kind)]).toEqual([GET, expect.not.arrayContaining(["pointer"])]);
  });
});

const sub = (key: string): SubtaskDto => ({
  key,
  summary: `Summary of ${key}`,
  status: "To Do",
  category: "new",
  statusAt: NOW,
  links: [],
  found: [],
  parts: [],
  attachments: [],
  added: null,
  removed: null,
});
const subs = (parts: Partial<TaskPartDto>[], o: Partial<TaskDto> = {}) =>
  task({
    key: "ABC-10",
    state: "implementing",
    size: "small",
    subtasks: parts.map((_, i) => sub(`ABC-1${i + 1}`)),
    parts: parts.map((p, i) => part({ id: 11 + i, ord: i + 1, keys: [`ABC-1${i + 1}`], branch: B, start: "base", ...p })),
    ...o,
  });

describe("sub-tasks", () => {
  test("the focused part has its own offer", () => {
    const t = subs([{ ...OPEN, bases: [theirs()] }, OPEN]);
    expect(shape(show(t, 11))).toMatchObject({ primary: GET, needsYou: false });
    expect(show(t, 11).status).toBe(`ABC-11 (1 of 2): In review by Anna Lee. ${two}`);
    expect(show(t, 12).theirs).toBeUndefined();
  });

  test("a part with new commits, and a part whose PR is not open: the row and the view say the same", () => {
    const t = subs([
      { ...AHEAD, bases: [theirs()] },
      { state: "self_reviewed", pushed: A, bases: [theirs()] },
    ]);
    for (const id of [11, 12]) expect(shape(show(t, id))).toMatchObject({ status: two, primary: GET, needsYou: true });
    const r = subtaskRows(t, OPTS)[1];
    expect([r?.text, r?.actor, r?.action]).toEqual([two, "You", { kind: "get-commits", label: GET }]);
  });

  test("the lower part merged: the move pushes, so the commits come first; an update from the base comes before them", () => {
    const lower = { key: "ABC-11", how: "merge" as const };
    const at = (o: Partial<TaskPartDto>) => show(subs([{ state: "merged" }, { bases: [theirs()], lower, ...o }]), 12);
    expect(at(AHEAD)).toMatchObject({ status: two, primary: { label: GET }, needsYou: true });
    const move = at(OPEN);
    expect([move.primary?.kind, move.more.map((a) => a.label)]).toEqual(["move", expect.arrayContaining([GET])]);
  });

  test("while the reason of part 1 waits, the update of part 2 does not start, because it would get the commits of part 2", () => {
    const blocked: TaskBlocked = { kind: "update", step: 40, text: "The app did not get the commits.", part: 11 } as TaskBlocked;
    const lower = { key: "ABC-11", how: "squash" as const };
    const t = subs([OPEN, { ...OPEN, lower, bases: [theirs(2, { newCommits: 2 })] }], {
      blocked,
      steps: [row({ part: 11, state: "failed" })],
    });
    const v = show(t, 12);
    expect([v.primary, ...v.more].filter((a) => a?.kind === "update")).toEqual([]);
    expect(v.status).toBe("ABC-11 merged. Act on ABC-11 (1 of 2) first. Then update ABC-12 from main.");
    expect(subtaskRows(t, OPTS)[1]?.action).toBeNull();
    // "Try again" in the view of another part acts on the part of the reason.
    const other = subs([OPEN, OPEN], { blocked, steps: [row({ part: 11, state: "failed" })] });
    expect(show(other, 12).primary).toEqual({ kind: "update", label: "Try again", part: 11 });
  });
});

describe("the wait of the part (shared/task-status.ts partWait)", () => {
  const wait = (p: Partial<TaskPartDto>, prs: TaskPrDto[] = []) => {
    const x = part({ bases: [theirs()], ...p });
    return partWait({ ...x, busy: false, lower: x.lower !== null, prs, asked: false })?.kind ?? null;
  };
  test("theirs only where the server would refuse the push", () => {
    expect(wait(AHEAD)).toBe("theirs");
    expect(wait({ state: "self_reviewed" })).toBe("theirs");
    expect(wait(OPEN)).toBeNull();
    expect(wait({ ...OPEN, state: "merged" })).toBeNull();
    expect(wait({ ...OPEN, adopted: true })).toBeNull();
    expect(wait(OPEN, [row1(), row2({ state: "failed", remotePr: null })])).toBe("open-failed");
  });
  test("AC-LG63: the click for the next PR of a library also pushes the main repository, so the commits of its branch come first", () => {
    const earlier = [{ branch: B, remotePr: 9 }] as unknown as NonNullable<TaskPrDto["earlier"]>;
    const late = row2({ state: "changed", remotePr: null, pr: null, pushed: null, head: "e".repeat(40), earlier });
    const main = row1({ head: "d".repeat(40) });
    expect(wait(AHEAD, [main, late])).toBe("theirs");
    expect(wait({ ...AHEAD, bases: [] }, [main, late])).toBe("late-pr");
    // The click pushes nothing of a main repository without new commits.
    expect(wait(OPEN, [row1({ head: A }), late])).toBe("late-pr");
  });
});

describe("the list of the commits", () => {
  const html = (x: PartCommits) => renderToStaticMarkup(createElement(TheirCommits, { of: x }));
  test("each line is text, and a long title is cut with its full text in the tooltip", () => {
    const bad = { hash: A, author: "<b>Anna</b>", title: "<img src=x onerror=alert(1)>" };
    const out = html({ text: two, lists: [{ name: "PROJ/lib · 6 commits", commits: [bad], more: 5 }] });
    expect(out).not.toContain("<img");
    expect(out).not.toContain("<b>");
    expect(out).toContain("&lt;b&gt;Anna&lt;/b&gt;: &lt;img src=x onerror=alert(1)&gt;");
    expect(out).toContain("truncate");
    expect(out).toContain("and 5 more");
    expect(out).toContain(two);
    expect(out).toContain("PROJ/lib · 6 commits");
  });
  test("the note about uncommitted files names this button", () => {
    expect(uncommittedText(["PROJ/repo"], ["theirs"])).toBe(
      "PROJ/repo has changes that are not committed. “Get their commits” moves these files into a patch.",
    );
  });
});
