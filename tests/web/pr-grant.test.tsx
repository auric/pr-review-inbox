// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The PR grant on the plan page and in the Task view (docs/plans/review-v2/spec.md section 6.38): the tick with its reviewers, the view
// while the app opens the PR by itself, and the reason when the part waits for the click. tests/tasks/grant-guards.test.ts covers the guards.
import { afterEach, describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { MetaDto, TaskDto, TaskPartDto, TaskPrDto, TaskQuestionDto, TaskStepDto } from "../../src/shared/dto";
import { BLOCKED_KINDS, GRANT_BASE, stepDetail } from "../../src/shared/task";
import { grantLine as lineOf, NO_REVIEW, noReviewText, prRowLook, rowStatus, shownView, subtaskRows } from "../../src/web/tasks/model";
import { GrantFolder, GrantPoints } from "../../src/web/tasks/OwnPoints";
import { dropPlanForm, keepPlanForm, loadPlanForm } from "../../src/web/tasks/plan-form";
import { NOW, PLAN, part, prRow, step, task } from "../support/task-samples";

// src/web/api.ts reads the session token of the page at import.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { Content, TaskView } = await import("../../src/web/tasks/TaskView");
const { Assumptions } = await import("../../src/web/tasks/Assumptions");
const { send } = await import("../../src/web/tasks/data");
if (stub) delete g.document;

for (const m of ["model", "plan-form", "data", "TaskView"])
  console.log(`pr-grant.test.tsx imported from ${Bun.resolveSync(`../../src/web/tasks/${m}`, import.meta.dir)}`);

const R = "Claude";
const HEAD = "a".repeat(40);
const OPTS = { runner: R, forge: "Forge", tracker: "Tracker", now: NOW };
// The server sends auto while the app opens the PR by itself (tests/tasks/grant-guards.test.ts, AC-PRG38).
const WAIT = { part: 7, kind: "open-pr" as const, n: null, head: null };
const waits = (...list: TaskDto["progress"]["waits"]) => ({ progress: { ...task().progress, part: 1, parts: 1, waits: list } });
const YOURS = waits(WAIT);
const check = (o: Partial<TaskStepDto> = {}, head = HEAD) =>
  step({ id: 8, kind: "check", item: "checks", part: 7, detail: stepDetail.parse({ head }), ...o });
const ready = (o: Partial<TaskDto> = {}, p: Partial<TaskPartDto> = {}, prs: TaskPrDto[] = [prRow({ taskRepo: 1, repo: "repo" })]) =>
  task({
    state: "implementing",
    size: "small",
    settings: { autoOpen: true },
    plan: PLAN,
    parts: [part({ state: "self_reviewed", ...p })],
    prs,
    steps: [check()],
    ...waits({ ...WAIT, auto: true }),
    ...o,
  });
const decision = (o: Partial<TaskQuestionDto> = {}): TaskQuestionDto => ({
  id: 1,
  source: "loop",
  round: 1,
  ord: 1,
  text: "Which log level?",
  why: "",
  kind: "choice",
  options: [],
  recommended: null,
  answer: null,
  state: "assumed",
  step: 8,
  point: null,
  advice: null,
  askedAt: 1,
  answeredAt: null,
  ...o,
});
const show = (t: TaskDto) => shownView(t, null, OPTS).view;

describe("the Task view with the PR grant", () => {
  test("the app opens the PR by itself: no button asks for a push, and the own click stays in More", () => {
    const t = ready();
    const v = show(t);
    expect([v.status, v.primary, v.needsYou]).toEqual([
      "Your change is ready: 80 lines, checks green. The app opens its PR by itself.",
      null,
      false,
    ]);
    expect(v.more[0]).toEqual({ kind: "open-pr", label: "Push and open the PR yourself…" });
    expect(rowStatus(t)).toEqual({ text: "Opening the PR", needsYou: false });
    // Without the grant, and after "Stop opening PRs by itself", the button and the words are the ones of today.
    for (const settings of [{}, { autoOpen: false }]) {
      const off = ready({ settings, ...YOURS });
      expect([show(off).primary?.label, rowStatus(off).text]).toEqual(["Push and open the PR…", "Needs you: push and open the PR"]);
      expect(show(off).detail).toBeNull();
    }
  });

  test("a base that only moved does not stop the opening", () => {
    const bases = [{ taskRepo: 1, branch: "main", newCommits: 2, conflicted: false, changed: false }];
    expect(show(ready({ bases }, { bases })).primary).toBeNull();
    expect(show(ready({ bases, settings: {}, ...YOURS }, { bases })).primary?.kind).toBe("update");
  });

  test("a hand-back shows the sentence of the server as it is, with the normal button", () => {
    const text = "No checks ran in PROJ/repo. Look at the change, then open the PR.";
    const t = ready(YOURS, { grantHold: text });
    const v = show(t);
    expect([v.primary?.label, v.needsYou, v.detail]).toEqual(["Push and open the PR…", true, text]);
    expect(rowStatus(t).text).toBe("Needs you: push and open the PR");
    // The only part waits, so no line promises that the app opens it.
    expect(lineOf(t, t.parts[0] ?? null)).toBe("");
  });

  test("Claude asked for a newer base: the update only while the base has new commits, and one sentence about it", () => {
    const at = (newCommits: number) => {
      const bases = [{ taskRepo: 1, branch: "main", newCommits, conflicted: false, changed: false }];
      return show(ready({ ...YOURS, bases, needsBase: { reason: "It needs the new API." } }, { bases, grantHold: GRANT_BASE }));
    };
    expect([at(2).detail, at(2).primary?.label, at(2).more[0]?.label]).toEqual([
      GRANT_BASE,
      "Update from main",
      "Push and open the PR as is…",
    ]);
    const here = "Claude asked for a newer base, but the base has no new commits. Look at the change, then open the PR.";
    expect([at(0).detail, at(0).primary?.label]).toEqual([here, "Push and open the PR…"]);
    // Another reason keeps the note about the base.
    const other = ready({ ...YOURS, needsBase: { reason: "" } }, { grantHold: "Claude made a decision." });
    expect(show(other).detail).toBe("Claude asked for the newest main. The branch already has it. Claude made a decision.");
  });

  test("the points and the questions of the own review show under the sentence, problems first", () => {
    const html = (p: Partial<TaskPartDto>) => renderToStaticMarkup(<GrantPoints part={part(p)} onPoints={() => {}} />);
    const point = { id: 1, severity: "minor" as const, path: "src/a.ts", line: 3, text: "The body of the point." };
    const link = "Show the points of the own review";
    const both = html({ grantQuestions: ["Which limit?"], grantProblems: ["The lock can stay."], points: [point] });
    const order = ["Problem", "The lock can stay.", "Question", "Which limit?", link].map((x) => both.indexOf(x));
    expect(order.every((x, i) => x > (order[i - 1] ?? 0))).toBe(true);
    // The text of a listed point does not show two times.
    const same = html({ grantProblems: [point.text], points: [point] });
    expect([same.includes("The point at src/a.ts:3."), same.includes(point.text)]).toEqual([true, false]);
    // The list of the points holds no questions, and without points there is no list.
    expect(html({ grantQuestions: ["Which limit?"], points: [point] })).not.toContain(link);
    expect(html({ grantProblems: ["The lock can stay."] })).not.toContain(link);
    expect(html({ points: [point] })).toBe("");
  });

  test("the note of a stopped opening is in the hold and in the error of the main row, and it shows once", () => {
    const text = "You stopped or changed the task while the app opened its PRs. Look at the PRs, then open the rest.";
    const main = prRow({ taskRepo: 1, repo: "repo", state: "failed", error: text });
    expect(show(ready(YOURS, { grantHold: text }, [main])).detail).toBe(text);
    // One PR is open: only the other one goes again.
    const lib = prRow({ taskRepo: 2, repo: "lib", state: "pr_open", remotePr: 4, pushed: HEAD });
    const v = show(ready(waits({ ...WAIT, kind: "open-failed", n: 1 }), { grantHold: text }, [lib, main]));
    expect([v.primary?.label, v.detail]).toEqual(["Try again for PROJ/repo", text]);
  });

  test("after the one try, and with a branch on the server, the page does not say that the app opens the PR", () => {
    const failed = prRow({ taskRepo: 1, repo: "repo", state: "failed", error: "The branch is taken." });
    expect(show(ready(YOURS, {}, [failed])).detail).toBe("The app could not open this PR: The branch is taken.");
    for (const t of [
      ready({ steps: [step({ id: 9, kind: "push", part: 7 }), check()], ...YOURS }),
      ready(YOURS, { pushed: "b".repeat(40) }),
    ])
      expect([show(t).primary?.kind, rowStatus(t).needsYou]).toEqual(["open-pr", true]);
  });

  test("the list of the decisions says that the PR waits", () => {
    const html = (t: TaskDto) =>
      renderToStaticMarkup(
        <QueryClientProvider client={new QueryClient()}>
          <Assumptions t={t} runner={R} />
        </QueryClientProvider>,
      );
    const HOLD = "Claude decided something itself in this build.";
    expect(html(ready({ assumptions: [decision()] }, { grantHold: HOLD }))).toContain("The PR waits for your click.");
    expect(html(ready({ assumptions: [decision()] }))).toContain("Nothing waits for you.");
  });

  test("several repositories: a refused opening gives the button for all rows", () => {
    const main = prRow({ taskRepo: 1, repo: "repo" });
    const lib = prRow({ taskRepo: 2, repo: "lib" });
    expect(show(ready({}, {}, [lib, main])).status).toEndWith("The app opens its PRs by itself.");
    const failed: TaskPrDto = { ...main, state: "failed", error: "The app changed line endings after the checks." };
    const FAILED = waits({ ...WAIT, kind: "open-failed", n: 1 });
    const refused = show(ready(FAILED, {}, [lib, failed]));
    expect(refused.primary?.label).toBe("Push and open 2 PRs…");
    expect(refused.detail).toBe("The app could not open this PR: The app changed line endings after the checks.");
    // One PR opened: only the failed one goes again.
    const half = show(ready(FAILED, {}, [{ ...lib, state: "pr_open", remotePr: 4, pushed: HEAD }, failed]));
    expect(half.primary?.label).toBe("Try again for PROJ/repo");
  });

  test("the rows of a task with parts, the work on another part, and the spec PR", () => {
    const two = (o: Partial<TaskDto> = {}) =>
      ready({
        size: "large",
        settings: { autoOpen: true, planReview: "self" },
        parts: [part({ state: "self_reviewed" }), part({ id: 9, ord: 2, state: "implementing" })],
        ...o,
      });
    const row = (t: TaskDto) => subtaskRows(t, OPTS).map((r) => [r.text, r.actor, r.action?.kind ?? null])[0];
    expect(row(two())).toEqual(["Ready. The app opens its PR by itself.", "The app", null]);
    const busy = two({ working: true, steps: [step({ id: 9, kind: "implement", part: 9, state: "running" }), check()] });
    expect(row(busy)?.[0]).toBe("Ready. The app opens its PR by itself when the work on the other parts ends.");
    expect(shownView(busy, 7, OPTS).view.status).toEndWith("The app opens its PR by itself when the work on the other parts ends.");
    const held = two({
      ...YOURS,
      parts: [part({ state: "self_reviewed", grantHold: "Claude asked for a newer base." }), part({ id: 9, ord: 2 })],
    });
    expect(row(held)).toEqual(["Ready. Claude asked for a newer base.", "You", "open-pr"]);
    // The server refuses the push and the checks while the loop works.
    const late = "Ready. Claude asked for a newer base. You can do this when the work on the other parts ends.";
    expect(row({ ...held, working: true })?.[0]).toBe(late);
    const spec = ready({ size: "medium", settings: { autoOpen: true, planReview: "spec-pr" }, steps: [] }, { kind: "spec", ord: 0 });
    const v = show(spec);
    expect([v.status, v.primary]).toEqual(["The plan is ready for colleagues. The app opens the spec PR by itself.", null]);
    expect(v.more.map((a) => a.label)).toContain("Open the spec PR…");
  });

  test("AC-PRG80: while the task waits for the user, no row says that the app opens its PR now", () => {
    const text = "Needs you: Claude needs another repository: PROJ/lib.";
    const at = (o: object, settings: TaskDto["settings"] = { autoOpen: true, planReview: "self" }) =>
      subtaskRows(
        ready({
          size: "large",
          settings,
          parts: [part({ state: "self_reviewed" }), part({ id: 9, ord: 2, state: "implementing" })],
          blocked: { kind: "repo", step: null, text, ...o },
        }),
        OPTS,
      ).map((r) => [r.text, r.actor, r.action?.kind ?? null])[0];
    // The reason of the part itself, with and without the grant: the server refuses the click until the user decided.
    expect([at({ part: 7 }), at({ part: 7 }, { planReview: "self" })]).toEqual([
      [text, "You", null],
      [text, "You", null],
    ]);
    // The reason of another part.
    expect(at({ part: 9 })).toEqual(["Ready. The app opens its PR by itself when the task goes on.", "The app", null]);
    // These waits end without the user.
    for (const o of [{ kind: "slot" }, { kind: "usage", armed: true, part: 9 }])
      expect(at(o)?.[0]).toBe("Ready. The app opens its PR by itself.");
  });

  test("AC-PRG81: an app end during the create of the last PR: the page says that the PR is not confirmed", () => {
    const hold = "The opening stopped before the end. PR open: PROJ/lib. Branch pushed, PR not confirmed: PROJ/repo. Open the PR to go on.";
    const cut = prRow({ taskRepo: 1, repo: "repo", state: "failed", error: null, pushed: HEAD, head: HEAD });
    const lib = prRow({ taskRepo: 2, repo: "lib", state: "pr_open", remotePr: 4, pushed: HEAD });
    const FAILED = waits({ ...WAIT, kind: "open-failed", n: 1 });
    const status = "1 of 2 PRs are open. The app stopped before the server confirmed the PR for PROJ/repo.";
    const v = show(ready(FAILED, { grantHold: hold }, [lib, cut]));
    expect([v.status, v.detail, v.primary?.label]).toEqual([status, hold, "Try again for PROJ/repo"]);
    const off = show(ready({ ...FAILED, settings: {} }, {}, [lib, cut]));
    expect([off.status, off.detail]).toEqual([status, null]);
    expect(prRowLook(cut, [], null).text).toBe("PR not confirmed");
    expect(prRowLook({ ...cut, pushed: null }, [], null).text).toBe("Push not confirmed");
  });

  test("with several parts, the line names no part that waits for the click as one that the app opens", () => {
    const parts = [1, 2, 3].map((ord) => part({ id: 6 + ord, ord, state: ord === 3 ? "planned" : "self_reviewed" }));
    const at = (...held: number[]) =>
      ready({
        size: "large",
        settings: { autoOpen: true, planReview: "self" },
        parts,
        prs: [],
        ...waits(...held.map((x) => ({ ...WAIT, part: x }))),
      });
    const line = (t: TaskDto, i = 0) => lineOf(t, t.parts[i] ?? null);
    const rest = "The app opens the first PR of each other part by itself when the part is ready.";
    expect(line(at())).toBe("The app opens the first PR of each part by itself when the part is ready.");
    expect(line(at(7))).toBe(rest);
    expect(line(at(7), 2)).toBe(`ABC-12 (1 of 3) waits for your click. ${rest}`);
    expect(line(at(7, 8), 2)).toBe(`ABC-12 (1 of 3) and ABC-12 (2 of 3) wait for your click. ${rest}`);
    // Every part that is left waits.
    expect(line(at(7, 8, 9))).toBe("");
  });

  test("a new file that is not in the commit: its folder with a copy button", () => {
    const html = renderToStaticMarkup(<GrantFolder path="C:/data/part-1/repo" />);
    expect(html).toContain("C:/data/part-1/repo</code>");
    expect(html).toContain('aria-label="Copy the folder path"');
  });

  test("a second failed own review: the whole reason and Continue", () => {
    const text =
      "Needs you: the own review of part 1 failed again at the same commit. The review failed. Continue goes on without a complete own review of PROJ/repo.";
    const blocked = { kind: "error" as const, cause: "run" as const, step: 8, part: 7, text };
    for (const o of [{}, { size: "large" as const, settings: { autoOpen: true, planReview: "self" as const } }]) {
      const v = show(ready({ blocked, ...waits(), ...o }, { state: "implementing" }));
      expect([v.status, v.primary?.label]).toEqual([text, "Continue"]);
    }
  });

  test("the line with the stop shows while a part is left that the app can open", () => {
    const grantLine = (t: TaskDto) => lineOf(t, t.parts[0] ?? null);
    const text = "The app opens the PR by itself when your change is ready.";
    expect(grantLine(ready(waits(), { state: "implementing" }))).toBe(text);
    expect(grantLine(ready({ working: true, ...waits() }))).toBe(text);
    // Two repositories can change, so the line does not promise one PR.
    const repo = (id: number, role: "main" | "submodule") => ({
      ...{ id, role, project: "PROJ", repo: `r${id}`, path: null, depth: 0, access: "edit" as const, reason: null },
      ...{ baseBranch: "main", proposal: null, proposalReason: null },
    });
    const repos = [repo(1, "main"), repo(2, "submodule")];
    const each = "The app opens the PR of each changed repository by itself when your change is ready.";
    expect(grantLine(ready({ repos, ...waits() }, { state: "implementing" }))).toBe(each);
    // The status says it now, so only the button shows.
    expect(grantLine(ready())).toBe("");
    expect(grantLine(ready({ settings: {} }))).toBeNull();
    expect(grantLine(ready({ state: "ready" }, { state: "pr_open", remotePr: 4, pushed: HEAD }))).toBeNull();
    // The build waits for the user, so the line does not promise a PR (pr-grant.md guard G1).
    const why = (kind: NonNullable<TaskDto["blocked"]>["kind"], o = {}) =>
      grantLine(ready({ blocked: { kind, step: null, text: "Needs you.", ...o }, ...waits() }, { state: "implementing" }));
    for (const kind of BLOCKED_KINDS) expect([kind, why(kind)]).toEqual([kind, kind === "slot" ? text : ""]);
    // An armed usage limit ends without a click.
    expect(why("usage", { armed: true })).toBe(text);
    expect(grantLine(ready({ state: "stopped", stoppedFrom: "implementing", ...waits() }, { state: "implementing" }))).toBe("");
    const hold = { kind: "held" as const, step: null, text: "On hold." };
    expect(grantLine(ready(waits(), { state: "implementing", blocked: hold }))).toBe("");
    // After Continue, the app holds the commit without a complete own review.
    const late = prRow({ taskRepo: 1, repo: "repo", noReview: true });
    expect(grantLine(ready({ working: true, ...waits() }, {}, [late]))).toBe("");
    // The one try of the only part is used.
    expect(grantLine(ready({ steps: [step({ id: 9, kind: "push", part: 7, state: "failed" })] }))).toBeNull();
  });
});

const page = (t: TaskDto, screen: "plan" | "pr" = "plan") =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <Content
        t={t}
        runner={R}
        screen={screen}
        running={false}
        busy={false}
        limitOpen={false}
        limit=""
        onLimit={() => {}}
        onSend={() => {}}
        onBase={async () => {}}
        onRun={() => {}}
        onPr={() => {}}
        part={screen === "pr" ? (t.parts[0] ?? null) : null}
        tracker="Tracker"
        onMove={() => {}}
        onHold={() => {}}
        problem={null}
        onProblem={() => {}}
        onRunLog={() => {}}
      />
    </QueryClientProvider>,
  ).replaceAll("<!-- -->", "");

// The PR dialogs show the same sentence (tests/e2e/task-grant.e2e.ts).
describe("no complete own review", () => {
  test("the PR of the repository says it, also without the grant", () => {
    const main = prRow({ taskRepo: 1, repo: "repo", state: "pr_open", remotePr: 5, noReview: true });
    const lib = prRow({ taskRepo: 2, repo: "lib", state: "pr_open", remotePr: 4 });
    const p = { state: "pr_open" as const, remotePr: 5 };
    const count = (prs: TaskPrDto[]) => page(ready({ state: "ready", settings: {} }, p, prs), "pr").split(NO_REVIEW).length - 1;
    expect([count([main]), count([{ ...main, noReview: undefined }]), count([lib, main])]).toEqual([1, 0, 1]);
    expect(noReviewText([lib, main])).toBe(" No complete own review of PROJ/repo ran at this commit.");
    expect(noReviewText([lib])).toBe("");
  });
});

// The whole Task view of a task whose main PR #5 is open.
function whole(prs: TaskPrDto[], steps: TaskStepDto[] = [check()]) {
  const meta = {
    runner: { short: R },
    forge: { name: "Forge" },
    context: [],
    profiles: [{ id: "general", name: "General", kind: "review" }],
  } as unknown as MetaDto;
  const client = new QueryClient();
  const t = ready({ state: "ready", settings: {}, steps }, { state: "pr_open", remotePr: 5 }, prs);
  client.setQueryData(["task", t.id], t);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TaskView id={t.id} meta={meta} at={null} onPr={() => {}} onSection={() => {}} />
    </QueryClientProvider>,
  ).replaceAll("<!-- -->", "");
}

// spec.md AC-PRG69. tests/tasks/grant-remote.test.ts covers when the server sends the line.
test("a PR at another commit than the pushed one: one line under the status, for one and for several repositories", () => {
  const line = "PR #5 of PROJ/repo is not at the commit that the app pushed. Look at its commits before you merge it.";
  const main = prRow({ taskRepo: 1, repo: "repo", state: "pr_open", remotePr: 5, otherHead: line });
  const lib = prRow({ taskRepo: 2, repo: "lib", state: "pr_open", remotePr: 4 });
  const detail = stepDetail.parse({
    notes: ["Opened PR #5 into main.", "Bitbucket did not add these reviewers: x.", line],
    otherHead: line,
  });
  const steps = [step({ id: 9, kind: "pr", state: "ok", part: 7, detail })];
  const html = (prs: TaskPrDto[]) => whole(prs, steps);
  // The Log tab holds the note too, so the count is that of the page above it.
  const above = (h: string) => h.slice(0, h.indexOf('role="tablist"'));
  for (const prs of [[main], [lib, main]]) expect(above(html(prs)).split(line)).toHaveLength(2);
  expect(html([main])).toContain("did not add these reviewers");
  expect(above(html([{ ...main, otherHead: undefined }]))).not.toContain(line);
  // AC-PRG84: a click that sent commits again.
  const sent = "The branch feature/x of PROJ/lib was at the older commit 0123456789ab on the server.";
  const both = above(html([{ ...lib, movedBack: sent }, main]));
  expect([both.split(line).length, both.split(sent).length]).toEqual([2, 2]);
});

// tests/tasks/grant-texts.test.ts covers when the server sends appOpened.
test("AC-PRG122: the app opened the PRs by itself: one line under the status with a link to each PR", () => {
  const main = prRow({ taskRepo: 1, repo: "repo", state: "pr_open", remotePr: 5, appOpened: true });
  const lib = prRow({ taskRepo: 2, repo: "lib", state: "pr_open", remotePr: 4, appOpened: true });
  const line = (prs: TaskPrDto[]) => /<p data-app-opened[^>]*>(.*?)<\/p>/.exec(whole(prs))?.[1] ?? null;
  const words = (prs: TaskPrDto[]) => line(prs)?.replace(/<[^>]+>/g, "") ?? null;
  expect([words([main]), words([lib, main]), words([{ ...lib, appOpened: undefined }, main])]).toEqual([
    "The app opened this PR. Read its text: PROJ/repo #5.",
    "The app opened these PRs. Read their texts: PROJ/lib #4, PROJ/repo #5.",
    "The app opened this PR. Read its text: PROJ/repo #5.",
  ]);
  // The status does not say that nothing is to do while a text waits for the user.
  const idle = (prs: TaskPrDto[]) => whole(prs).includes("Nothing to do.");
  expect([idle([main]), idle([{ ...main, appOpened: undefined }])]).toEqual([false, true]);
  expect(line([lib, main])?.match(/href="[^"]+"/g)).toHaveLength(2);
  expect(words([lib, main].map((r) => ({ ...r, appOpened: undefined })))).toBeNull();
});

describe("the tick of the plan page", () => {
  const draft = (on: boolean, o: { id?: number; run?: number; reviewers?: { project: string; repo: string; logins: string[] }[] } = {}) =>
    task({
      id: o.id ?? 901,
      state: "spec_draft",
      steps: [step({ id: o.run ?? 5, kind: "spec" })],
      plan: { ...PLAN, grant: { on, reviewers: o.reviewers ?? [] } },
    });
  afterEach(() => dropPlanForm(901));
  test("it is off the first time, starts with the last choice, and names the risk and the reviewers", () => {
    const box = (h: string) => /<input id="plan-grant"[^>]*>/.exec(h)?.[0] ?? "none";
    const reviewers = [
      { project: "PROJ", repo: "app", logins: ["anna", "bob"] },
      { project: "PROJ", repo: "lib", logins: [] },
    ];
    const h = page(draft(false, { reviewers }));
    expect(box(h)).not.toContain("checked");
    expect(box(page(draft(true)))).toContain("checked");
    for (const text of [
      "Open the PRs when they are ready",
      "A PR can go out with a text that you did not read.",
      "Reviewers in PROJ/app: anna, bob. No reviewers in PROJ/lib.",
      "Sometimes a PR still waits for your click. The task then says why.",
    ])
      expect(h).toContain(text);
  });

  test("AC-PRG125: with a spec PR, the tick says that it has no checks and no own review", () => {
    const t = { ...draft(true), size: "medium" as const };
    const text = "The spec PR opens first, without checks and without an own review.";
    keepPlanForm(t, { ...loadPlanForm(t), review: "spec-pr" });
    expect(page(t)).toContain(text);
    // A small task has no spec PR.
    expect(page({ ...t, size: "small" })).not.toContain(text);
    keepPlanForm(t, { ...loadPlanForm(t), review: "self" });
    expect(page(t)).not.toContain(text);
  });

  test("AC-PRG65: without a grant from the server, the page has no tick and sends none", () => {
    const off = { ...draft(true), plan: PLAN };
    expect(PLAN.grant).toBeNull();
    expect(page(off)).toContain('aria-label="Plan approval"');
    for (const x of ["plan-grant", "Open the PRs when they are ready"]) expect(page(off)).not.toContain(x);
    keepPlanForm(off, { ...loadPlanForm(off), autoOpen: true });
    expect(page(off)).not.toContain("plan-grant");
    dropPlanForm(901);
    expect(loadPlanForm(off).autoOpen).toBe(false);
  });

  test("a new plan never ticks it again after the user cleared it, and never keeps a tick of an older plan", () => {
    const set = (t: TaskDto, autoOpen: boolean) => keepPlanForm(t, { ...loadPlanForm(t), autoOpen });
    set(draft(true), false);
    expect(loadPlanForm(draft(true)).autoOpen).toBe(false);
    expect(loadPlanForm(draft(true, { run: 6 })).autoOpen).toBe(false);
    set(draft(false), true);
    expect(loadPlanForm(draft(false)).autoOpen).toBe(true);
    expect(loadPlanForm(draft(false, { run: 6 })).autoOpen).toBe(false);
  });
});

describe("Stop opening PRs by itself", () => {
  const real = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = real;
  });
  test("a stale version goes again with the new one", async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push(`${init?.method ?? "GET"} ${new URL(String(url), "http://x").pathname} ${body?.version ?? ""}`.trim());
      if (init?.method !== "DELETE") return Response.json(ready({ version: 4 }));
      return body.version === 3 ? Response.json({ error: "The task changed." }, { status: 409 }) : Response.json(ready({ version: 5 }));
    }) as typeof fetch;
    expect((await send(ready(), { kind: "end-grant" })).version).toBe(5);
    expect(calls).toEqual(["DELETE /api/tasks/1/auto-open 3", "GET /api/tasks/1", "DELETE /api/tasks/1/auto-open 4"]);
  });
});
