// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 6.16.8 (WP-MR2, AC-B38, AC-B39, AC-B40, AC-B43): "Push and open N PRs" of a task with a main
// repository and its submodules. Temp bare remotes, the fake Bitbucket, and the fake CLI. Every push and create runs only on the call of
// the route method, which stands for the user's click. No test reaches a forge or starts the real CLI.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "../../src/server/app";
import { git } from "../../src/server/review/git";
import { endsDue, roundsDue, syncParts } from "../../src/server/tasks/gates";
import { endStep, insertStep } from "../../src/server/tasks/implement";
import { createPrOpener, type GrantedOpen, withRelated } from "../../src/server/tasks/pr";
import { baseGoneText, existsText } from "../../src/server/tasks/preflight";
import { rowDto, taskDto } from "../../src/server/tasks/tasks";
import type { Worktree } from "../../src/server/tasks/worktree";
import type { TaskDto } from "../../src/shared/dto";
import { staleText } from "../../src/shared/task";
import { rowStatus } from "../../src/shared/task-status";
import { closeConfirm, shownView, taskView } from "../../src/web/tasks/model";
import { key, type Reply } from "../support/fake-bitbucket";
import { addedTask, BRANCH, cleanup, KEY, multiTask, remoteCommit, SLOW, until } from "./update-fixture";

for (const m of ["tasks/pr", "tasks/repos", "tasks/preflight", "tasks/push", "bitbucket/provider"])
  console.log(`multi-pr.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

type S = Awaited<ReturnType<typeof multiTask>>;

// The opener of the routes, with a sync counter.
function opener(s: S) {
  let syncs = 0;
  const op = createPrOpener({
    review: s.jobs,
    settings: s.settings,
    live: s.live,
    working: s.loop.running,
    syncNow: () => {
      syncs++;
    },
  });
  return { op, syncs: () => syncs };
}

const dto = (s: S): TaskDto => taskDto(s.db, s.t());
const rowOf = (t: TaskDto, repo: string) => t.prs.find((r) => r.repo === repo) as TaskDto["prs"][number];
const remoteHead = (remote: string, env: Record<string, string>, branch = BRANCH) =>
  git(["--git-dir", remote, "rev-parse", "--verify", "-q", `refs/heads/${branch}`], { env }).then(
    (x) => x.trim(),
    () => null,
  );
const creates = (s: S) => s.fake.requests.filter((r) => /^POST \/rest\/api\/1\.0\/projects\/PROJ\/repos\/\w+\/pull-requests$/.test(r));

const STALE = (repo: string) => `Someone else pushed to ${BRANCH} of PROJ/${repo}. The status of the task says what to do.`;

// Records the argv of each git child process.
const spyGit = () => {
  const spawn = Bun.spawn;
  const calls: string[][] = [];
  (Bun as { spawn: unknown }).spawn = ((cmd: unknown, o: unknown) => {
    if (Array.isArray(cmd) && cmd[0] === "git") calls.push(cmd.map(String));
    return (spawn as (a: unknown, b: unknown) => unknown)(cmd, o);
  }) as unknown;
  return { calls, restore: () => ((Bun as { spawn: unknown }).spawn = spawn) };
};

const OPTS = { runner: "Claude", forge: "Bitbucket", now: 1 };

// The sync after Bitbucket merged the main PR.
const mergeMain = (db: S["db"]) => {
  const { pr } = db.query("SELECT pr FROM task_part").get() as { pr: number };
  db.query("UPDATE pull_request SET state = 'MERGED' WHERE id = $pr").run({ pr });
  syncParts(db, [pr]);
};

// The sync stored the end of another PR of the part (engine.ts taskPrs).
const endPr = (db: S["db"], repo: string, state: "merged" | "declined" | "pr_open") =>
  db.query("UPDATE task_pr SET state = $state WHERE task_repo = (SELECT id FROM task_repo WHERE repo = $repo)").run({ state, repo });

// The rows of every changed repository with their reviewers.
const allRows = (t: TaskDto) => t.prs.map((r) => ({ taskRepo: r.taskRepo, reviewers: [] as string[] }));

test(
  "the changes that no commit holds are named per repository before the push; the files of the setup and check commands do not count",
  async () => {
    const s = await multiTask({ forge: true });
    const left = () => s.loop.uncommitted(s.db, s.task, s.part().id);
    const { repo } = await s.wt();
    const put = (p: string, text = "x\n") => writeFileSync(join(repo, ...p.split("/")), text);
    expect(await left()).toEqual([]);
    // A check made a new file and changed a tracked one, in both repositories.
    for (const p of ["app.obj", "README.md", "lib/lib.obj"]) put(p);
    expect(await left()).toEqual(["PROJ/lib", "PROJ/app"]);
    const step = insertStep(s.db, { task: s.task, part: s.part().id, kind: "check", item: "checks", state: "running" });
    endStep(s.db, step, "ok", { made: ["README.md"], madeNew: ["app.obj", "lib/lib.obj"] });
    expect(await left()).toEqual([]);
    // A change in the submodule only does not name its parent.
    put("lib/lib.c", "int lib = 7;\n");
    expect(await left()).toEqual(["PROJ/lib"]);
    put("src/new.ts");
    expect(await left()).toEqual(["PROJ/lib", "PROJ/app"]);
    // The push does not wait for them.
    const { op } = opener(s);
    const t = dto(s);
    expect((await op.openRows(s.db, s.task, s.part().id, { version: t.version, rows: allRows(t) })).status).toBe(202);
    await op.idle(s.task);
    expect(dto(s).prs.map((r) => r.state)).toEqual(["pr_open", "pr_open"]);
    expect(await left()).toEqual(["PROJ/lib", "PROJ/app"]);
  },
  SLOW,
);

describe("Push and open the PRs of several repositories (spec.md section 6.16.8)", () => {
  test(
    "AC-B38: the submodule pushes first, then the main repository, then the submodule PR opens first; both descriptions link the other PR",
    async () => {
      const s = await multiTask({ forge: true });
      const { op, syncs } = opener(s);
      const before = dto(s);
      expect(before.prs.map((r) => [r.role, `${r.project}/${r.repo}`, r.state, r.branch, r.baseBranch])).toEqual([
        ["submodule", "PROJ/lib", "changed", BRANCH, "main"],
        ["main", "PROJ/app", "changed", BRANCH, "main"],
      ]);
      // pr-texts-per-repo.md section 2.3: the app row waits for lib, which is not on the server yet.
      expect(before.prs.map((r) => r.waits)).toEqual([null, "PROJ/lib"]);
      // Nothing reached a remote or the server before the click.
      expect(await remoteHead(s.m.lib.remote, s.m.lib.env)).toBeNull();
      expect(await remoteHead(s.m.app.remote, s.m.app.env)).toBeNull();
      expect(creates(s)).toEqual([]);

      const spy = spyGit();
      try {
        // pr-texts-per-repo.md section 2.1: the text of a row goes to its own PR. The key comes back, and a stale related section goes.
        // The lib row has no text, so its PR gets the plan template.
        const r = await op.openRows(s.db, s.task, s.part().id, {
          version: before.version,
          rows: allRows(before)
            .reverse()
            .map((x) =>
              x.taskRepo === rowOf(before, "app").taskRepo
                ? {
                    ...x,
                    title: "Count the lock waits",
                    description: "## What changed and why\n\nThe lib counts each wait.\n\nRelated PRs:\n- PROJ/lib #1",
                  }
                : x,
            ),
        });
        expect(r.status).toBe(202);
        await op.idle(s.task);
      } finally {
        spy.restore();
      }
      const pushes = spy.calls.filter((a) => a.includes("push"));
      expect(pushes.map((a) => (a.includes(s.m.lib.remote) ? "lib" : a.includes(s.m.app.remote) ? "app" : "?"))).toEqual(["lib", "app"]);
      // Each push names an explicit lease, never a "+" refspec. A new branch has the empty lease.
      for (const a of pushes) {
        expect(a).toContain(`--force-with-lease=refs/heads/${BRANCH}:`);
        expect(a.at(-1)?.startsWith("+")).toBe(false);
      }
      expect(creates(s)).toEqual([
        "POST /rest/api/1.0/projects/PROJ/repos/lib/pull-requests",
        "POST /rest/api/1.0/projects/PROJ/repos/app/pull-requests",
      ]);
      expect(s.flow().slice(-4)).toEqual(["push:PROJ/lib:ok", "push:PROJ/app:ok", "pr:PROJ/lib:ok", "pr:PROJ/app:ok"]);
      const after = dto(s);
      const lib = rowOf(after, "lib");
      const app = rowOf(after, "app");
      expect(after.prs.map((r) => r.waits)).toEqual([null, null]);
      expect([lib.state, lib.remotePr, lib.pointer, app.state, app.remotePr]).toEqual(["pr_open", 101, "task_branch", "pr_open", 101]);
      expect(await remoteHead(s.m.lib.remote, s.m.lib.env)).toBe(lib.head);
      expect(await remoteHead(s.m.app.remote, s.m.app.env)).toBe(app.head);
      expect(await remoteHead(s.m.app.remote, s.m.app.env, "main")).toBe(s.m.app.base);
      // The main PR opened, so the task waits for its review.
      expect([after.state, after.parts[0]?.state]).toEqual(["ready", "pr_open"]);
      const libPr = s.m.forges.lib?.prs.get(101);
      const appPr = s.m.forges.app?.prs.get(101);
      expect(libPr?.description).toContain(`Related PRs:\n- [PROJ/app #101](${s.fake.url}/projects/PROJ/repos/app/pull-requests/101)`);
      expect(appPr?.description).toContain(`Related PRs:\n- [PROJ/lib #101](${s.fake.url}/projects/PROJ/repos/lib/pull-requests/101)`);
      expect([libPr?.title, appPr?.title, libPr?.toRef.id, appPr?.fromRef.id]).toEqual([
        `${KEY}: Add the feature`,
        `${KEY}: Count the lock waits`,
        "refs/heads/main",
        `refs/heads/${BRANCH}`,
      ]);
      expect(appPr?.description).toStartWith("🤖\n\n## What changed and why\n\nThe lib counts each wait.\n\n");
      expect(appPr?.description?.split("Related PRs:")).toHaveLength(2);
      expect(appPr?.description).not.toMatch(/^- PROJ\/lib #1$/m);
      expect(libPr?.description).not.toContain("The lib counts each wait.");
      // Only the earlier PR got its links after the last create, with a fresh version.
      expect(s.m.forges.lib?.writes.map((w) => `${w.method} ${w.body.version ?? "-"}`)).toEqual(["POST -", "PUT 0"]);
      expect(s.m.forges.app?.writes.map((w) => w.method)).toEqual(["POST"]);
      expect(syncs()).toBe(1);
      // A second click gets the same PRs: no push, no create.
      const again = await op.openRows(s.db, s.task, s.part().id, { version: after.version, rows: allRows(after) });
      expect(again.status).toBe(200);
      expect(creates(s)).toHaveLength(2);
    },
    SLOW,
  );

  test(
    "WP-PT1: each row sends its own title and description, so the submodule PR gets its own text and not the plan template",
    async () => {
      const s = await multiTask({ forge: true });
      const { op } = opener(s);
      const t = dto(s);
      const own: Record<string, { title: string; description: string }> = {
        lib: { title: "Count each lock wait", description: "The lib counts each wait." },
        app: { title: "Show the lock waits", description: "The app shows the count." },
      };
      const rows = t.prs.map((r) => ({ taskRepo: r.taskRepo, reviewers: [] as string[], ...own[r.repo] }));
      expect((await op.openRows(s.db, s.task, s.part().id, { version: t.version, rows })).status).toBe(202);
      await op.idle(s.task);
      const libPr = s.m.forges.lib?.prs.get(101);
      const appPr = s.m.forges.app?.prs.get(101);
      expect([libPr?.title, appPr?.title]).toEqual([`${KEY}: Count each lock wait`, `${KEY}: Show the lock waits`]);
      expect(libPr?.description).toStartWith("🤖\n\nThe lib counts each wait.\n\n");
      expect(appPr?.description).toStartWith("🤖\n\nThe app shows the count.\n\n");
      expect(libPr?.description).not.toContain("The app shows the count.");
      expect(appPr?.description).not.toContain("The lib counts each wait.");
    },
    SLOW,
  );

  test(
    "AC-B40: a failed submodule push stops the parent push; the retry pushes both and opens both PRs",
    async () => {
      const s = await multiTask({ forge: true });
      const { op } = opener(s);
      // The remote of lib refuses every push with its pre-receive hook.
      const hooks = join(s.m.lib.remote, "hooks");
      mkdirSync(hooks, { recursive: true });
      writeFileSync(join(hooks, "pre-receive"), "#!/bin/sh\necho refused on purpose >&2\nexit 1\n");
      chmodSync(join(hooks, "pre-receive"), 0o755);
      const t = dto(s);
      expect((await op.openRows(s.db, s.task, s.part().id, { version: t.version, rows: allRows(t) })).status).toBe(202);
      await op.idle(s.task);
      expect(s.flow().slice(-2)).toEqual(["push:PROJ/lib:failed", "push:PROJ/app:failed"]);
      const failed = dto(s);
      expect(rowOf(failed, "lib")).toMatchObject({ state: "failed", pushed: null });
      // The row shows one plain line. The Log keeps the git output with the hook message.
      expect(rowOf(failed, "lib").error).toBe(
        `The push of ${BRANCH} failed. Read the git output in the Log, fix the cause, then try again.`,
      );
      const push = s.db
        .query("SELECT detail_json FROM task_step WHERE task = $t AND kind = 'push' AND item = 'PROJ/lib' ORDER BY id DESC LIMIT 1")
        .get({ t: s.task }) as { detail_json: string };
      const notes = JSON.parse(push.detail_json).notes as string[];
      expect(notes[0]).toBe(rowOf(failed, "lib").error as string);
      expect(notes[1]).toStartWith("git: ");
      expect(notes[1]).toContain("refused on purpose");
      expect(rowOf(failed, "app")).toMatchObject({
        state: "failed",
        pushed: null,
        error: "PROJ/app waits, because PROJ/lib is not on the server yet.",
      });
      expect(await remoteHead(s.m.lib.remote, s.m.lib.env)).toBeNull();
      expect(await remoteHead(s.m.app.remote, s.m.app.env)).toBeNull();
      expect(creates(s)).toEqual([]);
      expect(failed.state).toBe("implementing");

      writeFileSync(join(hooks, "pre-receive"), "#!/bin/sh\nexit 0\n");
      expect((await op.openRows(s.db, s.task, s.part().id, { version: failed.version, rows: allRows(failed) })).status).toBe(202);
      await op.idle(s.task);
      const done = dto(s);
      expect([rowOf(done, "lib").state, rowOf(done, "app").state, rowOf(done, "lib").error]).toEqual(["pr_open", "pr_open", null]);
      expect(creates(s)).toHaveLength(2);
    },
    SLOW,
  );

  test(
    "AC-B40: after a refused parent push, the base check still reads both repositories, and the second click repeats nothing of the submodule",
    async () => {
      const s = await multiTask({ forge: true });
      const { op } = opener(s);
      const hooks = join(s.m.app.remote, "hooks");
      mkdirSync(hooks, { recursive: true });
      writeFileSync(join(hooks, "pre-receive"), "#!/bin/sh\nexit 1\n");
      chmodSync(join(hooks, "pre-receive"), 0o755);
      const click = async () => {
        const t = dto(s);
        expect((await op.openRows(s.db, s.task, s.part().id, { version: t.version, rows: allRows(t) })).status).toBe(202);
        await op.idle(s.task);
        return dto(s);
      };
      const bases = () => dto(s).parts[0]?.bases.map((b) => b.newCommits);
      const failed = await click();
      const lib = rowOf(failed, "lib");
      expect(lib).toMatchObject({ state: "pr_open", remotePr: 101, pushed: lib.head, error: null });
      expect(rowOf(failed, "app")).toMatchObject({ pushed: null, remotePr: null });
      expect(rowOf(failed, "app").error).toStartWith(`The push of ${BRANCH} failed.`);

      await remoteCommit(s.m.lib, "main", { "other.c": "int other = 1;\n" });
      await remoteCommit(s.m.app, "main", { "src/other.ts": "export const other = 1;\n" });
      await s.loop.checkBases(s.db, s.task);
      expect(bases()).toEqual([1, 1]);

      rmSync(join(hooks, "pre-receive"));
      const done = await click();
      expect(done.prs.map((r) => [r.repo, r.state, r.remotePr, r.pushed === r.head, r.error])).toEqual([
        ["lib", "pr_open", 101, true, null],
        ["app", "pr_open", 101, true, null],
      ]);
      expect(s.flow().filter((x) => /^(push|pr):/.test(x))).toEqual([
        "push:PROJ/lib:ok",
        "push:PROJ/app:failed",
        "pr:PROJ/lib:ok",
        "push:PROJ/app:ok",
        "pr:PROJ/app:ok",
      ]);
      expect(creates(s)).toHaveLength(2);
    },
    SLOW,
  );

  // pr-grant.md package G1 (AC-PRG23): the app stopped after the server took the push and before the app stored it.
  test(
    "a branch that is on the server at our own commit counts as pushed, and another commit or a PR that the app did not create refuses",
    async () => {
      const s = await multiTask({ forge: true });
      const { op } = opener(s);
      const before = dto(s);
      const [lib, app] = [rowOf(before, "lib"), rowOf(before, "app")];
      const put = async (repo: "lib" | "app", commit: string) => {
        const wt = (await s.tree(repo === "app" ? "" : "lib")).wt as Worktree;
        await git([`--git-dir=${wt.cache}`, "push", "-q", "--force", s.m[repo].remote, `${commit}:refs/heads/${BRANCH}`], { env: wt.env });
      };
      const click = () => op.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows: allRows(before) });
      const refused = { status: 409, error: existsText(BRANCH, "PROJ/app") };
      await put("lib", lib.head as string);
      await put("app", s.base);
      expect(await click()).toMatchObject(refused);
      expect([s.part().pushed, creates(s)]).toEqual([null, []]);

      await put("app", app.head as string);
      // AC-PRG259: the click links an open PR into the target. This one goes into another branch.
      const { id: foreign } = s.db
        .query(`INSERT INTO pull_request (project, repo, pr_id, source_branch, target_branch, state)
          VALUES ('PROJ', 'app', 900, $branch, 'develop', 'OPEN') RETURNING id`)
        .get({ branch: BRANCH }) as { id: number };
      expect(await click()).toMatchObject(refused);
      expect([s.part().pushed, creates(s)]).toEqual([null, []]);
      s.db.query("DELETE FROM pull_request WHERE id = $foreign").run({ foreign });

      expect((await click()).status).toBe(202);
      await op.idle(s.task);
      const open = dto(s);
      expect(open.prs.map((r) => [r.repo, r.state, r.pushed])).toEqual([
        ["lib", "pr_open", lib.head],
        ["app", "pr_open", app.head],
      ]);
      expect(creates(s)).toHaveLength(2);

      // The same stop at a later push: the server is past the stored lease, at our commit.
      await s.commitMore({ "src/more.ts": "export const more = 1;\n" });
      const next = rowOf(dto(s), "app").head as string;
      await put("app", next);
      // The restart ended the running push step as failed.
      const cut = insertStep(s.db, { task: s.task, part: s.part().id, kind: "push", item: "PROJ/app" });
      endStep(s.db, cut, "failed", { notes: ["The app stopped."] });
      expect((await op.pushNow(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
      expect(rowOf(dto(s), "app")).toMatchObject({ pushed: next, state: "pr_open", error: null });
      expect(s.flow().slice(-2)).toEqual(["push:PROJ/app:failed", "push:PROJ/app:ok"]);
    },
    SLOW,
  );

  // A commit of a colleague on the task branch of a remote, or on another commit.
  const colleague = async (r: { remote: string; env: Record<string, string> }, on = `refs/heads/${BRANCH}`) => {
    const g = async (...args: string[]) => (await git(["--git-dir", r.remote, ...args], { env: r.env })).trim();
    const commit = await g("commit-tree", `${on}^{tree}`, "-p", on, "-m", "A colleague");
    await g("update-ref", `refs/heads/${BRANCH}`, commit);
    return commit;
  };

  test(
    "AC-PRG76: a commit of a colleague stops the push, and after the user took it in, the push goes on as a fast-forward",
    async () => {
      const s = await multiTask({ forge: true });
      const { op } = opener(s);
      const t = dto(s);
      expect((await op.openRows(s.db, s.task, s.part().id, { version: t.version, rows: allRows(t) })).status).toBe(202);
      await op.idle(s.task);
      const theirs = await colleague(s.m.app);
      await s.commitMore({ "src/more.ts": "export const more = 1;\n" });
      const push = () => op.pushNow(s.db, s.task, s.part().id, { version: s.t().version });
      const before = rowOf(dto(s), "app").pushed;
      expect(await push()).toMatchObject({ status: 409, error: STALE("app") });
      expect([rowOf(dto(s), "app").pushed, await remoteHead(s.m.app.remote, s.m.app.env)]).toEqual([before, theirs]);

      const w = await s.wt();
      const who = ["-c", "user.name=Ada Example", "-c", "user.email=ada@example.invalid"];
      await git(["-C", w.repo, "fetch", "-q", s.m.app.remote, BRANCH], { env: { ...w.env, ...s.m.app.env } });
      await git(["-C", w.repo, ...who, "merge", "-q", "-m", "Take it in", "FETCH_HEAD"], { env: w.env });
      await s.commitMore({ "src/more.ts": "export const more = 2;\n" });
      const spy = spyGit();
      expect((await push().finally(spy.restore)).status).toBe(202);
      const { head } = s.part();
      expect([s.part().pushed, await remoteHead(s.m.app.remote, s.m.app.env)]).toEqual([head, head]);
      const pushes = spy.calls.filter((a) => a.includes("push"));
      expect(pushes).toHaveLength(1);
      expect(pushes[0]).toContain(`--force-with-lease=refs/heads/${BRANCH}:${theirs}`);
      expect(pushes[0]?.at(-1)).toBe(`${head}:refs/heads/${BRANCH}`);
      await git(["--git-dir", s.m.app.remote, "merge-base", "--is-ancestor", theirs, head], { env: s.m.app.env });
    },
    SLOW,
  );

  test(
    "AC-PRG79: a click for one repository that sends no commit does not wait for a branch of another repository",
    async () => {
      const s = await multiTask({ forge: true });
      const { op } = opener(s);
      const create = key("POST", "/rest/api/1.0/projects/PROJ/repos/lib/pull-requests");
      const real = s.fake.routes[create];
      s.fake.routes[create] = { status: 403, body: { errors: [{ message: "Forbidden" }] } };
      const click = async (...repos: string[]) => {
        const t = dto(s);
        const rows = allRows(t).filter((r) => repos.some((x) => rowOf(t, x).taskRepo === r.taskRepo));
        const r = await op.openRows(s.db, s.task, s.part().id, { version: t.version, rows });
        await op.idle(s.task);
        return r;
      };
      expect((await click("lib")).status).toBe(202);
      expect(rowOf(dto(s), "lib")).toMatchObject({ state: "failed", pushed: rowOf(dto(s), "lib").head });
      s.fake.routes[create] = real as NonNullable<typeof real>;
      // The branch name is taken in app, which has commits that are not on the server.
      const theirs = await colleague(s.m.app, "refs/heads/main");
      expect((await click("lib")).status).toBe(202);
      expect(dto(s).prs.map((r) => [r.repo, r.state])).toEqual([
        ["lib", "pr_open"],
        ["app", "changed"],
      ]);
      expect(await click("app")).toMatchObject({ status: 409, error: existsText(BRANCH, "PROJ/app") });
      expect(await remoteHead(s.m.app.remote, s.m.app.env)).toBe(theirs);
    },
    SLOW,
  );

  const g = async (r: { remote: string; env: Record<string, string> }, ...args: string[]) =>
    (await git(["--git-dir", r.remote, ...args], { env: r.env })).trim();
  const REF = `refs/heads/${BRANCH}`;
  // The PR create of a repository answers 403 until the returned function runs.
  const block = (s: S, repo: string) => {
    const url = key("POST", `/rest/api/1.0/projects/PROJ/repos/${repo}/pull-requests`);
    const real = s.fake.routes[url] as NonNullable<(typeof s.fake.routes)[string]>;
    s.fake.routes[url] = { status: 403, body: { errors: [{ message: "Forbidden" }] } };
    return () => {
      s.fake.routes[url] = real;
    };
  };
  const clicks = (s: S, op: ReturnType<typeof opener>["op"]) => ({
    click: async (repos: string[], grant?: GrantedOpen) => {
      const t = dto(s);
      const rows = allRows(t).filter((r) => repos.some((x) => rowOf(t, x).taskRepo === r.taskRepo));
      const r = await op.openRows(s.db, s.task, s.part().id, { version: t.version, rows }, grant);
      await op.idle(s.task);
      return r;
    },
    push: () => op.pushNow(s.db, s.task, s.part().id, { version: s.t().version }),
  });
  // The PR grant as grant.ts calls it: each row at its commit of now.
  const grantOf = (s: S): GrantedOpen => ({
    heads: new Map(dto(s).prs.map((r) => [r.taskRepo, r.head as string])),
    holds: () => true,
    stopped: () => false,
  });
  // Each git push of the app fails. lost: the server takes it first, as with a connection that ends too early. blind: the app cannot read
  // the branch after the push either.
  const failPush = (lost: boolean, blind = false) => {
    const spawn = Bun.spawn;
    let sent = false;
    (Bun as { spawn: unknown }).spawn = ((cmd: string[], o: { env?: Record<string, string> }) => {
      const real = spawn as (a: unknown, b: unknown) => unknown;
      if (blind && sent && cmd.includes("ls-remote")) return real(["git", "--git-dir=no-such-folder", "ls-remote"], o);
      if (cmd[0] !== "git" || !cmd.includes("push")) return real(cmd, o);
      sent = true;
      if (lost) Bun.spawnSync(cmd, { env: o.env, timeout: 30_000 });
      return real(["git", "--git-dir=no-such-folder", "push"], o);
    }) as unknown;
    return () => {
      (Bun as { spawn: unknown }).spawn = spawn;
    };
  };
  const OLDER = (repo: string, commit: string | null) =>
    `The branch ${BRANCH} of PROJ/${repo} was at commit ${commit?.slice(0, 12)} on the server, without the last push of the app. Your click sent those commits again. If a colleague took them back, ask them before you merge the PR.`;

  test.each(["app", "lib"])(
    "AC-PRG284: after a new commit, the reason of the failed PR of %s says that it is older, and the next click opens the PR",
    async (repo) => {
      const s = await multiTask({ forge: true });
      const { click } = clicks(s, opener(s).op);
      const free = block(s, repo);
      await click(["lib", "app"]);
      const other = repo === "app" ? "lib" : "app";
      if (rowOf(dto(s), other).remotePr === null) await click([other]);
      const why = rowOf(dto(s), repo).error as string;
      expect(why).toContain(`PROJ/${repo}`);
      expect([rowOf(dto(s), other).state, rowOf(dto(s), repo).state]).toEqual(["pr_open", "failed"]);

      await s.commitMore(repo === "app" ? { "src/more.ts": "export const more = 2;\n" } : { "lib/lib.c": "int lib = 9;\n" });
      expect(rowOf(dto(s), repo)).toMatchObject({
        state: "failed",
        error: `The last try was before the newest change of this part: ${why}`,
      });
      // The next try fails for the same cause, so its reason is new.
      await click([repo]);
      expect(rowOf(dto(s), repo).error).toBe(why);
      free();
      await click([repo]);
      expect(rowOf(dto(s), repo)).toMatchObject({ state: "pr_open", error: null });
    },
    SLOW,
  );

  test(
    "AC-PRG82: the branch of an ended PR of somebody else does not come back, and the click says what to do",
    async () => {
      const s = await multiTask({ forge: true });
      const { click } = clicks(s, opener(s).op);
      const free = block(s, "app");
      await click(["lib", "app"]);
      free();
      // A colleague opens the PR by hand, merges it as a squash, and deletes the branch.
      const path = "/rest/api/1.0/projects/PROJ/repos/app/pull-requests";
      const post = s.fake.routes[key("POST", path)] as (req: Request) => Promise<Reply>;
      const body = JSON.stringify({ title: "By hand", fromRef: { id: REF }, toRef: { id: "refs/heads/main" } });
      await post(new Request(`${s.fake.url}${path}`, { method: "POST", body }));
      const pr = [...(s.m.forges.app?.prs.values() ?? [])][0] as { id: number; state: string; fromRef: { latestCommit: string } };
      // The PR ends at a commit that the app does not have. The click takes a PR that merged the pushed commit (AC-PRG119).
      pr.fromRef.latestCommit = "e".repeat(40);
      const tip = await g(s.m.app, "rev-parse", REF);
      const squash = await g(s.m.app, "commit-tree", `${tip}^{tree}`, "-p", "refs/heads/main", "-m", "Squash");
      await g(s.m.app, "update-ref", "refs/heads/main", squash);
      await g(s.m.app, "update-ref", "-d", REF);
      pr.state = "MERGED";
      const lists = () => s.fake.requests.filter((r) => r.startsWith(`GET ${path}`)).length;
      const refused = async (error: string, asked: number) => {
        const [before, sent] = [lists(), creates(s).length];
        expect(await click(["app"])).toMatchObject({ status: 409, error });
        expect([lists() - before, creates(s).length - sent, await remoteHead(s.m.app.remote, s.m.app.env)]).toEqual([asked, 0, null]);
        expect(rowOf(dto(s), "app").pushed).toBe(tip);
      };
      const merged = `PR #${pr.id} from the branch ${BRANCH} of PROJ/app is merged, and the server does not have that branch any more. If the change is complete, finish the task. If not, bring the branch back, then try again.`;
      const other = `PR #${pr.id} uses the branch ${BRANCH} of PROJ/app, but the server does not have that branch any more. Bring the branch back, then try again.`;
      await refused(merged, 2);
      pr.state = "OPEN";
      await refused(other, 2);
      // The app cannot read the PRs.
      const list = s.fake.routes[key("GET", path)] as NonNullable<(typeof s.fake.routes)[string]>;
      s.fake.routes[key("GET", path)] = { status: 403, body: { errors: [{ message: "Forbidden" }] } };
      await refused(
        `The server does not have the branch ${BRANCH} of PROJ/app any more, and the app could not read its PRs. Try again, or bring the branch back.`,
        2,
      );
      s.fake.routes[key("GET", path)] = list;
      // A PR that the app tracks needs no second request.
      const { id } = s.db
        .query(`INSERT INTO pull_request (project, repo, pr_id, source_branch, target_branch, state)
          VALUES ('PROJ', 'app', $pr, $branch, 'main', 'MERGED') RETURNING id`)
        .get({ pr: pr.id, branch: BRANCH }) as { id: number };
      await refused(merged, 1);
      s.db.query("DELETE FROM pull_request WHERE id = $id").run({ id });
      // The way on: the branch is back, and the app takes the open PR.
      await g(s.m.app, "update-ref", REF, tip);
      expect((await click(["app"])).status).toBe(202);
      expect(rowOf(dto(s), "app")).toMatchObject({ state: "pr_open", remotePr: pr.id });
    },
    SLOW,
  );

  test(
    "AC-PRG83: the app takes its own earlier push for its own, also after the push looked failed or its lease was lost",
    async () => {
      const s = await multiTask({ forge: true });
      const { click } = clicks(s, opener(s).op);
      // The server took the push, and the app saw an error. A new commit follows.
      const back = failPush(true, true);
      await click(["lib"]).finally(back);
      const first = await remoteHead(s.m.lib.remote, s.m.lib.env);
      expect(rowOf(dto(s), "lib")).toMatchObject({ state: "failed", pushed: null, head: first });
      await s.commitMore({ "lib/lib.c": "int lib = 3;\n" });
      const free = block(s, "lib");
      expect((await click(["lib"])).status).toBe(202);
      const second = rowOf(dto(s), "lib").head;
      expect([await remoteHead(s.m.lib.remote, s.m.lib.env), rowOf(dto(s), "lib").pushed]).toEqual([second, second]);
      expect(rowOf(dto(s), "lib").movedBack).toBeUndefined();

      // The branch is gone, the next push fails, and a colleague brings the branch back at an earlier push of the app.
      await g(s.m.lib, "update-ref", "-d", REF);
      const cut = failPush(false);
      await click(["lib"]).finally(cut);
      expect(rowOf(dto(s), "lib")).toMatchObject({ state: "failed", pushed: null });
      // A commit of our own line that no push sent stays refused: the start commit of the branch.
      await g(s.m.lib, "update-ref", REF, s.m.lib.base);
      expect(await click(["lib"])).toMatchObject({ status: 409, error: existsText(BRANCH, "PROJ/lib") });
      await g(s.m.lib, "update-ref", REF, first as string);
      free();
      // The newest push is not on the server, so somebody can have taken it back: not for the grant.
      expect(await click(["lib"], grantOf(s))).toMatchObject({ status: 409 });
      expect((await click(["lib"])).status).toBe(202);
      expect(rowOf(dto(s), "lib")).toMatchObject({ state: "pr_open", pushed: second, movedBack: OLDER("lib", first) });
      expect(await remoteHead(s.m.lib.remote, s.m.lib.env)).toBe(second);
    },
    SLOW,
  );

  test(
    "AC-PRG84: a branch that somebody moved back gets the commits again on a click, which the row then says, and never by the PR grant",
    async () => {
      const s = await multiTask({ forge: true });
      const { click, push } = clicks(s, opener(s).op);
      const free = [block(s, "app"), block(s, "lib")];
      await click(["lib", "app"]);
      for (const f of free) f();
      const back = () => g(s.m.app, "update-ref", REF, `${REF}~1`);
      const server = () => remoteHead(s.m.app.remote, s.m.app.env);
      const app = () => rowOf(dto(s), "app");
      const NOT_PUSHED = `The branch ${BRANCH} of PROJ/app is not at the commit that the app pushed. Look at the branch, then open the PR.`;
      await back();
      const old = await server();
      // The grant: with no new commit, then with one.
      await click(["app"], grantOf(s));
      expect([app().error, await server(), creates(s).length]).toEqual([NOT_PUSHED, old, 2]);
      await s.commitMore({ "src/more.ts": "export const more = 1;\n" });
      expect(await click(["app"], grantOf(s))).toMatchObject({ status: 409, error: NOT_PUSHED });
      expect([await server(), creates(s).length, app().movedBack]).toEqual([old, 2, undefined]);
      // The click pushes the commits, and the PR opens at the newest one.
      expect((await click(["lib", "app"])).status).toBe(202);
      const { head } = s.part();
      expect([await server(), s.part().pushed, app().otherHead, app().movedBack]).toEqual([head, head, undefined, OLDER("app", old)]);

      // The PR is open, and the app has no new commit.
      expect(await push()).toMatchObject({ status: 409, error: `${BRANCH} has no new commits.` });
      await back();
      const again = await server();
      const spy = spyGit();
      expect((await push().finally(spy.restore)).status).toBe(202);
      expect([await server(), app().movedBack]).toEqual([head, OLDER("app", again)]);
      const lease = spy.calls.find((a) => a.includes("push"))?.find((a) => a.startsWith("--force-with-lease"));
      expect(lease).toBe(`--force-with-lease=${REF}:${again}`);
      // The next push ends the line.
      await s.commitMore({ "src/more.ts": "export const more = 2;\n" });
      expect((await push()).status).toBe(202);
      expect(app().movedBack).toBeUndefined();
    },
    SLOW,
  );

  test(
    "AC-WAR49: a push needs no base branch of a repository that only keeps its PR, but it still checks the branch there",
    async () => {
      const s = await multiTask({ forge: true });
      const { click, push } = clicks(s, opener(s).op);
      expect((await click(["lib", "app"])).status).toBe(202);
      await g(s.m.lib, "update-ref", "-d", "refs/heads/main");
      await s.commitMore({ "src/more.ts": "export const more = 1;\n" });
      expect((await push()).status).toBe(202);
      expect([s.blocked(), await remoteHead(s.m.app.remote, s.m.app.env)]).toEqual([null, rowOf(dto(s), "app").head]);
      expect(await push()).toMatchObject({ status: 409, error: `${BRANCH} has no new commits.` });
      await s.commitMore({ "src/more.ts": "export const more = 2;\n" });
      const theirs = await g(s.m.lib, "commit-tree", `${REF}^{tree}`, "-p", REF, "-m", "A colleague");
      await g(s.m.lib, "update-ref", REF, theirs);
      expect(await push()).toMatchObject({ status: 409, error: staleText(BRANCH, "PROJ/lib") });
      // A new commit of lib needs its base branch.
      await g(s.m.lib, "update-ref", REF, rowOf(dto(s), "lib").head as string);
      await s.commitMore({ "lib/lib.c": "int lib = 3;\n" });
      expect(await push()).toMatchObject({ status: 409, error: expect.stringContaining("main no longer exists in PROJ/lib") });
    },
    SLOW,
  );

  test(
    "AC-PRG85: the first Push sends a submodule without a PR whose branch is gone, before its parent",
    async () => {
      const s = await multiTask({ forge: true });
      const { click, push } = clicks(s, opener(s).op);
      block(s, "lib");
      await click(["lib", "app"]);
      await g(s.m.lib, "update-ref", "-d", REF);
      await s.commitMore({ "src/more.ts": "export const more = 1;\n" });
      expect((await push()).status).toBe(202);
      expect(dto(s).prs.map((r) => [r.repo, r.pushed === r.head])).toEqual([
        ["lib", true],
        ["app", true],
      ]);
      expect(await remoteHead(s.m.lib.remote, s.m.lib.env)).toBe(rowOf(dto(s), "lib").head);
    },
    SLOW,
  );

  test(
    "AC-PRG87: the push of a deleted branch with an open PR says that the branch is gone, and a push that a colleague overtakes names the repository",
    async () => {
      const s = await multiTask({ forge: true });
      const { click, push } = clicks(s, opener(s).op);
      await click(["lib", "app"]);
      const { pushed } = s.part();
      await g(s.m.app, "update-ref", "-d", REF);
      await s.commitMore({ "src/more.ts": "export const more = 1;\n" });
      expect(await push()).toMatchObject({
        status: 409,
        error: `The server does not have the branch ${BRANCH} of PROJ/app any more. Bring it back at commit ${pushed}, then try again.`,
      });
      await g(s.m.app, "update-ref", REF, pushed as string);
      // A colleague pushes between the pre-flight and the push of the app.
      const theirs = await g(s.m.app, "commit-tree", `${pushed}^{tree}`, "-p", pushed as string, "-m", "Theirs");
      const spawn = Bun.spawn;
      (Bun as { spawn: unknown }).spawn = ((cmd: string[], o: unknown) => {
        if (cmd.includes("push"))
          Bun.spawnSync(["git", "--git-dir", s.m.app.remote, "update-ref", REF, theirs], { env: s.m.app.env, timeout: 30_000 });
        return (spawn as (a: unknown, b: unknown) => unknown)(cmd, o);
      }) as unknown;
      const late = await push().finally(() => {
        (Bun as { spawn: unknown }).spawn = spawn;
      });
      expect(late).toMatchObject({ status: 409, error: STALE("app") });
      expect(await remoteHead(s.m.app.remote, s.m.app.env)).toBe(theirs);
      await g(s.m.app, "update-ref", REF, pushed as string);
      expect((await push()).status).toBe(202);
    },
    SLOW,
  );

  const PRS = (repo: string) => `/rest/api/1.0/projects/PROJ/repos/${repo}/pull-requests`;
  // A colleague opens a PR of the task branch by hand.
  const byHand = async (s: S, repo: string) => {
    const post = s.fake.routes[key("POST", PRS(repo))] as (req: Request) => Promise<Reply>;
    const body = JSON.stringify({ title: "By hand", fromRef: { id: REF }, toRef: { id: "refs/heads/main" } });
    await post(new Request(`${s.fake.url}${PRS(repo)}`, { method: "POST", body }));
    return [...(s.m.forges[repo]?.prs.values() ?? [])].at(-1) as { id: number; state: string; toRef: object };
  };
  const squash = async (r: { remote: string; env: Record<string, string> }) => {
    const c = await g(r, "commit-tree", `${REF}^{tree}`, "-p", "refs/heads/main", "-m", "Squash");
    await g(r, "update-ref", "refs/heads/main", c);
  };
  const openPrs = (s: S, repo: string) => [...(s.m.forges[repo]?.prs.values() ?? [])].filter((p) => p.state === "OPEN").length;
  // "Update from main" after a new commit on main of each repository. Returns the mode of each repository.
  const update = async (s: S) => {
    await remoteCommit(s.m.lib, "main", { "zz.c": "int z;\n" });
    await remoteCommit(s.m.app, "main", { "src/zz.ts": "export const zz = 1;\n" });
    expect((await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
    await s.loop.idle(s.task);
    const u = s
      .steps()
      .filter((x) => x.kind === "update")
      .at(-1);
    return u?.detail.update?.repos.map((r) => r.mode);
  };
  const undo = (s: S) => s.loop.undoUpdate(s.db, s.task, s.part().id, { version: s.t().version });

  test(
    "AC-PRG250, AC-PRG251: commits of a colleague on a pushed branch without a PR stop the click, also after the main PR merged",
    async () => {
      const s = await multiTask({ forge: true });
      const { click } = clicks(s, opener(s).op);
      const free = block(s, "lib");
      expect((await click(["lib", "app"])).status).toBe(202);
      free();
      expect(dto(s).prs.map((r) => [r.repo, r.state, r.pushed === r.head])).toEqual([
        ["lib", "failed", true],
        ["app", "pr_open", true],
      ]);
      const theirs = await remoteCommit(s.m.lib, BRANCH, { "theirs.c": "int theirs;\n" });
      expect(await click(["lib"])).toMatchObject({ status: 409, error: STALE("lib") });
      // The base check after a refusal fetches the commits of the colleague.
      await s.loop.checkBases(s.db, s.task);
      expect(dto(s).bases.map((b) => b.theirs?.count)).toContain(1);
      mergeMain(s.db);
      const no = await click(["lib"]);
      expect([no.status, "error" in no && no.error]).toEqual([
        409,
        expect.stringContaining("PROJ/lib. The main PR merged, so the app cannot merge these commits. Open the folder "),
      ]);
      expect(openPrs(s, "lib")).toBe(0);
      // The way by hand of that sentence.
      const { repo } = await s.wt();
      for (const args of [
        ["fetch", "-q", s.m.lib.remote, BRANCH],
        ["merge", "-q", "--ff-only", "FETCH_HEAD"],
      ])
        await git(["-C", join(repo, "lib"), ...args], { env: s.m.lib.env });
      expect((await click(["lib"])).status).toBe(202);
      expect([rowOf(dto(s), "lib").state, await remoteHead(s.m.lib.remote, s.m.lib.env)]).toEqual(["pr_open", theirs]);
    },
    SLOW,
  );

  test(
    "AC-PRG252: a click that finds an open PR says who opened it, and the app keeps pushing to its branch",
    async () => {
      const s = await multiTask({ forge: true });
      const { click, push } = clicks(s, opener(s).op);
      const free = [block(s, "app"), block(s, "lib")];
      await click(["lib", "app"]);
      for (const f of free) f();
      const pr = await byHand(s, "app");
      Object.assign(pr, {
        author: { user: { name: "asmith", slug: "asmith", displayName: "Alex Smith" }, role: "AUTHOR", approved: false },
      });
      expect((await click(["lib", "app"])).status).toBe(202);
      expect(
        s
          .steps()
          .filter((x) => x.kind === "pr" && x.state === "ok")
          .map((x) => x.detail.notes),
      ).toEqual([["Opened PR #101 into main of PROJ/lib."], [`PR #${pr.id} into main was open already. Alex Smith opened it.`]]);
      await s.commitMore({ "src/more.ts": "export const more = 1;\n" });
      expect((await push()).status).toBe(202);
      expect(await remoteHead(s.m.app.remote, s.m.app.env)).toBe(s.part().head);
    },
    SLOW,
  );

  test(
    "AC-PRG118: a push whose answer got lost counts as done when the server has its commit",
    async () => {
      const s = await multiTask({ forge: true });
      const { click, push } = clicks(s, opener(s).op);
      const back = failPush(true);
      expect((await click(["lib", "app"]).finally(back)).status).toBe(202);
      expect(dto(s).prs.map((r) => [r.state, r.pushed === r.head])).toEqual([
        ["pr_open", true],
        ["pr_open", true],
      ]);
      await update(s);
      const again = failPush(true);
      expect((await push().finally(again)).status).toBe(202);
      expect(await undo(s)).toMatchObject({ status: 409, error: "The update is on the server now. Undo works only before the next push." });
      // The server did not take this push, so Undo works.
      await update(s);
      const cut = failPush(false);
      expect((await push().finally(cut)).status).toBe(502);
      expect((await undo(s)).status).toBe(200);
    },
    SLOW,
  );

  for (const lost of [true, false])
    test(
      `AC-PRG118: the app cannot tell if a push arrived (${lost ? "it did" : "it did not"}): an update rewrites no commit of the server, Undo says why not, and the next click goes on`,
      async () => {
        const s = await multiTask({ forge: true });
        const { click, push } = clicks(s, opener(s).op);
        const back = failPush(lost, true);
        await click(["lib", "app"]).finally(back);
        expect(rowOf(dto(s), "lib").pushed).toBeNull();
        // AC-PRG133: the server says if the push of lib arrived. It failed for the app, so app was not sent.
        expect(await update(s)).toEqual([lost ? "merge" : "rebase", "rebase"]);
        expect((await click(["lib", "app"])).status).toBe(202);
        expect(dto(s).prs.map((r) => r.state)).toEqual(["pr_open", "pr_open"]);

        await update(s);
        const cut = failPush(lost, true);
        expect((await push().finally(cut)).status).toBe(502);
        expect(await undo(s)).toMatchObject({
          status: 409,
          error: "The app got no answer to its last push, so the update can be on the server. Push again and go on from there.",
        });
        expect((await push()).status).toBe(202);
        expect(dto(s).prs.map((r) => r.pushed === r.head)).toEqual([true, true]);
      },
      SLOW,
    );

  test(
    "AC-PRG119: no second PR for a commit whose PR ended while the branch stays, and the way on of each sentence works",
    async () => {
      const s = await multiTask({ forge: true });
      const { click } = clicks(s, opener(s).op);
      const free = [block(s, "app"), block(s, "lib")];
      await click(["lib", "app"]);
      for (const f of free) f();
      const app = await byHand(s, "app");
      const lib = await byHand(s, "lib");
      app.state = "DECLINED";
      lib.state = "MERGED";
      await squash(s.m.lib);
      const DECLINED = `PR #${app.id} of PROJ/app has this commit and is declined. Open it again on Bitbucket, then try again.`;
      expect((await click(["lib", "app"])).status).toBe(202);
      // The merged PR holds the pushed commit, so the row takes it, and nobody edits its text.
      expect(dto(s).prs.map((r) => [r.error, r.remotePr])).toEqual([
        [null, lib.id],
        [DECLINED, null],
      ]);
      expect(s.m.forges.lib?.writes.filter((x) => x.method === "PUT")).toEqual([]);
      // The PR grant waits too.
      await click(["app"], grantOf(s));
      expect([rowOf(dto(s), "app").error, openPrs(s, "app"), openPrs(s, "lib")]).toEqual([DECLINED, 0, 0]);
      const list = s.fake.routes[key("GET", PRS("app"))] as NonNullable<(typeof s.fake.routes)[string]>;
      s.fake.routes[key("GET", PRS("app"))] = { status: 403, body: { errors: [{ message: "Forbidden" }] } };
      await click(["app"], grantOf(s));
      expect([rowOf(dto(s), "app").error, openPrs(s, "app")]).toEqual([
        `The app could not read the branch ${BRANCH} of PROJ/app on the server. Open the PR to go on.`,
        0,
      ]);
      s.fake.routes[key("GET", PRS("app"))] = list;
      // The declined PR is open again, so the app takes it.
      app.state = "OPEN";
      expect((await click(["app"])).status).toBe(202);
      expect(rowOf(dto(s), "app")).toMatchObject({ state: "pr_open", remotePr: app.id });
    },
    SLOW,
  );

  test(
    "AC-PRG126: an open PR of the branch into another target gets no second PR beside it, and the way on works",
    async () => {
      const s = await multiTask({ forge: true });
      const { click } = clicks(s, opener(s).op);
      const free = block(s, "app");
      await click(["lib", "app"]);
      free();
      const other = await byHand(s, "app");
      Object.assign(other, { toRef: { ...other.toRef, id: "refs/heads/release", displayId: "release" } });
      const error = `PR #${other.id} of PROJ/app is open from the same branch into release, so the app opened no PR into main. Change its target to main on Bitbucket, or open a PR into main there. Then try again.`;
      for (const grant of [undefined, grantOf(s)]) {
        expect((await click(["app"], grant)).status).toBe(202);
        expect([rowOf(dto(s), "app").error, openPrs(s, "app")]).toEqual([error, 1]);
      }
      // Both PRs are on purpose: the app takes the one into its target, and it does not matter which one is newer.
      const mine = await byHand(s, "app");
      expect((await click(["app"])).status).toBe(202);
      expect([rowOf(dto(s), "app").remotePr, openPrs(s, "app")]).toEqual([mine.id, 2]);
    },
    SLOW,
  );

  test(
    "AC-PRG131: the main PR merged by hand is linked, the task stays open for the refused submodule, and the click works after the user moved its PR",
    async () => {
      const s = await multiTask({ forge: true });
      const { click } = clicks(s, opener(s).op);
      const free = [block(s, "app"), block(s, "lib")];
      await click(["lib", "app"]);
      for (const f of free) f();
      const lib = await byHand(s, "lib");
      Object.assign(lib, { toRef: { ...lib.toRef, id: "refs/heads/release", displayId: "release" } });
      const app = await byHand(s, "app");
      await squash(s.m.app);
      app.state = "MERGED";
      expect((await click(["lib", "app"])).status).toBe(202);
      mergeMain(s.db);
      const error = `PR #${lib.id} of PROJ/lib is open from the same branch into release, so the app opened no PR into main. Change its target to main on Bitbucket, or open a PR into main there. Then try again.`;
      expect([s.t().state, s.part().state]).toEqual(["ready", "merged"]);
      expect(dto(s).prs.map((r) => [r.state, r.remotePr, r.error])).toEqual([
        ["failed", null, error],
        ["merged", app.id, null],
      ]);
      const v = taskView(dto(s), OPTS);
      expect([v.detail, v.primary?.label]).toEqual([error, "Push and open the PR for PROJ/lib…"]);
      Object.assign(lib, { toRef: { ...lib.toRef, id: "refs/heads/main", displayId: "main" } });
      expect((await click(["lib"])).status).toBe(202);
      expect(rowOf(dto(s), "lib")).toMatchObject({ state: "pr_open", remotePr: lib.id });
      endPr(s.db, "lib", "merged");
      expect([syncParts(s.db, []), s.t().state]).toEqual([[s.task], "done"]);
    },
    SLOW,
  );

  for (const how of ["squash", "merge commit", "git cannot compare"])
    test(
      `AC-PRG132: no empty PR after a colleague merged the change and the user updated from main (${how})`,
      async () => {
        const s = await multiTask({ forge: true });
        const { click } = clicks(s, opener(s).op);
        await click(["lib"]);
        const free = block(s, "app");
        await click(["app"]);
        free();
        const app = await byHand(s, "app");
        if (how !== "merge commit") await squash(s.m.app);
        else {
          const c = await g(s.m.app, "commit-tree", `${REF}^{tree}`, "-p", "refs/heads/main", "-p", REF, "-m", "Merge");
          await g(s.m.app, "update-ref", "refs/heads/main", c);
        }
        app.state = "MERGED";
        expect((await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
        await s.loop.idle(s.task);
        const n = creates(s).length;
        if (how !== "git cannot compare") {
          // AC-PRG206: the refusal of an empty PR beside the PR of lib. The part is in review with the PR of lib.
          await click(["app"], how === "squash" ? undefined : grantOf(s));
          expect(rowOf(dto(s), "app")).toMatchObject({ error: null, same: true, state: "pushed" });
          expect([s.part().state, s.t().state, creates(s).length]).toEqual(["pr_open", "ready", n]);
          expect(await click(["app"])).toMatchObject({ status: 409, error: "PROJ/app has no change, so it gets no PR." });
          return;
        }

        // A git without merge-tree --write-tree cannot compare.
        const spawn = Bun.spawn;
        (Bun as { spawn: unknown }).spawn = ((cmd: string[], o: unknown) =>
          (spawn as (a: unknown, b: unknown) => unknown)(
            cmd.includes("merge-tree") ? ["git", "merge-tree", "--no-such-option"] : cmd,
            o,
          )) as unknown;
        try {
          await click(["app"], grantOf(s));
          expect([rowOf(dto(s), "app").error, creates(s).length]).toEqual([
            `The app could not compare ${BRANCH} of PROJ/app with main. Open the PR to go on.`,
            n,
          ]);
          await click(["app"]);
          expect([rowOf(dto(s), "app").state, creates(s).length]).toEqual(["pr_open", n + 1]);
        } finally {
          (Bun as { spawn: unknown }).spawn = spawn;
        }
      },
      SLOW,
    );

  for (const [how, reverts] of [
    ["a fast-forward and two updates", null],
    ["a merge commit and two updates", null],
    ["a fast-forward and a revert", { "src/feature.ts": null, "specs/TU-1/plan.md": null }],
    ["a merge commit and a revert of one file", { "src/feature.ts": null }],
  ] as const)
    test(
      `AC-PRG239: the app knows after an update whether main still has the change (${how})`,
      async () => {
        const s = await multiTask({ forge: true });
        const { click } = clicks(s, opener(s).op);
        await click(["lib"]);
        const free = block(s, "app");
        await click(["app"]);
        free();
        const app = await byHand(s, "app");
        const main = "refs/heads/main";
        const put = async (tree: string, ...parents: string[]) => {
          const c = await g(s.m.app, "commit-tree", `${tree}^{tree}`, ...parents.flatMap((p) => ["-p", p]), "-m", "Main");
          await g(s.m.app, "update-ref", main, c);
        };
        if (how.startsWith("a merge")) await put(REF, main, REF);
        else await g(s.m.app, "update-ref", main, REF);
        app.state = "MERGED";
        const merged = await g(s.m.app, "rev-parse", main);
        if (reverts) {
          // The submodule pointer stays, because an update writes a new pointer commit for an old one.
          await remoteCommit(s.m.app, "main", reverts);
          // The check of the fixture reads the feature that the revert removed.
          writeFileSync(join(s.root, "check.ts"), "");
        } else await remoteCommit(s.m.app, "main", { "src/yy.ts": "export const yy = 1;\n" });
        const update = async () => {
          expect((await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
          await s.loop.idle(s.task);
        };
        await update();
        if (reverts) {
          await click(["app"]);
          const error = `The app cannot find the whole change of ${BRANCH} in main. A later commit can have taken it out again. Revert that commit on Bitbucket and click again, or tell Claude to make the change again. If nothing is missing in main, finish the task.`;
          expect(rowOf(dto(s), "app")).toMatchObject({ state: "failed", error });
          await put(merged, main);
        } else {
          await remoteCommit(s.m.app, "main", { "src/zz.ts": "export const zz = 1;\n" });
          await update();
        }
        const n = creates(s).length;
        await click(["app"]);
        expect(rowOf(dto(s), "app")).toMatchObject({ error: null, same: true, state: "pushed" });
        expect(creates(s).length).toBe(n);
      },
      SLOW,
    );

  test(
    "AC-PRG132: a branch that conflicts with its target has a change, so the click and the grant open its PR",
    async () => {
      const s = await multiTask({ forge: true });
      const { click } = clicks(s, opener(s).op);
      await remoteCommit(s.m.lib, "main", { "lib.c": "int other = 9;\n" });
      await click(["lib"], grantOf(s));
      await expect(g(s.m.lib, "merge-tree", "--write-tree", "refs/heads/main", REF)).rejects.toThrow("(exit 1)");
      expect(rowOf(dto(s), "lib")).toMatchObject({ state: "pr_open", error: null });
    },
    SLOW,
  );

  test(
    "AC-PRG134: a merged PR from the same branch into the upstream repository of a fork is not the PR of the task",
    async () => {
      const s = await multiTask({ forge: true });
      const { click } = clicks(s, opener(s).op);
      await click(["lib"]);
      const free = block(s, "app");
      await click(["app"]);
      free();
      const hand = await byHand(s, "app");
      const prs = s.m.forges.app?.prs as unknown as Map<number, object>;
      prs.delete(hand.id);
      prs.set(7, { ...hand, id: 7, state: "MERGED", toRef: { ...hand.toRef, repository: { slug: "app", project: { key: "UP" } } } });
      expect((await click(["app"])).status).toBe(202);
      expect(rowOf(dto(s), "app")).toMatchObject({ state: "pr_open", error: null });
      expect([rowOf(dto(s), "app").remotePr, openPrs(s, "app")]).toEqual([hand.id + 1, 1]);
    },
    SLOW,
  );

  test(
    "after the main PR merged, a click links the PR that merged exactly the pushed commit of a late submodule, and the next sync ends the task",
    async () => {
      const s = await multiTask({ forge: true, other: "late" });
      const { op } = opener(s);
      const t = dto(s);
      expect((await op.openRows(s.db, s.task, s.part().id, { version: t.version, rows: allRows(t) })).status).toBe(202);
      await op.idle(s.task);
      await s.commitMore({ "other/other.c": "int other = 3;\n" });
      mergeMain(s.db);
      const click = async () => {
        const rows = [{ taskRepo: rowOf(dto(s), "other").taskRepo, reviewers: [] }];
        expect((await op.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows })).status).toBe(202);
        await op.idle(s.task);
      };
      const free = block(s, "other");
      await click();
      free();
      expect(rowOf(dto(s), "other")).toMatchObject({ remotePr: null, pushed: rowOf(dto(s), "other").head });
      const theirs = await byHand(s, "other");
      theirs.state = "MERGED";
      await click();
      expect([rowOf(dto(s), "other").remotePr, openPrs(s, "other"), s.t().state]).toEqual([theirs.id, 0, "ready"]);
      endPr(s.db, "other", "merged");
      expect([syncParts(s.db, []), s.t().state]).toEqual([[], "ready"]);
      endPr(s.db, "lib", "merged");
      expect([syncParts(s.db, []), s.t().state]).toEqual([[s.task], "done"]);
    },
    SLOW,
  );

  // Each push fails before the server takes it. The returned function brings the pushes to the server.
  const holdPush = () => {
    const spawn = Bun.spawn;
    const late: [string[], Record<string, string> | undefined][] = [];
    (Bun as { spawn: unknown }).spawn = ((cmd: string[], o: { env?: Record<string, string> }) => {
      const real = spawn as (a: unknown, b: unknown) => unknown;
      if (cmd[0] !== "git" || !cmd.includes("push")) return real(cmd, o);
      late.push([cmd, o.env]);
      return real(["git", "--git-dir=no-such-folder", "push"], o);
    }) as unknown;
    return () => {
      (Bun as { spawn: unknown }).spawn = spawn;
      for (const [cmd, env] of late) Bun.spawnSync(cmd, { env, timeout: 30_000 });
    };
  };

  test(
    "AC-PRG127: a push that arrives after the app read the branch stays a commit of the app",
    async () => {
      const s = await multiTask({ forge: true });
      const { click, push } = clicks(s, opener(s).op);
      const first = holdPush();
      await click(["lib"]).finally(first);
      expect([rowOf(dto(s), "lib").pushed, await g(s.m.lib, "rev-parse", REF)]).toEqual([null, rowOf(dto(s), "lib").head]);
      await s.commitMore({ "lib/lib.c": "int lib = 3;\n" });
      expect((await click(["lib", "app"])).status).toBe(202);
      expect(dto(s).prs.map((r) => r.state)).toEqual(["pr_open", "pr_open"]);

      await update(s);
      const second = holdPush();
      expect((await push().finally(second)).status).toBe(502);
      expect((await undo(s)).status).toBe(200);
      await s.commitMore({ "src/more.ts": "export const more = 1;\n" });
      expect(await push()).toMatchObject({
        status: 409,
        error: `The app pushed a commit to ${BRANCH} of PROJ/lib that the task does not have now. "Undo the update" can be the cause. Get that commit first.`,
      });
    },
    SLOW,
  );

  test(
    "AC-PRG127: an update after a push that arrived late merges, so the next click goes on",
    async () => {
      const s = await multiTask({ forge: true });
      const { click } = clicks(s, opener(s).op);
      const late = holdPush();
      await click(["lib"]).finally(late);
      // The push of app did not start.
      expect(await update(s)).toEqual(["merge", "rebase"]);
      expect((await click(["lib", "app"])).status).toBe(202);
      expect(dto(s).prs.map((r) => r.state)).toEqual(["pr_open", "pr_open"]);
    },
    SLOW,
  );

  test(
    "AC-PRG133: after a failed push and a picked base, the PR has no commit of the old base, also when the push arrives late",
    async () => {
      const s = await multiTask({ forge: true, appBase: "develop" });
      const { click } = clicks(s, opener(s).op);
      const old = await remoteCommit(s.m.app, "develop", { "src/develop-only.ts": "export const d = 1;\n" });
      const again = async () => {
        expect((await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
        await s.loop.idle(s.task);
        return s
          .steps()
          .filter((x) => x.kind === "update")
          .at(-1)?.detail.update;
      };
      expect((await again())?.result).toBe("green");
      await click(["lib"]);
      const late = holdPush();
      await click(["app"]).finally(late);
      await g(s.m.app, "update-ref", "-d", "refs/heads/develop");
      s.loop.build(s.db, s.task);
      await s.loop.idle(s.task);
      const pick = () => s.loop.base(s.db, s.task, { version: s.t().version, taskRepo: rowOf(dto(s), "app").taskRepo, branch: "main" });
      const text = (then: string) =>
        `The branch ${BRANCH} of PROJ/app is on the server from an earlier push of the app, and it starts from the old base branch. If nobody needs it, delete that branch on the server. Then ${then} again.`;
      expect(await pick()).toMatchObject({ status: 409, error: text("pick the base branch") });
      // AC-PRG233: the reason offers no pick while the server has that branch, and it says how to go on.
      const shown = () => {
        const v = taskView(dto(s), OPTS);
        return [v.primary, ...v.more].map((a) => a?.kind);
      };
      expect(shown()).not.toContain("pick-base");
      const reason = `Needs you: develop no longer exists in PROJ/app. ${text("try")}`;
      expect(s.blocked()?.text).toBe(reason);
      // AC-WAR45: the base check asks for the reason again and knows that branch too.
      await s.loop.checkBases(s.db, s.task);
      expect([s.blocked()?.text, shown().includes("pick-base")]).toEqual([reason, false]);
      const sent = await g(s.m.app, "rev-parse", REF);
      await g(s.m.app, "update-ref", "-d", REF);
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect(shown()).toContain("pick-base");
      expect((await pick()).status).toBe(200);
      await s.loop.idle(s.task);

      await g(s.m.app, "update-ref", REF, sent);
      expect(await again()).toMatchObject({ result: "aborted", reason: text("update").slice(0, -1) });
      expect(s.part().head).toBe(sent);
      await g(s.m.app, "update-ref", "-d", REF);
      expect((await again())?.repos).toMatchObject([{ base: "main", mode: "rebase" }]);
      expect((await click(["app"])).status).toBe(202);
      expect(rowOf(dto(s), "app").state).toBe("pr_open");
      const has = await g(s.m.app, "rev-list", `refs/heads/main..${REF}`);
      expect(has.split("\n")).not.toContain(old);
    },
    SLOW,
  );

  test(
    "AC-PRG127: a commit of the app that the task does not have, on a branch without a PR: the click works after the user deleted the branch",
    async () => {
      const s = await multiTask({ forge: true });
      const { click } = clicks(s, opener(s).op);
      const free = block(s, "lib");
      await click(["lib"]);
      free();
      await update(s);
      const late = holdPush();
      await click(["lib"]).finally(late);
      expect((await undo(s)).status).toBe(200);
      await s.commitMore({ "lib/lib.c": "int lib = 3;\n" });
      expect(await click(["lib"])).toMatchObject({
        status: 409,
        error: `The app pushed a commit to ${BRANCH} of PROJ/lib that the task does not have now. "Undo the update" can be the cause. Get that commit first. If nobody needs it, delete that branch on the server, then try again.`,
      });
      await g(s.m.lib, "update-ref", "-d", REF);
      expect((await click(["lib"])).status).toBe(202);
      expect(rowOf(dto(s), "lib").state).toBe("pr_open");
    },
    SLOW,
  );

  test(
    "AC-PRG127: a push that did not arrive makes no deleted branch: an old PR of the same branch does not stop the next click",
    async () => {
      const s = await multiTask({ forge: true });
      const { click } = clicks(s, opener(s).op);
      await g(s.m.lib, "update-ref", REF, "refs/heads/main");
      (await byHand(s, "lib")).state = "MERGED";
      await g(s.m.lib, "update-ref", "-d", REF);
      const back = failPush(false);
      await click(["lib"]).finally(back);
      expect(rowOf(dto(s), "lib")).toMatchObject({ state: "failed", pushed: null });
      expect((await click(["lib"])).status).toBe(202);
      expect(rowOf(dto(s), "lib").state).toBe("pr_open");
    },
    SLOW,
  );

  test(
    "AC-PRG129: no empty PR after a colleague added a commit and merged the branch, and a merge into another branch stops nothing",
    async () => {
      const s = await multiTask({ forge: true });
      const { click } = clicks(s, opener(s).op);
      const free = [block(s, "app"), block(s, "lib")];
      await click(["lib", "app"]);
      for (const f of free) f();
      await remoteCommit(s.m.app, BRANCH, { "src/review.ts": "export const r = 1;\n" });
      const app = await byHand(s, "app");
      await squash(s.m.app);
      app.state = "MERGED";
      const lib = await byHand(s, "lib");
      Object.assign(lib, { state: "MERGED", toRef: { ...lib.toRef, id: "refs/heads/release", displayId: "release" } });
      expect((await click(["lib", "app"])).status).toBe(202);
      expect(dto(s).prs.map((r) => [r.state, r.error])).toEqual([
        ["pr_open", null],
        [
          "failed",
          `PR #${app.id} of PROJ/app merged this commit already, so a new PR would be empty. If the change is complete, finish the task. If not, add a commit, then try again.`,
        ],
      ]);
      expect([openPrs(s, "app"), openPrs(s, "lib")]).toEqual([0, 1]);
    },
    SLOW,
  );

  test(
    "AC-PRG120: the branch of a merged submodule PR that somebody moved does not stop the push of the parent",
    async () => {
      const s = await multiTask({ forge: true });
      const { click, push } = clicks(s, opener(s).op);
      await click(["lib", "app"]);
      const theirs = await remoteCommit(s.m.lib, BRANCH, { "review.c": "int r;\n" });
      s.db.query("UPDATE task_pr SET state = 'merged'").run();
      await s.commitMore({ "src/more.ts": "export const more = 1;\n" });
      expect((await push()).status).toBe(202);
      expect(s.part().pushed).toBe(s.part().head);
      expect(await remoteHead(s.m.lib.remote, s.m.lib.env)).toBe(theirs);
    },
    SLOW,
  );

  test(
    "AC-PRG118: Start this part again is refused after a push without an answer, and the button of the reason goes on",
    async () => {
      const s = await multiTask({ forge: true });
      const { click } = clicks(s, opener(s).op);
      const back = failPush(true, true);
      await click(["lib"]).finally(back);
      const sent = await remoteHead(s.m.lib.remote, s.m.lib.env);
      const [heads, flow] = [dto(s).prs.map((x) => x.head), s.flow()];
      const restart = () => s.loop.restart(s.db, s.task, s.part().id, { version: s.t().version });
      const error = (go: string) =>
        `The app got no answer to its last push of part 1, so the commits can be on the server. It cannot start again. ${go} "Try again" or "Push and open" to push again.`;
      const offered = () => taskView(dto(s), OPTS).more.map((a) => a.kind);
      expect(await restart()).toMatchObject({ status: 409, error: error("Click") });
      expect(offered()).not.toContain("restart");
      expect([dto(s).prs.map((x) => x.head), s.flow()]).toEqual([heads, flow]);
      expect(taskView(dto(s), OPTS).primary?.label).toBe("Try again for PROJ/lib");
      s.loop.stop(s.db, s.task, { version: s.t().version });
      await s.loop.idle(s.task);
      expect(await restart()).toMatchObject({ status: 409, error: error('Click "Continue", then') });
      expect(offered()).not.toContain("restart");
      expect(taskView(dto(s), OPTS).primary?.label).toBe("Continue");
      expect(s.loop.resume(s.db, s.task, { version: s.t().version }).status).toBe(200);
      await s.loop.idle(s.task);
      expect((await click(["lib"])).status).toBe(202);
      expect(rowOf(dto(s), "lib")).toMatchObject({ state: "pr_open", pushed: sent, head: sent });
      expect(await restart()).toMatchObject({ status: 409, error: "Part 1 is on the server. It cannot start again." });
    },
    SLOW,
  );

  test(
    "AC-PRG121: the branch does not come back when a push without an answer reached the server and a colleague merged and deleted it",
    async () => {
      const s = await multiTask({ forge: true });
      const { click } = clicks(s, opener(s).op);
      await click(["lib"]);
      const back = failPush(true, true);
      await click(["app"]).finally(back);
      expect(rowOf(dto(s), "app").pushed).toBeNull();
      const pr = await byHand(s, "app");
      pr.state = "MERGED";
      await squash(s.m.app);
      await g(s.m.app, "update-ref", "-d", REF);
      const r = await click(["app"]);
      expect(r).toMatchObject({ status: 409 });
      expect("error" in r && r.error).toStartWith(`PR #${pr.id} from the branch ${BRANCH} of PROJ/app is merged, and`);
      expect([await remoteHead(s.m.app.remote, s.m.app.env), openPrs(s, "app")]).toEqual([null, 0]);
    },
    SLOW,
  );

  test(
    "AC-PRG121: a branch that the app did not push stops the click, and the click works after the user deleted that branch",
    async () => {
      const s = await multiTask({ forge: true });
      const { click } = clicks(s, opener(s).op);
      await g(s.m.lib, "update-ref", REF, "refs/heads/main");
      expect(await click(["lib"])).toMatchObject({
        status: 409,
        error: `Needs you: ${BRANCH} of PROJ/lib already exists on the server. Look at its commits there. If nobody needs that branch, delete it on the server, then try again.`,
      });
      await g(s.m.lib, "update-ref", "-d", REF);
      expect((await click(["lib"])).status).toBe(202);
      expect(rowOf(dto(s), "lib").state).toBe("pr_open");
    },
    SLOW,
  );

  test(
    "AC-PRG117: a Stop during the fast-forward check of a push sends nothing",
    async () => {
      const s = await multiTask({ forge: true });
      const { click, push } = clicks(s, opener(s).op);
      await click(["lib", "app"]);
      await s.commitMore({ "src/more.ts": "export const more = 1;\n" });
      const before = await remoteHead(s.m.app.remote, s.m.app.env);
      const spawn = Bun.spawn;
      let stop: number | undefined;
      (Bun as { spawn: unknown }).spawn = ((cmd: string[], o: unknown) => {
        if (cmd.includes("rev-list") && cmd.includes("--count") && s.steps().some((x) => x.kind === "push" && x.state === "running"))
          stop ??= s.loop.stop(s.db, s.task, { version: s.t().version }).status;
        return (spawn as (a: unknown, b: unknown) => unknown)(cmd, o);
      }) as unknown;
      const r = await push().finally(() => {
        (Bun as { spawn: unknown }).spawn = spawn;
      });
      expect(stop).toBe(200);
      expect(r).toMatchObject({ status: 409, error: "You stopped the task. The app did not push PROJ/app." });
      expect(await remoteHead(s.m.app.remote, s.m.app.env)).toBe(before);
    },
    SLOW,
  );

  test(
    "AC-B39: a refused create leaves the other PRs open; the retry of that row creates only its PR, and every PR links the other two",
    async () => {
      const s = await multiTask({ forge: true, other: true });
      const { op } = opener(s);
      const t = dto(s);
      expect(t.prs.map((r) => r.repo)).toEqual(["lib", "other", "app"]);
      const create = key("POST", "/rest/api/1.0/projects/PROJ/repos/other/pull-requests");
      const real = s.fake.routes[create];
      s.fake.routes[create] = { status: 403, body: { errors: [{ message: "Forbidden" }] } };
      expect((await op.openRows(s.db, s.task, s.part().id, { version: t.version, rows: allRows(t) })).status).toBe(202);
      await op.idle(s.task);
      const partial = dto(s);
      expect(partial.prs.map((r) => [r.repo, r.state])).toEqual([
        ["lib", "pr_open"],
        ["other", "failed"],
        ["app", "pr_open"],
      ]);
      expect(rowOf(partial, "other").error).toBe(
        "The token cannot create pull requests in PROJ/other. Give it Repository write in Bitbucket, then try again.",
      );
      // The pushes all ran before the creates.
      expect(s.flow().slice(-6)).toEqual([
        "push:PROJ/lib:ok",
        "push:PROJ/other:ok",
        "push:PROJ/app:ok",
        "pr:PROJ/lib:ok",
        "pr:PROJ/other:failed",
        "pr:PROJ/app:ok",
      ]);

      s.fake.routes[create] = real as NonNullable<typeof real>;
      const other = rowOf(partial, "other");
      const retry = await op.openRows(s.db, s.task, s.part().id, {
        version: partial.version,
        rows: [{ taskRepo: other.taskRepo, reviewers: [] }],
      });
      expect(retry.status).toBe(202);
      await op.idle(s.task);
      // No second push of other, no second create of lib or app.
      expect(s.flow().slice(-1)).toEqual(["pr:PROJ/other:ok"]);
      expect(s.m.forges.lib?.writes.filter((w) => w.method === "POST")).toHaveLength(1);
      expect(s.m.forges.app?.writes.filter((w) => w.method === "POST")).toHaveLength(1);
      expect(s.m.forges.other?.writes.filter((w) => w.method === "POST")).toHaveLength(1);
      const done = dto(s);
      expect(done.prs.map((r) => [r.repo, r.state])).toEqual([
        ["lib", "pr_open"],
        ["other", "pr_open"],
        ["app", "pr_open"],
      ]);
      for (const [repo, others] of [
        ["lib", ["other", "app"]],
        ["other", ["lib", "app"]],
        ["app", ["lib", "other"]],
      ] as const) {
        const d = s.m.forges[repo]?.prs.get(101)?.description ?? "";
        expect([...d.matchAll(/^- \[PROJ\/(\w+) #101\]/gm)].map((x) => x[1])).toEqual([...others]);
      }
    },
    SLOW,
  );

  test(
    "AC-B43: a moved submodule base gives its count and the sentence; a deleted base blocks before any push",
    async () => {
      const s = await multiTask({ forge: true });
      const { op } = opener(s);
      await remoteCommit(s.m.lib, "main", { "lib.h": "int more;\n" });
      await remoteCommit(s.m.lib, "main", { "lib.h": "int more2;\n" });
      expect((await s.loop.checkBases(s.db, s.task)).status).toBe(200);
      const t = dto(s);
      const lib = t.repos.find((r) => r.repo === "lib");
      expect(t.bases.map((b) => [b.taskRepo === lib?.id ? "lib" : "app", b.branch, b.newCommits])).toEqual([
        ["lib", "main", 2],
        ["app", "main", 0],
      ]);
      const v = taskView(t, { runner: "Claude", forge: "Bitbucket", now: Date.now() });
      expect(v.status).toBe("main has 2 new commits since the branch point.");
      expect(v.primary?.label).toBe("Update from main");
      expect(v.more.map((a) => a.label)).toContain("Push and open the PR as is…");

      await git(["--git-dir", s.m.lib.remote, "update-ref", "-d", "refs/heads/main"], { env: s.m.lib.env });
      const r = await op.openRows(s.db, s.task, s.part().id, { version: t.version, rows: allRows(t) });
      expect([r.status, "error" in r ? r.error : ""]).toEqual([409, baseGoneText("main", "PROJ/lib")]);
      // AC-WAR39.
      expect(dto(s).blocked).toMatchObject({
        kind: "preflight",
        text: baseGoneText("main", "PROJ/lib"),
        base: { taskRepo: lib?.id, branch: "main" },
      });
      expect(baseGoneText("main", "PROJ/lib")).toBe("Needs you: main no longer exists in PROJ/lib. Pick another base branch.");
      expect(s.steps().filter((x) => x.kind === "push")).toEqual([]);
      expect(creates(s)).toEqual([]);
    },
    SLOW,
  );

  test(
    "a row outside the changed repositories, a twice-listed row, and an old version give 400 or 409",
    async () => {
      const s = await multiTask({ forge: true });
      const { op } = opener(s);
      const t = dto(s);
      const vendor = t.repos.find((r) => r.path === "vendor")?.id as number;
      const bad = await op.openRows(s.db, s.task, s.part().id, { version: t.version, rows: [{ taskRepo: vendor, reviewers: [] }] });
      expect([bad.status, "error" in bad && bad.error]).toEqual([400, `Repository ${vendor} has no change in this part.`]);
      const main = rowOf(t, "app").taskRepo;
      const twice = await op.openRows(s.db, s.task, s.part().id, {
        version: t.version,
        rows: [
          { taskRepo: main, reviewers: [] },
          { taskRepo: main, reviewers: [] },
        ],
      });
      expect(twice.status).toBe(400);
      expect((await op.openRows(s.db, s.task, s.part().id, { version: t.version + 9, rows: allRows(t) })).status).toBe(409);
    },
    SLOW,
  );
});

describe("a repository that changes for the first time after the main PR opened (add-repo.md, WAR-4)", () => {
  const openAll = async (s: S, op: ReturnType<typeof opener>["op"]) => {
    const t = dto(s);
    expect((await op.openRows(s.db, s.task, s.part().id, { version: t.version, rows: allRows(t) })).status).toBe(202);
    await op.idle(s.task);
  };

  // The remotes of the pushes that git did.
  const pushed = (calls: string[][], s: S) =>
    calls.filter((a) => a.includes("push")).map((a) => Object.keys(s.m.remotes).find((k) => a.includes(s.m.remotes[k] as string)) ?? "?");
  const refusal = (r: object) => ("error" in r ? r.error : null);

  test(
    "the button opens its PR first, and the push of the main repository then moves the pin",
    async () => {
      const s = await multiTask({ forge: true, other: "late" });
      const { op } = opener(s);
      await openAll(s, op);
      const opened = rowOf(dto(s), "app").head;
      expect(taskView(dto(s), OPTS).primary?.kind).toBe("go-pr");

      await s.commitMore({ "other/other.c": "int other = 3;\n" });
      const t = dto(s);
      const other = rowOf(t, "other");
      expect([other.state, other.remotePr, rowOf(t, "app").waits]).toEqual(["changed", null, "PROJ/other"]);
      const v = taskView(t, OPTS);
      expect(v.primary).toEqual({ kind: "open-pr", label: "Push and open the PR for PROJ/other…" });
      expect(v.status).toBe("PROJ/other has commits and no PR yet. Open its PR first. Then push the other new commits.");

      const r = await op.openRows(s.db, s.task, s.part().id, { version: t.version, rows: [{ taskRepo: other.taskRepo, reviewers: [] }] });
      expect(r.status).toBe(202);
      await op.idle(s.task);
      expect(s.flow().slice(-2)).toEqual(["push:PROJ/other:ok", "pr:PROJ/other:ok"]);
      expect(await remoteHead(s.m.remotes.other as string, s.m.app.env)).toBe(other.head);
      // The pin is not on the server before the PR of the submodule.
      expect(await remoteHead(s.m.app.remote, s.m.app.env)).toBe(opened);
      expect(s.m.forges.app?.prs.get(101)?.description).toContain("- [PROJ/other #101]");
      const next = dto(s);
      expect(taskView(next, OPTS).primary?.label).toBe(`Push to ${BRANCH}`);
      expect((await op.pushNow(s.db, s.task, s.part().id, { version: next.version })).status).toBe(202);
      expect(await remoteHead(s.m.app.remote, s.m.app.env)).toBe(rowOf(next, "app").head);
      expect(taskView(dto(s), OPTS).primary?.kind).toBe("go-pr");
    },
    SLOW,
  );

  test(
    "a refused create keeps Try again, and the retry opens the PR",
    async () => {
      const s = await multiTask({ forge: true, other: "late" });
      const { op } = opener(s);
      await openAll(s, op);
      await s.commitMore({ "other/other.c": "int other = 3;\n" });
      const create = key("POST", "/rest/api/1.0/projects/PROJ/repos/other/pull-requests");
      const real = s.fake.routes[create];
      s.fake.routes[create] = { status: 403, body: { errors: [{ message: "Forbidden" }] } };
      const click = async () => {
        const t = dto(s);
        const rows = [{ taskRepo: rowOf(t, "other").taskRepo, reviewers: [] }];
        expect((await op.openRows(s.db, s.task, s.part().id, { version: t.version, rows })).status).toBe(202);
        await op.idle(s.task);
        return taskView(dto(s), OPTS).primary?.label;
      };
      expect(await click()).toBe("Try again for PROJ/other");
      s.fake.routes[create] = real as NonNullable<typeof real>;
      expect(await click()).toBe(`Push to ${BRANCH}`);
    },
    SLOW,
  );

  test(
    "after the main PR merged, an added repository with commits keeps the task in ready until its own PR merges",
    async () => {
      const s = await addedTask({ built: true });
      const { op } = opener(s as unknown as S);
      const now = () => taskDto(s.db, s.t());
      const click = async (repo: string) => {
        const rows = [{ taskRepo: rowOf(now(), repo).taskRepo, reviewers: [] }];
        const r = await op.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows });
        await op.idle(s.task);
        return r.status;
      };
      expect(await click("app")).toBe(202);
      // Bitbucket can delete the merged branch, and somebody can make it again. The app pushes it no more.
      const { remote, base, env } = s.appRepo;
      await git(["--git-dir", remote, "update-ref", `refs/heads/${BRANCH}`, base], { env });
      mergeMain(s.db);
      expect([s.part().state, s.t().state]).toEqual(["merged", "ready"]);
      const lib = rowOf(now(), "lib");
      expect(await remoteHead(s.lib.remote, s.lib.env)).toBeNull();
      const v = taskView(now(), OPTS);
      expect([v.status, v.primary, v.needsYou]).toEqual([
        "The main PR merged. PROJ/lib has commits and no PR yet.",
        { kind: "open-pr", label: "Push and open the PR for PROJ/lib…" },
        true,
      ]);
      expect(closeConfirm(now(), "finished", { ...OPTS, live: false })?.text).toContain(
        `The work on ${BRANCH} in PROJ/lib is not on the server.`,
      );

      const create = key("POST", "/rest/api/1.0/projects/PROJ/repos/lib/pull-requests");
      const real = s.fake.routes[create];
      s.fake.routes[create] = { status: 403, body: { errors: [{ message: "Forbidden" }] } };
      expect(await click("lib")).toBe(202);
      expect(s.t().state).toBe("ready");
      const failed = taskView(now(), OPTS);
      expect(failed.primary?.kind).toBe("open-pr");
      expect(failed.detail).toBe(rowOf(now(), "lib").error);
      s.fake.routes[create] = real as NonNullable<typeof real>;
      const flow = s.flow().length;
      expect(await click("lib")).toBe(202);
      expect(s.flow().slice(flow)).toEqual(["pr:PROJ/lib:ok"]);
      expect(await remoteHead(s.lib.remote, s.lib.env)).toBe(lib.head);
      expect([rowOf(now(), "lib").state, s.t().state]).toEqual(["pr_open", "ready"]);
      expect(await remoteHead(remote, env)).toBe(base);
      endPr(s.db, "lib", "merged");
      expect(syncParts(s.db, [])).toEqual([s.task]);
      expect([s.t().state, s.t().closed_from]).toEqual(["done", null]);
      expect(taskView(now(), OPTS).status).toBe("Done. All PRs merged.");
    },
    SLOW,
  );

  test(
    "after the main PR merged, a late submodule opens its PR, and the merged main branch gets no push from any route",
    async () => {
      const s = await multiTask({ forge: true, other: "late" });
      const { op } = opener(s);
      await openAll(s, op);
      const app = await remoteHead(s.m.app.remote, s.m.app.env);
      await s.commitMore({ "other/other.c": "int other = 3;\n" });
      mergeMain(s.db);
      expect([s.part().state, s.t().state]).toEqual(["merged", "ready"]);
      const t = dto(s);
      expect(rowOf(t, "app").head).not.toBe(app);
      expect(taskView(t, OPTS).primary).toEqual({ kind: "open-pr", label: "Push and open the PR for PROJ/other…" });
      const [part, version] = [s.part().id, t.version];
      const open = (...repos: string[]) =>
        op.openRows(s.db, s.task, part, {
          version: s.t().version,
          rows: repos.map((r) => ({ taskRepo: rowOf(t, r).taskRepo, reviewers: [] })),
        });
      const spy = spyGit();
      try {
        // A request can name the main repository, or skip the button.
        for (const r of [await open("app"), await open("other", "app")])
          expect([r.status, refusal(r)]).toEqual([409, "This part is not ready for its PR."]);
        for (const r of [await op.pushNow(s.db, s.task, part, { version }), await open("lib")])
          expect([r.status, refusal(r)]).toEqual([409, `${BRANCH} has no new commits.`]);
        for (const push of [undefined, true as const]) expect((await op.move(s.db, s.task, part, { version, push })).status).toBe(409);
        expect((await op.open(s.db, s.task, part, { version, reviewers: [] })).status).toBe(200);
        expect(pushed(spy.calls, s)).toEqual([]);

        expect((await open("other")).status).toBe(202);
        await op.idle(s.task);
        expect(pushed(spy.calls, s)).toEqual(["other"]);
        expect(rowOf(dto(s), "other")).toMatchObject({ state: "pr_open", remotePr: 101, head: rowOf(t, "other").head });
        // Each PR opened, so no route has a push.
        const again = { version: s.t().version };
        for (const r of [await op.pushNow(s.db, s.task, part, again), await open("other")]) expect(r.status).toBe(409);

        // The submodule merges after the main PR. A request to move its pin makes no commit and no push.
        endPr(s.db, "lib", "merged");
        const flow = s.flow();
        const r = await op.pointer(s.db, s.task, rowOf(dto(s), "lib").id as number, { version: s.t().version, newest: true });
        await op.idle(s.task);
        expect([r.status, refusal(r)]).toEqual([409, "The PR of PROJ/app is merged, so its branch takes no new commit."]);
        expect([s.flow(), pushed(spy.calls, s)]).toEqual([flow, ["other"]]);
      } finally {
        spy.restore();
      }
      expect(await remoteHead(s.m.app.remote, s.m.app.env)).toBe(app);
      expect([syncParts(s.db, []), s.t().state]).toEqual([[], "ready"]);
      endPr(s.db, "other", "merged");
      expect([syncParts(s.db, []), s.t().state]).toEqual([[s.task], "done"]);
      expect(taskView(dto(s), OPTS).status).toBe(
        "Done. All PRs merged. The app did not move the pins of lib and other in PROJ/app. Move them in a new PR when PROJ/app needs these changes.",
      );
    },
    SLOW,
  );

  test(
    "after the main PR merged, the new commits of an open submodule PR go out alone, and its decline ends the task",
    async () => {
      const s = await multiTask({ forge: true });
      const { op } = opener(s);
      await openAll(s, op);
      const app = await remoteHead(s.m.app.remote, s.m.app.env);
      await s.commitMore({ "lib/lib.c": "int lib = 3;\n" });
      mergeMain(s.db);
      const t = dto(s);
      const v = taskView(t, OPTS);
      expect([v.primary?.kind, v.needsYou]).toEqual(["push", true]);
      const push = () => op.pushNow(s.db, s.task, s.part().id, { version: s.t().version });

      // The branch rules of a push hold: no overwrite of the commit of somebody else.
      const theirs = (
        await git(["--git-dir", s.m.lib.remote, "commit-tree", `${BRANCH}^{tree}`, "-p", BRANCH, "-m", "x"], { env: s.m.lib.env })
      ).trim();
      const old = await remoteHead(s.m.lib.remote, s.m.lib.env);
      const put = (to: string) => git(["--git-dir", s.m.lib.remote, "update-ref", `refs/heads/${BRANCH}`, to], { env: s.m.lib.env });
      await put(theirs);
      const refused = await push();
      expect(refused.status).toBe(409);
      // AC-PRG181.
      expect(refusal(refused)).toContain("PROJ/lib. The main PR merged, so the app cannot merge these commits. Open the folder ");
      expect(await remoteHead(s.m.lib.remote, s.m.lib.env)).toBe(theirs);
      await put(old as string);

      const spy = spyGit();
      try {
        expect((await push()).status).toBe(202);
        expect(pushed(spy.calls, s)).toEqual(["lib"]);
        expect((await push()).status).toBe(409);
        expect(pushed(spy.calls, s)).toEqual(["lib"]);
      } finally {
        spy.restore();
      }
      expect(await remoteHead(s.m.lib.remote, s.m.lib.env)).toBe(rowOf(t, "lib").head);
      expect(await remoteHead(s.m.app.remote, s.m.app.env)).toBe(app);
      expect(taskView(dto(s), OPTS).needsYou).toBe(false);
      expect([syncParts(s.db, []), s.t().state]).toEqual([[], "ready"]);
      endPr(s.db, "lib", "declined");
      expect([syncParts(s.db, []), s.t().state]).toEqual([[s.task], "done"]);
      expect(taskView(dto(s), OPTS).status).toBe("Done. The main PR merged. The PROJ/lib PR was declined.");
      // The task is done, so an open again changes nothing.
      endPr(s.db, "lib", "pr_open");
      expect([syncParts(s.db, []), s.t().state]).toEqual([[], "done"]);
    },
    SLOW,
  );

  test(
    "the main PR merges while the app prepares the push: the other repository goes out, and the main branch does not",
    async () => {
      const s = await multiTask({ forge: true });
      const { op } = opener(s);
      await openAll(s, op);
      const app = await remoteHead(s.m.app.remote, s.m.app.env);
      await s.commitMore({ "lib/lib.c": "int lib = 3;\n" });
      // The sync stored the merge, and the part follows after this push.
      s.db.query("UPDATE pull_request SET state = 'MERGED' WHERE id = (SELECT pr FROM task_part)").run();
      expect(s.part().state).toBe("pr_open");
      const r = await op.pushNow(s.db, s.task, s.part().id, { version: s.t().version });
      expect([r.status, refusal(r)]).toEqual([409, "The PR of PROJ/app is merged, so its branch takes no new commit."]);
      expect(await remoteHead(s.m.lib.remote, s.m.lib.env)).toBe(rowOf(dto(s), "lib").head);
      expect(await remoteHead(s.m.app.remote, s.m.app.env)).toBe(app);
    },
    SLOW,
  );

  test(
    "after the main PR merged, another base branch of a late submodule gives the way on, and nothing goes out",
    async () => {
      const s = await multiTask({ forge: true, other: "late" });
      const { op } = opener(s);
      await openAll(s, op);
      await s.commitMore({ "other/other.c": "int other = 3;\n" });
      mergeMain(s.db);
      const t = dto(s);
      // A changed base of a repository whose PR is open already stops no other one.
      const change = (repo: string) =>
        s.db
          .query(
            "INSERT INTO task_base_change (part, task_repo) SELECT p.id, r.id FROM task_part p JOIN task_repo r ON r.task = p.task WHERE r.repo = $repo",
          )
          .run({ repo });
      change("lib");
      change("other");
      const rows = [{ taskRepo: rowOf(t, "other").taskRepo, reviewers: [] }];
      const click = () => op.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows });
      const r = await click();
      const [start] =
        s.db.query("SELECT substr(base_commit, 1, 12) FROM task_pr WHERE task_repo = $id").values({ id: rows[0]?.taskRepo as number })[0] ??
        [];
      expect([r.status, refusal(r)]).toEqual([
        409,
        `The base branch of PROJ/other is now main. The app cannot update ${BRANCH}, because the main PR merged. Run git rebase --onto main ${start} in the folder of PROJ/other. Then push the branch, and open its PR in Bitbucket. Then finish the task.`,
      ]);
      expect(await remoteHead(s.m.remotes.other as string, s.m.app.env)).toBeNull();
      s.db.query("DELETE FROM task_base_change WHERE task_repo = (SELECT id FROM task_repo WHERE repo = 'other')").run();
      expect((await click()).status).toBe(202);
      await op.idle(s.task);
      expect(rowOf(dto(s), "other").state).toBe("pr_open");
    },
    SLOW,
  );

  test(
    "AC-PRG165: Push after a picked base branch of a repository without a push sends nothing, and says to update first",
    async () => {
      const s = await multiTask({ forge: true, other: "late" });
      const { op } = opener(s);
      await openAll(s, op);
      await s.commitMore({ "other/other.c": "int other = 3;\n", "lib/lib.c": "int lib = 3;\n" });
      const heads = async () => [
        await remoteHead(s.m.app.remote, s.m.app.env),
        await remoteHead(s.m.lib.remote, s.m.lib.env),
        await remoteHead(s.m.remotes.other as string, s.m.app.env),
      ];
      const before = await heads();
      s.db
        .query(
          "INSERT INTO task_base_change (part, task_repo) SELECT p.id, r.id FROM task_part p JOIN task_repo r ON r.task = p.task WHERE r.repo = 'other'",
        )
        .run();
      const steps = () => (s.db.query("SELECT count(*) AS n FROM task_step WHERE kind = 'push'").get() as { n: number }).n;
      const n = steps();
      const click = () => op.pushNow(s.db, s.task, s.part().id, { version: s.t().version });
      const r = await click();
      expect([r.status, refusal(r)]).toEqual([409, "The base branch is now main. Update from it first, so the PR has only your commits."]);
      expect([await heads(), steps()]).toEqual([before, n]);
      // The update clears the mark.
      s.db.query("DELETE FROM task_base_change").run();
      expect((await click()).status).toBe(202);
      expect(await heads()).toEqual(["app", "lib", "other"].map((name) => rowOf(dto(s), name).head));
    },
    SLOW,
  );

  test(
    "a parent without its PR: the new commits of its submodule with an open PR go first",
    async () => {
      const s = await multiTask({ forge: true });
      const { op } = opener(s);
      const create = key("POST", "/rest/api/1.0/projects/PROJ/repos/app/pull-requests");
      const real = s.fake.routes[create];
      s.fake.routes[create] = { status: 403, body: { errors: [{ message: "Forbidden" }] } };
      await openAll(s, op);
      await s.commitMore({ "lib/lib.c": "int lib = 3;\n" });
      s.fake.routes[create] = real as NonNullable<typeof real>;
      const t = dto(s);
      expect(rowOf(t, "app").waits).toBe("PROJ/lib");
      expect(taskView(t, OPTS).status).toEndWith("“Try again” also pushes the new commits of PROJ/lib.");
      const rows = [{ taskRepo: rowOf(t, "app").taskRepo, reviewers: [] }];
      expect((await op.openRows(s.db, s.task, s.part().id, { version: t.version, rows })).status).toBe(202);
      await op.idle(s.task);
      expect(s.flow().slice(-3)).toEqual(["push:PROJ/lib:ok", "push:PROJ/app:ok", "pr:PROJ/app:ok"]);
    },
    SLOW,
  );
});

describe("a part without a change in the main repository (no-main-pr.md)", () => {
  const start = async () => {
    const s = await addedTask({ built: "lib" });
    const { op } = opener(s as unknown as S);
    const now = () => taskDto(s.db, s.t());
    const click = async (...repos: string[]) => {
      const rows = repos.map((r) => ({ taskRepo: rowOf(now(), r).taskRepo, reviewers: [] as string[] }));
      const r = await op.openRows(s.db, s.task, s.part().id, { version: s.t().version, rows });
      await op.idle(s.task);
      return r;
    };
    const heads = async () => [await remoteHead(s.lib.remote, s.lib.env), await remoteHead(s.appRepo.remote, s.appRepo.env)];
    const states = () => [s.part().state, s.t().state];
    const waits = () => rowDto(s.db, s.t(), null).progress.waits.map((w) => w.kind);
    // A sync cycle of the routes: the base check that it asks for, and the next cycle.
    const cycle = async () => {
      syncParts(s.db, []);
      if (endsDue(s.db).length || roundsDue(s.db).length) await s.loop.checkBases(s.db, s.task);
      syncParts(s.db, []);
    };
    return { s, op, now, click, heads, states, waits, cycle };
  };
  const LATE = { "src/late.ts": "export const late = 1;\n" };
  // app has a change that its target has too, so the click marks it. The PR of lib is open.
  const marked = async () => {
    const x = await start();
    await x.s.commitMore({ app: LATE });
    await remoteCommit(x.s.appRepo, "main", LATE);
    await x.click("lib", "app");
    expect(rowOf(x.now(), "app")).toMatchObject({ same: true, landed: true, error: null });
    return x;
  };
  const markOf = (s: { db: S["db"] }) =>
    s.db
      .query(
        "SELECT detail_json ->> '$.landed.onto' AS onto, detail_json ->> '$.landed.end' AS end FROM task_step WHERE detail_json ->> '$.landed.to' = 'main' ORDER BY id DESC LIMIT 1",
      )
      .get();
  const NONE = { status: 409, error: "PROJ/app has no change, so it gets no PR." };

  test(
    "AC-PRG206 to AC-PRG208: the PR of lib opens the part, a push and an update leave the main branch alone, and its merge ends the task",
    async () => {
      const { s, op, now, click, heads, states, cycle } = await start();
      expect(await click("app")).toMatchObject(NONE);
      expect(await op.open(s.db, s.task, s.part().id, { version: s.t().version, reviewers: [] })).toMatchObject(NONE);
      // An update before the first push: the unchanged branch is at the new base commit.
      await remoteCommit(s.appRepo, "main", { "src/zz.ts": "export const zz = 1;\n" });
      const update = async () => {
        expect((await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
        await s.loop.idle(s.task);
      };
      await update();
      expect([rowOf(now(), "app").same, s.part().head === s.appRepo.base]).toEqual([true, false]);
      expect([await heads(), states()]).toEqual([
        [null, null],
        ["self_reviewed", "implementing"],
      ]);

      expect((await click("lib", "app")).status).toBe(202);
      expect([await heads(), states()]).toEqual([
        [rowOf(now(), "lib").head, null],
        ["pr_open", "ready"],
      ]);
      expect([s.forges.lib.prs.size, s.forges.app.prs.size]).toEqual([1, 0]);
      expect(s.forges.lib.prs.get(101)?.description).not.toContain("Related PRs:");
      expect(now().parts[0]).toMatchObject({ state: "pr_open", remotePr: null, prState: null });

      const push = () => op.pushNow(s.db, s.task, s.part().id, { version: s.t().version });
      expect((await push()).status).toBe(409);
      await s.commitMore({ lib: { "lib.c": "int lib = 3;\n" } });
      expect((await push()).status).toBe(202);
      await remoteCommit(s.appRepo, "main", { "src/zz.ts": "export const zz = 2;\n" });
      await update();
      expect(rowOf(now(), "app").same).toBe(true);
      expect([await heads(), states()]).toEqual([
        [rowOf(now(), "lib").head, null],
        ["pr_open", "ready"],
      ]);
      endPr(s.db, "lib", "merged");
      await cycle();
      expect(states()).toEqual(["merged", "done"]);
      expect(s.steps().some((x) => x.item === "PROJ/app" && ["push", "pr"].includes(x.kind))).toBe(false);
    },
    SLOW,
  );

  test(
    "AC-PRG210: a later commit in the main repository gets its own PR, and the part follows that PR",
    async () => {
      const { s, now, click, heads, states } = await start();
      await click("lib");
      await s.commitMore({ app: { "src/late.ts": "export const late = 1;\n" } });
      endPr(s.db, "lib", "merged");
      expect([syncParts(s.db, []), states()]).toEqual([[], ["pr_open", "ready"]]);
      expect(rowOf(now(), "app").same).toBeUndefined();
      expect((await click("app")).status).toBe(202);
      expect(await heads()).toEqual([rowOf(now(), "lib").pushed, s.part().head]);
      expect([rowOf(now(), "app").remotePr, states()]).toEqual([101, ["pr_open", "ready"]]);
      mergeMain(s.db);
      expect(states()).toEqual(["merged", "done"]);
    },
    SLOW,
  );

  test(
    "AC-PRG206: main has the change of the main repository already, so the click opens no PR there and the part moves; a commit is a change again",
    async () => {
      const { s, now, click, states } = await start();
      await s.commitMore({ app: { "src/late.ts": "export const late = 1;\n" } });
      await remoteCommit(s.appRepo, "main", { "src/late.ts": "export const late = 1;\n" });
      expect((await click("lib", "app")).status).toBe(202);
      expect([s.forges.lib.prs.size, s.forges.app.prs.size, states()]).toEqual([1, 0, ["pr_open", "ready"]]);
      expect(rowOf(now(), "app")).toMatchObject({ state: "pushed", same: true, error: null });
      await s.commitMore({ app: { "src/late.ts": "export const late = 2;\n" } });
      expect(rowOf(now(), "app").same).toBeUndefined();
      endPr(s.db, "lib", "merged");
      expect([syncParts(s.db, []), states()]).toEqual([[], ["pr_open", "ready"]]);
    },
    SLOW,
  );

  test(
    "AC-PRG213: the target moves after the mark, and it still has the change: the base check renews the mark and ends the part, also after an app stop",
    async () => {
      const { s, states } = await marked();
      const first = markOf(s);
      const moved = await remoteCommit(s.appRepo, "main", { "src/zz.ts": "export const zz = 1;\n" });
      endPr(s.db, "lib", "merged");
      // The routes of one app run. Their sync listener starts the base check.
      const run = () => {
        let cycle = async (_: number[]) => {};
        const sync = {
          syncNow: async () => {},
          onTaskPrs: (f: typeof cycle) => {
            cycle = f;
          },
        };
        createApp({ port: 7317, token: "session", live: s.live, settings: s.settings, review: s.jobs, sync } as unknown as Parameters<
          typeof createApp
        >[0]);
        return () => cycle([]);
      };
      // The app stops at the write that ends the part.
      s.db.run(
        "CREATE TRIGGER app_stop BEFORE UPDATE OF state ON task_part WHEN NEW.state = 'merged' BEGIN SELECT RAISE(ABORT, 'stop'); END",
      );
      await run()();
      await until(() => (markOf(s) as { onto: string }).onto === moved);
      expect([first, states()]).toEqual([{ onto: expect.not.stringContaining(moved), end: null }, ["pr_open", "ready"]]);
      s.db.run("DROP TRIGGER app_stop");
      const cycle = run();
      await cycle();
      // The task ends after a last check of the folders, so a little after the part (AC-PRG334).
      await until(() => states()[1] === "done");
      expect(states()).toEqual(["merged", "done"]);
    },
    SLOW,
  );

  test(
    "AC-PRG213: a revert in the target ends the mark, so the part stays open and the main repository gets its PR",
    async () => {
      const { s, now, click, states, waits, cycle } = await marked();
      const head = await remoteCommit(s.appRepo, "main", { "src/late.ts": null });
      endPr(s.db, "lib", "merged");
      await cycle();
      expect([states(), waits(), markOf(s)]).toEqual([
        ["pr_open", "ready"],
        ["late-pr"],
        { onto: expect.not.stringContaining(head), end: "over" },
      ]);
      expect(rowOf(now(), "app")).toMatchObject({ state: "pushed", error: null });
      expect((await click("app")).status).toBe(202);
      expect(rowOf(now(), "app").remotePr).toBe(101);
      mergeMain(s.db);
      expect(states()).toEqual(["merged", "done"]);
    },
    SLOW,
  );

  test(
    "AC-PRG213: without an answer of the server, the part stays open with its reason, and the next check ends it",
    async () => {
      const { s, now, states, cycle } = await marked();
      endPr(s.db, "lib", "merged");
      renameSync(s.appRepo.remote, `${s.appRepo.remote}-away`);
      await cycle();
      expect([states(), now().parts[0]?.hold]).toEqual([
        ["pr_open", "ready"],
        {
          kind: "unread",
          text: "The app could not read main of PROJ/app. It tries again after each sync. If you have no access any more, finish the task.",
        },
      ]);
      renameSync(`${s.appRepo.remote}-away`, s.appRepo.remote);
      await cycle();
      expect(states()).toEqual(["merged", "done"]);
    },
    SLOW,
  );

  test(
    "AC-PRG214: a change that no commit holds keeps the part open, and the part ends when the folder is clean",
    async () => {
      const { s, now, click, states, waits, cycle } = await start();
      await click("lib");
      const { repo } = await s.wt();
      const file = join(repo, "src", "late.ts");
      writeFileSync(file, LATE["src/late.ts"]);
      endPr(s.db, "lib", "merged");
      await cycle();
      expect([states(), waits(), now().parts[0]?.hold?.kind]).toEqual([["pr_open", "ready"], ["uncommitted"], "uncommitted"]);
      expect(now().parts[0]?.hold?.text).toStartWith(
        `PROJ/app has changes in the folder ${repo} that no commit holds. Undo them, or commit them and`,
      );
      rmSync(file);
      await cycle();
      expect([states(), now().parts[0]?.hold]).toEqual([["merged", "done"], undefined]);
    },
    SLOW,
  );

  test(
    "AC-PRG243: a declined part whose PR merged later names no click that the server refuses",
    async () => {
      const { s, now, click, states, waits, cycle } = await start();
      await click("lib");
      endPr(s.db, "lib", "declined");
      await cycle();
      expect(states()).toEqual(["declined", "ready"]);
      const { repo } = await s.wt();
      const file = join(repo, "src", "late.ts");
      writeFileSync(file, LATE["src/late.ts"]);
      endPr(s.db, "lib", "merged");
      await cycle();
      expect([states(), waits(), now().parts[0]?.hold?.text]).toEqual([
        ["declined", "ready"],
        ["uncommitted"],
        `PROJ/app has changes in the folder ${repo} that no commit holds. Undo them, or finish the task.`,
      ]);
      rmSync(file);
      await cycle();
      expect(states()).toEqual(["merged", "done"]);
    },
    SLOW,
  );

  test(
    "AC-PRG234: the page offers the click that the sentence names, and it takes the commit by hand",
    async () => {
      const { s, now, click, states, waits, cycle } = await start();
      // The build ran the checks of the part.
      endStep(s.db, insertStep(s.db, { task: s.task, part: s.part().id, kind: "check", item: "checks", state: "running" }), "ok", {});
      await click("lib");
      const wt = await s.wt();
      writeFileSync(join(wt.repo, "src", "late.ts"), LATE["src/late.ts"]);
      endPr(s.db, "lib", "merged");
      await cycle();
      const { view } = shownView(now(), null, { ...OPTS, tracker: "Jira" });
      expect(view.status).toEndWith('click "Run the checks again" in More.');
      expect(view.status).toBe(now().parts[0]?.hold?.text as string);
      expect(view.more.map((a) => a.kind)).toContain("rerun");
      const hand = (...a: string[]) => git(["-C", wt.repo, "-c", "user.name=U", "-c", "user.email=u@example.com", ...a], { env: wt.env });
      await hand("add", "src/late.ts");
      await hand("commit", "-q", "-m", "By hand");
      // AC-PRG237: a sync before the click finds the commit, and the sentence names the same click.
      await cycle();
      expect([states(), waits(), now().parts[0]?.hold?.text]).toEqual([
        ["pr_open", "ready"],
        ["uncommitted"],
        `PROJ/app has commits in the folder ${wt.repo} that the task does not have. Click "Run the checks again".`,
      ]);
      // AC-PRG317: the main button is the click of the sentence, and the hold ends with its run, before the next sync.
      const go = shownView(now(), null, { ...OPTS, tracker: "Jira" }).view;
      expect(go.primary).toEqual({ kind: "rerun", label: "Run the checks again", part: s.part().id });
      expect(go.more.map((a) => a.kind)).not.toContain("rerun");
      expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "checks", part: s.part().id }).status).toBe(202);
      await s.loop.idle(s.task);
      expect([waits(), now().parts[0]?.hold]).toEqual([["late-pr"], undefined]);
      await cycle();
      expect([s.blocked(), waits(), now().parts[0]?.hold]).toEqual([null, ["late-pr"], undefined]);
    },
    SLOW,
  );

  test(
    "AC-PRG237, AC-PRG247: a commit by hand in a repository whose PR merged keeps the part open, also after the app recorded it, and the reset ends it",
    async () => {
      const { s, now, click, states, waits, cycle } = await start();
      endStep(s.db, insertStep(s.db, { task: s.task, part: s.part().id, kind: "check", item: "checks", state: "running" }), "ok", {});
      await click("lib");
      const head = rowOf(now(), "lib").head as string;
      const wt = (await s.trees()).find((x) => x.row.id === s.libRow)?.wt as Worktree;
      const hand = (...a: string[]) => git(["-C", wt.repo, "-c", "user.name=U", "-c", "user.email=u@example.com", ...a], { env: wt.env });
      const checks = async () => {
        expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "checks", part: s.part().id }).status).toBe(202);
        await s.loop.idle(s.task);
      };
      writeFileSync(join(wt.repo, "lib.c"), "int lib = 9;\n");
      await hand("commit", "-qam", "By hand");
      endPr(s.db, "lib", "merged");
      await cycle();
      const text = `PROJ/lib has commits in the folder ${wt.repo} that the task does not have. Click "Run the checks again".`;
      expect([states(), waits(), now().parts[0]?.hold]).toEqual([
        ["pr_open", "ready"],
        ["uncommitted"],
        { kind: "uncommitted", text, record: true },
      ]);
      await checks();
      expect(rowOf(now(), "lib").head).not.toBe(head);
      await cycle();
      // library-again.md section 3: the recorded commit starts a round. main does not have the merged commit yet, so the update comes first.
      expect(rowOf(now(), "lib")).toMatchObject({ state: "changed", branch: `${BRANCH}-2`, remotePr: null });
      expect([states(), waits(), now().parts[0]?.hold]).toEqual([["pr_open", "ready"], ["base"], undefined]);
      await hand("reset", "-q", "--keep", head);
      await checks();
      await cycle();
      expect([states(), rowOf(now(), "lib").head]).toEqual([["merged", "done"], head]);
    },
    SLOW,
  );

  for (const keep of [true, false])
    test(
      `AC-PRG244, AC-PRG245: commits on a detached HEAD hold the end, and each sentence ${keep ? "brings them to the branch" : "goes on without them"}`,
      async () => {
        const { s, now, click, states, waits, cycle } = await start();
        endStep(s.db, insertStep(s.db, { task: s.task, part: s.part().id, kind: "check", item: "checks", state: "running" }), "ok", {});
        await click("lib");
        const { repo, env } = await s.wt();
        const at = `git -C "${repo}"`;
        const hand = async (...a: string[]) =>
          (await git(["-C", repo, "-c", "user.name=U", "-c", "user.email=u@example.com", ...a], { env })).trim();
        const commit = async (file: string) => {
          await hand("checkout", "-q", "--detach");
          writeFileSync(join(repo, "src", file), "export const late = 1;\n");
          await hand("add", "-A", `src/${file}`);
          await hand("commit", "-q", "-m", "By hand");
          return hand("rev-parse", "HEAD");
        };
        const checks = async () => {
          expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "checks", part: s.part().id }).status).toBe(202);
          await s.loop.idle(s.task);
        };
        const page = () => shownView(now(), null, { ...OPTS, tracker: "Jira" }).view;
        const text = () => now().parts[0]?.hold?.text;
        // The part does not end: the click puts the folder back on its branch, and the page names the copy.
        const one = await commit("one.ts");
        await checks();
        const ref = `refs/rl/task/${s.task}/backup/off-1-${one.slice(0, 12)}`;
        expect(page().detail).toContain(`The commits that it had are at ${ref}. To get them, run ${at} merge ${ref}.`);
        endPr(s.db, "lib", "merged");
        await cycle();
        const go = 'then click "Run the checks again" in More';
        expect([states(), waits(), text()]).toEqual([
          ["pr_open", "ready"],
          ["uncommitted"],
          `The folder of PROJ/app was not on its branch, and its commits are at ${ref} now. To keep them, run ${at} merge ${ref}, ${go}. To go on without them, run ${at} update-ref -d ${ref}.`,
        ]);
        await hand(...(keep ? ["merge", "-q", ref] : ["update-ref", "-d", ref]));
        if (keep) {
          await cycle();
          expect(text()).toBe(`PROJ/app has commits in the folder ${repo} that the task does not have. Click "Run the checks again".`);
        }
        // Another commit before the next check: the hold names it before any click.
        const two = await commit("two.ts");
        await cycle();
        expect([states(), text()]).toEqual([
          ["pr_open", "ready"],
          `The folder of PROJ/app is not on the branch ${BRANCH}. It has commits that ${BRANCH} does not have. To keep them, run ${at} switch ${BRANCH}, then ${at} merge ${two.slice(0, 12)}, ${go}. To go on without them, run only ${at} switch ${BRANCH}.`,
        ]);
        await hand("switch", "-q", BRANCH);
        if (keep) {
          await hand("merge", "-q", two.slice(0, 12));
          await checks();
        }
        await cycle();
        expect([states(), waits(), text()]).toEqual(
          keep ? [["pr_open", "ready"], ["late-pr"], undefined] : [["merged", "done"], [], undefined],
        );
        if (keep) expect(s.part().head).toBe(two);
      },
      SLOW,
    );

  test(
    "AC-PRG244: a paused rebase holds the end, and the user follows the sentence to the end of the task",
    async () => {
      const { s, now, click, states, waits, cycle } = await start();
      endStep(s.db, insertStep(s.db, { task: s.task, part: s.part().id, kind: "check", item: "checks", state: "running" }), "ok", {});
      await click("lib");
      const { repo, env } = await s.wt();
      const hand = async (...a: string[]) =>
        (await git(["-C", repo, "-c", "user.name=U", "-c", "user.email=u@example.com", ...a], { env })).trim();
      for (const [file, text] of [
        ["one.ts", "1"],
        ["two.ts", "mine"],
      ] as const) {
        writeFileSync(join(repo, "src", file), `${text}\n`);
        await hand("add", `src/${file}`);
        await hand("commit", "-q", "-m", "By hand");
      }
      const tip = await hand("rev-parse", "HEAD");
      await remoteCommit(s.appRepo, "main", { "src/two.ts": "theirs\n" });
      await hand("fetch", "-q", s.appRepo.remote, "refs/heads/main");
      await expect(hand("rebase", "FETCH_HEAD")).rejects.toThrow();
      endPr(s.db, "lib", "merged");
      await cycle();
      expect([states(), waits(), now().parts[0]?.hold?.text]).toEqual([
        ["pr_open", "ready"],
        ["uncommitted"],
        `The folder of PROJ/app is not on the branch ${BRANCH}. A rebase is paused there. Run git -C "${repo}" rebase --abort, then click "Run the checks again" in More.`,
      ]);
      await hand("rebase", "--abort");
      expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "checks", part: s.part().id }).status).toBe(202);
      await s.loop.idle(s.task);
      await cycle();
      expect([s.blocked(), waits(), now().parts[0]?.hold, s.part().head]).toEqual([null, ["late-pr"], undefined, tip]);
      // The commits by hand need a PR of the main repository, and its merge ends the task.
      expect((await click("app")).status).toBe(202);
      s.db.query("UPDATE pull_request SET state = 'MERGED' WHERE id = (SELECT pr FROM task_part)").run();
      syncParts(s.db, [(s.db.query("SELECT pr FROM task_part").get() as { pr: number }).pr]);
      await cycle();
      expect(states()).toEqual(["merged", "done"]);
    },
    SLOW,
  );

  test(
    "AC-PRG249: a late commit takes back a line of the merged PR, and a newer edit of that line in the target does not hide it",
    async () => {
      const { s, now, click, states, waits, cycle } = await start();
      // The text of the target before the PR, so a merge of the late commit changes no file there.
      const old = "int lib;\n";
      await s.commitMore({ lib: { "lib.c": "int lib = 8;\n" } });
      await click("lib");
      await s.commitMore({ lib: { "lib.c": old } });
      await remoteCommit(s.lib, "main", { "lib.c": "int lib = 8;\n" }, "The squash of the PR");
      await remoteCommit(s.lib, "main", { "lib.c": "int lib = 10;\n" }, "A newer edit");
      endPr(s.db, "lib", "merged");
      await cycle();
      // library-again.md section 4: the commit starts a round, and the squash needs the update first.
      expect([states(), waits(), rowOf(now(), "lib").state]).toEqual([["pr_open", "ready"], ["base"], "changed"]);
    },
    SLOW,
  );

  for (const fetched of [true, false])
    test(
      `AC-PRG246: main has the change, and a merge of main by hand moved the base commit (${fetched ? "the app had main" : "the app did not have main"})`,
      async () => {
        const { s, now, click, states, cycle } = await start();
        endStep(s.db, insertStep(s.db, { task: s.task, part: s.part().id, kind: "check", item: "checks", state: "running" }), "ok", {});
        await s.commitMore({ app: LATE });
        await click("lib");
        const main = await remoteCommit(s.appRepo, "main", LATE, "The squash of the change");
        if (fetched) await s.loop.checkBases(s.db, s.task);
        const { repo, env } = await s.wt();
        const hand = (...a: string[]) => git(["-C", repo, "-c", "user.name=U", "-c", "user.email=u@example.com", ...a], { env });
        await hand("fetch", "-q", s.appRepo.remote, "refs/heads/main");
        await hand("merge", "-q", "--no-edit", "FETCH_HEAD");
        expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "checks", part: s.part().id }).status).toBe(202);
        await s.loop.idle(s.task);
        await s.loop.checkBases(s.db, s.task);
        expect(s.t().base_commit).toBe(main);
        await click("app");
        expect(rowOf(now(), "app")).toMatchObject({ same: true, landed: true, error: null });
        endPr(s.db, "lib", "merged");
        await cycle();
        expect(states()).toEqual(["merged", "done"]);
      },
      SLOW,
    );

  test(
    "AC-PRG248: a PR by hand brought the late commits of a merged repository to its target, so the part ends without a reset",
    async () => {
      const { s, now, click, states, cycle } = await start();
      await click("lib");
      await s.commitMore({ lib: { "lib.c": "int lib = 9;\n" } });
      endPr(s.db, "lib", "merged");
      await cycle();
      expect([states(), rowOf(now(), "lib").state]).toEqual([["pr_open", "ready"], "changed"]);
      // Another commit of the target alone changes nothing. The base check of an open page finds the squash.
      await remoteCommit(s.lib, "main", { "other.c": "int other = 1;\n" });
      await s.loop.checkBases(s.db, s.task);
      expect([states(), rowOf(now(), "lib").state]).toEqual([["pr_open", "ready"], "changed"]);
      await remoteCommit(s.lib, "main", { "lib.c": "int lib = 9;\n" }, "The squash of the late commits");
      await s.loop.checkBases(s.db, s.task);
      await cycle();
      expect([states(), now().parts[0]?.hold]).toEqual([["merged", "done"], undefined]);
    },
    SLOW,
  );

  test(
    "AC-PRG242: the folder of a repository is gone, and the click of the sentence brings it back",
    async () => {
      const { s, now, click, states, cycle } = await start();
      endStep(s.db, insertStep(s.db, { task: s.task, part: s.part().id, kind: "check", item: "checks", state: "running" }), "ok", {});
      await click("lib");
      const wt = (await s.trees()).find((x) => x.row.id === s.libRow)?.wt as Worktree;
      renameSync(wt.repo, join(s.root, "lib-gone"));
      endPr(s.db, "lib", "merged");
      await cycle();
      const hold = now().parts[0]?.hold;
      expect([states(), hold?.kind]).toEqual([["pr_open", "ready"], "uncommitted"]);
      expect(hold?.text).toEndWith('To repair the folder, click "Run the checks again" in More.');
      expect(rowStatus(rowDto(s.db, s.t(), null))).toEqual({
        text: "Needs you: check the folder and the branch of the part",
        needsYou: true,
      });
      expect(s.loop.resume(s.db, s.task, { version: s.t().version, option: "checks", part: s.part().id }).status).toBe(202);
      await s.loop.idle(s.task);
      await cycle();
      expect([s.blocked(), states()]).toEqual([null, ["merged", "done"]]);
    },
    SLOW,
  );

  test(
    "AC-PRG241: a commit of a colleague on the branch of the unchanged main repository holds the end, and Get their commits takes it",
    async () => {
      const { s, now, states, waits, cycle } = await marked();
      const wt = await s.wt();
      const { remote } = s.appRepo;
      const push = (from: string) => git(["-C", wt.repo, "push", "-q", "-f", remote, `${from}:refs/heads/${BRANCH}`], { env: wt.env });
      await push("HEAD");
      s.db.query("UPDATE task_part SET pushed = head").run();
      await remoteCommit(s.appRepo, BRANCH, { "src/theirs.ts": "export const theirs = 1;\n" }, "By a colleague");
      endPr(s.db, "lib", "merged");
      await cycle();
      expect([states(), waits(), now().parts[0]?.hold]).toEqual([
        ["pr_open", "ready"],
        ["theirs"],
        { kind: "theirs", text: `${BRANCH} of PROJ/app has commits on the server that this task does not have.` },
      ]);
      const { view } = shownView(now(), null, { ...OPTS, tracker: "Jira" });
      expect([view.primary?.kind, view.status]).toEqual([
        "get-commits",
        `${BRANCH} has 1 commit on the server that this task does not have.`,
      ]);
      // Somebody rewrote the branch: no click takes it, so the sentence says what to do, and the button checks again.
      await push("HEAD~1");
      await remoteCommit(s.appRepo, BRANCH, { "src/theirs.ts": "export const theirs = 2;\n" }, "Rewritten");
      await cycle();
      const odd = shownView(now(), null, { ...OPTS, tracker: "Jira" }).view;
      expect([states(), waits(), odd.primary?.kind]).toEqual([["pr_open", "ready"], ["theirs"], "check-again"]);
      expect(odd.status).toStartWith(`Somebody rewrote ${BRANCH} of PROJ/app. It lost 1 commit that this task has.`);
      await push("HEAD");
      await remoteCommit(s.appRepo, BRANCH, { "src/theirs.ts": "export const theirs = 1;\n" }, "By a colleague");
      await s.loop.checkBases(s.db, s.task);
      expect((await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version }, "branch")).status).toBe(202);
      await s.loop.idle(s.task);
      await cycle();
      expect([s.blocked(), states(), waits(), now().parts[0]?.hold]).toEqual([null, ["pr_open", "ready"], ["late-pr"], undefined]);
    },
    SLOW,
  );

  test(
    "AC-PRG240: a part without a main change stays open while the part below it is open, and the next part starts once, from the merged code",
    async () => {
      const { s, op, now, click, cycle } = await start();
      const { base, remote, env } = s.appRepo;
      const server = async (...a: string[]) => (await git(["--git-dir", remote, ...a], { env })).trim();
      await server("update-ref", "refs/heads/feature/low", base);
      const low = await remoteCommit(s.appRepo, "feature/low", { "src/low.ts": "export const low = 1;\n" });
      const add = (sql: string, args: Record<string, string | number>) =>
        (s.db.query(`${sql} RETURNING id`).get(args) as { id: number }).id;
      const pr = add(
        "INSERT INTO pull_request (project, repo, pr_id, state, source_branch, target_branch, source_head) VALUES ('PROJ', 'app', 900, 'OPEN', 'feature/low', 'main', $low)",
        { low },
      );
      const b = s.part().id;
      const a = add(
        `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, base_commit, head, pushed, pr, remote_pr, state, created_at, updated_at)
        VALUES ($t, 2, 'part', 'Low', 'feature/low', 'main', $base, $low, $low, $pr, 900, 'pr_open', 1, 1)`,
        { t: s.task, base, low, pr },
      );
      const wt = await s.wt();
      await git(["-C", wt.repo, "fetch", "-q", remote, "refs/heads/feature/low"], { env: wt.env });
      await git(["-C", wt.repo, "reset", "-q", "--hard", low], { env: wt.env });
      s.db
        .query(
          "UPDATE task_part SET after_part = $a, base_branch = 'feature/low', base_commit = $low, head = $low, start_mode = 'stack', kind = 'part' WHERE id = $b",
        )
        .run({ a, b, low });
      const c = add(
        `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, start_mode, after_part, created_at, updated_at)
        VALUES ($t, 3, 'part', 'Next', 'feature/next', 'main', 'planned', 'merge', $b, 1, 1)`,
        { t: s.task, b },
      );
      s.db
        .query("UPDATE task SET size = 'large', settings_json = $x WHERE id = $t")
        .run({ t: s.task, x: JSON.stringify({ planReview: "self", maxOpen: 3, branchPrefix: "feature/" }) });
      const parts = () => (s.db.query("SELECT state FROM task_part ORDER BY ord").all() as { state: string }[]).map((p) => p.state);
      await click("lib");
      endPr(s.db, "lib", "merged");
      await cycle();
      await s.loop.idle(s.task);
      expect(parts()).toEqual(["pr_open", "pr_open", "planned"]);

      // Low merges as a squash. The user updates and moves the part above it.
      const squash = await server("commit-tree", "refs/heads/feature/low^{tree}", "-p", "refs/heads/main", "-m", "Low");
      await server("update-ref", "refs/heads/main", squash);
      s.db.query("UPDATE pull_request SET state = 'MERGED' WHERE id = $pr").run({ pr });
      syncParts(s.db, [pr]);
      await s.loop.checkBases(s.db, s.task);
      expect(parts()).toEqual(["pr_open", "merged", "planned"]);
      expect((await s.loop.update(s.db, s.task, b, { version: s.t().version })).status).toBe(202);
      await s.loop.idle(s.task);
      expect(rowOf(now(), "app").same).toBe(true);
      expect((await op.move(s.db, s.task, b, { version: s.t().version })).status).toBe(202);
      await op.idle(s.task);
      s.db.run("CREATE TABLE begun (part INTEGER)");
      s.db.run(
        "CREATE TRIGGER begins AFTER UPDATE OF state ON task_part WHEN NEW.state = 'implementing' BEGIN INSERT INTO begun VALUES (NEW.id); END",
      );
      await Promise.all([cycle(), cycle()]);
      await s.loop.idle(s.task);
      await cycle();
      await s.loop.idle(s.task);
      expect(s.db.query("SELECT part FROM begun").all()).toEqual([{ part: c }]);
      expect(parts()).toEqual(["merged", "merged", "implementing"]);
      const next = s.db.query("SELECT base_branch, base_commit FROM task_part WHERE id = $c").get({ c });
      expect(next).toEqual({ base_branch: "main", base_commit: squash });
    },
    SLOW,
  );

  test(
    "AC-PRG216: an added repository whose target has the change gets no PR, and the task ends after the main PR merged and the check confirmed it",
    async () => {
      const { s, now, click, states, waits, cycle } = await start();
      await s.commitMore({ app: LATE });
      await remoteCommit(s.lib, "main", { "lib.c": "int lib = 2;\n" });
      await click("lib", "app");
      expect([s.forges.lib.prs.size, s.forges.app.prs.size, waits()]).toEqual([0, 1, []]);
      expect(rowOf(now(), "lib")).toMatchObject({ state: "pushed", error: null, same: true, landed: true });
      expect(await click("lib")).toMatchObject({ status: 409, error: "PROJ/lib has no change, so it gets no PR." });
      const kinds = () => {
        const v = taskView(now(), OPTS);
        return [v.primary, ...v.more].map((a) => a?.kind);
      };
      expect(kinds()).not.toContain("open-pr");
      mergeMain(s.db);
      expect(states()).toEqual(["merged", "ready"]);
      expect(kinds()).toEqual([undefined, "finish"]);
      // The target loses the change, so lib needs its PR.
      await remoteCommit(s.lib, "main", { "lib.c": "int lib;\n" });
      await cycle();
      expect([states(), waits()]).toEqual([["merged", "ready"], ["late-pr"]]);
      await remoteCommit(s.lib, "main", { "lib.c": "int lib = 2;\n" });
      await click("lib");
      expect([waits(), states()]).toEqual([[], ["merged", "ready"]]);
      await cycle();
      expect([states(), s.forges.lib.prs.size]).toEqual([["merged", "done"], 0]);
    },
    SLOW,
  );

  test(
    "AC-PRG218: an update of an unchanged main repository whose branch is on the server is a fast-forward, so no push and no late PR follow",
    async () => {
      const { s, op, now, click, heads, states, waits, cycle } = await start();
      // "Continue on" of a branch at the head of main.
      const { base, remote, env } = s.appRepo;
      await git(["--git-dir", remote, "update-ref", `refs/heads/${BRANCH}`, base], { env });
      s.db.query("UPDATE task_part SET pushed = head").run();
      await click("lib");
      const moved = await remoteCommit(s.appRepo, "main", { "src/zz.ts": "export const zz = 1;\n" });
      expect((await s.loop.update(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(202);
      await s.loop.idle(s.task);
      expect([s.part().head, rowOf(now(), "app").same, waits()]).toEqual([moved, true, []]);
      expect((await op.pushNow(s.db, s.task, s.part().id, { version: s.t().version })).status).toBe(409);
      expect((await heads())[1]).toBe(base);
      endPr(s.db, "lib", "merged");
      await cycle();
      expect(states()).toEqual(["merged", "done"]);
    },
    SLOW,
  );

  test(
    "AC-PRG212: Claude changed nothing in any repository, so no click pushes or opens a PR",
    async () => {
      const { s, op, click, heads, states } = await start();
      s.db.query("UPDATE task_pr SET head = base_commit").run();
      const none = {
        status: 409,
        error: `${BRANCH} has no change against main, so a new PR would be empty. If this is correct, finish the task. If not, tell Claude what to change.`,
      };
      expect(await click("lib", "app")).toMatchObject(none);
      expect(await op.open(s.db, s.task, s.part().id, { version: s.t().version, reviewers: [] })).toMatchObject(none);
      expect([await heads(), creates(s as unknown as S), states()]).toEqual([[null, null], [], ["self_reviewed", "implementing"]]);
    },
    SLOW,
  );
});

describe("a submodule with a declined PR and new commits (add-repo.md section 4.3, note 1)", () => {
  const REFUSED =
    "PROJ/app waits, because the PR of PROJ/lib is declined and its new commits are not on the server. Open that PR again, or tell Claude to take the change of PROJ/lib back. Then try again.";
  const decline = (s: S, state: string) => s.db.query("UPDATE task_pr SET state = $state WHERE remote_pr IS NOT NULL").run({ state });

  test(
    "no push of its branch and none of the parent, from the PR rows and from Push; after the PR opens again, both go out",
    async () => {
      const s = await multiTask({ forge: true });
      const { op } = opener(s);
      const create = key("POST", "/rest/api/1.0/projects/PROJ/repos/app/pull-requests");
      const real = s.fake.routes[create];
      s.fake.routes[create] = { status: 403, body: { errors: [{ message: "Forbidden" }] } };
      const click = async () => {
        const t = dto(s);
        const rows = t.prs.filter((r) => r.remotePr === null).map((r) => ({ taskRepo: r.taskRepo, reviewers: [] }));
        expect((await op.openRows(s.db, s.task, s.part().id, { version: t.version, rows })).status).toBe(202);
        await op.idle(s.task);
      };
      await click();
      s.fake.routes[create] = real as NonNullable<typeof real>;
      const heads = async () => [await remoteHead(s.m.lib.remote, s.m.lib.env), await remoteHead(s.m.app.remote, s.m.app.env)];
      const before = await heads();
      await s.commitMore({ "lib/lib.c": "int lib = 3;\n" });
      decline(s, "declined");
      await click();
      expect(rowOf(dto(s), "app").error).toBe(REFUSED);
      expect(await heads()).toEqual(before);
      const r = await op.pushNow(s.db, s.task, s.part().id, { version: s.t().version });
      expect([r.status, "error" in r && r.error]).toEqual([409, REFUSED]);
      expect(await heads()).toEqual(before);
      decline(s, "pr_open");
      await click();
      const t = dto(s);
      expect(await heads()).toEqual([rowOf(t, "lib").head, rowOf(t, "app").head]);
      expect(rowOf(t, "app").state).toBe("pr_open");
    },
    SLOW,
  );
});

describe("withRelated (spec.md section 6.16.8, Links)", () => {
  test("appends the links, replaces an earlier link section, and keeps a PR without a link as text", () => {
    const one = withRelated("Goal.\r\n\r\nThe plan: specs/plan.md", [{ name: "PROJ/lib", id: 41, url: "https://h/pr/41" }]);
    expect(one).toBe("Goal.\n\nThe plan: specs/plan.md\n\nRelated PRs:\n- [PROJ/lib #41](https://h/pr/41)");
    expect(
      withRelated(one, [
        { name: "PROJ/lib", id: 41 },
        { name: "PROJ/x", id: 2 },
      ]),
    ).toBe("Goal.\n\nThe plan: specs/plan.md\n\nRelated PRs:\n- PROJ/lib #41\n- PROJ/x #2");
    expect(withRelated(one, [])).toBe("Goal.\n\nThe plan: specs/plan.md");
  });
});
