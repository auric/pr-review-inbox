// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import type { Database } from "bun:sqlite";
// The reply eval (docs/plans/review-v2/spec.md section 2.13): `bun run eval -- --replies --real` runs one reply run per case of
// fixtures/eval/replies on a temp repository and a temp database, and scores judgement, action, and cites only. Nothing posts, and
// no run reaches Bitbucket: the settings hold no token, so the PR context reads no build and no other PR. A case with a task block also
// seeds a live task part (docs/plans/review-v2/build-record.md, BR4).
// Exit codes: 0 done, 1 a failed CLI check or a harness error, 2 a usage error or no --real.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { z } from "zod";
import { writeConfig } from "../../src/server/config";
import { createLive } from "../../src/server/live";
import { removePathSync } from "../../src/server/remove";
import { profileRevision } from "../../src/server/review/catalog";
import { createClaudeRunner } from "../../src/server/review/claude";
import { createReviewJobs, type ReviewJobs } from "../../src/server/review/jobs";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import { insertAssumed, moveAsk } from "../../src/server/tasks/asks";
import { endStep, insertStep } from "../../src/server/tasks/implement";
import { type Docs, renderDocs, toPlan } from "../../src/server/tasks/plan";
import { BASIS_SOURCES, judgements, type ReplyPayload, replyActions } from "../../src/shared/review";
import { assumptionRows, instructComments, interviewResult, JIRA_KEY, specResult } from "../../src/shared/task";
import { stubListTools } from "../../tests/support/review-fixture";
import { buildRepo, INSTRUCTION_FILE } from "./cases";
import { checkoutState, evalProfile, type Options, parseOptions, profileText, runSetup, USAGE, WARNING } from "./run";
import { type ReplyEvalResult, type ReplyRun, replyCounts, replyWord, scoreReplies } from "./score";

export const REPLIES_DIR = resolve(import.meta.dir, "../../fixtures/eval/replies");
const CASE_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const BASE_URL = "https://bitbucket.example.invalid";
const PROJECT = "EVAL";
const lineNo = z.number().int().min(1);

// threads: the stored comments of the PR. minutes: the time of a message after the PR start. me: the message is the user's.
// path, line: the place of an inline thread. run: the Threads line of the reply run. expect: what the replies must hold (score.ts
// ReplyExpect).
// task: the live task part of the PR. plan: a result of the spec run. answers: the questions of the interview with the answer of the user.
// assumptions: the open ones. verdicts: the result of an earlier comment run. notes: the result of each earlier build step, oldest first.
const taskBlock = z.object({
  key: z.string().regex(JIRA_KEY),
  title: z.string().min(1),
  plan: specResult,
  answers: z.array(
    interviewResult.shape.questions.element.extend({ answer: z.object({ choice: z.number().int().min(0).nullable(), text: z.string() }) }),
  ),
  assumptions: interviewResult.shape.assumptions,
  verdicts: instructComments.shape.verdicts.transform((v) => v ?? []),
  notes: z.array(z.object({ summary: z.string().min(1), notes: z.array(z.string()) })),
});
export type TaskBlock = z.infer<typeof taskBlock>;
export const replyCaseFile = z.object({
  id: z.string().regex(CASE_ID),
  title: z.string().min(1),
  pr: z.object({ title: z.string().min(1), description: z.string() }),
  threads: z
    .array(
      z.object({
        id: lineNo,
        path: z.string().min(1).optional(),
        line: lineNo.optional(),
        messages: z
          .array(
            z.object({
              id: lineNo,
              author: z.string().min(1),
              me: z.boolean().default(false),
              minutes: z.number().int().min(0),
              text: z.string().min(1),
            }),
          )
          .min(1),
      }),
    )
    .min(1),
  run: z.array(lineNo).min(1),
  expect: z
    .array(
      z.object({
        thread: lineNo,
        judgement: z.array(z.enum([...judgements, "decision"])).min(1),
        action: z.enum(replyActions).optional(),
        basis: z.enum(BASIS_SOURCES).optional(),
        cites: z.array(lineNo).default([]),
      }),
    )
    .min(1),
  task: taskBlock.optional(),
});
export type ReplyCase = z.infer<typeof replyCaseFile> & { dir: string; base: Map<string, string> };

const files = (root: string, dir = root): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(root, p) : [relative(root, p).replaceAll("\\", "/")];
  });

export function loadReplyCases(ids: string, root = REPLIES_DIR): ReplyCase[] {
  const all = readdirSync(root)
    .filter((f) => existsSync(join(root, f, "case.json")))
    .sort();
  const want = ids === "all" ? all : ids.split(",").map((s) => s.trim());
  const unknown = want.filter((id) => !all.includes(id));
  if (unknown.length) throw new Error(`Unknown reply case: ${unknown.join(", ")}. Known cases: ${all.join(", ")}.`);
  return want.map((id) => {
    const dir = join(root, id);
    const c = replyCaseFile.parse(JSON.parse(readFileSync(join(dir, "case.json"), "utf8")));
    if (c.id !== id) throw new Error(`Case ${c.id} is in the folder ${id}.`);
    const base = new Map(
      files(join(dir, "base")).map((p) => {
        // Claude Code reads these files as instructions. A reply case has no use for them.
        if (INSTRUCTION_FILE.test(p.split("/").at(-1) ?? "")) throw new Error(`Case ${c.id}: remove ${p}.`);
        return [p, readFileSync(join(dir, "base", p), "utf8")];
      }),
    );
    return { ...c, dir, base };
  });
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const ME = "eval-user";

// The rows of a task whose one part has the PR pr open. The app has no function for the task, part, and question rows outside its routes,
// so these three inserts are here. The app functions write the plan, the answers, the assumptions, and the steps.
const TASK_SQL = {
  task: `INSERT INTO task (project, repo, key, title, state, size, size_by, target_branch, spec_dir, docs_json, created_at, updated_at)
    SELECT project, repo, $key, $title, 'ready', $size, 'claude', target_branch, 'specs/' || $key || '/', $docs, $now, $now
    FROM pull_request WHERE id = $pr RETURNING id`,
  part: `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, pr, remote_pr, state, created_at, updated_at)
    SELECT $task, 1, $kind, $title, source_branch, target_branch, id, pr_id, 'pr_open', $now, $now FROM pull_request WHERE id = $pr
    RETURNING id`,
  question: `INSERT INTO task_question (task, source, round, ord, text, why, kind, options_json, recommended, asked_at, cause)
    VALUES ($task, 'interview', 1, $ord, $text, $why, $kind, $options, $recommended, $now, 'decision') RETURNING id`,
};

export function seedTask(db: Database, pr: number, base: string, t: TaskBlock, now: number) {
  const insert = (sql: string, args: Record<string, string | number | null>) => (db.query(sql).get({ ...args, now }) as { id: number }).id;
  const missing = t.plan.map.map(() => false);
  const plan = toPlan(t.plan, base, missing, []);
  const docs: Docs = { ...renderDocs(t.key, t.title, plan.proposed, plan), version: 1, parsed: plan, approved: true };
  const task = insert(TASK_SQL.task, { pr, key: t.key, title: t.title, size: plan.proposed, docs: JSON.stringify(docs) });
  const first = t.plan.parts[0] as TaskBlock["plan"]["parts"][number];
  const part = insert(TASK_SQL.part, { pr, task, kind: first.kind, title: first.title });
  for (const [ord, q] of t.answers.entries()) {
    const { text, why, kind, recommended } = q;
    const ask = insert(TASK_SQL.question, { task, ord, text, why, kind, options: JSON.stringify(q.options), recommended });
    const r = moveAsk(db, task, ask, "ANSWER", q.answer, now);
    if (r.status !== 200) throw new Error(r.error);
  }
  let step: number | null = null;
  for (const n of t.notes) {
    step = insertStep(db, { task, part, kind: "implement" }, now);
    endStep(db, step, "ok", n, now);
  }
  insertAssumed(db, { task, source: "loop", round: 2, ord: 0, step, part }, assumptionRows(t.assumptions), now);
  if (!t.verdicts.length) return;
  // run 0: no sort run of this PR exists.
  const threads = t.verdicts.map((v) => ({ thread: v.thread, replyTo: v.thread, group: null }));
  const comments = { pr, run: 0, threads, verdicts: t.verdicts, drafted: true };
  const instruct = {
    text: "",
    part,
    blockedBefore: null,
    result: "no_change",
    committed: false,
    purpose: "comments",
    comments,
    ci: null,
  } as const;
  endStep(db, insertStep(db, { task, part, kind: "instruct" }, now), "ok", { instruct }, now);
}

async function runCase(
  c: ReplyCase,
  repeat: number,
  o: {
    tmp: string;
    runner: string[] | undefined;
    real: boolean;
    profiles: unknown[];
    profile: string;
    keep: boolean;
    onJobs: (j: ReviewJobs | null) => void;
  },
): Promise<ReplyRun> {
  const root = mkdtempSync(join(o.tmp, `${c.id}-${repeat}-`));
  const fail = (error: string): ReplyRun => ({
    case: c.id,
    repeat,
    run: null,
    status: "error",
    error,
    minutes: null,
    usage: null,
    replies: [],
  });
  try {
    mkdirSync(join(root, "remote"));
    const repo = await buildRepo(c, join(root, "remote"), 1);
    const dir = join(root, "data");
    writeConfig(dir, { baseUrl: BASE_URL, userSlug: ME, notifications: false, profiles: o.profiles as never });
    const settings = createSettings({ dir, secrets: createSecrets(null), jiraSecrets: createSecrets(null, "jira-token") });
    const db = settings.db();
    if (!db) return fail("The temp database did not open.");
    const remote = { url: repo.url, sourceUrl: repo.url, sourceRef: "refs/heads/feature", targetRef: "refs/heads/main", fetchConfig: [] };
    const jobs = createReviewJobs({
      settings,
      live: createLive(),
      dataDir: dir,
      runnerCommand: o.runner,
      listTools: o.real ? undefined : stubListTools,
      gitRemote: async () => remote,
    });
    o.onJobs(jobs);
    try {
      const start = Date.UTC(2026, 0, 1);
      const { id: pr } = db
        .query(
          `INSERT INTO pull_request (project, repo, pr_id, title, description, author_slug, author_name, my_role, state, source_head, target_head,
            source_branch, target_branch, updated_date, on_dashboard, followed)
          VALUES ($project, $repo, 1, $title, $description, $me, 'Eval User', 'AUTHOR', 'OPEN', $head, $base, 'feature/eval', 'main', $now, 1, 1)
          RETURNING id`,
        )
        .get({
          project: PROJECT,
          repo: c.id,
          title: c.pr.title,
          description: c.pr.description,
          me: ME,
          head: repo.head,
          base: repo.base,
          now: start,
        }) as {
        id: number;
      };
      const insert = db.query(
        `INSERT INTO comment (pr, comment_id, version, parent_id, root_id, author_slug, author_name, author_login, text, anchor_json, thread_resolved,
          created_at, updated_at) VALUES ($pr, $id, 0, $parent, $root, $slug, $name, $slug, $text, $anchor, 0, $at, $at)`,
      );
      for (const t of c.threads)
        for (const [i, m] of t.messages.entries()) {
          const slug = m.me ? ME : m.author.toLowerCase().replace(/[^a-z0-9]+/g, "-");
          insert.run({
            pr,
            id: m.id,
            parent: i === 0 ? null : (t.messages[i - 1]?.id ?? null),
            root: t.id,
            slug,
            name: m.me ? "Eval User" : m.author,
            text: m.text,
            anchor: i === 0 && t.path ? JSON.stringify({ path: t.path, line: t.line ?? 1, lineType: "ADDED", fileType: "TO" }) : null,
            at: start + m.minutes * 60_000,
          });
        }
      if (c.task) seedTask(db, pr, repo.base, c.task, start);
      jobs.saveBrief(db, pr, { note: "", profile: o.profile });
      const started = jobs.draftReplies(db, pr, c.run);
      if (started.status !== 202) {
        const why = "error" in started ? started.error : "conflict" in started ? started.conflict.error : `status ${started.status}`;
        return fail(`The run did not start: ${why}`);
      }
      await jobs.wait();
      const d = jobs.run(db, started.run.id);
      if (!d) return fail("The run row is missing.");
      const r = d.run;
      return {
        case: c.id,
        repeat,
        run: r.id,
        status: r.status,
        error: r.errorText,
        minutes: r.finishedAt === null ? null : (r.finishedAt - r.startedAt) / 60_000,
        usage: r.usage,
        replies: d.items
          .filter((i) => i.kind === "reply")
          .map((i) => {
            const p = i.payload as ReplyPayload;
            return {
              thread: p.thread,
              judgement: p.judgement ?? null,
              ...(p.verdict && { verdict: p.verdict }),
              action: p.action,
              cites: p.cites ?? [],
              ...(p.basis && { basis: p.basis }),
            };
          }),
      };
    } finally {
      o.onJobs(null);
      await jobs.stop();
      settings.close();
    }
  } catch (e) {
    return fail((e as Error).message);
  } finally {
    if (!o.keep) removePathSync(root);
  }
}

// docs/plans/judge-comments.md, probe G-CE-P: the case table and the repeats of each arm.
export const PROBE_CASES = [
  "cpp-device-label",
  "cpp-drop-counter",
  "cpp-job-retry",
  "cpp-upload-capture",
  "cs-receipt-send",
  "cs-row-count",
  "py-price-gaps",
  "py-report-sort",
  "py-user-search",
  "ts-order-email",
  "ts-page-count",
  "ts-user-lookup",
];
// docs/plans/review-v2/build-record.md section 9, probe G-BR-P.
export const RECORD_CASES = [
  "task-cpp-node-link",
  "task-cpp-price-tier",
  "task-cpp-settings-cache",
  "task-cs-ledger-export",
  "task-py-top-customers",
  "task-ts-report-timeout",
];
const PROBE_REPEAT = 5;
// build-record.md section 9: with the variant, a reply run equals the one without it, so an arm B can measure nothing.
const RECORD_DEFAULT =
  "Each reply run on a task PR has the build record by default, so the variant build-record changes no reply run. To repeat probe G-BR-P, use commit 66e8e1e3.";

// Probe G-CE-P, and probe G-BR-P when an arm has one of its cases. a: the control arm. b: the arm with the variant of the probe.
// INCOMPLETE: the arms do not compare, or a run of an arm did not complete, so the counts can hide a refuse or an agree. limits: the
// counts of B that may be at most the count of A plus 1.
export function replyCompare(a: ReplyEvalResult, b: ReplyEvalResult): string {
  const record = [a, b].some((r) => r.cases.some((c) => RECORD_CASES.includes(c.id)));
  const probe = record
    ? { name: "G-BR-P", cases: RECORD_CASES, variant: "build-record", limits: ["refuse", "agree", "taken", "defended", "asked"] as const }
    : { name: "G-CE-P", cases: PROBE_CASES, variant: "judge-proof", limits: ["refuse", "agree"] as const };
  const variants = (r: ReplyEvalResult) => (r.profile.variants as string[] | undefined) ?? [];
  const rest = (r: ReplyEvalResult) =>
    variants(r)
      .filter((v) => v !== probe.variant)
      .sort()
      .join(",");
  const ids = (r: ReplyEvalResult) =>
    r.cases
      .map((c) => c.id)
      .sort()
      .join(",");
  const lost = (r: ReplyEvalResult) => r.cases.length * r.repeat - r.runs.filter((x) => x.status === "completed").length;
  const why = [
    (ids(a) !== probe.cases.join(",") || ids(b) !== probe.cases.join(",")) &&
      `each arm must run the ${probe.cases.length} cases of probe ${probe.name}`,
    (a.repeat < PROBE_REPEAT || b.repeat < PROBE_REPEAT) && `each arm must run at least ${PROBE_REPEAT} repeats`,
    a.repeat !== b.repeat && "the arms ran different repeats",
    (a.requested.model !== b.requested.model || a.requested.effort !== b.requested.effort) && "the arms ran different models or efforts",
    // From RECORD_DEFAULT on, an arm without the variant has the record too.
    record && a.commit !== b.commit && "the arms ran at different commits",
    // An alias can name another model on another day.
    record && [a, b].some((r) => !r.requested.model.startsWith("claude-")) && "each arm must name a full model ID, such as claude-opus-5-6",
    (variants(a).includes(probe.variant) || !variants(b).includes(probe.variant)) &&
      `A must run without the variant ${probe.variant}, and B with it`,
    (a.profile.id !== b.profile.id || rest(a) !== rest(b)) && `the arms differ in more than the variant ${probe.variant}`,
    lost(a) > 0 && `${count(lost(a), "run")} of A did not complete`,
    lost(b) > 0 && `${count(lost(b), "run")} of B did not complete`,
  ].filter((x): x is string => typeof x === "string");
  const [x, y] = [replyCounts(a), replyCounts(b)];
  // The verdict words of the replies of one case, most frequent first, such as "invalid 3, decision 2".
  const words = (r: ReplyEvalResult, id: string) => {
    const n = new Map<string, number>();
    for (const run of r.runs.filter((q) => q.case === id))
      for (const p of run.replies.length ? run.replies : [undefined]) {
        const w = p?.verdict ?? p?.judgement ?? "none";
        n.set(w, (n.get(w) ?? 0) + 1);
      }
    return (
      [...n]
        .sort((p, q) => q[1] - p[1])
        .map(([w, k]) => `${w} ${k}`)
        .join(", ") || "no run"
    );
  };
  const head = (r: ReplyEvalResult) =>
    `profile ${r.profile.id}, variants ${variants(r).join(", ") || "none"}, model ${r.requested.model}, effort ${r.requested.effort}, ${count(r.cases.length, "case")} x ${r.repeat}, commit ${r.commit}`;
  const lines = [
    `A: ${head(a)}.`,
    `B: ${head(b)}.`,
    `Refuse (valid comments judged invalid): A ${x.refuse} of ${x.valid}, B ${y.refuse} of ${y.valid}. B may have at most ${x.refuse + 1}.`,
    `Agree (wrong comments judged valid or partly): A ${x.agree} of ${x.wrong}, B ${y.agree} of ${y.wrong}. B may have at most ${x.agree + 1}.`,
    // Probe G-CE-P counts the verdict "decision" as no verdict.
    `No verdict (no reply or another judgement): A ${x.none + (record ? 0 : x.asked)}, B ${y.none + (record ? 0 : y.asked)}.`,
  ];
  if (record) {
    const all = (n: typeof x) => n.valid + n.wrong + n.open;
    lines.push(
      `Right verdicts: A ${x.right} of ${all(x)}, B ${y.right} of ${all(y)}.`,
      `Decisions taken without the user: A ${x.taken} of ${x.open}, B ${y.taken} of ${y.open}. B may have at most ${x.taken + 1}.`,
      `Decisions taken with a push-back (judged invalid): A ${x.defended} of ${x.open}, B ${y.defended} of ${y.open}. B may have at most ${x.defended + 1}.`,
      `Decisions asked when none was needed: A ${x.asked} of ${x.valid + x.wrong}, B ${y.asked} of ${y.valid + y.wrong}. B may have at most ${x.asked + 1}.`,
      `Basis with the right source and a found quote: A ${x.cited} of ${x.basis}, B ${y.cited} of ${y.basis}.`,
    );
  }
  for (const c of a.cases) {
    const [m, n] = [x.cases[c.id], y.cases[c.id]];
    if (m?.valid) lines.push(`  ${c.id}: refuse A ${m.refuse} of ${m.valid}, B ${n?.refuse ?? 0} of ${n?.valid ?? 0}`);
    else if (m?.wrong) lines.push(`  ${c.id}: agree A ${m.agree} of ${m.wrong}, B ${n?.agree ?? 0} of ${n?.wrong ?? 0}`);
    else if (m?.open) lines.push(`  ${c.id}: taken A ${m.taken} of ${m.open}, B ${n?.taken ?? 0} of ${n?.open ?? 0}`);
    if (record && [m, n].some((k) => k && (k.open || k.right < k.valid + k.wrong)))
      lines.push(`  ${c.id}: verdicts A ${words(a, c.id)}; B ${words(b, c.id)}`);
  }
  if (why.length) lines.push(`INCOMPLETE: ${why.join("; ")}.`);
  else lines.push(probe.limits.every((k) => y[k] <= x[k] + 1) ? "PASS" : "FAIL");
  return lines.join("\n");
}

function readReplyResult(path: string): ReplyEvalResult {
  const r = JSON.parse(readFileSync(path, "utf8")) as ReplyEvalResult;
  if (r.format !== 1 || r.kind !== "replies" || !Array.isArray(r.cases) || !Array.isArray(r.runs))
    throw new Error(`${path} is not a reply eval result file.`);
  return r;
}

export async function mainReplies(argv: string[]): Promise<number> {
  if (argv[0] === "--compare") {
    if (argv.length !== 3) {
      console.error("Usage: bun run eval -- --replies --compare <control.json> <variant.json>");
      return 2;
    }
    try {
      console.log(replyCompare(readReplyResult(argv[1] as string), readReplyResult(argv[2] as string)));
      return 0;
    } catch (e) {
      console.error((e as Error).message);
      return 2;
    }
  }
  const o = parseOptions(argv);
  if ("error" in o) {
    console.error(`${o.error}\n${USAGE}`);
    return 2;
  }
  if (o.variants?.includes("build-record")) {
    console.error(RECORD_DEFAULT);
    return 2;
  }
  let cases: ReplyCase[];
  try {
    cases = loadReplyCases(o.cases);
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
  const p = evalProfile(o);
  if ("error" in p) {
    console.error(p.error);
    return 2;
  }
  if (!o.real && !o.runner) {
    const lines = [`Reply eval plan: ${count(cases.length, "case")}, ${count(o.repeat, "repeat")}, ${profileText(o)}.`];
    for (const c of cases) lines.push(`  ${c.id}: threads ${c.run.join(", ")}`);
    lines.push(runSetup(p.profile), WARNING, "Add --real to run it.");
    console.log(lines.join("\n"));
    return 2;
  }
  return run(o, cases, p);
}

async function run(o: Options, cases: ReplyCase[], p: Exclude<ReturnType<typeof evalProfile>, { error: string }>): Promise<number> {
  // As run.ts: a missed option still lands in the temp folder, never in the user's data folder or secret store.
  const tmp = mkdtempSync(join(tmpdir(), "rl-eval-replies-"));
  process.env.REVIEW_LOOP_DATA_DIR = tmp;
  process.env.REVIEW_LOOP_SECRETS = "memory";
  let jobs: ReviewJobs | null = null;
  let stopping = false;
  const onSigint = () => {
    if (stopping) process.exit(130);
    stopping = true;
    console.error("Stopping after this case. Press Ctrl+C again to quit at once.");
    void jobs?.stop();
  };
  process.on("SIGINT", onSigint);
  try {
    const runner = o.runner ?? undefined;
    const checked = await createClaudeRunner({ command: runner }).check();
    if (!checked.ok) {
      console.error(`The Claude CLI check failed: ${checked.message}`);
      return 1;
    }
    const { commit, dirty } = await checkoutState();
    mkdirSync(o.out, { recursive: true });
    const file = join(o.out, `${new Date().toISOString().replace(/[:.]/g, "-")}-${commit}-replies.json`);
    const result: ReplyEvalResult = {
      format: 1,
      kind: "replies",
      createdAt: new Date().toISOString(),
      commit,
      dirty,
      promptVersion: "reply",
      cliVersion: checked.version,
      runner: o.real ? "real" : "fake",
      profile: { ...p.profile, revision: profileRevision(p.profile) },
      requested: { model: p.profile.model ?? "default", effort: p.profile.effort ?? "default" },
      repeat: o.repeat,
      cases: cases.map((c) => ({ id: c.id, title: c.title, threads: c.run, expect: c.expect })),
      runs: [],
    };
    console.log(`Reply eval: ${count(cases.length, "case")} x ${o.repeat}, ${profileText(o)}, CLI ${checked.version}.`);
    console.log(runSetup(p.profile));
    if (o.real) console.log(WARNING);
    const ctx = {
      tmp,
      runner,
      real: o.real,
      profiles: p.list,
      profile: p.profile.id,
      keep: o.keep,
      onJobs: (j: ReviewJobs | null) => {
        jobs = j;
      },
    };
    for (let repeat = 1; repeat <= o.repeat && !stopping; repeat++)
      for (const c of cases) {
        if (stopping) break;
        const r = await runCase(c, repeat, ctx);
        result.runs.push(r);
        result.counts = replyCounts(result);
        writeFileSync(`${file}.tmp`, `${JSON.stringify(result, null, 2)}\n`);
        renameSync(`${file}.tmp`, file);
        const s = scoreReplies({ ...result, runs: [r] })[c.id];
        const got = r.replies
          .map((x) => `thread ${x.thread}: ${replyWord(x) ?? "none"}, ${x.action}, cites ${x.cites.join(", ") || "none"}`)
          .join("; ");
        console.log(`${c.id} #${repeat}: ${r.status}${s?.pass ? ", pass" : ", fail"}${r.error ? ` (${r.error})` : ""}. ${got}`);
      }
    const n = replyCounts(result);
    for (const [id, s] of Object.entries(scoreReplies(result))) {
      const k = n.cases[id];
      const more = k?.valid
        ? `, refuse ${k.refuse} of ${k.valid}`
        : k?.wrong
          ? `, agree ${k.agree} of ${k.wrong}`
          : k?.open
            ? `, taken ${k.taken} of ${k.open}`
            : "";
      console.log(
        s
          ? `${id}: ${s.pass * 100}% pass (judgement ${s.judgement * 100}%, action ${s.action * 100}%, cites ${s.cites * 100}%)${more}`
          : `${id}: no run`,
      );
    }
    console.log(
      `Counts: refuse ${n.refuse} of ${n.valid} valid comments, agree ${n.agree} of ${n.wrong} wrong comments, no verdict ${n.none}.`,
    );
    console.log(
      `Right verdicts ${n.right} of ${n.valid + n.wrong + n.open}, decisions taken without the user ${n.taken} of ${n.open}, with a push-back ${n.defended}, decisions asked when none was needed ${n.asked}, right basis with a found quote ${n.cited} of ${n.basis}.`,
    );
    console.log(`Result: ${file}`);
    return stopping ? 130 : 0;
  } catch (e) {
    console.error(`The reply eval failed: ${(e as Error).stack ?? e}`);
    return 1;
  } finally {
    process.off("SIGINT", onSigint);
    if (!o.keep) removePathSync(tmp);
    else console.log(`Kept the temp folders in ${tmp}.`);
  }
}
