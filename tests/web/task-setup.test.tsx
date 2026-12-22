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

// src/web/api.ts reads the session token from the page when it loads, so the module loads under this stub.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { TaskView } = await import("../../src/web/tasks/TaskView");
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

const part = {
  id: 7,
  ord: 1,
  kind: "single",
  title: "Trim spaces",
  branch: "feature/ABC-12-trim",
  baseBranch: "main",
  pr: null,
  remotePr: null,
  state: "self_reviewed",
  head: HASH,
  pushed: null,
  lines: 80,
  prState: null,
  waiting: [],
  build: null,
  keys: [],
  bases: [],
  blocked: null,
  comments: null,
};
const task = (o: object = {}): TaskDto =>
  ({
    id: 1,
    project: "PROJ",
    repo: "app",
    key: "ABC-12",
    title: "Trim spaces in user names",
    state: "implementing",
    size: "small",
    blocked: null,
    queued: 0,
    version: 3,
    updatedAt: 1,
    createdAt: 1,
    closedFrom: null,
    progress: {
      planReady: false,
      checking: false,
      part: 1,
      parts: 1,
      waits: [],
      working: false,
      merged: false,
      building: [],
      held: 0,
      checklist: 0,
      spec: null,
    },
    interview: null,
    plan: null,
    strip: { steps: ["Questions", "Plan", "Build", "Done"], current: 2 },
    profile: "general",
    workflow: "Lead and agents",
    note: "Use tabs.",
    targetBranch: "main",
    titleFormat: "{key}: {title}",
    settings: {},
    docs: null,
    parts: [part],
    repos: [],
    prs: [],
    questions: [],
    advice: [],
    sorts: [],
    assumptions: [],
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
    reviewers: [],
    points: [],
    working: false,
    attachments: [],
    files: [],
    bases: [],
    subtasks: null,
    issueStatus: null,
    shell: { mode: "allowlist", allow: [], bashTimeoutSec: 600, warned: false, checks: 0 },
    allowAsk: null,
    commandAsk: null,
    commandFind: { run: null, ask: null, last: null },
    capabilities: [],
    external: [],
    commands: [],
    ...o,
  }) as unknown as TaskDto;

function html(o: object = {}) {
  const client = new QueryClient();
  client.setQueryData(["task", 1], task(o));
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TaskView id={1} meta={meta} at={null} onPr={() => {}} onSection={() => {}} />
    </QueryClientProvider>,
  );
}
const header = (h: string) => h.slice(0, h.indexOf("</header>"));
const fold = (h: string) => header(h).slice(header(h).indexOf("<details data-task-setup"));
const summary = (h: string) => fold(h).slice(0, fold(h).indexOf("</summary>"));

describe("the Task view shows the status first", () => {
  // build-record.md section 15.8.
  test("comments that wait for the push have one line under the status, and the status names it", () => {
    // The group with Fix has the button beside the push, so the new comments keep a line.
    const draft = { id: 9, revision: 0, body: "B", status: "new", payload: {} };
    const x = {
      thread: 3,
      last: 3,
      state: "choose",
      post: null,
      back: null,
      comment: null,
      place: "src/a.ts:3",
      judgement: "valid",
      draft,
    };
    const group = { key: "1:1", n: 1, threads: [x] };
    const comments = [{ pr: 5, project: "PROJ", repo: "app", prId: 7, head: null, sort: null, groups: [group], fresh: [1, 2] }];
    const open = { ...part, lower: null, state: "pr_open", pr: 5, remotePr: 7, prState: "OPEN", pushed: SUB, comments };
    const h = header(html({ state: "ready", needsBase: null, parts: [open] }));
    expect(h).toContain("2 comments on the PR wait for you. You can sort them after the push.</p>");
    expect(h).toMatch(/<p id="task-status"[^>]* aria-describedby="task-comments-line"/);
    expect(h).toContain("Send 1 group to Claude</button>");
    // The push went out: the sort is the main button, so the line goes away.
    const only = [{ ...comments[0], groups: [] }];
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
