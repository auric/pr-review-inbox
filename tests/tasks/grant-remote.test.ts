// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 6.38, the PR grant: submodule pointers, and changes of the branches and PRs on the server.
// Temp bare remotes, the fake Bitbucket, and the fake CLI. The loop writes the check and review rows.
// No test reaches a forge or starts the real CLI. The route tests are in pr-text.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../../src/server/review/git";
import { endStep, insertStep } from "../../src/server/tasks/implement";
import { baseGoneText } from "../../src/server/tasks/preflight";
import { taskDto } from "../../src/server/tasks/tasks";
import { gitSync } from "../../src/server/tasks/worktree";
import { staleText, updateDetail } from "../../src/shared/task";
import { shownView } from "../../src/web/tasks/model";
import { key, type Reply } from "../support/fake-bitbucket";
import {
  allRows,
  checksAgain,
  click,
  creates,
  events,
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
  texts,
  version,
  type W,
  wire,
} from "./grant-fixture";
import { BRANCH, cleanup, remoteCommit, SLOW, until } from "./update-fixture";

for (const m of ["tasks/grant", "tasks/pr", "tasks/notify", "tasks/loop", "live"])
  console.log(`grant-remote.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

describe("the PR grant (spec.md section 6.38)", () => {
  for (const how of ["bump", "drop"] as const)
    test(
      `a submodule ${how === "bump" ? "at a newer commit of its base branch" : "back at its base commit"} gets no push and no PR, and the click opens the main PR (AC-PRG55)`,
      async () => {
        const s = await reviewed(await multiTask({ forge: true, other: "late" }));
        const other = s.other as NonNullable<M["other"]>;
        const [name, r] = how === "bump" ? (["other", other] as const) : (["lib", s.m.lib] as const);
        const tree = (await s.tree(name)).wt as W;
        const next = how === "bump" ? await remoteCommit(r, "main", { "other.c": "int other = 9;\n" }) : r.base;
        if (how === "bump") await git([`--git-dir=${tree.cache}`, "fetch", "-q", r.remote, next], { env: tree.env });
        await inTree(tree, "reset", "-q", "--hard", next);
        await checksAgain(s);
        expect([subRow(s, name), await s.loop.dueWork(s.db, s.task, s.part().id)]).toEqual([null, null]);
        expect(s.steps().flatMap((x) => x.detail.notes)).toContain(
          `Commit ${next} in ${name}. Its base branch holds it, so it gets no PR.`,
        );
        const w = wire(s);
        setGrant(s, true);
        poke(s);
        await w.rest(() => held(s) !== undefined);
        expect([opening(s), held(s)]).toEqual([[], FOREIGN(`PROJ/${name}`)]);
        expect((await w.prs.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows: allRows(s) })).status).toBe(202);
        await w.prs.idle(s.task);
        expect([s.part().state, await pointer(s, name), await remoteHead(r)]).toEqual(["pr_open", next, null]);
        expect(creates(s)).toHaveLength(how === "bump" ? 2 : 1);
      },
      SLOW,
    );

  // The row of the submodule as it was before its commit: the write of the row was lost.
  const lostRow = async (s: M, text: string) => {
    const old = subRow(s, "lib") as { id: number; head: string };
    await s.commitMore({ "lib/lib.c": text });
    const { head } = subRow(s, "lib") as { head: string };
    s.db.query("UPDATE task_pr SET head = $head WHERE id = $id").run(old && { head: old.head, id: old.id });
    return { old: old.head, head };
  };
  const NOWHERE = (head: string) =>
    `Nothing was pushed. PROJ/app points at commit ${head.slice(0, 12)} of PROJ/lib, which is not on the server. Click "Run the checks again" in More, then try again. If this comes back, push that commit to a branch of PROJ/lib.`;

  test(
    "the user's click and a later push send nothing while a submodule pointer names a commit that is on no server (AC-PRG46)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const w = wire(s);
      const first = await lostRow(s, "int lib = 3;\n");
      const go = async () => {
        const r = await w.prs.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows: allRows(s) });
        await w.prs.idle(s.task);
        return r.status;
      };
      const spy = spyPush();
      expect(await go()).toBe(202);
      spy.restore();
      expect([spy.calls, creates(s), await remoteHead(s.m.app), await remoteHead(s.m.lib)]).toEqual([[], [], null, null]);
      expect(s.steps().at(-1)).toMatchObject({ kind: "push", state: "failed", item: "PROJ/app", detail: { notes: [NOWHERE(first.head)] } });
      // The advice of the sentence repairs it.
      await checksAgain(s);
      expect(subRow(s, "lib")?.head).toBe(first.head);
      await click(s, w);
      expect([await pointer(s, "lib"), await remoteHead(s.m.lib)]).toEqual([first.head, first.head]);

      const { head: app } = s.part();
      const next = await lostRow(s, "int lib = 4;\n");
      const late = await w.prs.pushNow(s.db, s.task, s.part().id, version(s));
      expect([late.status, (late as { error?: string }).error]).toEqual([409, NOWHERE(next.head)]);
      expect([await remoteHead(s.m.app), await remoteHead(s.m.lib)]).toEqual([app, next.old]);
      // The commit on a branch of the server is the other way out.
      const lib = (await s.tree("lib")).wt as NonNullable<Awaited<ReturnType<M["tree"]>>["wt"]>;
      await git([`--git-dir=${lib.cache}`, "push", "-q", s.m.lib.remote, `${next.head}:refs/heads/by-hand`], { env: lib.env });
      expect((await w.prs.pushNow(s.db, s.task, s.part().id, version(s))).status).toBe(202);
      expect(await pointer(s, "lib")).toBe(next.head);
    },
    SLOW,
  );

  test(
    "the route of one PR does not push the main repository before its changed submodule (AC-PRG46)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const r = await wire(s).prs.open(s.db, s.task, s.part().id, { ...version(s), reviewers: [] });
      expect([r.status, (r as { error?: string }).error]).toEqual([409, "PROJ/app waits, because PROJ/lib is not on the server yet."]);
      expect(await remoteHead(s.m.app)).toBeNull();
    },
    SLOW,
  );

  test(
    "an update of the base that brings a new pointer does not stop the click (AC-PRG46)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true, other: "late" }));
      const next = await remoteCommit(s.other as NonNullable<M["other"]>, "main", { "other.c": "int other = 2;\n" });
      await remoteCommit(s.m.app, "main", { other: { gitlink: next } });
      expect((await s.loop.update(s.db, s.task, s.part().id, version(s))).status).toBe(202);
      await s.loop.idle(s.task);
      await click(s, wire(s));
      expect(await pointer(s, "other")).toBe(next);
    },
    SLOW,
  );

  for (const known of [true, false])
    test(
      `a pointer of a read-only nested submodule ${known ? "to a commit on its server opens" : "to a commit on no server stops the click"} (AC-PRG46)`,
      async () => {
        const s = await multiTask({ forge: true });
        const deep = (await s.tree("lib/deep")).wt as NonNullable<Awaited<ReturnType<M["tree"]>>["wt"]>;
        const lib = (await s.tree("lib")).wt as typeof deep;
        const at = known ? await remoteCommit({ remote: s.m.deep.remote, env: s.m.app.env }, "main", { "deep.txt": "deep 2\n" }) : "";
        if (known) await git([`--git-dir=${deep.cache}`, "fetch", "-q", s.m.deep.remote, at], { env: deep.env });
        else {
          writeFileSync(join(deep.repo, "deep.txt"), "deep by hand\n");
          await inTree(deep, "commit", "-q", "-am", "by hand");
        }
        if (known) await inTree(deep, "checkout", "-q", "--detach", at);
        const head = await inTree(deep, "rev-parse", "HEAD");
        // The user moves only the pointer, in both parents.
        await inTree(lib, "update-index", "--cacheinfo", `160000,${head},deep`);
        await inTree(lib, "commit", "-q", "-m", "by hand");
        await reviewed(s);
        const w = wire(s);
        if (known) {
          await click(s, w);
          // The server drops that commit. The branch of lib there has the pointer already, so a new commit of lib goes out.
          await git(["--git-dir", s.m.deep.remote, "update-ref", "refs/heads/main", `${at}^`], { env: s.m.app.env });
          await s.commitMore({ "lib/lib.c": "int lib = 7;\n" });
          expect((await w.prs.pushNow(s.db, s.task, s.part().id, version(s))).status).toBe(202);
          expect(await remoteHead(s.m.lib)).toBe(subRow(s, "lib")?.head as string);
          return;
        }
        await w.prs.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows: allRows(s) });
        await w.prs.idle(s.task);
        expect([await remoteHead(s.m.app), await remoteHead(s.m.lib), creates(s)]).toEqual([null, null, []]);
        expect(s.steps().at(-1)?.detail.notes?.[0]).toStartWith(
          `Nothing was pushed. PROJ/lib points at commit ${head.slice(0, 12)} of PROJ/deep,`,
        );
      },
      SLOW,
    );

  test(
    "Run the checks again repairs a lost row of the main repository (AC-PRG45)",
    async () => {
      const s = await multiTask({ forge: true });
      const old = s.part().head;
      await s.commitMore({ "src/feature.ts": "export const feature = 'works better';\n" });
      const { head } = s.part();
      await reviewed(s);
      s.db.query("UPDATE task_part SET head = $old").run({ old });
      expect(await s.loop.dueWork(s.db, s.task, s.part().id)).toBe("checks");
      await checksAgain(s);
      expect([s.part().head, await s.loop.dueWork(s.db, s.task, s.part().id)]).toEqual([head, null]);
    },
    SLOW,
  );

  // A commit of a colleague on the task branch of a remote. It blocks, so no step of the app runs in between.
  const colleague = (r: { remote: string; env: Record<string, string> }) => {
    const g = (...args: string[]) => gitSync(["--git-dir", r.remote, ...args], r.env).trim();
    const ref = `refs/heads/${BRANCH}`;
    const commit = g("commit-tree", `${ref}^{tree}`, "-p", ref, "-m", "A colleague");
    g("update-ref", ref, commit);
    return commit;
  };
  const rowOf = (s: S, repo: string) => taskDto(s.db, s.t()).prs.find((r) => r.repo === repo);
  // Runs f once, when the create of a repository comes to the server, before the server makes the PR.
  const atCreate = (s: S, repo: string, f: () => unknown) => {
    const url = key("POST", `/rest/api/1.0/projects/PROJ/repos/${repo}/pull-requests`);
    const post = s.fake.routes[url] as (req: Request) => Promise<Reply>;
    s.fake.routes[url] = async (req) => {
      s.fake.routes[url] = post;
      await f();
      return post(req);
    };
  };
  const HOLDS = (repo: string) =>
    `The branch ${BRANCH} of PROJ/${repo} is not at the commit that the app pushed. Look at the branch, then open the PR.`;
  const OTHER = (repo: string) =>
    `PR #101 of PROJ/${repo} is not at the commit that the app pushed. Look at its commits before you merge it.`;

  // AC-PRG78: the sync stores the commit of the open PR. The line ends at the pushed commit and comes back with another one.
  const lines = (s: S, repo: "lib" | "app", foreign: string) =>
    [foreign, rowOf(s, repo)?.pushed ?? null, foreign].map((commit) => {
      s.db.query("UPDATE pull_request SET source_head = $commit WHERE repo = $repo").run({ commit, repo });
      return rowOf(s, repo)?.otherHead;
    });

  for (const at of ["lib", "app"] as const)
    test(
      `a push of a colleague to ${at} before its create: no PR of it, and the row says why; the click opens none either (AC-PRG68, AC-PRG250, AC-PRG255)`,
      async () => {
        const s = await multiTask({ forge: true });
        setGrant(s, true);
        await reviewed(s);
        let foreign = "";
        // The opener reads the provider after the last push, before the first create.
        const lookup = () => {
          if (at === "lib" && !foreign && opening(s).includes("push:PROJ/app:ok")) foreign = colleague(s.m.lib);
        };
        if (at === "app")
          atCreate(s, "lib", () => {
            foreign = colleague(s.m.app);
          });
        const w = wire(s, { lookup });
        poke(s);
        await w.rest(() => opening(s).includes(`push:PROJ/${at}:failed`) || s.part().state === "pr_open");
        const pushes = ["push:PROJ/lib:ok", "push:PROJ/app:ok"];
        expect(opening(s)).toEqual([...pushes, ...(at === "app" ? ["pr:PROJ/lib:ok"] : []), `push:PROJ/${at}:failed`]);
        expect([foreign.length, s.part().state, rowOf(s, at)?.error]).toEqual([40, "self_reviewed", staleText(BRANCH, `PROJ/${at}`)]);
        // The base check of AC-PRG255 can end before this read, and the notice then names the new commits.
        expect(["The app could not open a PR of part 1 of 1.", "Needs you: get the new commits of the branch"]).toContain(texts(s).join());
        // AC-PRG255: no click started the base check, and the status names the click that works now.
        await until(() => taskDto(s.db, s.t()).parts[0]?.bases.some((b) => b.theirs) === true);
        const { view } = shownView(taskDto(s.db, s.t()), null, { runner: "Claude", forge: "Bitbucket", now: 1, tracker: "Jira" });
        expect([view.primary?.kind, view.status]).toEqual([
          "get-commits",
          expect.stringContaining(`${BRANCH} has 1 commit on the server that this task does not have.`),
        ]);
        // One try, also after a restart.
        const sent = creates(s).length;
        const next = w.make();
        next.recover(s.db);
        await w.rest(undefined, next);
        expect(creates(s)).toHaveLength(sent);

        const no = await w.prs.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows: allRows(s) });
        expect([no.status, "error" in no && no.error]).toEqual([409, staleText(BRANCH, `PROJ/${at}`)]);
        expect([creates(s).length, await remoteHead(s.m[at])]).toEqual([sent, foreign]);
        // The colleague takes the commit back.
        const back = ["--git-dir", s.m[at].remote, "update-ref", `refs/heads/${BRANCH}`, rowOf(s, at)?.pushed as string];
        await git(back, { env: s.m[at].env });
        await click(s, w);
        expect([rowOf(s, "lib")?.otherHead, rowOf(s, "app")?.otherHead]).toEqual([undefined, undefined]);
      },
      SLOW,
    );

  test(
    "a push of a colleague during the create: the PR stays, and the part says it until the app pushes again (AC-PRG69)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      let foreign = "";
      atCreate(s, "lib", () => {
        foreign = colleague(s.m.lib);
      });
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => s.part().state === "pr_open");
      expect([rowOf(s, "lib")?.otherHead, rowOf(s, "app")?.otherHead]).toEqual([OTHER("lib"), undefined]);
      expect(s.steps().find((x) => x.kind === "pr" && x.item === "PROJ/lib")?.detail.notes).toContain(OTHER("lib"));
      expect([creates(s).length, await remoteHead(s.m.lib)]).toEqual([2, foreign]);
      expect([...(s.m.forges.lib?.prs.values() ?? [])].map((p) => p.state)).toEqual(["OPEN"]);
      expect(lines(s, "lib", foreign)).toEqual([OTHER("lib"), undefined, OTHER("lib")]);
      const push = insertStep(s.db, { task: s.task, part: s.part().id, kind: "push", item: "PROJ/lib" }, Date.now());
      endStep(s.db, push, "failed", { notes: ["No."] }, Date.now());
      expect(rowOf(s, "lib")?.otherHead).toBe(OTHER("lib"));
      endStep(s.db, push, "ok", {}, Date.now());
      expect(rowOf(s, "lib")?.otherHead).toBeUndefined();
    },
    SLOW,
  );

  test(
    "Continue on a branch: the grant waits, and the click tells about a commit of a colleague (AC-PRG11, AC-PRG69)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const { app } = s.m;
      await git(["--git-dir", app.remote, "update-ref", `refs/heads/${BRANCH}`, app.base], { env: app.env });
      s.db.query("UPDATE task_part SET pushed = $c").run({ c: app.base });
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => held(s) !== undefined);
      expect([opening(s), held(s)]).toEqual([[], "A branch of this part is on the server already. Look at the change, then open the PR."]);
      let foreign = "";
      atCreate(s, "app", () => {
        foreign = colleague(app);
      });
      await click(s, w);
      expect([rowOf(s, "lib")?.otherHead, rowOf(s, "app")?.otherHead]).toEqual([undefined, OTHER("app")]);
      expect(lines(s, "app", foreign)).toEqual([OTHER("app"), undefined, OTHER("app")]);
    },
    SLOW,
  );

  test(
    "the app cannot read the branch before a create: it waits for the click, and the click needs no such read (AC-PRG68)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const real = s.jobs.taskRemote;
      let down = 0;
      const w = wire(s);
      s.jobs.taskRemote = (async (p: string, r: string) => {
        if (opening(s).at(-1) !== "push:PROJ/app:ok") return real(p, r);
        down++;
        throw new Error("The server is down.");
      }) as typeof real;
      setGrant(s, true);
      poke(s);
      await w.rest(() => opening(s).includes("push:PROJ/lib:failed") || s.part().state === "pr_open");
      expect(opening(s)).toEqual(["push:PROJ/lib:ok", "push:PROJ/app:ok", "push:PROJ/lib:failed"]);
      expect([creates(s).length, down, rowOf(s, "lib")?.error]).toEqual([
        0,
        1,
        `The app could not read the branch ${BRANCH} of PROJ/lib on the server. Open the PR to go on.`,
      ]);
      // The base check after the failed opening reads the branches too (AC-PRG255).
      await s.loop.checkBases(s.db, s.task);
      // The pre-flight of the click reads both branches. Each later read fails.
      let reads = 0;
      s.jobs.taskRemote = (async (p: string, r: string) => {
        if (++reads > 2) throw new Error("The server is down.");
        return real(p, r);
      }) as typeof real;
      await click(s, w);
      // One failed comparison per PR (AC-PRG132).
      expect(reads).toBe(4);
    },
    SLOW,
  );

  test(
    "the main branch gets the change while the grant opens the PR of lib: no empty PR, no hold, and the notice counts one PR (AC-PRG206)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const { app } = s.m;
      const g = async (...args: string[]) => (await git(["--git-dir", app.remote, ...args], { env: app.env })).trim();
      atCreate(s, "lib", async () => {
        const squash = await g("commit-tree", `refs/heads/${BRANCH}^{tree}`, "-p", "refs/heads/main", "-m", "Squash");
        await g("update-ref", "refs/heads/main", squash);
      });
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => s.part().state === "pr_open" && events(s.db).length > 0);
      expect([s.t().state, creates(s).length, rowOf(s, "app")?.error, held(s)]).toEqual(["ready", 1, null, undefined]);
      expect(texts(s)).toEqual(["The app opened the PR of part 1 of 1. Read its text."]);
    },
    SLOW,
  );

  test(
    "an app end after the server took a push: the reason does not say that the branch is not there (AC-PRG42)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      // tasks.ts recoverTasks ends a cut step as failed, without a note.
      const cut = (kind: "push" | "pr") =>
        endStep(s.db, insertStep(s.db, { task: s.task, part: s.part().id, kind, item: "PROJ/lib" }, Date.now()), "failed", {}, Date.now());
      cut("push");
      const w = wire(s);
      setGrant(s, true);
      w.grant.recover(s.db);
      await w.rest(() => held(s) !== undefined);
      const start = "The opening stopped before the end.";
      const end = "Not pushed: PROJ/app. Open the PR to go on.";
      expect(held(s)).toBe(`${start} Push not confirmed: PROJ/lib. ${end}`);
      s.db.query("UPDATE task_pr SET pushed = head, state = 'pushed'").run();
      cut("pr");
      w.grant.recover(s.db);
      await w.rest();
      expect(held(s)).toBe(`${start} Branch pushed, PR not confirmed: PROJ/lib. ${end}`);
    },
    SLOW,
  );

  // The server moves main to a commit without history, so no commit of the task is on it.
  const resetMain = (r: { remote: string; env: Record<string, string> }) => {
    const g = (...args: string[]) => gitSync(["--git-dir", r.remote, ...args], r.env).trim();
    g("update-ref", "refs/heads/main", g("commit-tree", "refs/heads/main^{tree}", "-m", "Another history"));
  };
  const OFF = (repo: string) =>
    `The change in PROJ/${repo} starts from a commit that the branch main on the server does not have. The PR would show commits that are not part of the change. Look at the branch, then open the PR.`;

  for (const at of ["lib", "app"] as const)
    test(
      `the start commit of ${at} is not on its target branch: nothing goes out, and the click opens the PRs (AC-PRG74)`,
      async () => {
        const s = await multiTask({ forge: true });
        setGrant(s, true);
        await reviewed(s);
        resetMain(s.m[at]);
        const w = wire(s);
        poke(s);
        await w.rest(() => opening(s).length > 0);
        expect([opening(s), rowOf(s, at)?.error, creates(s)]).toEqual([[`push:PROJ/${at}:failed`], OFF(at), []]);
        expect([await remoteHead(s.m.lib), await remoteHead(s.m.app), s.part().state]).toEqual([null, null, "self_reviewed"]);
        expect(texts(s)).toEqual(["The app could not open a PR of part 1 of 1."]);
        await click(s, w);
      },
      SLOW,
    );

  test(
    "a target branch that only has new commits stops no opening, and a target that changes before the create does (AC-PRG74)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      await remoteCommit(s.m.lib, "main", { "new.c": "int more;\n" });
      await remoteCommit(s.m.app, "main", { "new.txt": "more\n" });
      atCreate(s, "lib", () => resetMain(s.m.app));
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => opening(s).includes("push:PROJ/app:failed") || s.part().state === "pr_open");
      expect(opening(s)).toEqual(["push:PROJ/lib:ok", "push:PROJ/app:ok", "pr:PROJ/lib:ok", "push:PROJ/app:failed"]);
      expect(rowOf(s, "app")?.error).toBe(OFF("app"));
    },
    SLOW,
  );

  test(
    "a base branch that is gone and that another part uses: the row of the grant names the click (AC-PRG260)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true, appBase: "develop" }));
      s.db
        .query(
          `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, remote_pr, created_at, updated_at)
          VALUES ($t, 2, 'single', 'Two', 'feature/two', 'develop', 'pr_open', 55, 1, 1)`,
        )
        .run({ t: s.task });
      await git(["--git-dir", s.m.app.remote, "update-ref", "-d", "refs/heads/develop"], { env: s.m.app.env });
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => opening(s).length > 0);
      expect(rowOf(s, "app")?.error).toBe(
        "develop no longer exists in PROJ/app. PR #55 of PROJ/app uses the base branch develop, so the task cannot take another one. Create develop on the server again, then open the PR.",
      );
    },
    SLOW,
  );

  test(
    "a base branch that is gone: the row of the grant names the click, and that click offers the pick (AC-PRG260)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true, appBase: "develop" }));
      await git(["--git-dir", s.m.app.remote, "update-ref", "-d", "refs/heads/develop"], { env: s.m.app.env });
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => opening(s).length > 0);
      expect([rowOf(s, "app")?.error, s.t().blocked_json]).toEqual([
        "develop no longer exists in PROJ/app. Open the PR to pick another base branch.",
        null,
      ]);
      const r = await w.prs.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows: allRows(s) });
      expect(r).toMatchObject({ status: 409, error: baseGoneText("develop", "PROJ/app") });
      expect(JSON.parse(s.t().blocked_json as string)).toMatchObject({ kind: "preflight", base: { branch: "develop" } });
    },
    SLOW,
  );

  test(
    "an update of the same repository ends the reason of a refused opening, and Undo brings it back (AC-PRG261)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const real = s.jobs.taskRemote;
      s.jobs.taskRemote = (async (p: string, r: string) => {
        if (r === "app" && !opening(s).length) throw new Error("The server is down.");
        return real(p, r);
      }) as typeof real;
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => opening(s).length > 0);
      const DOWN = "Cannot read the branches of PROJ/app. The server is down.";
      const now = () => [rowOf(s, "app")?.state, rowOf(s, "app")?.error, held(s)];
      expect(now()).toEqual(["failed", DOWN, undefined]);
      // An update without a new commit, so the own review still counts.
      const step = async (repo: "lib" | "app") => {
        const at = { taskRepo: rowOf(s, repo)?.taskRepo, base: "main", mode: "merge", newBaseHead: "x" };
        const row = insertStep(s.db, { task: s.task, part: s.part().id, kind: "update", item: "U9" }, 1);
        endStep(s.db, row, "ok", { update: updateDetail.parse({ repos: [at], preHeads: [] }) }, 1);
        poke(s);
        await w.rest();
        return row;
      };
      await step("lib");
      expect(now()).toEqual(["failed", DOWN, undefined]);
      const row = await step("app");
      // The one try of the grant is used, also when no other guard holds.
      expect(now()).toEqual(["changed", null, "The app tries to open a PR by itself only once. Open the PR to go on."]);
      s.db.query("UPDATE task_step SET detail_json = json_set(detail_json, '$.update.undone', json('true')) WHERE id = $row").run({ row });
      expect(rowOf(s, "app")?.error).toBe(DOWN);

      await remoteCommit(s.m.app, "main", { "new.txt": "more\n" });
      expect((await s.loop.update(s.db, s.task, s.part().id, version(s))).status).toBe(202);
      await s.loop.idle(s.task);
      await w.rest();
      expect(now()).toEqual(["changed", null, "No own review covers the newest commit. Look at the change, then open the PR."]);
      expect((await s.loop.undoUpdate(s.db, s.task, s.part().id, version(s))).status).toBe(200);
      await w.rest();
      expect(now()).toEqual(["failed", DOWN, undefined]);
      expect([opening(s), creates(s)]).toEqual([["push:PROJ/app:failed"], []]);
      await click(s, w);
    },
    SLOW,
  );

  test(
    "the branch of one repository is on the server already: its row fails, and the sentence names it (AC-PRG263)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      await git(["--git-dir", s.m.lib.remote, "update-ref", `refs/heads/${BRANCH}`, "refs/heads/main"], { env: s.m.lib.env });
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => opening(s).length > 0);
      expect([opening(s), rowOf(s, "app")?.error, rowOf(s, "lib")?.error]).toEqual([
        ["push:PROJ/lib:failed"],
        null,
        `${BRANCH} of PROJ/lib already exists on the server. Look at its commits there. If nobody needs that branch, delete it on the server, then try again.`,
      ]);
    },
    SLOW,
  );

  test(
    "the app cannot read the target branch: nothing goes out (AC-PRG74)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const real = s.jobs.taskRemote;
      // The pre-flight reads the provider, and then each repository once.
      let reads = 0;
      const w = wire(s, {
        lookup: () => {
          reads = 0;
        },
      });
      s.jobs.taskRemote = (async (p: string, r: string) => {
        if (++reads > 2 && !opening(s).length) throw new Error("The server is down.");
        return real(p, r);
      }) as typeof real;
      setGrant(s, true);
      poke(s);
      await w.rest(() => opening(s).length > 0);
      expect([opening(s), await remoteHead(s.m.lib), rowOf(s, "lib")?.error]).toEqual([
        ["push:PROJ/lib:failed"],
        null,
        "The app could not read the branch main of PROJ/lib on the server. Open the PR to go on.",
      ]);
      await click(s, w);
    },
    SLOW,
  );

  test(
    "a PR that somebody else opened on the branch: the grant changes nothing in it, and it is no PR of the app (AC-PRG75, AC-PRG253, AC-PRG254)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const url = key("POST", "/rest/api/1.0/projects/PROJ/repos/lib/pull-requests");
      const post = s.fake.routes[url] as (req: Request) => Promise<Reply>;
      s.fake.routes[url] = async (req) => {
        s.fake.routes[url] = post;
        const body = { ...(await req.clone().json()), title: "Mine", description: "Written by a person." };
        await post(new Request(req.url, { method: "POST", body: JSON.stringify(body) }));
        const user = { name: "asmith", slug: "asmith", displayName: "Alex Smith" };
        for (const pr of s.m.forges.lib?.prs.values() ?? []) Object.assign(pr, { author: { user, role: "AUTHOR", approved: false } });
        return post(req);
      };
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => s.part().state === "pr_open");
      const { lib, app } = s.m.forges;
      expect(lib?.writes.filter((x) => x.method === "PUT")).toEqual([]);
      expect([...(lib?.prs.values() ?? [])].map((x) => [x.title, x.description])).toEqual([["Mine", "Written by a person."]]);
      expect(app?.prs.get(101)?.description).toContain("Related PRs:\n- [PROJ/lib #101]");
      expect([rowOf(s, "lib")?.appOpened, rowOf(s, "app")?.appOpened]).toEqual([undefined, true]);
      expect(texts(s)).toEqual(["The app opened the PR of part 1 of 1. Read its text."]);
    },
    SLOW,
  );

  // The user pushed the branch of app at the commit of the task and opened its PR. known: the sync tracks that PR.
  for (const known of [true, false])
    test(
      `a PR by hand at the commit of the task, ${known ? "known" : "not known"} to the sync: the grant waits, and the click links it (AC-PRG259)`,
      async () => {
        const s = await reviewed(await multiTask({ forge: true }));
        await inTree(await s.wt(), "push", "-q", s.m.app.remote, `HEAD:refs/heads/${BRANCH}`);
        const path = "/rest/api/1.0/projects/PROJ/repos/app/pull-requests";
        const body = JSON.stringify({ title: "By hand", fromRef: { id: `refs/heads/${BRANCH}` }, toRef: { id: "refs/heads/main" } });
        await (s.fake.routes[key("POST", path)] as (r: Request) => Promise<Reply>)(
          new Request(`${s.fake.url}${path}`, { method: "POST", body }),
        );
        if (known)
          s.db
            .query(
              `INSERT INTO pull_request (project, repo, pr_id, source_branch, target_branch, state) VALUES ('PROJ', 'app', 101, $b, 'main', 'OPEN')`,
            )
            .run({ b: BRANCH });
        const w = wire(s);
        setGrant(s, true);
        poke(s);
        await w.rest(() => opening(s).length > 0);
        expect([opening(s), s.part().state, rowOf(s, "app")?.error]).toEqual([
          ["push:PROJ/app:failed"],
          "self_reviewed",
          `PR #101 of PROJ/app from the branch ${BRANCH} is open already. Look at it, then open the PR. The app then uses PR #101 and opens no second one.`,
        ]);
        const spy = spyPush();
        const r = await w.prs.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows: allRows(s) });
        await w.prs.idle(s.task);
        spy.restore();
        expect([r.status, s.part().state, s.m.forges.app?.prs.size]).toEqual([202, "pr_open", 1]);
        // Only the push of lib.
        expect(spy.calls).toHaveLength(1);
      },
      SLOW,
    );

  test(
    "a colleague opens and declines a PR while the app reads the branches before its create: the grant opens no second one (AC-PRG119)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      const path = "/rest/api/1.0/projects/PROJ/repos/lib/pull-requests";
      const real = s.jobs.taskRemote;
      let id = 0;
      s.jobs.taskRemote = (async (p: string, r: string) => {
        if (!id && opening(s).includes("push:PROJ/app:ok")) {
          const body = JSON.stringify({ title: "Mine", fromRef: { id: `refs/heads/${BRANCH}` }, toRef: { id: "refs/heads/main" } });
          const post = s.fake.routes[key("POST", path)] as (req: Request) => Promise<Reply>;
          await post(new Request(`${s.fake.url}${path}`, { method: "POST", body }));
          const pr = [...(s.m.forges.lib?.prs.values() ?? [])][0] as { id: number; state: string };
          pr.state = "DECLINED";
          id = pr.id;
        }
        return real(p, r);
      }) as typeof real;
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => opening(s).includes("push:PROJ/lib:failed") || s.part().state === "pr_open");
      expect([...(s.m.forges.lib?.prs.values() ?? [])].map((x) => x.id)).toEqual([id]);
      expect(rowOf(s, "lib")?.error).toBe(
        `PR #${id} of PROJ/lib has this commit and is declined. Open it again on Bitbucket, then try again.`,
      );
    },
    SLOW,
  );

  test(
    "somebody deleted the pushed branch: the grant waits, and the click pushes it again as a new branch (AC-PRG77)",
    async () => {
      const s = await reviewed(await multiTask({ forge: true }));
      let gone = false;
      const lookup = () => {
        if (gone || !opening(s).includes("push:PROJ/app:ok")) return;
        gone = true;
        gitSync(["--git-dir", s.m.lib.remote, "update-ref", "-d", `refs/heads/${BRANCH}`], s.m.lib.env);
      };
      const w = wire(s, { lookup });
      setGrant(s, true);
      poke(s);
      await w.rest(() => opening(s).includes("push:PROJ/lib:failed") || s.part().state === "pr_open");
      expect([creates(s), rowOf(s, "lib")?.error, await remoteHead(s.m.lib)]).toEqual([[], HOLDS("lib"), null]);
      const spy = spyPush();
      await click(s, w).finally(spy.restore);
      const row = rowOf(s, "lib");
      expect([row?.state, row?.pushed, await remoteHead(s.m.lib)]).toEqual(["pr_open", row?.head, row?.head]);
      expect(spy.calls).toHaveLength(1);
      expect(spy.calls[0]).toContain(`--force-with-lease=refs/heads/${BRANCH}:`);
    },
    SLOW,
  );
});

// AC-PRG199: part 1 stands on the branch of a part whose PR was open at the last sync. server: the state on Bitbucket now, null when the
// read fails.
describe("the PR of the part below, read before the opening (AC-PRG199)", () => {
  test.each([
    ["DECLINED", 0, "The PR of TU-1 (2 of 2) is declined on Bitbucket now, and this part builds on it."],
    ["MERGED", 0, "The PR of TU-1 (2 of 2) is merged on Bitbucket now, and this part builds on it."],
    [null, 0, "The app could not read the PR of TU-1 (2 of 2), which this part builds on."],
    ["OPEN", 2, null],
  ] as const)(
    "%s on the server: the grant opens %i PRs",
    async (server, count, text) => {
      const s = await reviewed(await multiTask({ forge: true }));
      const { base } = s.db.query("SELECT base_commit AS base FROM task").get() as { base: string };
      await git(["--git-dir", s.m.app.remote, "update-ref", "refs/heads/feature/low", base], { env: s.m.app.env });
      const { id: pr } = s.db
        .query(
          `INSERT INTO pull_request (project, repo, pr_id, state, source_branch, target_branch, source_head, target_head)
           VALUES ('PROJ', 'app', 900, 'OPEN', 'feature/low', 'main', $h, $h) RETURNING id`,
        )
        .get({ h: base }) as { id: number };
      const part = s.part().id;
      const { id: low } = s.db
        .query(
          `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, base_commit, head, pushed, state, pr, remote_pr, created_at, updated_at)
           VALUES ($t, 2, 'single', 'Low', 'feature/low', 'main', $b, $b, $b, 'pr_open', $pr, 900, 1, 1) RETURNING id`,
        )
        .get({ t: s.task, b: base, pr }) as { id: number };
      s.db
        .query("UPDATE task_part SET base_branch = 'feature/low', base_commit = $b, after_part = $low WHERE id = $p")
        .run({ p: part, b: base, low });
      const ref = (name: string) => ({
        id: `refs/heads/${name}`,
        displayId: name,
        latestCommit: base,
        repository: { slug: "app", project: { key: "PROJ" } },
      });
      s.fake.routes[key("GET", "/rest/api/1.0/projects/PROJ/repos/app/pull-requests/900")] = {
        status: server === null ? 500 : 200,
        body: {
          id: 900,
          version: 1,
          title: "Low",
          state: server,
          updatedDate: 1,
          fromRef: ref("feature/low"),
          toRef: ref("main"),
          author: { user: { name: "jdoe", slug: "jdoe", displayName: "J" } },
          reviewers: [],
        },
      };
      const w = wire(s);
      setGrant(s, true);
      poke(s);
      await w.rest(() => (count ? s.part().state === "pr_open" : held(s) !== undefined));
      expect(creates(s)).toHaveLength(count);
      if (text === null) return;
      expect(held(s)).toContain(text);
      // The try of the grant stays, because nothing went out.
      expect(opening(s)).toEqual([]);
    },
    SLOW,
  );
});
