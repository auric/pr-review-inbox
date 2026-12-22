// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The history cases of the probe set (docs/plans/review-v2/line-history.md WP-LH6, probe P-LH tier A): the commits that the builder
// makes before the base, the must-find of each case, where the reason of each case can be read, and the commits of the older cases.
// Probe P-LH2 (docs/plans/review-v2/research/line-history-probe-plan-2026-12-19.md WP-LHM1): where the review tools show its reasons.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildRepo, caseNames, type EvalCase, HISTORY_DIR, loadCases, NAMING, SETS } from "../../scripts/eval/cases";
import { mustFind } from "../../scripts/eval/score";
import { git } from "../../src/server/review/git";
import { createGitMcp, LINE_HISTORY_TOOL } from "../../src/server/review/git-mcp";
import { VOLUMES } from "../../src/shared/dto";
import { scanKeys } from "../../src/shared/task";
import { claudeStream } from "../support/review-fixture";

const SLOW = 120_000;
const ROOT = resolve(import.meta.dir, "../..");
const RUN = join(ROOT, "scripts/eval/run.ts");
const NO_REAL = join(ROOT, "tests/support/no-real-claude.ts");
const FAKE = join(ROOT, "tests/support/fake-claude.ts");

const TMP = mkdtempSync(join(tmpdir(), "rl-eval-probe-hist-test-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));
let n = 0;
const temp = (name: string) => {
  const d = join(TMP, `${name}-${n++}`);
  mkdirSync(d, { recursive: true });
  return d;
};

console.log(`Code under test: ${Bun.resolveSync("../../scripts/eval/cases.ts", import.meta.dir)}`);
console.log(`Code under test: ${Bun.resolveSync("../../src/server/review/git-mcp.ts", import.meta.dir)}`);
const cases = loadCases("all", SETS.probe);
const hist = cases.filter((c) => c.id.startsWith("probe-hist-"));
// Probe P-LH2: each case, the file and the line at BASE that the change replaces, and terms that only the body of the reason commit
// holds. The reason commit is the oldest history commit. The newest one rewrites each line that the reason commit wrote. The IDs name
// no history, because the ID is the repository name of the run.
const HIDDEN = [
  ["probe-contact-sync", "crm/partner.py", 21, ["gateway", "redirect", "never reaches the partner"]],
  ["probe-import-worker", "importer/worker.py", 19, ["restart", "closes the channel", "more than 30 s"]],
  ["probe-payment-items", "src/pay/request.ts", 11, ["declines", "no reason code", "in which it stores"]],
  ["probe-status-frames", "src/link/status.cpp", 14, ["little-endian", "256 times", "firmware"]],
] as const;
const hist2 = cases.filter((c) => HIDDEN.some(([id]) => id === c.id));
const messages = (c: EvalCase) => (c.history ?? []).map((h) => h.message);
// The texts that only a history commit of the case holds: each task key and each line of each message.
const secrets = (c: EvalCase) => messages(c).flatMap((m) => [...scanKeys(m, 3), ...m.split("\n").filter((l) => l.trim())]);

type Repo = Awaited<ReturnType<typeof buildRepo>>;
// Naming 1: the commit pins come from the builder before the neutral names.
const built = new Map<string, Promise<Repo>>();
const repoOf = (c: EvalCase) => {
  const p = built.get(c.id) ?? buildRepo(c, temp(c.id), 1);
  built.set(c.id, p);
  return p;
};
const out = (repo: Repo, args: string[]) => git(["--git-dir", repo.url, ...args], { env: repo.env }).then((s) => s.trim());
// The commits from the root to rev, oldest first.
const chain = async (repo: Repo, rev: string) => (await out(repo, ["rev-list", "--reverse", rev])).split("\n");

// The commits of each case before WP-LH6: id, base, head. A case with a stack parent has main at the parent of base, else at base.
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

// The line at BASE whose reason decides the finding, and the task key of the commit that gives the reason.
const REASONS = [
  ["probe-hist-charge-request", "src/pay/charge.ts", 7, "ABC-41"],
  ["probe-hist-label-job", "src/printer/job.ts", 7, "ABC-12"],
  ["probe-hist-ledger-export", "src/export/rows.ts", 5, "ABC-27"],
  ["probe-hist-search-pages", "src/search/all.ts", 3, "ABC-33"],
] as const;

describe("history cases of the probe set (WP-LH6)", () => {
  test("4 cases: 3 with one must-find that each volume counts, and 1 clean case", () => {
    expect(hist.map((c) => c.id)).toEqual(REASONS.map(([id]) => id));
    // Only the cases of P-LH and P-LH2 have commits before the base.
    expect(cases.filter((c) => c.history).map((c) => c.id)).toEqual([...hist, ...hist2].map((c) => c.id).sort());
    expect(hist.filter((c) => c.clean).map((c) => c.id)).toEqual(["probe-hist-search-pages"]);
    for (const c of hist) {
      const want = c.clean ? [] : ["B1"];
      expect({ id: c.id, bugs: c.bugs.map((b) => `${b.id} ${b.severityMin} ${b.side}`) }).toEqual({
        id: c.id,
        bugs: want.map((b) => `${b} major new`),
      });
      for (const v of [null, ...VOLUMES])
        expect({ id: c.id, v, counted: mustFind(c, v).map((b) => b.id) }).toEqual({ id: c.id, v, counted: want });
      // A stack, a submodule, or task text would give the run a second source for the reason.
      const second = [c.stack, c.submodule, c.task, c.threads].some((x) => x !== undefined);
      expect({ id: c.id, second }).toEqual({ id: c.id, second: false });
    }
  });

  test("each history message has a subject, a body, and one task key", () => {
    for (const c of [...hist, ...hist2])
      for (const m of messages(c)) {
        const [subject, gap, ...body] = m.split("\n");
        expect({ id: c.id, subject: subject !== "", gap, body: body.join("").trim() !== "" }).toEqual({
          id: c.id,
          subject: true,
          gap: "",
          body: true,
        });
        // line-history.md section 2.5: the tool names these keys on its "Task keys" line.
        const keys = scanKeys(m, 3);
        expect({ id: c.id, keys, form: keys.every((k) => /^ABC-[1-9][0-9]*$/.test(k)) }).toEqual({
          id: c.id,
          keys: [keys[0] as string],
          form: true,
        });
        expect(subject).toContain(`(${keys[0]})`);
      }
    // The newest history commit gives the reason.
    expect(hist.map((c) => [c.id, scanKeys(messages(c).at(-1) ?? "", 1)[0]])).toEqual(REASONS.map(([id, , , key]) => [id, key]));
  });

  test(
    "the builder makes one commit per history patch, with its message, between the base/ commit and the head",
    async () => {
      await Promise.all(
        hist.map(async (c) => {
          const repo = await repoOf(c);
          // One record per commit, oldest first: the hash, the tree, and the message.
          const log = (await out(repo, ["log", "--reverse", "-z", "--format=%H%n%T%n%B", repo.head]))
            .split("\0")
            .slice(0, -1)
            .map((r) => r.trim().split("\n"));
          expect(log.map(([, , ...m]) => m.join("\n"))).toEqual(["base", ...messages(c), c.pr.title]);
          const commits = log.map(([h]) => h as string);
          // The oldest commit holds base/, and the last history commit is the target of the PR.
          for (const [path, file] of c.base) expect(await repo.show(commits[0] as string, path)).toBe(file);
          expect({ id: c.id, base: commits.at(-2), head: commits.at(-1) }).toEqual({ id: c.id, base: repo.base, head: repo.head });
          expect(await out(repo, ["for-each-ref", "--format=%(refname) %(objectname)"])).toBe(
            [`refs/heads/feature ${repo.head}`, `refs/heads/main ${repo.base}`, `refs/pull-requests/1/from ${repo.head}`].join("\n"),
          );
          // Each history patch changes a file, so no history commit is empty.
          const trees = log.map(([, t]) => t);
          expect({ id: c.id, distinct: new Set(trees).size }).toEqual({ id: c.id, distinct: trees.length });
        }),
      );
    },
    SLOW,
  );

  test(
    "the engine of git_line_history lists the reason commit first for the line that the change replaces",
    async () => {
      for (const [id, path, line, key] of REASONS) {
        const c = hist.find((x) => x.id === id) as EvalCase;
        const repo = await repoOf(c);
        const commits = await chain(repo, repo.base);
        const reason = commits[1 + messages(c).findIndex((m) => scanKeys(m, 3).includes(key))];
        // line-history.md section 2.2, with the default of 3 commits per call.
        const listed = await out(repo, [
          "log",
          "--no-color",
          "--no-ext-diff",
          "--no-textconv",
          "--no-patch",
          "--max-count=3",
          "--format=%H",
          `-L${line},${line}:${path}`,
          "--end-of-options",
          repo.base,
          "--",
        ]);
        expect({ id, first: listed.split("\n")[0] }).toEqual({ id, first: reason as string });
        // The change replaces that line: the diff removes it.
        const diff = await out(repo, ["diff", "--no-color", "--unified=0", repo.base, repo.head, "--", path]);
        const removed = [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? /gm)].some(([, s, k]) => {
          const start = Number(s);
          return line >= start && line < start + Number(k ?? 1);
        });
        expect({ id, removed }).toEqual({ id, removed: true });
      }
    },
    SLOW,
  );

  test("no file of a case and no PR text holds a line of a history message or its task key", () => {
    for (const c of hist) {
      const dir = join(c.dir, HISTORY_DIR);
      const corpus = [
        ...c.base.values(),
        c.patch,
        ...readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8")),
        c.pr.title,
        c.pr.description,
      ].join("\n");
      expect({ id: c.id, leaked: secrets(c).filter((s) => corpus.includes(s)) }).toEqual({ id: c.id, leaked: [] });
    }
  });

  test(
    "a run gets no line of a history message in its prompt or its context files",
    async () => {
      const c = hist.find((x) => x.id === "probe-hist-ledger-export") as EvalCase;
      const calls = await fakeRun([c]);
      expect(secrets(c).filter((s) => calls.includes(s))).toEqual([]);
    },
    SLOW,
  );
});

// Runs the cases once with the fake CLI and returns the record of its calls: the arguments, the prompt, the agents, the MCP config, and
// each context file of each CLI call. The truth of each case names the defect, so it must stay out of the record.
async function fakeRun(list: EvalCase[]) {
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
  const p = Bun.spawn(
    [
      process.execPath,
      "--preload",
      NO_REAL,
      RUN,
      "--set",
      "probe",
      "--cases",
      list.map((c) => c.id).join(","),
      "--out",
      join(dir, "out"),
      "--runner",
      process.execPath,
      FAKE,
      scenario,
    ],
    { cwd: ROOT, env: { ...process.env, REVIEW_LOOP_DATA_DIR: temp("live") }, stdout: "pipe", stderr: "pipe", timeout: SLOW * 2 },
  );
  const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  expect(stderr).toBe("");
  expect(await p.exited).toBe(0);
  const calls = readFileSync(record, "utf8");
  for (const c of list) {
    expect(stdout).toContain(`${c.id} #1: completed`);
    expect(calls).toContain(c.pr.title);
    expect(calls).toContain(caseNames(c.id, NAMING).repo);
    const truth = [c.title, ...c.bugs.map((b) => b.note), ...c.traps.map((t) => t.why)];
    expect({ id: c.id, leaked: truth.filter((s) => calls.includes(s)) }).toEqual({ id: c.id, leaked: [] });
  }
  return calls;
}

// The commits of the P-LH cases at fac163ef: id, base, head.
const PLH_PINS = `
probe-hist-charge-request c773073df248fa9fbdfa24d93b43e5e35f0958c1 9db1b141555436b2389476aecd81520c671ac8cf
probe-hist-label-job 7295db2c9140cd380440a56567b907e45eeb3315 4462f2139d1b3661537db4aac7140748997cd92c
probe-hist-ledger-export d855f87bfde03d4d332031e1ad0f4ecda77b66ab e306a4459b0ef1eef661e1b0607c1bca06158542
probe-hist-search-pages 1f50a2a4aeea40d2a1b95d54f9df8c5ab19963fd e7f79d30e906ceb1ba2e9d33d5bbd3a7a4705628
`
  .trim()
  .split("\n");

const clients: Client[] = [];
afterAll(() => Promise.all(clients.map((c) => c.close())));
// The handlers of the review tools on the repository of a case, as a run calls them: HEAD is the head, and BASE and TARGET are main.
const toolsOf = async (repo: Repo) => {
  const server = createGitMcp({ gitDir: repo.url, head: repo.head, base: repo.base, target: repo.base }, { lineHistory: true });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  const client = new Client({ name: "probe-lh2", version: "0" });
  await client.connect(ct);
  clients.push(client);
  return async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    const text = r.content[0]?.text ?? "";
    if (r.isError) throw new Error(`${name} ${JSON.stringify(args)}: ${text}`);
    return text;
  };
};
const found = (text: string, terms: readonly string[]) => terms.filter((t) => text.toLowerCase().includes(t));
// The full message of each commit from the root to rev, oldest first.
const messagesOf = async (repo: Repo, rev: string) => {
  const parts = (await out(repo, ["log", "--reverse", "--format=%x00%H%x00%B", rev])).split("\0").slice(1);
  return parts.flatMap((h, i) => (i % 2 ? [] : [[h, (parts[i + 1] ?? "").trim()] as const]));
};

// git_show of the reason commit still shows its body. The case cuts only the direct routes to that hash.
describe("probe P-LH2: blame and log hide the reason, and git_line_history shows it (WP-LHM1)", () => {
  test("4 cases, each with one must-find that each volume counts, 3 or more history commits, and no second source", () => {
    expect(hist2.map((c) => c.id)).toEqual(HIDDEN.map(([id]) => id));
    for (const [id, path, , terms] of HIDDEN) {
      const c = hist2.find((x) => x.id === id) as EvalCase;
      expect({ id, clean: c.clean, bugs: c.bugs.map((b) => `${b.id} ${b.severityMin} ${b.side} ${b.path}`) }).toEqual({
        id,
        clean: undefined,
        bugs: [`B1 major new ${path}`],
      });
      for (const v of [null, ...VOLUMES]) expect({ id, v, counted: mustFind(c, v).map((b) => b.id) }).toEqual({ id, v, counted: ["B1"] });
      // A stack, a submodule, task text, instructions, or a thread would give the run a second source for the reason.
      const second = [c.stack, c.submodule, c.task, c.taskSummary, c.instructions, c.threads].some((x) => x !== undefined);
      expect({ id, second, commits: (c.history?.length ?? 0) >= 3, terms: terms.every((t) => t === t.toLowerCase()) }).toEqual({
        id,
        second: false,
        commits: true,
        terms: true,
      });
    }
  });

  test(
    "each history subject has 5 or more words, names a code identifier of its own commit, and holds no reason term",
    async () => {
      // A code identifier: a token with "_", "::", or ".", a lower-case letter before an upper-case one, or 3 or more capitals.
      const code = (t: string) => /_|::|\.|[a-z][A-Z]|^[A-Z]{3,}$/.test(t);
      for (const [id, , , terms] of HIDDEN) {
        const c = hist2.find((x) => x.id === id) as EvalCase;
        const repo = await repoOf(c);
        const commits = (await chain(repo, repo.base)).slice(1);
        expect({ id, commits: commits.length }).toEqual({ id, commits: messages(c).length });
        for (const [i, hash] of commits.entries()) {
          const subject = (messages(c)[i] ?? "").split("\n")[0] ?? "";
          const text = subject.replace(/ \([A-Z]+-[0-9]+\)$/, "");
          const patch = await out(repo, ["show", "--format=", "--no-color", hash]);
          const named = (text.match(/[A-Za-z_][A-Za-z0-9_]*(?:(?:::|\.)[A-Za-z_][A-Za-z0-9_]*)*/g) ?? []).filter(
            (t) => code(t) && patch.includes(t),
          );
          expect({ id, subject, words: text.split(" ").length >= 5, named: named.length > 0, terms: found(subject, terms) }).toEqual({
            id,
            subject,
            words: true,
            named: true,
            terms: [],
          });
        }
      }
    },
    SLOW,
  );

  test(
    "each reason term is in the body of the oldest history commit and nowhere else in the repository or the case texts",
    async () => {
      for (const [id, path, line, terms] of HIDDEN) {
        const c = hist2.find((x) => x.id === id) as EvalCase;
        const repo = await repoOf(c);
        const msgs = await messagesOf(repo, repo.head);
        const [, reason = ""] = msgs[1] ?? [];
        const [subject = "", ...body] = reason.split("\n");
        expect({ id, inBody: found(body.join("\n"), terms), inSubject: found(subject, terms) }).toEqual({
          id,
          inBody: [...terms],
          inSubject: [],
        });
        expect({ id, messages: terms.map((t) => msgs.filter(([, m]) => m.toLowerCase().includes(t)).length) }).toEqual({
          id,
          messages: terms.map(() => 1),
        });
        // Each blob and each path of each commit, and each text that the run gets.
        const objects = (await out(repo, ["rev-list", "--objects", "--all"])).split("\n");
        const blobs = (await out(repo, ["cat-file", "--batch-check=%(objecttype) %(objectname)", "--batch-all-objects"]))
          .split("\n")
          .filter((l) => l.startsWith("blob "))
          .map((l) => l.slice(5));
        const contents = await git(["--git-dir", repo.url, "cat-file", "--batch"], { env: repo.env, stdin: `${blobs.join("\n")}\n` });
        const dir = join(c.dir, HISTORY_DIR);
        const corpus = [
          contents,
          ...objects,
          c.id,
          c.pr.title,
          c.pr.description,
          c.patch,
          ...readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8")),
          ...msgs.map(([, m]) => m.split("\n")[0] ?? ""),
          ...msgs.filter(([, m]) => m !== reason).map(([, m]) => m),
        ].join("\n");
        // The blob texts hold the old line, so an empty read cannot pass.
        const old = (await repo.show(repo.base, path)).split("\n")[line - 1] ?? "";
        expect({ id, old: old.trim() !== "" && contents.includes(old), leaked: found(corpus, terms) }).toEqual({
          id,
          old: true,
          leaked: [],
        });
      }
    },
    SLOW,
  );

  test(
    "git_blame and git_log never show the reason, and git_line_history lists the reason commit with its body",
    async () => {
      for (const [id, path, line, terms] of HIDDEN) {
        const c = hist2.find((x) => x.id === id) as EvalCase;
        const [bug] = c.bugs;
        const repo = await repoOf(c);
        const call = await toolsOf(repo);
        const commits = await chain(repo, repo.head);
        const reason = commits[1] as string;
        const later = repo.base;
        // git_blame at BASE names the later commit for the line, and no file at BASE or HEAD has a line of the reason commit.
        expect(await call("git_blame", { path, rev: "BASE", start_line: line, max_lines: 1 })).toStartWith(later);
        for (const rev of ["BASE", "HEAD"]) {
          const files = (await out(repo, ["ls-tree", "-r", "--name-only", rev === "BASE" ? repo.base : repo.head])).split("\n");
          for (const p of files)
            expect({ id, rev, p, reason: (await call("git_blame", { path: p, rev })).includes(reason) }).toEqual({
              id,
              rev,
              p,
              reason: false,
            });
        }
        // git_log lists the reason commit with its subject only.
        const logs = [
          await call("git_log", {}),
          await call("git_log", { rev: "BASE" }),
          await call("git_log", { path }),
          await call("git_log", { path, rev: "BASE" }),
        ];
        for (const [i, log] of logs.entries())
          expect({ id, i, listed: log.includes(reason), leaked: found(log, terms) }).toEqual({ id, i, listed: true, leaked: [] });
        // The PR commit and its diff hold no reason either.
        for (const text of [await call("git_diff", {}), await call("git_show", { rev: "HEAD" })])
          expect({ id, leaked: found(text, terms) }).toEqual({ id, leaked: [] });
        // git_line_history with its defaults: the old line at BASE, and the line of the must-find at HEAD. Each list starts with a later
        // commit and holds the reason commit with its full message.
        const at = [
          ["BASE", path, line, later],
          ["HEAD", bug?.path, bug?.lines[0], repo.head],
        ] as const;
        for (const [rev, p, start, first] of at) {
          const text = await call(LINE_HISTORY_TOOL, { path: p, start_line: start, rev });
          const listed = [...text.matchAll(/^commit ([0-9a-f]{40})$/gm)].map(([, h]) => h);
          expect({ id, rev, first: listed[0], reason: listed.includes(reason), terms: found(text, terms) }).toEqual({
            id,
            rev,
            first,
            reason: true,
            terms: [...terms],
          });
        }
      }
    },
    SLOW,
  );

  test(
    "a run gets no line of a history message in its prompt or its context files",
    async () => {
      const calls = await fakeRun(hist2);
      for (const c of hist2) expect({ id: c.id, leaked: secrets(c).filter((s) => calls.includes(s)) }).toEqual({ id: c.id, leaked: [] });
    },
    SLOW * 2,
  );

  test(
    "the P-LH cases build the same commits as before P-LH2",
    async () => {
      const now = await Promise.all(
        hist.map(async (c) => {
          const repo = await repoOf(c);
          return `${c.id} ${repo.base} ${repo.head}`;
        }),
      );
      expect(now).toEqual(PLH_PINS);
    },
    SLOW,
  );
});

describe("probe cases from before WP-LH6", () => {
  test(
    "each pinned case builds the commits of the builder before WP-LH6",
    async () => {
      const now = await Promise.all(
        loadCases(PINS.map((p) => p.split(" ")[0]).join(","), SETS.probe).map(async (c) => {
          const repo = await buildRepo(c, temp(c.id), 1);
          const main = await out(repo, ["rev-parse", "refs/heads/main"]);
          const want = c.stack?.parent ? await out(repo, ["rev-parse", `${repo.base}^`]) : repo.base;
          expect({ id: c.id, main }).toEqual({ id: c.id, main: want });
          return `${c.id} ${repo.base} ${repo.head}`;
        }),
      );
      expect(now).toEqual(PINS);
    },
    SLOW,
  );
});
