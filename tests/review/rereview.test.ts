// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Plan r2 S-RR: re-review with the fake CLI and temp git repositories. No test starts the real CLI or reaches a forge.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createApp } from "../../src/server/app";
import { writeConfig } from "../../src/server/config";
import { createLive } from "../../src/server/live";
import { earlierItem, HISTORY_REJECTED_BYTES, rejectedFile } from "../../src/server/review/context-files";
import { parseDiff } from "../../src/server/review/diffmap";
import { git, gitEnv } from "../../src/server/review/git";
import { gitMcpServer } from "../../src/server/review/git-mcp";
import { createReviewJobs, type ItemRow } from "../../src/server/review/jobs";
import { carryOver } from "../../src/server/review/rereview";
import { CODE_GONE, NO_VERDICT, validateEarlier } from "../../src/server/review/validate";
import { cachePath, type GitRemote, prepareWorkspace, UNTRUSTED } from "../../src/server/review/workspace";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import type {
  AskDto,
  DiscussTurnDto,
  PostPlanDto,
  ReviewItemDto,
  RunConflict,
  RunDetail,
  RunDto,
  RunSlotsDto,
  RunWaitDto,
} from "../../src/shared/dto";
import { type Carried, type EarlierVerdict, type Finding, MAX_EARLIER, type ReplyPayload } from "../../src/shared/review";
import type { PullRequest } from "../../src/shared/types";
import { FAKE_TOKEN, FAKE_USER } from "../support/fake-bitbucket";
import { readRecords } from "../support/fake-claude";
import { claudeStream, fakeRunner, stubListTools } from "../support/review-fixture";

process.env.REVIEW_LOOP_SECRETS = "memory";
const SLOW = 120_000;
const PORT = 7317;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const SESSION = "s".repeat(64);
const HEADERS = { host: `127.0.0.1:${PORT}`, origin: ORIGIN, "x-rl-session": SESSION, "content-type": "application/json" };
const NEW_FILE = "export const x = 1;\n";
const MAIN = resolve(import.meta.dir, "../../src/server/main.ts");

const dirs: string[] = [];
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

function temp() {
  const d = mkdtempSync(join(tmpdir(), "rl-srr-"));
  dirs.push(d);
  return d;
}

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

// A bare remote. Commits go through a temp index. files: the text of a path, or null to remove it. The first parent gives the start tree.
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
  async function commit(parents: string[], files: Record<string, string | null>, msg = "commit") {
    await g(parents[0] ? ["read-tree", parents[0]] : ["read-tree", "--empty"]);
    const info: string[] = [];
    for (const [path, text] of Object.entries(files)) {
      if (text === null) {
        info.push(`0 ${"0".repeat(40)}\t${path}`);
        continue;
      }
      const f = join(root, `blob-${n++}`);
      writeFileSync(f, text);
      info.push(`100644 ${await g(["hash-object", "-w", "--no-filters", f])}\t${path}`);
    }
    if (info.length) await g(["update-index", "--index-info"], `${info.join("\n")}\n`);
    return g(["commit-tree", await g(["write-tree"]), ...parents.flatMap((p) => ["-p", p]), "-m", msg]);
  }
  // The PR head is refs/pull-requests/2/from and feature. The target is main.
  async function point(source: string, target: string) {
    for (const [ref, sha] of [
      ["refs/pull-requests/2/from", source],
      ["refs/heads/feature", source],
      ["refs/heads/main", target],
    ] as const)
      await g(["update-ref", ref, sha]);
  }
  const remote: GitRemote = { url: dir, sourceUrl: dir, sourceRef: "refs/heads/feature", targetRef: "refs/heads/main", fetchConfig: [] };
  return { commit, point, remote, env };
}

type Remote = Awaited<ReturnType<typeof remoteRepo>>;

const prAt = (sourceHead: string, targetHead: string): PullRequest => ({
  ref: { project: "PROJ", repo: "repo", id: 2 },
  version: 0,
  title: "t",
  state: "OPEN",
  author: { slug: "a", name: "A", login: "a" },
  reviewers: [],
  sourceHead,
  targetHead,
  sourceBranch: "feature",
  targetBranch: "main",
  updatedDate: 0,
});

let wsRuns = 0;
// One workspace at the given heads: its range, the changed files and the patch of BASE..HEAD as git_diff reads them, and the files of the validator diff.
async function workspace(root: string, r: Remote, source: string, target: string, since?: string) {
  await r.point(source, target);
  const ws = await prepareWorkspace({
    dataDir: join(root, "data"),
    runId: String(++wsRuns),
    pr: prAt(source, target),
    comments: [],
    remote: r.remote,
    ...(since !== undefined && { since }),
  });
  const range = (args: string[]) =>
    git([`--git-dir=${ws.cache}`, "diff", "-M", ...args, ws.rangeBase, ws.sourceHead], { env: gitEnv("/dev/null") });
  try {
    expect(existsSync(join(ws.context, "changes.patch")) || existsSync(join(ws.context, "files.txt"))).toBe(false);
    return {
      rangeBase: ws.rangeBase,
      mergeBase: ws.mergeBase,
      files: (await range(["--name-status"])).split("\n").filter(Boolean),
      patch: await range([]),
      validator: parseDiff(ws.diff).map((f) => f.path ?? f.oldPath),
    };
  } finally {
    await ws.remove();
  }
}

describe("range base", () => {
  test(
    "fast-forward: BASE..HEAD holds only the new commit, the validator diff the full change",
    async () => {
      const root = temp();
      const r = await remoteRepo(join(root, "remote"));
      const base = await r.commit([], { "src/app.ts": appText(), "README.md": "# Sample\n" });
      const target = await r.commit([base], { "docs/main.md": "main\n" });
      const s1 = await r.commit([base], { "src/app.ts": appText({ 3: "line 3 changed" }) });
      const s2 = await r.commit([s1], { "src/new.ts": NEW_FILE });
      const first = await workspace(root, r, s1, target);
      expect(first.rangeBase).toBe(first.mergeBase);
      expect(first.files).toEqual(["M\tsrc/app.ts"]);

      const ff = await workspace(root, r, s2, target, s1);
      expect([ff.mergeBase, ff.rangeBase]).toEqual([base, s1]);
      expect(ff.files).toEqual(["A\tsrc/new.ts"]);
      expect(ff.patch).toContain("export const x = 1;");
      expect(ff.patch).not.toContain("line 3 changed");
      expect(ff.validator).toEqual(["src/app.ts", "src/new.ts"]);
    },
    SLOW,
  );

  test(
    "rebase and a target merge into the source exclude target-only files; the range base commit is deterministic",
    async () => {
      const root = temp();
      const r = await remoteRepo(join(root, "remote"));
      const base = await r.commit([], { "src/app.ts": appText(), "README.md": "# Sample\n" });
      const t1 = await r.commit([base], { "docs/main.md": "main\n" });
      const s1 = await r.commit([base], { "src/app.ts": appText({ 3: "line 3 changed" }) });
      await workspace(root, r, s1, t1);

      // A rebase onto t1, then one more commit.
      const s1r = await r.commit([t1], { "src/app.ts": appText({ 3: "line 3 changed" }) });
      const s2r = await r.commit([s1r], { "src/new.ts": NEW_FILE });
      const rb = await workspace(root, r, s2r, t1, s1);
      expect(rb.mergeBase).toBe(t1);
      expect([s1, t1]).not.toContain(rb.rangeBase);
      expect(rb.files).toEqual(["A\tsrc/new.ts"]);
      expect(rb.patch).not.toContain("docs/main.md");
      expect(rb.validator).toEqual(["src/app.ts", "src/new.ts"]);
      expect((await workspace(root, r, s2r, t1, s1)).rangeBase).toBe(rb.rangeBase);

      // The target moves again and the source merges it, then one more commit.
      const t2 = await r.commit([t1], { "docs/two.md": "two\n" });
      const merge = await r.commit([s1, t2], { "docs/main.md": "main\n", "docs/two.md": "two\n" });
      const s3 = await r.commit([merge], { "src/new.ts": NEW_FILE });
      const mg = await workspace(root, r, s3, t2, s1);
      expect(mg.mergeBase).toBe(t2);
      expect(mg.files).toEqual(["A\tsrc/new.ts"]);
      expect(mg.validator).toEqual(["src/app.ts", "src/new.ts"]);
    },
    SLOW,
  );

  test(
    "the git MCP of a rebase re-review reads the range base by hash and refuses another head in the cache",
    async () => {
      const root = temp();
      const r = await remoteRepo(join(root, "remote"));
      const base = await r.commit([], { "src/app.ts": appText() });
      const t1 = await r.commit([base], { "docs/main.md": "main\n" });
      const other = await r.commit([base], { "other.txt": "other\n" }, "another head");
      await workspace(root, r, other, t1);
      const s1 = await r.commit([base], { "src/app.ts": appText({ 3: "line 3 changed" }) }, "reviewed head");
      await workspace(root, r, s1, t1);
      const s1r = await r.commit([t1], { "src/app.ts": appText({ 3: "line 3 changed" }) });
      const s2r = await r.commit([s1r], { "src/new.ts": NEW_FILE });
      await r.point(s2r, t1);
      const ws = await prepareWorkspace({
        dataDir: join(root, "data"),
        runId: "mcp",
        pr: prAt(s2r, t1),
        comments: [],
        remote: r.remote,
        since: s1,
      });
      cleanup.push(() => ws.remove());
      expect([s1, t1]).not.toContain(ws.rangeBase);
      const spec = gitMcpServer(ws, MAIN);
      const client = new Client({ name: "rereview-git-mcp", version: "0" });
      await client.connect(new StdioClientTransport({ command: spec.command, args: spec.args, stderr: "pipe" }));
      cleanup.unshift(() => client.close());
      type Result = { isError?: boolean; content: { text: string }[] };
      const show = async (rev: string) => (await client.callTool({ name: "git_show", arguments: { rev } })) as Result;
      for (const [rev, text] of [
        [ws.rangeBase, "Range base"],
        [s1, "reviewed head"],
      ] as const) {
        const ok = await show(rev);
        expect(ok.isError, ok.content[0]?.text).toBeFalsy();
        expect(ok.content[0]?.text).toContain(text);
      }
      const no = await show(other);
      expect(no.isError).toBe(true);
      expect(no.content[0]?.text).toContain("not in the history of HEAD, BASE, or TARGET");
    },
    SLOW,
  );

  test(
    "a conflict and a missing object fall back to the full range",
    async () => {
      const root = temp();
      const r = await remoteRepo(join(root, "remote"));
      const base = await r.commit([], { "src/app.ts": appText() });
      const t1 = await r.commit([base], { "src/app.ts": appText({ 3: "line 3 target" }) });
      const s1 = await r.commit([base], { "src/app.ts": appText({ 3: "line 3 changed" }) });
      await workspace(root, r, s1, t1);

      // A rebase that resolves the conflict on line 3.
      const s1r = await r.commit([t1], { "src/app.ts": appText({ 3: "line 3 both" }) });
      const s2r = await r.commit([s1r], { "src/new.ts": NEW_FILE });
      const conflict = await workspace(root, r, s2r, t1, s1);
      expect([conflict.mergeBase, conflict.rangeBase]).toEqual([t1, t1]);
      expect(conflict.files).toEqual(["M\tsrc/app.ts", "A\tsrc/new.ts"]);

      const missing = await workspace(root, r, s2r, t1, "1234567890abcdef1234567890abcdef12345678");
      expect([missing.mergeBase, missing.rangeBase]).toEqual([t1, t1]);
      expect(missing.files).toEqual(["M\tsrc/app.ts", "A\tsrc/new.ts"]);
    },
    SLOW,
  );
});

describe("earlier findings", () => {
  // Line 1 is new, line 3 changes. The finding lines name lines at the earlier head.
  const DIFF = [
    "diff --git a/a.ts b/a.ts",
    "index 1111111..2222222 100644",
    "--- a/a.ts",
    "+++ b/a.ts",
    "@@ -1,3 +1,4 @@",
    "+new top",
    " one",
    "-two",
    "+two changed",
    " three",
    "",
  ].join("\n");
  const files = { newFiles: new Map([["a.ts", "new top\none\ntwo changed\nthree\n"]]), oldFiles: new Map([["a.ts", "one\ntwo\nthree\n"]]) };
  const stored = (line: number, anchorText: string): Finding => ({
    path: "a.ts",
    side: "new",
    line,
    lineEnd: null,
    anchorText,
    severity: "minor",
    category: "c",
    body: "b",
    evidence: "",
    evidenceStatus: "code",
    confidence: "high",
    agent: null,
    title: "",
    trigger: "",
    cause: null,
    rule: "",
    module: "core",
  });
  const verdict = (id: number, status: EarlierVerdict["status"], o: Partial<EarlierVerdict> = {}): EarlierVerdict => ({
    id,
    status,
    reason: `reason ${id}`,
    path: null,
    line: null,
    ...o,
  });

  test("verdict rules: unknown, second, and missing verdicts; open without code; fixed keeps its anchor; line override", () => {
    const items = [
      { id: 1, finding: stored(2, "two changed") },
      { id: 2, finding: stored(1, "gone text") },
      { id: 3, finding: stored(2, "two changed") },
      { id: 4, finding: stored(1, "one") },
      { id: 5, finding: stored(1, "three") },
      { id: 6, finding: stored(1, "gone text") },
    ];
    const earlier = [
      verdict(1, "open"),
      verdict(1, "fixed"),
      verdict(9, "open"),
      verdict(2, "open"),
      verdict(3, "fixed"),
      verdict(5, "open", { line: 4 }),
      verdict(6, "outdated"),
    ];
    const v = validateEarlier({ diff: DIFF, ...files, earlier, items });
    expect(v.skipped).toEqual([
      "Verdict for finding 1 dropped: a second verdict for the finding.",
      "Verdict for finding 9 dropped: the ID is not an earlier finding.",
      "Finding 4 has no verdict. It stays open.",
    ]);
    const rows = v.checked.map((c) => [c.id, c.verdict, c.reason, c.anchor && [c.anchor.line, c.anchor.state]]);
    expect(rows).toEqual([
      [1, "open", "reason 1", [3, "moved"]],
      [2, "outdated", CODE_GONE, null],
      [3, "fixed", "reason 3", [3, "moved"]],
      [4, "open", NO_VERDICT, [2, "moved"]],
      [5, "open", "reason 5", [4, "exact"]],
      [6, "outdated", "reason 6", null],
    ]);
  });
});

// A move by the user changes the line of the item only. The stored excerpt holds the code of that line.
describe("a finding that the user moved", () => {
  const HEAD = ["// header", "one", "two changed", "}", "", "same", "same", "three;", ""].join("\n");
  const DIFF = ["--- a/a.ts", "+++ b/a.ts", "@@ -1,2 +1,3 @@", "+// header", " one", "-two", "+two changed", ""].join("\n");
  const OLD = ["one", "two changed", "}", "", "same", "same", "three;"];
  const excerpt = OLD.map((text, i) => ({ n: i + 1, kind: "ctx" as const, text }));
  const row = (line: number, o: Record<string, unknown> = {}, carried?: Partial<Carried>, text = "two changed") =>
    ({
      id: 1,
      kind: "finding",
      status: "accepted",
      path: "a.ts",
      side: "new",
      line,
      line_end: line,
      excerpt_json: JSON.stringify(excerpt),
      payload_json: JSON.stringify({
        ...{ path: "a.ts", side: "new", line: 2, lineEnd: null, anchorText: text, severity: "minor", body: "b" },
        anchor: { state: "exact", path: "a.ts", oldPath: null, line: 2, lineEnd: 2, excerpt },
        ...(carried && { carried }),
      }),
      ...o,
    }) as unknown as ItemRow;
  const place = (r: ItemRow, earlier: EarlierVerdict[] = [], newFiles = new Map([["a.ts", HEAD]])) => {
    const [c] = validateEarlier({ diff: DIFF, newFiles, oldFiles: new Map(), earlier, items: [earlierItem(r)] }).checked;
    return [c?.anchor?.line, c?.finding.anchorText, c?.unplaced, c?.verdict];
  };

  test("the code comes from the excerpt at the new line; a line that is unique at the head is placed there", () => {
    expect(earlierItem(row(2)).finding.anchorText).toBe("two changed");
    expect(earlierItem(row(7)).finding.anchorText).toBe("three;");
    expect(place(row(2))).toEqual([3, "two changed", undefined, "open"]);
    expect(place(row(7))).toEqual([8, "three;", undefined, "open"]);
    expect(place(row(1))).toEqual([2, "one", undefined, "open"]);
    // The start line of a range is a move too.
    expect(earlierItem(row(2, { line_end: 3 })).moved).toBe("user");
  });

  test("a blank line, a lone brace, a repeated line, a gone line, and a line outside the excerpt keep the number and ask for a check", () => {
    expect(place(row(4))).toEqual([4, "}", "user", "open"]);
    expect(place(row(3))).toEqual([3, "two changed", "user", "open"]);
    expect(place(row(5))).toEqual([5, "", "user", "open"]);
    expect(place(row(7), [], new Map([["a.ts", "// header\none\n"]]))).toEqual([2, "one", "user", "open"]);
    expect(place(row(7), [], new Map([["a.ts", `if (x) three;\n${HEAD.replace("three;", "")}`]]))[2]).toBe("user");
    expect(place(row(7, { excerpt_json: "[]" }))[2]).toBe("user");
    // The new line of the verdict gives the number.
    expect(place(row(5), [{ id: 1, status: "open", reason: "", path: null, line: 6 }])).toEqual([6, "same", "user", "open"]);
    expect(place(row(7), [], new Map())).toEqual([undefined, "three;", undefined, "outdated"]);
  });

  test("an unchecked line stays unchecked in the next re-review; an accept is the check", () => {
    const from = { from: 9, unplaced: 7 };
    expect(place(row(2, { status: "new" }, from))).toEqual([3, "two changed", "unplaced", "open"]);
    expect(place(row(2, {}, from, "gone"))).toEqual([3, "two changed", undefined, "open"]);
  });
});

type Call = { argv: string[]; cwd: string; stdin: string };
const flag = (argv: string[], name: string) => argv[argv.indexOf(name) + 1] as string;
const carriedOf = (i: ReviewItemDto) => (i.payload as { carried?: Carried }).carried;

const finding = (line: number, o: Record<string, unknown> = {}) => ({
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
  ...o,
});
const LINES = [3, 10, 20, 30, 35];
// The base review: one finding per line in LINES and one question. The run asks no thread, so the app drops the answer, and the
// drop makes the run incomplete. The skipped note of the model alone would not.
const BASE_RESULT = {
  summary: "Five lines change.",
  risks: [],
  questions: [{ text: "QUESTION-CANARY Must the flush stay atomic?", why: "The description does not say." }],
  coverage: { read: [], skipped: ["src/big.bin"], unavailable: [], notChecked: [] },
  findings: LINES.map((l) => finding(l)),
  answered: [{ thread: 999, question: null, outcome: "settled", evidence: "Message 1.", reply: "", finding: null }],
};

async function setup() {
  const root = temp();
  const r = await remoteRepo(join(root, "remote"));
  const base = await r.commit([], { "src/app.ts": appText(), "README.md": "# Sample\n" }, "base");
  const target = await r.commit([base], { "docs/main.md": "main\n" }, "main moves");
  const edits = Object.fromEntries(LINES.map((l) => [l, `line ${l} changed`]));
  const s1 = await r.commit([base], { "src/app.ts": appText(edits) }, "feature");
  // Two lines on top move every line down by 2. Line 20 goes back, so its finding loses its code.
  const s2 = await r.commit(
    [s1],
    { "src/app.ts": appText({ ...edits, 20: "line 20" }, ["// header", "// more"]), "src/new.ts": NEW_FILE },
    "next",
  );
  // A third head. src/app.ts stays as in s2.
  const s3 = await r.commit([s2], { "docs/notes.md": "notes\n" }, "third");
  await r.point(s1, target);

  const runner = fakeRunner(root);
  let streams = 0;
  const stream = (structured: unknown) => claudeStream(root, `s${streams++}`, "claude-synthetic/review-flat.jsonl", structured);
  runner.write({ fixture: stream(BASE_RESULT) });

  const dir = join(root, "data");
  writeConfig(dir, { baseUrl: "http://127.0.0.1:9", userSlug: FAKE_USER, notifications: false, markAi: false });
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
      VALUES ('PROJ', 'repo', 2, 'TITLE-CANARY', 'DESCRIPTION-CANARY', 'asmith', 'Alex Smith', 'REVIEWER', 'OPEN', $source, $target,
        'feature', 'main', 1000, 1, 1) RETURNING id`,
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
  const post = <T>(path: string, body: unknown = {}) => json<T>(path, body, "POST");
  const brief = (profile: string) => json(`/api/prs/${pr}/brief`, { note: "", profile }, "PUT");
  const finish = async (id: number) => {
    await review.wait();
    return (await json<RunDetail>(`/api/runs/${id}`)).body;
  };
  // A sync after a push: the remote and the stored PR row get the new source head.
  const push = async (head: string) => {
    await r.point(head, target);
    db.query("UPDATE pull_request SET source_head = $head WHERE id = $pr").run({ head, pr });
  };
  const record = join(root, "calls.jsonl");
  // The finder processes. A review run also starts the verify process (docs/plans/review-v2/spec.md section 1.6).
  const runCalls = (): Call[] =>
    readRecords<Call>(record).filter((c) => c.argv?.includes("-p") && !flag(c.argv, "--json-schema").includes('"verdicts"'));
  const verifyCalls = (): Call[] =>
    readRecords<Call>(record).filter((c) => c.argv?.includes("-p") && flag(c.argv, "--json-schema").includes('"verdicts"'));
  const reviewed = async () => {
    const cache = cachePath(realpathSync.native(dir), { project: "PROJ", repo: "repo", id: 2 });
    return (
      await git([`--git-dir=${cache}`, "rev-parse", "--verify", "--quiet", "refs/rl/2/reviewed"], { env: r.env }).catch(() => "")
    ).trim();
  };
  return {
    root,
    commit: r.commit,
    base,
    target,
    s1,
    s2,
    s3,
    db,
    pr,
    runner,
    stream,
    json,
    post,
    brief,
    finish,
    push,
    runCalls,
    verifyCalls,
    reviewed,
  };
}

describe("re-review runs", () => {
  test(
    "409 cases, idempotency, the shared slot, the git MCP base, findings.md, and a cancel that carries nothing",
    async () => {
      const h = await setup();
      expect((await h.post("/api/prs/999/rereview")).status).toBe(404);
      const first = (await h.post<{ error: string }>(`/api/prs/${h.pr}/rereview`)).body;
      expect(first.error).toBe("Review the pull request first.");

      // An Explain run gives no base run.
      await h.brief("explain");
      const explain = await h.post<RunDto>(`/api/prs/${h.pr}/review`);
      expect((await h.finish(explain.body.id)).run.explain).toBe(true);
      const refused = await h.post<{ error: string }>(`/api/prs/${h.pr}/rereview`);
      expect(refused.status).toBe(409);
      expect(refused.body.error).toContain("Explain profile");
      await h.brief("general");
      expect((await h.post<{ error: string }>(`/api/prs/${h.pr}/rereview`)).body.error).toBe("Review the pull request first.");

      const base = await h.finish((await h.post<RunDto>(`/api/prs/${h.pr}/review`)).body.id);
      expect(base.run.status).toBe("incomplete");
      const same = await h.post<{ error: string }>(`/api/prs/${h.pr}/rereview`);
      expect(same.status).toBe(409);
      expect(same.body.error).toBe("The last review already covers the newest commit. No new commits.");

      await h.push(h.s2);
      h.runner.write({ fixture: h.stream(BASE_RESULT), hang: true });
      const a = await h.post<RunDto>(`/api/prs/${h.pr}/rereview`);
      expect(a.status).toBe(202);
      expect(a.body).toMatchObject({ kind: "review", status: "running", since: { head: h.s1, incremental: false } });
      const again = await h.post<RunDto>(`/api/prs/${h.pr}/rereview`);
      expect([again.status, again.body.id]).toEqual([200, a.body.id]);
      // Another review of the PR waits (wait-for-slot.md section 3).
      const slot = await h.post<RunWaitDto>(`/api/prs/${h.pr}/review`);
      expect([slot.status, slot.body.waiting.place]).toEqual([202, 1]);
      await h.post("/api/runs/queue/cancel", { id: slot.body.waiting.id });

      expect(await waitFor(() => h.runCalls().length === 3)).toBe(true);
      const c = h.runCalls()[2] as Call;
      const mcp = JSON.parse(readFileSync(flag(c.argv, "--mcp-config"), "utf8"));
      expect(mcp.mcpServers["rl-git"].args).toContain(`--base=${h.s1}`);
      expect(JSON.parse(flag(c.argv, "--json-schema")).properties.earlier).toBeDefined();
      const findings = readFileSync(join(c.cwd, "context", "findings.md"), "utf8");
      expect(findings.startsWith(UNTRUSTED)).toBe(true);
      const ids = base.items.filter((i) => i.kind === "finding").map((i) => i.id);
      for (const id of ids) expect(findings).toContain(`## Finding ${id}\n`);
      expect(findings).toContain(`- Lines: 3 at ${h.s1}`);
      expect(findings).toContain("    line 3 changed");
      expect(findings).toContain("    FINDING-CANARY-3 Fix line 3.");
      expect(c.stdin).toContain(`Earlier findings: ${ids.join(", ")}\n`);
      expect(c.stdin).toContain(`Review the change ${h.s1}..${h.s2} in ./repo.`);
      for (const canary of ["FINDING-CANARY", "QUESTION-CANARY", "DESCRIPTION-CANARY"]) expect(c.stdin).not.toContain(canary);

      expect((await h.post(`/api/runs/${a.body.id}/cancel`)).status).toBe(202);
      const done = await h.finish(a.body.id);
      expect([done.run.status, done.items]).toEqual(["cancelled", []]);
      // The range base is stored when the workspace is ready. A fast-forward reviews only the new commits.
      expect(done.run.since).toEqual({ head: h.s1, incremental: true });
      const sources = (await h.json<RunDetail>(`/api/runs/${base.run.id}`)).body.items;
      expect(sources.map((i) => [i.status, i.revision])).toEqual(sources.map(() => ["new", 0]));

      // A cancelled re-review does not move the base.
      h.runner.write({ fixture: h.stream(BASE_RESULT) });
      const b = await h.post<RunDto>(`/api/prs/${h.pr}/rereview`);
      expect([b.status, b.body.since?.head]).toEqual([202, h.s1]);
      expect((await h.finish(b.body.id)).run.status).not.toBe("cancelled");
    },
    SLOW,
  );

  test(
    "AC-B557: a talk about a finding gets 409 while a re-review runs; an Ask runs beside it, and its answer and its draft stay when the re-review copies the findings",
    async () => {
      const h = await setup();
      await h.brief("general");
      const base = await h.finish((await h.post<RunDto>(`/api/prs/${h.pr}/review`)).body.id);
      const f = base.items.find((i) => i.kind === "finding") as ReviewItemDto;
      await h.push(h.s2);
      h.runner.write({ fixture: h.stream(BASE_RESULT), waitFile: "go" });
      const again = await h.post<RunDto>(`/api/prs/${h.pr}/rereview`);
      expect(again.status).toBe(202);
      expect(await waitFor(() => h.runCalls().length === 2)).toBe(true);

      // Control mutation: let a talk share the PR with a review in sharesPr, and this start gets 202.
      const talk = await h.post<RunConflict & { error: string }>(`/api/items/${f.id}/discuss`, {
        message: "Is it right?",
        revision: f.revision,
      });
      expect([talk.status, talk.body]).toEqual([
        409,
        {
          error: "A run is working on this pull request. Start yours when it ends.",
          running: { run: again.body.id, pr: h.pr, kind: "review" },
        },
      ] as never);

      const answer = `Finding ${f.id} is right: src/app.ts:3.`;
      h.runner.write({ fixture: h.stream(BASE_RESULT), answer: { answer, coverage: BASE_RESULT.coverage } });
      const ask = await h.post<RunDto>(`/api/prs/${h.pr}/ask`, { question: `Is finding ${f.id} right?` });
      expect(ask.status).toBe(202);
      const asked = async () => (await h.json<AskDto[]>(`/api/prs/${h.pr}/asks`)).body.find((x) => x.run.id === ask.body.id) as AskDto;
      const over = Date.now() + 30_000;
      while ((await asked()).run.status === "running" && Date.now() < over) await Bun.sleep(25);
      const draft = await h.post<ReviewItemDto>(`/api/runs/${ask.body.id}/draft`, { severity: "minor" });
      expect(draft.status).toBe(201);
      expect((await h.json<RunDetail>(`/api/runs/${again.body.id}`)).body.run.status).toBe("running");

      writeFileSync(join(h.root, "go"), "");
      const done = await h.finish(again.body.id);
      expect(done.items.some((i) => carriedOf(i))).toBe(true);
      expect(done.items.map((i) => i.body)).not.toContain(answer);
      const after = await asked();
      expect(after.answer).toBe(answer);
      expect(after.draft).toBe(draft.body.id);
      expect((await h.json<RunDetail>(`/api/runs/${ask.body.id}`)).body.items).toMatchObject([
        { id: draft.body.id, status: "new", body: answer },
      ]);
      // The finding that the question names still opens under its old number.
      expect((await h.json<RunDetail>(`/api/runs/${base.run.id}`)).body.items.map((i) => i.id)).toContain(f.id);
    },
    SLOW,
  );

  test(
    "a re-review carries open items, closes fixed and outdated ones, skips items changed during the run, and posts once",
    async () => {
      const h = await setup();
      await h.brief("general");
      const base = await h.finish((await h.post<RunDto>(`/api/prs/${h.pr}/review`)).body.id);
      expect(base.run.status).toBe("incomplete");
      // The fake run reads no changed file, so the full review counts each one.
      expect(base.run.summary?.unreadFiles).toBeGreaterThan(0);
      expect(await h.reviewed()).toBe(h.s1);
      const at = (line: number) => base.items.find((i) => i.kind === "finding" && i.anchor?.line === line) as ReviewItemDto;
      const question = base.items.find((i) => i.kind === "question") as ReviewItemDto;
      const fa = at(3);
      const edited = await h.post<ReviewItemDto>(`/api/items/${fa.id}`, {
        action: "edit",
        revision: fa.revision,
        body: "EDITED-CANARY Lock once.",
      });
      expect(edited.body).toMatchObject({ status: "accepted", edited: true, revision: 1 });

      await h.push(h.s2);
      const verdict = (line: number, status: string, reason: string) => ({ id: at(line).id, status, reason, path: null, line: null });
      h.runner.write({
        fixture: h.stream(BASE_RESULT),
        delayMs: 100,
        rereview: {
          summary: "One new finding.",
          risks: [],
          questions: [{ text: "Does x need a test?", why: "No test covers it." }],
          coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
          findings: [finding(1, { path: "src/new.ts", anchorText: "export const x = 1;", body: "Export x only when needed." })],
          earlier: [
            verdict(3, "open", "The lock is still per entry."),
            verdict(10, "fixed", "The new commit fixes it."),
            verdict(20, "open", "Still there."),
            verdict(35, "open", "Still there."),
            { id: 99999, status: "fixed", reason: "Unknown.", path: null, line: null },
          ],
        },
      });
      const started = await h.post<RunDto>(`/api/prs/${h.pr}/rereview`);
      expect(started.status).toBe(202);
      // The user posts one item while the run is on.
      expect(await waitFor(() => h.runCalls().length === 2)).toBe(true);
      h.db.query("UPDATE review_item SET status = 'posted' WHERE id = $id").run({ id: at(35).id ?? 0 });
      const d = await h.finish(started.body.id);

      // findings: the new one and the two open carried ones. Fixed and outdated copies do not count.
      expect(d.run).toMatchObject({
        kind: "review",
        status: "incomplete",
        sourceHead: h.s2,
        since: { head: h.s1, incremental: true },
        findings: 3,
      });
      // A re-review reads only the new range, so it gets no unread count.
      expect(d.run.summary?.unreadFiles).toBeUndefined();
      const coverage = d.run.summary?.coverage;
      expect(coverage?.skipped).toEqual([
        "Verdict for finding 99999 dropped: the ID is not an earlier finding.",
        `Finding ${at(30).id} has no verdict. It stays open.`,
      ]);
      // docs/plans/review-v2/spec.md section 1.3: the target branch has no CLAUDE.md, so the rules check of Review adds nothing.
      expect(coverage?.notChecked).toEqual([
        `Run ${base.run.id}, the base of this re-review, was incomplete.`,
        "Project rules: no instructions loaded.",
      ]);
      const stdin = h.runCalls()[1]?.stdin ?? "";
      expect(stdin).toContain(`Earlier findings: ${LINES.map((l) => at(l).id).join(", ")}\n`);
      for (const canary of ["FINDING-CANARY", "EDITED-CANARY", "QUESTION-CANARY"]) expect(stdin).not.toContain(canary);

      // New findings, open carried findings, questions, closed carried findings.
      expect(d.items.map((i) => [i.kind, carriedOf(i)?.from ?? null, carriedOf(i)?.verdict ?? null, i.status])).toEqual([
        ["finding", null, null, "new"],
        ["finding", fa.id, "open", "accepted"],
        ["finding", at(30).id, "open", "new"],
        ["question", null, null, "new"],
        ["question", question.id, "open", "new"],
        ["finding", at(10).id, "fixed", "discarded"],
        ["finding", at(20).id, "outdated", "discarded"],
      ]);
      const [open, missing, fixed, gone] = [1, 2, 5, 6].map((n) => d.items[n]) as [
        ReviewItemDto,
        ReviewItemDto,
        ReviewItemDto,
        ReviewItemDto,
      ];
      // The validator diff is MB..head: line 5 is an added line there, a context line in the range diff.
      expect(open).toMatchObject({
        body: "EDITED-CANARY Lock once.",
        edited: true,
        anchor: { path: "src/app.ts", line: 5, state: "moved" },
      });
      expect(open.anchor?.excerpt.find((l) => l.n === 5)?.kind).toBe("add");
      expect(carriedOf(open)).toEqual({
        from: fa.id,
        verdict: "open",
        reason: "The lock is still per entry.",
        since: h.s1,
      });
      expect([missing.anchor?.line, carriedOf(missing)?.reason]).toEqual([32, NO_VERDICT]);
      expect([fixed.anchor?.line, fixed.anchor?.state]).toEqual([12, "moved"]);
      expect([gone.anchor, carriedOf(gone)?.reason]).toEqual([null, CODE_GONE]);

      // Each carried source is discarded with a new revision. The item posted during the run stays posted.
      const sources = (await h.json<RunDetail>(`/api/runs/${base.run.id}`)).body.items;
      const was = new Map(base.items.map((i) => [i.id, i.revision]));
      expect(sources.map((i) => [i.id, i.status, i.revision - (was.get(i.id) ?? 0)])).toEqual(
        base.items.map((i) => [i.id, i.id === at(35).id ? "posted" : "discarded", i.id === at(35).id ? 0 : i.id === fa.id ? 2 : 1]),
      );

      // A finding without an anchor cannot come back. One with an anchor can.
      for (const body of [
        { action: "restore", revision: gone.revision },
        { action: "accept", revision: gone.revision },
        { action: "edit", revision: gone.revision, body: "x" },
        { action: "move", revision: gone.revision, line: 1 },
      ])
        expect((await h.post(`/api/items/${gone.id}`, body)).status).toBe(400);
      expect((await h.post<ReviewItemDto>(`/api/items/${fixed.id}`, { action: "restore", revision: fixed.revision })).body.status).toBe(
        "new",
      );

      // The accepted carried item posts once, at the new heads.
      const plan = (await h.json<PostPlanDto>(`/api/prs/${h.pr}/post-plan`)).body.posts;
      expect(plan.map((p) => [p.run, p.sourceHead, p.destination.kind, p.items.map((i) => i.id)])).toEqual([
        [d.run.id, h.s2, "inline", [open.id]],
      ]);
      expect(plan[0]?.destination).toMatchObject({ path: "src/app.ts", line: 5 });
      expect(await h.reviewed()).toBe(h.s2);
    },
    SLOW,
  );
});

// docs/plans/review-v2/stale-drafts.md: the proposed state table of section 2. Each step names its row.
describe("stale accepted drafts", () => {
  const EMPTY = {
    summary: "Only the docs changed.",
    risks: [],
    questions: [],
    coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
    findings: [],
  };
  const blockedOf = (it: ReviewItemDto, head: string) => ({
    item: it.id,
    revision: it.revision,
    reason: "older-commit" as const,
    commit: head.slice(0, 7),
    ...(it.anchor && { path: it.anchor.path, line: it.anchor.line }),
  });
  const verdict = (it: ReviewItemDto, status: string) => ({ id: it.id, status, reason: `Scenario ${status}.`, path: null, line: null });
  const ids = (list: ReviewItemDto[]) => list.map((i) => i.id).sort((x, y) => x - y);

  test(
    "rows 1 to 4: blocked on an older head, Discard, postable again on its head, and the next re-review carries them",
    async () => {
      const h = await setup();
      await h.brief("general");
      const a = await h.finish((await h.post<RunDto>(`/api/prs/${h.pr}/review`)).body.id);
      const at = (line: number) => a.items.find((i) => i.kind === "finding" && i.anchor?.line === line) as ReviewItemDto;
      const accept = async (it: ReviewItemDto) =>
        (await h.post<ReviewItemDto>(`/api/items/${it.id}`, { action: "accept", revision: it.revision })).body;
      const fa = await accept(at(3));
      const fb = await accept(at(10));
      const fc = await accept(at(35));
      const question = await accept(a.items.find((i) => i.kind === "question") as ReviewItemDto);
      const plan = async () => (await h.json<PostPlanDto>(`/api/prs/${h.pr}/post-plan`)).body;
      const posts = (p: PostPlanDto) => p.posts.map((x) => [x.run, x.destination.kind, x.items.map((i) => i.id)]);
      expect((await plan()).blocked).toBeUndefined();

      // Row 1: a new head. The accepted drafts of run A are blocked and leave the posts. The draft of the full review B posts.
      await h.push(h.s2);
      const added = finding(1, { path: "src/new.ts", anchorText: "export const x = 1;", body: "Export x only when needed." });
      h.runner.write({ fixture: h.stream({ ...BASE_RESULT, questions: [], answered: [], findings: [added] }) });
      const b = await h.finish((await h.post<RunDto>(`/api/prs/${h.pr}/review`)).body.id);
      const nb = await accept(b.items.find((i) => i.kind === "finding") as ReviewItemDto);
      let p = await plan();
      expect(posts(p)).toEqual([[b.run.id, "inline", [nb.id]]]);
      expect(p.blocked).toEqual([fa, fb, fc, question].map((it) => blockedOf(it, h.s1)));

      // Row 4: the PR head returns to the head of run A. Its drafts post again with no write. Now run B is on the other head.
      await h.push(h.s1);
      p = await plan();
      expect(p.posts.flatMap((x) => x.items.map((i) => i.id)).sort((x, y) => x - y)).toEqual(ids([fa, fb, fc, question]));
      expect(p.blocked).toEqual([blockedOf(nb, h.s2)]);
      await h.push(h.s2);

      // Row 2: Discard on the blocked line discards the draft.
      const gone = (await h.post<ReviewItemDto>(`/api/items/${fc.id}`, { action: "discard", revision: fc.revision })).body;
      expect(gone.status).toBe("discarded");
      expect((await plan()).blocked).toEqual([fa, fb, question].map((it) => blockedOf(it, h.s1)));

      // Row 3: the next re-review carries the accepted drafts of each earlier review run, with the open items of its base run B.
      await h.push(h.s3);
      h.runner.write({
        fixture: h.stream(BASE_RESULT),
        rereview: { ...EMPTY, earlier: [verdict(fa, "open"), verdict(fb, "fixed"), verdict(nb, "open")] },
      });
      const c = await h.finish((await h.post<RunDto>(`/api/prs/${h.pr}/rereview`)).body.id);
      expect(c.run.since).toMatchObject({ head: h.s2 });
      expect(c.items.map((i) => [i.kind, carriedOf(i)?.from ?? null, carriedOf(i)?.verdict ?? null, i.status])).toEqual([
        ["finding", fa.id, "open", "accepted"],
        ["finding", nb.id, "open", "accepted"],
        ["question", question.id, "open", "accepted"],
        ["finding", fb.id, "fixed", "discarded"],
      ]);
      expect(c.items[0]?.anchor).toMatchObject({ path: "src/app.ts", line: 5, state: "moved" });
      // The lines of each earlier finding count on the head of its own run.
      const call = h.runCalls().at(-1) as Call & { context: Record<string, string> };
      expect(call.stdin).toContain(`Earlier findings: ${[fa, fb, nb].map((i) => i.id).join(", ")}\n`);
      expect(call.context["findings.md"]).toContain(`## Finding ${fa.id}\n\n- Path: src/app.ts\n- Side: new\n- Lines: 3 at ${h.s1}\n`);
      expect(call.context["findings.md"]).toContain(`## Finding ${nb.id}\n\n- Path: src/new.ts\n- Side: new\n- Lines: 1 at ${h.s2}\n`);

      // Each carried source is discarded. A new draft of run A is not carried, and the discarded one stays discarded.
      const runA = new Map((await h.json<RunDetail>(`/api/runs/${a.run.id}`)).body.items.map((i) => [i.id, i.status]));
      expect([fa, fb, question, fc, at(20), at(30)].map((i) => runA.get(i.id))).toEqual([
        "discarded",
        "discarded",
        "discarded",
        "discarded",
        "new",
        "new",
      ]);
      // Nothing is blocked now. The carried drafts post on the new head.
      p = await plan();
      expect("blocked" in p).toBe(false);
      const [ca, cb, cq] = c.items as [ReviewItemDto, ReviewItemDto, ReviewItemDto];
      expect(posts(p)).toEqual([
        [c.run.id, "inline", [ca.id]],
        [c.run.id, "inline", [cb.id]],
        [c.run.id, "general", [cq.id]],
      ]);
      expect(p.posts.map((x) => x.sourceHead)).toEqual([h.s3, h.s3, h.s3]);
    },
    SLOW,
  );

  test(
    "an item accepted while a re-review runs stays on its run: it is blocked, and the next re-review carries it",
    async () => {
      const h = await setup();
      await h.brief("general");
      const a = await h.finish((await h.post<RunDto>(`/api/prs/${h.pr}/review`)).body.id);
      const x = a.items.find((i) => i.kind === "finding" && i.anchor?.line === 3) as ReviewItemDto;
      const plan = async () => (await h.json<PostPlanDto>(`/api/prs/${h.pr}/post-plan`)).body;

      await h.push(h.s2);
      h.runner.write({ fixture: h.stream(BASE_RESULT), delayMs: 100, rereview: { ...EMPTY, earlier: [] } });
      const b = await h.post<RunDto>(`/api/prs/${h.pr}/rereview`);
      expect(await waitFor(() => h.runCalls().length === 2)).toBe(true);
      const accepted = (await h.post<ReviewItemDto>(`/api/items/${x.id}`, { action: "accept", revision: x.revision })).body;
      expect(accepted.status).toBe("accepted");
      const done = await h.finish(b.body.id);
      // rereview.ts carryOver skips a source whose status changed during the run.
      expect(done.items.some((i) => carriedOf(i)?.from === x.id)).toBe(false);
      expect((await plan()).blocked).toEqual([blockedOf(accepted, h.s1)]);

      await h.push(h.s3);
      h.runner.write({ fixture: h.stream(BASE_RESULT), rereview: { ...EMPTY, earlier: [verdict(x, "open")] } });
      const c = await h.finish((await h.post<RunDto>(`/api/prs/${h.pr}/rereview`)).body.id);
      const copy = c.items.find((i) => carriedOf(i)?.from === x.id) as ReviewItemDto;
      expect([copy.status, copy.anchor?.line]).toEqual(["accepted", 5]);
      const p = await plan();
      expect("blocked" in p).toBe(false);
      expect(p.posts.map((q) => [q.run, q.items.map((i) => i.id)])).toEqual([[c.run.id, [copy.id]]]);
    },
    SLOW,
  );

  test(
    "MAX_EARLIER caps the carried findings: the earlier runs fill only the room that the base run leaves; the rest stays blocked",
    async () => {
      const h = await setup();
      await h.brief("general");
      const a = await h.finish((await h.post<RunDto>(`/api/prs/${h.pr}/review`)).body.id);
      const accept = async (it: ReviewItemDto) =>
        (await h.post<ReviewItemDto>(`/api/items/${it.id}`, { action: "accept", revision: it.revision })).body;
      const [first, second] = a.items.filter((i) => i.kind === "finding") as [ReviewItemDto, ReviewItemDto];
      const fa = await accept(first);
      const fb = await accept(second);

      // A full review run B at s2 with MAX_EARLIER - 1 new findings.
      await h.push(h.s2);
      const { id: b } = h.db
        .query(
          `INSERT INTO review_run (pr, profile, note, idem_key, source_head, target_head, merge_base, status, started_at, finished_at)
          VALUES ($pr, 'general', '', 'seed-b', $s, $t, $base, 'completed', 1, 2) RETURNING id`,
        )
        .get({ pr: h.pr, s: h.s2, t: h.target, base: h.base }) as { id: number };
      const anchor = { state: "exact", path: "src/app.ts", oldPath: null, line: 3, lineEnd: 3, excerpt: [] };
      for (let n = 0; n < MAX_EARLIER - 1; n++)
        h.db
          .query(
            `INSERT INTO review_item (run, kind, payload_json, body, path, side, line, line_end, anchor_state, excerpt_json)
            VALUES ($run, 'finding', $payload, $body, 'src/app.ts', 'new', 3, 3, 'exact', '[]')`,
          )
          .run({ run: b, payload: JSON.stringify({ ...finding(3), anchor }), body: `Seeded ${n}.` });

      await h.push(h.s3);
      h.runner.write({ fixture: h.stream(BASE_RESULT), rereview: { ...EMPTY, earlier: [] } });
      const c = await h.finish((await h.post<RunDto>(`/api/prs/${h.pr}/rereview`)).body.id);
      const earlier = (
        h
          .runCalls()
          .at(-1)
          ?.stdin.match(/^Earlier findings: (.*)$/m)?.[1] ?? ""
      )
        .split(", ")
        .map(Number);
      expect(earlier).toHaveLength(MAX_EARLIER);
      expect([earlier.includes(fa.id), earlier.includes(fb.id)]).toEqual([true, false]);
      expect(c.items.filter((i) => carriedOf(i)?.from === fb.id)).toEqual([]);
      expect((await h.json<PostPlanDto>(`/api/prs/${h.pr}/post-plan`)).body.blocked).toEqual([blockedOf(fb, h.s1)]);
    },
    SLOW,
  );
});

// docs/plans/review-v2/spec.md sections 2.2 and 2.20: the talk belongs to the item, and a re-review gives the item a new ID.
describe("the talk about a carried item", () => {
  test(
    "the talk and the waiting text of a finding and a question follow two re-reviews; no talk starts while a review runs",
    async () => {
      const h = await setup();
      await h.brief("general");
      const a = await h.finish((await h.post<RunDto>(`/api/prs/${h.pr}/review`)).body.id);
      const fa = a.items.find((i) => i.kind === "finding" && i.anchor?.line === 3) as ReviewItemDto;
      const qa = a.items.find((i) => i.kind === "question") as ReviewItemDto;
      const turn = { answer: "Shorter.", verdict: "revised", reason: "Too long.", reply: "", coverage: BASE_RESULT.coverage };
      const talk = async (it: ReviewItemDto, revision: object) => {
        h.runner.write({ fixture: h.stream(BASE_RESULT), discuss: { ...turn, revision } });
        const r = await h.post<RunDto>(`/api/items/${it.id}/discuss`, { message: `About ${it.kind}.`, revision: it.revision });
        expect(r.status).toBe(202);
        expect((await h.finish(r.body.id)).run.status).toBe("completed");
      };
      await talk(fa, { severity: "nit", title: "New title", body: "NEW-FINDING." });
      await talk(qa, { text: "NEW-QUESTION?", why: "Shorter." });
      const turns = async (id: number) => (await h.json<DiscussTurnDto[]>(`/api/items/${id}/discuss`)).body;
      const told = [await turns(fa.id), await turns(qa.id)];
      expect(told.map((t) => t.length)).toEqual([1, 1]);

      let [f, q] = [fa, qa];
      for (const head of [h.s2, h.s3]) {
        await h.push(head);
        h.runner.write({
          fixture: h.stream(BASE_RESULT),
          delayMs: 100,
          rereview: { ...BASE_RESULT, findings: [], questions: [], answered: [], earlier: [] },
        });
        const calls = h.runCalls().length;
        const started = await h.post<RunDto>(`/api/prs/${h.pr}/rereview`);
        expect(await waitFor(() => h.runCalls().length > calls)).toBe(true);
        expect((await h.post(`/api/items/${f.id}/discuss`, { message: "Now?", revision: f.revision })).status).toBe(409);
        const d = await h.finish(started.body.id);
        const [f2, q2] = [f, q].map((x) => d.items.find((i) => carriedOf(i)?.from === x.id)) as [ReviewItemDto, ReviewItemDto];
        expect([f2.revised?.body, q2.revised?.body]).toEqual(["NEW-FINDING.", "NEW-QUESTION?"]);
        expect(f2.revised).toMatchObject({ run: d.run.id, payload: { revises: f2.id } });
        expect([await turns(f2.id), await turns(q2.id)]).toEqual(told);
        // The waiting texts are no items of their own.
        expect(d.items.filter((i) => i.body.startsWith("NEW-"))).toEqual([]);
        [f, q] = [f2, q2];
      }
      const rev = f.revised as ReviewItemDto;
      const used = await h.post<ReviewItemDto>(`/api/items/${rev.id}`, {
        action: "use-revision",
        revision: rev.revision,
        draft: f.revision,
      });
      expect([used.status, used.body.id, used.body.body]).toEqual([200, f.id, "NEW-FINDING."]);
    },
    SLOW,
  );
});

describe("starts that waited for a re-review (wait-for-slot.md D8, D9)", () => {
  test(
    "AC-B562, AC-B563, AC-B564: a Fix and a talk go on with the copies at the newest commit; a closed finding leaves the Fix with a line, and with none left nothing starts",
    async () => {
      const h = await setup();
      h.db.query("UPDATE pull_request SET my_role = 'AUTHOR' WHERE id = $pr").run({ pr: h.pr });
      await h.brief("general");
      const base = await h.finish((await h.post<RunDto>(`/api/prs/${h.pr}/review`)).body.id);
      const at = (line: number) => base.items.find((i) => i.kind === "finding" && i.anchor?.line === line) as ReviewItemDto;
      await h.push(h.s2);
      const verdict = (line: number, status: string) => ({ id: at(line).id, status, reason: "Read again.", path: null, line: null });
      h.runner.write({
        fixture: h.stream(BASE_RESULT),
        waitFile: "go",
        rereview: {
          ...{ ...BASE_RESULT, findings: [], questions: [], answered: [] },
          earlier: [verdict(3, "open"), verdict(10, "fixed"), verdict(20, "open"), verdict(30, "open"), verdict(35, "open")],
        },
      });
      const again = await h.post<RunDto>(`/api/prs/${h.pr}/rereview`);
      expect(again.status).toBe(202);
      const fix = (findings: number[]) => h.post<RunWaitDto>(`/api/prs/${h.pr}/fix-run`, { findings, wait: true });
      const one = await fix([at(3).id, at(10).id, at(30).id]);
      expect([one.status, one.body.waiting.place]).toEqual([202, 1]);
      expect((await fix([at(10).id, at(20).id])).body.waiting).toMatchObject({
        place: 2,
        without: 'The finding "FINDING-CANARY-10 Fix line 10." is already in the fix that waits.',
      });
      const said = await h.post<RunWaitDto>(`/api/items/${at(35).id}/discuss`, {
        message: "Is it so?",
        revision: at(35).revision,
        wait: true,
      });
      expect(said.body.waiting.place).toBe(3);
      // The re-review fetched its head.
      expect(await waitFor(() => h.runCalls().length === 2)).toBe(true);
      await h.push(h.s3);

      writeFileSync(join(h.root, "go"), "");
      const queue = async () => (await h.json<RunSlotsDto>("/api/runs/slots")).body.queue;
      const end = Date.now() + 60_000;
      while ((await queue())?.waiting.length && Date.now() < end) await Bun.sleep(25);
      const d = await h.finish(again.body.id);
      const copy = (line: number) => d.items.find((i) => carriedOf(i)?.from === at(line).id)?.id as number;
      const after = h.db
        .query("SELECT id, kind, idem_key AS key, item, source_head AS head, question FROM review_run WHERE id > $id ORDER BY id")
        .all({ id: again.body.id }) as { id: number; key: string }[];
      // Control mutation: let copyOf give its argument, and no Fix starts.
      expect(after).toMatchObject([
        { kind: "fix", head: h.s3 },
        { kind: "discuss", item: copy(35), head: h.s3, question: "Is it so?" },
      ]);
      expect(after[0]?.key).toEndWith(`:finding${copy(3)}:finding${copy(30)}`);
      const [some, none] = (await queue())?.left ?? [];
      expect(some).toMatchObject({
        kind: "fix",
        run: after[0]?.id,
        why: 'the finding "FINDING-CANARY-10 Fix line 10." is closed: a re-review found it fixed.',
      });
      expect(none).toMatchObject({
        kind: "fix",
        why: 'the finding "FINDING-CANARY-20 Fix line 20." is closed: a re-review found it outdated.',
      });
      expect(none).not.toHaveProperty("run");
    },
    SLOW,
  );

  test.each([true, false])(
    "AC-B580: a message about a proposed fix follows the finding over two re-reviews (waits for the second one: %p), and only that finding",
    async (waits) => {
      const h = await setup();
      h.db.query("UPDATE pull_request SET my_role = 'AUTHOR' WHERE id = $pr").run({ pr: h.pr });
      await h.brief("general");
      const base = await h.finish((await h.post<RunDto>(`/api/prs/${h.pr}/review`)).body.id);
      const at = (items: ReviewItemDto[], line: number) =>
        items.find((i) => i.kind === "finding" && i.anchor?.line === line) as ReviewItemDto;
      const [mine, other] = [at(base.items, 3), at(base.items, 10)];
      const { id: fixed } = h.db
        .query(
          `INSERT INTO review_run (pr, kind, profile, note, idem_key, source_head, target_head, status, started_at, finished_at, fix_json)
          SELECT pr, 'fix', 'general', '', 'oldfix', source_head, target_head, 'completed', 5, 6, $j FROM review_run WHERE id = $id RETURNING id`,
        )
        .get({
          id: base.run.id,
          j: JSON.stringify([
            { finding: mine.id, fixed: true, reason: "EARLIER-FIX-CANARY.", proof: null },
            { finding: other.id, fixed: true, reason: "OTHER-FIX-CANARY.", proof: null },
          ]),
        }) as { id: number };
      h.db
        .query(
          `INSERT INTO fix_edit (run, ord, thread, item, path, old, new, start, rows_json)
          VALUES ($run, 0, NULL, $item, 'src/app.ts', 'line 3', 'EARLIER-EDIT-CANARY', 3, '[]')`,
        )
        .run({ run: fixed, item: mine.id });
      const again = async (items: ReviewItemDto[], hold: boolean) => {
        const earlier = items
          .filter((i) => i.kind === "finding" && i.status !== "discarded")
          .map((i) => ({ id: i.id, status: "open", reason: "Read again.", path: null, line: null }));
        h.runner.write({
          fixture: h.stream(BASE_RESULT),
          ...(hold && { waitFile: "go" }),
          rereview: { ...BASE_RESULT, findings: [], questions: [], answered: [], earlier },
        });
        const r = await h.post<RunDto>(`/api/prs/${h.pr}/rereview`);
        expect(r.status).toBe(202);
        return r.body.id;
      };
      const tell = (id: number) =>
        h.post<RunWaitDto & RunDto>(`/api/prs/${h.pr}/fix-run`, { findings: [id], tell: { text: "It does not compile." }, wait: true });
      const copy = (items: ReviewItemDto[], from: ReviewItemDto) => items.find((i) => carriedOf(i)?.from === from.id) as ReviewItemDto;

      await h.push(h.s2);
      const first = await h.finish(await again(base.items, false));
      const once = copy(first.items, mine);
      await h.push(h.s3);
      const second = await again(first.items, waits);
      if (waits) {
        expect((await tell(once.id)).body.waiting).toMatchObject({ place: 1 });
        writeFileSync(join(h.root, "go"), "");
      }
      const last = (await h.finish(second)).items;
      const twice = copy(last, once);
      if (!waits) expect((await tell(twice.id)).status).toBe(202);
      const newest = () =>
        h.db.query("SELECT id, kind, idem_key AS key FROM review_run WHERE id > $id").all({ id: second }) as { id: number; key: string }[];
      expect(await waitFor(() => newest().length === 1)).toBe(true);
      expect(newest()).toMatchObject([{ kind: "fix" }]);
      expect(newest()[0]?.key).toContain(`:finding${twice.id}`);
      await h.finish(newest()[0]?.id as number);
      const file = (h.runCalls().at(-1) as unknown as { context: Record<string, string> }).context["fix-follow.md"];
      expect(file).toContain(`### Finding ${twice.id}`);
      expect(file).toContain("EARLIER-FIX-CANARY");
      expect(file).toContain("EARLIER-EDIT-CANARY");
      // Control: a finding without a fix result gets none of another finding, and its fix result does not show here.
      expect(file).not.toContain("OTHER-FIX-CANARY");
      const none = await tell(copy(last, copy(first.items, at(base.items, 30))).id);
      expect(none).toMatchObject({ status: 400, body: { error: expect.stringContaining("has no fix result to rework.") } });
    },
    SLOW,
  );
});

describe("findings that the user discarded", () => {
  type Full = Call & { context: Record<string, string>; agents: Record<string, { prompt: string }> };
  const RULE = 'Do not raise a finding with the state "discarded by the user" again, unless the code at that place changed.';
  const REFUTED = 'A candidate with the state "discarded by the user" in ./context/history.md is refuted';
  const LINE = "- ./context/history.md holds";
  // The finder call of the newest run, and all calls of that run folder.
  const newest = (h: Awaited<ReturnType<typeof setup>>) => {
    const c = h.runCalls().at(-1) as Full;
    return {
      ...c,
      prompts: Object.values(c.agents)
        .map((a) => a.prompt)
        .join("\n"),
    };
  };
  const start = async () => {
    const h = await setup();
    await h.brief("general");
    const review = async (kind: "review" | "rereview") => h.finish((await h.post<RunDto>(`/api/prs/${h.pr}/${kind}`)).body.id);
    const at = (d: RunDetail, line: number) => d.items.find((i) => i.kind === "finding" && i.anchor?.line === line) as ReviewItemDto;
    const act = async (it: ReviewItemDto, body: object) => {
      const r = await h.post<ReviewItemDto>(`/api/items/${it.id}`, { ...body, revision: it.revision });
      expect(r.status).toBe(200);
      return r.body;
    };
    const mark = (id: number, name: string, value: unknown) =>
      h.db
        .query("UPDATE review_item SET status = 'discarded', payload_json = json_set(payload_json, $path, json($value)) WHERE id = $id")
        .run({ id, path: `$.${name}`, value: JSON.stringify(value) });
    return { h, review, at, act, mark };
  };

  test(
    "a full review and Review changes read the discarded findings of all reviews, newest first, with the reason and the comment",
    async () => {
      const { h, review, at, act, mark } = await start();
      const a = await review("review");
      const reasoned = await act(await act(at(a, 3), { action: "discard" }), { action: "reason", code: "intended" });
      mark(at(a, 10).id, "declined", { run: 9, reason: "We keep it.\n## Not a heading", was: "new" });
      mark(at(a, 20).id, "discardedBy", "verify");
      mark(at(a, 30).id, "fixed", { id: 1, commit: "c".repeat(40), short: "ccccccc", was: "new" });
      const b = await review("review");
      const plain = await act(at(b, 35), { action: "discard" });
      const block = (it: ReviewItemDto, line: number, more: string[] = []) =>
        [
          `### Finding ${it.id}`,
          "",
          "- Path: src/app.ts",
          "- Side: new",
          `- Lines: ${line} at ${h.s1}`,
          `- Title: FINDING-CANARY-${line} Fix line ${line}.`,
          "- State: discarded by the user",
          ...more,
          "",
          "",
        ].join("\n");
      const HEAD = "## Findings that the user discarded in earlier reviews\n\n";
      const first = block(at(a, 10), 10, ["- Comment: We keep it. ## Not a heading"]) + block(reasoned, 3, ["- Reason: Intended"]);

      // The newest review stays in full, and the older discards follow it.
      const base = await review("review");
      const full = newest(h);
      expect(full.context["history.md"]).toContain(`- Run: ${b.run.id}\n`);
      expect(full.context["history.md"]).toEndWith((HEAD + first).slice(0, -1));
      expect(full.context["history.md"]?.split(`### Finding ${plain.id}\n`)).toHaveLength(2);

      await h.push(h.s2);
      await review("rereview");
      const next = newest(h);
      expect(next.context["history.md"]).toEndWith((HEAD + block(plain, 35) + first).slice(0, -1));
      expect(next.context["history.md"]).not.toContain("## Latest review");
      expect(next.stdin).toContain(LINE);
      expect(next.prompts).toContain(RULE);
      // The re-review discarded the rows that it carried, and line 20 lost its code. Neither is a reject of the user.
      const carried = h.db.query("SELECT status, count(*) AS n FROM review_item WHERE run = $run AND kind = 'finding' GROUP BY status");
      expect(carried.all({ run: base.run.id })).toEqual([{ status: "discarded", n: 5 }]);
      const ids = (text = "") => [...(text.split(HEAD)[1] ?? "").matchAll(/### Finding (\d+)/g)].map((m) => Number(m[1]));
      await review("review");
      expect(ids(newest(h).context["history.md"])).toEqual([plain.id, at(a, 10).id, reasoned.id]);
      const check = h.verifyCalls().at(-1) as Full;
      expect(Object.values(check.agents).some((a) => a.prompt.includes(REFUTED))).toBe(true);
    },
    SLOW,
  );

  test(
    "without a discarded finding in an older review the prompts and the files keep their bytes",
    async () => {
      const { h, review, at, act, mark } = await start();
      const a = await review("review");
      mark(at(a, 20).id, "discardedBy", "verify");
      mark(at(a, 30).id, "withdrawn", { run: 9, reason: "R.", was: "new" });
      const b = await review("review");
      await act(at(b, 35), { action: "discard" });
      await review("review");
      const full = newest(h);
      const banner = (full.context["history.md"] ?? "").split("## Latest review")[0] ?? "";
      const item = (line: number, state: string) => [
        `### Finding ${at(b, line).id}`,
        "",
        "- Path: src/app.ts",
        "- Side: new",
        `- Lines: ${line} at ${h.s1}`,
        "- Severity: minor",
        "- Category: Correctness",
        `- State: ${state}`,
        "",
        "Text:",
        "",
        `    FINDING-CANARY-${line} Fix line ${line}.`,
        "",
      ];
      expect(full.context["history.md"]).toBe(
        banner +
          [
            "## Latest review",
            "",
            `- Run: ${b.run.id}`,
            "- Profile: Review",
            "- Status: incomplete",
            `- Reviewed head: ${h.s1}`,
            "",
            "Summary:",
            "",
            "    Five lines change.",
            "",
            ...[3, 10, 20, 30].flatMap((l) => item(l, "new")),
            ...item(35, "discarded by the user"),
          ].join("\n"),
      );

      // Review changes of a PR without a discard: no file, no line in the prompt, and no rule of an agent.
      h.db.query("UPDATE review_item SET status = 'new' WHERE json_extract(payload_json, '$.discardedBy') IS NULL").run();
      h.db.query("UPDATE review_item SET payload_json = json_remove(payload_json, '$.withdrawn')").run();
      await h.push(h.s2);
      await review("rereview");
      const next = newest(h);
      expect(Object.keys(next.context)).not.toContain("history.md");
      expect(next.stdin + next.prompts).not.toContain("history.md");
    },
    SLOW,
  );

  test("the list of discarded findings has a size cap, and the oldest leave", async () => {
    const { h, review, at, act } = await start();
    const a = await review("review");
    const it = await act(at(a, 3), { action: "discard" });
    const n = 200;
    h.db
      .query(
        `WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < $n)
        INSERT INTO review_item (run, kind, payload_json, body, status, path, side, line, line_end)
        SELECT run, kind, payload_json, body, status, path, side, line, line_end FROM review_item, k WHERE id = $id`,
      )
      .run({ n, id: it.id });
    const text = rejectedFile(h.db, h.pr)?.text ?? "";
    const kept = text.split("### Finding ").length - 1;
    expect(kept).toBeGreaterThan(50);
    expect(Buffer.byteLength(text)).toBeLessThan(HISTORY_REJECTED_BYTES + 200);
    expect(text).toContain(`${n + 1 - kept} older discarded findings left out.`);
    expect(text).not.toContain(`### Finding ${it.id}\n`);
  });
});

describe("moved drafts", () => {
  test(
    "a re-review keeps the line of the user; a line that is not unique loses the accept, stays open, and asks for a check in each round",
    async () => {
      const h = await setup();
      await h.brief("general");
      const a = await h.finish((await h.post<RunDto>(`/api/prs/${h.pr}/review`)).body.id);
      const at = (line: number) => a.items.find((i) => i.kind === "finding" && i.anchor?.line === line) as ReviewItemDto;
      const act = async (it: ReviewItemDto, body: object) =>
        (await h.post<ReviewItemDto>(`/api/items/${it.id}`, { ...body, revision: it.revision })).body;
      const move = async (from: number, line: number) => act(await act(at(from), { action: "move", line }), { action: "accept" });
      const sure = await move(10, 11);
      const twice = await move(20, 22);
      const late = await act(at(30), { action: "accept" });
      expect([sure, twice].map((i) => [i.status, i.anchor?.line])).toEqual([
        ["accepted", 11],
        ["accepted", 22],
      ]);

      // Two new lines on top, and line 40 is now a second "line 22".
      const edits = Object.fromEntries(LINES.map((l) => [l, `line ${l} changed`]));
      const next = await h.commit([h.s1], { "src/app.ts": appText({ ...edits, 40: "line 22" }, ["// header", "// more"]) }, "next");
      await h.push(next);
      const open = { ...BASE_RESULT, findings: [], questions: [], answered: [], earlier: [] };
      h.runner.write({ fixture: h.stream(BASE_RESULT), rereview: open });
      const b = await h.finish((await h.post<RunDto>(`/api/prs/${h.pr}/rereview`)).body.id);
      const copy = (list: ReviewItemDto[], from: ReviewItemDto) => list.find((i) => carriedOf(i)?.from === from.id) as ReviewItemDto;
      expect([copy(b.items, sure).status, copy(b.items, sure).anchor?.line, carriedOf(copy(b.items, sure))?.unplaced]).toEqual([
        "accepted",
        13,
        undefined,
      ]);
      const file = (h.runCalls().at(-1) as Call & { context: Record<string, string> }).context["findings.md"] as string;
      expect(file.slice(file.indexOf(`## Finding ${sure.id}\n`))).toMatch(
        /- Lines: 11 at \w+\n- Severity: minor\n\nCode at the finding:\n\n {4}line 11\n/,
      );
      const lost = copy(b.items, twice);
      expect([lost.status, lost.anchor?.line, carriedOf(lost)]).toEqual([
        "new",
        22,
        { from: twice.id, verdict: "open", reason: NO_VERDICT, since: h.s1, unplaced: 22 },
      ]);
      expect([copy(b.items, late).status, copy(b.items, late).anchor?.line]).toEqual(["accepted", 32]);
      const plan = (await h.json<PostPlanDto>(`/api/prs/${h.pr}/post-plan`)).body;
      expect(plan.posts.flatMap((p) => p.items.map((i) => i.id)).sort()).toEqual([copy(b.items, sure).id, copy(b.items, late).id].sort());

      // Nobody checked the line, so the next re-review asks again, with the line that the user chose.
      await h.push(await h.commit([next], { "docs/notes.md": "notes\n" }, "third"));
      const c = await h.finish((await h.post<RunDto>(`/api/prs/${h.pr}/rereview`)).body.id);
      const again = copy(c.items, lost);
      expect([again.status, again.anchor?.line, carriedOf(again)?.unplaced]).toEqual(["new", 22, 22]);
    },
    SLOW,
  );

  test(
    "a move while the re-review ends never goes back to the line that the check read",
    async () => {
      const h = await setup();
      await h.brief("general");
      const a = await h.finish((await h.post<RunDto>(`/api/prs/${h.pr}/review`)).body.id);
      const row = h.db.query("SELECT * FROM review_item WHERE id = $id").get({
        id: a.items.find((i) => i.kind === "finding" && i.anchor?.line === 10)?.id as number,
      }) as ItemRow;
      const files = { newFiles: new Map([["src/app.ts", appText({}, ["// header", "// more"])]]), oldFiles: new Map() };
      const item = { ...earlierItem(row), finding: { ...earlierItem(row).finding, anchorText: "line 10" } };
      const { checked } = validateEarlier({ diff: "", ...files, earlier: [], items: [item] });
      h.db.query("UPDATE review_item SET line = 12, line_end = 12, status = 'accepted' WHERE id = $id").run({ id: row.id });
      const carry = { base: a.run.id, since: h.s1, sinceBase: null, incomplete: false, items: [{ ...row, status: "accepted" as const }] };
      const [copy] = carryOver(h.db, carry, checked).open;
      expect([copy?.status, JSON.parse(copy?.payload_json ?? "{}").carried.unplaced]).toEqual(["new", 12]);
    },
    SLOW,
  );
});

// docs/plans/review-v2/recheck-findings.md section 6.1. tests/review/recheck.test.ts covers the re-check phase and its proposals.
describe("posted findings in a re-review", () => {
  test(
    "prompt 2.10: the finder gets no posted finding, a verdict for one drops, and the run proposes no resolve",
    async () => {
      const h = await setup();
      await h.brief("general");
      const base = await h.finish((await h.post<RunDto>(`/api/prs/${h.pr}/review`)).body.id);
      const at = (line: number) => base.items.find((i) => i.kind === "finding" && i.anchor?.line === line) as ReviewItemDto;
      // Four posted inline findings. 9003 is resolved already. Another person started 9004 (a reply of mine cannot start a thread).
      const posted: [number, number, string, number][] = [
        [3, 9001, FAKE_USER, 0],
        [10, 9002, FAKE_USER, 0],
        [20, 9003, FAKE_USER, 1],
        [30, 9004, "asmith", 0],
      ];
      for (const [line, root, author, resolved] of posted) {
        const it = at(line);
        h.db.query("UPDATE review_item SET status = 'posted' WHERE id = $id").run({ id: it.id });
        h.db
          .query(
            `INSERT INTO post (pr, run, kind, idem_key, body, destination_json, items_json, state, remote_id, remote_version, created_at, updated_at)
            VALUES ($pr, $run, 'inline', $key, $body, '{}', $items, 'confirmed', $root, 0, 1, 1)`,
          )
          .run({ pr: h.pr, run: base.run.id, key: `k${root}`, body: it.body, items: JSON.stringify([{ id: it.id, revision: 0 }]), root });
        h.db
          .query(
            `INSERT INTO comment (pr, comment_id, version, parent_id, root_id, author_slug, author_name, text, thread_resolved, created_at, updated_at)
            VALUES ($pr, $root, 0, NULL, $root, $author, $author, $body, $resolved, 5, 5)`,
          )
          .run({ pr: h.pr, root, author, body: it.body, resolved });
      }
      // An open reply draft of mine in thread 9002.
      h.db
        .query(
          `INSERT INTO review_item (run, kind, payload_json, body, status, thread) VALUES ($run, 'reply', $payload, 'Mine.', 'new', 9002)`,
        )
        .run({
          run: base.run.id,
          payload: JSON.stringify({ thread: 9002, action: "reply", body: "Mine.", reason: "R.", evidenceStatus: "code", replyTo: 9002 }),
        });

      await h.push(h.s2);
      const fixed = (line: number) => ({
        id: at(line).id,
        status: "fixed",
        reason: `Line ${line} is fixed at src/app.ts:${line + 2}.`,
        path: null,
        line: null,
      });
      h.runner.write({
        fixture: h.stream(BASE_RESULT),
        rereview: {
          summary: "No new findings.",
          risks: [],
          questions: [],
          coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
          findings: [],
          earlier: [fixed(3), fixed(10), fixed(30), { id: at(35).id, status: "open", reason: "Still there.", path: null, line: null }],
        },
      });
      const d = await h.finish((await h.post<RunDto>(`/api/prs/${h.pr}/rereview`)).body.id);
      // The re-check phase runs first (RECHECK_POSTED). The fake gives open for each posted finding, so it proposes nothing.
      const call = h.runCalls().at(-1) as Call & { context: Record<string, string> };
      expect(call.stdin).toContain(`Earlier findings: ${at(35).id}\n`);
      expect(call.stdin).not.toContain("Posted findings");
      expect(call.context["findings.md"]?.match(/^## Finding \d+$/gm)).toEqual([`## Finding ${at(35).id}`]);
      // A posted finding is no earlier finding of the run, so the app drops its verdict.
      expect(d.run.summary?.coverage.skipped).toEqual(
        [3, 10, 30].map((l) => `Verdict for finding ${at(l).id} dropped: the ID is not an earlier finding.`),
      );
      expect(d.items.filter((i) => i.kind === "reply")).toEqual([]);
      // The posted findings keep their status. Only the carried one gets a copy.
      expect(d.items.filter((i) => i.kind === "finding").map((i) => carriedOf(i)?.from)).toEqual([at(35).id]);
      const drafts = (await h.json<ReviewItemDto[]>(`/api/prs/${h.pr}/reply-drafts`)).body;
      expect(drafts.map((i) => [(i.payload as ReplyPayload).thread, i.body])).toEqual([[9002, "Mine."]]);
      expect((await h.json<PostPlanDto>(`/api/prs/${h.pr}/post-plan`)).body.posts).toEqual([]);
    },
    SLOW,
  );
});
