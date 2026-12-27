// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/ui-polish-design.md section 5: the Task view shows the status and the main button first, the settings of the task are in
// the closed fold "Task setup", and a commit note is a short link. Static markup.
import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { MetaDto, TaskDto } from "../../src/shared/dto";
import { stepDetail } from "../../src/shared/task";
import * as model from "../../src/web/tasks/model";
import { prComments, part as samplePart, task as sampleTask, thread } from "../support/task-samples";

// src/web/api.ts reads the session token from the page when it loads, so the module loads under this stub.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { TaskView } = await import("../../src/web/tasks/TaskView");
const { ApiError, read } = await import("../../src/web/shell/data");
if (stub) delete g.document;

console.log(`task-setup.test.tsx imported from ${Bun.resolveSync("../../src/web/tasks/TaskView", import.meta.dir)}`);

const HASH = "1a2b3c4".padEnd(40, "0");
const SUB = "5d6e7f8".padEnd(40, "0");
const meta = {
  runner: { short: "Claude" },
  forge: { name: "Bitbucket" },
  context: [],
  profiles: [{ id: "general", name: "General", kind: "review" }],
} as unknown as MetaDto;

const part = samplePart({
  title: "Trim spaces",
  branch: "feature/ABC-12-trim",
  state: "self_reviewed",
  head: HASH,
});
const task = (o: Partial<TaskDto> = {}) =>
  sampleTask({
    repo: "app",
    state: "implementing",
    size: "small",
    strip: { steps: ["Questions", "Plan", "Build", "Done"], current: 2 },
    workflow: "Lead and agents",
    note: "Use tabs.",
    parts: [part],
    steps: [
      {
        id: 9,
        kind: "commit",
        part: 7,
        ord: 9,
        run: null,
        state: "ok",
        attempt: 1,
        item: "build",
        startedAt: 1,
        endedAt: 2,
        detail: stepDetail.parse({ notes: [`Commit ${HASH}`, `Commit ${SUB} in PROJ/lib`, "The commit has no test."] }),
      },
    ],
    ...o,
  });

function html(o: Partial<TaskDto> = {}, client = new QueryClient(), at: model.TaskAt | null = null) {
  client.setQueryData(["task", 1], task(o));
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TaskView id={1} meta={meta} at={at} onPr={() => {}} onSection={() => {}} />
    </QueryClientProvider>,
  );
}
const header = (h: string) => h.slice(0, h.indexOf("</header>"));
const fold = (h: string) => header(h).slice(header(h).indexOf("<details data-task-setup"));
const summary = (h: string) => fold(h).slice(0, fold(h).indexOf("</summary>"));

describe("the answer to a repository request (add-repo.md section 5.3)", () => {
  // The user opens another task during the add and comes back: the view mounts again.
  const asks = {
    parts: [{ ...part, state: "implementing" as const }],
    blocked: { kind: "repo" as const, step: 9, text: "Needs you: Claude needs another repository: PROJ/lib." },
    repoAsk: { step: 9, repo: "PROJ/lib", why: "x" },
  };
  const sent = (step: number, mutationFn: () => Promise<unknown>) => {
    const client = new QueryClient();
    const m = client.getMutationCache().build(client, { mutationKey: ["repo-ask", 1], mutationFn });
    return {
      client,
      done: m.execute({ kind: "repo-ask", step, add: { project: "PROJ", repo: "tools", base: "dev" } } as never).catch(() => {}),
    };
  };
  const refuse = () => Promise.reject(new ApiError(409, "The token cannot push to PROJ/tools."));

  test("a new mount keeps the error of the server, beside the repository and the base that the user sent", async () => {
    const { client, done } = sent(9, refuse);
    await done;
    const h = html(asks, client);
    expect(h).toMatch(/<p role="alert"[^>]*>.*The token cannot push to PROJ\/tools\./);
    expect(h).toMatch(/<input(?=[^>]* id="task-repo-ask-repo")[^>]* value="PROJ\/tools"/);
    expect(h).toMatch(/<input(?=[^>]* id="task-repo-ask-base")[^>]* value="dev"/);
  });
  test("a new mount shows the running add, with its buttons off", () => {
    const h = html(asks, sent(9, () => new Promise(() => {})).client);
    expect(h).toContain("Adding PROJ/tools.");
    expect(h).toMatch(/<button[^>]* disabled=""[^>]*>Add the repository</);
  });
  test("the error of an earlier request does not show", async () => {
    const { client, done } = sent(4, refuse);
    await done;
    expect(html(asks, client)).not.toContain("cannot push");
  });
  test("the form names the branch of the sub-task that asked, also while the user looks at another one", () => {
    const parts = [
      { ...part, keys: ["ABC-11"], state: "implementing" as const },
      { ...part, id: 8, ord: 2, keys: ["ABC-12"], branch: "feature/ABC-12-other", state: "self_reviewed" as const },
    ];
    const h = html({ ...asks, parts, subtasks: [] }, new QueryClient(), { part: 8, pr: 1, by: null });
    const form = h.slice(h.indexOf("creates the branch"));
    expect(form.slice(0, 300)).toContain("feature/ABC-12-trim");
    expect(form.slice(0, 300)).not.toContain("feature/ABC-12-other");
  });
});

describe("the answer to an allow request or to a command proposal", () => {
  const PROPOSAL = {
    n: 0,
    id: "test",
    repo: null,
    name: "Unit tests",
    kind: "test",
    old: null,
    argv: ["bun", "test"],
    timeoutSec: 600,
    why: "",
    stale: false,
  };
  const building = { parts: [{ ...part, state: "implementing" as const }] };
  const asks = {
    allow: {
      ...building,
      blocked: { kind: "allow" as const, step: 9, text: "Needs you: Claude asks to allow a command." },
      allowAsk: { step: 9, requests: [{ pattern: "bun *", command: "bun x", reason: "" }], warning: false },
    },
    commands: {
      ...building,
      blocked: { kind: "command" as const, step: 9, text: "Needs you: Claude proposes a command." },
      commandAsk: { step: 9, proposals: [PROPOSAL] },
    },
  } as unknown as Record<"allow" | "commands", Partial<TaskDto>>;
  const sent = (kind: string, step: number, mutationFn: () => Promise<unknown>) => {
    const client = new QueryClient();
    const m = client.getMutationCache().build(client, { mutationKey: ["step-answer", 1], mutationFn });
    return { client, done: m.execute({ kind, step, decisions: [] } as never).catch(() => {}) };
  };
  const refuse = () => Promise.reject(new ApiError(409, "The plan does not allow it."));

  test.each(["allow", "commands"] as const)("%s: a new mount keeps the error of its own step only", async (kind) => {
    const now = sent(kind, 9, refuse);
    await now.done;
    expect(html(asks[kind], now.client)).toMatch(/role="alert"[^>]*>(<[^>]*>)*The plan does not allow it\./);
    const old = sent(kind, 4, refuse);
    await old.done;
    expect(html(asks[kind], old.client)).not.toContain("does not allow it");
    expect(html(asks[kind], sent(kind, 9, () => new Promise(() => {})).client)).toMatch(
      /data-primary[^>]* disabled=""|disabled=""[^>]* data-primary/,
    );
  });
});

describe("the Task view shows the status first", () => {
  // build-record.md section 15.8.
  test("comments that wait for the push have one line under the status, and the status names it", () => {
    // The group with Fix has the button beside the push, so the new comments keep a line.
    const group = { key: "1:1", n: 1, threads: [thread(3, { judgement: "valid" })] };
    const comments = prComments({ groups: [group], fresh: [1, 2] });
    const open = { ...part, state: "pr_open" as const, pr: 5, remotePr: 7, prState: "OPEN", pushed: SUB, comments: [comments] };
    const h = header(html({ state: "ready", needsBase: null, parts: [open] }));
    expect(h).toContain("2 comments on the PR wait for you. You can sort them after the push.</p>");
    expect(h).toMatch(/<p id="task-status"[^>]* aria-describedby="task-comments-line"/);
    expect(h).toContain("Send 1 group to Claude</button>");
    // The push went out: the sort is the main button, so the line goes away.
    const only = [{ ...comments, groups: [] }];
    const sort = header(html({ state: "ready", needsBase: null, parts: [{ ...open, pushed: HASH, comments: only }] }));
    expect(sort).toContain("Sort the comments</button>");
    expect(sort).not.toContain("task-comments-line");
  });

  test("the order is title, status, main button, More, step strip, and the closed fold", () => {
    const h = header(html());
    const at = ["<h2", 'id="task-status"', "data-primary", "More actions", 'aria-label="Steps"', "data-task-setup"].map((x) =>
      h.indexOf(x),
    );
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(h.match(/data-primary/g)).toHaveLength(1);
    expect(h).toMatch(/<details data-task-setup="true" class="[^"]*">/);
  });

  test("the fold holds the profile, the workflow, the allowlist, the settings link, and the note, each one time", () => {
    const h = html();
    for (const x of [
      "Profile: General",
      "Workflow: Lead and agents",
      "Commands: allowlist, 0 patterns",
      "Repository settings",
      "Edit the note",
    ]) {
      expect(fold(h)).toContain(x);
      expect(h.split(x)).toHaveLength(2);
    }
  });

  test("the closed fold names a note, and a mode without the allowlist shows outside", () => {
    expect(summary(html())).toContain("has a note");
    expect(summary(html({ note: null }))).not.toContain("has a note");
    expect(fold(html({ note: null }))).toContain("Add a note for Claude");
    const h = html({ shell: { mode: "unrestricted", allow: [], bashTimeoutSec: 600, warned: true, checks: 0 } });
    expect(h.split("Commands: unrestricted")).toHaveLength(2);
    expect(fold(h)).not.toContain("Commands:");
    expect(h.indexOf("Commands: unrestricted")).toBeLessThan(h.indexOf('id="task-status"'));
  });
});

describe("the commit note", () => {
  test("commitNote reads the stored text only", () => {
    expect(model.commitNote(`Commit ${HASH}`)).toEqual({ hash: HASH, repo: null });
    expect(model.commitNote(`Commit ${SUB} in PROJ/lib`)).toEqual({ hash: SUB, repo: "PROJ/lib" });
    for (const x of ["Commit 1a2b3c4", `See Commit ${HASH}`, `Commit ${HASH} is new`, "The commit has no test."])
      expect(model.commitNote(x)).toBeNull();
  });

  test("the box shows a short link with the full hash in its title, and plain text without a head", () => {
    const h = html();
    expect(h).toMatch(new RegExp(`<button[^>]*title="${HASH}"[^>]*>Commit 1a2b3c4<span class="sr-only">, show the diff</span></button>`));
    expect(h).toContain("Commit 5d6e7f8");
    expect(h).toContain(" in PROJ/lib</span>");
    expect(h).toContain("<li>The commit has no test.</li>");
    expect(html({ parts: [{ ...part, head: null }] })).toContain(`<li>Commit ${HASH}</li>`);
  });
});

test("a refused plan approval names the field that gets the focus; another refusal names none", async () => {
  const refusal = (body: string) => read(new Response(body, { status: 409 })).catch((e: unknown) => e);
  const branch = await refusal(JSON.stringify({ error: "The server has the branch feature.", field: "branch" }));
  expect(branch).toBeInstanceOf(ApiError);
  expect(branch).toMatchObject({ message: "The server has the branch feature.", field: "branch", stale: false });
  expect(await refusal(JSON.stringify({ error: "The task changed." }))).toMatchObject({ message: "The task changed.", field: undefined });
  expect(await refusal("no JSON")).toMatchObject({ message: "no JSON", field: undefined });
});
