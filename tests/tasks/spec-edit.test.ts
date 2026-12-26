// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec-pr-path.md section 4.5 and section 5, SP-2 (AC-SP11, AC-SP12): a plan edit of the spec part. A message or the
// PR comments of the spec PR run Claude on the plan files only. The plan check refuses other paths and a change of the parts, one commit
// follows, and docs_json takes the committed texts. Temp bare remotes, the fake Bitbucket, and the fake CLI. Each push runs only on a route
// call, which stands for the user's click.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { currentDrafts } from "../../src/server/review/drafts";
import { onlyText } from "../../src/server/tasks/implement";
import { PLAN_MERGED_GO, PLAN_MOVED_GO, PLAN_PARTS, planMergedText, planMovedText, specEmpty } from "../../src/server/tasks/loop";
import { renderDocs, toPlan } from "../../src/server/tasks/plan";
import { partDir } from "../../src/server/tasks/worktree";
import type { TaskDto } from "../../src/shared/dto";
import type { ReplyPayload } from "../../src/shared/review";
import { staleText, stepDetail } from "../../src/shared/task";
import { forgeMerge, key, type Reply } from "../support/fake-bitbucket";
import { readRecords } from "../support/fake-claude";
import { endTest, KEY, LEVEL_FILES, NAMES, PLAN, partOf, planned, SLOW, SPEC, SPEC_BRANCH, spySpawn, TITLE } from "./spec-fixture";
import { remoteCommit } from "./update-fixture";

for (const m of ["tasks/tasks", "tasks/loop", "tasks/implement", "tasks/pr"])
  console.log(`spec-edit.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

afterEach(endTest);

const DIR = `specs/${KEY}/`;
const TASKS = `${DIR}tasks.md`;
const BRIEF = `${DIR}brief.md`;
// The plan files as the approval stores them. The render does not read the base.
const plan = toPlan(SPEC, "0".repeat(40), [false, false, false], []);
const LARGE = renderDocs(KEY, TITLE, "large", plan);
const MEDIUM = renderDocs(KEY, TITLE, "medium", plan);
const file = (path: string, text: string) => ({ path: `repo/${path}`, text });
const precise = (text: string) => text.replace("Goal: The one works.", "Goal: The one works within 10 ms.");
const PART_FOUR = `
## Part 4: Part four (kind: part)

Goal: The four works.

Acceptance:
- [ ] A4.1 The four works.

Tests:
- tests/four.test.ts: proves A4.1

### [ ] T4.1 Write four
Files: src/four.ts
Run: tests/four.test.ts
Done when: The test passes.
`;
const MESSAGE = "Make the goal of part 1 precise.";

type Planned = Awaited<ReturnType<typeof planned>>;
type Call = { argv?: string[]; stdin?: string };
const docsNow = (s: Planned) =>
  JSON.parse((s.db.query("SELECT docs_json FROM task WHERE id = $id").get({ id: s.task }) as { docs_json: string }).docs_json) as Record<
    string,
    unknown
  > & { version: number; parsed: { parts: { n: number; title: string; goal: string }[] } };
const runs = (s: Planned, mode: string) =>
  readRecords<Call>(join(s.root, "calls.jsonl")).filter((c) => c.argv?.includes("-p") && c.stdin?.includes(`- Mode: ${mode}\n`));
const tools = (c: Call) => (c.argv?.[c.argv.indexOf("--tools") + 1] ?? "").split(",");
const specRepo = (s: Planned, path: string) => join(partDir(join(s.root, "data"), s.db, s.task, 0), "repo", ...path.split("/"));
const blockedOf = (s: Planned) =>
  JSON.parse(
    (s.db.query("SELECT blocked_json FROM task WHERE id = $id").get({ id: s.task }) as { blocked_json: string | null }).blocked_json ??
      "null",
  ) as {
    kind: string;
    cause?: string;
    step: number | null;
    part?: number;
    text: string;
  } | null;
const detailOf = (s: Planned, id: number) =>
  stepDetail.parse(
    JSON.parse((s.db.query("SELECT detail_json FROM task_step WHERE id = $id").get({ id }) as { detail_json: string }).detail_json),
  );
const commitRows = (s: Planned, part: number) =>
  s.db.query("SELECT id, item FROM task_step WHERE part = $part AND kind = 'commit' AND state = 'ok' ORDER BY id").all({ part }) as {
    id: number;
    item: string;
  }[];

// The implement result of a comment run that fixed thread 101.
const FIXED_101 = {
  summary: "Done.",
  done: true,
  tests: [],
  question: null,
  specChange: "",
  notes: [],
  coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
  points: [{ id: 101, verdict: "fixed", reason: "Named the date.", why: null, cite: "" }],
};

// Opens the spec PR, then stores thread 101 of a colleague and the reply run that sorted it as valid.
async function openWithThread(s: Planned, spec: number) {
  const opened = await s.post(`/parts/${spec}/pr`, { reviewers: [] });
  expect(opened.status).toBe(200);
  const pr = partOf(opened.body, 0).pr as number;
  const pushed = partOf(opened.body, 0).pushed as string;
  s.db
    .query(
      `INSERT INTO comment (pr, comment_id, version, parent_id, root_id, author_slug, author_name, text, thread_resolved, created_at,
        updated_at) VALUES ($pr, 101, 0, NULL, 101, 'alex', 'Alex', 'Please name the date too.', 0, 1, 1)`,
    )
    .run({ pr });
  const run = (
    s.db
      .query(
        `INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, finished_at)
        VALUES ($pr, 'reply', 'general', '', 'k', $s, $t, 'completed', 1, 1) RETURNING id`,
      )
      .get({ pr, s: pushed, t: s.base }) as { id: number }
  ).id;
  const payload: ReplyPayload = {
    thread: 101,
    action: "reply",
    body: "Agreed.",
    reason: "r",
    evidenceStatus: "code",
    judgement: "valid",
    group: 1,
    replyTo: 101,
    origin: "reply",
  };
  s.db
    .query("INSERT INTO review_item (run, kind, payload_json, body, status, thread) VALUES ($run, 'reply', $p, 'Agreed.', 'new', 101)")
    .run({ run, p: JSON.stringify(payload) });
  return { pr, pushed };
}

// A plan approved for a spec PR: the spec part holds the plan commit and waits for its PR.
async function specBuilt(o: Parameters<typeof planned>[0]) {
  const s = await planned(o);
  expect((await s.approve({ size: o.size, review: "spec-pr" })).status).toBe(200);
  const built = await s.settle();
  const spec = partOf(built, 0);
  expect([spec.state, spec.head === null]).toEqual(["self_reviewed", false]);
  return { s, spec };
}

describe("a plan edit of the spec part (spec-pr-path.md section 4.5)", () => {
  test(
    "AC-SP11: a message changes tasks.md, one commit follows, docs_json takes its text, and the run has no Bash, no command, and no review",
    async () => {
      const { s, spec } = await specBuilt({
        size: "large",
        seq: {
          "implement:instruct": [
            { writes: [file(TASKS, precise(LARGE.tasks as string))], ticks: { path: `repo/${TASKS}`, ids: ["T1.1"] } },
          ],
        },
      });
      s.db.run("UPDATE repo_task_settings SET shell_mode = 'any'");
      const before = docsNow(s);
      expect(before.tasks).toBe(LARGE.tasks);
      const [claude, commands] = [s.claudeRuns(), s.commandRuns()];
      expect((await s.post("/instructions", { part: spec.id, text: MESSAGE })).status).toBe(202);
      const after = await s.settle();
      const head = partOf(after, 0).head as string;
      expect([partOf(after, 0).state, after.blocked]).toEqual(["self_reviewed", null]);
      expect(await s.subjects(spec.head as string, head)).toEqual([`${PLAN}: ${MESSAGE}`]);
      expect(await s.changed(spec.head as string, head)).toEqual([TASKS]);
      const docs = docsNow(s);
      expect(docs.tasks).toBe(await s.cacheGit(["show", `${head}:${TASKS}`]).then((t) => `${t}\n`));
      expect([docs.version, docs.parsed.parts[0]?.goal]).toEqual([before.version + 1, "The one works within 10 ms."]);
      expect([docs.design, docs.spec]).toEqual([before.design, before.spec]);
      // docs_json takes a tick of the plan edit with the text. A code part may then skip that task (not checked).
      expect(docs.tasks).toContain("### [x] T1.1 ");
      // One Claude run: no setup, no check command, no review run, and no Bash with the shell mode "any".
      expect([s.claudeRuns() - claude, s.commandRuns() - commands]).toEqual([1, 0]);
      const run = runs(s, "instruct")[0] as Call;
      expect(tools(run)).not.toContain("Bash");
      expect(run.stdin).toContain(
        `This part is the spec PR of the task. Change only the plan files in ./repo/${DIR}. Keep each part with its number and title, and keep the Outside Claude list.`,
      );
      expect(run.stdin).not.toContain("When the request conflicts with the plan");
      expect(after.steps.filter((x) => x.part === spec.id && (x.kind === "review" || x.kind === "check"))).toEqual([]);
      expect(s.w.writes).toEqual([]);
    },
    SLOW,
  );

  test(
    "AC-SP12: a change outside the plan folder fails, the patch keeps it, the file goes, and nothing commits",
    async () => {
      const x = file("src/x.ts", "export const x = 1;\n");
      const seq = { "implement:instruct": [{ writes: [x, file(TASKS, precise(LARGE.tasks as string))] }, { writes: [x] }] };
      const { s, spec } = await specBuilt({ size: "large", seq });
      const before = docsNow(s);
      expect((await s.post("/instructions", { part: spec.id, text: MESSAGE })).status).toBe(202);
      const after = await s.settle();
      expect(partOf(after, 0).head).toBe(spec.head);
      const b = blockedOf(s);
      expect([b?.kind, b?.cause]).toEqual(["denied_path", "path"]);
      expect(b?.text).toBe(`Needs you: Claude changed src/x.ts. ${onlyText(DIR)} The app undid the run and saved a patch.`);
      // The plan edit in the same run goes back too: the spec part has no check phase for kept work.
      expect(existsSync(specRepo(s, "src/x.ts"))).toBe(false);
      expect(readFileSync(specRepo(s, TASKS), "utf8").replaceAll("\r\n", "\n")).toBe(LARGE.tasks as string);
      const d = detailOf(s, b?.step as number);
      expect([d.deniedPaths, d.patch?.endsWith(".patch")]).toEqual([["src/x.ts"], true]);
      expect(d.notes).toContain("A plan edit goes back as a whole, so the app reset the step to the last commit.");
      expect(docsNow(s)).toEqual(before);

      // A run that changed only the path outside the plan folder undoes that path, and its patch holds it.
      expect((await s.post("/instructions", { part: spec.id, text: MESSAGE })).status).toBe(202);
      await s.settle();
      const b2 = blockedOf(s);
      expect(b2?.text).toBe(`Needs you: Claude changed src/x.ts. ${onlyText(DIR)} The app undid that file and saved a patch.`);
      expect(existsSync(specRepo(s, "src/x.ts"))).toBe(false);
      const d2 = detailOf(s, b2?.step as number);
      expect([d2.deniedPaths, d2.patch]).toEqual([["src/x.ts"], null]);
      expect(d2.notes).toContain(`${b2?.step}.patch holds the undone paths.`);
      expect(docsNow(s)).toEqual(before);
      expect(commitRows(s, spec.id).map((r) => r.item)).toEqual(["plan"]);
    },
    SLOW,
  );

  test(
    "AC-SP12: a change of the Outside Claude list, a plan file that does not parse, and a deleted plan file each fail before the commit",
    async () => {
      const outside = `${LARGE.tasks}\n## Outside Claude\n\n- E1 [app] Move the issue (jira_move)\n`;
      const seq = {
        "implement:instruct": [
          { writes: [file(TASKS, outside)] },
          { writes: [file(TASKS, `Not a plan.\n${LARGE.tasks}`)] },
          { writes: [{ path: `repo/${DIR}design.md`, remove: true as const }] },
        ],
      };
      const { s, spec } = await specBuilt({ size: "large", seq });
      const before = docsNow(s);
      const texts = [
        PLAN_PARTS,
        'Needs you: the plan edit breaks the plan. Fix line 1 of tasks.md: the file must start with "# Tasks: <key> <title>".',
        "Needs you: the plan edit deletes design.md. A spec PR keeps every plan file.",
      ];
      for (const text of texts) {
        expect((await s.post("/instructions", { part: spec.id, text: MESSAGE })).status).toBe(202);
        const after = await s.settle();
        const b = blockedOf(s);
        expect([b?.kind, b?.cause, b?.text]).toEqual(["denied_path", "commit", text]);
        expect(partOf(after, 0).head).toBe(spec.head);
        expect(docsNow(s)).toEqual(before);
      }
      expect(readFileSync(specRepo(s, TASKS), "utf8").replaceAll("\r\n", "\n")).toBe(LARGE.tasks as string);
      expect(existsSync(specRepo(s, `${DIR}design.md`))).toBe(true);
      expect(runs(s, "instruct")).toHaveLength(3);
    },
    SLOW,
  );

  test(
    "AC-SP12: a plan edit that adds a part fails before the commit; a new message then commits its edit",
    async () => {
      const seq = {
        "implement:instruct": [
          { writes: [file(TASKS, `${LARGE.tasks}${PART_FOUR}`)] },
          { writes: [file(TASKS, precise(LARGE.tasks as string))] },
        ],
      };
      const { s, spec } = await specBuilt({ size: "large", seq });
      const before = docsNow(s);
      expect((await s.post("/instructions", { part: spec.id, text: "Add a part for the four." })).status).toBe(202);
      const after = await s.settle();
      const b = blockedOf(s);
      expect([b?.kind, b?.cause, b?.text]).toEqual(["denied_path", "commit", PLAN_PARTS]);
      expect(partOf(after, 0).head).toBe(spec.head);
      expect(readFileSync(specRepo(s, TASKS), "utf8").replaceAll("\r\n", "\n")).toBe(LARGE.tasks as string);
      const patch = detailOf(s, b?.step as number).patch;
      expect(typeof patch === "string" && patch.endsWith(".patch")).toBe(true);
      expect(docsNow(s)).toEqual(before);
      expect(after.parts.map((p) => p.ord)).toEqual([0, 1, 2, 3]);

      // The box stays open: a corrected message commits.
      expect((await s.post("/instructions", { part: spec.id, text: MESSAGE })).status).toBe(202);
      const fixed = await s.settle();
      expect(fixed.blocked).toBeNull();
      expect(await s.subjects(spec.head as string, partOf(fixed, 0).head as string)).toEqual([`${PLAN}: ${MESSAGE}`]);
      expect(docsNow(s).parsed.parts.map((p) => [p.n, p.title])).toEqual(NAMES.map((n, i) => [i + 1, `Part ${n}`]));
    },
    SLOW,
  );

  test(
    "AC-SP11: the PR comments of the spec PR change brief.md; the commit is the plan's, and a fixed thread gets its Fixed-in draft",
    async () => {
      const edit = (MEDIUM.brief as string).replace("Echo: change the title line.", "Echo: change the title line and the date.");
      const { s, spec } = await specBuilt({
        size: "medium",
        seq: { "implement:comments": [{ writes: [file(BRIEF, edit)], implement: FIXED_101 }] },
      });
      const { pr, pushed } = await openWithThread(s, spec.id);
      expect((await s.post(`/parts/${spec.id}/comments`, { prs: [{ pr, threads: [101] }] })).status).toBe(202);
      const after = await s.settle();
      const head = partOf(after, 0).head as string;
      expect(after.blocked).toBeNull();
      expect(await s.subjects(pushed, head)).toEqual([`${PLAN}: Address the PR comments`]);
      expect(await s.changed(pushed, head)).toEqual(LEVEL_FILES.medium);
      expect(docsNow(s).brief).toBe(edit);
      expect(currentDrafts(s.db, pr).get(101)?.body).toContain(`Fixed in ${head.slice(0, 7)}: Named the date.`);
      const call = runs(s, "comments")[0] as Call;
      expect(call.stdin).toContain(`Change only the plan files in ./repo/${DIR}`);
      expect(call.stdin).not.toContain("When a comment shows that the plan is wrong");
      expect(s.w.writes).toHaveLength(1);
    },
    SLOW,
  );

  test(
    "AC-B392: a refused comment edit gives its fixed thread no Fixed-in draft, also after a later commit",
    async () => {
      const renamed = (MEDIUM.brief as string).replace("## Part 1: Part one (kind: part)", "## Part 1: Part uno (kind: part)");
      const edit = (MEDIUM.brief as string).replace("Echo: change the title line.", "Echo: change the title line and the date.");
      const { s, spec } = await specBuilt({
        size: "medium",
        seq: {
          "implement:comments": [{ writes: [file(BRIEF, renamed)], implement: FIXED_101 }],
          "implement:instruct": [{ writes: [file(BRIEF, edit)] }],
        },
      });
      const { pr, pushed } = await openWithThread(s, spec.id);
      expect((await s.post(`/parts/${spec.id}/comments`, { prs: [{ pr, threads: [101] }] })).status).toBe(202);
      await s.settle();
      expect(blockedOf(s)?.text).toBe(PLAN_PARTS);
      expect((await s.post("/instructions", { part: spec.id, text: MESSAGE })).status).toBe(202);
      const after = await s.settle();
      expect(after.blocked).toBeNull();
      expect(await s.subjects(pushed, partOf(after, 0).head as string)).toEqual([`${PLAN}: ${MESSAGE}`]);
      expect(currentDrafts(s.db, pr).get(101)?.body ?? "").not.toContain("Fixed in");
    },
    SLOW,
  );

  test(
    "section 8 item 7: after a colleague pushes to the spec branch, docs_json follows the app's commit only, and the push fails on the lease",
    async () => {
      const { s, spec } = await specBuilt({
        size: "large",
        seq: { "implement:instruct": [{ writes: [file(TASKS, precise(LARGE.tasks as string))] }] },
      });
      const opened = await s.post(`/parts/${spec.id}/pr`, { reviewers: [] });
      expect(opened.status).toBe(200);
      const theirs = (LARGE.tasks as string).replace("Goal: The two works.", "Goal: The two works for all.");
      await remoteCommit(s.r, SPEC_BRANCH, { [TASKS]: theirs }, "Colleague edit");
      expect((await s.post("/instructions", { part: spec.id, text: MESSAGE })).status).toBe(202);
      const after = await s.settle();
      const head = partOf(after, 0).head as string;
      expect(head).not.toBe(partOf(opened.body, 0).pushed);
      const docs = docsNow(s);
      expect(docs.tasks).toBe(`${await s.cacheGit(["show", `${head}:${TASKS}`])}\n`);
      expect(docs.tasks).not.toContain("for all");
      // The base check at the end of the send can know the first commit. No check knows the second one before the push.
      const remoteHead = await remoteCommit(s.r, SPEC_BRANCH, { "notes.md": "x\n" }, "Second edit");
      const spawned = spySpawn();
      const push = await s.post(`/parts/${spec.id}/push`);
      expect([push.status, push.body.error]).toEqual([409, staleText(SPEC_BRANCH)]);
      // AC-PRG114: the refusal starts the base check, so the offer comes with no other request.
      let offer: TaskDto["bases"][number]["theirs"];
      for (const end = Date.now() + 15_000; offer?.count !== 2 && Date.now() < end; await Bun.sleep(50))
        offer = partOf(await s.settle(), 0).bases[0]?.theirs;
      expect([offer?.count, offer?.newest.map((c) => c.title)]).toEqual([2, ["Second edit", "Colleague edit"]]);
      expect(await s.remote(["rev-parse", `refs/heads/${SPEC_BRANCH}`])).toBe(remoteHead);
      for (const a of spawned.filter((x) => x.includes("push"))) {
        expect(a.filter((x) => x === "--force" || x === "-f" || x === "--mirror")).toEqual([]);
        expect((a.at(-1) as string).startsWith("+")).toBe(false);
      }
    },
    SLOW,
  );

  test(
    "get-commits.md: a plan edit of a colleague on the spec branch goes to docs_json with no checks and no review; changed parts wait, and a push needs no merge",
    async () => {
      const { s, spec } = await specBuilt({ size: "large" });
      const opened = await s.post(`/parts/${spec.id}/pr`, { reviewers: [] });
      expect(opened.status).toBe(200);
      const theirs = (LARGE.tasks as string).replace("Goal: The two works.", "Goal: The two works for all.");
      const head = await remoteCommit(s.r, SPEC_BRANCH, { [TASKS]: theirs }, "Colleague edit");
      const steps = (t: Parameters<typeof partOf>[0]) =>
        t.steps.filter((x) => x.part === spec.id && (x.kind === "check" || x.kind === "review")).length;
      const before = steps(opened.body);
      expect((await s.post(`/parts/${spec.id}/their-commits`)).status).toBe(202);
      const after = await s.settle();
      expect([partOf(after, 0).head, partOf(after, 0).pushed, after.blocked, steps(after)]).toEqual([head, head, null, before]);
      expect(docsNow(s).tasks).toBe(theirs);
      await remoteCommit(s.r, SPEC_BRANCH, { [TASKS]: `${theirs}${PART_FOUR}` }, "Add part four");
      expect((await s.post(`/parts/${spec.id}/their-commits`)).status).toBe(202);
      await s.settle();
      expect(docsNow(s).tasks).toBe(theirs);
      expect(blockedOf(s)).toMatchObject({ kind: "error", cause: "plan_parts", text: planMovedText(SPEC_BRANCH, KEY) });
    },
    SLOW,
  );

  test(
    "section 4.5: a pushed plan edit shows Update from the spec branch on the started code part 1",
    async () => {
      // A plan edit that only ticks a task.
      const { s, spec } = await specBuilt({
        size: "large",
        seq: { "implement:instruct": [{ ticks: { path: `repo/${TASKS}`, ids: ["T1.1"] } }] },
      });
      const opened = await s.post(`/parts/${spec.id}/pr`, { reviewers: [] });
      const one = partOf(opened.body, 1);
      expect((await s.post(`/parts/${one.id}/start`, { override: true })).status).toBe(202);
      expect(partOf(await s.settle(), 1).state).toBe("self_reviewed");
      expect((await s.post("/instructions", { part: spec.id, text: MESSAGE })).status).toBe(202);
      const head = partOf(await s.settle(), 0).head as string;
      expect(await s.subjects(spec.head as string, head)).toEqual([`${PLAN}: ${MESSAGE}`]);
      // A tick of a plan edit is no done task of the spec part.
      expect(await s.cacheGit(["log", "-1", "--format=%B", head])).not.toContain("Tasks done");
      expect((await s.post(`/parts/${spec.id}/push`)).status).toBe(202);
      const checked = await s.json<{ parts: { ord: number; bases: { branch: string; newCommits: number }[] }[] }>(
        `/api/tasks/${s.task}/base-check`,
        {},
      );
      expect(checked.status).toBe(200);
      const bases = checked.body.parts.find((p) => p.ord === 1)?.bases ?? [];
      expect(bases.map((b) => [b.branch, b.newCommits])).toEqual([[SPEC_BRANCH, 1]]);
    },
    SLOW,
  );

  test(
    "section 4.2: an implementing spec part after a plan edit gets no test note",
    async () => {
      const { s, spec } = await specBuilt({
        size: "large",
        seq: { "implement:instruct": [{ writes: [file(TASKS, precise(LARGE.tasks as string))] }] },
      });
      // The rows stand for a spec part that waits in implementing with a reason that keeps the Tell Claude box open. runPart then builds
      // it on after the plan edit, and testNote runs.
      s.db.query("UPDATE task_part SET state = 'implementing' WHERE id = $id").run({ id: spec.id });
      const b = { kind: "denied_path", cause: "commit", step: null, part: spec.id, text: PLAN_PARTS };
      s.db.query("UPDATE task SET blocked_json = $b WHERE id = $id").run({ id: s.task, b: JSON.stringify(b) });
      // A spec part needs no test command (section 3.4).
      s.db.run("UPDATE repo_task_settings SET commands_json = '[]'");
      expect((await s.post("/instructions", { part: spec.id, text: MESSAGE })).status).toBe(202);
      const after = await s.settle();
      expect([partOf(after, 0).state, after.blocked]).toEqual(["self_reviewed", null]);
      const rows = commitRows(s, spec.id);
      expect(rows.map((x) => x.item)).toEqual(["plan", "I1"]);
      for (const r of rows) expect(detailOf(s, r.id).notes).not.toContain("Claude added or changed no test file.");
      expect(docsNow(s).parsed.parts[0]?.goal).toBe("The one works within 10 ms.");
    },
    SLOW,
  );
});

describe("a target that already holds the plan files (spec-pr-path.md section 8 item 2)", () => {
  test(
    "the spec part waits with a reason of its own, and Skip builds part 1 on the target",
    async () => {
      const main = Object.fromEntries(LEVEL_FILES.large.map((p) => [p, LARGE[p.slice(DIR.length, -".md".length) as "tasks"] as string]));
      const s = await planned({ size: "large", main });
      expect((await s.approve({ size: "large", review: "spec-pr" })).status).toBe(200);
      const built = await s.settle();
      const spec = partOf(built, 0);
      expect([spec.state, spec.head]).toEqual(["implementing", null]);
      expect(blockedOf(s)).toEqual({ kind: "error", cause: "app", step: null, part: spec.id, text: specEmpty(PLAN, "main") });
      expect(commitRows(s, spec.id)).toEqual([]);
      expect(s.claudeRuns()).toBe(0);
      // Continue builds the spec part again and gives the same reason.
      expect((await s.post("/resume")).status).toBeLessThan(300);
      await s.settle();
      expect(blockedOf(s)?.text).toBe(specEmpty(PLAN, "main"));
      expect([commitRows(s, spec.id), s.claudeRuns()]).toEqual([[], 0]);

      expect((await s.post(`/parts/${spec.id}/skip`)).status).toBe(200);
      const after = await s.settle();
      expect([partOf(after, 0).state, partOf(after, 1).baseBranch]).toEqual(["abandoned", "main"]);
      expect(blockedOf(s)?.text).not.toBe(specEmpty(PLAN, "main"));
      expect(s.w.writes).toEqual([]);
    },
    SLOW,
  );
});

describe("an update of the spec part that merges plan changes from the target (spec-pr-path.md section 8 item 7)", () => {
  const DESIGN = `${DIR}design.md`;
  test(
    "docs_json takes the merged plan files when the parts stay, and keeps its parts when the merge changes them",
    async () => {
      const s = await planned({ size: "large", main: { [DESIGN]: LARGE.design as string, [TASKS]: LARGE.tasks as string } });
      expect((await s.approve({ size: "large", review: "spec-pr" })).status).toBe(200);
      const spec = partOf(await s.settle(), 0);
      expect(spec.state).toBe("self_reviewed");
      const design = `${LARGE.design}\nThe cache keeps one entry per user.\n`;
      await remoteCommit(s.r, "main", { [DESIGN]: design }, "Note the cache entry");
      expect((await s.post(`/parts/${spec.id}/update`)).status).toBe(202);
      await s.settle();
      expect(docsNow(s).design).toBe(design);
      expect(readFileSync(specRepo(s, DESIGN), "utf8").replaceAll("\r\n", "\n")).toBe(design);

      // A merge that adds a part keeps the stored parts: the code parts follow them.
      const parts = docsNow(s).parsed.parts.length;
      await remoteCommit(s.r, "main", { [TASKS]: `${LARGE.tasks}${PART_FOUR}` }, "Add part four");
      expect((await s.post(`/parts/${spec.id}/update`)).status).toBe(202);
      const after = await s.settle();
      expect([docsNow(s).tasks, docsNow(s).parsed.parts.length]).toEqual([LARGE.tasks, parts]);

      // SP-4 (user answer 2026-12-12): the spec part waits with a reason of its own. A plan edit and Continue answer 409, so no plan edit
      // runs into the parts refusal. Code part 1 does not start.
      const update = Math.max(...after.steps.filter((x) => x.part === spec.id && x.kind === "update").map((x) => x.id));
      const moved = { kind: "error", cause: "plan_parts", part: spec.id, text: planMovedText("main", KEY) };
      expect(blockedOf(s)).toEqual({ ...moved, step: update });
      const claude = s.claudeRuns();
      expect(await s.post("/instructions", { part: spec.id, text: MESSAGE })).toMatchObject({
        status: 409,
        body: { error: planMovedText("main", KEY) },
      });
      expect(await s.post("/resume")).toMatchObject({ status: 409, body: { error: PLAN_MOVED_GO } });
      // A Stop clears the reason. Resume starts the build driver, which sets the reason again.
      expect((await s.post("/stop")).status).toBe(200);
      expect(blockedOf(s)).toBeNull();
      expect((await s.post("/resume")).status).toBe(200);
      const resumed = await s.settle();
      expect(blockedOf(s)).toEqual({ ...moved, step: null });
      expect([resumed.state, partOf(resumed, 1).state, s.claudeRuns()]).toEqual(["implementing", "planned", claude]);

      // Build without a spec PR (Skip) clears the reason. Part 1 then builds on the target with the stored parts.
      expect((await s.post(`/parts/${spec.id}/skip`)).status).toBe(200);
      const skipped = await s.settle();
      expect([partOf(skipped, 0).state, partOf(skipped, 1).baseBranch]).toEqual(["abandoned", "main"]);
      expect(partOf(skipped, 1).state).not.toBe("planned");
      expect(blockedOf(s)?.cause).not.toBe("plan_parts");
      expect(s.w.writes).toEqual([]);
    },
    SLOW,
  );

  test(
    "SP-4: an open spec PR waits too; after a decline, Build without a spec PR (Drop) clears the reason, and part 1 builds on the target",
    async () => {
      const s = await planned({ size: "large", main: { [TASKS]: LARGE.tasks as string } });
      expect((await s.approve({ size: "large", review: "spec-pr" })).status).toBe(200);
      const spec = partOf(await s.settle(), 0);
      const opened = await s.post(`/parts/${spec.id}/pr`, { reviewers: [] });
      expect([opened.status, partOf(opened.body, 0).state]).toEqual([200, "pr_open"]);
      await remoteCommit(s.r, "main", { [TASKS]: `${LARGE.tasks}${PART_FOUR}` }, "Add part four");
      expect((await s.post(`/parts/${spec.id}/update`)).status).toBe(202);
      await s.settle();
      expect(blockedOf(s)).toMatchObject({ kind: "error", cause: "plan_parts", part: spec.id, text: planMovedText("main", KEY) });
      // An open spec PR takes no Skip (spec-pr-path.md section 3.3).
      expect(await s.post(`/parts/${spec.id}/skip`)).toMatchObject({ status: 409, body: { error: "This part has a PR." } });
      await s.sync1(partOf(opened.body, 0).pr as number, partOf(opened.body, 0).pushed as string, { state: "DECLINED" });
      expect([partOf(await s.get(), 0).state, blockedOf(s)?.cause]).toEqual(["declined", "plan_parts"]);
      expect((await s.post(`/parts/${spec.id}/drop`)).status).toBe(200);
      const after = await s.settle();
      expect([partOf(after, 0).state, partOf(after, 1).baseBranch]).toEqual(["abandoned", "main"]);
      expect(partOf(after, 1).state).not.toBe("planned");
      expect(blockedOf(s)?.cause).not.toBe("plan_parts");
      expect(s.w.writes).toHaveLength(1);
    },
    SLOW,
  );
});

// spec-pr-path.md SP-5 (user answers 2026-12-12): Build without a spec PR after "Start without approval", and Resume after a merge of the
// spec PR.
describe("SP-5: an early code part and a merged spec PR (spec-pr-path.md SP-5)", () => {
  test(
    "after Start without approval, a decline and Build without a spec PR move code part 1 to the target, and the task reaches ready",
    async () => {
      // The target holds an older brief, so the spec part has a change, and the merge of part four from the target stays clean.
      const old = (MEDIUM.brief as string).replace("Echo: change the title line.", "Echo: keep the title line.");
      expect(old).not.toBe(MEDIUM.brief);
      const s = await planned({ size: "medium", main: { [BRIEF]: old } });
      expect((await s.approve({ size: "medium", review: "spec-pr" })).status).toBe(200);
      const spec = partOf(await s.settle(), 0);
      const opened = await s.post(`/parts/${spec.id}/pr`, { reviewers: [] });
      expect([opened.status, partOf(opened.body, 0).state]).toEqual([200, "pr_open"]);
      const code = partOf(opened.body, 1);
      expect((await s.post(`/parts/${code.id}/start`, { override: true })).status).toBe(202);
      const early = partOf(await s.settle(), 1);
      expect([early.state, early.baseBranch]).toEqual(["self_reviewed", SPEC_BRANCH]);

      await remoteCommit(s.r, "main", { [BRIEF]: `${old}${PART_FOUR}` }, "Add part four");
      expect((await s.post(`/parts/${spec.id}/update`)).status).toBe(202);
      await s.settle();
      expect(blockedOf(s)).toMatchObject({ kind: "error", cause: "plan_parts", part: spec.id });
      // The data guards stay: an open spec PR takes no Skip. A code part that still builds holds the spec part, and so does a code part
      // that runs a step. SP-6 tests a code part with a PR on the spec branch.
      expect(await s.post(`/parts/${spec.id}/skip`)).toMatchObject({ status: 409, body: { error: "This part has a PR." } });
      await s.sync1(partOf(opened.body, 0).pr as number, partOf(opened.body, 0).pushed as string, { state: "DECLINED" });
      expect([partOf(await s.get(), 0).state, blockedOf(s)?.cause]).toEqual(["declined", "plan_parts"]);
      s.db.query("UPDATE task_part SET state = 'implementing' WHERE id = $id").run({ id: code.id });
      expect(await s.post(`/parts/${spec.id}/drop`)).toMatchObject({
        status: 409,
        body: { error: `${KEY} builds on ${PLAN}. Move or drop ${KEY} first.` },
      });
      s.db.query("UPDATE task_part SET state = 'self_reviewed' WHERE id = $id").run({ id: code.id });
      const run = s.db
        .query(
          "INSERT INTO task_step (task, part, kind, state, ord, started_at) VALUES ($t, $p, 'instruct', 'running', 99, 1) RETURNING id",
        )
        .get({ t: s.task, p: code.id }) as { id: number };
      expect(await s.post(`/parts/${spec.id}/drop`)).toMatchObject({
        status: 409,
        body: { error: "The build still ends its step. Try again when it ends." },
      });
      s.db.query("DELETE FROM task_step WHERE id = $id").run({ id: run.id });
      expect(partOf(await s.get(), 1).baseBranch).toBe(SPEC_BRANCH);

      // Build without a spec PR (Drop) clears the reason. Code part 1 keeps its work and the stored plan, and moves to the target.
      expect((await s.post(`/parts/${spec.id}/drop`)).status).toBe(200);
      const dropped = await s.settle();
      expect([partOf(dropped, 0).state, partOf(dropped, 1).state, partOf(dropped, 1).baseBranch]).toEqual([
        "abandoned",
        "self_reviewed",
        "main",
      ]);
      expect(partOf(dropped, 1).head).toBe(early.head);
      expect(blockedOf(s)).toBeNull();
      expect(docsNow(s).parsed.parts.length).toBe(3);
      expect(await s.cacheGit(["show", `${early.head}:${BRIEF}`])).not.toContain("## Part 4:");

      // Its PR targets the target, and the task is ready.
      const pr = await s.post(`/parts/${code.id}/pr`, { reviewers: [] });
      expect([pr.status, pr.body.state]).toEqual([200, "ready"]);
      expect(s.w.prs.get(partOf(pr.body, 1).remotePr as number)?.toRef.id).toBe("refs/heads/main");
    },
    SLOW,
  );

  test(
    "Resume after a merge: docs_json takes the plan files of the target, which holds a colleague commit, and code part 1 builds",
    async () => {
      const DESIGN = `${DIR}design.md`;
      const s = await planned({ size: "large" });
      expect((await s.approve({ size: "large", review: "spec-pr" })).status).toBe(200);
      const spec = partOf(await s.settle(), 0);
      const opened = await s.post(`/parts/${spec.id}/pr`, { reviewers: [] });
      expect(opened.status).toBe(200);
      expect((await s.post("/stop")).status).toBe(200);
      // A colleague commit on the spec branch reaches the target with the merge, never HEAD of the spec part.
      const design = `${LARGE.design}\nThe cache keeps one entry per user.\n`;
      const head = await remoteCommit(s.r, SPEC_BRANCH, { [DESIGN]: design }, "Name the cache entry");
      await forgeMerge(s.r, { target: "main", source: SPEC_BRANCH, squash: false });
      await s.sync1(partOf(opened.body, 0).pr as number, head, { state: "MERGED" });
      const stopped = await s.get();
      expect([stopped.state, partOf(stopped, 0).state, partOf(stopped, 1).state]).toEqual(["stopped", "merged", "planned"]);
      const version = docsNow(s).version;
      expect(docsNow(s).design).toBe(LARGE.design);

      expect((await s.post("/resume")).status).toBe(200);
      const after = await s.settle();
      expect([docsNow(s).design, docsNow(s).version, docsNow(s).parsed.parts.length]).toEqual([design, version + 1, 3]);
      expect(readFileSync(specRepo(s, DESIGN), "utf8").replaceAll("\r\n", "\n")).toBe(LARGE.design as string);
      expect(after.blocked).toBeNull();
      expect([partOf(after, 1).state, partOf(after, 1).baseBranch]).toEqual(["self_reviewed", "main"]);
      expect(s.w.writes).toHaveLength(1);

      // Code part 1 started from the target, so a later change of the parts on the target sets no reason at the next start of a driver.
      await remoteCommit(s.r, "main", { [TASKS]: `${LARGE.tasks}${PART_FOUR}` }, "Add part four");
      expect((await s.post("/stop")).status).toBe(200);
      expect((await s.post("/resume")).status).toBe(200);
      await s.settle();
      expect([blockedOf(s), docsNow(s).parsed.parts.length]).toEqual([null, 3]);
    },
    SLOW,
  );

  test(
    "Resume after a merge that holds other parts: the spec part waits with plan_parts again, and code part 1 does not start",
    async () => {
      const s = await planned({ size: "large", main: { [TASKS]: LARGE.tasks as string } });
      expect((await s.approve({ size: "large", review: "spec-pr" })).status).toBe(200);
      const spec = partOf(await s.settle(), 0);
      const opened = await s.post(`/parts/${spec.id}/pr`, { reviewers: [] });
      await remoteCommit(s.r, "main", { [TASKS]: `${LARGE.tasks}${PART_FOUR}` }, "Add part four");
      expect((await s.post(`/parts/${spec.id}/update`)).status).toBe(202);
      await s.settle();
      expect(blockedOf(s)).toMatchObject({ kind: "error", cause: "plan_parts", part: spec.id });
      const merge = await forgeMerge(s.r, { target: "main", source: SPEC_BRANCH, squash: false });
      expect(await s.remote(["show", `${merge.commit}:${TASKS}`])).toContain("## Part 4:");
      await s.sync1(partOf(opened.body, 0).pr as number, partOf(opened.body, 0).pushed as string, { state: "MERGED" });
      expect([partOf(await s.get(), 0).state, blockedOf(s)?.cause]).toEqual(["merged", "plan_parts"]);
      const claude = s.claudeRuns();

      // Before SP-5, Stop and Resume cleared the reason, and code part 1 built from the stored plan.
      expect((await s.post("/stop")).status).toBe(200);
      expect(blockedOf(s)).toBeNull();
      expect((await s.post("/resume")).status).toBe(200);
      const resumed = await s.settle();
      // SP-6 (user answer 2026-12-12): the text of a merged spec part offers Stop only.
      const merged = planMergedText("main", KEY);
      expect(merged).toBe("Needs you: main changed the parts of the plan of ABC-10 after the spec PR merged. Stop the task.");
      expect(blockedOf(s)).toEqual({ kind: "error", cause: "plan_parts", step: null, part: spec.id, text: merged });
      expect([resumed.state, partOf(resumed, 1).state, s.claudeRuns(), docsNow(s).parsed.parts.length]).toEqual([
        "implementing",
        "planned",
        claude,
        3,
      ]);
      // A merged spec PR takes neither Skip nor Drop, and Continue answers 409. Stop is the exit.
      expect(await s.post(`/parts/${spec.id}/skip`)).toMatchObject({ status: 409, body: { error: "This part has a PR." } });
      expect(await s.post(`/parts/${spec.id}/drop`)).toMatchObject({ status: 409 });
      expect(PLAN_MERGED_GO).toBe("Continue cannot take the changed parts of the plan. Stop the task.");
      expect(await s.post("/resume")).toMatchObject({ status: 409, body: { error: PLAN_MERGED_GO } });
    },
    SLOW,
  );
});

// spec-pr-path.md SP-6 (user answer 1 of 2026-12-12): code part 1 started early and opened its PR on the spec branch. After a decline of
// the spec PR, Build without a spec PR moves that PR to the target on the server, only on the confirm, and then in the app.
describe("SP-6: Build without a spec PR moves the PR of an early code part (spec-pr-path.md SP-6)", () => {
  test(
    "the move: one PUT with the read version, a 409 asks again, a failure changes nothing, and the code part follows the target",
    async () => {
      const old = (MEDIUM.brief as string).replace("Echo: change the title line.", "Echo: keep the title line.");
      const s = await planned({ size: "medium", main: { [BRIEF]: old } });
      expect((await s.approve({ size: "medium", review: "spec-pr" })).status).toBe(200);
      const spec = partOf(await s.settle(), 0);
      const opened = await s.post(`/parts/${spec.id}/pr`, { reviewers: [] });
      expect([opened.status, partOf(opened.body, 0).state]).toEqual([200, "pr_open"]);
      const code = partOf(opened.body, 1);
      expect((await s.post(`/parts/${code.id}/start`, { override: true })).status).toBe(202);
      const early = partOf(await s.settle(), 1);
      expect([early.state, early.baseBranch]).toEqual(["self_reviewed", SPEC_BRANCH]);
      // Code part 1 opens its PR on the spec branch. Then the target changes the parts, and colleagues decline the spec PR.
      const codePr = await s.post(`/parts/${code.id}/pr`, { reviewers: [] });
      expect([codePr.status, partOf(codePr.body, 1).state]).toEqual([200, "pr_open"]);
      const remote = partOf(codePr.body, 1).remotePr as number;
      const pr = s.w.prs.get(remote) as NonNullable<ReturnType<typeof s.w.prs.get>>;
      expect(pr.toRef.id).toBe(`refs/heads/${SPEC_BRANCH}`);
      await remoteCommit(s.r, "main", { [BRIEF]: `${old}${PART_FOUR}` }, "Add part four");
      expect((await s.post(`/parts/${spec.id}/update`)).status).toBe(202);
      await s.settle();
      expect(blockedOf(s)).toMatchObject({ kind: "error", cause: "plan_parts", part: spec.id, text: planMovedText("main", KEY) });
      await s.sync1(partOf(opened.body, 0).pr as number, partOf(opened.body, 0).pushed as string, { state: "DECLINED" });
      expect(partOf(await s.get(), 0).state).toBe("declined");

      const puts = () => s.w.writes.filter((w) => w.method === "PUT");
      const name = `PR #${remote} of ${KEY}`;
      const route = key("PUT", `${s.w.path}/pull-requests/${remote}`);
      const put = s.fake.routes[route] as (req: Request) => Promise<Reply>;
      // Nothing in the app moves after a refused click: both parts, the reason, and the PR on the server stay.
      const unchanged = async () => {
        const t = await s.get();
        expect([partOf(t, 0).state, partOf(t, 1).state, partOf(t, 1).baseBranch, partOf(t, 1).after]).toEqual([
          "declined",
          "pr_open",
          SPEC_BRANCH,
          spec.id,
        ]);
        expect(blockedOf(s)?.cause).toBe("plan_parts");
        expect(pr.toRef.id).toBe(`refs/heads/${SPEC_BRANCH}`);
      };

      // No move without the confirm.
      expect(await s.post(`/parts/${spec.id}/drop`)).toMatchObject({
        status: 409,
        body: { error: `Confirm the move of ${name} to main first.` },
      });
      // A declined code PR and a code part that runs a step keep the 409 and send nothing.
      s.db.query("UPDATE task_part SET state = 'declined' WHERE id = $id").run({ id: code.id });
      expect(await s.post(`/parts/${spec.id}/drop`, { move: true })).toMatchObject({
        status: 409,
        body: { error: `${KEY} builds on ${PLAN}. Move or drop ${KEY} first.` },
      });
      s.db.query("UPDATE task_part SET state = 'pr_open' WHERE id = $id").run({ id: code.id });
      const run = s.db
        .query(
          "INSERT INTO task_step (task, part, kind, state, ord, started_at) VALUES ($t, $p, 'instruct', 'running', 99, 1) RETURNING id",
        )
        .get({ t: s.task, p: code.id }) as { id: number };
      expect(await s.post(`/parts/${spec.id}/drop`, { move: true })).toMatchObject({
        status: 409,
        body: { error: "The build still ends its step. Try again when it ends." },
      });
      s.db.query("DELETE FROM task_step WHERE id = $id").run({ id: run.id });
      expect(puts()).toEqual([]);
      await unchanged();

      // A PR that targets another branch on the server gets no PUT.
      const toRef = pr.toRef;
      pr.toRef = { ...toRef, id: "refs/heads/other", displayId: "other" };
      expect(await s.post(`/parts/${spec.id}/drop`, { move: true })).toMatchObject({
        status: 409,
        body: { error: `${name} targets other now. The app moved nothing.` },
      });
      pr.toRef = toRef;
      expect(puts()).toEqual([]);

      // A colleague edits the PR between the read and the PUT. The stale version gives one PUT, one more read, and a 409 that asks
      // again. The app sends no second PUT.
      s.fake.routes[route] = (req) => {
        s.fake.routes[route] = put;
        pr.version++;
        return put(req);
      };
      expect(await s.post(`/parts/${spec.id}/drop`, { move: true })).toMatchObject({
        status: 409,
        body: { error: `${name} changed on Bitbucket while the app moved it. It targets ${SPEC_BRANCH}. Check the PR, then try again.` },
      });
      expect(puts()).toHaveLength(1);
      await unchanged();

      // A 409 that leaves the version as it was has another cause. The error of the server shows, and no second PUT goes.
      s.fake.routes[route] = async (req) => {
        s.fake.routes[route] = put;
        s.w.writes.push({ method: "PUT", path: new URL(req.url).pathname, body: await req.json() });
        return { status: 409, body: { errors: [{ message: "Other.", exceptionName: "com.example.OtherConflictException" }] } };
      };
      const other = await s.post(`/parts/${spec.id}/drop`, { move: true });
      expect(other.status).toBe(409);
      expect(other.body.error).toStartWith(`The app could not move ${name}: server 409 OtherConflictException`);
      expect(puts()).toHaveLength(2);
      await unchanged();

      // A server fault changes nothing in the app.
      s.fake.routes[route] = async (req) => {
        s.fake.routes[route] = put;
        s.w.writes.push({ method: "PUT", path: new URL(req.url).pathname, body: await req.json() });
        return { status: 500, body: { errors: [{ message: "Down." }] } };
      };
      const down = await s.post(`/parts/${spec.id}/drop`, { move: true });
      expect([down.status, down.body.error?.startsWith(`The app could not move ${name}: `)]).toEqual([502, true]);
      expect(puts()).toHaveLength(3);
      await unchanged();

      // The confirmed move: one PUT with the version of a fresh read and the target. The spec part goes, code part 1 follows the target
      // with its PR and its work, the reason clears, the task is ready, and a sync reads the PR row again.
      const syncs = s.syncs();
      const version = pr.version;
      const moved = await s.post(`/parts/${spec.id}/drop`, { move: true });
      expect(moved.status).toBe(200);
      expect(puts().at(-1)?.body).toMatchObject({ version, toRef: { id: "refs/heads/main" } });
      expect(puts()).toHaveLength(4);
      expect(pr.toRef.id).toBe("refs/heads/main");
      const after = await s.settle();
      expect([partOf(after, 0).state, partOf(after, 1).state, partOf(after, 1).baseBranch, partOf(after, 1).after]).toEqual([
        "abandoned",
        "pr_open",
        "main",
        null,
      ]);
      expect([partOf(after, 1).head, partOf(after, 1).remotePr, after.state, blockedOf(s), s.syncs()]).toEqual([
        partOf(codePr.body, 1).head,
        remote,
        "ready",
        null,
        syncs + 1,
      ]);
      expect(docsNow(s).parsed.parts.length).toBe(3);
    },
    SLOW,
  );
});
