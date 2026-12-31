// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The task API of docs/plans/review-v2/spec.md sections 6.11 and 6.20.12: create, list, read, answers, docs, plan, size, the build
// actions, the PR, the push, and the move of a part, close, and the repository task settings. Every input passes its zod schema. Every mutation checks task.version and gives 409
// with the current task on a mismatch.
import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { type Context, Hono } from "hono";
import { validator } from "hono/validator";
import type { z } from "zod";
import {
  type ApiError,
  ATT_ID,
  attachmentInput,
  type BranchCheckDto,
  type BranchSearchDto,
  branchCheckInput,
  branchName,
  branchSearchInput,
  JIRA_KEY,
  type RepoTaskSettingsDto,
  type RunConflict,
  repoTaskSettingsInput,
  type SpecDiffDto,
  specChangeInput,
  type TaskConflict,
  type TaskCopiesDto,
  type TaskDto,
  type TaskIssueDto,
  type TaskJiraMoveDto,
  type TaskProfileDto,
  type TaskRepoListDto,
  type TaskTransitionsDto,
  taskAllowInput,
  taskAnswersInput,
  taskAskInput,
  taskBaseInput,
  taskCiFixInput,
  taskCiInput,
  taskCloseInput,
  taskCommandListInput,
  taskCommandsInput,
  taskCommentsInput,
  taskCreateInput,
  taskDescribeInput,
  taskDescribeQuery,
  taskDocInput,
  taskDropInput,
  taskExternalInput,
  taskFixInput,
  taskInstructionsInput,
  taskIssueInput,
  taskLimitInput,
  taskListInput,
  taskMoveInput,
  taskNoteInput,
  taskPlanAgainInput,
  taskPlanChangeInput,
  taskPlanInput,
  taskPointerInput,
  taskPrInput,
  taskProfileInput,
  taskPrsInput,
  taskRepoAskInput,
  taskRepoChoiceInput,
  taskRepoListInput,
  taskResumeInput,
  taskSizeInput,
  taskSkipCheckInput,
  taskStartInput,
  taskTransitionInput,
  taskVersionInput,
  type UncommittedDto,
} from "../../shared/dto";
import { MAX_REPLY_THREADS } from "../../shared/review";
import { CI_PASTE_MAX, MAX_INSTRUCTION } from "../../shared/task";
import { openFolder } from "../context/attachments";
import { disposition, FILE_HEADERS } from "../context/routes";
import type { Live } from "../live";
import { log } from "../log";
import type { ReviewJobs } from "../review/jobs";
import { noUrl } from "../review/workspace";
import type { Settings } from "../settings";
import { startAdvice } from "./advice";
import { decideFound, type FinderDeps, startFind } from "./find-commands";
import { partFolders, taskCopies } from "./folders";
import { endsDue, endsNow, lowerUnread, repoWaits, roundsDue, startable, syncParts } from "./gates";
import { createGrant } from "./grant";
import { outFile } from "./implement";
import { createLoop } from "./loop";
import { linkedTasks, noteTaskWaits } from "./notify";
import { createPrOpener, type PrOpener, partDiff } from "./pr";
import { type PrTextResult, prTextOf, startPrText } from "./pr-text";
import { taskRepos } from "./repos";
import { hostsOf, originsOf } from "./shell";
import { partComments } from "./task-pr";
import {
  createTaskService,
  findKey,
  grantHoldOf,
  preselectProfile,
  repoSettings,
  rowDto,
  saveRepoSettings,
  type TaskResult,
  taskDto,
  taskRow,
} from "./tasks";
import { copiesDir } from "./worktree";

const unconfigured = { error: "Configure the Bitbucket URL and token first." } satisfies ApiError;
const FINDER_ROW = "SELECT 1 FROM task_step WHERE id = $step AND task = $id AND kind = 'spec' AND item = 'commands'";
const NAME = /^[A-Za-z0-9~_][A-Za-z0-9._~-]{0,254}$/;
const positive = (v: string | undefined) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

const idParam = validator("param", (v: Record<string, string>, c) => {
  const id = positive(v.id);
  return id ? { id } : c.json<ApiError>({ error: "Invalid task ID." }, 400);
});
const stepParam = validator("param", (v: Record<string, string>, c) => {
  const id = positive(v.id);
  const step = positive(v.step);
  return id && step ? { id, step } : c.json<ApiError>({ error: "Invalid task or step ID." }, 400);
});
const partParam = validator("param", (v: Record<string, string>, c) => {
  const id = positive(v.id);
  const part = positive(v.part);
  return id && part ? { id, part } : c.json<ApiError>({ error: "Invalid task or part ID." }, 400);
});
const outParam = validator("param", (v: Record<string, string>, c) => {
  const id = positive(v.id);
  const step = positive(v.step);
  const n = /^[0-9]{1,3}$/.test(v.n ?? "") ? Number(v.n) : null;
  return id && step && n !== null ? { id, step, n } : c.json<ApiError>({ error: "Invalid task, step, or file." }, 400);
});
const askParam = validator("param", (v: Record<string, string>, c) => {
  const id = positive(v.id);
  const ask = positive(v.ask);
  return id && ask ? { id, ask } : c.json<ApiError>({ error: "Invalid task or question ID." }, 400);
});
const itemParam = validator("param", (v: Record<string, string>, c) => {
  const id = positive(v.id);
  const item = positive(v.item);
  return id && item ? { id, item } : c.json<ApiError>({ error: "Invalid task or checklist step ID." }, 400);
});
const fileParam = validator("param", (v: Record<string, string>, c) => {
  const id = positive(v.id);
  return id && ATT_ID.test(v.att ?? "") ? { id, att: v.att as string } : c.json<ApiError>({ error: "Invalid task or attachment ID." }, 400);
});
const taskRepoParam = validator("param", (v: Record<string, string>, c) => {
  const id = positive(v.id);
  const taskRepo = positive(v.taskRepo);
  return id && taskRepo ? { id, taskRepo } : c.json<ApiError>({ error: "Invalid task or repository ID." }, 400);
});
// 0: the main repository of a task without repository rows (repos.ts taskRepos).
const folderParam = validator("param", (v: Record<string, string>, c) => {
  const id = positive(v.id);
  const part = positive(v.part);
  const taskRepo = v.taskRepo === "0" ? 0 : positive(v.taskRepo);
  return id && part && taskRepo !== null
    ? { id, part, taskRepo }
    : c.json<ApiError>({ error: "Invalid task, part, or repository ID." }, 400);
});
const taskPrParam = validator("param", (v: Record<string, string>, c) => {
  const id = positive(v.id);
  const taskPr = positive(v.taskPr);
  return id && taskPr ? { id, taskPr } : c.json<ApiError>({ error: "Invalid task or PR ID." }, 400);
});
const runParam = validator("param", (v: Record<string, string>, c) => {
  const id = positive(v.id);
  const run = positive(v.run);
  return id && run ? { id, run } : c.json<ApiError>({ error: "Invalid task or run ID." }, 400);
});
const jiraKeyParam = validator("param", (v: Record<string, string>, c) => {
  const id = positive(v.id);
  return id && JIRA_KEY.test(v.key ?? "") ? { id, key: v.key as string } : c.json<ApiError>({ error: "Invalid task ID or Jira key." }, 400);
});
const repoParam = validator("param", (v: Record<string, string>, c) =>
  NAME.test(v.project ?? "") && NAME.test(v.repo ?? "")
    ? { project: v.project as string, repo: v.repo as string }
    : c.json<ApiError>({ error: "Invalid repository." }, 400),
);
const body = <T extends z.ZodType>(schema: T, error: string) =>
  validator("json", (v, c) => {
    const r = schema.safeParse(v);
    if (r.success) return r.data as z.infer<T>;
    const refined = r.error.issues.every((i) => i.code === "custom") ? r.error.issues[0]?.message : undefined;
    return c.json<ApiError>({ error: refined ?? error }, 400);
  });

// openFolder: the tests pass a recorder.
export function createTaskRoutes(opts: {
  review: ReviewJobs;
  settings: Settings;
  live: Live;
  sync?: { syncNow: (pr?: number) => Promise<unknown>; onTaskPrs?: (fn: (prs: number[]) => Promise<void>) => void };
  openFolder?: (path: string) => Promise<boolean>;
}) {
  const opener = opts.openFolder ?? openFolder;
  const { review } = opts;
  const tasks = createTaskService({
    review,
    settings: opts.settings,
    live: opts.live,
    endsLater: (db, id) => loop.endsLater(db, id),
  });
  const loop = createLoop({
    review,
    settings: opts.settings,
    live: opts.live,
    syncNow: () => opts.sync?.syncNow().catch((e) => log(`The sync after a build read failed: ${noUrl((e as Error).message)}`)),
    opening: (id) => prs.locks(id),
  });
  review.onStop(() => loop.shutdown());
  const prs: PrOpener = createPrOpener({
    review,
    settings: opts.settings,
    live: opts.live,
    working: loop.running,
    matchBase: loop.matchBase,
    opened: tasks.statusDue,
    syncNow: (pr) => opts.sync?.syncNow(pr).catch((e) => log(`The sync after a task PR failed: ${noUrl((e as Error).message)}`)),
  });
  review.onStop(() => prs.shutdown());
  const grant = createGrant({ review, settings: opts.settings, live: opts.live, open: () => openDb(), loop, prs });
  review.onStop(() => grant.shutdown());
  opts.live.onTasks((ids) => {
    for (const id of ids) grant.check(id);
  });
  const finder: FinderDeps = { review, settings: opts.settings, live: opts.live, working: loop.running };
  const slug = () => opts.settings.config()?.userSlug ?? null;
  // TaskDto.working comes from the loop, which only this layer knows. The Tell Claude box waits while the loop works, except for a send
  // to a session run of the part (TaskPartDto.instructRun, ps4-plan.md WP-7). TaskPartDto.comments and TaskRowDto.progress need the user
  // slug of the settings.
  const live = (t: TaskDto): TaskDto => {
    const working = loop.running(t.id);
    const db = openDb();
    const me = slug();
    const row = db && taskRow(db, t.id);
    const progress = db && row ? rowDto(db, row, me, loop.running).progress : null;
    // AC-PRG31: a part at work, or with its PR, has no wait for the click.
    const holdOf = (p: TaskDto["parts"][number]) =>
      db && t.settings.autoOpen && progress?.waits.some((w) => w.part === p.id && (w.kind === "open-pr" || w.kind === "open-failed"))
        ? grantHoldOf(db, p)
        : null;
    const parts = db
      ? t.parts.map((p) => {
          const hold = holdOf(p);
          return {
            ...p,
            instructRun: working ? loop.instructRun(db, t.id, p.id) : null,
            comments: partComments(db, p, me),
            grantHold: hold?.text ?? undefined,
            grantQuestions: hold?.questions,
            grantProblems: hold?.problems,
            grantFolder: hold?.folder,
            folders: row ? partFolders(review.dataDir, db, row, p.ord) : [],
          };
        })
      : t.parts;
    return {
      ...t,
      ...(progress && { progress }),
      parts,
      working,
      ...(db && existsSync(copiesDir(review.dataDir, db, t.id)) && { copies: true as const }),
      canInstruct: t.canInstruct && !working,
      canSetup: t.canSetup && !working,
      canChecks: t.canChecks && !working,
    };
  };
  // spec.md section 6.18.4, Restart: the first open of a database resets the updates that a restart stopped. AC-PRG21: the PR grant checks
  // its tasks again.
  const recovered = new WeakSet<object>();
  const openDb = () => {
    const db = review.open();
    if (db && !recovered.has(db)) {
      recovered.add(db);
      loop.recover(db);
      grant.recover(db);
    }
    return db;
  };

  // spec.md section 6.20.11: after each sync cycle, the part gates, the loop start, and the Jira status read. Nothing here writes to
  // Bitbucket or Jira. A kick starts only Claude steps of the plan that the user approved.
  const kick = (db: NonNullable<ReturnType<typeof openDb>>, id: number) => {
    if (startable(db, id)) loop.build(db, id);
  };
  // spec.md section 6.20.10: the base check after the merge of a lower part tells how it merged (TaskPartDto.lower).
  const checkLower = (db: NonNullable<ReturnType<typeof openDb>>, id: number) => {
    if (lowerUnread(db, id))
      void loop.checkBases(db, id).catch((e) => log(`Task ${id}: the base check after a merge failed: ${noUrl((e as Error).message)}`));
  };
  // get-commits.md AC-PRG114: after a push that the server refused, the base check looks for the commits of other people. Each other refusal
  // of a push click starts it too, because the result does not name its cause.
  const checkRefused = (db: NonNullable<ReturnType<typeof openDb>>, id: number, r: TaskResult) => {
    if (r.status === 409)
      void loop.checkBases(db, id).catch((e) => log(`Task ${id}: the base check after a push failed: ${noUrl((e as Error).message)}`));
    return r;
  };
  opts.sync?.onTaskPrs?.(async (prs) => {
    const db = openDb();
    if (!db) return;
    const moved = syncParts(db, prs, Date.now(), (id) => loop.endsLater(db, id));
    if (moved.length) opts.live.broadcast("changed", { tasks: moved });
    // After MISSED the part has no PR, so linkedTasks does not find its task.
    if (noteTaskWaits(db, new Set([...linkedTasks(db, prs), ...moved]), Date.now(), { me: slug(), on: loop.running }))
      opts.live.broadcast("events", { count: 1 });
    for (const id of moved) {
      kick(db, id);
      checkLower(db, id);
      loop.partsMoved(db, id);
    }
    for (const id of repoWaits(db)) if (!moved.includes(id)) kick(db, id);
    for (const id of new Set([...endsDue(db), ...roundsDue(db)]))
      void loop.checkBases(db, id).catch((e) => log(`Task ${id}: the base check after a sync failed: ${noUrl((e as Error).message)}`));
    void loop.noteUnsent(db).catch((e) => log(`The check for commits without a push failed: ${noUrl((e as Error).message)}`));
    for (const id of await tasks.syncStatuses(db)) kick(db, id);
  });

  // AC-LG62: the base check looks into the folders and ends a task with nothing left, so the answer shows the end.
  const ended = async (db: Database, id: number, r: TaskResult): Promise<TaskResult> => {
    if (endsNow(db, id).length) await loop.checkBases(db, id);
    const t = taskRow(db, id);
    return t ? { status: 200, task: taskDto(db, t) } : r;
  };

  const textAnswer = (c: Context, r: PrTextResult) =>
    "text" in r
      ? c.json(r.text, r.status)
      : r.running
        ? c.json<RunConflict>({ error: r.error, running: r.running }, 409)
        : c.json<ApiError>({ error: r.error }, r.status);

  function answer(c: Context, r: TaskResult) {
    if ("task" in r && r.status !== 409)
      return c.json(r.defaultsNote ? { ...live(r.task), defaultsNote: r.defaultsNote } : live(r.task), r.status);
    if (r.status === 409)
      return r.running
        ? c.json<RunConflict>({ error: r.error, running: r.running }, 409)
        : r.task
          ? c.json<TaskConflict>(
              {
                ...{ error: r.error, task: live(r.task) },
                ...{ ...(r.field && { field: r.field }), ...(r.leave && { leave: r.leave }), ...(r.paste && { paste: r.paste }) },
              },
              409,
            )
          : c.json<ApiError>({ error: r.error }, 409);
    if (r.status === 422) return c.json({ error: r.error, line: r.line }, 422);
    return c.json<ApiError>({ error: r.error }, r.status);
  }

  return (
    new Hono()
      .post("/tasks", body(taskCreateInput, "Give a project, a repository, and a Jira key such as ABC-12."), async (c) =>
        answer(c, await tasks.create(c.req.valid("json"))),
      )
      // spec.md section 6.17: the attachments of a key for the form, before the task exists.
      .post("/tasks/issue", body(taskIssueInput, "Give a Jira key such as ABC-12."), async (c) => {
        const r = await tasks.issue(c.req.valid("json").key);
        return "attachments" in r ? c.json<TaskIssueDto>(r, 200) : answer(c, r);
      })
      // spec.md section 6.17: a tick or an untick of one attachment of the task.
      .put("/tasks/:id/files/:att", fileParam, body(attachmentInput, "Give include true or false."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id, att } = c.req.valid("param");
        return answer(c, await tasks.file(db, id, att, c.req.valid("json").include));
      })
      .get(
        "/tasks",
        validator("query", (v, c) => {
          const r = taskListInput.safeParse(v);
          return r.success ? r.data : c.json<ApiError>({ error: "Use state open or all." }, 400);
        }),
        (c) => {
          const db = openDb();
          return c.json(db ? tasks.list(db, c.req.valid("query").state, slug(), loop.running) : [], 200);
        },
      )
      // spec.md section 6.2: the profile that the Build form preselects for a repository. It comes before /tasks/:id.
      .get(
        "/tasks/profile",
        validator("query", (v, c) => {
          const r = taskProfileInput.safeParse(v);
          return r.success ? r.data : c.json<ApiError>({ error: "Invalid repository." }, 400);
        }),
        (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const { project, repo } = c.req.valid("query");
          return c.json<TaskProfileDto>({ profile: preselectProfile(db, opts.settings.profiles(), project, repo) }, 200);
        },
      )
      // spec.md section 6.12: the Build form lists the repositories that the token can push to. It comes before /tasks/:id. access=read
      // lists the repositories that the token can read (docs/plans/review-v2/linked-repos.md section 7.2). q searches past the cap.
      // A query validator would make the typed client of the Build form pass a query, so the handler parses it.
      .get("/tasks/repos", async (c) => {
        const q = taskRepoListInput.safeParse(c.req.query());
        if (!q.success) return c.json<ApiError>({ error: "Invalid repository search." }, 400);
        const r = await tasks.writableList(q.data.access, q.data.q);
        if ("error" in r) return c.json<ApiError>({ error: r.error }, 502);
        c.header("Cache-Control", "no-store");
        return c.json<TaskRepoListDto>({ repos: r.repos.map((x) => ({ project: x.project, repo: x.slug })), complete: r.complete }, 200);
      })
      .get("/tasks/:id", idParam, (c) => {
        const db = openDb();
        const t = db && tasks.get(db, c.req.valid("param").id);
        // spec.md section 6.18.5: the Task view opens, so a base check runs in the background at most once per BASE_CHECK_AGE.
        if (db && t) loop.baseCheck(db, t.id);
        return t ? c.json(live(t), 200) : c.json<ApiError>({ error: "Task not found." }, 404);
      })
      .post("/tasks/:id/answers", idParam, body(taskAnswersInput, "Invalid answers."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id } = c.req.valid("param");
        // A question of a build step or an instruct step waits in state implementing or ready. The interview asks in state interview.
        const state = taskRow(db, id)?.state;
        const building = state === "implementing" || state === "ready";
        if (building) await loop.settle(id);
        return answer(c, building ? loop.answer(db, id, c.req.valid("json")) : tasks.answers(db, id, c.req.valid("json")));
      })
      // spec.md section 6.21: the user's choice for each command that a step asks to allow.
      .post(
        "/tasks/:id/allow",
        idParam,
        body(taskAllowInput, "Give the task version, the step, and a choice for each pattern."),
        async (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const { id } = c.req.valid("param");
          await loop.settle(id);
          return answer(c, loop.allow(db, id, c.req.valid("json")));
        },
      )
      // docs/plans/review-v2/add-repo.md section 5.3: the user adds or refuses the repository that a step asks for.
      .post(
        "/tasks/:id/repo-ask",
        idParam,
        body(taskRepoAskInput, "Give the task version, the step, and the choice, with the project and the repository to add."),
        async (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const { id } = c.req.valid("param");
          await loop.settle(id);
          return answer(c, await loop.repoAsk(db, id, c.req.valid("json")));
        },
      )
      // fix-setup-checks.md section 5.4: Approve or Discard for each command change of a repair run.
      .post(
        "/tasks/:id/commands/:step",
        stepParam,
        body(taskCommandsInput, "Give the task version and Approve or Discard for each change."),
        async (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const { id, step } = c.req.valid("param");
          await loop.settle(id);
          // find-commands.md section 2.5: a row of "Find the commands" has its own decision. Every other step goes to the repair rules.
          const found = db.query(FINDER_ROW).get({ step, id }) !== null;
          return answer(
            c,
            found ? decideFound(db, finder, id, step, c.req.valid("json")) : loop.commands(db, id, step, c.req.valid("json")),
          );
        },
      )
      // find-commands.md section 2.2: "Find the commands" starts one read-only run. It moves no task, part, or step state.
      .post("/tasks/:id/find-commands", idParam, body(taskVersionInput, "Give the task version."), (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        return answer(c, startFind(db, finder, c.req.valid("param").id, c.req.valid("json")));
      })
      // task-commands.md R3: the command list of one task.
      .put("/tasks/:id/commands", idParam, body(taskCommandListInput, "Give the task version and a valid command list."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id } = c.req.valid("param");
        await loop.settle(id);
        return answer(c, loop.saveCommands(db, id, c.req.valid("json")));
      })
      .put("/tasks/:id/docs", idParam, body(taskDocInput, "Invalid plan file."), (c) => {
        const db = openDb();
        return db ? answer(c, tasks.docs(db, c.req.valid("param").id, c.req.valid("json"))) : c.json(unconfigured, 409);
      })
      .post("/tasks/:id/plan", idParam, body(taskPlanInput, "Invalid plan approval."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id } = c.req.valid("param");
        const r = await tasks.plan(db, id, c.req.valid("json"));
        // spec.md section 6.2: a small plan approval starts part 1.
        if (r.status === 200 && "task" in r && r.task.state === "implementing") loop.build(db, id);
        return answer(c, r);
      })
      // spec.md section 6.20.12: "Ask Claude again" starts the spec run again (202).
      .post("/tasks/:id/plan-again", idParam, body(taskPlanAgainInput, "Invalid plan request."), async (c) => {
        const db = openDb();
        return db ? answer(c, await tasks.planAgain(db, c.req.valid("param").id, c.req.valid("json"))) : c.json(unconfigured, 409);
      })
      .post("/tasks/:id/stop", idParam, body(taskVersionInput, "Give the task version."), (c) => {
        const db = openDb();
        return db ? answer(c, loop.stop(db, c.req.valid("param").id, c.req.valid("json"))) : c.json(unconfigured, 409);
      })
      .post("/tasks/:id/resume", idParam, body(taskResumeInput, "Give the task version and a valid option."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id } = c.req.valid("param");
        await loop.settle(id);
        const t = taskRow(db, id);
        const input = c.req.valid("json");
        // loop.resume refuses an option or a part for a task that did not stop in its build or in ready.
        const build = t?.stopped_from === "implementing" || t?.stopped_from === "ready";
        const before = t?.state === "stopped" && !build && !input.option && input.part === undefined;
        return answer(c, before ? tasks.resume(db, id, input) : loop.resume(db, id, input));
      })
      // task-stops.md section 3.5: "Finish the task" and "Abandon the task". The request ends after the work of the task did.
      .post(
        "/tasks/:id/close",
        idParam,
        body(taskCloseInput, 'Give the task version, and as with "finished" or "abandoned".'),
        async (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const { id } = c.req.valid("param");
          const input = c.req.valid("json");
          return answer(c, await loop.endWork(db, id, input, (version) => tasks.close(db, id, { version, as: input.as })));
        },
      )
      .put("/tasks/:id/note", idParam, body(taskNoteInput, "Give the task version and the note text."), (c) => {
        const db = openDb();
        return db ? answer(c, tasks.note(db, c.req.valid("param").id, c.req.valid("json"))) : c.json(unconfigured, 409);
      })
      // spec.md section 6.38: "Stop opening PRs by itself". No route turns the grant on again.
      .delete("/tasks/:id/auto-open", idParam, body(taskVersionInput, "Give the task version."), (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id } = c.req.valid("param");
        const r = tasks.endGrant(db, id, c.req.valid("json"));
        // The notice of a part that the grant held back.
        if (r.status === 200 && noteTaskWaits(db, [id], Date.now(), { me: slug(), on: loop.running }))
          opts.live.broadcast("events", { count: 1 });
        return answer(c, r);
      })
      // spec.md section 6.35: the sync skips a done task, so a part PR that merged or declined while the task was closed moves its part
      // now. Nothing goes to the forge or the tracker.
      .post("/tasks/:id/reopen", idParam, body(taskVersionInput, "Give the task version."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id } = c.req.valid("param");
        const r = tasks.reopen(db, id, c.req.valid("json"));
        if (!("task" in r) || r.status !== 200) return answer(c, r);
        const moved = syncParts(
          db,
          r.task.parts.flatMap((p) => (p.pr === null ? [] : [p.pr])),
          Date.now(),
          (x) => loop.endsLater(db, x),
        );
        loop.reopened(id);
        for (const m of moved) {
          checkLower(db, m);
          loop.partsMoved(db, m);
        }
        return answer(c, await ended(db, id, r));
      })
      // docs/plans/task-builder-v2.md section 11.3 (TB-5a): Change of one assumption of Claude. A change sends Tell Claude, so it takes
      // the rules of POST /instructions.
      .post(
        "/tasks/:id/asks/:ask",
        askParam,
        body(taskAskInput, "Give the task version and change with an option or a note."),
        async (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const { id, ask } = c.req.valid("param");
          await loop.settle(id);
          return answer(c, loop.changeAsk(db, id, ask, c.req.valid("json")));
        },
      )
      // docs/plans/review-v2/verdict-talk.md section 4.2: "Change the plan and fix" of a talk, and its Undo.
      .post(
        "/tasks/:id/plan-changes",
        idParam,
        body(taskPlanChangeInput, "Give the task version, the item, and both revisions."),
        async (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const { id } = c.req.valid("param");
          await loop.settle(id);
          return answer(c, loop.takePlanChange(db, id, c.req.valid("json")));
        },
      )
      .delete("/tasks/:id/plan-changes/:ask", askParam, body(taskVersionInput, "Give the task version."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id, ask } = c.req.valid("param");
        await loop.settle(id);
        return answer(c, loop.undoPlanChange(db, id, ask, c.req.valid("json")));
      })
      // docs/plans/task-builder-v2.md section 11.4: done, waive, or reopen one checklist step.
      .post(
        "/tasks/:id/external/:item",
        itemParam,
        body(taskExternalInput, "Give the task version and done, waive, or reopen."),
        async (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const { id, item } = c.req.valid("param");
          const r = tasks.external(db, id, item, c.req.valid("json"));
          return answer(c, r.status === 200 ? await ended(db, id, r) : r);
        },
      )
      .post("/tasks/:id/limit", idParam, body(taskLimitInput, "Give the task version and a line limit."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id } = c.req.valid("param");
        await loop.settle(id);
        return answer(c, loop.limit(db, id, c.req.valid("json")));
      })
      .post(
        "/tasks/:id/spec-change/:step",
        stepParam,
        body(specChangeInput, "Give the task version and accept true or false."),
        async (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const { id, step } = c.req.valid("param");
          await loop.settle(id);
          return answer(c, await loop.specChange(db, id, step, c.req.valid("json")));
        },
      )
      .get("/tasks/:id/spec-change/:step", stepParam, async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id, step } = c.req.valid("param");
        try {
          const files = await loop.specDiff(db, id, step);
          return files
            ? c.json<SpecDiffDto>({ files }, 200)
            : c.json<ApiError>({ error: "No change to the plan waits for this step." }, 404);
        } catch (e) {
          return c.json<ApiError>({ error: noUrl((e as Error).message) }, 409);
        }
      })
      .post("/tasks/:id/size", idParam, body(taskSizeInput, "Pick small, medium, or large."), (c) => {
        const db = openDb();
        return db ? answer(c, tasks.size(db, c.req.valid("param").id, c.req.valid("json"))) : c.json(unconfigured, 409);
      })
      // spec.md section 6.12, the PR text: the open-PR dialog reads the text, and its open starts Claude's run once per head. taskRepo:
      // the repository of one PR (pr-texts-per-repo.md section 2.1). Absent: the main repository.
      .get(
        "/tasks/:id/parts/:part/describe",
        partParam,
        validator("query", (v, c) => {
          const r = taskDescribeQuery.safeParse(v);
          return r.success ? r.data : c.json<ApiError>({ error: "Give taskRepo as a repository ID." }, 400);
        }),
        (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const { id, part } = c.req.valid("param");
          return textAnswer(c, prTextOf(db, id, part, c.req.valid("query").taskRepo));
        },
      )
      .post(
        "/tasks/:id/parts/:part/describe",
        partParam,
        body(taskDescribeInput, "Give again as true or false, and taskRepo as a repository ID."),
        async (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const { id, part } = c.req.valid("param");
          const { again, taskRepo } = c.req.valid("json");
          return textAnswer(c, await startPrText(db, { review, settings: opts.settings }, id, part, again, taskRepo));
        },
      )
      // pushback.md section 6.23.12: "Ask for a second opinion" on the open push-backs of a part. It moves no task state.
      .post("/tasks/:id/parts/:part/advice", partParam, (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id, part } = c.req.valid("param");
        const r = startAdvice(db, { review, settings: opts.settings }, id, part);
        return r.status === 202 ? c.json({ run: r.run }, 202) : c.json<ApiError>({ error: r.error }, r.status);
      })
      // Stop of a second opinion and of "Find the commands" (find-commands.md section 2.5). Other task runs stop with the task Stop or
      // Hold only.
      .post("/tasks/:id/runs/:run/cancel", runParam, (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id, run } = c.req.valid("param");
        const row = db.query("SELECT kind, idem_key FROM review_run WHERE id = $run AND task = $id").get({ run, id }) as {
          kind: string;
          idem_key: string | null;
        } | null;
        const stoppable = row?.kind === "advice" || (row?.kind === "spec" && row.idem_key === findKey(id));
        if (!stoppable) return c.json<ApiError>({ error: "Run not found." }, 404);
        return review.cancelTaskRun(db, id, run)
          ? c.json({ cancelling: true }, 202)
          : c.json<ApiError>({ error: "The run is not running." }, 409);
      })
      // spec.md section 6.12, "Open the PR": the push of the part branch and one PR create, only on this click.
      .post(
        "/tasks/:id/parts/:part/pr",
        partParam,
        body(taskPrInput, "Give the task version, the reviewers, and the PR text."),
        async (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const { id, part } = c.req.valid("param");
          await loop.settle(id);
          return answer(c, checkRefused(db, id, await prs.open(db, id, part, c.req.valid("json"))));
        },
      )
      // spec.md section 6.16.8: "Push and open N PRs" and "Try again" of one row. The pushes and the creates run after the 202.
      .post(
        "/tasks/:id/parts/:part/prs",
        partParam,
        body(taskPrsInput, "Give the task version and the rows with their reviewers."),
        async (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const { id, part } = c.req.valid("param");
          await loop.settle(id);
          return answer(c, checkRefused(db, id, await prs.openRows(db, id, part, c.req.valid("json"))));
        },
      )
      // spec.md section 6.20.10: "Push to <branch>", a fast-forward push with the lease, only on this click.
      .post("/tasks/:id/parts/:part/push", partParam, body(taskVersionInput, "Give the task version."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id, part } = c.req.valid("param");
        await loop.settle(id);
        return answer(c, checkRefused(db, id, await prs.pushNow(db, id, part, c.req.valid("json"))));
      })
      // spec.md section 6.20.10: "Move <key> to <base>" and "Push and move" after the lower part merged, only on this click.
      .post(
        "/tasks/:id/parts/:part/move",
        partParam,
        body(taskMoveInput, "Give the task version, and push true or nothing."),
        async (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const { id, part } = c.req.valid("param");
          await loop.settle(id);
          const r = checkRefused(db, id, await prs.move(db, id, part, c.req.valid("json")));
          // The move can end the part as merged (merged-below.md rule 5), so a part above it can start or needs its base check.
          if (r.status === 202) {
            kick(db, id);
            checkLower(db, id);
          }
          return answer(c, r);
        },
      )
      // skip-check.md section 7: "Skip for this part" of a red check, and its Undo. /skip below is "Skip this part".
      .post(
        "/tasks/:id/parts/:part/skip-check",
        partParam,
        body(taskSkipCheckInput, "Give the task version, the command, and skip. A skip needs the step of the reason."),
        async (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const { id, part } = c.req.valid("param");
          await loop.settle(id);
          return answer(c, loop.skipCheck(db, id, part, c.req.valid("json")));
        },
      )
      // spec.md section 6.20.6: "Start <key> now". section 6.20.7: "Drop this sub-task".
      .post("/tasks/:id/parts/:part/start", partParam, body(taskStartInput, "Give the task version and override true."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id, part } = c.req.valid("param");
        await loop.settle(id);
        return answer(c, loop.startNow(db, id, part, c.req.valid("json")));
      })
      // spec-pr-path.md SP-6: move true also moves the PR of code part 1 from the spec branch to the target, only on this click.
      .post(
        "/tasks/:id/parts/:part/drop",
        partParam,
        body(taskDropInput, "Give the task version, and move true or nothing."),
        async (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const { id, part } = c.req.valid("param");
          const input = c.req.valid("json");
          await loop.settle(id);
          const r = await loop.drop(db, id, part, input);
          if (r.status === 200 && input.move)
            void opts.sync?.syncNow().catch((e) => log(`The sync after a PR move failed: ${noUrl((e as Error).message)}`));
          return answer(c, r);
        },
      )
      // ps4-plan.md section 4: Hold, Skip, and Start again of one part.
      .post("/tasks/:id/parts/:part/hold", partParam, body(taskVersionInput, "Give the task version."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id, part } = c.req.valid("param");
        return answer(c, loop.hold(db, id, part, c.req.valid("json")));
      })
      .post("/tasks/:id/parts/:part/skip", partParam, body(taskVersionInput, "Give the task version."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id, part } = c.req.valid("param");
        await loop.settle(id);
        return answer(c, await loop.skip(db, id, part, c.req.valid("json")));
      })
      .post("/tasks/:id/parts/:part/restart", partParam, body(taskVersionInput, "Give the task version."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id, part } = c.req.valid("param");
        await loop.settle(id);
        return answer(c, await loop.restart(db, id, part, c.req.valid("json")));
      })
      // spec.md section 6.20.12: the status read of the Task view, at most once per JIRA_VIEW_AGE_MS.
      .post("/tasks/:id/jira-check", idParam, async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id } = c.req.valid("param");
        const r = await tasks.jiraCheck(db, id);
        if (r.status === 200) kick(db, id);
        return answer(c, r);
      })
      // spec.md section 6.20.12: "Read Jira again". Only reads go to Jira.
      .post("/tasks/:id/jira-read", idParam, body(taskVersionInput, "Give the task version."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id } = c.req.valid("param");
        const r = await tasks.jiraRead(db, id, c.req.valid("json"));
        if (r.status === 200) kick(db, id);
        return answer(c, r);
      })
      // spec.md section 6.20.9: the "Move in Jira" click lists the transitions. The POST below is the only Jira write, and only the
      // confirm of the dialog calls it.
      .get("/tasks/:id/jira/:key/transitions", jiraKeyParam, async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id, key } = c.req.valid("param");
        const r = await tasks.jiraTransitions(db, id, key);
        return "transitions" in r ? c.json<TaskTransitionsDto>(r, 200) : answer(c, r);
      })
      .post("/tasks/:id/jira/:key/transitions", jiraKeyParam, body(taskTransitionInput, "Give a transition ID."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id, key } = c.req.valid("param");
        const r = await tasks.jiraMove(db, id, key, c.req.valid("json").id);
        if (!("to" in r)) return answer(c, r);
        kick(db, id);
        return c.json<TaskJiraMoveDto>({ status: r.to, task: live(r.task) }, 200);
      })
      // spec.md section 6.16.8: "Point <parent> at the merged commit". The commit and the push run after the 202.
      .post("/tasks/:id/prs/:taskPr/pointer", taskPrParam, body(taskPointerInput, "Give the task version."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id, taskPr } = c.req.valid("param");
        return answer(c, checkRefused(db, id, await prs.pointer(db, id, taskPr, c.req.valid("json"))));
      })
      // spec.md section 6.16.5: Add or Skip of a proposed repository. Add writes the plan again (202).
      .post(
        "/tasks/:id/repos/:taskRepo",
        taskRepoParam,
        body(taskRepoChoiceInput, "Give the task version and add true or false."),
        async (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const { id, taskRepo } = c.req.valid("param");
          return answer(c, await tasks.repoChoice(db, id, taskRepo, c.req.valid("json")));
        },
      )
      // The path comes from the stored rows, never from the request (BRIEF 3.6). 501: no file manager.
      .post("/tasks/:id/parts/:part/folders/:taskRepo/open", folderParam, async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id, part, taskRepo } = c.req.valid("param");
        const t = taskRow(db, id);
        if (!t) return c.json<ApiError>({ error: "Task not found." }, 404);
        const p = db.query("SELECT ord FROM task_part WHERE id = $part AND task = $id").get({ part, id }) as { ord: number } | null;
        if (!p) return c.json<ApiError>({ error: "Part not found." }, 404);
        if (!taskRepos(db, t).some((r) => r.id === taskRepo)) return c.json<ApiError>({ error: "Repository not found." }, 404);
        const folder = partFolders(review.dataDir, db, t, p.ord).find((f) => f.taskRepo === taskRepo);
        if (!folder) return c.json<ApiError>({ error: "This folder is not on disk now." }, 409);
        if (!(await opener(folder.path))) return c.json<ApiError>({ error: "No file manager opened the folder. Copy the path." }, 501);
        return c.body(null, 204);
      })
      // The old copies of the task, for the fold "Folders on this computer".
      .get("/tasks/:id/copies", idParam, async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id } = c.req.valid("param");
        if (!taskRow(db, id)) return c.json<ApiError>({ error: "Task not found." }, 404);
        return c.json<TaskCopiesDto>(await taskCopies(review.dataDir, db, id), 200);
      })
      .delete("/tasks/:id/copies", idParam, body(taskVersionInput, "Give the task version."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        return answer(c, await loop.dropCopies(db, c.req.valid("param").id, c.req.valid("json")));
      })
      // spec.md section 6.18.5: the base check before the PR dialog. It reads the remote only.
      .post("/tasks/:id/base-check", idParam, async (c) => {
        const db = openDb();
        return db ? answer(c, await loop.checkBases(db, c.req.valid("param").id)) : c.json(unconfigured, 409);
      })
      // spec.md section 6.18.6: "Tell Claude". The text goes to Claude only; the app never reads it for commands.
      .post(
        "/tasks/:id/instructions",
        idParam,
        body(taskInstructionsInput, `Give the task version and 1 to ${MAX_INSTRUCTION} characters of text.`),
        async (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const { id } = c.req.valid("param");
          await loop.settle(id);
          return answer(c, loop.instruct(db, id, c.req.valid("json")));
        },
      )
      // spec.md section 6.18.6: "Update from <base>" and "Undo the update". Neither pushes.
      .post("/tasks/:id/parts/:part/update", partParam, body(taskVersionInput, "Give the task version."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id, part } = c.req.valid("param");
        await loop.settle(id);
        return answer(c, await loop.update(db, id, part, c.req.valid("json")));
      })
      // get-commits.md: "Get their commits". It pushes nothing.
      .post("/tasks/:id/parts/:part/their-commits", partParam, body(taskVersionInput, "Give the task version."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id, part } = c.req.valid("param");
        await loop.settle(id);
        return answer(c, await loop.update(db, id, part, c.req.valid("json"), "branch"));
      })
      .post("/tasks/:id/parts/:part/update/undo", partParam, body(taskVersionInput, "Give the task version."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id, part } = c.req.valid("param");
        await loop.settle(id);
        return answer(c, await loop.undoUpdate(db, id, part, c.req.valid("json")));
      })
      .post("/tasks/:id/parts/:part/fix", partParam, body(taskFixInput, "Give the task version and the open points."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id, part } = c.req.valid("param");
        await loop.settle(id);
        return answer(c, loop.fixPoints(db, id, part, c.req.valid("json")));
      })
      // docs/plans/review-v2/ps6-ps7-plan.md section 3: "Send N groups to Claude" of the sorted PR comments of a task part.
      .post(
        "/tasks/:id/parts/:part/comments",
        partParam,
        body(taskCommentsInput, `Give the task version and 1 to ${MAX_REPLY_THREADS} thread IDs, each once.`),
        async (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const { id, part } = c.req.valid("param");
          await loop.settle(id);
          return answer(c, loop.comments(db, id, part, c.req.valid("json")));
        },
      )
      // jenkins-logs.md section 5, JL-1: "Let Claude find the cause", and the fix of its finding. Without a pasted log the app
      // reads the log from the CI server (JL-3). An ended request ends that read.
      .post(
        "/tasks/:id/parts/:part/ci",
        partParam,
        body(taskCiInput, `Give the task version, the PR, the build, and the end of its log, at most ${CI_PASTE_MAX} characters.`),
        async (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const { id, part } = c.req.valid("param");
          await loop.settle(id);
          return answer(c, await loop.ci(db, id, part, c.req.valid("json"), c.req.raw.signal));
        },
      )
      .post(
        "/tasks/:id/parts/:part/ci/fix",
        partParam,
        body(taskCiFixInput, "Give the task version and the step of the finding."),
        async (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const { id, part } = c.req.valid("param");
          await loop.settle(id);
          return answer(c, await loop.ciFix(db, id, part, c.req.valid("json")));
        },
      )
      // The line before a push: what stays out of it. A folder that the app cannot read gives 409, and the push says why itself.
      .get("/tasks/:id/parts/:part/uncommitted", partParam, async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id, part } = c.req.valid("param");
        if (!db.query("SELECT 1 FROM task_part WHERE id = $part AND task = $id").get({ part, id }))
          return c.json<ApiError>({ error: "Part not found." }, 404);
        try {
          return c.json<UncommittedDto>({ repos: await loop.uncommitted(db, id, part) }, 200);
        } catch (e) {
          return c.json<ApiError>({ error: `Cannot read the folder of this part: ${noUrl((e as Error).message)}` }, 409);
        }
      })
      .get("/tasks/:id/parts/:part/diff", partParam, async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { id, part } = c.req.valid("param");
        const t = taskRow(db, id);
        // spec.md section 6.20.6: a part with its own base commit diffs from it.
        const p = db.query("SELECT head, base_commit FROM task_part WHERE id = $part AND task = $id").get({ part, id }) as {
          head: string | null;
          base_commit: string | null;
        } | null;
        if (!t || !p) return c.json<ApiError>({ error: "Part not found." }, 404);
        try {
          const d = await partDiff(review.dataDir, t, p.head, p.base_commit ?? t.base_commit, taskRepos(db, t));
          return d ? c.json(d, 200) : c.json<ApiError>({ error: "This part has no commit yet." }, 409);
        } catch (e) {
          return c.json<ApiError>({ error: `Cannot read the diff: ${noUrl((e as Error).message)}` }, 502);
        }
      })
      // The run log of a task run (RunLog.tsx). GET /api/runs/:id gives 404 for it.
      .get("/tasks/:id/runs/:run", runParam, (c) => {
        const db = openDb();
        const { id, run } = c.req.valid("param");
        const d = db && review.taskRunLog(db, id, run);
        return d ? c.json(d, 200) : c.json<ApiError>({ error: "Run not found." }, 404);
      })
      // task-builder-v2.md section 7.6: file n of the ./out copy of a step, always as a download.
      .get("/tasks/:id/steps/:step/out/:n", outParam, (c) => {
        const db = openDb();
        const { id, step, n } = c.req.valid("param");
        const f = db && outFile(review.dataDir, db, id, step, n);
        if (!f) return c.json<ApiError>({ error: "File not found." }, 404);
        return new Response(Bun.file(f.path), {
          headers: { ...FILE_HEADERS, "Content-Type": "application/octet-stream", "Content-Disposition": disposition(f.name) },
        });
      })
      // spec.md section 6.16.4: the branch check of the plan screen.
      .get(
        "/tasks/:id/branch",
        idParam,
        validator("query", (v, c) => {
          const r = branchCheckInput.extend({ base: branchName.optional() }).safeParse(v);
          return r.success ? r.data : c.json<ApiError>({ error: "Invalid branch prefix." }, 400);
        }),
        async (c) => {
          const db = openDb();
          if (!db) return c.json(unconfigured, 409);
          const r = await tasks.branch(db, c.req.valid("param").id, c.req.valid("query"));
          return "name" in r ? c.json<BranchCheckDto>(r, 200) : answer(c, r);
        },
      )
      // spec.md section 6.16.3: a base change. 202 when the plan runs again.
      .put("/tasks/:id/base", idParam, body(taskBaseInput, "Give the task version and a branch name."), async (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const id = c.req.valid("param").id;
        // spec.md section 6.16.7: after the build started, only "Pick a base branch" of the pre-flight changes a base.
        const state = tasks.get(db, id)?.state;
        const built = state === "implementing" || state === "ready";
        if (built) await loop.settle(id);
        return answer(c, await (built ? loop.base(db, id, c.req.valid("json")) : tasks.base(db, id, c.req.valid("json"))));
      })
      // spec.md section 6.16.3: the base picker. One page of the branch search and the default branch.
      .get(
        "/repos/:project/:repo/branches",
        repoParam,
        validator("query", (v, c) => {
          const r = branchSearchInput.safeParse(v);
          return r.success ? r.data : c.json<ApiError>({ error: "The filter has at most 255 characters." }, 400);
        }),
        async (c) => {
          const { project, repo } = c.req.valid("param");
          let provider: Awaited<ReturnType<Settings["provider"]>>;
          try {
            provider = await opts.settings.provider();
          } catch (e) {
            return c.json<ApiError>({ error: (e as Error).message }, 502);
          }
          if (!provider) return c.json(unconfigured, 409);
          try {
            const [page, defaultBranch] = await Promise.all([
              provider.listBranches(project, repo, c.req.valid("query").filter),
              provider.defaultBranch(project, repo).catch(() => null),
            ]);
            return c.json<BranchSearchDto>({ defaultBranch, ...page }, 200);
          } catch (e) {
            return c.json<ApiError>({ error: `Cannot read the branches of ${project}/${repo}. ${noUrl((e as Error).message)}` }, 502);
          }
        },
      )
      .get("/repos/:project/:repo/task-settings", repoParam, (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { project, repo } = c.req.valid("param");
        return c.json<RepoTaskSettingsDto>(repoSettings(db, project, repo), 200);
      })
      .put("/repos/:project/:repo/task-settings", repoParam, body(repoTaskSettingsInput, "Invalid task settings."), (c) => {
        const db = openDb();
        if (!db) return c.json(unconfigured, 409);
        const { project, repo } = c.req.valid("param");
        const s = c.req.valid("json");
        if (new Set(s.commands.map((x) => x.id)).size !== s.commands.length)
          return c.json<ApiError>({ error: "Each command needs its own ID." }, 400);
        const error = saveRepoSettings(db, project, repo, s, hostsOf(originsOf(opts.settings.config())));
        if (error) return c.json<ApiError>({ error }, 400);
        return c.json<RepoTaskSettingsDto>(repoSettings(db, project, repo), 200);
      })
  );
}
