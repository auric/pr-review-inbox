// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The server needs it for the task notifications (src/server/tasks/notify.ts), so it is shared.
import type {
  BuildDto,
  CommentState,
  PartWait,
  PartWaitKind,
  ReviewItemDto,
  StartWait,
  TaskPartDto,
  TaskPrDto,
  TaskRowDto,
  TaskStepDto,
} from "./dto";
import { plural } from "./outcome";
import type { ReplyPayload } from "./review";
import { BUILT_PARTS, type PartState, type TaskEnd } from "./task";

// ps5-plan.md D4: what the open step row of a part does. The DTO has no stored value for it, so it follows from the step kind and item.
// null: no build work, such as the interview, the plan, a push, or a PR.
export type RowPhase =
  | "building"
  | "following"
  | "judging"
  | "fixing"
  | "setup"
  | "baseline"
  | "checking"
  | "critic"
  | "reviewing"
  | "updating"
  | "resolving";
export function rowPhase(s: Pick<TaskStepDto, "kind" | "item">): RowPhase | null {
  switch (s.kind) {
    case "implement":
    case "tests":
      return "building";
    case "fix":
      // fix-setup-checks.md section 6.1: GO takes a waiting repair row to following.
      if (s.item === "points" || s.item === "pushback" || s.item === "repair") return "following";
      return s.item === "review" || s.item === "critic" ? "judging" : "fixing";
    case "instruct":
    // jenkins-logs.md section 4: a look at a red build. No other row has this kind.
    case "question":
      return "following";
    case "check":
      return s.item === "setup" ? "setup" : s.item === "base" ? "baseline" : "checking";
    case "commit":
      return "checking";
    case "review":
      return s.item === "critic" ? "critic" : "reviewing";
    case "update":
      return "updating";
    case "resolve":
      return "resolving";
    default:
      return null;
  }
}

// part-session.md section 9.7, invariant 8: the open row that gives the phase of a part. Absent part: of the task. steps: newest first,
// as TaskDto.steps. A waiting message (ps4-plan.md WP-7) beside another open row gives no phase. An update row beside its resolve or
// check row (WP-5) gives none too.
export function phaseRow<T extends Pick<TaskStepDto, "kind" | "state" | "part">>(steps: readonly T[], part?: number): T | null {
  const open = steps.filter((s) => (s.state === "running" || s.state === "waiting") && (part === undefined || s.part === part));
  const runs = open.filter((s) => s.kind !== "instruct" || s.state !== "waiting");
  const rows = runs.length ? runs : open;
  return rows.find((s) => s.kind !== "update") ?? rows[0] ?? null;
}

// ---------- The wait of a part with a PR (spec.md section 6.12, the part wait table) ----------

type PrFacts = Pick<
  TaskPrDto,
  "id" | "taskRepo" | "path" | "role" | "state" | "remotePr" | "pointer" | "head" | "pushed" | "same" | "landed" | "again" | "earlier"
>;
// The facts of one part. The Task view takes them from TaskPartDto, and the server from its rows (tasks.ts partWaits).
export type PartFacts = Pick<
  TaskPartDto,
  "id" | "ord" | "kind" | "state" | "adopted" | "head" | "pushed" | "prState" | "bases" | "hold"
> & {
  // The part holds a reason, or a step of it waits or runs.
  busy: boolean;
  // The lower part merged, and a base check told how.
  lower: boolean;
  // The PR rows of the part (TaskDto.prs).
  prs: readonly (PrFacts & Pick<TaskPrDto, "build">)[];
  // Claude asked for the newest base (TaskDto.needsBase).
  asked: boolean;
  comments: readonly SortFacts[] | null;
  build: Pick<BuildDto, "state" | "head"> | null;
  // Another part of the task did not start yet, so a declined PR of another repository can hold it.
  above?: boolean;
};

type ThreadFacts = { state: CommentState; draft: Pick<ReviewItemDto, "body" | "payload"> };
type SortFacts = {
  sort: { state: "running" | "failed" } | null;
  fresh: readonly number[];
  groups: readonly { threads: readonly ThreadFacts[] }[];
};

// docs/plans/review-v2/task-comments.md section 3.4: the user decides on this thread. A group holds only such threads, or one other.
export const takesChoice = (t: { state: CommentState }) => t.state === "choose" || t.state === "again" || t.state === "decide";
export const openGroups = <G extends SortFacts["groups"][number]>(c: { groups: readonly G[] }): G[] =>
  c.groups.filter((g) => g.threads.some(takesChoice));
// A comment run works on the thread, or its fix waits for the commit.
export const atWork = (t: { state: CommentState }) => t.state === "claude";
// A draft without text and without the resolve tick posts nothing (publish/plan.ts).
export const hasPost = (t: Pick<ThreadFacts, "draft">) =>
  t.draft.body.trim() !== "" || (t.draft.payload as ReplyPayload).resolveTick === true;
// task-comments.md section 3.4: this reply waits only for the post.
export const toPost = (t: ThreadFacts) => t.state === "failed" || (t.state === "ready" && hasPost(t));
// task-comments.md section 3.3: a sort runs on one of the PRs. A PR has one reply run at a time.
export const sortRuns = (comments: readonly SortFacts[]) => comments.some((c) => c.sort?.state === "running");
// build-record.md section 15.2, state Waiting: the PRs that "Sort the comments" sorts, submodules first.
export const unsorted = <T extends SortFacts>(comments: readonly T[]): T[] =>
  comments.filter((c) => c.fresh.length > 0 && c.sort?.state !== "running");
// build-record.md section 15.6: the sums over the PRs of a part. fresh: only of the PRs that wait for a sort.
export const commentSums = (comments: readonly SortFacts[]) => ({
  replies: comments.reduce((n, c) => n + c.groups.flatMap((g) => g.threads.filter(toPost)).length, 0),
  groups: comments.reduce((n, c) => n + openGroups(c).length, 0),
  fresh: unsorted(comments).reduce((n, c) => n + c.fresh.length, 0),
});

// no-main-pr.md rule 2: the repository gets no push and no PR, because it has no change. A submodule still goes out, because the push of its
// parent waits for it.
export const noChange = (r: Pick<TaskPrDto, "role" | "remotePr" | "same">) => !!r.same && r.remotePr === null && r.role !== "submodule";

// The PR rows that did not open, and the merged submodule PR whose parent still points at the task branch commit. One row is no list. A
// main repository at its base commit has no pointer to move. With landed, the target has the pointer to the task branch commit too.
export const failedPrs = <T extends PrFacts>(rows: readonly T[]): T[] =>
  rows.length > 1 ? rows.filter((r) => r.state === "failed" && r.remotePr === null && !noChange(r)) : [];
export const pointerRow = <T extends PrFacts>(rows: readonly T[]): T | null =>
  rows.length > 1 && !rows.some((r) => r.role === "main" && noChange(r) && !r.landed)
    ? (rows.find((r) => r.id !== null && r.role === "submodule" && otherState(r) === "merged" && r.pointer === "task_branch") ?? null)
    : null;

export const ahead = (r: Pick<TaskPrDto, "head" | "pushed">) => !!r.pushed && !!r.head && r.head !== r.pushed;

// add-repo.md section 12.4: another repository of a part, from its stored row. late: commits and no PR. ahead: the PR is open, and commits
// are not on the server. library-again.md section 3, again: the PR merged, and new commits are in no PR. It lasts until the next base check.
export type OtherState = "none" | "late" | "ahead" | "open" | "again" | "merged" | "declined";
export function otherState(r: Pick<TaskPrDto, "state" | "remotePr" | "head" | "pushed" | "same" | "again">): OtherState {
  if (r.again) return "again";
  if (r.state === "merged" || r.state === "declined") return r.state;
  if (r.remotePr === null) return r.head !== null && !r.same ? "late" : "none";
  return ahead(r) ? "ahead" : "open";
}
// add-repo.md section 12.2: after the main PR merged, these repositories keep the task open.
const GOES_ON: ReadonlySet<OtherState> = new Set<OtherState>(["late", "ahead", "open", "again"]);
export const otherOpen = (rows: readonly PrFacts[]): boolean => rows.some((r) => r.role !== "main" && GOES_ON.has(otherState(r)));

// The other repositories with a declined PR and a change. A change that Claude took back counts until the push of the parent, because the
// parent on the server still points at the declined commit.
export const declinedOthers = <T extends PrFacts>(rows: readonly T[]): T[] => {
  const main = rows.some((r) => r.role === "main" && ahead(r));
  return rows.filter((r) => r.role !== "main" && r.state === "declined" && (!r.same || (r.role === "submodule" && main && ahead(r))));
};

// docs/plans/review-v2/large-repos.md table 7.3, rows 4 to 6: the other repository of a part that holds each part on top of it. open: its change
// is not in the base branch there. declined, pointer: only while the part lives, because the parent of an ended part takes no commit.
export type RepoHold = { kind: Exclude<StartWait, "review">; repo: string };
export function repoHold(state: PartState, rows: readonly (PrFacts & Pick<TaskPrDto, "project" | "repo">)[]): RepoHold | null {
  if (state === "abandoned") return null;
  const others = rows.filter((r) => r.role !== "main");
  const at = (kind: RepoHold["kind"], r: (typeof rows)[number] | null | undefined) => (r ? { kind, repo: `${r.project}/${r.repo}` } : null);
  const open = at(
    "open",
    others.find((r) => GOES_ON.has(otherState(r))),
  );
  if (open || state === "merged") return open;
  // The parent points at a commit of a branch of somebody else, which starts no round (library-again.md section 4).
  const stray = others.find((r) => r.state === "merged" && r.pointer === "merged_commit" && !r.same);
  return at("declined", declinedOthers(rows)[0]) ?? at("pointer", pointerRow(rows)) ?? at("open", stray);
}

// The repositories with commits and no PR, after the first PR of a part opened (add-repo.md, WAR-4). no-main-pr.md rule 7: also the main one.
// That first PR can be a merged one from before the current round (TaskPrDto.earlier).
export const latePrs = <T extends PrFacts>(rows: readonly T[]): T[] =>
  rows.some((r) => r.remotePr !== null || r.earlier) ? rows.filter((r) => otherState(r) === "late") : [];
// The part can open a PR for this row. A merged part takes nothing for its main repository.
export const takesPr = (part: Pick<TaskPartDto, "state">, r: Pick<TaskPrDto, "role">) =>
  BUILT_PARTS.has(part.state) || (part.state === "merged" && r.role !== "main");

// A commit of an added repository moves no head of the main repository, so each row with a live PR counts. An update can move the head of
// a main repository without a change, and the server refuses its push.
const unpushed = (p: Pick<PartFacts, "head" | "pushed" | "prs">) =>
  (ahead(p) && !p.prs.some((r) => r.role === "main" && noChange(r))) ||
  (p.prs.length > 1 && p.prs.some((r) => ahead(r) && r.remotePr !== null && r.state !== "merged" && r.state !== "declined"));

// The submodules below parents with new commits, which go to the server before the push of their parent. A merged or declined PR takes no
// push, except the commits after the merge that the parent points at. The server pushes these rows, and the Task view names them before the
// click.
type PushRow = Pick<TaskPrDto, "role" | "path" | "state" | "head" | "pushed" | "pointer" | "again">;
export const childPushes = <T extends PushRow>(rows: readonly T[], parents: readonly PushRow[]): T[] =>
  rows.filter(
    (r) =>
      r.role === "submodule" &&
      r.head !== null &&
      r.head !== r.pushed &&
      (r.state !== "merged" || (r.again && r.pointer === "merged_commit")) &&
      r.state !== "declined" &&
      !parents.includes(r) &&
      parents.some((p) => p.role === "main" || (p.path !== null && r.path?.startsWith(`${p.path}/`))),
  );

// library-again.md section 4: the open main PR whose new commits go out in the same click as the next PR of a library. A repository of the part
// that has no PR and is not in the click holds them, because the main commits can point at its commit.
export const mainPush = <T extends PrFacts>(rows: readonly T[], click: readonly T[]): T | undefined =>
  click.some((r) => r.earlier)
    ? rows.find(
        (r) =>
          r.role === "main" &&
          r.state === "pr_open" &&
          ahead(r) &&
          childPushes(rows, [r]).every((c) => c.remotePr !== null || click.includes(c)),
      )
    : undefined;

// jenkins-logs.md section 2: the PRs of the other repositories of a part whose builds count.
export const openSubPrs = <T extends Pick<TaskPrDto, "role" | "state" | "remotePr">>(rows: readonly T[]): T[] =>
  rows.filter((r) => r.role !== "main" && r.remotePr !== null && r.state !== "merged" && r.state !== "declined");

// get-commits.md section 5: the repositories whose task branch on the server has commits that the task does not have.
export const theirBases = <T extends Pick<TaskPartDto, "bases">["bases"][number]>(bases: readonly T[]) =>
  bases.filter((b): b is T & { theirs: NonNullable<T["theirs"]> } => b.theirs !== undefined);

// The first match of the table. The kind "theirs" takes the place of each wait whose push the server would refuse now. The Task view
// shows its main button from the same result, so the row never contradicts it.
export function partWait(p: PartFacts): PartWait | null {
  const wait = (kind: PartWaitKind, n: number | null = null, head: string | null = null): PartWait => ({ part: p.id, kind, n, head });
  if (p.busy || p.state === "planned" || p.state === "implementing" || p.state === "abandoned") return null;
  const late = latePrs(p.prs);
  if (p.state === "merged") {
    if (late.length) return wait("late-pr", late.length);
    if (p.prs.some((r) => r.role !== "main" && otherState(r) === "ahead")) return wait("push");
    return p.hold?.kind === "uncommitted" ? wait("uncommitted") : null;
  }
  // merged-below.md: a tracked part whose PR merged without reaching the target is declined too, and its PR is not.
  if (p.state === "declined" && p.prState === "MERGED") return p.adopted ? wait("lower") : null;
  // n: the rewritten branches. The server then refuses "Get their commits" for every repository (AC-PRG178).
  const theirs = () => wait("theirs", p.bases.filter((b) => b.rewrote).length || null);
  // A part without a main PR can hold on after a declined PR merged later. With unread, the app tries again by itself.
  const held = () => (p.hold?.kind === "uncommitted" ? wait("uncommitted") : p.hold?.kind === "theirs" ? theirs() : null);
  if (p.state === "declined" && p.hold) return held();
  if (p.state === "declined" || p.prState === "DECLINED") return wait(p.kind === "spec" ? "spec-declined" : "declined");
  if (p.adopted || p.prState === "MERGED") return null;
  const their = new Set(p.bases.filter((b) => b.theirs || b.rewrote).map((b) => b.taskRepo));
  // A click on some rows pushes them, the main repository after the next PR of a library (mainPush), and the changed submodules below them.
  const refused = (rows: readonly PrFacts[]) => {
    const main = mainPush(p.prs, rows);
    const all = main ? [...rows, main] : rows;
    return [...all, ...childPushes(p.prs, all)].some((r) => their.has(r.taskRepo));
  };
  if (p.lower) return their.size && unpushed(p) ? theirs() : wait("lower");
  // AC-PRG165: the server refuses each push of the part before this update.
  if (p.bases.some((b) => b.changed)) return wait("base");
  const failed = failedPrs(p.prs);
  if (failed.length) return refused(failed) ? theirs() : wait("open-failed", failed.length);
  // The click reads the branch of each open PR on the server (pr.ts pointer).
  if (pointerRow(p.prs)) return refused(p.prs.filter((r) => r.role === "main" || r.state !== "merged")) ? theirs() : wait("pointer");
  if (p.state === "self_reviewed") return their.size ? theirs() : wait(p.prs.length && p.prs.every(noChange) ? "no-change" : "open-pr");
  // The server reports the old conflict until the push of the update, so the push comes first.
  if (p.bases.some((b) => b.conflicted) && !unpushed(p)) return their.size ? theirs() : wait("conflicts");
  if (p.asked && p.bases.some((b) => b.newCommits > 0)) return wait("asked");
  // Before the push: the main commit can move the pin of a late submodule.
  if (late.length) return refused(late) ? theirs() : wait("late-pr", late.length);
  // library-again.md section 3: the server refuses the push of the parent until the next base check, which the app does by itself.
  if (unpushed(p) && !p.prs.some((r) => r.role === "submodule" && r.again)) return their.size ? theirs() : wait("push");
  if (p.hold) return held();
  const c = commentSums(p.comments ?? []);
  if (c.groups) return wait("sorted", c.groups);
  if (c.replies) return wait("replies", c.replies);
  if (c.fresh) return wait("comments", c.fresh);
  // Nothing to do until the sort ends.
  if (sortRuns(p.comments ?? [])) return null;
  const red = [p, ...openSubPrs(p.prs)].find((x) => x.build?.state === "failed")?.build;
  if (p.kind !== "spec" && red) return wait("build", null, red.head);
  if (p.state === "changes_requested") return wait("changes");
  if (p.above && declinedOthers(p.prs).length) return wait("other-declined");
  return null;
}

// The waits of the parts in the order of the default focus: a part that is ready for its PR click, a part whose lower part merged, then
// the part order.
export function partWaits(parts: readonly PartFacts[]): PartWait[] {
  const rank = (p: PartFacts, w: PartWait) => (w.kind === "lower" ? 1 : p.state === "self_reviewed" ? 0 : 2);
  return parts
    .flatMap((p) => {
      const w = partWait(p);
      return w ? [{ w, rank: rank(p, w), ord: p.ord }] : [];
    })
    .sort((a, b) => a.rank - b.rank || a.ord - b.ord)
    .map((x) => x.w);
}

const PART_NEEDS: Record<PartWaitKind, (n: number) => string> = {
  declined: () => "the PR was declined",
  "spec-declined": () => "the spec PR is declined",
  lower: () => "move a part to its new base",
  "open-failed": (n) => (n === 1 ? "a PR did not open" : `${n} PRs did not open`),
  pointer: () => "point at the merged submodule",
  base: () => "update from the base branch",
  "open-pr": () => "push and open the PR",
  "no-change": () => "there is no change to push",
  conflicts: () => "conflicts with the base branch",
  asked: () => "update from the base branch",
  "late-pr": (n) => `push and open ${plural(n, "more PR")}`,
  push: () => "push the new commits",
  uncommitted: () => "check the folder and the branch of the part",
  theirs: (n) => (n ? "commits of the branch are missing" : "get the new commits of the branch"),
  replies: (n) => `${plural(n, "reply", "replies")} to post`,
  sorted: (n) => plural(n, "comment group"),
  comments: (n) => plural(n, "comment"),
  build: () => "the PR build failed",
  changes: () => "a reviewer asks for changes",
  "other-declined": () => "a PR in another repository was declined",
};

// spec.md section 6.12, Inbox: the status in the meta line of a Tasks row.
const NEEDS: Record<NonNullable<TaskRowDto["blocked"]>["kind"], string> = {
  question: "Needs you: a question",
  red: "Needs you: tests stay red",
  blocker: "Needs you: review points left",
  budget: "Needs you: the time limit",
  size: "Needs you: over the line limit",
  spec_change: "Needs you: a change to the plan",
  denied_path: "Needs you: a file the app does not commit",
  push: "Needs you: the push",
  slot: "Waiting for a free run slot",
  preflight: "Needs you: a check before the build",
  update: "Needs you: the update stopped",
  error: "Needs you: an error",
  allow: "Needs you: Claude asks to allow a command",
  usage: "Needs you: the usage limit",
  held: "Needs you: a held part",
  stuck: "Needs you: Claude is stuck",
  unfinished: "Needs you: open tasks are left",
  command: "Needs you: Claude proposes a command change",
  repo: "Needs you: Claude asks for another repository",
};
// "Building part 2 of 4", or "Building parts 2 and 3 of 4" while parts build at the same time. Without a part in its build, the first
// open part.
function buildingText(p: TaskRowDto["progress"]): string {
  const ns = p.building.length ? p.building : p.part ? [p.part] : [];
  if (ns.length < 2) return ns.length ? `Building part ${ns[0]} of ${p.parts}` : "Building";
  const list = ns.length < 3 ? ns.join(" and ") : `${ns.slice(0, -1).join(", ")}, and ${ns.at(-1)}`;
  return `Building parts ${list} of ${p.parts}`;
}

// part-session.md section 9.4: a "<kind>/<cause>" key with its own status. Other causes take the status of their kind.
const CAUSE_NEEDS: Partial<Record<string, string>> = {
  "error/restart": "Needs you: the app restarted",
  "question/red_before": "Needs you: a check is red",
  "red/check_env": "Needs you: a check cannot run on this computer",
  "red/check_time": "Needs you: a check reached its time limit",
  // spec-pr-path.md SP-4.
  "error/plan_parts": "Needs you: the parts of the plan changed",
};
// task-stops.md section 3.4: how the user ended the task. null: it closed before migration 082.
const END_WORDS: Record<TaskEnd, string> = { finished: "Finished", abandoned: "Abandoned" };
export const endWord = (as: TaskEnd | null | undefined) => (as ? END_WORDS[as] : "Closed");
export function rowStatus(r: TaskRowDto): { text: string; needsYou: boolean } {
  const p = r.progress;
  if (r.state === "done") return { text: r.closedAt === null ? "Done" : endWord(r.closedAs), needsYou: false };
  if (r.state === "failed") return { text: "Failed", needsYou: false };
  if (r.state === "stopped") return { text: "Stopped", needsYou: true };
  if (r.blocked) {
    if (r.state === "interview") return { text: "Needs you: answer the questions", needsYou: true };
    // spec.md section 6.25.6: the reasons of other parts that wait behind the first one.
    const more = r.queued > 0 ? `, and ${r.queued} more` : "";
    // ps5-plan.md D6: an armed usage reason goes on by itself.
    const armed = r.blocked.kind === "usage" && r.blocked.armed === true;
    const needs = CAUSE_NEEDS[`${r.blocked.kind}/${r.blocked.cause}`] ?? NEEDS[r.blocked.kind];
    return {
      text: `${armed ? "Resumes after the usage limit" : needs}${more}`,
      needsYou: r.blocked.kind !== "slot" && !armed,
    };
  }
  if (p.planReady && r.state !== "spec_draft") return { text: "Needs you: approve the changed plan", needsYou: true };
  const [first, ...rest] = p.waits.filter((w) => !w.auto);
  if (first)
    return { text: `Needs you: ${PART_NEEDS[first.kind](first.n ?? 0)}${rest.length ? `, and ${rest.length} more` : ""}`, needsYou: true };
  if (p.waits.length && !p.building.length) return { text: "Opening the PR", needsYou: false };
  // ps5-plan.md D6: held lives in the part rows only.
  if (p.held > 0) return { text: "On hold", needsYou: false };
  if (r.state === "interview") return { text: "Reading the task", needsYou: false };
  if (r.state === "spec_draft" && p.checking) return { text: "Checking the plan", needsYou: false };
  if (r.state === "spec_draft")
    return p.planReady ? { text: "Needs you: approve the plan", needsYou: true } : { text: "Writing the plan", needsYou: false };
  // no-main-pr.md section 6: the last base check could not read a repository or a folder, so a part or the task stays open.
  if (p.unread && !p.building.length) return { text: "Waiting to check the merge", needsYou: false };
  if (r.state === "implementing") {
    // spec-pr-path.md section 3.3: the code parts wait for the spec PR. "Start without approval" starts one before.
    if (!p.building.length) {
      if (p.spec === "planned" || p.spec === "implementing") return { text: "Working on the plan", needsYou: false };
      if (p.spec === "pr_open" || p.spec === "changes_requested") return { text: "Waiting for a review of the plan", needsYou: false };
    }
    return { text: buildingText(p), needsYou: false };
  }
  // task-builder-v2.md section 11.1: a merged task ends only when its checklist is done or waived.
  if (r.state === "ready" && p.merged && p.checklist > 0) return { text: "Needs you: finish your checklist", needsYou: true };
  if (r.state === "ready") return { text: p.merged ? "Merged" : p.working ? "Working on the PR" : "Waiting for review", needsYou: false };
  return { text: "Waiting for colleagues", needsYou: false };
}
