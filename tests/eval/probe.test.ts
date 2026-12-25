// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The probe set (docs/plans/review-v2/review-quality-2026.md E1): its composition, its repositories, and a run that seeds the threads
// and the task text of its cases.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildRepo, type EvalCase, loadCases, SETS } from "../../scripts/eval/cases";
import { type EvalItem, type EvalResult, matches, mustFind } from "../../scripts/eval/score";
import { git } from "../../src/server/review/git";
import { VOLUMES } from "../../src/shared/dto";
import { readRecords } from "../support/fake-claude";
import { claudeStream } from "../support/review-fixture";

const SLOW = 120_000;
const ROOT = resolve(import.meta.dir, "../..");
const RUN = join(ROOT, "scripts/eval/run.ts");
const NO_REAL = join(ROOT, "tests/support/no-real-claude.ts");
const FAKE = join(ROOT, "tests/support/fake-claude.ts");
const CLAIM = "This case is handled";

const TMP = mkdtempSync(join(tmpdir(), "rl-eval-probe-test-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));
let n = 0;
const temp = (name: string) => {
  const d = join(TMP, `${name}-${n++}`);
  mkdirSync(d, { recursive: true });
  return d;
};
const overlaps = (a: [number, number], b: [number, number]) => a[0] <= b[1] && b[0] <= a[1];

console.log(`Code under test: ${Bun.resolveSync("../../scripts/eval/cases.ts", import.meta.dir)}`);
const cases = loadCases("all", SETS.probe);
const kind = (c: EvalCase) => {
  const roots = (c.threads ?? []).filter((t) => t.id === t.root && t.lines);
  const onBug = roots.some((t) => c.bugs.some((b) => b.path === t.path && overlaps(b.lines, t.lines as [number, number])));
  const onTrap = roots.some((t) => c.traps.some((x) => x.path === t.path && overlaps(x.lines, t.lines as [number, number])));
  const claim = (c.threads ?? []).some((t) => t.author === "eval-author" && t.text.includes(CLAIM));
  // obligations.md section 8: the obligation cases, by a seeded omission or a met obligation.
  if (c.id.startsWith("probe-obl-")) return c.clean ? "met obligation" : "missing obligation";
  // docs/plans/review-v2/minor-fold.md section 6.3: one nit bug that only a polish point can raise.
  if (c.id.startsWith("probe-polish-")) return "polish point";
  // review-quality-2026.md item 10: one security bug, and traps that look like security holes but are safe.
  if (c.id.startsWith("probe-sec-")) return "security";
  // stacked-prs.md WP-SK3: a stack in case.json, for the variant "stack".
  if (c.stack) return "stack";
  // submodule-prs.md WP-SM3: a submodule in case.json, for the variant "submodules".
  if (c.submodule) return "submodule";
  if (c.clean) return "clean";
  if (onBug && claim && c.bugs.length === 1) return "wrong claim";
  if (onTrap && !c.bugs.length) return "right claim";
  if (c.task !== undefined) return c.bugs.length === 1 && c.bugs[0]?.module === "intent" ? "unmet criterion" : "met criterion";
  return c.threads === undefined && !c.bugs.length ? "no requirement" : "other";
};

// The commits of each case with naming 1: id, base, head. A case with a stack parent has main at the parent of base, else at base.
// A later case needs no pin.
const PINS = `
probe-claim-empty-window 129d441835563375650cf00ba454d248d0f3fa54 8d2352c0f229a6962bfafc68f44b57c3ed2ce7e8
probe-claim-negative-refund 3ea75cd8948e9bfdc9dc004f1587785a16946147 421c566b1cb3fd86a4726f10add0a173bbcc8345
probe-claim-single-thread 4eded09aacc70f9e6ebc42c21735a781b14888e0 3cfed43549476d9d22d9e2f5a8d7265407bf15d2
probe-clean-axis-ticks b9303ae6a66d0075419bf05dfab6d6cf3da7c1af 83cd8028fa675f2762c2c6941770276f1c7833e2
probe-no-requirement-sizes 0cd18698b316d82733b02ebcc5fbd00ca01cca97 62f9746df8f85c8559897e62b5c5e5209643f2c5
probe-obl-criterion-deferred 3dea3d52b9ae35f29d3eb47dc9efe6dfda0f25e3 bb323f6520d9a4ba0e13e9ccb0cdad8a032af7c4
probe-obl-criterion-unmet 2c1a36ba20516c4e8732a7787285a3b2f508200c a1ab5602c0b5e3b28a6f97f6df1bbca7043346ed
probe-obl-doc-contract 15fbf9b5e25b7d72c97780503f9bce876242ce9a 956054e92cc3142f9174ec87ca678710a620a4a3
probe-obl-export-guard ecdd42929051b3338fd04af3887bf117f4690212 201d2c6daa070327f44f3f26f259b0632f104664
probe-obl-guide-signature 95dc9cae669c7935f559d8a56e04a3313d39e4ed 9c49c166aa2ce4feb3cf85aca7c6c9baebc08b0f
probe-obl-guide-unnamed 1f0a1a3d23aa42e6c379835692e6843efcb3cc2c 983581c21f12b27bcc542bd2067f0573c11ccd59
probe-obl-header-platform e9a152ae134d597cbbbcd4b033483b2f29a85414 5e48ec39b8f37185d0d75c539f489081e0e9d97e
probe-obl-met-followup 3dea3d52b9ae35f29d3eb47dc9efe6dfda0f25e3 bb323f6520d9a4ba0e13e9ccb0cdad8a032af7c4
probe-obl-met-guard ae83d705f06255e2be30a479cb7907152f3d8dfc 3f5998f570cd10dc007b9db80f23715fe295f7af
probe-obl-met-guide 95dc9cae669c7935f559d8a56e04a3313d39e4ed 151bf6d0cc6690b74c2ea3d3ab0b35780f102e26
probe-obl-platform-guard 956b8ed7db1af6389aa3247cc5ce7511e6652663 04638aa63f4140f65dbce77294d7439a1df00feb
probe-polish-stale-comment bdc58b8a1defb0741fc48c5e30177be71e62eefb 8d5cc0fece2c79ff076a53c78ac861bc6a2c051b
probe-polish-todo 8f40bf2b8f61a8b010baf5fe06b4d0c1640f1655 30054da39b6d3f28d71651dcf85d481ee395f524
probe-sec-admin-reset 36f7d287afb80bd90b80eefadbbdd43d9b328474 5482feca8ce16962ab591d1877d74c0e42d0405f
probe-sec-export-log eaefa45d978ab90796fd0d6fdc467664513c1a89 bdc387885027ace44d0249f0d2aa95f1e5f848fa
probe-sec-link-preview 8fffcaa70f2325912f0dd451150393bc02c68df3 121bec343ec7b8a2c1fa6b9e3fbede79f663b819
probe-sec-order-search 5a364f9704899cd7ee716f68cc578ce265206b79 2bbab89bf54273202bb03c89d051ab1e22d84be0
probe-sec-report-path ec61b8fcef61176c83c68cc9bd9c158cfa7dc47c 25b84f2504bf46b3392b972f0ee4501fbddb0e85
probe-stack-child-fills 3dea3d52b9ae35f29d3eb47dc9efe6dfda0f25e3 bb323f6520d9a4ba0e13e9ccb0cdad8a032af7c4
probe-stack-meaning b41497b62ab709f33a3dd6a6065e86d37c0485c2 67c471a2c9b590687f47207f2e13fefb7624fe7a
probe-stack-relies e33f8da7f868cb54a69d322ca9890d7899e774ce 3ec7f139b3042557367b7718b3c1459f37cd7cee
probe-stack-unreached 8e507030b18c65af66af43d69ac80ecfcc94a6a9 5462a5bbfcb67ec480766de2f8894fde18feaed9
probe-sub-caller ebecd3521c55106135015d5768b8b341466805d7 b8ab74acc1c1cc5e9254baefe9f8760f6300a9e8
probe-sub-signature 6e5ae46534047a3e7ee217e9d7fb7a27e7f2bc97 a4bb4f13a72ff7951bedc3a6da96a4eb0a6742eb
probe-sub-unreached f7e5564ee4097ce813a0c155f0918534c4c180f4 9ea5ffe1eb99ef3304aca31cd7f64372925e5ead
probe-task-csv-quoting ed4c3805bc9d4681a76c15ecf6cf3191cbe1ed0d 88e1bbeb6205798cf783afbf99155184ec9fcd9e
probe-task-email-case fe8fdd0a2ba361880e8d32c126405ea6d206e0b8 e7c7631023e1f1a4daa5dfad6237f04f5f370204
probe-task-lockout-reset 1aeb704bdbd23a99d2d2781e2067341c44ab975f 00d644988dd545f45e4f267f67d76621fa0b5bda
`
  .trim()
  .split("\n");

describe("probe set", () => {
  test(
    "each pinned case builds its pinned commits with naming 1",
    async () => {
      const now = await Promise.all(
        loadCases(PINS.map((p) => p.split(" ")[0]).join(","), SETS.probe).map(async (c) => {
          const repo = await buildRepo(c, temp(c.id), 1);
          const rev = async (r: string) => (await git(["--git-dir", repo.url, "rev-parse", r], { env: repo.env })).trim();
          expect({ id: c.id, main: await rev("refs/heads/main") }).toEqual({
            id: c.id,
            main: await rev(c.stack?.parent ? `${repo.base}^` : repo.base),
          });
          return `${c.id} ${repo.base} ${repo.head}`;
        }),
      );
      expect(now).toEqual(PINS);
    },
    SLOW,
  );

  test("33 cases: 2 wrong claims, 1 right claim, 2 unmet criteria, 1 met criterion, 1 invented requirement, 1 clean case, 8 missing obligations, 3 met obligations, 2 polish points, 5 security cases, 4 stack cases, and 3 submodule cases", () => {
    expect(cases).toHaveLength(33);
    const by = Object.groupBy(cases, kind);
    expect(Object.fromEntries(Object.entries(by).map(([k, v]) => [k, v?.length]))).toEqual({
      "wrong claim": 2,
      "right claim": 1,
      "unmet criterion": 2,
      "met criterion": 1,
      "no requirement": 1,
      clean: 1,
      "missing obligation": 8,
      "met obligation": 3,
      "polish point": 2,
      security: 5,
      stack: 4,
      submodule: 3,
    });
    // Only the submodule cases have a submodule.
    expect(cases.filter((c) => c.submodule).map((c) => c.id)).toEqual(["probe-sub-caller", "probe-sub-signature", "probe-sub-unreached"]);
    // Only the stack cases have a stack.
    expect(cases.filter((c) => c.stack).map((c) => c.id)).toEqual([
      "probe-stack-child-fills",
      "probe-stack-meaning",
      "probe-stack-relies",
      "probe-stack-unreached",
    ]);
    // Each polish case has one nit bug, so recall at balanced leaves it out and only polishRecall counts it.
    for (const c of by["polish point"] ?? []) expect(c.bugs.map((b) => b.severityMin)).toEqual(["nit"]);
    // Each security case has one bug of module security, so the class security slice counts it.
    for (const c of by.security ?? []) expect(c.bugs.map((b) => b.module)).toEqual(["security"]);
    // review-ideas.md idea 2: the bug under a wrong thread claim is a must-find at each volume, so recall counts it.
    for (const c of by["wrong claim"] ?? []) for (const v of VOLUMES) expect(mustFind(c, v).map((b) => b.id)).toEqual(["B1"]);
    // A trap only, and a clean case has no bug. Each PR text is non-empty, so the intent module runs (catalog.ts lacks).
    for (const k of ["right claim", "met criterion", "no requirement", "clean", "met obligation"] as const)
      for (const c of by[k] ?? []) expect(c.bugs).toEqual([]);
    expect(cases.filter((c) => !c.pr.description.trim())).toEqual([]);
    // The case IDs differ from the other sets, so eval:rescore finds each case by its ID.
    const ids = Object.values(SETS).flatMap((dir) => loadCases("all", dir).map((c) => c.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  // obligations.md section 8: a missing obligation can sit on the false doc line. An item there matches the seeded omission.
  test("an item on the doc line of each obligation omission matches it, and the next line does not", () => {
    const item = (path: string, line: number) => ({ path, side: "new" as const, line, lineEnd: line }) as EvalItem;
    const bug = (id: string) => cases.find((c) => c.id === id)?.bugs[0];
    for (const [id, path, line] of [
      ["probe-obl-doc-contract", "docs/api.md", 7],
      ["probe-obl-guide-signature", "docs/guide.md", 5],
      ["probe-obl-guide-unnamed", "docs/user-guide.md", 7],
      ["probe-obl-header-platform", "include/clock.h", 7],
    ] as const) {
      const b = bug(id);
      if (!b) throw new Error(`${id} has no bug.`);
      expect({ id, hit: matches(item(path, line), b), next: matches(item(path, line + 1), b) }).toEqual({ id, hit: true, next: false });
    }
  });

  test(
    "each case applies to its base, and each item and thread root holds text at the head",
    async () => {
      const check = async (c: EvalCase) => {
        const repo = await buildRepo(c, temp(c.id));
        const numstat = await git(["--git-dir", repo.url, "diff", "--numstat", "--no-renames", repo.base, repo.head], { env: repo.env });
        const counted = numstat
          .trim()
          .split("\n")
          .reduce((s, l) => s + Number(l.split("\t")[0]) + Number(l.split("\t")[1]), 0);
        expect({ id: c.id, lines: c.changedLines }).toEqual({ id: c.id, lines: counted });
        const extras = (c.extras ?? []).map((x, k) => ({ ...x, id: `extra ${k + 1}`, alt: undefined }));
        const roots = (c.threads ?? []).filter((t) => t.id === t.root).map((t) => ({ ...t, id: `thread ${t.id}`, alt: undefined }));
        for (const p of [...c.bugs, ...c.traps, ...extras, ...roots])
          for (const [i, s] of [p, ...(p.alt ?? [])].entries()) {
            // Only an alt place of a bug can be on the old side: the lines that the change removes.
            const old = i > 0 && s.side === "old" && (c.bugs as unknown[]).includes(p);
            if (!s.path || !s.lines || (s.side !== "new" && !old)) throw new Error(`${c.id} ${p.id}: no new-side lines.`);
            const text = (await repo.show(old ? repo.base : repo.head, s.path)).split("\n");
            const lines = text
              .slice(s.lines[0] - 1, s.lines[1])
              .join("")
              .trim();
            expect({ id: c.id, place: i ? `${p.id} alt ${i}` : p.id, empty: lines === "" }).toEqual({
              id: c.id,
              place: i ? `${p.id} alt ${i}` : p.id,
              empty: false,
            });
          }
        // A reply follows its root and has no place of its own.
        for (const t of c.threads ?? []) {
          const root = c.threads?.find((r) => r.id === t.root);
          if (t.id !== t.root)
            expect({ id: c.id, path: t.path, after: (root?.at ?? Infinity) < t.at }).toEqual({ id: c.id, path: undefined, after: true });
        }
      };
      // One after the other, the cases can pass the time limit on a slow host.
      await Promise.all(cases.map(check));
    },
    SLOW,
  );

  test(
    "a run seeds the thread of a case into pr-context.md and its task text into task.md",
    async () => {
      const dir = temp("fake");
      const record = join(dir, "calls.jsonl");
      const scenario = join(dir, "scenario.json");
      writeFileSync(
        scenario,
        JSON.stringify({
          record,
          auth: { loggedIn: true, authMethod: "claude.ai", projectsDirectory: join(dir, "projects") },
          fixture: claudeStream(dir, "eval", "claude-synthetic/review-agent-tree.jsonl", {
            summary: "Fake review.",
            risks: [],
            questions: [],
            coverage: { read: [], skipped: [], unavailable: [], notChecked: [] },
            findings: [],
          }),
          delayMs: 1,
        }),
      );
      const ids = ["probe-claim-empty-window", "probe-task-csv-quoting"];
      const out = join(dir, "out");
      const p = Bun.spawn(
        [
          process.execPath,
          "--preload",
          NO_REAL,
          RUN,
          "--set",
          "probe",
          "--cases",
          ids.join(","),
          "--out",
          out,
          "--runner",
          process.execPath,
          FAKE,
          scenario,
        ],
        { cwd: ROOT, env: { ...process.env, REVIEW_LOOP_DATA_DIR: temp("live") }, stdout: "pipe", stderr: "pipe", timeout: SLOW },
      );
      const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
      expect(stderr).toBe("");
      expect(await p.exited).toBe(0);
      for (const id of ids) expect(stdout).toContain(`${id} #1: completed`);
      const [file] = readdirSync(out).filter((f) => f.endsWith(".json"));
      const result = JSON.parse(readFileSync(join(out, file as string), "utf8")) as EvalResult;
      expect(result.set).toBe("probe");
      const calls = readRecords<{ argv: string[]; context?: Record<string, string> }>(record).filter((x) => x.argv.includes("-p"));
      const [claim, task] = cases.filter((c) => ids.includes(c.id));
      const prContext = calls.map((x) => x.context?.["pr-context.md"] ?? "").find((t) => t.includes(CLAIM)) ?? "";
      for (const t of claim?.threads ?? []) expect(prContext).toContain(t.text);
      expect(prContext).toContain("inline comment on src/metrics/latency.ts line 15");
      const taskFile = calls.map((x) => x.context?.["task.md"] ?? "").find(Boolean) ?? "";
      expect(taskFile).toContain("Acceptance criteria:");
      expect(task?.task).toContain("RFC 4180");
      expect(taskFile).toContain("RFC 4180");
    },
    SLOW,
  );
});
