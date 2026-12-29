// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Pure model of the review profile editor (M4). No DOM access, so bun test runs it.
import {
  advisorProblem,
  blockersOf,
  type Effort,
  MAX_MCP_TOOLS,
  MAX_NOTE,
  MAX_PROFILE_MCP,
  MAX_PROFILE_SKILLS,
  MAX_PROFILES,
  type McpConnectorDto,
  type McpPick,
  type McpServerDto,
  type McpToolSafety,
  type ProfileInput,
  type ReviewerMode,
  VARIANTS,
  type Variant,
  type VerifierOutcome,
} from "../../shared/dto";
import { verdictText } from "../../shared/verdicts";

// The inline limits of profileInput in src/shared/dto.ts. tests/ui/profiles.test.ts pins them.
export const LIMITS = {
  profiles: MAX_PROFILES,
  id: 40,
  name: 60,
  note: 200,
  prompt: MAX_NOTE,
  minTurns: 2,
  maxTurns: 2000,
  skills: MAX_PROFILE_SKILLS,
  mcp: MAX_PROFILE_MCP,
  mcpTools: MAX_MCP_TOOLS,
  model: 200,
} as const;

// The modelName pattern of src/shared/dto.ts. A value import of the schema would put zod into the page.
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,199}$/;
// The EFFORTS of src/shared/dto.ts.
export const EFFORT_CHOICES: Effort[] = ["low", "medium", "high", "xhigh", "max"];

// The text of the "no flag" choice. v: the default of the runner, if the server knows it.
export const defaultChoice = (v: string | null | undefined) => (v ? `Default (${v})` : "Default");

// A new profile saves at once, so it starts valid: a review profile with 100 turns, the documentation servers, and language checks.
const NEW_NAME = "New profile";
export const NEW_PROMPT = "Find defects in the change: wrong logic, missed edge cases, and effects on callers outside the diff.";
const NEW_TURNS = 100;

// key: a stable React key, so a moved profile keeps its DOM nodes. id: the saved ID; a new profile gets it when it is added.
// maxTurns, model: the text of the field. "" in a model or effort: no flag, so the runner uses its default.
// skills: skill IDs in the order the user picked them. mcp: MCP servers in the order the user picked them.
export type Draft = {
  key: number;
  id: string;
  name: string;
  note: string;
  prompt: string;
  explain: boolean;
  docs: boolean;
  languageChecks: boolean;
  jiraFamily: boolean;
  waitJira: boolean;
  maxTurns: string;
  skills: string[];
  alwaysSkills: string[];
  mcp: McpPick[];
  model: string;
  effort: Effort | "";
  // "" : off.
  advisor: string;
  advisorInReviews: boolean;
  reviewer: { model: string; effort: Effort | ""; mode: ReviewerMode };
  // docs/plans/review-v2/spec.md section 1.2. verifier "" model: the profile model. "" effort: medium.
  modules: ProfileInput["modules"];
  volume: ProfileInput["volume"];
  // outcome: what a refuted finding does (spec.md section 1.8).
  verifier: { mode: ProfileInput["verifier"]["mode"]; model: string; effort: Effort | ""; outcome: VerifierOutcome };
  // docs/plans/review-v3.md WP-V2: opt-in variants. The editor has switches for "stack", "submodules", "twice", "test-pass",
  // "show-unsure", and the EXPERIMENTAL variants. A save keeps the others ("lists2").
  variants: ProfileInput["variants"];
};

let lastKey = 0;

export const toDrafts = (profiles: ProfileInput[]): Draft[] =>
  profiles.map((p) => ({
    ...p,
    key: ++lastKey,
    maxTurns: String(p.maxTurns),
    model: p.model ?? "",
    effort: p.effort ?? "",
    advisor: p.advisor ?? "",
    reviewer: { model: p.reviewer.model ?? "", effort: p.reviewer.effort ?? "", mode: p.reviewer.mode },
    verifier: {
      mode: p.verifier.mode,
      model: p.verifier.model ?? "",
      effort: p.verifier.effort ?? "",
      outcome: p.verifier.outcome ?? "hide",
    },
  }));

// The profileInput ID pattern is [a-z0-9-]{1,40}.
export function slug(name: string): string {
  const s = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, LIMITS.id)
    .replace(/^-+|-+$/g, "");
  return s || "profile";
}

function unique(base: string, taken: Set<string>, tail: (n: number) => string, max: number): string {
  let out = base;
  for (let n = 2; taken.has(out); n++) {
    const t = tail(n);
    out = `${base.slice(0, max - t.length).replace(/-+$/, "")}${t}`;
  }
  return out;
}

const uniqueId = (base: string, taken: Set<string>) => unique(base, taken, (n) => `-${n}`, LIMITS.id);

export function toProfiles(list: Draft[]): ProfileInput[] {
  return list.map((d) => {
    const turns = d.maxTurns.trim();
    return {
      id: d.id,
      name: d.name.trim(),
      note: d.note.trim(),
      prompt: d.prompt.trim(),
      explain: d.explain,
      docs: d.docs,
      languageChecks: d.languageChecks,
      jiraFamily: d.jiraFamily,
      waitJira: d.waitJira,
      maxTurns: turns ? Number(turns) : Number.NaN,
      skills: d.skills,
      alwaysSkills: d.alwaysSkills.filter((id) => d.skills.includes(id)),
      mcp: d.mcp,
      model: d.model.trim() || null,
      effort: d.effort || null,
      advisor: d.advisor.trim() || null,
      advisorInReviews: d.advisorInReviews,
      reviewer: { model: d.reviewer.model.trim() || null, effort: d.reviewer.effort || null, mode: d.reviewer.mode },
      modules: d.modules,
      volume: d.volume,
      verifier: {
        mode: d.verifier.mode,
        model: d.verifier.model.trim() || null,
        effort: d.verifier.effort || null,
        // The server drops hide, so an unchanged profile stays equal to its saved form.
        ...(d.verifier.outcome === "demote" && { outcome: "demote" as const }),
      },
      variants: d.variants,
    };
  });
}

// Every key at every level, so the comparison ignores the key order.
const KEYS = [
  "id",
  "name",
  "note",
  "prompt",
  "explain",
  "docs",
  "languageChecks",
  "jiraFamily",
  "waitJira",
  "maxTurns",
  "skills",
  "alwaysSkills",
  "mcp",
  "server",
  "tools",
  "model",
  "effort",
  "advisor",
  "advisorInReviews",
  "reviewer",
  "mode",
  "modules",
  "volume",
  "verifier",
  "outcome",
  "variants",
];
export const sameProfiles = (a: ProfileInput[], b: ProfileInput[]) => JSON.stringify(a, KEYS) === JSON.stringify(b, KEYS);

export type Field = "name" | "note" | "prompt" | "maxTurns" | "model" | "advisor" | "reviewerModel" | "verifierModel";
export type Problems = Partial<Record<Field, string>>;

const modelProblem = (text: string) =>
  !text.trim() || MODEL.test(text.trim()) ? null : "Enter a model name without spaces that starts with a letter or a digit.";

// The profileInput rules: the server trims each text before it checks the length.
export function problems(d: Draft): Problems {
  const out: Problems = {};
  const name = d.name.trim();
  const prompt = d.prompt.trim();
  const turns = d.maxTurns.trim() ? Number(d.maxTurns) : Number.NaN;
  if (!name) out.name = "Enter a name.";
  else if (name.length > LIMITS.name) out.name = `Use ${LIMITS.name} characters or fewer for the name.`;
  if (d.note.trim().length > LIMITS.note) out.note = `Use ${LIMITS.note} characters or fewer for the note.`;
  if (!prompt) out.prompt = "Enter a prompt.";
  else if (prompt.length > LIMITS.prompt) out.prompt = `Use ${LIMITS.prompt.toLocaleString("en")} characters or fewer for the prompt.`;
  if (!Number.isInteger(turns) || turns < LIMITS.minTurns || turns > LIMITS.maxTurns)
    out.maxTurns = `Enter a turn cap from ${LIMITS.minTurns} to ${LIMITS.maxTurns}.`;
  const model = modelProblem(d.model);
  if (model) out.model = model;
  const reviewer = modelProblem(d.reviewer.model);
  if (reviewer) out.reviewerModel = reviewer;
  const verifier = modelProblem(d.verifier.model);
  if (verifier) out.verifierModel = verifier;
  const advisor =
    modelProblem(d.advisor) ?? advisorProblem(d.advisor.trim() || null, [d.model.trim() || null, d.verifier.model.trim() || null]);
  if (advisor) out.advisor = advisor;
  return out;
}

export const allValid = (list: Draft[]) =>
  list.length >= 1 && list.length <= LIMITS.profiles && list.every((d) => Object.keys(problems(d)).length === 0);

// The profile that a new draft falls back to before its first save.
const newProfile = (id: string): ProfileInput => ({
  id,
  name: NEW_NAME,
  note: "",
  prompt: NEW_PROMPT,
  explain: false,
  docs: true,
  languageChecks: true,
  jiraFamily: true,
  waitJira: false,
  maxTurns: NEW_TURNS,
  skills: [],
  alwaysSkills: [],
  mcp: [],
  model: null,
  effort: null,
  advisor: null,
  advisorInReviews: true,
  reviewer: { model: null, effort: null, mode: "auto" },
  modules: [],
  volume: "balanced",
  verifier: { mode: "on", model: null, effort: null },
  variants: ["show-unsure", "test-pass"],
});

// The list that an autosave sends. A field with a problem keeps its saved value, so the other fields still save.
// saved: the profiles that the server holds now. A draft without a saved profile falls back to the new-profile values.
export function toPayload(list: Draft[], saved: ProfileInput[]): ProfileInput[] {
  const byId = new Map(saved.map((p) => [p.id, p]));
  return toProfiles(list).map((p, i) => {
    const found = problems(list[i] as Draft);
    const base = byId.get(p.id) ?? newProfile(p.id);
    // An advisor problem can come from a model change, so the three fields go back together.
    const model = found.model || found.advisor ? base.model : p.model;
    const verifierModel = found.verifierModel || found.advisor ? base.verifier.model : p.verifier.model;
    // A saved model or check model can rank above the new advisor. The saved advisor ranks at or above every value here.
    const advisor = found.advisor || advisorProblem(p.advisor, [model, verifierModel]) ? base.advisor : p.advisor;
    return {
      ...p,
      name: found.name ? base.name : p.name,
      note: found.note ? base.note : p.note,
      prompt: found.prompt ? base.prompt : p.prompt,
      maxTurns: found.maxTurns ? base.maxTurns : p.maxTurns,
      model,
      advisor,
      reviewer: { ...p.reviewer, model: found.reviewerModel ? base.reviewer.model : p.reviewer.model },
      verifier: { ...p.verifier, model: verifierModel },
    };
  });
}

export type Edit = Partial<
  Pick<
    Draft,
    | "name"
    | "note"
    | "prompt"
    | "explain"
    | "docs"
    | "languageChecks"
    | "jiraFamily"
    | "waitJira"
    | "maxTurns"
    | "skills"
    | "alwaysSkills"
    | "mcp"
    | "model"
    | "effort"
    | "advisor"
    | "advisorInReviews"
    | "reviewer"
    | "modules"
    | "volume"
    | "verifier"
    | "variants"
  >
>;

export type Change =
  | { act: "add" }
  | { act: "remove"; i: number }
  | { act: "move"; i: number; d: -1 | 1 }
  | { act: "edit"; i: number; patch: Edit }
  | { act: "copy"; i: number }
  | { act: "duplicate"; i: number }
  | { act: "reset"; i: number; field: ShippedField; shipped: ProfileInput };

// The list with v on or off, in the VARIANTS order of the server parse, so a saved list compares equal.
export const withVariant = (list: readonly Variant[], v: Variant, on: boolean): Variant[] =>
  VARIANTS.filter((x) => (x === v ? on : list.includes(x)));

// settings-redesign.md 3.6: where the editor draws a switch. context: "What the review reads". more-usage: the group "Uses more of
// your {runner} usage". check: the Check step block, next to "Refuted findings". experimental: the closed "Experimental" fold. A
// variant without a row has no control, and a save keeps its stored value. A tier is set by hand. It never comes from the verdict.
export type Tier = "context" | "more-usage" | "check" | "experimental";
// A profile switch: variant, label, help, tier, copy. Each help is a description plus the recorded verdict
// (src/shared/verdicts.json). A description never states a measured result. copy: "Copy tools and switches" copies it.
export type Switch = readonly [Extract<Variant, Part>, string, string, Tier, boolean];
const withVerdict = ([v, label, description, tier, copy]: Switch): Switch => [v, label, `${description} ${verdictText(v)}`, tier, copy];

// Every switch of the editor, in form order. The Experimental switches come measured first, then not measured
// (docs/plans/review-v2/experimental-switches.md section 4).
export const SWITCHES: readonly Switch[] = (
  [
    ["stack", "Stacked PRs", "Adds the parent and child PRs of a stacked PR. Review runs only.", "context", false],
    ["submodules", "Submodule changes", "Adds the commits of each moved submodule. Review runs only.", "context", false],
    [
      "twice",
      "Thorough review",
      "Runs the first full review of a PR twice at once and merges the findings. About twice the usage. A re-review after new commits and the own review of a Build task run once. It turns off What else? and Extra pass over changed tests.",
      "more-usage",
      false,
    ],
    [
      "test-pass",
      "Extra pass over changed tests",
      "One extra run reads only the changed tests. It runs in the first full review of a PR, from 200 changed test lines. It raises the usage of such a review. It is on by default. Thorough review and What else? turn it off.",
      "more-usage",
      false,
    ],
    [
      "show-unsure",
      "Show low-confidence findings",
      'At Balanced, a low-confidence finding above nit shows in Drafts at minor, not in the fold "More". The other volumes ignore it. It is on by default, because a hidden finding can be a real bug and the switch adds no usage.',
      "check",
      true,
    ],
    [
      "what-else",
      "What else?",
      "After the review, one more question in the same session asks for missed defects. It checks PR claims, spec contradictions, stated goals, and weak tests. Thorough review turns it off. It turns off Extra pass over changed tests.",
      "experimental",
      false,
    ],
    ["obligations", "Companion edits and criteria", "Checks companion edits and the task's acceptance criteria.", "experimental", false],
    [
      "spec-focus",
      "Spec checks",
      "Checks changed specs, designs, and plans for contradictions, unsupported claims, and broken goals.",
      "experimental",
      false,
    ],
    [
      "blind-spots",
      "Blind-spot checks",
      "A risk that the code proves becomes a finding. The review also names defects in changed tests and wrong or contradictory statements in changed documents. Most of them are minor. It can cost more.",
      "experimental",
      true,
    ],
  ] as const satisfies readonly Switch[]
).map(withVerdict);

// by: the switches that turn a switch off. "or", because each one alone turns it off.
export const notWhile = (by: readonly Variant[]) =>
  `not run while ${by.map((b) => SWITCHES.find(([v]) => v === b)?.[1] ?? b).join(" or ")} is on.`;
// The line at a switch that is on but does nothing. null: the switch is off, or nothing blocks it.
export function blockedText(v: Variant, list: readonly Variant[]): string | null {
  const by = blockersOf(v, list);
  return by.length ? `Does ${notWhile(by)}` : null;
}

export const switchesOf = (tier: Tier) => SWITCHES.filter((s) => s[3] === tier);
// The switches of the closed "Experimental" fold of each profile.
export const EXPERIMENTAL: readonly Switch[] = switchesOf("experimental");
// The check box next to "Refuted findings" of the Check step.
export const SHOW_UNSURE = SWITCHES.find(([v]) => v === "show-unsure") as Switch;
// The switches that "Copy tools and switches" copies.
export const COPIED: readonly Switch[] = SWITCHES.filter((s) => s[4]);

// The fields of a shipped profile that the editor can change and reset, in form order. variants has no reset: each switch is a check box.
export const SHIPPED_FIELDS = [
  ["name", "Name"],
  ["note", "Note"],
  ["explain", "Kind"],
  ["prompt", "Prompt"],
  ["modules", "Checks"],
  ["languageChecks", "Language checklists"],
  ["volume", "Show"],
  ["docs", "Public documentation"],
  ["jiraFamily", "Parent and sub-tasks"],
  ["waitJira", "Wait for the task"],
  ["skills", "Skills"],
  ["alwaysSkills", "Always use"],
  ["mcp", "MCP servers"],
  ["model", "Model"],
  ["effort", "Effort"],
  ["reviewer", "Reviewer agents"],
  ["advisor", "Advisor"],
  ["advisorInReviews", "Advisor in PR reviews"],
  ["verifier", "Check step"],
  ["maxTurns", "Turn cap"],
] as const satisfies readonly (readonly [keyof Edit, string])[];
export type ShippedField = (typeof SHIPPED_FIELDS)[number][0];

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a, KEYS) === JSON.stringify(b, KEYS);
// The fields of d that differ from its shipped profile, in form order.
export function editedOf(d: Draft, shipped: ProfileInput): ShippedField[] {
  const [p] = toProfiles([d]) as [ProfileInput];
  return SHIPPED_FIELDS.flatMap(([k]) => (sameValue(p[k], shipped[k]) ? [] : [k]));
}

// The name of a field inside a sentence: "turn cap", but "MCP servers".
export function fieldWords(f: ShippedField): string {
  const label: string = SHIPPED_FIELDS.find(([k]) => k === f)?.[1] ?? f;
  return /^[A-Z][a-z]/.test(label) ? label.charAt(0).toLowerCase() + label.slice(1) : label;
}

// The longest shipped value that the tooltip of a field reset shows. A longer value, such as a prompt, shows only the action.
const HINT_VALUE = 60;
export const resetHint = (value: string) =>
  value.length <= HINT_VALUE && !value.includes("\n") ? `Reset to the shipped value: ${value}` : "Reset to the shipped value";

// The words for a field value in the shipped value dialog. names: display names of check modules and volumes.
export function valueText(field: ShippedField, v: ProfileInput, names: { module: (m: string) => string; volume: (m: string) => string }) {
  const flag = (x: string | null, none: string) => x ?? none;
  const list = (l: string[]) => (l.length ? l.join(", ") : "None");
  const mode = (m: string) => m.charAt(0).toUpperCase() + m.slice(1);
  switch (field) {
    case "explain":
      return v.explain ? "Explain" : "Review";
    case "docs":
    case "languageChecks":
    case "jiraFamily":
    case "waitJira":
    case "advisorInReviews":
      return v[field] ? "On" : "Off";
    case "maxTurns":
      return String(v.maxTurns);
    case "modules":
      return list(v.modules.map(names.module));
    case "volume":
      return names.volume(v.volume);
    case "model":
    case "effort":
      return flag(v[field], "Default");
    case "advisor":
      return flag(v.advisor, "Off");
    case "reviewer":
      return `${mode(v.reviewer.mode)}, model ${flag(v.reviewer.model, "same as the main run")}, effort ${flag(v.reviewer.effort, "same as the main run")}`;
    case "verifier":
      return `${mode(v.verifier.mode)}, model ${flag(v.verifier.model, "same as the main run")}, effort ${flag(v.verifier.effort, "medium")}, refuted findings ${v.verifier.outcome === "demote" ? "show last" : "hide"}`;
    case "skills":
    case "alwaysSkills":
      return list(v[field]);
    case "mcp":
      return list(v.mcp.map((m) => `${m.server} (${m.tools.join(", ")})`));
    default:
      return v[field];
  }
}

// The text of the "no flag" choice of an agent picker. An agent inherits the model and the effort of the main run.
export const sameAsMain = (v: string | null | undefined) => (v ? `Same as the main run (${v})` : "Same as the main run");

const SETUP_KEYS = ["skills", "alwaysSkills", "mcp", "server", "tools", "outcome", "switches"];
// The skills, the Always use marks, the MCP picks, the refuted findings choice, and the COPIED switches that are on. A mark needs its
// skill (profileInput).
const setupOf = (d: Draft) => ({
  skills: [...d.skills],
  alwaysSkills: d.alwaysSkills.filter((id) => d.skills.includes(id)),
  mcp: d.mcp.map((m) => ({ server: m.server, tools: [...m.tools] })),
  outcome: d.verifier.outcome,
  switches: COPIED.filter(([v]) => d.variants.includes(v)).map(([v]) => v),
});
// switches: false leaves the switches out. An Explain profile ignores them, so they copy only between two review profiles.
const setupText = (d: Draft, switches: boolean) => JSON.stringify({ ...setupOf(d), ...(!switches && { switches: [] }) }, SETUP_KEYS);
const bothReview = (a: Draft, b: Draft) => !a.explain && !b.explain;

// The indexes of the other profiles whose setup (setupOf) differs from that of profile i.
export function copyTargets(list: Draft[], i: number): number[] {
  const from = list[i];
  if (!from) return [];
  return list.flatMap((d, j) => {
    const both = bothReview(from, d);
    return j !== i && setupText(d, both) !== setupText(from, both) ? [j] : [];
  });
}

export function change(list: Draft[], c: Change): Draft[] {
  switch (c.act) {
    case "add": {
      if (list.length >= LIMITS.profiles) return list;
      const id = uniqueId(slug(NEW_NAME), new Set(list.map((d) => d.id)));
      const name = unique(NEW_NAME, new Set(list.map((d) => d.name.trim())), (n) => ` ${n}`, LIMITS.name);
      const [d] = toDrafts([{ ...newProfile(id), name }]) as [Draft];
      return [...list, d];
    }
    case "remove":
      // The server needs at least one profile.
      return list.length <= 1 ? list : list.filter((_, i) => i !== c.i);
    case "move": {
      const j = c.i + c.d;
      const d = list[c.i];
      if (!d || j < 0 || j >= list.length) return list;
      const out = list.filter((_, i) => i !== c.i);
      out.splice(j, 0, d);
      return out;
    }
    case "edit":
      return list.map((d, i) => (i === c.i ? { ...d, ...c.patch } : d));
    case "copy": {
      const from = list[c.i];
      const targets = copyTargets(list, c.i);
      if (!from || !targets.length) return list;
      return list.map((d, j) => {
        if (!targets.includes(j)) return d;
        const { outcome, switches, ...setup } = setupOf(from);
        const variants = bothReview(from, d)
          ? COPIED.reduce<Variant[]>((list, [v]) => withVariant(list, v, switches.includes(v)), d.variants)
          : d.variants;
        return { ...d, ...setup, verifier: { ...d.verifier, outcome }, variants };
      });
    }
    case "duplicate": {
      const from = list[c.i];
      if (!from || list.length >= LIMITS.profiles) return list;
      const base = `${from.name.trim().slice(0, LIMITS.name - 5)} copy`.trim();
      const name = unique(base, new Set(list.map((d) => d.name.trim())), (n) => ` ${n}`, LIMITS.name);
      const id = uniqueId(slug(name), new Set(list.map((d) => d.id)));
      const out = [...list];
      out.splice(c.i + 1, 0, { ...structuredClone(from), key: ++lastKey, id, name });
      return out;
    }
    case "reset": {
      const [s] = toDrafts([c.shipped]) as [Draft];
      return list.map((d, i) => {
        if (i !== c.i) return d;
        const next = { ...d, [c.field]: s[c.field] };
        // A mark needs its skill (profileInput).
        return { ...next, alwaysSkills: next.alwaysSkills.filter((id) => next.skills.includes(id)) };
      });
    }
  }
}

// DOM ids of the editor controls.
export type Part =
  | "row"
  | "open"
  | "badges"
  | "about"
  | "editor"
  | "status"
  | "kind"
  | "name"
  | "note"
  | "prompt"
  | "turns"
  | "explain"
  | "docs"
  | "lang"
  | "family"
  | "wait"
  | "stack"
  | "submodules"
  | "twice"
  | "test-pass"
  | "experimental"
  | "advanced"
  | "obligations"
  | "what-else"
  | "spec-focus"
  | "show-unsure"
  | "blind-spots"
  | "model"
  | "model-id"
  | "effort"
  | "advisor"
  | "advisor-id"
  | "advisor-reviews"
  | "reviewer"
  | "reviewer-model"
  | "reviewer-model-id"
  | "reviewer-effort"
  | "checks"
  | "more-checks"
  | "reads"
  | "usage"
  | "volume"
  | "verifier"
  | "verifier-model"
  | "verifier-model-id"
  | "verifier-effort"
  | "verifier-outcome"
  | "setup"
  | "skills"
  | "skills-label"
  | "mcp"
  | "mcp-label"
  | "copy"
  | "improve"
  | "up"
  | "down"
  | "remove"
  | "duplicate"
  | `${Field}-error`;
export const profileId = (i: number, part: Part) => `profile-${i}-${part}`;
export const ADD_ID = "profile-add";

// The control that keeps the place after a change. n: the profile count after it.
export function focusAfter(c: Change, n: number): string | null {
  switch (c.act) {
    case "add":
      return profileId(n - 1, "name");
    case "duplicate":
      return profileId(c.i + 1, "name");
    case "remove":
      // The remove button of the last profile is disabled.
      return n > 1 ? profileId(Math.min(c.i, n - 1), "remove") : ADD_ID;
    case "move": {
      const j = c.i + c.d;
      // The button in the same direction is disabled at the end of the list.
      const end = c.d < 0 ? j === 0 : j === n - 1;
      return profileId(j, c.d < 0 !== end ? "up" : "down");
    }
    default:
      return null;
  }
}

// settings-redesign.md 3.1: one profile is open at a time, by its draft key. null: every profile is closed.
// The first open profile: the profile of the URL, else the first one.
export const firstOpen = (list: Draft[], id: string | null | undefined): number | null =>
  ((id ? list.find((d) => d.id === id) : undefined) ?? list[0])?.key ?? null;

// The open profile after a change. Add and Duplicate open the new profile, so the control of focusAfter is there.
export function openAfter(c: Change, next: Draft[], open: number | null): number | null {
  if (c.act === "add") return next.at(-1)?.key ?? open;
  if (c.act === "duplicate") return next[c.i + 1]?.key ?? open;
  return open;
}

// Adds or removes one skill ID. A new skill goes to the end.
export const toggleSkill = (list: string[], id: string, on: boolean) =>
  on ? (list.includes(id) ? list : [...list, id]) : list.filter((x) => x !== id);

// The patch for a new skill list. A skill that leaves the list loses its Always use mark.
export const skillsPatch = (d: Pick<Draft, "alwaysSkills">, skills: string[]) => ({
  skills,
  alwaysSkills: d.alwaysSkills.filter((id) => skills.includes(id)),
});

// Adds every ID that is not in the list yet, in the given order, up to the skill limit.
export const addSkills = (list: string[], ids: string[]) =>
  [...list, ...ids.filter((id) => !list.includes(id))].slice(0, Math.max(list.length, LIMITS.skills));

// Adds a server with the given tools at the end, or removes it.
export const toggleServer = (list: McpPick[], server: string, on: boolean, tools: string[] = []) =>
  on ? (list.some((m) => m.server === server) ? list : [...list, { server, tools }]) : list.filter((m) => m.server !== server);

// Sets the tools of one picked server.
export const setTools = (list: McpPick[], server: string, tools: string[]) =>
  list.map((m) => (m.server === server ? { server, tools } : m));

// Why runs go on without a picked server. null: no gap, or the lists cannot tell yet.
export type PickGap = "not found" | "needs sign-in" | "not connected" | null;

// The name and the gap of one MCP pick (connector plan D6 in docs/plans/review-v2). servers: the servers from files. connectors: the
// remote connectors of the runner account. undefined: that list is loading, failed, or was not asked for. prefix: the start of each
// connector ID, from meta. undefined: meta is loading. A connector pick outside the file list waits for the connector list.
export function pickView(
  id: string,
  servers: ReadonlyMap<string, McpServerDto> | undefined,
  connectors: ReadonlyMap<string, McpConnectorDto> | undefined,
  prefix: string | undefined,
): { label: string; gap: PickGap } {
  const c = connectors?.get(id);
  if (c) return { label: c.label, gap: c.status === "connected" ? null : c.status === "needs-auth" ? "needs sign-in" : "not connected" };
  if (!servers || servers.has(id) || prefix === undefined) return { label: id, gap: null };
  return { label: id, gap: !id.startsWith(prefix) || connectors ? "not found" : null };
}

// What a tick on a tool does. A blocked tool cannot be ticked. An unmarked tool needs a confirm first. Unticking is always allowed.
export const tickAction = (safety: McpToolSafety, on: boolean): "set" | "confirm" | "none" =>
  !on || safety === "readOnly" ? "set" : safety === "unmarked" ? "confirm" : "none";

// Select all of one server: the ticked tools plus every read-only tool, at once. unmarked: the tools that need one confirm. A blocked tool never joins.
export function selectAll(ticked: string[], tools: { name: string; safety: McpToolSafety }[]) {
  const add = (list: string[], names: string[]) => [...list, ...names.filter((n) => !list.includes(n))].slice(0, LIMITS.mcpTools);
  const readOnly = add(
    ticked,
    tools.filter((t) => t.safety === "readOnly").map((t) => t.name),
  );
  const unmarked = tools.filter((t) => t.safety === "unmarked" && !readOnly.includes(t.name)).map((t) => t.name);
  return { tools: readOnly, unmarked, withUnmarked: add(readOnly, unmarked) };
}

export const unmarkedQuestion = (tool: string, server: string) =>
  `${tool} on ${server} has no read-only mark. PR Review Inbox cannot check what it does. Allow it in runs of this profile?`;

export const unmarkedListQuestion = (tools: string[], server: string) =>
  tools.length === 1
    ? unmarkedQuestion(tools[0] as string, server)
    : `These ${tools.length} tools on ${server} have no read-only mark: ${tools.join(", ")}. PR Review Inbox cannot check what they do. Allow them in runs of this profile?`;

// Words for a profile in labels. A profile can have no name while the user edits it.
export const profileLabel = (d: Draft, i: number) => d.name.trim() || `profile ${i + 1}`;

const count = (n: number, word: string) => (n ? `${n} ${word}${n === 1 ? "" : "s"}` : `no ${word}s`);
export const setupSummary = (d: Draft, label: string) =>
  `${label} has ${count(d.skills.length, "skill")} and ${count(d.mcp.length, "MCP server")}. Refuted findings: ${OUTCOME_NAME[d.verifier.outcome]}.${COPIED.filter(
    ([v]) => d.variants.includes(v),
  )
    .map(([, l]) => ` ${l}: on.`)
    .join("")}`;
// ux-review S6: the fields in the Advanced fold of a profile. The fold summary names a problem in one of them.
export const ADVANCED_FIELDS: readonly Field[] = ["advisor", "verifierModel", "maxTurns"];
// The opt-in context and cost switches, by name, for the closed row and the Profile line of the review brief. test-pass is on by default,
// so it stays out.
export const OPT_INS: readonly (readonly [Variant, string])[] = [
  ...SWITCHES.filter((s) => s[3] === "context" || (s[3] === "more-usage" && s[0] !== "test-pass")).map(([v, l]) => [v, l] as const),
];
const optIns = (d: Draft) => OPT_INS.filter(([v]) => d.variants.includes(v)).map(([, w]) => w);
// notFound: the picked skills and MCP servers that the runner setup lacks. They come first, because an Always use skill that is not
// found blocks a review. gaps: the other picked servers that runs go on without, each with its reason.
export const missingText = (notFound: readonly string[], gaps: readonly string[]) =>
  [...(notFound.length ? [`Not found: ${notFound.join(", ")}.`] : []), ...gaps.map((g) => `${g}.`)].join(" ");
// settings-redesign.md 3.2: the line of the closed Advanced fold names the value of each field in it. An Explain profile hides the
// check step.
export const advancedSummary = (d: Draft) =>
  [
    `Advisor ${!d.advisor.trim() ? "off" : d.explain || d.advisorInReviews ? "on" : "on except in PR reviews"}`,
    d.explain ? "" : `Check step ${d.verifier.mode}`,
    `Turn cap ${d.maxTurns.trim() || "not set"}`,
  ]
    .filter(Boolean)
    .join(", ");
// settings-redesign.md 3.1: the line of a closed profile row. setup: the model and the effort, as the review brief names them. The
// missing items show apart, in the destructive color.
export function rowSummary(d: Draft, setup: string): string {
  const on = EXPERIMENTAL.filter(([v]) => d.variants.includes(v)).length;
  const tools = [d.skills.length ? count(d.skills.length, "skill") : "", d.mcp.length ? count(d.mcp.length, "MCP server") : ""];
  return [`Runs with ${setup}`, optIns(d).join(", "), tools.filter(Boolean).join(", "), on ? `Experimental: ${on} on` : ""]
    .filter(Boolean)
    .map((s) => `${s}.`)
    .join(" ");
}

// settings-redesign.md 3.5: the shipped badge of a profile row. edited: the edited fields, null for a user profile.
export const shippedBadge = (edited: readonly ShippedField[] | null) =>
  !edited ? "Yours" : edited.length ? `Shipped, ${count(edited.length, "edit")}` : "Shipped";
// The edited fields whose shipped value changed after the saved edit. newer: the fields of profileEdits. An edit that the user reset
// leaves the list at once.
export const newerOf = (edited: readonly ShippedField[] | null, newer: readonly string[]) =>
  (edited ?? []).filter((f) => newer.includes(f));
export const updatesBadge = (newer: readonly ShippedField[]) => (newer.length ? count(newer.length, "update") : null);

const fieldLabel = (f: ShippedField): string => SHIPPED_FIELDS.find(([k]) => k === f)?.[1] ?? f;
const andList = (l: string[]) => (l.length < 3 ? l.join(" and ") : `${l.slice(0, -1).join(", ")}, and ${l.at(-1)}`);
// The status line at the top of an open profile. newer: the result of newerOf.
export function shippedStatus(edited: readonly ShippedField[] | null, newer: readonly ShippedField[]): string {
  if (!edited) return "Your own profile. It gets no shipped updates.";
  if (!edited.length) return "Shipped profile. It gets each shipped update.";
  const changed = `Shipped profile. You changed: ${edited.map(fieldLabel).join(", ")}.`;
  return newer.length ? `${changed} A newer shipped version exists for ${andList(newer.map(fieldLabel))}.` : changed;
}
// settings-redesign.md 3.7: what "Copy tools and switches" copies, with the labels of the COPIED switches.
export const COPY_WORDS = andList(["the skills", "the MCP servers", "the refuted findings choice", ...COPIED.map(([, l]) => `"${l}"`)]);
export const copiedText = (label: string, n: number) => `Saved. ${count(n, "profile")} got ${COPY_WORDS} of ${label}.`;
// spec.md section 1.8: the names of the verifier outcomes in the editor.
export const OUTCOME_NAME: Record<VerifierOutcome, string> = { hide: "Hide", demote: "Show last" };

// The select value of a model text: "" for the default, one of the runner aliases, or "other" for any other ID.
export const modelChoice = (text: string, aliases: string[]) => {
  const t = text.trim();
  return !t ? "" : aliases.includes(t) ? t : "other";
};
