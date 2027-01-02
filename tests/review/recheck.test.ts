// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/recheck-findings.md WP-RK2: the re-check phase of a review run, with the fake CLI and temp git repositories. No
// test starts the real CLI or reaches a forge.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createApp } from "../../src/server/app";
import { writeConfig } from "../../src/server/config";
import { createLive } from "../../src/server/live";
import { SHIPPED_PROFILES } from "../../src/server/review/catalog";
import { git, gitEnv } from "../../src/server/review/git";
import { createReviewJobs, keptText, RECHECK_POSTED, verifyMaxTurns } from "../../src/server/review/jobs";
import { stillOpenText } from "../../src/server/review/rereview";
import { CODE_GONE, NO_NEWER_COMMIT } from "../../src/server/review/validate";
import { type GitRemote, UNTRUSTED } from "../../src/server/review/workspace";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import type { PostPlanDto, ProfileInput, ReviewItemDto, RunDetail, RunDto } from "../../src/shared/dto";
import { type Carried, MAX_EARLIER, type ReplyPayload } from "../../src/shared/review";
import { FAKE_TOKEN, FAKE_USER } from "../support/fake-bitbucket";
import { readRecords } from "../support/fake-claude";
import { CHECKS_SECTION, NOT_IN_USE, seedChecks } from "../support/kept-checks";
import { claudeStream, fakeRunner, stubListTools } from "../support/review-fixture";

console.log(`recheck.test.ts imported jobs.ts from ${Bun.resolveSync("../../src/server/review/jobs", import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
const SLOW = 120_000;
const PORT = 7317;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const SESSION = "s".repeat(64);
const HEADERS = { host: `127.0.0.1:${PORT}`, origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" };
const general = SHIPPED_PROFILES[0] as ProfileInput;

const dirs: string[] = [];
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

async function waitFor(pred: () => boolean, ms = 30_000) {
  const end = Date.now() + ms;
  while (!pred() && Date.now() < end) await Bun.sleep(25);
  return pred();
}

// 40 lines "line N". edit: new text by line number. top: lines before line 1.
function appText(edit: Record<number, string> = {}, top: string[] = []) {
  const lines = Array.from({ length: 40 }, (_, i) => edit[i + 1] ?? `line ${i + 1}`);
  return `${[...top, ...lines].join("\n")}\n`;
}

// A bare remote. Commits go through a temp index. The PR head is refs/pull-requests/2/from and feature. The target is main.
async function remoteRepo(root: string) {
  mkdirSync(root, { recursive: true });
  const empty = join(root, "author.gitconfig");
  writeFileSync(empty, "");
  const dir = join(root, "remote.git");
  const env = {
    ...gitEnv(empty),
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid",
    GIT_INDEX_FILE: join(root, "author.index"),
  };
  const g = async (args: string[], stdin?: string) => (await git(["--git-dir", dir, ...args], { env, stdin })).trim();
  await git(["init", "-q", "--bare", "--template=", dir], { env });
  let n = 0;
  async function commit(parent: string | null, files: Record<string, string>) {
    await g(parent ? ["read-tree", parent] : ["read-tree", "--empty"]);
    const info: string[] = [];
    for (const [path, text] of Object.entries(files)) {
      const f = join(root, `blob-${n++}`);
      writeFileSync(f, text);
      info.push(`100644 ${await g(["hash-object", "-w", "--no-filters", f])}\t${path}`);
    }
    await g(["update-index", "--index-info"], `${info.join("\n")}\n`);
    return g(["commit-tree", await g(["write-tree"]), ...(parent ? ["-p", parent] : []), "-m", "commit"]);
  }
  async function point(source: string, target: string) {
    for (const [ref, sha] of [
      ["refs/pull-requests/2/from", source],
      ["refs/heads/feature", source],
      ["refs/heads/main", target],
    ] as const)
      await g(["update-ref", ref, sha]);
  }
  const remote: GitRemote = { url: dir, sourceUrl: dir, sourceRef: "refs/heads/feature", targetRef: "refs/heads/main", fetchConfig: [] };
  return { commit, point, remote };
}

type Call = { argv: string[]; cwd: string; stdin: string; context: Record<string, string>; mcp: Record<string, { args: string[] }> };
const flag = (argv: string[], name: string) => argv[argv.indexOf(name) + 1] as string;
// The run kind of a CLI call, by its --json-schema shape.
const kindOf = (c: Call) => {
  const props = (JSON.parse(flag(c.argv, "--json-schema")) as { properties: Record<string, unknown> }).properties;
  return props.rechecked ? "recheck" : props.verdicts ? "verify" : props.earlier ? "rereview" : "review";
};
// The record of the fake CLI holds the servers of --mcp-config. The file goes away with the run folder.
const gitBase = (c: Call) => c.mcp["rl-git"]?.args.find((a) => a.startsWith("--base="));
const payload = (i: ReviewItemDto) => i.payload as ReplyPayload;
const carriedOf = (i: ReviewItemDto) => (i.payload as { carried?: Carried }).carried;

const finding = (line: number) => ({
  path: "src/app.ts",
  side: "new",
  line,
  lineEnd: null,
  anchorText: `line ${line} changed`,
  severity: "minor",
  category: "Correctness",
  body: `FINDING-CANARY-${line} Fix line ${line}.`,
  evidence: "",
  evidenceStatus: "code",
  confidence: "high",
  agent: null,
});
const LINES = [3, 10, 20, 30, 35];
const NONE = { read: [], skipped: [], unavailable: [], notChecked: [] };
const BASE_RESULT = { summary: "Five lines change.", risks: [], questions: [], coverage: NONE, findings: LINES.map(finding) };
const EMPTY = { summary: "Nothing new.", risks: [], questions: [], coverage: NONE, findings: [] };
const R = (id: number, verdict: string, reason = `Reason ${id}.`, reply = "") => ({ id, verdict, reason, reply });
const WITHDRAW = "I checked this again. `src/app.ts:3` already handles it. My earlier point was wrong. Thanks.";

async function setup(o: { recheck?: boolean; profiles?: ProfileInput[] } = { recheck: true }) {
  const root = mkdtempSync(join(tmpdir(), "rl-recheck-"));
  dirs.push(root);
  const r = await remoteRepo(join(root, "remote"));
  const base = await r.commit(null, { "src/app.ts": appText(), "README.md": "# Sample\n" });
  const target = await r.commit(base, { "docs/main.md": "main\n" });
  const edits = Object.fromEntries(LINES.map((l) => [l, `line ${l} changed`]));
  const s1 = await r.commit(base, { "src/app.ts": appText(edits) });
  // Two lines on top move every line down by 2. Line 20 goes back, so its finding loses its code.
  const s2 = await r.commit(s1, { "src/app.ts": appText({ ...edits, 20: "line 20" }, ["// header", "// more"]) });
  await r.point(s1, target);

  const runner = fakeRunner(root);
  let streams = 0;
  const stream = (structured: unknown) => claudeStream(root, `s${streams++}`, "claude-synthetic/review-flat.jsonl", structured);
  const limit = claudeStream(root, "limit", "claude-synthetic/usage-limit.jsonl");
  runner.write({ fixture: stream(BASE_RESULT) });

  const dir = join(root, "data");
  writeConfig(dir, {
    baseUrl: "http://127.0.0.1:9",
    userSlug: FAKE_USER,
    notifications: false,
    markAi: false,
    ...(o.profiles && { profiles: o.profiles }),
  });
  const secrets = createSecrets(null);
  await secrets.set(FAKE_TOKEN);
  const settings = createSettings({ dir, secrets });
  const db = settings.db() as Database;
  const live = createLive();
  const review = createReviewJobs({
    settings,
    live,
    dataDir: dir,
    runnerCommand: runner.command,
    gitRemote: async () => r.remote,
    listTools: stubListTools,
    ...(o.recheck !== undefined && { recheck: o.recheck }),
  });
  const app = createApp({ port: PORT, token: SESSION, live, settings, review });
  cleanup.unshift(async () => {
    await review.stop();
    db.close();
  });
  const { id: pr } = db
    .query(
      `INSERT INTO pull_request (project, repo, pr_id, title, description, author_slug, author_name, my_role, state, source_head, target_head,
        source_branch, target_branch, updated_date, on_dashboard, followed)
      VALUES ('PROJ', 'repo', 2, 'Title', 'Description', 'asmith', 'Alex Smith', 'REVIEWER', 'OPEN', $source, $target, 'feature', 'main',
        1000, 1, 1) RETURNING id`,
    )
    .get({ source: s1, target }) as { id: number };

  const json = async <T>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST") => {
    const res = await app.request(`${ORIGIN}${path}`, {
      method,
      headers: HEADERS,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as T };
  };
  const brief = (profile: string) => json(`/api/prs/${pr}/brief`, { note: "", profile }, "PUT");
  const start = async (kind: "review" | "rereview") => {
    const res = await json<RunDto>(`/api/prs/${pr}/${kind}`, {});
    expect(res.status).toBe(202);
    return res.body.id;
  };
  const finish = async (id: number) => {
    await review.wait();
    return (await json<RunDetail>(`/api/runs/${id}`)).body;
  };
  const run = async (kind: "review" | "rereview") => finish(await start(kind));
  // A sync after a push: the remote and the stored PR row get the new source head.
  const push = async (head: string) => {
    await r.point(head, target);
    db.query("UPDATE pull_request SET source_head = $head WHERE id = $pr").run({ head, pr });
  };
  const calls = () => readRecords<Call>(join(root, "calls.jsonl")).filter((c) => c.argv?.includes("-p"));

  const comment = (id: number, thread: number, author: string, at: number, resolved = 0) =>
    db
      .query(
        `INSERT INTO comment (pr, comment_id, version, parent_id, root_id, author_slug, author_name, text, thread_resolved, created_at, updated_at)
        VALUES ($pr, $id, 0, $parent, $root, $author, $author, 'Text.', $resolved, $at, $at)`,
      )
      .run({ pr, id, parent: id === thread ? null : thread, root: thread, author, resolved, at });
  // An inline post of one finding: the item becomes posted, a confirmed post holds it, and its root comment starts the thread.
  const post = (runId: number, item: number, thread: number, by: { author?: string; resolved?: number } = {}) => {
    db.query("UPDATE review_item SET status = 'posted' WHERE id = $id").run({ id: item });
    db.query(
      `INSERT INTO post (pr, run, kind, idem_key, body, destination_json, items_json, state, remote_id, remote_version, created_at, updated_at)
      VALUES ($pr, $run, 'inline', $key, 'Posted.', '{}', $items, 'confirmed', $root, 0, 1, 1)`,
    ).run({ pr, run: runId, key: `k${thread}`, items: JSON.stringify([{ id: item, revision: 0 }]), root: thread });
    comment(thread, thread, by.author ?? FAKE_USER, 5, by.resolved ?? 0);
  };
  // A completed review run at s1 that no CLI made, and its posted findings on line 3.
  const seedRun = () =>
    (
      db
        .query(
          `INSERT INTO review_run (pr, profile, note, idem_key, source_head, target_head, merge_base, status, started_at, finished_at)
          VALUES ($pr, 'general', '', 'seed', $s, $t, $base, 'completed', 1, 2) RETURNING id`,
        )
        .get({ pr, s: s1, t: target, base }) as { id: number }
    ).id;
  const anchor = { state: "exact", path: "src/app.ts", oldPath: null, line: 3, lineEnd: 3, excerpt: [] };
  const seedFinding = (runId: number, thread: number) => {
    const { id } = db
      .query(
        `INSERT INTO review_item (run, kind, payload_json, body, path, side, line, line_end, anchor_state, excerpt_json)
        VALUES ($run, 'finding', $payload, $body, 'src/app.ts', 'new', 3, 3, 'exact', '[]') RETURNING id`,
      )
      .get({ run: runId, payload: JSON.stringify({ ...finding(3), anchor }), body: `Seeded for thread ${thread}.` }) as { id: number };
    post(runId, id, thread);
    return id;
  };
  // A reply draft in a thread. The default is an untouched draft of a reply run.
  const draft = (runId: number, thread: number, d: { status?: string; edited?: number; payload?: Partial<ReplyPayload> } = {}) =>
    (
      db
        .query(
          `INSERT INTO review_item (run, kind, payload_json, body, status, thread, edited) VALUES ($run, 'reply', $payload, 'Seeded draft.',
            $status, $thread, $edited) RETURNING id`,
        )
        .get({
          run: runId,
          payload: JSON.stringify({
            thread,
            action: "reply",
            body: "Seeded draft.",
            reason: "R.",
            evidenceStatus: "code",
            replyTo: thread,
            origin: "reply",
            ...d.payload,
          }),
          status: d.status ?? "new",
          thread,
          edited: d.edited ?? 0,
        }) as { id: number }
    ).id;
  const item = (id: number) => {
    const r2 = db.query("SELECT status, edited, revision, payload_json FROM review_item WHERE id = $id").get({ id }) as {
      status: string;
      edited: number;
      revision: number;
      payload_json: string;
    };
    return { status: r2.status, edited: r2.edited, revision: r2.revision, payload: JSON.parse(r2.payload_json) as ReplyPayload };
  };
  return {
    root,
    base,
    target,
    s1,
    s2,
    db,
    pr,
    runner,
    stream,
    limit,
    json,
    brief,
    start,
    finish,
    run,
    push,
    calls,
    comment,
    post,
    seedRun,
    seedFinding,
    draft,
    item,
  };
}

const replies = (d: RunDetail) => d.items.filter((i) => i.kind === "reply");

describe("the gate of the re-check phase", () => {
  test(
    "RECHECK_POSTED is on after Gate U-RK1 and Gate G-RK3: a run without the option runs the re-check and makes a proposal",
    async () => {
      expect(RECHECK_POSTED).toBe(true);
      const h = await setup({});
      const base = await h.run("review");
      const first = base.items[0] as ReviewItemDto;
      h.post(base.run.id, first.id, 9001);
      h.runner.write({ fixture: h.stream(EMPTY), recheck: { rechecked: [R(first.id, "invalid", "R.", WITHDRAW)] } });
      const d = await h.run("review");
      expect(h.calls().map(kindOf)).toContain("recheck");
      expect(d.run.status).toBe("completed");
      expect(replies(d).map((i) => [payload(i).thread, payload(i).recheck?.verdict])).toEqual([[9001, "invalid"]]);
      expect(d.run.summary?.phases?.map((p) => p.name)).toEqual(["recheck", "find"]);
    },
    SLOW,
  );
  test(
    "recheck: false turns the phase off: the run starts no re-check and makes no proposal",
    async () => {
      const h = await setup({ recheck: false });
      const base = await h.run("review");
      const first = base.items[0] as ReviewItemDto;
      h.post(base.run.id, first.id, 9001);
      h.runner.write({ fixture: h.stream(EMPTY), recheck: { rechecked: [R(first.id, "invalid", "R.", WITHDRAW)] } });
      const d = await h.run("review");
      expect(h.calls().map(kindOf)).not.toContain("recheck");
      expect([d.run.status, replies(d)]).toEqual(["completed", []]);
      expect(d.run.summary?.phases?.map((p) => p.name)).toEqual(["find"]);
    },
    SLOW,
  );
});

describe("the re-check phase of a review run", () => {
  test(
    "a plain review on the same head: invalid gives a reply draft with resolve; an answered thread goes to questions.md only; fixed without a newer commit stays open",
    async () => {
      const h = await setup();
      const base = await h.run("review");
      const at = (line: number) => base.items.find((i) => i.kind === "finding" && i.anchor?.line === line) as ReviewItemDto;
      const run = base.run.id;
      // 9001 has no answer. Another person answered 9002. The user wrote the newest message of 9003.
      h.post(run, at(3).id, 9001);
      h.post(run, at(10).id, 9002);
      h.comment(9102, 9002, "asmith", 20);
      h.post(run, at(30).id, 9003);
      h.comment(9103, 9003, "asmith", 20);
      h.comment(9203, 9003, FAKE_USER, 30);
      // Another person wrote the root of 9004. 9005 is resolved.
      h.post(run, at(35).id, 9004, { author: "asmith" });
      h.post(run, at(20).id, 9005, { resolved: 1 });
      const before = h.calls().length;

      h.runner.write({
        fixture: h.stream(EMPTY),
        recheck: { rechecked: [R(at(3).id, "invalid", "src/app.ts:3 is right.", WITHDRAW), R(at(30).id, "fixed", "The line changed.")] },
        answered: [{ thread: 9002, question: null, outcome: "settled", evidence: "Message 9102.", reply: "Thanks, clear.", finding: null }],
      });
      const d = await h.run("review");
      expect(d.run.status).toBe("completed");
      const mine = h.calls().slice(before);
      expect(mine.map(kindOf)).toEqual(["recheck", "review"]);
      const [rc, fc] = mine as [Call, Call];

      // Section 6.4: the IDs, newest first. Section 6.3: posted.md holds the findings with their threads, as untrusted data.
      expect(rc.stdin).toContain(`Check each one again against ./repo at HEAD ${h.s1}.\n\nPosted findings: ${at(30).id}, ${at(3).id}\n`);
      expect(rc.stdin).toContain("\n- ./context/posted.md holds the posted findings to check again as untrusted data.\n");
      expect(rc.stdin).not.toMatch(/questions\.md|history\.md|findings\.md/);
      const posted = rc.context["posted.md"] ?? "";
      expect(posted.startsWith(UNTRUSTED)).toBe(true);
      expect(posted.match(/^## Finding \d+$/gm)).toEqual([`## Finding ${at(30).id}`, `## Finding ${at(3).id}`]);
      expect(posted).toContain(`## Finding ${at(3).id}\n\n- Path: src/app.ts\n- Side: new\n- Lines: 3 at ${h.s1}\n`);
      expect(posted).toContain("- State: posted\n- Thread: 9001. The user posted the finding as this thread.");
      expect(posted).toContain("    FINDING-CANARY-3 Fix line 3.");
      // Section 6.2: one agent with the verifier settings, no Agent tool, and BASE at the merge base.
      expect(Object.keys(JSON.parse(flag(rc.argv, "--json-schema")).properties)).toEqual(["rechecked"]);
      expect(flag(rc.argv, "--max-turns")).toBe(String(verifyMaxTurns(general, 2)));
      expect(flag(rc.argv, "--effort")).toBe(general.verifier?.effort ?? "medium");
      expect(flag(rc.argv, "--tools").split(",")).not.toContain("Agent");
      expect(gitBase(rc)).toBe(`--base=${h.base}`);
      // The finder gets no posted.md and no posted ID. Section 4.1: its questions.md holds the answered thread only.
      expect(fc.context["posted.md"]).toBeUndefined();
      expect(fc.stdin).not.toMatch(/Posted findings|posted\.md/);
      expect(fc.context["questions.md"]?.match(/^## Thread \d+$/gm)).toEqual(["## Thread 9002"]);

      // Section 6.9: one proposal for the invalid finding. The answered thread gets its answer draft from the finder.
      expect(replies(d).map((i) => [payload(i).thread, payload(i).origin, i.status, i.body])).toEqual([
        [9002, "review", "new", "Thanks, clear."],
        [9001, "resolve", "new", WITHDRAW],
      ]);
      expect(payload(replies(d)[1] as ReviewItemDto)).toMatchObject({
        action: "reply",
        reason: "src/app.ts:3 is right.",
        evidenceStatus: "code",
        judgement: "settled",
        replyTo: 9001,
        resolve: true,
        resolveEvidence: "src/app.ts:3 is right.",
        resolveTick: true,
        threadOpen: true,
        recheck: { verdict: "invalid" },
      });
      // Section 6.7: the post anchors at the run head, so no commit came after it.
      expect(d.run.summary?.coverage.notChecked).toContain(`Posted finding ${at(30).id}: fixed changed to open. ${NO_NEWER_COMMIT}`);
      expect(d.run.status).toBe("completed");

      // Section 6.10: the phase has its own usage, and the run usage holds it. Its events sort before the finder events.
      const phases = d.run.summary?.phases ?? [];
      expect(phases.map((p) => [p.name, p.failed])).toEqual([
        ["recheck", undefined],
        ["find", undefined],
      ]);
      expect(phases[0]?.usage?.turns).toBeGreaterThan(0);
      expect(d.run.usage?.turns).toBe(phases.reduce((n, p) => n + (p.usage?.turns ?? 0), 0));
      const own = d.events.filter((e) => e.id.startsWith("recheck:"));
      expect(own.length).toBeGreaterThan(0);
      expect(own.every((e) => e.seq < 0)).toBe(true);
      expect(d.events.filter((e) => !e.id.startsWith("recheck:")).every((e) => e.seq >= 0)).toBe(true);

      // The user accepts the proposal: the plan posts the reply and resolves the thread after it.
      const proposal = replies(d)[1] as ReviewItemDto;
      expect((await h.json(`/api/items/${proposal.id}`, { action: "accept", revision: proposal.revision })).status).toBe(200);
      const plan = (await h.json<PostPlanDto>(`/api/prs/${h.pr}/post-plan`)).body.posts;
      expect(plan.map((p) => [p.destination, p.body, p.resolve])).toEqual([[{ kind: "reply", parentId: 9001 }, WITHDRAW, 9001]]);
    },
    SLOW,
  );

  test(
    "a re-review: the finder gets only its carried findings; fixed gives the app text with the head commit; outdated gives an unticked resolve proposal",
    async () => {
      const h = await setup();
      const base = await h.run("review");
      const at = (line: number) => base.items.find((i) => i.kind === "finding" && i.anchor?.line === line) as ReviewItemDto;
      h.post(base.run.id, at(3).id, 9001);
      h.post(base.run.id, at(20).id, 9003);
      h.post(base.run.id, at(30).id, 9004);
      await h.push(h.s2);
      const before = h.calls().length;
      const open = (line: number) => ({ id: at(line).id, status: "open", reason: "Still there.", path: null, line: null });
      h.runner.write({
        fixture: h.stream(EMPTY),
        rereview: { ...EMPTY, earlier: [open(10), open(35)] },
        recheck: {
          rechecked: [
            R(at(3).id, "fixed", "src/app.ts:5 has the fix."),
            R(at(20).id, "open"),
            R(at(30).id, "outdated", "The loop is gone."),
          ],
        },
      });
      const d = await h.run("rereview");
      expect(d.run.status).toBe("completed");
      const mine = h.calls().slice(before);
      expect(mine.map(kindOf).slice(0, 2)).toEqual(["recheck", "rereview"]);
      const [rc, fc] = mine as [Call, Call];
      // Section 6.1: the posted findings left the finder. Section 6.2: BASE of the re-check is the merge base, not the range base.
      expect(fc.stdin).toContain(`Earlier findings: ${at(10).id}, ${at(35).id}\n`);
      expect(fc.stdin).not.toContain("Posted findings");
      expect(fc.context["findings.md"]?.match(/^## Finding \d+$/gm)).toEqual([`## Finding ${at(10).id}`, `## Finding ${at(35).id}`]);
      expect(fc.context["posted.md"]).toBeUndefined();
      expect([gitBase(rc), gitBase(fc)]).toEqual([`--base=${h.base}`, `--base=${h.s1}`]);
      expect(rc.stdin).toContain(`Posted findings: ${at(30).id}, ${at(20).id}, ${at(3).id}\n`);
      expect(rc.stdin).toContain("BASE the merge base");
      expect(rc.context["posted.md"]).toContain(`- Lines: 3 at ${h.s1}\n`);

      // Q2 (b): the app writes the reply of a fixed finding. Q3 (a): an outdated finding gets a resolve proposal with the box unticked.
      const byThread = new Map(replies(d).map((i) => [payload(i).thread, i]));
      expect([...byThread.keys()].sort()).toEqual([9001, 9004]);
      const fixed = byThread.get(9001) as ReviewItemDto;
      expect([fixed.status, fixed.body]).toEqual(["new", `Fixed at ${h.s2.slice(0, 7)}. Thanks.`]);
      expect(payload(fixed)).toMatchObject({
        action: "reply",
        judgement: "settled",
        replyTo: 9001,
        resolve: true,
        resolveEvidence: "src/app.ts:5 has the fix.",
        resolveTick: true,
        origin: "resolve",
        recheck: { verdict: "fixed" },
      });
      const outdated = byThread.get(9004) as ReviewItemDto;
      expect([outdated.status, outdated.body]).toEqual(["new", ""]);
      expect(payload(outdated)).toMatchObject({
        action: "none",
        judgement: null,
        resolve: true,
        resolveEvidence: "The loop is gone.",
        resolveTick: false,
        origin: "resolve",
        recheck: { verdict: "outdated" },
      });
      // Section 6.7: line 20 went back, so its quote is not at the head. The open verdict stays and makes no proposal.
      expect(d.run.summary?.coverage.notChecked.filter((l) => l.startsWith("Posted finding"))).toEqual([]);
      // The posted findings keep their status. Only the carried ones get a copy.
      expect(d.items.filter((i) => i.kind === "finding").map((i) => carriedOf(i)?.from)).toEqual([at(10).id, at(35).id]);
      expect(d.run.summary?.phases?.map((p) => p.name).slice(0, 2)).toEqual(["recheck", "find"]);

      // The user accepts the fixed proposal. An outdated proposal has no text, so it needs its tick before the accept.
      const act = (it: ReviewItemDto, body: object) => h.json<ReviewItemDto & { error?: string }>(`/api/items/${it.id}`, body);
      expect((await act(fixed, { action: "accept", revision: fixed.revision })).body.status).toBe("accepted");
      const refused = await act(outdated, { action: "accept", revision: outdated.revision });
      expect([refused.status, refused.body.error]).toEqual([400, "Write the reply first, or tick Resolve after posting."]);
      const ticked = (await act(outdated, { action: "resolve", revision: outdated.revision, resolve: true })).body;
      expect(payload(ticked).resolveTick).toBe(true);
      expect((await act(outdated, { action: "accept", revision: ticked.revision })).body.status).toBe("accepted");
      const plan = (await h.json<PostPlanDto>(`/api/prs/${h.pr}/post-plan`)).body.posts;
      expect(plan.map((p) => [p.destination, p.body, p.resolve])).toEqual([
        [{ kind: "reply", parentId: 9004 }, "", 9004],
        [{ kind: "reply", parentId: 9001 }, `Fixed at ${h.s2.slice(0, 7)}. Thanks.`, 9001],
      ]);
    },
    SLOW,
  );

  test(
    "a quote with one edited word stays open and makes no proposal; an untouched card of the old rule ends, a touched one stays",
    async () => {
      const h = await setup();
      const seed = h.seedRun();
      const card: Partial<ReplyPayload> = {
        origin: "resolve",
        action: "none",
        body: "",
        resolve: true,
        resolveEvidence: CODE_GONE,
        resolveTick: false,
        recheck: { verdict: "outdated" },
      };
      const findings = [201, 202, 203, 204, 205].map((t) => h.seedFinding(seed, t)) as [number, number, number, number, number];
      // The file has "line 3 changed".
      h.db
        .query("UPDATE review_item SET payload_json = json_set(payload_json, '$.anchorText', 'line 3 was changed') WHERE run = $seed")
        .run({ seed });
      const untouched = h.draft(seed, 201, { payload: card });
      const accepted = h.draft(seed, 202, { status: "accepted", payload: card });
      const edited = h.draft(seed, 203, { edited: 1, payload: card });
      const [a, b, c, missing, fixed] = findings;
      h.runner.write({
        fixture: h.stream(EMPTY),
        recheck: { rechecked: [R(a, "open"), R(b, "open"), R(c, "open"), R(fixed, "fixed")] },
      });
      const d = await h.run("review");
      expect(d.run.status).toBe("completed");
      expect(replies(d)).toEqual([]);
      expect(h.item(untouched)).toMatchObject({ status: "discarded", payload: { discardedBy: "ai" } });
      expect(h.item(accepted)).toMatchObject({ status: "accepted", revision: 0 });
      expect(h.item(edited)).toMatchObject({ status: "new", edited: 1, revision: 0 });
      expect(d.run.summary?.coverage.notChecked.filter((l) => l.startsWith("Posted finding")).sort()).toEqual([
        `Posted finding ${missing} has no re-check entry. It stays open.`,
        `Posted finding ${fixed}: fixed changed to open. ${NO_NEWER_COMMIT}`,
      ]);
    },
    SLOW,
  );

  test(
    "Keep open writes no post; the same head gives no second outdated proposal; a later fixed proposes, and so does outdated at a new head",
    async () => {
      const h = await setup();
      const seed = h.seedRun();
      const [a, b, c] = [301, 302, 303].map((t) => h.seedFinding(seed, t)) as [number, number, number];
      // A decline of another proposal blocks every later one.
      h.draft(seed, 303, { status: "discarded", payload: { origin: "resolve", recheck: { verdict: "fixed" }, discardedBy: "user" } });
      // A card from before the payload held the checked head: the run of the card gives it.
      const old = {
        origin: "resolve",
        action: "none",
        body: "",
        resolve: true,
        resolveTick: false,
        recheck: { verdict: "outdated" },
      } as const;
      h.draft(seed, 302, { status: "discarded", payload: { ...old, discardedBy: "user" } });
      const verdicts = async (va: string, vb: string) => {
        h.runner.write({
          fixture: h.stream(EMPTY),
          rereview: { ...EMPTY, earlier: [] },
          recheck: { rechecked: [R(a, va), R(b, vb), R(c, "outdated")] },
        });
        return replies(await h.run("review")).map((i) => [payload(i).thread, payload(i).recheck]);
      };
      expect(await verdicts("outdated", "outdated")).toEqual([[301, { verdict: "outdated", head: h.s1 }]]);
      const posts = () => (h.db.query("SELECT COUNT(*) AS n FROM post").get() as { n: number }).n;
      const before = posts();
      const [card] = (await h.json<ReviewItemDto[]>(`/api/prs/${h.pr}/reply-drafts`)).body.filter((i) => payload(i).thread === 301);
      if (!card) throw new Error("a card on thread 301 expected");
      const act = (action: string, revision: number) => h.json<ReviewItemDto>(`/api/items/${card.id}`, { action, revision });
      const kept = await act("discard", card.revision);
      expect([kept.status, kept.body.status]).toEqual([200, "discarded"]);
      expect(posts()).toBe(before);
      expect((await h.json<PostPlanDto>(`/api/prs/${h.pr}/post-plan`)).body.posts).toEqual([]);
      expect(await verdicts("outdated", "outdated")).toEqual([]);
      await h.push(h.s2);
      const at2 = { head: h.s2 };
      expect((await verdicts("fixed", "outdated")).sort()).toEqual([
        [301, { verdict: "fixed", ...at2 }],
        [302, { verdict: "outdated", ...at2 }],
      ]);
    },
    SLOW,
  );

  test(
    "table 4.3, row by row: the current draft of each thread decides what an open and a closing verdict write",
    async () => {
      const h = await setup();
      const seed = h.seedRun();
      const proposal = { origin: "resolve", action: "none", body: "", resolve: true, resolveTick: true } as const;
      // One thread per cell: [thread, the draft at the start, the verdict].
      const cells: [number, Parameters<typeof h.draft>[2] | null, "open" | "invalid"][] = [
        [101, null, "open"],
        [102, null, "invalid"],
        [103, { payload: proposal }, "open"],
        [104, { payload: proposal }, "invalid"],
        [105, {}, "open"],
        [106, {}, "invalid"],
        [107, { status: "accepted" }, "open"],
        [108, { edited: 1 }, "invalid"],
        [109, { status: "discarded", payload: { discardedBy: "user" } }, "open"],
        [110, { status: "discarded" }, "invalid"],
        [111, { status: "posted" }, "open"],
        [112, { status: "posted" }, "invalid"],
        // Row 7 and section 4.1 at the run end: these threads change while the finder runs.
        [113, null, "invalid"],
        [114, null, "invalid"],
        [116, null, "invalid"],
        // A proposal that an earlier open verdict ended is no decline of the user.
        [115, { status: "discarded", payload: { ...proposal, discardedBy: "ai" } }, "invalid"],
      ];
      const ids = new Map<number, { finding: number; draft: number | null }>();
      for (const [thread, d] of cells)
        ids.set(thread, { finding: h.seedFinding(seed, thread), draft: d ? h.draft(seed, thread, d) : null });
      const draftOf = (thread: number) => h.item(ids.get(thread)?.draft as number);

      h.runner.write({
        fixture: h.stream(EMPTY),
        recheck: {
          rechecked: cells.map(([thread, , v]) =>
            R(ids.get(thread)?.finding as number, v, `Proof ${thread}.`, v === "invalid" ? WITHDRAW : ""),
          ),
        },
        bySchema: { review: { waitFile: "go" } },
      });
      const id = await h.start("review");
      expect(await waitFor(() => h.calls().map(kindOf).includes("review"))).toBe(true);
      h.db.query("UPDATE comment SET thread_resolved = 1 WHERE pr = $pr AND comment_id = 113").run({ pr: h.pr });
      h.db.query("UPDATE comment SET tombstoned_at = 9 WHERE pr = $pr AND comment_id = 114").run({ pr: h.pr });
      h.comment(1160, 116, "asmith", 40);
      writeFileSync(join(h.root, "go"), "");
      const d = await h.finish(id);
      expect(d.run.status).toBe("completed");

      // The new proposals, newest finding first: a proposal that the re-check itself ended, a posted draft, an untouched proposal, and
      // no draft.
      expect(replies(d).map((i) => [payload(i).thread, i.status, i.body, payload(i).recheck?.verdict])).toEqual(
        [115, 112, 104, 102].map((t) => [t, "new", WITHDRAW, "invalid"]),
      );
      // Row 2: an open verdict ends an untouched proposal, as the AI. A closing verdict replaces it.
      expect(draftOf(103)).toMatchObject({ status: "discarded", revision: 1, payload: { discardedBy: "ai" } });
      expect(draftOf(104).status).toBe("discarded");
      expect(draftOf(104).payload.discardedBy).toBeUndefined();
      // Rows 3 to 6: every other draft stays as it is.
      for (const t of [105, 106, 108]) expect([t, draftOf(t).status, draftOf(t).revision]).toEqual([t, "new", 0]);
      expect([draftOf(107).status, draftOf(109).status, draftOf(110).status]).toEqual(["accepted", "discarded", "discarded"]);
      expect([draftOf(111).status, draftOf(112).status, draftOf(115).status]).toEqual(["posted", "posted", "discarded"]);
      // The coverage lines: a kept draft of a higher writer, and the drafts that the user touched.
      expect(d.run.summary?.coverage.skipped).toEqual([keptText(108), stillOpenText(107), keptText(106)]);
      expect(d.run.summary?.coverage.notChecked.filter((l) => /re-check|Posted finding/.test(l))).toEqual([]);

      // A second run with open verdicts ends the untouched proposals of the first run. An accepted one stays, with a line.
      const made = (thread: number) => replies(d).find((i) => payload(i).thread === thread) as ReviewItemDto;
      const [p102, p104] = [made(102), made(104)];
      expect((await h.json(`/api/items/${p104.id}`, { action: "accept", revision: p104.revision })).status).toBe(200);
      h.runner.write({ fixture: h.stream(EMPTY) });
      const again = await h.run("review");
      expect(replies(again)).toEqual([]);
      expect(h.item(p102.id)).toMatchObject({ status: "discarded", payload: { discardedBy: "ai" } });
      expect(h.item(p104.id).status).toBe("accepted");
      expect(again.run.summary?.coverage.skipped).toContain(stillOpenText(104));
    },
    SLOW,
  );

  test(
    "a failed phase leaves one coverage line and the review goes on; a cancel during the phase stores nothing",
    async () => {
      const h = await setup();
      const base = await h.run("review");
      const first = base.items[0] as ReviewItemDto;
      h.post(base.run.id, first.id, 9001);
      const line = (kind: string) => `The re-check of 1 posted finding did not finish: ${kind}. It made no proposal.`;

      // A result that does not match the schema.
      let before = h.calls().length;
      h.runner.write({ fixture: h.stream(BASE_RESULT), recheck: { rechecked: "bad" } });
      const schema = await h.run("review");
      expect(h.calls().slice(before).map(kindOf)).toEqual(["recheck", "review", "verify"]);
      expect([schema.run.status, replies(schema)]).toEqual(["completed", []]);
      expect(schema.run.summary?.coverage.notChecked).toContain(line("schema"));
      expect(schema.items.filter((i) => i.kind === "finding").length).toBeGreaterThan(0);
      expect(schema.run.summary?.phases?.map((p) => [p.name, p.failed])).toEqual([
        ["recheck", "schema"],
        ["find", undefined],
        ["check", undefined],
      ]);

      // A CLI error of the phase only.
      before = h.calls().length;
      h.runner.write({ fixture: h.stream(EMPTY), bySchema: { recheck: { fixture: h.limit } } });
      const limit = await h.run("review");
      expect(h.calls().slice(before).map(kindOf)).toEqual(["recheck", "review"]);
      expect([limit.run.status, replies(limit)]).toEqual(["completed", []]);
      expect(limit.run.summary?.coverage.notChecked).toContain(line("usage_limit"));
      expect(limit.run.summary?.phases?.[0]).toMatchObject({ name: "recheck", failed: "usage_limit" });

      // Cancel while the phase runs: the finder never starts.
      before = h.calls().length;
      h.runner.write({
        fixture: h.stream(EMPTY),
        recheck: { rechecked: [R(first.id, "invalid", "R.", WITHDRAW)] },
        bySchema: { recheck: { hang: true } },
      });
      const id = await h.start("review");
      expect(await waitFor(() => h.calls().length === before + 1)).toBe(true);
      expect((await h.json<RunDetail>(`/api/runs/${id}`)).body.run.phase).toBe("rechecking");
      expect((await h.json(`/api/runs/${id}/cancel`, {})).status).toBe(202);
      const cancelled = await h.finish(id);
      expect([cancelled.run.status, cancelled.items]).toEqual(["cancelled", []]);
      expect(h.calls().slice(before).map(kindOf)).toEqual(["recheck"]);
      expect((await h.json<ReviewItemDto[]>(`/api/prs/${h.pr}/reply-drafts`)).body).toEqual([]);
    },
    SLOW,
  );

  test(
    "the variant twice runs one phase: one re-check call in the first run folder, and no posted.md in either finder",
    async () => {
      const h = await setup({ recheck: true, profiles: [general, { ...general, id: "twice", name: "Twice", variants: ["twice"] }] });
      await h.brief("general");
      const base = await h.run("review");
      const first = base.items[0] as ReviewItemDto;
      h.post(base.run.id, first.id, 9001);
      await h.brief("twice");
      const before = h.calls().length;
      h.runner.write({
        fixture: h.stream(EMPTY),
        recheck: { rechecked: [R(first.id, "invalid", "R.", WITHDRAW)] },
      });
      const d = await h.run("review");
      expect(d.run.status).toBe("completed");
      const mine = h.calls().slice(before);
      expect(mine.map(kindOf)).toEqual(["recheck", "review", "review"]);
      // advisor.md: the finders, the check, and the re-check of the shipped profile get no advisor.
      expect(h.calls().map(kindOf)).toContain("verify");
      expect([general.advisor, h.calls().filter((c) => c.argv.includes("--advisor"))]).toEqual(["fable", []]);
      const [rc, ...finders] = mine as [Call, Call, Call];
      expect(basename(dirname(rc.cwd))).toBe(String(d.run.id));
      expect(finders.map((c) => basename(dirname(c.cwd))).sort()).toEqual([String(d.run.id), `${d.run.id}-2`]);
      for (const c of finders) expect(c.context["posted.md"]).toBeUndefined();
      expect(replies(d).map((i) => [payload(i).thread, i.body])).toEqual([[9001, WITHDRAW]]);
      expect(d.run.summary?.phases?.filter((p) => p.name === "recheck")).toHaveLength(1);
    },
    SLOW,
  );

  test(
    "MAX_EARLIER caps the phase: the newest findings get the re-check, and one coverage line counts the rest",
    async () => {
      const h = await setup();
      const seed = h.seedRun();
      const all = Array.from({ length: MAX_EARLIER + 2 }, (_, k) => h.seedFinding(seed, 2000 + k));
      h.runner.write({ fixture: h.stream(EMPTY) });
      const d = await h.run("review");
      const rc = h.calls().find((c) => kindOf(c) === "recheck") as Call;
      const asked = (rc.stdin.match(/^Posted findings: (.*)$/m)?.[1] ?? "").split(", ").map(Number);
      expect(asked).toEqual(all.slice(2).reverse());
      expect(flag(rc.argv, "--max-turns")).toBe(String(verifyMaxTurns(general, MAX_EARLIER)));
      expect(d.run.summary?.coverage.notChecked).toContain(
        `2 older posted findings got no re-check. One run checks at most ${MAX_EARLIER}.`,
      );
      expect(replies(d)).toEqual([]);
    },
    SLOW,
  );
});

// docs/plans/review-v2/suggested-checks.md section 10, criterion 5: each run of a PR reads the kept checks as it reads "Extra text".
describe("the kept checks in the other runs of a pull request", () => {
  test(
    "the re-check, the re-review, and the ask, explain, reply, talk, describe, and fix runs get the section, and no suggestion",
    async () => {
      const h = await setup();
      const ids = seedChecks(h.db);
      const base = await h.run("review");
      const [first, second] = base.items as [ReviewItemDto, ReviewItemDto];
      h.post(base.run.id, first.id, 9001);
      const pr = `/api/prs/${h.pr}`;
      const seen: [string, string[]][] = [];
      const runs = async (name: string, path: string, body: unknown = {}) => {
        const before = h.calls().length;
        const r = await h.json<RunDto>(path, body);
        expect([name, r.status]).toEqual([name, 202]);
        const d = await h.finish(r.body.id);
        const mine = h.calls().slice(before);
        expect(mine.length).toBeGreaterThan(0);
        for (const c of mine) {
          // The check, the re-check, and the main call of each run.
          expect(c.stdin).toContain(`\n${CHECKS_SECTION}`);
          expect(c.stdin).not.toMatch(NOT_IN_USE);
        }
        expect(d.run.instructions?.checks).toEqual(ids);
        seen.push([d.run.kind, mine.map(kindOf)]);
      };
      h.runner.write({ fixture: h.stream(EMPTY), recheck: { rechecked: [R(first.id, "open")] } });
      await runs("review", `${pr}/review`);
      await h.push(h.s2);
      await runs("rereview", `${pr}/rereview`);
      await runs("ask", `${pr}/ask`, { question: "Why?" });
      await runs("explain", `${pr}/explain`);
      await runs("discuss", `/api/items/${second.id}/discuss`, { message: "Why?", revision: 0 });
      // The user's own PR, with a comment of another person.
      h.db.query("UPDATE pull_request SET author_slug = $me, my_role = 'AUTHOR' WHERE id = $pr").run({ me: FAKE_USER, pr: h.pr });
      h.comment(9500, 9500, "asmith", 50);
      await runs("reply", `${pr}/reply-run`, { threads: [9500] });
      await runs("describe", `${pr}/describe`);
      await runs("fix", `${pr}/fix-run`, { threads: [9500] });
      expect(seen.map(([kind]) => kind)).toEqual(["review", "review", "ask", "explain", "discuss", "reply", "describe", "fix"]);
      expect(seen[0]?.[1]).toContain("recheck");
      expect(seen[1]?.[1]).toContain("rereview");
    },
    SLOW,
  );
});
