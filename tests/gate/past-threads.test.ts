// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The count script (scripts/gate/past-threads.ts) against the fake Bitbucket. No test reaches a real server.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forms, leaks } from "../../scripts/gate/ci";
import { count, parseTarget, report } from "../../scripts/gate/past-threads";
import { FAKE_TOKEN, FAKE_USER, key, type PastPr, pastPrRoutes, startFakeBitbucket } from "../support/fake-bitbucket";

const ROOT = join(import.meta.dir, "../..");
const SCRIPT = join(ROOT, "scripts/gate/past-threads.ts");
const TMP = mkdtempSync(join(tmpdir(), "rl-gate-threads-test-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

// Async, because the fake server of a test runs in this process.
async function run(script: string, args: string[], env: Record<string, string> = {}) {
  const base: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("GATE_")) base[k] = v;
  const p = Bun.spawn([process.execPath, script, ...args], {
    cwd: ROOT,
    // A token in the environment keeps the script away from the OS credential store.
    env: { ...base, GATE_BITBUCKET_TOKEN: FAKE_TOKEN, ...env },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 60_000,
  });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out, err };
}

// The number at the end of a row of one repository block.
function value(text: string, repo: number, label: string): string | undefined {
  const block = text.split(/^Repository \d+$/m)[repo] ?? "";
  const line = block.split("\n").find((l) => l.trim().startsWith(`${label} `));
  return line?.slice(line.indexOf(label) + label.length).trim();
}
const NAMES = ["PROJ", "sample-repo", "other-repo", "src/a.ts", "asmith", "bwhite", "build-bot", "jdoe", "main", "127.0.0.1", FAKE_TOKEN];
function expectNoNames(text: string, names = NAMES) {
  expect(
    leaks(
      [text],
      names.flatMap((n) => forms(n).map((v) => ({ kind: n, value: v }))),
    ),
  ).toEqual([]);
  expect(text).not.toMatch(/sample (comment|title|line)|feature\/sample/i);
}

describe("gate:threads", () => {
  test("the dry run counts both repositories, ends each one with its sentence, and shows no fake name", async () => {
    const r = await run(SCRIPT, ["--dry-run"]);
    expect(r.code).toBe(0);
    expectNoNames(r.out + r.err);
    expect(value(r.out, 1, "Newest merged pull requests in the list")).toBe("3");
    expect(value(r.out, 1, "left out: closed more than 180 days ago")).toBe("1");
    expect(value(r.out, 1, "Merged pull requests read")).toBe("2");
    expect(value(r.out, 1, "Threads")).toBe("4");
    expect(value(r.out, 1, "removed: resolved, but the line did not change later")).toBe("1");
    expect(value(r.out, 1, "removed: written by you on a commit diff, so the app can be its writer")).toBe("1");
    expect(value(r.out, 1, "Usable threads")).toBe("2");
    expect([value(r.out, 1, "missed"), value(r.out, 1, "covered"), value(r.out, 1, "not known")]).toEqual(["0", "0", "2"]);
    expect(value(r.out, 1, "Pull requests with a usable thread")).toBe("2");
    expect(value(r.out, 1, "usable threads: a task")).toBe("1");
    expect(value(r.out, 1, "Time")).toMatch(/^\d+\.\d s$/);
    expect(value(r.out, 2, "removed: written by a service account")).toBe("1");
    expect(value(r.out, 2, "removed: a general comment, not on a line")).toBe("1");
    const verdicts = r.out.split("\n").filter((l) => / for suggestions: /.test(l));
    expect(verdicts.map((l) => l.trim().split(":")[0])).toEqual(["Enough for suggestions", "Not enough for suggestions"]);
    expect(r.out).toContain("does not open the data of the app");
  });

  test("a leaking line makes the self-check exit 3 and print nothing", async () => {
    const src = readFileSync(SCRIPT, "utf8");
    const anchor = "const text = report(outcome);";
    expect(src).toContain(anchor);
    // The mutant runs from a temp folder, so its relative imports point back into the checkout.
    const base = ROOT.replaceAll("\\", "/");
    for (const [leak, kind] of [
      ["input.targets[0]?.repo", "repository"],
      ["(outcome.repos[0] as { usable: { root: { text: string } }[] }).usable[0]?.root.text", "comment"],
      ["(outcome.repos[0] as { usable: { spot: { path: string } }[] }).usable[0]?.spot.path", "path"],
    ] as const) {
      const file = join(TMP, `${kind}.mutant.ts`);
      writeFileSync(
        file,
        src
          .replace(anchor, `const text = \`\${report(outcome)}\\n\${${leak}}\`;`)
          .replaceAll('"../../', `"${base}/`)
          .replaceAll('"./ci"', `"${base}/scripts/gate/ci"`),
      );
      const r = await run(file, ["--dry-run"]);
      expect({ code: r.code, out: r.out }).toEqual({ code: 3, out: "" });
      expect(r.err).toContain(`the output holds a value of kind: ${kind}. Nothing was printed.`);
      expectNoNames(r.err);
    }
  });

  const closed = Date.now() - 86_400_000;
  const DASHBOARD = key("GET", "/rest/api/1.0/dashboard/pull-requests");
  function server(prs: PastPr[], repo = "sample-repo") {
    return startFakeBitbucket({ routes: { [DASHBOARD]: { status: 200, body: {} }, ...pastPrRoutes("PROJ", repo, prs) } });
  }

  test("a repository URL and PROJECT/repo in one call read one server with GET, one request at a time", async () => {
    const fake = server([
      { id: 1, closed, comments: [{ id: 10 }] },
      { id: 2, closed, comments: [{ id: 20 }] },
    ]);
    try {
      const r = await run(SCRIPT, [`${fake.url}/projects/PROJ/repos/sample-repo/browse`, "PROJ/absent-repo"]);
      expect(r.code).toBe(1);
      expect(r.out).toContain("Repository 2\n  Not read: not found, or no access.");
      expect(value(r.out, 1, "Usable threads")).toBe("2");
      expectNoNames(r.out + r.err, [...NAMES, "absent-repo"]);
      expect(fake.requests.length).toBe(5);
      expect(fake.requests.every((q) => q.startsWith("GET "))).toBe(true);
      expect(fake.maxInFlight).toBe(1);
    } finally {
      fake.stop();
    }
  });

  test("401, 403, and 429 stop the script with a clear text, and no later request goes out", async () => {
    for (const [status, text] of [
      [401, "Stopped at HTTP 401: the server rejects the token."],
      [403, "Stopped at HTTP 403: the token has no permission."],
      [429, "Stopped at HTTP 429: too many requests, or the server is busy."],
    ] as const) {
      const fake = server([
        { id: 1, closed, comments: [{ id: 10 }] },
        { id: 2, closed, reply: { status } },
        { id: 3, closed, comments: [{ id: 30 }] },
      ]);
      try {
        const targets = [
          { project: "PROJ", repo: "sample-repo" },
          { project: "PROJ", repo: "other-repo" },
        ];
        const { outcome } = await count({ baseUrl: fake.url, token: FAKE_TOKEN, targets });
        expect(report(outcome)).toContain(text);
        expect(fake.requests.at(-1)).toContain("/pull-requests/2/activities");
      } finally {
        fake.stop();
      }
    }
  });

  test("a value of the server that equals a word or a number of the fixed text is no leak", async () => {
    const fake = server([{ id: 1, closed, author: "threads", comments: [{ id: 10, by: "comment", text: "2" }] }], "review");
    try {
      const r = await run(SCRIPT, [`${fake.url}/projects/PROJ/repos/review`]);
      expect(r.code).toBe(0);
      expect(value(r.out, 1, "Usable threads")).toBe("1");
    } finally {
      fake.stop();
    }
  });

  test("the arguments: URL forms, and a refusal before any request", async () => {
    expect(parseTarget("https://git.example.invalid/bb/projects/PROJ/repos/sample-repo/browse?at=main")).toEqual({
      project: "PROJ",
      repo: "sample-repo",
      base: "https://git.example.invalid/bb",
    });
    expect(parseTarget(`https://git.example.invalid/users/${FAKE_USER}/repos/r`).project).toBe("~JDOE");
    expect(parseTarget("PROJ/sample-repo")).toEqual({ project: "PROJ", repo: "sample-repo" });
    for (const bad of [
      "http://git.example.invalid/projects/P/repos/r",
      "https://u:p@git.example.invalid/projects/P/repos/r",
      "sample-repo",
    ])
      expect(() => parseTarget(bad)).toThrow();
    for (const [args, text] of [
      [[], "A repository is required."],
      [["secret-name"], "Argument 1 is no repository."],
      [["PROJ/sample-repo"], "give a repository URL"],
      [["https://a.example.invalid/projects/P/repos/r", "https://b.example.invalid/projects/P/repos/r"], "one server"],
    ] as const) {
      const r = await run(SCRIPT, [...args]);
      expect(r.code).toBe(2);
      expect(r.err).toContain(text);
      expectNoNames(r.err, ["secret-name", "sample-repo", "a.example.invalid"]);
    }
  });
});
