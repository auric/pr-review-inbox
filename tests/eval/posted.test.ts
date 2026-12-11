// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/recheck-findings.md WP-RK5: the synthetic re-review cases of set posted. Each posted finding has the right
// re-check verdict as truth, the case applies to its base, and a run with the fake CLI keeps each truth verdict through validation.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildRepo, loadCases, mapSpot, SETS } from "../../scripts/eval/cases";
import type { EvalResult } from "../../scripts/eval/score";
import { parseDiff } from "../../src/server/review/diffmap";
import { git } from "../../src/server/review/git";
import { recheckVerdicts } from "../../src/shared/review";
import { claudeStream } from "../support/review-fixture";

const SLOW = 120_000;
const ROOT = resolve(import.meta.dir, "../..");
const RUN = join(ROOT, "scripts/eval/run.ts");
const NO_REAL = join(ROOT, "tests/support/no-real-claude.ts");
const FAKE = join(ROOT, "tests/support/fake-claude.ts");

const TMP = mkdtempSync(join(tmpdir(), "rl-eval-posted-test-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));
let n = 0;
const temp = (name: string) => {
  const d = join(TMP, `${name}-${n++}`);
  mkdirSync(d, { recursive: true });
  return d;
};

const cases = loadCases("all", SETS.posted);

describe("set posted", () => {
  test("each posted finding has a truth verdict, a matching later thread state, and no answer; each verdict has 2 findings or more", () => {
    expect(cases.length).toBeGreaterThan(0);
    const all = cases.flatMap((c) => {
      expect({ id: c.id, rereview: !!c.rereview, threads: c.threads ?? [] }).toEqual({ id: c.id, rereview: true, threads: [] });
      return c.rereview?.earlier ?? [];
    });
    for (const e of all)
      expect({ id: e.id, status: e.status, verdict: e.recheck !== undefined, resolved: e.resolved }).toEqual({
        id: e.id,
        status: "posted",
        verdict: true,
        // verdictOk reads a close as right for a thread that you resolved later. Only open keeps the thread open.
        resolved: e.recheck !== "open",
      });
    const per = Object.groupBy(all, (e) => e.recheck ?? "none");
    for (const v of recheckVerdicts) expect({ v, count: (per[v]?.length ?? 0) >= 2 }).toEqual({ v, count: true });
  });

  test(
    "each case applies to its base, each anchor holds its text at the earlier head, and the head keeps or drops it by the truth",
    async () => {
      for (const c of cases) {
        const repo = await buildRepo(c, temp(c.id));
        const since = repo.since as string;
        const moved = parseDiff(await git(["--git-dir", repo.url, "diff", "--no-renames", since, repo.head], { env: repo.env }));
        const headFiles = (await git(["--git-dir", repo.url, "ls-tree", "-r", "--name-only", repo.head], { env: repo.env })).split("\n");
        for (const e of c.rereview?.earlier ?? []) {
          const at = `${c.id} ${e.id}`;
          const p = e.payload;
          expect({ at, path: p.path, side: p.side, line: p.line, lineEnd: p.lineEnd ?? p.line }).toEqual({
            at,
            path: e.path,
            side: e.side,
            line: e.lines[0],
            lineEnd: e.lines[1],
          });
          const text = (await repo.show(since, e.path)).split("\n");
          expect({ at, anchor: text[e.lines[0] - 1] }).toEqual({ at, anchor: p.anchorText });
          const m = mapSpot(moved, e);
          if (e.recheck === "open" || e.recheck === "invalid") {
            // The same code stays at the head, so the problem (open) or the wrong claim (invalid) is unchanged.
            const head = m && (await repo.show(repo.head, m.path)).split("\n")[m.lines[0] - 1];
            expect({ at, head }).toEqual({ at, head: p.anchorText });
          } else {
            expect({ at, mapped: m }).toEqual({ at, mapped: null });
            // fixed: the file stays and its code changed. outdated: the named code is gone from every file of the head.
            if (e.recheck === "fixed") expect({ at, file: headFiles.includes(e.path) }).toEqual({ at, file: true });
            const grep = Bun.spawnSync(["git", "--git-dir", repo.url, "grep", "-F", "-q", p.anchorText.trim(), repo.head], {
              env: repo.env,
            });
            expect({ at, found: grep.exitCode === 0 }).toEqual({ at, found: false });
          }
        }
      }
    },
    SLOW,
  );

  test("bun run eval -- --set posted --rereview prints the plan of the set", async () => {
    const p = Bun.spawn([process.execPath, "--preload", NO_REAL, RUN, "--set", "posted", "--rereview"], {
      cwd: ROOT,
      stdout: "pipe",
      stderr: "pipe",
      timeout: SLOW,
    });
    const stdout = await new Response(p.stdout).text();
    expect(await p.exited).toBe(2);
    expect(stdout).toContain(`Eval plan: ${cases.length} cases, 1 repeat, profile general, set posted, re-reviews.`);
  });

  test(
    "a fake run with --recheck marks each posted finding unanswered, and the truth verdicts pass validation unchanged",
    async () => {
      const dir = temp("fake");
      const scenario = join(dir, "scenario.json");
      const coverage = { read: [], skipped: [], unavailable: [], notChecked: [] };
      // The seeded earlier run is the first run of each temp database, so the posted findings are items 1 to N in case order.
      const order = cases.map((c) => (c.rereview?.earlier ?? []).map((e) => e.recheck));
      for (const o of order) expect(o).toEqual(order[0] as typeof o);
      const rechecked = (order[0] ?? []).map((verdict, i) => ({
        id: i + 1,
        verdict,
        reason: `Truth verdict ${verdict}.`,
        reply: verdict === "invalid" ? "Thanks for the check. The code handles this case, so the point does not apply." : "",
      }));
      writeFileSync(
        scenario,
        JSON.stringify({
          record: join(dir, "calls.jsonl"),
          auth: { loggedIn: true, authMethod: "claude.ai", projectsDirectory: join(dir, "projects") },
          fixture: claudeStream(dir, "eval", "claude-synthetic/review-agent-tree.jsonl", {
            summary: "s",
            risks: [],
            questions: [],
            coverage,
            findings: [],
          }),
          rereview: { summary: "Fake re-review.", risks: [], questions: [], coverage, findings: [], earlier: [] },
          recheck: { rechecked },
          delayMs: 1,
        }),
      );
      const out = join(dir, "out");
      const p = Bun.spawn(
        [
          process.execPath,
          "--preload",
          NO_REAL,
          RUN,
          "--set",
          "posted",
          "--rereview",
          "--recheck",
          "--verifier",
          "off",
          "--out",
          out,
          "--runner",
          process.execPath,
          FAKE,
          scenario,
        ],
        {
          cwd: ROOT,
          env: { ...process.env, REVIEW_LOOP_DATA_DIR: temp("live"), LOCALAPPDATA: temp("appdata"), XDG_DATA_HOME: temp("xdg") },
          stdout: "pipe",
          stderr: "pipe",
          timeout: SLOW * 2,
        },
      );
      const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
      expect({ code: await p.exited, stderr }).toEqual({ code: 0, stderr: "" });
      expect(stdout).toContain(`[${cases.length}/${cases.length}]`);
      const [file] = readdirSync(out).filter((f) => f.endsWith(".json"));
      const result = JSON.parse(readFileSync(join(out, file as string), "utf8")) as EvalResult;
      expect(result.cases.map((c) => c.id)).toEqual(cases.map((c) => c.id));
      for (const c of result.cases)
        expect({ id: c.id, unanswered: c.earlier?.map((e) => e.unanswered) }).toEqual({
          id: c.id,
          unanswered: [true, true, true, true],
        });
      for (const r of result.runs) {
        expect({ id: r.case, status: r.status }).toEqual({ id: r.case, status: "completed" });
        expect(r.phases?.find((x) => x.name === "recheck")?.failed).toBeUndefined();
        // open makes no proposal. fixed, invalid, and outdated each make a resolve proposal.
        const want = (cases.find((c) => c.id === r.case)?.rereview?.earlier ?? []).filter((e) => e.recheck !== "open").map((e) => e.id);
        expect({ id: r.case, resolves: [...(r.resolves ?? [])].sort() }).toEqual({ id: r.case, resolves: want.sort() });
        // validateRechecked writes a line for each verdict that it changes.
        expect(r.coverage).toBeTruthy();
        expect({ id: r.case, changed: (r.coverage?.notChecked ?? []).filter((l) => l.includes("changed to")) }).toEqual({
          id: r.case,
          changed: [],
        });
      }
    },
    SLOW * 2,
  );
});
