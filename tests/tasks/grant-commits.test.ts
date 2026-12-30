// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 6.38, the PR grant: commits that the app did not make, and files that no commit holds.
// Temp bare remotes, the fake Bitbucket, and the fake CLI. The loop writes the check and review rows.
// No test reaches a forge or starts the real CLI. The route tests are in pr-text.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../../src/server/review/git";
import { insertStep } from "../../src/server/tasks/implement";
import { grantHoldOf, openPoints, rowDto, taskDto } from "../../src/server/tasks/tasks";
import { rowStatus } from "../../src/shared/task-status";
import {
  addedTask,
  allRows,
  checksAgain,
  click,
  creates,
  FOREIGN,
  held,
  inTree,
  type M,
  multiTask,
  opening,
  pointer,
  poke,
  remoteHead,
  reviewed,
  type S,
  setGrant,
  spyPush,
  subRow,
  tell,
  version,
  type W,
  wire,
} from "./grant-fixture";
import { point, review } from "./loop-fixture";
import { BRANCH, cleanup, remoteCommit, SLOW } from "./update-fixture";

for (const m of ["tasks/grant", "tasks/pr", "tasks/notify", "tasks/loop", "live"])
  console.log(`grant-commits.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

describe("the PR grant (spec.md section 6.38)", () => {
  const checkRuns = (s: S) => s.flow().filter((f) => f.startsWith("check:checks:")).length;

  for (const path of ["lib", "other"] as const)
    test(
      `a lock stops the main commit after the commit of the submodule ${path}: the commit gets its row, its review, and its push (AC-PRG45)`,
      async () => {
        const s = await reviewed(await multiTask({ forge: true, other: "late" }));
        const lock = join((await s.wt()).admin, "index.lock");
        const flag = join(s.root, "lock-now");
        writeFileSync(
          join(s.root, "check.ts"),
          `import { existsSync, rmSync, writeFileSync } from "node:fs";
          if (existsSync(${JSON.stringify(flag)})) { rmSync(${JSON.stringify(flag)}); writeFileSync(${JSON.stringify(lock)}, ""); }
          console.log("1 pass");`,
        );
        writeFileSync(flag, "");
        s.scenario({ "implement:instruct": [{ writes: [{ path: `repo/${path}/${path}.c`, text: "int changed = 3;\n" }] }] });
        await tell(s);
        expect(s.blocked()).not.toBeNull();
        rmSync(lock);
        s.loop.resume(s.db, s.task, version(s));
        await s.loop.idle(s.task);
        expect(await s.loop.dueWork(s.db, s.task, s.part().id)).toBe("checks");
        await checksAgain(s);
        const head = await inTree((await s.tree(path)).wt as NonNullable<Awaited<ReturnType<M["tree"]>>["wt"]>, "rev-parse", "HEAD");
        expect([subRow(s, path)?.head, await s.loop.dueWork(s.db, s.task, s.part().id)]).toEqual([head, null]);
        expect(s.db.query("SELECT 1 FROM review_run WHERE kind = 'review' AND idem_key LIKE $k").get({ k: `%${head}%` })).not.toBeNull();
        const w = wire(s);
        setGrant(s, true);
        poke(s);
        await w.rest(() => s.part().state === "pr_open" || held(s) !== undefined);
        expect([held(s), await pointer(s, path)]).toEqual([undefined, head]);
        expect(await remoteHead(path === "lib" ? s.m.lib : (s.other as NonNullable<M["other"]>))).toBe(head);
      },
      SLOW,
    );

  test(
    "a hand commit in a submodule goes through one run of the checks, and gets its row, its review, and its pointer; the opening waits for the click (AC-PRG45, AC-PRG50)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const lib = (await s.tree("lib")).wt as NonNullable<Awaited<ReturnType<M["tree"]>>["wt"]>;
      writeFileSync(join(lib.repo, "lib.c"), "int lib = 77;\n");
      await inTree(lib, "commit", "-q", "-am", "by hand");
      const head = await inTree(lib, "rev-parse", "HEAD");
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => held(s) !== undefined);
      expect([opening(s), held(s)]).toEqual([
        [],
        "The checks are not up to date with the newest commit and commands. Click Run the checks again in More, or open the PR.",
      ]);
      const runs = checkRuns(s);
      await checksAgain(s);
      await w.rest(() => held(s) === FOREIGN("PROJ/lib"));
      expect([opening(s), checkRuns(s)]).toEqual([[], runs + 1]);
      await click(s, w);
      expect([subRow(s, "lib")?.head, await pointer(s, "lib"), await remoteHead(s.m.lib)]).toEqual([head, head, head]);
      expect(s.db.query("SELECT 1 FROM review_run WHERE kind = 'review' AND idem_key LIKE $k").get({ k: `%${head}%` })).not.toBeNull();
    },
    SLOW,
  );

  test(
    "AC-PRG110: commits of a colleague that the task took from the server hold the part, and nothing is pushed",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const old = subRow(s, "lib")?.head as string;
      const lib = (await s.tree("lib")).wt as W;
      await git([`--git-dir=${lib.cache}`, "push", "-q", s.m.lib.remote, `${old}:refs/heads/${BRANCH}`], { env: lib.env });
      s.db.query("UPDATE task_pr SET pushed = head").run();
      const theirs = await remoteCommit(s.m.lib, BRANCH, { "theirs.h": "int theirs;\n" });
      const spy = spyPush();
      try {
        expect((await s.loop.update(s.db, s.task, s.part().id, version(s), "branch")).status).toBe(202);
        await s.loop.idle(s.task);
        expect([s.blocked(), subRow(s, "lib")?.head]).toEqual([null, theirs]);
        const w = wire(s);
        setGrant(s, true);
        poke(s);
        await w.rest(() => held(s) !== undefined);
        expect([held(s), opening(s), creates(s), spy.calls]).toEqual([FOREIGN("PROJ/lib"), [], [], []]);
      } finally {
        spy.restore();
      }
    },
    SLOW,
  );

  test(
    "a hand commit in an added repository gets its row and one own review, and the reviewed main repository gets no second one (AC-PRG45)",
    async () => {
      const s = await reviewed(await addedTask({ built: true }));
      const lib = (await s.trees()).find((x) => x.row.id === s.libRow)?.wt as NonNullable<Awaited<ReturnType<M["tree"]>>["wt"]>;
      writeFileSync(join(lib.repo, "lib.c"), "int lib = 77;\n");
      await inTree(lib, "commit", "-q", "-am", "by hand");
      const reviews = () => s.flow().filter((f) => f === "review:review:ok").length;
      const before = reviews();
      const old = subRow(s, "lib") as { id: number; head: string };
      const done = [await inTree(lib, "rev-parse", "HEAD"), before + 1, null];
      const now = async () => [subRow(s, "lib")?.head, reviews(), await s.loop.dueWork(s.db, s.task, s.part().id)];
      await checksAgain(s);
      expect(await now()).toEqual(done);
      // The row is lost after the reviews of both heads. No review is left to start, so GO ends.
      s.db.query("UPDATE task_pr SET head = $head WHERE id = $id").run({ head: old.head, id: old.id });
      await checksAgain(s);
      expect(await now()).toEqual(done);
    },
    SLOW,
  );

  const foreignOf = (s: S) =>
    s
      .steps()
      .filter((x) => x.kind === "commit")
      .at(-1)?.detail.foreign;

  test(
    "each way to change a commit by hand marks its repository, also after an app restart, and only the click opens the PRs (AC-PRG50)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      // Only the app committed until now.
      expect(s.steps().flatMap((x) => x.detail.foreign)).toEqual([]);
      const wt = await s.wt();
      const old = await inTree(wt, "rev-parse", "HEAD");
      const merge = async () => {
        const side = await inTree(wt, "commit-tree", `${old}^{tree}`, "-p", `${old}^`, "-m", "side");
        await inTree(wt, "merge", "-q", "--no-ff", "-m", "by hand", side);
      };
      for (const [name, change] of [
        ["commit", () => inTree(wt, "commit", "-q", "--allow-empty", "-m", "by hand")],
        ["amend", () => inTree(wt, "commit", "-q", "--amend", "--allow-empty", "-m", "by hand 2")],
        ["reset", () => inTree(wt, "reset", "-q", "--hard", old)],
        ["merge", merge],
        ["rebase", () => inTree(wt, "rebase", "-q", "--force-rebase", `${old}^`)],
      ] as const) {
        await change();
        const head = await inTree(wt, "rev-parse", "HEAD");
        await checksAgain(s);
        expect([name, foreignOf(s), s.part().head]).toEqual([name, ["PROJ/app"], head]);
      }
      // A commit of the app on top of it changes nothing.
      const writes = [{ path: "repo/src/feature.ts", text: "export const feature = 'works again';\n" }];
      s.scenario({ "implement:instruct": [{ writes }], review: [{ review: review([]) }] });
      await tell(s);
      expect([foreignOf(s), s.part().state]).toEqual([[], "self_reviewed"]);
      setGrant(s, true);
      const w = wire(s);
      const next = w.make();
      next.recover(s.db);
      await w.rest(() => held(s) !== undefined, next);
      expect([opening(s), held(s)]).toEqual([[], FOREIGN("PROJ/app")]);
      await click(s, w);
    },
    SLOW,
  );

  // The check command commits by hand in repo at the runs that the file "at" names. The commit is not empty, so the checks can judge it.
  const committing = async (s: M, repo: "app" | "lib", at: "first" | "always", text: string) => {
    const wt = repo === "app" ? await s.wt() : ((await s.tree("lib")).wt as W);
    const file = join(wt.repo, repo === "app" ? "src/app.ts" : "lib.c");
    const n = join(s.root, "count");
    writeFileSync(n, "0");
    const g = ["git", "-C", wt.repo, "-c", "user.name=Ada", "-c", "user.email=ada@example.invalid", "commit", "-q", "-am", "by hand"];
    writeFileSync(
      join(s.root, "check.ts"),
      `import { readFileSync, writeFileSync } from "node:fs";
      const [f, n] = ${JSON.stringify([file, n])};
      const bad = readFileSync(f, "utf8").includes("BROKEN");
      const k = Number(readFileSync(n, "utf8")) + 1;
      writeFileSync(n, String(k));
      if (${at === "always" ? "true" : "k === 1"}) {
        writeFileSync(f, ${JSON.stringify(text)} + k + "\\n");
        const r = Bun.spawnSync(${JSON.stringify(g)});
        if (r.exitCode) throw new Error(r.stderr.toString());
      }
      console.log(bad ? "FAIL broken" : "1 pass");
      process.exit(bad ? 1 : 0);`,
    );
    return { wt, runs: () => Number(readFileSync(n, "utf8")) };
  };

  for (const repo of ["app", "lib"] as const)
    test(
      `a hand commit in ${repo} during the checks gets its own run of the checks; a green one waits for the click, and a red one reaches no server (AC-PRG51)`,
      async () => {
        for (const text of ["GOOD", "BROKEN"]) {
          const s = await reviewed(await multiTask({ forge: true }));
          const c = await committing(s, repo, "first", text);
          await checksAgain(s);
          const head = await inTree(c.wt, "rev-parse", "HEAD");
          expect([text, c.runs()]).toEqual([text, 2]);
          const w = wire(s);
          setGrant(s, true);
          if (text === "BROKEN") {
            expect(
              s
                .flow()
                .filter((f) => f.startsWith("check:checks:"))
                .at(-1),
            ).toBe("check:checks:failed");
            expect(s.blocked()?.kind).toBe("red");
            poke(s);
            await w.rest();
            const r = await w.prs.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows: allRows(s) });
            expect([r.status, opening(s), await remoteHead(s.m.app), await remoteHead(s.m.lib)]).toEqual([409, [], null, null]);
            continue;
          }
          expect([s.blocked(), await s.loop.dueWork(s.db, s.task, s.part().id)]).toEqual([null, null]);
          poke(s);
          await w.rest(() => held(s) !== undefined);
          expect([opening(s), held(s)]).toEqual([[], FOREIGN(`PROJ/${repo}`)]);
          await click(s, w);
          expect(await remoteHead(repo === "app" ? s.m.app : s.m.lib)).toBe(head);
        }
      },
      SLOW,
    );

  test(
    "a check command that commits each time runs two times per go, and the part waits with its sentence (AC-PRG51)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const c = await committing(s, "app", "always", "GOOD");
      for (const runs of [2, 4]) {
        if (runs === 2) await checksAgain(s);
        else {
          expect(s.loop.resume(s.db, s.task, version(s)).status).toBe(200);
          await s.loop.idle(s.task);
        }
        expect([c.runs(), s.blocked()?.text]).toEqual([
          runs,
          "Needs you: the commits of PROJ/app changed during the checks, two times. The checks did not see the newest commit. Make sure that no check command commits, then click Continue.",
        ]);
      }
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest();
      expect([opening(s), await remoteHead(s.m.app)]).toEqual([[], null]);
    },
    SLOW,
  );

  test(
    "a hand merge that moves a submodule pointer stops before the commit takes it back; after a checkout in the folder it goes on (AC-PRG52)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true, other: "late" }));
      const other = s.other as NonNullable<M["other"]>;
      const next = await remoteCommit(other, "main", { "other.c": "int other = 2;\n" });
      const t = await remoteCommit(s.m.app, "main", { other: { gitlink: next } });
      const wt = await s.wt();
      await git([`--git-dir=${wt.cache}`, "fetch", "-q", s.m.app.remote, t], { env: wt.env });
      await inTree(wt, "merge", "-q", "-m", "merge main by hand", t);
      const merged = await inTree(wt, "rev-parse", "HEAD");
      const runs = checkRuns(s);
      await checksAgain(s);
      expect([s.blocked()?.text, checkRuns(s)]).toEqual([
        `Needs you: PROJ/app points at commit ${next.slice(0, 12)} of other, but the folder other does not hold that commit. The app did not take the pointer back. Merge that commit in the folder other, or commit the pointer that you want in PROJ/app. Then click Continue.`,
        runs,
      ]);
      expect([await inTree(wt, "rev-parse", "HEAD"), await inTree(wt, "rev-parse", "HEAD:other")]).toEqual([merged, next]);
      const tree = (await s.tree("other")).wt as W;
      await git([`--git-dir=${tree.cache}`, "fetch", "-q", other.remote, next], { env: tree.env });
      await inTree(tree, "merge", "-q", "--ff-only", next);
      expect(s.loop.resume(s.db, s.task, version(s)).status).toBe(200);
      await s.loop.idle(s.task);
      expect([s.blocked(), s.part().state, await inTree(wt, "rev-parse", "HEAD:other")]).toEqual([null, "self_reviewed", next]);
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => held(s) !== undefined);
      expect([opening(s), held(s)?.startsWith("Something other than the app changed the commits of PROJ/")]).toEqual([[], true]);
      await click(s, w);
      expect(await pointer(s, "other")).toBe(next);
    },
    SLOW,
  );

  for (const by of ["setup", "check"] as const)
    test(
      `a file that a ${by} command made and Claude changed is not in the commit, so it stops the opening (AC-PRG47)`,
      async () => {
        const s = await multiTask({ forge: true });
        const file = by === "setup" ? "conf.json" : "src/gen.ts";
        if (by === "check") await s.commitMore({ [file]: "export const v = 1;\n" });
        const flag = join(s.root, "once");
        writeFileSync(flag, "");
        const make = `import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
          if (existsSync(${JSON.stringify(flag)})) { rmSync(${JSON.stringify(flag)}); writeFileSync(${JSON.stringify(file)}, "one\\n"); }`;
        const need = `const ok = !readFileSync("src/feature.ts", "utf8").includes("two") || readFileSync(${JSON.stringify(file)}, "utf8").includes("two");
          console.log(ok ? "1 pass" : "FAIL no two"); process.exit(ok ? 0 : 1);`;
        writeFileSync(join(s.root, "make.ts"), make);
        writeFileSync(join(s.root, "check.ts"), by === "check" ? `${make}\n${need}` : `import { readFileSync } from "node:fs";\n${need}`);
        if (by === "setup") {
          const { c } = s.db.query("SELECT commands_json AS c FROM repo_task_settings").get() as { c: string };
          const setup = { id: "s", name: "install", kind: "setup", argv: [process.execPath, join(s.root, "make.ts")], timeoutSec: 60 };
          s.db.query("UPDATE repo_task_settings SET commands_json = $c").run({ c: JSON.stringify([setup, ...JSON.parse(c)]) });
        }
        await reviewed(s);
        s.db.run("UPDATE repo_task_settings SET shell_mode = 'unrestricted'");
        const files = [{ path: `repo/${file}`, text: "two\n" }];
        const feature = { path: "repo/src/feature.ts", text: "export const feature = 'works two';\n" };
        const run = by === "setup" ? { writes: [...files, feature] } : { bash: [{ command: "bun gen.ts", files }], writes: [feature] };
        s.scenario({ "implement:instruct": [run] });
        await tell(s);
        expect([s.part().state, s.blocked()]).toEqual(["self_reviewed", null]);
        const w = wire(s);
        setGrant(s, true);
        poke(s);
        await w.rest(() => held(s) !== undefined);
        const [what, to] =
          by === "setup"
            ? [`The checks used a new file that is not in the commit: ${file}.`, "change"]
            : [`The change in ${file} is not in the commit.`, "PR"];
        const hold = `${what} The PR will not have it. If it belongs to the ${to}, tell Claude to add it. If not, open the PR.`;
        expect([opening(s), held(s)]).toEqual([[], hold]);
        // A new run of the checks does not forget it.
        await checksAgain(s);
        await w.rest();
        expect([opening(s), held(s)]).toEqual([[], hold]);
      },
      SLOW,
    );

  test(
    "an edit by hand of a tracked file holds the opening until it is taken back (AC-PRG266)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const file = join((await s.wt()).repo, "src/feature.ts");
      const old = readFileSync(file);
      writeFileSync(file, "export const feature = 'mine';\n");
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => held(s) !== undefined || opening(s).length > 0);
      expect([opening(s), held(s)]).toEqual([
        [],
        "The change in src/feature.ts is not in the commit. The PR will not have it. If it belongs to the PR, click Run the checks again in More. If not, open the PR.",
      ]);
      writeFileSync(file, old);
      poke(s);
      await w.rest(() => s.part().state === "pr_open");
      expect(opening(s)).toHaveLength(4);
    },
    SLOW,
  );

  test(
    "an edit in a submodule counts once, and Run the checks again takes it into the PR and takes back line ends (AC-PRG266, AC-PRG268)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const wt = await s.wt();
      const file = join(wt.repo, "src/feature.ts");
      writeFileSync(file, readFileSync(file, "utf8").replaceAll("\n", "\r\n"));
      const lib = (await s.tree("lib")).wt as W;
      writeFileSync(join(lib.repo, "lib.c"), "int lib = 77;\n");
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => held(s) !== undefined || opening(s).length > 0);
      expect([opening(s), held(s)]).toEqual([
        [],
        "The changes in lib/lib.c and src/feature.ts are not in the commit. The PR will not have them. If they belong to the PR, click Run the checks again in More. If not, open the PR.",
      ]);
      const main = await inTree(wt, "show", "HEAD:src/feature.ts");
      await checksAgain(s);
      await w.rest(() => s.part().state === "pr_open");
      const head = (await remoteHead(s.m.lib)) as string;
      expect([await inTree(lib, "show", `${head}:lib.c`), await pointer(s, "lib")]).toEqual(["int lib = 77;", head]);
      expect([await inTree(wt, "status", "--porcelain"), await inTree(wt, "show", "HEAD:src/feature.ts")]).toEqual(["", main]);
    },
    SLOW,
  );

  test(
    "an edit in an added repository and a new file hold together, and the click opens the PRs without them (AC-PRG266, AC-PRG268)",
    async () => {
      const s = await reviewed(await addedTask({ built: true }));
      const lib = (await s.trees()).find((x) => x.row.id === s.libRow)?.wt as W;
      writeFileSync(join(lib.repo, "lib.c"), "int lib = 77;\n");
      writeFileSync(join((await s.wt()).repo, "new.ts"), "export {};\n");
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => held(s) !== undefined || opening(s).length > 0);
      expect([opening(s), held(s)]).toEqual([
        [],
        "The checks used a new file that is not in the commit: new.ts. The change in ../repos/PROJ/lib/lib.c is not in the commit. The PR will not have them. If they belong to the PR, tell Claude to add them. If not, open the PR.",
      ]);
      await click(s, w);
      expect(readFileSync(join(lib.repo, "lib.c"), "utf8")).toBe("int lib = 77;\n");
    },
    SLOW,
  );

  test(
    "a tracked file that only a check command changes holds nothing (AC-PRG267)",
    async () => {
      const s = await multiTask({ forge: true });
      await s.commitMore({ "src/stamp.ts": "export const at = 0;\n" });
      const stamp = 'require("node:fs").writeFileSync("src/stamp.ts", "export const at = " + process.hrtime.bigint() + ";\\n");';
      writeFileSync(join(s.root, "check.ts"), `${stamp}\nconsole.log("1 pass");`);
      await reviewed(s);
      expect(await inTree(await s.wt(), "status", "--porcelain")).toContain("src/stamp.ts");
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => held(s) !== undefined || s.part().state === "pr_open");
      expect([held(s), opening(s).length]).toEqual([undefined, 4]);
    },
    SLOW,
  );

  test(
    "a request that changes no file holds the opening until a newer one does (AC-PRG48)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const w = wire(s);
      s.scenario({ "implement:instruct": [{}] });
      const input = { ...version(s), text: "Use blue." } as Parameters<typeof s.loop.instruct>[2];
      expect(s.loop.instruct(s.db, s.task, input).status).toBe(202);
      setGrant(s, true);
      await s.loop.idle(s.task);
      await w.rest(() => held(s) !== undefined);
      expect([opening(s), held(s)]).toEqual([[], "Claude changed no file for your last request. Look at the answer, or open the PR."]);
      const writes = [{ path: "repo/src/feature.ts", text: "export const feature = 'works in blue';\n" }];
      s.scenario({ "implement:instruct": [{ writes }], review: [{ review: review([]) }] });
      await tell(s, "Use blue now.");
      await w.rest(() => s.part().state === "pr_open");
      expect(creates(s)).toHaveLength(2);
    },
    SLOW,
  );

  test(
    "a minor point stays readable while the PR is open, asks for nothing, and leaves with the next own review or the end of the PR (AC-PRG295, AC-PRG296, AC-PRG297)",
    async () => {
      const minor = { ...point("minor"), path: "src/feature.ts", body: "Name the value." };
      const s = await multiTask({ forge: true, seq: { review: [{ review: review([minor]) }] } });
      await reviewed(s);
      const shown = () => taskDto(s.db, s.t()).parts[0]?.points.map((p) => p.text);
      expect(shown()).toEqual(["Name the value."]);
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => s.part().state === "pr_open" || held(s) !== undefined);
      expect([s.part().state, held(s), shown()]).toEqual(["pr_open", undefined, ["Name the value."]]);
      expect([rowStatus(rowDto(s.db, s.t(), null)).needsYou, grantHoldOf(s.db, s.part())]).toEqual([false, null]);
      // "Fix all" takes a part that waits for its PR only.
      const { version: v } = s.t();
      expect(s.loop.fixPoints(s.db, s.task, s.part().id, { version: v }).status).toBe(409);
      const set = (state: string) => s.db.query("UPDATE task_part SET state = $state").run({ state });
      const by = (state: string) => {
        set(state);
        return openPoints(s.db, s.part().id).length;
      };
      expect(["changes_requested", "approved", "merged", "declined", "abandoned"].map(by)).toEqual([1, 1, 0, 0, 0]);
      set("pr_open");

      // A request with a commit gets its own review, and only the points of that review show.
      const writes = [{ path: "repo/src/feature.ts", text: "export const feature = 'works in blue';\n" }];
      s.scenario({
        "implement:instruct": [{ writes }],
        review: [{ review: review([{ ...minor, body: "Name the color.", anchorText: "export const feature = 'works in blue';" }]) }],
      });
      await tell(s, "Name the value.");
      expect([s.part().state, shown()]).toEqual(["pr_open", ["Name the color."]]);
      // A commit without its own review yet has no current points.
      insertStep(s.db, { task: s.task, part: s.part().id, kind: "commit", item: "I9", state: "ok" });
      s.db.query("UPDATE task_part SET head = $head").run({ head: "f".repeat(40) });
      expect(shown()).toEqual([]);
    },
    SLOW,
  );

  test(
    "the points of a repository go when its PR merged, and come back with new commits there (AC-PRG298)",
    async () => {
      const lib = { ...point("minor"), path: "lib.c", body: "Name the lib value.", anchorText: "int lib = 2;" };
      const app = { ...point("minor"), path: "src/feature.ts", body: "Name the value." };
      const s = await multiTask({ forge: true, seq: { review: [{ review: review([app]) }, { review: review([lib]) }] } });
      await reviewed(s);
      const shown = () => taskDto(s.db, s.t()).parts[0]?.points.map((p) => p.text);
      expect(shown()).toEqual(["Name the value.", "Name the lib value."]);
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => s.part().state === "pr_open" || held(s) !== undefined);
      expect([s.part().state, shown()]).toEqual(["pr_open", ["Name the value.", "Name the lib value."]]);

      s.db.query("UPDATE task_pr SET state = 'merged'").run();
      expect(shown()).toEqual(["Name the value."]);
      // The row has new commits after the merge (TaskPrDto.again), then the PR of the next round.
      s.db.query("UPDATE task_pr SET head = $head").run({ head: "e".repeat(40) });
      expect(shown()).toEqual(["Name the value.", "Name the lib value."]);
      s.db.query("UPDATE task_pr SET state = 'pr_open', earlier_json = '[{\"pr\":1,\"remotePr\":1}]'").run();
      expect(shown()).toEqual(["Name the value.", "Name the lib value."]);
    },
    SLOW,
  );
});
