// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The form, the send, and the Log line of a repository request (docs/plans/review-v2/add-repo.md sections 3 N6 and 5.4). The clicks and the
// narrow window are in tests/e2e/task-repo-ask.e2e.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { TaskRepoListDto } from "../../src/shared/dto";
import { repoAskText, stepDetail } from "../../src/shared/task";
import { part, step, task } from "../support/task-samples";

// src/web/api.ts reads the session token from the page when it loads, so the modules load under this stub.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { RepoAskForm } = await import("../../src/web/tasks/RepoAsk");
const { LogTab } = await import("../../src/web/tasks/LogTab");
const { send } = await import("../../src/web/tasks/data");
const { askedRepo, repoAskLine, repoChoices } = await import("../../src/web/tasks/model");
if (stub) delete g.document;
console.log(`repo-ask.test.tsx imported from ${Bun.resolveSync("../../src/web/tasks/RepoAsk", import.meta.dir)}`);

const none = () => {};
const list = (...keys: string[]) => keys.map((k) => ({ project: k.split("/")[0] as string, repo: k.split("/")[1] as string }));
const LISTED = list("PROJ/app", "PROJ/lib", "PROJ/tools", "TEAM/tools");
type Props = Parameters<typeof RepoAskForm>[0];

function form(o: Partial<Props> = {}, listed: TaskRepoListDto | null = { repos: LISTED, complete: true }, found?: TaskRepoListDto) {
  const qc = new QueryClient();
  const ask = o.ask ?? { step: 4, repo: "PROJ/lib", why: "The parser is there." };
  if (listed) qc.setQueryData(["task-repos", "write"], listed);
  if (found) qc.setQueryData(["task-repos", "write", ask.repo], found);
  for (const r of LISTED)
    qc.setQueryData(["branches", r.project, r.repo, ""], {
      defaultBranch: r.repo === "lib" ? "develop" : "main",
      branches: [],
      more: false,
      filter: "",
    });
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <RepoAskForm
        runner="Claude"
        main="PROJ/app"
        branch="task/ABC-12-x"
        joined={[]}
        busy={false}
        first={null}
        sending={null}
        error={null}
        stopping={false}
        onAdd={none}
        onEdit={none}
        onStop={none}
        {...o}
        ask={ask}
      />
    </QueryClientProvider>,
  );
}
test("AC-WAR31: a repository that the task has already shows its base branch as text, and no picker", () => {
  const joined = [{ project: "PROJ", repo: "lib", baseBranch: "release" }];
  const h = form({ joined });
  expect(h).toContain("The task has this repository already, with the base branch");
  expect(h).toMatch(/font-mono">release</);
  expect(h).not.toContain("Another branch");
  expect(form({ joined: [{ project: "TEAM", repo: "lib", baseBranch: "release" }] })).not.toContain("The task has this repository already");
});

const value = (h: string, id: string) =>
  h.match(new RegExp(`<input(?=[^>]* id="${id}")[^>]*>`))?.[0].match(/ value="([^"]*)"/)?.[1] ?? null;
const REPO = "task-repo-ask-repo";
const BASE = "task-repo-ask-base";
const words = (h: string) =>
  h
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .replaceAll("&#x27;", "'");

describe("the fill of the repository field", () => {
  test("exactly one match fills it: a full name or a slug, in any case; no match and two matches leave it empty", () => {
    const at = (name: string, complete = true) => askedRepo(name, repoChoices([], LISTED), complete)?.key ?? null;
    expect([at("PROJ/lib"), at("lib"), at(" proj/LIB "), at("TEAM/tools")]).toEqual(["PROJ/lib", "PROJ/lib", "PROJ/lib", "TEAM/tools"]);
    expect([at("tools"), at("li"), at("OTHER/lib"), at("")]).toEqual([null, null, null, null]);
    // A list past the cap can miss a second "lib", so only a name with its project counts.
    expect([at("lib", false), at("PROJ/lib", false)]).toEqual([null, "PROJ/lib"]);
  });

  test("a match fills the repository and its default branch", () => {
    const h = form();
    expect([value(h, REPO), value(h, BASE)]).toEqual(["PROJ/lib", "develop"]);
    expect(h).not.toContain("found no single match");
  });

  test("no match and two matches: the field is empty, no base field shows, and the form says what the runner asked for", () => {
    for (const repo of ["PROJ/gone", "tools"]) {
      const h = form({ ask: { step: 4, repo, why: "x" } });
      expect([repo, value(h, REPO), value(h, BASE)]).toEqual([repo, "", null]);
      expect(words(h)).toContain(`Claude asked for ${repo} . The app found no single match that you can push to. Pick the repository.`);
    }
  });

  test("a list past the cap: the server search of the name decides", () => {
    const cut = { repos: list("PROJ/app"), complete: false };
    const ask = { step: 4, repo: "lib", why: "x" };
    expect(value(form({ ask }, cut), REPO)).toBe("");
    expect(value(form({ ask }, cut, { repos: list("PROJ/lib"), complete: true }), REPO)).toBe("PROJ/lib");
    expect(value(form({ ask }, cut, { repos: list("PROJ/lib", "TEAM/lib"), complete: true }), REPO)).toBe("");
  });

  test("while the list loads, the form says so and fills nothing", () => {
    const h = form({}, null);
    expect(value(h, REPO)).toBe("");
    expect(words(h)).toContain("Reading the repositories…");
  });
});

describe("the form", () => {
  test("each field has its name, and the form says where the branch goes and that no checks run", () => {
    const h = form();
    expect(h).toMatch(/<form id="task-repo-ask" aria-labelledby="task-repo-ask-title"/);
    expect(h).toMatch(new RegExp(`<label[^>]*for="${REPO}"[^>]*>Repository</label>`));
    expect(h).toMatch(new RegExp(`<label[^>]*for="${BASE}"[^>]*>Base branch<span class="sr-only"> of PROJ/lib</span></label>`));
    expect(words(h)).toContain("creates the branch task/ABC-12-x in its own copy. Nothing goes to the server until you push.");
    expect(words(h)).toContain("No checks run in this repository, only in PROJ/app .");
  });

  test("the reason is plain text", () => {
    const h = form({ ask: { step: 4, repo: "PROJ/lib", why: '<img src=x onerror="alert(1)"> **now**' } });
    expect(h).not.toContain("<img");
    expect(h).toContain("Claude&#x27;s reason: &lt;img src=x onerror=&quot;alert(1)&quot;&gt; **now**");
    expect(words(form({ ask: { step: 4, repo: "PROJ/lib", why: "" } }))).toContain("Claude's reason: None given.");
  });

  test("during the add, the fields are off, the live line names the repository, and Stop stays on", () => {
    const sending = { add: { project: "PROJ", repo: "lib" } };
    const h = form({ busy: true, sending, error: "Old error." });
    expect(h).toMatch(/<fieldset disabled=""/);
    expect(h).toMatch(/<p role="status"[^>]*>Adding PROJ\/lib\. The first copy of a repository can take some minutes\.<\/p>/);
    expect(h).toMatch(/<button(?![^>]* disabled="")[^>]*>Stop<\/button>/);
    expect(h).not.toContain("Old error.");
    expect(form({ busy: true, sending, stopping: true })).toMatch(/<button[^>]* disabled=""[^>]*>Stop<\/button>/);
    expect(form()).not.toMatch(/<fieldset disabled|>Stop</);
  });

  test("the refusal shows that it runs", () => {
    const h = form({ busy: true, sending: { add: null } });
    expect(h).toMatch(/<p role="status"[^>]*>Going on without PROJ\/lib…<\/p>/);
    expect(h).toMatch(/<fieldset disabled=""/);
  });

  test("an error of the server shows at the form, and the fields are on again", () => {
    const error = "The token cannot push to PROJ/lib. Give it Repository write in Bitbucket, then try again.";
    const h = form({ error });
    expect(h).toMatch(/<p role="alert"/);
    expect(words(h)).toContain(error);
    expect(h).not.toMatch(/<fieldset disabled/);
  });
});

describe("the send", () => {
  const real = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = real;
  });
  test("the add names the repository and the base, and the refusal names the step only", async () => {
    const calls: unknown[] = [];
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push([init?.method, new URL(String(url), "http://127.0.0.1").pathname, JSON.parse(String(init?.body))]);
      return Response.json(task(), { status: 202 });
    }) as typeof fetch;
    const t = task({ id: 6, version: 9 });
    await send(t, { kind: "repo-ask", step: 4, add: { project: "PROJ", repo: "lib", base: "develop" } });
    await send(t, { kind: "repo-ask", step: 4, add: { project: "PROJ", repo: "lib" } });
    await send(t, { kind: "repo-ask", step: 4, add: null });
    const add = { version: 9, step: 4, choice: "add", project: "PROJ", repo: "lib" };
    expect(calls).toEqual([
      ["POST", "/api/tasks/6/repo-ask", { ...add, base: "develop" }],
      ["POST", "/api/tasks/6/repo-ask", add],
      ["POST", "/api/tasks/6/repo-ask", { version: 9, step: 4, choice: "refuse" }],
    ]);
  });
});

describe("the Log tab", () => {
  const ask = { repo: "PROJ/lib", why: "The <b>parser</b> is there." };
  test("the line gives the request and its outcome, also for another repository", () => {
    const line = (o: object) => repoAskLine({ ...ask, state: "added", ...o }, "Claude");
    expect(line({ state: "open" })).toBe("Claude asked for PROJ/lib.");
    expect(line({ state: "refused" })).toBe("Claude asked for PROJ/lib. You went on without it.");
    expect(line({ project: "PROJ", slug: "lib" })).toBe("Claude asked for PROJ/lib. You added it.");
    expect(line({ repo: "Lib", project: "PROJ", slug: "lib" })).toBe("Claude asked for Lib. You added it.");
    expect(line({ project: "PROJ", slug: "tools" })).toBe("Claude asked for PROJ/lib. You added PROJ/tools instead.");
  });

  test("the row of the run shows the line and the reason as text, and keeps its Run log", () => {
    const row = step({ id: 4, kind: "implement", run: 8, detail: stepDetail.parse({ repoAsk: { ...ask, state: "refused" } }) });
    const t = task({
      state: "implementing",
      parts: [part()],
      steps: [row],
      blocked: { kind: "repo", step: 4, text: repoAskText("PROJ/lib") },
    });
    const h = renderToStaticMarkup(<LogTab t={t} runner="Claude" onRunLog={none} />);
    expect(h).toContain('data-repo-ask="refused"');
    expect(h).toContain("Claude&#x27;s reason: The &lt;b&gt;parser&lt;/b&gt; is there.");
    expect(h).toMatch(/Run log<\/button>/);
  });
});

test("AC-PRG230: a part that takes no repository shows the reason of Claude and no field that works", () => {
  const h = form({ ended: true });
  expect(h).toContain("The parser is there.");
  expect(h).toMatch(/<fieldset[^>]*hidden=""[^>]*disabled=""/);
  expect(h).toMatch(/<div hidden=""[^>]*><p[^>]*>The app copies this repository/);
  expect(form()).not.toContain('hidden=""');
});
