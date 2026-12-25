// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The edits, ticks, and typed values of the plan approval, per task and plan (docs/plans/review-v2/spec.md section 6.12). They live as
// long as the page: a reload reads the plan again. The one consent in it is the tick autoOpen: it counts only when the approval sends it.
import type { TaskDto } from "../../shared/dto";
import { BUILDS_AT_ONCE_DEFAULT, type PLAN_REVIEWS } from "../../shared/task";
import { type AllowDraft, toAllowDraft } from "./allow";
import { type CommandDraft, toDraft } from "./commands";
import { firstStarts, type StartPick } from "./model";

export type PlanForm = {
  starts: StartPick[];
  // The tracked PR per sub-task key.
  track: Record<string, number>;
  maxOpen: string;
  builds: string;
  picked: ReadonlySet<string>;
  drafts: CommandDraft[];
  allowPicked: ReadonlySet<string>;
  allowDrafts: AllowDraft[];
  review: (typeof PLAN_REVIEWS)[number];
  // spec.md section 6.38: "Open the PRs when they are ready".
  autoOpen: boolean;
};

function firstForm(t: TaskDto): PlanForm {
  const plan = t.plan;
  return {
    starts: firstStarts(t),
    track: {},
    maxOpen: String((plan?.adding ? t.settings.maxOpen : null) ?? plan?.maxOpen?.value ?? 3),
    builds: String(t.settings.buildsAtOnce ?? BUILDS_AT_ONCE_DEFAULT),
    // task-builder-v2.md section 6.1: a saved command that the plan does not keep starts unticked.
    picked: new Set(plan?.commands.filter((c) => !c.unused).map((c) => c.id)),
    drafts: plan?.commands.map(toDraft) ?? [],
    // spec.md section 6.21.3: the proposals start ticked, as the commands do. A saved pattern stays in the list.
    allowPicked: new Set(plan?.allow.map((a) => a.id)),
    allowDrafts: plan?.allow.map(toAllowDraft) ?? [],
    // spec-pr-path.md section 2: the stored pick, else the self review.
    review: t.settings.planReview ?? "self",
    autoOpen: plan?.grant?.on ?? false,
  };
}

// The run that wrote the plan. docs.version starts at 1 again after "ask-again", and an edit of the user raises it.
const planRun = (t: TaskDto) => t.steps.find((s) => s.kind === "spec" && s.state === "ok")?.id ?? 0;

// What the plan offers. The IDs of its new entries are places in the lists, so the texts count too.
const offerOf = (t: TaskDto) => ({
  commands: JSON.stringify(t.plan?.commands.map((c) => [c.id, c.name, c.argv]) ?? []),
  allow: JSON.stringify(t.plan?.allow.map((a) => [a.id, a.pattern]) ?? []),
  starts: JSON.stringify(t.plan?.starts.map((s) => [s.n, s.keys]) ?? []),
});

// The React key of the approval forms: another plan or another offer starts the form from loadPlanForm.
export const planFormKey = (t: TaskDto) => JSON.stringify([planRun(t), offerOf(t)]);

const kept = new Map<number, { run: number; offer: ReturnType<typeof offerOf>; form: PlanForm }>();

export const keepPlanForm = (t: TaskDto, form: PlanForm) => void kept.set(t.id, { run: planRun(t), offer: offerOf(t), form });
export const dropPlanForm = (task: number) => void kept.delete(task);

export function loadPlanForm(t: TaskDto): PlanForm {
  const first = firstForm(t);
  const k = kept.get(t.id);
  // The last choice in the repository never ticks autoOpen again after the user cleared it for this task.
  if (!k || k.run !== planRun(t)) return { ...first, autoOpen: first.autoOpen && k?.form.autoOpen !== false };
  const offer = offerOf(t);
  // A changed list starts again without its unticked entries: what the user took out never comes back ticked by itself.
  const noCommands = new Set(k.form.drafts.filter((d) => !k.form.picked.has(d.id)).map((d) => d.line));
  const noPatterns = new Set(k.form.allowDrafts.filter((d) => !k.form.allowPicked.has(d.id)).map((d) => d.pattern));
  return {
    ...k.form,
    ...(k.offer.starts !== offer.starts && { starts: first.starts, track: {} }),
    ...(k.offer.commands !== offer.commands && {
      drafts: first.drafts,
      picked: new Set(first.drafts.filter((d) => first.picked.has(d.id) && !noCommands.has(d.line)).map((d) => d.id)),
    }),
    ...(k.offer.allow !== offer.allow && {
      allowDrafts: first.allowDrafts,
      allowPicked: new Set(first.allowDrafts.filter((d) => !noPatterns.has(d.pattern)).map((d) => d.id)),
    }),
  };
}
