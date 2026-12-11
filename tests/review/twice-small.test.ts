// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The hidden variant "twice-small" (docs/eval/results.md, section "2026-11-29 next variants"): the arms of "twice" only up to
// TWICE_SMALL_MAX_LINES changed lines. Review runs with the fake CLI, a temp git remote, and a temp data folder. No test starts the real CLI.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { writeConfig } from "../../src/server/config";
import { createLive } from "../../src/server/live";
import { changedLineCount, SHIPPED_PROFILES, TWICE_SMALL_MAX_LINES, twice, twiceSmall } from "../../src/server/review/catalog";
import { parseDiff } from "../../src/server/review/diffmap";
import { git, gitEnv } from "../../src/server/review/git";
import { createReviewJobs } from "../../src/server/review/jobs";
import { diffArgs } from "../../src/server/review/workspace";
import { createSecrets } from "../../src/server/secrets";
import { createSettings } from "../../src/server/settings";
import type { ProfileInput, RunDetail, RunDto, Variant } from "../../src/shared/dto";
import { REVIEW_PROMPT_VERSION } from "../../src/shared/review";
import { FAKE_TOKEN, FAKE_USER } from "../support/fake-bitbucket";
import { readRecords } from "../support/fake-claude";
import { claudeStream, fakeRunner, reviewRemote, stubListTools } from "../support/review-fixture";

process.env.REVIEW_LOOP_SECRETS = "memory";
console.log(`twice-small.test.ts imported from ${Bun.resolveSync("../../src/server/review/jobs", import.meta.dir)}`);

const SLOW = 120_000;
const general = SHIPPED_PROFILES[0] as (typeof SHIPPED_PROFILES)[number];

const dirs: string[] = [];
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

type Call = { argv: string[]; cwd: string; stdin: string; agents: Record<string, { prompt: string }> };
const flag = (argv: string[], name: string) => argv[argv.indexOf(name) + 1] as string;
const NONE = { read: [], skipped: [], unavailable: [], notChecked: [] };
const RESULT = { summary: "One line.", risks: [], questions: [], coverage: NONE, findings: [] };

describe("twiceSmall (the size gate)", () => {
  test("arm 2 runs up to the limit; twice wins; the variant alone turns it on; the removed name lenses3 does nothing", () => {
    expect(TWICE_SMALL_MAX_LINES).toBe(650);
    const on = { variants: ["twice-small" as const] };
    expect(twiceSmall(on, 0)).toEqual({ lines: 0, max: 650, ran: true });
    expect(twiceSmall(on, 649)).toEqual({ lines: 649, max: 650, ran: true });
    expect(twiceSmall(on, 650)).toEqual({ lines: 650, max: 650, ran: true });
    expect(twiceSmall(on, 651)).toEqual({ lines: 651, max: 650, ran: false });
    expect(twiceSmall({ variants: [] }, 10)).toBeNull();
    expect(twiceSmall({ variants: ["twice", "twice-small"] }, 10)).toBeNull();
    expect(twice({ variants: ["twice", "twice-small"] })).toBe(true);
    expect(twiceSmall({ variants: ["lenses3", "twice-small"] as Variant[] }, 10)).toEqual({ lines: 10, max: 650, ran: true });
    expect(twice({ variants: ["twice-small"] })).toBe(false);
  });
});

// extra: the added lines of one more file in the source commit. 0: no file.
async function setup(extra: number) {
  const root = mkdtempSync(join(tmpdir(), "rl-twice-small-"));
  dirs.push(root);
  const big: Record<string, string> =
    extra > 0 ? { "src/big.ts": Array.from({ length: extra }, (_, i) => `export const v${i} = ${i};\n`).join("") } : {};
  const remote = await reviewRemote(root, { 2: "source" }, big);
  const runner = fakeRunner(root);
  runner.write({ fixture: claudeStream(root, "s0", "claude-synthetic/review-agent-tree.jsonl", RESULT) });
  const profiles: ProfileInput[] = [
    general,
    { ...general, id: "small", name: "Small", variants: ["twice-small"] },
    { ...general, id: "both", name: "Both", variants: ["twice", "twice-small"] },
  ];
  const dir = join(root, "data");
  writeConfig(dir, { baseUrl: "http://127.0.0.1:9", userSlug: FAKE_USER, notifications: false, markAi: false, profiles });
  const secrets = createSecrets(null);
  await secrets.set(FAKE_TOKEN);
  const settings = createSettings({ dir, secrets });
  const db = settings.db() as Database;
  const review = createReviewJobs({
    settings,
    live: createLive(),
    dataDir: dir,
    runnerCommand: runner.command,
    gitRemote: remote.gitRemote,
    listTools: stubListTools,
  });
  cleanup.unshift(async () => {
    await review.stop();
    settings.close();
  });
  const { id: pr } = db
    .query(
      `INSERT INTO pull_request (project, repo, pr_id, title, description, author_slug, author_name, my_role, state, source_head, target_head,
        source_branch, target_branch, updated_date, on_dashboard, followed)
      VALUES ('PROJ', 'repo', 2, 'Synthetic change', NULL, 'asmith', 'Alex Smith', 'REVIEWER', 'OPEN', $source, $target,
        'feature', 'main', 1000, 1, 1) RETURNING id`,
    )
    .get({ source: remote.source, target: remote.target }) as { id: number };
  const run = async (profile: string) => {
    const r = review.review(db, pr, profile);
    expect(r.status).toBe(202);
    const id = (r as { run: RunDto }).run.id;
    await review.wait();
    return review.run(db, id) as RunDetail;
  };
  const calls = () => readRecords<Call>(join(root, "calls.jsonl")).filter((c) => c.argv?.includes("-p"));
  const isVerify = (c: Call) => flag(c.argv, "--json-schema").includes('"verdicts"');
  const finders = () => calls().filter((c) => !isVerify(c));
  const arms = () => finders().map((c) => (basename(dirname(c.cwd)).endsWith("-2") ? 2 : 1));
  // The changed lines of the PR diff with the app's diff arguments, from the merge base.
  const lines = async () => {
    const env = gitEnv(join(root, "empty.gitconfig"));
    const g = async (args: string[]) => (await git(["--git-dir", remote.remote, ...args], { env })).trim();
    const base = await g(["merge-base", remote.target, remote.source]);
    return changedLineCount(parseDiff(await git(["--git-dir", remote.remote, "diff", ...diffArgs, base, remote.source], { env })));
  };
  const version = (id: number) =>
    (db.query("SELECT prompt_version FROM review_run WHERE id = $id").get({ id }) as { prompt_version: string }).prompt_version;
  return { run, calls, finders, arms, lines, version };
}

describe("review runs of the variant twice-small", () => {
  test(
    "under the limit, two arms run and the summary records the gate",
    async () => {
      const h = await setup(0);
      const n = await h.lines();
      expect(n).toBeGreaterThan(0);
      expect(n).toBeLessThan(TWICE_SMALL_MAX_LINES);
      const d = await h.run("small");
      expect(d.run.status).toBe("completed");
      expect(h.arms().sort()).toEqual([1, 2]);
      expect(d.run.summary?.runs?.count).toBe(2);
      expect(d.run.summary?.twiceSmall).toEqual({ lines: n, max: TWICE_SMALL_MAX_LINES, ran: true });
      expect(h.version(d.run.id)).toBe(`${REVIEW_PROMPT_VERSION}+twice-small`);
    },
    SLOW,
  );

  test(
    "at the limit, two arms run",
    async () => {
      const base = await (await setup(0)).lines();
      const h = await setup(TWICE_SMALL_MAX_LINES - base);
      expect(await h.lines()).toBe(TWICE_SMALL_MAX_LINES);
      const d = await h.run("small");
      expect(h.arms().sort()).toEqual([1, 2]);
      expect(d.run.summary?.twiceSmall).toEqual({ lines: TWICE_SMALL_MAX_LINES, max: TWICE_SMALL_MAX_LINES, ran: true });
    },
    SLOW,
  );

  test(
    "over the limit, the run is a plain one-arm review with the same finder input, and the summary says why",
    async () => {
      const base = await (await setup(0)).lines();
      const h = await setup(TWICE_SMALL_MAX_LINES + 1 - base);
      expect(await h.lines()).toBe(TWICE_SMALL_MAX_LINES + 1);
      const d = await h.run("small");
      expect(d.run.status).toBe("completed");
      expect(h.arms()).toEqual([1]);
      expect(d.run.summary?.runs).toBeUndefined();
      expect(d.run.summary?.twiceSmall).toEqual({ lines: TWICE_SMALL_MAX_LINES + 1, max: TWICE_SMALL_MAX_LINES, ran: false });
      // A fresh data folder with the same remote content gives the plain run. Only the profile name differs.
      const g = await setup(TWICE_SMALL_MAX_LINES + 1 - base);
      const plain = await g.run("general");
      expect(plain.run.summary?.twiceSmall).toBeUndefined();
      const [a, b] = [g.finders()[0], h.finders()[0]] as [Call, Call];
      // Each setup commits at its own time, so the commit IDs differ.
      const norm = (t: string) => t.replace(/\b[0-9a-f]{40}\b/g, "<sha>");
      expect(norm(b.stdin.replace("- Profile: Small", "- Profile: Review"))).toBe(norm(a.stdin));
      expect(b.agents).toEqual(a.agents);
    },
    SLOW,
  );

  test(
    "with twice on too, twice wins: two arms run and the summary has no gate",
    async () => {
      const base = await (await setup(0)).lines();
      const h = await setup(TWICE_SMALL_MAX_LINES + 1 - base);
      const d = await h.run("both");
      expect(h.arms().sort()).toEqual([1, 2]);
      expect(d.run.summary?.twiceSmall).toBeUndefined();
    },
    SLOW,
  );
});
