// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { describe, expect, test } from "bun:test";
import { TEST_PASS_MIN_LINES } from "../../src/server/review/catalog";
import {
  MAX_NOTE,
  MAX_PROFILES,
  type McpConnectorDto,
  type McpServerDto,
  type ProfileInput,
  profileInput,
  profileList,
} from "../../src/shared/dto";
import { verdictText } from "../../src/shared/verdicts";
import {
  ADD_ID,
  ADVANCED_FIELDS,
  addSkills,
  advancedSummary,
  allValid,
  type Change,
  COPIED,
  COPY_WORDS,
  change,
  copiedText,
  copyTargets,
  type Draft,
  defaultChoice,
  EXPERIMENTAL,
  editedOf,
  fieldWords,
  firstOpen,
  focusAfter,
  LIMITS,
  missingText,
  modelChoice,
  NEW_PROMPT,
  newerOf,
  openAfter,
  pickView,
  problems,
  profileId,
  resetHint,
  rowSummary,
  SHIPPED_FIELDS,
  SHOW_UNSURE,
  SWITCHES,
  sameAsMain,
  sameProfiles,
  selectAll,
  setTools,
  setupSummary,
  shippedBadge,
  shippedStatus,
  skillsPatch,
  slug,
  switchesOf,
  tickAction,
  toDrafts,
  toggleServer,
  toggleSkill,
  toPayload,
  toProfiles,
  unmarkedListQuestion,
  unmarkedQuestion,
  updatesBadge,
  valueText,
  withVariant,
} from "../../src/web/settings/profiles";

const p = (id: string, name: string, o: Partial<ProfileInput> = {}): ProfileInput => ({
  id,
  name,
  note: `${name} note`,
  prompt: `Check ${name}.`,
  explain: false,
  docs: true,
  languageChecks: false,
  jiraFamily: false,
  waitJira: false,
  maxTurns: 40,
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
  variants: [],
  ...o,
});
const SAVED = [p("general", "General"), p("security", "Security"), p("explain", "Explain", { explain: true, docs: false, maxTurns: 12 })];

// Model texts: empty, aliases, full IDs, and texts that the server refuses.
const MODELS = [
  "",
  "  ",
  "opus",
  "claude-opus-5-5",
  "opus[1m]",
  "us.anthropic.claude:0",
  " sonnet ",
  "-x",
  "a b",
  "m".repeat(200),
  "m".repeat(201),
];

const added = (list: Draft[], name: string, prompt = "Look.") => {
  const next = change(list, { act: "add" });
  return change(next, { act: "edit", i: next.length - 1, patch: { name, prompt } });
};
const ids = (list: Draft[]) => toProfiles(list).map((x) => x.id);

describe("profile editor model", () => {
  test("saved profiles become drafts and back without loss", () => {
    const d = toDrafts(SAVED);
    expect(toProfiles(d)).toEqual(SAVED);
    expect(sameProfiles(toProfiles(d), SAVED)).toBe(true);
    expect(d.map((x) => x.maxTurns)).toEqual(["40", "40", "12"]);
    expect(new Set(d.map((x) => x.key)).size).toBe(3);
  });

  test("a profile keeps its ID through a rename; a new profile gets a unique ID and name when it is added", () => {
    let d = change(toDrafts(SAVED), { act: "edit", i: 0, patch: { name: "Correctness" } });
    expect(ids(d)[0]).toBe("general");
    // An added profile saves at once, so its ID comes from the name it starts with.
    d = change(d, { act: "add" });
    d = change(d, { act: "add" });
    d = added(d, "Perf");
    expect(ids(d)).toEqual(["general", "security", "explain", "new-profile", "new-profile-2", "new-profile-3"]);
    expect(toProfiles(d).map((x) => x.name)).toEqual(["Correctness", "Security", "Explain", "New profile", "New profile 2", "Perf"]);
    expect(profileList.safeParse(toProfiles(d)).success).toBe(true);
    // A removed ID can come back for the next new profile.
    expect(ids(change(change(d, { act: "remove", i: 3 }), { act: "add" })).at(-1)).toBe("new-profile");
  });

  test("slugs fit the server ID pattern for any name", () => {
    expect(slug("Überprüfung der API")).toBe("uberprufung-der-api");
    expect(slug("  --Over-engineering--  ")).toBe("over-engineering");
    expect(slug("Код ревью")).toBe("profile");
    expect(slug("🤖")).toBe("profile");
    const long = `${"a".repeat(LIMITS.id - 1)} b`;
    expect(slug(long)).toBe("a".repeat(LIMITS.id - 1));
    let d = toDrafts([p("x", "X")]);
    for (let i = 0; i < 12; i++) d = added(d, "Y".repeat(70));
    const out = ids(d);
    expect(new Set(out).size).toBe(out.length);
    for (const id of out) expect(profileInput.shape.id.safeParse(id).success).toBe(true);
    expect(out.at(-1)).toBe("new-profile-12");
  });

  test("remove keeps one profile, add stops at the limit, move keeps the keys", () => {
    const d = toDrafts(SAVED);
    expect(ids(change(d, { act: "remove", i: 1 }))).toEqual(["general", "explain"]);
    const one = toDrafts([p("only", "Only")]);
    expect(change(one, { act: "remove", i: 0 })).toBe(one);
    let full = d;
    for (let i = 0; i < 30; i++) full = change(full, { act: "add" });
    expect(full).toHaveLength(MAX_PROFILES);
    const moved = change(d, { act: "move", i: 2, d: -1 });
    expect(ids(moved)).toEqual(["general", "explain", "security"]);
    expect(moved.map((x) => x.key)).toEqual([0, 2, 1].map((i) => d[i]?.key ?? -1));
    expect(change(d, { act: "move", i: 0, d: -1 })).toBe(d);
    expect(change(d, { act: "move", i: 2, d: 1 })).toBe(d);
    // A new profile saves at once, so it starts valid: a review profile with 100 turns, documentation and language checks on, and the default run setup.
    const fresh = change(d, { act: "add" });
    expect(fresh.at(-1)).toMatchObject({
      id: "new-profile",
      name: "New profile",
      prompt: NEW_PROMPT,
      explain: false,
      docs: true,
      languageChecks: true,
      maxTurns: "100",
      model: "",
      effort: "",
      reviewer: { model: "", effort: "", mode: "auto" },
    });
    expect(allValid(fresh)).toBe(true);
  });

  test("focus keeps the place after each change", () => {
    expect(focusAfter({ act: "add" }, 4)).toBe(profileId(3, "name"));
    expect(focusAfter({ act: "remove", i: 2 }, 2)).toBe(profileId(1, "remove"));
    expect(focusAfter({ act: "remove", i: 0 }, 2)).toBe(profileId(0, "remove"));
    // One profile is left, and its remove button is disabled.
    expect(focusAfter({ act: "remove", i: 0 }, 1)).toBe(ADD_ID);
    expect(focusAfter({ act: "move", i: 2, d: -1 }, 3)).toBe(profileId(1, "up"));
    expect(focusAfter({ act: "move", i: 1, d: -1 }, 3)).toBe(profileId(0, "down"));
    expect(focusAfter({ act: "move", i: 1, d: 1 }, 3)).toBe(profileId(2, "up"));
    expect(focusAfter({ act: "edit", i: 0, patch: {} }, 3)).toBeNull();
  });

  test("problems read as text", () => {
    const [base] = toDrafts([p("general", "General")]) as [Draft];
    expect(problems(base)).toEqual({});
    expect(problems({ ...base, name: "  ", prompt: "", maxTurns: "" })).toEqual({
      name: "Enter a name.",
      prompt: "Enter a prompt.",
      maxTurns: "Enter a turn cap from 2 to 2000.",
    });
    expect(problems({ ...base, name: "n".repeat(61) }).name).toBe("Use 60 characters or fewer for the name.");
    expect(problems({ ...base, note: "n".repeat(201) }).note).toBe("Use 200 characters or fewer for the note.");
    expect(problems({ ...base, prompt: "p".repeat(MAX_NOTE + 1) }).prompt).toBe("Use 20,000 characters or fewer for the prompt.");
  });

  test("the client accepts exactly what the server schema accepts", () => {
    const [base] = toDrafts([p("general", "General")]) as [Draft];
    const cases: Partial<Draft>[] = [
      {},
      { name: "" },
      { name: "   " },
      { name: ` ${"n".repeat(60)} ` },
      { name: "n".repeat(61) },
      { note: "" },
      { note: ` ${"n".repeat(200)} ` },
      { note: "n".repeat(201) },
      { prompt: " \n " },
      { prompt: "p".repeat(MAX_NOTE) },
      { prompt: "p".repeat(MAX_NOTE + 1) },
      ...["1", "2", "200", "201", "1000", "2000", "2001", "2.5", "", " 12 ", "abc", "-3", "1e2"].map((maxTurns) => ({ maxTurns })),
      ...MODELS.map((model) => ({ model })),
      ...MODELS.map((model) => ({ reviewer: { model, effort: "" as const, mode: "always" as const } })),
      { effort: "xhigh" as const },
      { reviewer: { model: "", effort: "max" as const, mode: "off" as const } },
    ];
    for (const c of cases) {
      const d = { ...base, ...c };
      expect([c, allValid([d])]).toEqual([c, profileList.safeParse(toProfiles([d])).success]);
    }
    expect(allValid([])).toBe(profileList.safeParse([]).success);
  });

  test("dirty compares the saved form: trimmed text, numbers, and order", () => {
    const d = toDrafts(SAVED);
    const dirty = (list: Draft[]) => !sameProfiles(toProfiles(list), SAVED);
    expect(dirty(d)).toBe(false);
    expect(dirty(change(d, { act: "edit", i: 0, patch: { name: " General  " } }))).toBe(false);
    expect(dirty(change(d, { act: "edit", i: 0, patch: { maxTurns: "040" } }))).toBe(false);
    expect(dirty(change(d, { act: "edit", i: 0, patch: { docs: false } }))).toBe(true);
    expect(dirty(change(d, { act: "edit", i: 0, patch: { languageChecks: true } }))).toBe(true);
    expect(dirty(change(d, { act: "edit", i: 2, patch: { prompt: "Other." } }))).toBe(true);
    const moved = change(d, { act: "move", i: 0, d: 1 });
    expect(dirty(moved)).toBe(true);
    expect(dirty(change(moved, { act: "move", i: 1, d: -1 }))).toBe(false);
    expect(dirty(change(d, { act: "remove", i: 1 }))).toBe(true);
    expect(dirty(change(d, { act: "add" }))).toBe(true);
    const picked = change(d, { act: "edit", i: 0, patch: { skills: toggleSkill([], "p:x", true) } });
    expect(dirty(picked)).toBe(true);
    expect(toProfiles(picked)[0]?.skills).toEqual(["p:x"]);
    expect(dirty(change(picked, { act: "edit", i: 0, patch: { skills: toggleSkill(["p:x"], "p:x", false) } }))).toBe(false);
  });

  test("an Always use mark saves, and a skill that leaves the list (toggle or Clear) loses its mark", () => {
    const d = toDrafts(SAVED);
    const dirty = (list: Draft[]) => !sameProfiles(toProfiles(list), SAVED);
    const picked = change(d, { act: "edit", i: 0, patch: skillsPatch(d[0] as Draft, ["a", "b"]) });
    const marked = change(picked, { act: "edit", i: 0, patch: { alwaysSkills: toggleSkill([], "b", true) } });
    expect(dirty(marked)).toBe(true);
    expect(toProfiles(marked)[0]).toMatchObject({ skills: ["a", "b"], alwaysSkills: ["b"] });
    expect(profileInput.safeParse(toProfiles(marked)[0]).success).toBe(true);
    const untoggled = change(marked, { act: "edit", i: 0, patch: skillsPatch(marked[0] as Draft, toggleSkill(["a", "b"], "b", false)) });
    expect(toProfiles(untoggled)[0]).toMatchObject({ skills: ["a"], alwaysSkills: [] });
    const cleared = change(marked, { act: "edit", i: 0, patch: skillsPatch(marked[0] as Draft, []) });
    expect(dirty(cleared)).toBe(false);
    // A stale mark never reaches the server.
    const stale = change(marked, { act: "edit", i: 0, patch: { skills: ["a"] } });
    expect(toProfiles(stale)[0]?.alwaysSkills).toEqual([]);
  });

  test("toggleSkill adds at the end once and removes every copy", () => {
    expect(toggleSkill(["a"], "b", true)).toEqual(["a", "b"]);
    expect(toggleSkill(["a", "b"], "a", true)).toEqual(["a", "b"]);
    expect(toggleSkill(["a", "b"], "a", false)).toEqual(["b"]);
  });

  test("a blocked tool cannot be ticked; an unmarked tool asks first; any tool unticks", () => {
    expect(tickAction("readOnly", true)).toBe("set");
    expect(tickAction("unmarked", true)).toBe("confirm");
    expect(tickAction("blocked", true)).toBe("none");
    for (const s of ["readOnly", "unmarked", "blocked"] as const) expect(tickAction(s, false)).toBe("set");
    expect(unmarkedQuestion("ctx_execute", "context-mode:context-mode")).toBe(
      "ctx_execute on context-mode:context-mode has no read-only mark. PR Review Inbox cannot check what it does. Allow it in runs of this profile?",
    );
  });

  test("toggleServer and setTools keep the pick order; a tool edit marks the profile dirty", () => {
    const one = toggleServer([], "a", true, ["x"]);
    expect(toggleServer(one, "a", true)).toBe(one);
    const two = toggleServer(one, "b", true);
    expect(two).toEqual([
      { server: "a", tools: ["x"] },
      { server: "b", tools: [] },
    ]);
    expect(setTools(two, "b", ["y"])).toEqual([
      { server: "a", tools: ["x"] },
      { server: "b", tools: ["y"] },
    ]);
    expect(toggleServer(two, "a", false)).toEqual([{ server: "b", tools: [] }]);
    const d = toDrafts(SAVED);
    const dirty = (l: Draft[]) => !sameProfiles(toProfiles(l), SAVED);
    const picked = change(d, { act: "edit", i: 0, patch: { mcp: one } });
    expect(dirty(picked)).toBe(true);
    expect(toProfiles(picked)[0]?.mcp).toEqual(one);
    expect(dirty(change(picked, { act: "edit", i: 0, patch: { mcp: [] } }))).toBe(false);
  });

  test("copy gives every other profile the skills, the Always use marks, and the MCP picks with their tools", () => {
    const mcp = [
      { server: "docs", tools: ["search", "lookup"] },
      { server: "p:graph", tools: ["explore"] },
    ];
    // A stale mark of the source never reaches a target. The Explain profile also takes skills and MCP servers.
    const from = { skills: ["a", "p:b"], alwaysSkills: ["p:b", "gone"], mcp };
    const d = toDrafts([
      p("general", "General", { languageChecks: true, model: "opus" }),
      p("security", "Security", { skills: ["c"], alwaysSkills: ["c"], mcp: [{ server: "old", tools: ["x"] }] }),
      p("explain", "Explain", { explain: true }),
      p("same", "Same", { skills: ["a", "p:b"], alwaysSkills: ["p:b"], mcp }),
    ]);
    const edited = change(d, { act: "edit", i: 0, patch: from });
    expect(copyTargets(edited, 0)).toEqual([1, 2]);
    const copied = change(edited, { act: "copy", i: 0 });
    expect(copied[0]).toBe(edited[0]);
    expect(copied[3]).toBe(edited[3]);
    const out = toProfiles(copied);
    for (const t of out.slice(1)) expect(t).toMatchObject({ skills: ["a", "p:b"], alwaysSkills: ["p:b"], mcp });
    expect(profileList.safeParse(out).success).toBe(true);
    // Only the picks change. The targets get their own lists, so a later tool edit of one profile leaves the others.
    expect(out[1]).toEqual({ ...toProfiles(edited)[1], skills: ["a", "p:b"], alwaysSkills: ["p:b"], mcp } as ProfileInput);
    expect(out[2]?.explain).toBe(true);
    expect(copied[1]?.mcp[0]?.tools).not.toBe(edited[0]?.mcp[0]?.tools);
    const later = change(copied, { act: "edit", i: 1, patch: { mcp: setTools(copied[1]?.mcp ?? [], "docs", ["search"]) } });
    expect(later[2]?.mcp[0]?.tools).toEqual(["search", "lookup"]);
    // Nothing to copy: the same list, so no save starts.
    expect(copyTargets(copied, 0)).toEqual([]);
    expect(change(copied, { act: "copy", i: 0 })).toBe(copied);
    // An empty setup clears the picks of the others.
    const cleared = toProfiles(
      change(change(copied, { act: "edit", i: 0, patch: { skills: [], alwaysSkills: [], mcp: [] } }), { act: "copy", i: 0 }),
    );
    for (const t of cleared) expect(t).toMatchObject({ skills: [], alwaysSkills: [], mcp: [] });
    expect(setupSummary(copied[0] as Draft, "General")).toBe("General has 2 skills and 2 MCP servers. Refuted findings: Hide.");
    expect(setupSummary(toDrafts([p("x", "X", { skills: ["a"] })])[0] as Draft, "X")).toBe(
      "X has 1 skill and no MCP servers. Refuted findings: Hide.",
    );
    // settings-redesign.md 3.7: the copied switches come from the copy column of the switch table.
    expect(COPIED.map(([v]) => v)).toEqual(["show-unsure", "blind-spots"]);
    expect(COPY_WORDS).toBe(
      'the skills, the MCP servers, the refuted findings choice, "Show low-confidence findings", and "Blind-spot checks"',
    );
    expect(copiedText("General", 1)).toBe(`Saved. 1 profile got ${COPY_WORDS} of General.`);
    expect(copiedText("General", 3)).toBe(`Saved. 3 profiles got ${COPY_WORDS} of General.`);
  });

  test("settings-redesign.md 3.2: the Advanced fold names the value of each of its fields, or a problem in them", () => {
    const [plain, rich] = toDrafts([
      p("general", "General"),
      p("x", "X", { advisor: "opus", maxTurns: 300, verifier: { mode: "off", model: null, effort: null }, variants: ["twice"] }),
    ]) as [Draft, Draft];
    expect(advancedSummary(plain)).toBe(`Advisor off, Check step on, Turn cap ${plain.maxTurns}`);
    expect(advancedSummary(rich)).toBe("Advisor on, Check step off, Turn cap 300");
    // Kind Explain hides the check step, so the line leaves it out.
    expect(advancedSummary({ ...rich, explain: true })).toBe("Advisor on, Turn cap 300");
    // The advisor of a review profile can stay out of the reviews. Without an advisor, the box changes nothing.
    expect(advancedSummary({ ...rich, advisorInReviews: false })).toBe("Advisor on except in PR reviews, Check step off, Turn cap 300");
    expect(advancedSummary({ ...rich, advisorInReviews: false, explain: true })).toBe("Advisor on, Turn cap 300");
    expect(advancedSummary({ ...plain, advisorInReviews: false })).toStartWith("Advisor off, ");
    const found = problems({ ...plain, maxTurns: "0", model: "bad model", advisor: "bad model" });
    // Model stays in view, so only the fields of the fold count.
    expect(ADVANCED_FIELDS.filter((f) => found[f])).toEqual(["advisor", "maxTurns"]);
    // Name, note, and prompt stay outside the fold.
    expect(ADVANCED_FIELDS.some((f) => problems({ ...plain, name: "" })[f])).toBe(false);
  });

  test("the refuted findings choice: hide is the default and saves as no key; copy gives demote to the others", () => {
    const d = toDrafts([p("general", "General"), p("security", "Security", { verifier: { mode: "off", model: "m", effort: "high" } })]);
    expect(d[0]?.verifier.outcome).toBe("hide");
    expect(toProfiles(d)[0]?.verifier).toEqual({ mode: "on", model: null, effort: null });
    const demote = change(d, { act: "edit", i: 0, patch: { verifier: { ...(d[0] as Draft).verifier, outcome: "demote" } } });
    expect(toProfiles(demote)[0]?.verifier).toEqual({ mode: "on", model: null, effort: null, outcome: "demote" });
    expect(copyTargets(demote, 0)).toEqual([1]);
    const copied = change(demote, { act: "copy", i: 0 });
    // Only the outcome moves. The mode, model, and effort of the target stay.
    expect(toProfiles(copied)[1]?.verifier).toEqual({ mode: "off", model: "m", effort: "high", outcome: "demote" });
    expect(setupSummary(copied[1] as Draft, "Security")).toBe("Security has no skills and no MCP servers. Refuted findings: Show last.");
    expect(profileList.safeParse(toProfiles(copied)).success).toBe(true);
    expect(profileList.parse(toProfiles(d))[0]?.verifier.outcome).toBeUndefined();
    expect(profileList.parse([{ ...toProfiles(d)[0], verifier: { mode: "on", outcome: "hide" } }])[0]?.verifier).toEqual({
      mode: "on",
      model: null,
      effort: null,
    });
  });

  test("Show unsure findings: a stored profile without it parses with it off; copy carries it on and off and keeps other variants", () => {
    const stored = { ...p("general", "General"), variants: undefined };
    expect(profileList.parse([stored])[0]?.variants).toEqual([]);
    const d = toDrafts([
      p("general", "General", { variants: ["show-unsure"] }),
      p("security", "Security", { variants: ["what-else"] }),
      p("same", "Same", { variants: ["show-unsure", "stack"] }),
    ]);
    expect(copyTargets(d, 0)).toEqual([1]);
    expect(setupSummary(d[0] as Draft, "General")).toBe(
      "General has no skills and no MCP servers. Refuted findings: Hide. Show low-confidence findings: on.",
    );
    const on = change(d, { act: "copy", i: 0 });
    expect(toProfiles(on).map((x) => x.variants)).toEqual([["show-unsure"], ["show-unsure", "what-else"], ["show-unsure", "stack"]]);
    expect(profileList.safeParse(toProfiles(on)).success).toBe(true);
    const off = change(change(on, { act: "edit", i: 1, patch: { variants: ["what-else"] } }), { act: "copy", i: 1 });
    expect(toProfiles(off).map((x) => x.variants)).toEqual([[], ["what-else"], ["stack"]]);
  });

  test("a new profile shows low-confidence findings and has the test pass; copy between Review and Explain leaves the switches of the target", () => {
    const added = change(toDrafts([p("general", "General")]), { act: "add" });
    expect(toProfiles(added)[1]?.variants).toEqual(["show-unsure", "test-pass"]);
    const d = toDrafts([p("general", "Review", { variants: ["show-unsure"] }), p("explain", "Explain", { explain: true })]);
    expect([copyTargets(d, 0), copyTargets(d, 1)]).toEqual([[], []]);
    const skilled = change(d, { act: "edit", i: 1, patch: { skills: ["a"] } });
    expect(toProfiles(change(skilled, { act: "copy", i: 1 }))[0]).toMatchObject({ skills: ["a"], variants: ["show-unsure"] });
  });

  test("Blind-spot checks: copy carries it on and off with Show unsure findings and keeps other variants", () => {
    const d = toDrafts([
      p("general", "General", { variants: ["blind-spots", "show-unsure"] }),
      p("security", "Security", { variants: ["show-unsure", "what-else"] }),
      p("same", "Same", { variants: ["blind-spots", "show-unsure", "stack"] }),
    ]);
    expect(copyTargets(d, 0)).toEqual([1]);
    expect(setupSummary(d[0] as Draft, "General")).toBe(
      "General has no skills and no MCP servers. Refuted findings: Hide. Show low-confidence findings: on. Blind-spot checks: on.",
    );
    const on = change(d, { act: "copy", i: 0 });
    expect(toProfiles(on).map((x) => x.variants)).toEqual([
      ["blind-spots", "show-unsure"],
      ["blind-spots", "show-unsure", "what-else"],
      ["blind-spots", "show-unsure", "stack"],
    ]);
    expect(profileList.safeParse(toProfiles(on)).success).toBe(true);
    const off = change(change(on, { act: "edit", i: 1, patch: { variants: ["what-else"] } }), { act: "copy", i: 1 });
    expect(toProfiles(off).map((x) => x.variants)).toEqual([[], ["what-else"], ["stack"]]);
  });

  test("review-quality-2026.md item 6b: the check model saves and round-trips; empty means the main run model", () => {
    const d = toDrafts([p("general", "General", { model: "opus" })]);
    expect(d[0]?.verifier.model).toBe("");
    expect(toProfiles(d)[0]?.verifier.model).toBeNull();
    const picked = change(d, { act: "edit", i: 0, patch: { verifier: { ...(d[0] as Draft).verifier, model: " sonnet " } } });
    const saved = toProfiles(picked)[0];
    expect(saved).toMatchObject({ model: "opus", verifier: { mode: "on", model: "sonnet" } });
    expect(toDrafts(profileList.parse([saved]))[0]?.verifier.model).toBe("sonnet");
  });

  test("the limits match the shared request schema", () => {
    expect(LIMITS.profiles).toBe(MAX_PROFILES);
    expect(LIMITS.prompt).toBe(MAX_NOTE);
    const ok = (o: Partial<ProfileInput>) => profileInput.safeParse(p("x", "X", o)).success;
    expect(ok({ id: "a".repeat(LIMITS.id) })).toBe(true);
    expect(ok({ id: "a".repeat(LIMITS.id + 1) })).toBe(false);
    expect(ok({ name: "n".repeat(LIMITS.name) })).toBe(true);
    expect(ok({ name: "n".repeat(LIMITS.name + 1) })).toBe(false);
    expect(ok({ note: "n".repeat(LIMITS.note) })).toBe(true);
    expect(ok({ note: "n".repeat(LIMITS.note + 1) })).toBe(false);
    expect(ok({ maxTurns: LIMITS.minTurns })).toBe(true);
    expect(ok({ maxTurns: LIMITS.minTurns - 1 })).toBe(false);
    expect(ok({ maxTurns: LIMITS.maxTurns })).toBe(true);
    expect(ok({ maxTurns: LIMITS.maxTurns + 1 })).toBe(false);
    expect(ok({ maxTurns: 2000 })).toBe(true);
    expect(ok({ maxTurns: 2001 })).toBe(false);
    expect(LIMITS.skills).toBe(200);
    expect(ok({ skills: Array.from({ length: LIMITS.skills }, (_, i) => `s${i}`) })).toBe(true);
    expect(ok({ skills: Array.from({ length: LIMITS.skills + 1 }, (_, i) => `s${i}`) })).toBe(false);
    const servers = (n: number) => Array.from({ length: n }, (_, i) => ({ server: `s${i}`, tools: [] }));
    expect(ok({ mcp: servers(LIMITS.mcp) })).toBe(true);
    expect(ok({ mcp: servers(LIMITS.mcp + 1) })).toBe(false);
    const tools = (n: number) => [{ server: "s", tools: Array.from({ length: n }, (_, i) => `t${i}`) }];
    expect(ok({ mcp: tools(LIMITS.mcpTools) })).toBe(true);
    expect(ok({ mcp: tools(LIMITS.mcpTools + 1) })).toBe(false);
  });
});

describe("autosave payload", () => {
  test("a field with a problem keeps its saved value; the other fields of the change still go", () => {
    const d = toDrafts(SAVED);
    const edited = change(change(d, { act: "edit", i: 0, patch: { name: "  ", note: "New note", maxTurns: "abc" } }), {
      act: "edit",
      i: 1,
      patch: { model: "bad model", effort: "high", reviewer: { model: "a b", effort: "low", mode: "always" } },
    });
    const out = toPayload(edited, SAVED);
    expect(out[0]).toMatchObject({ id: "general", name: "General", note: "New note", maxTurns: 40 });
    expect(out[1]).toMatchObject({ id: "security", model: null, effort: "high", reviewer: { model: null, effort: "low", mode: "always" } });
    expect(profileList.safeParse(out).success).toBe(true);
    // Nothing valid changed: the payload equals the saved list, so no request goes out.
    const invalidOnly = change(d, { act: "edit", i: 0, patch: { name: "" } });
    expect(sameProfiles(toPayload(invalidOnly, SAVED), SAVED)).toBe(true);
  });

  test("a new profile without a saved copy falls back to the new-profile values", () => {
    const d = change(toDrafts(SAVED), { act: "add" });
    const broken = change(d, { act: "edit", i: 3, patch: { name: "", prompt: " ", maxTurns: "1", note: "Kept" } });
    expect(toPayload(broken, SAVED)[3]).toMatchObject({
      id: "new-profile",
      name: "New profile",
      prompt: NEW_PROMPT,
      maxTurns: 100,
      note: "Kept",
    });
    expect(profileList.safeParse(toPayload(broken, SAVED)).success).toBe(true);
  });

  test("model text: empty for the default, an alias, or another ID", () => {
    const aliases = ["opus", "sonnet", "haiku"];
    expect(modelChoice("", aliases)).toBe("");
    expect(modelChoice(" opus ", aliases)).toBe("opus");
    expect(modelChoice("haiku", aliases)).toBe("haiku");
    expect(modelChoice("claude-opus-5-5", aliases)).toBe("other");
    expect(modelChoice("opus", [])).toBe("other");
    expect(toProfiles(toDrafts([p("x", "X", { model: "sonnet", effort: "max" })]))[0]).toMatchObject({ model: "sonnet", effort: "max" });
    const cleared = change(toDrafts([p("x", "X", { model: "sonnet", effort: "max" })]), {
      act: "edit",
      i: 0,
      patch: { model: "  ", effort: "" },
    });
    expect(toProfiles(cleared)[0]).toMatchObject({ model: null, effort: null });
  });
});

describe("pickers", () => {
  test("Select all of skills adds the missing IDs in order and stops at the limit", () => {
    expect(addSkills(["b"], ["a", "b", "c"])).toEqual(["b", "a", "c"]);
    const many = Array.from({ length: LIMITS.skills + 5 }, (_, i) => `s${i}`);
    expect(addSkills([], many)).toHaveLength(LIMITS.skills);
  });

  test("Select all of a server ticks the read-only tools at once, asks once for the unmarked ones, and never ticks a blocked one", () => {
    const tools = [
      { name: "search", safety: "readOnly" as const },
      { name: "note", safety: "unmarked" as const },
      { name: "drop", safety: "blocked" as const },
      { name: "lookup", safety: "readOnly" as const },
      { name: "tag", safety: "unmarked" as const },
    ];
    const r = selectAll(["tag"], tools);
    expect(r.tools).toEqual(["tag", "search", "lookup"]);
    expect(r.unmarked).toEqual(["note"]);
    expect(r.withUnmarked).toEqual(["tag", "search", "lookup", "note"]);
    expect(r.withUnmarked).not.toContain("drop");
    expect(selectAll([], tools.slice(0, 1)).unmarked).toEqual([]);
    const lots = Array.from({ length: LIMITS.mcpTools + 3 }, (_, i) => ({ name: `t${i}`, safety: "readOnly" as const }));
    expect(selectAll([], lots).tools).toHaveLength(LIMITS.mcpTools);
    expect(unmarkedListQuestion(["a"], "s")).toBe(unmarkedQuestion("a", "s"));
    expect(unmarkedListQuestion(["a", "b"], "s")).toBe(
      "These 2 tools on s have no read-only mark: a, b. PR Review Inbox cannot check what they do. Allow them in runs of this profile?",
    );
  });

  test("claude-connectors.md D6: a pick shows the connector label and its gap; a connector pick waits for the connector list", () => {
    const file = (name: string): McpServerDto => ({ name, transport: "stdio", source: "user" });
    const conn = (name: string, label: string, status: McpConnectorDto["status"]): McpConnectorDto => ({
      name,
      transport: "http",
      source: "claudeai",
      label,
      status,
      tools: [],
    });
    // MetaDto.runner.connectors.prefix (src/server/review/catalog.ts).
    const P = "claude_ai_";
    const servers = new Map([["fake-docs", file("fake-docs")]]);
    const connectors = new Map([
      ["claude_ai_Example_Docs", conn("claude_ai_Example_Docs", "claude.ai Example Docs", "connected")],
      ["claude_ai_Example_Tracker", conn("claude_ai_Example_Tracker", "claude.ai Example Tracker", "needs-auth")],
      ["claude_ai_Example_Wiki", conn("claude_ai_Example_Wiki", "claude.ai Example Wiki", "failed")],
      ["claude_ai_Example_Late", conn("claude_ai_Example_Late", "claude.ai Example Late", "pending")],
    ]);
    expect(pickView("fake-docs", servers, connectors, P)).toEqual({ label: "fake-docs", gap: null });
    expect(pickView("gone-docs", servers, undefined, P)).toEqual({ label: "gone-docs", gap: "not found" });
    expect(pickView("claude_ai_Example_Docs", servers, connectors, P)).toEqual({ label: "claude.ai Example Docs", gap: null });
    expect(pickView("claude_ai_Example_Tracker", servers, connectors, P)).toEqual({
      label: "claude.ai Example Tracker",
      gap: "needs sign-in",
    });
    expect(pickView("claude_ai_Example_Wiki", servers, connectors, P).gap).toBe("not connected");
    expect(pickView("claude_ai_Example_Late", servers, connectors, P).gap).toBe("not connected");
    // A connector that the account no longer has.
    expect(pickView("claude_ai_Example_Gone", servers, connectors, P)).toEqual({ label: "claude_ai_Example_Gone", gap: "not found" });
    // The connector list loads, failed, or was not asked for: no claim yet.
    expect(pickView("claude_ai_Example_Gone", servers, undefined, P)).toEqual({ label: "claude_ai_Example_Gone", gap: null });
    // The file list loads or failed: no claim, as before.
    expect(pickView("gone-docs", undefined, connectors, P).gap).toBeNull();
    // A user server with the connector prefix is a server from files.
    expect(pickView("claude_ai_local", new Map([["claude_ai_local", file("claude_ai_local")]]), undefined, P).gap).toBeNull();
    // Meta loads, so the prefix is unknown: no claim on a pick outside the file list.
    expect(pickView("claude_ai_Example_Gone", servers, connectors, undefined).gap).toBeNull();
    expect(pickView("gone-docs", servers, connectors, undefined).gap).toBeNull();
  });
});

describe("the no flag choice", () => {
  test("names the runner default when the server knows it, never the user settings", () => {
    expect(defaultChoice(null)).toBe("Default");
    expect(defaultChoice(undefined)).toBe("Default");
    expect(defaultChoice("xhigh")).toBe("Default (xhigh)");
  });
});

describe("stack, submodules, twice, and Experimental switches", () => {
  test("the Experimental fold has the four unproven variants in evidence order with one short help line each; a hidden variant has no switch", () => {
    // experimental-switches.md section 4: measured switches first, then the switches that are not measured.
    expect(EXPERIMENTAL.map(([v]) => v)).toEqual(["what-else", "obligations", "spec-focus", "blind-spots"]);
    // The user decision of 2026-12-10: "Blind-spot checks" is an opt-in switch, and its help ends with its recorded verdict.
    const [, blindLabel, blindHelp] = EXPERIMENTAL.find(([v]) => v === "blind-spots") ?? [];
    expect(blindLabel).toBe("Blind-spot checks");
    expect(blindHelp?.startsWith("A risk that the code proves becomes a finding.")).toBe(true);
    expect(blindHelp).toContain(
      "defects in changed tests and wrong or contradictory statements in changed documents. Most of them are minor.",
    );
    expect(blindHelp?.endsWith(verdictText("blind-spots"))).toBe(true);
    // tests-and-docs.md WP-TD1: the verdict of 2026-12-10 belongs to the first text, so the help does not claim it.
    expect(verdictText("blind-spots")).toBe("Not measured. No run has measured the gain of the new checks.");
    // settings-redesign.md 3.3 and 3.6: "Show low-confidence findings" sits in the Check step block. Its help keeps its verdict.
    const [unsureVariant, unsureLabel, unsureHelp] = SHOW_UNSURE;
    expect(unsureVariant).toBe("show-unsure");
    expect(unsureLabel).toBe("Show low-confidence findings");
    expect(unsureHelp?.startsWith("At Balanced, a low-confidence finding above nit shows in Drafts at minor")).toBe(true);
    expect(unsureHelp).toContain("It is on by default, because");
    expect(unsureHelp?.endsWith(verdictText("show-unsure"))).toBe(true);
    expect(withVariant(["what-else"], "show-unsure", true)).toEqual(["show-unsure", "what-else"]);
    // The user decision of 2026-11-29: "What else?" names its cost and its precedence over and under the other switches.
    const [, label, help] = EXPERIMENTAL.find(([v]) => v === "what-else") ?? [];
    expect(label).toBe("What else?");
    expect(help).not.toContain("Second look");
    expect(help).toContain("Thorough review turns it off.");
    expect(help).toContain("It turns off Extra pass over changed tests.");
    expect(SWITCHES.find(([v]) => v === "twice")?.[2]).toContain("It turns off What else? and Extra pass over changed tests.");
    expect(help).not.toContain("Three focused passes");
    // measurement.md B6: the help ends with the recorded verdict (src/shared/verdicts.json), which names its usage.
    expect(help).toContain(verdictText("what-else"));
    expect(help).toContain("The extra step added known problems found");
    expect(help).toContain("times the review without it.");
    for (const [v, , help] of EXPERIMENTAL.filter(([v]) => v === "spec-focus")) {
      expect(help.endsWith(verdictText(v)), v).toBe(true);
      expect(withVariant([], v, true)).toEqual([v]);
    }
    for (const [, label, help] of SWITCHES) {
      expect(label.length).toBeGreaterThan(0);
      for (const s of help.split(/(?<=[.!?])\s+/)) expect(s.split(/\s+/).length).toBeLessThanOrEqual(20);
    }
    expect(EXPERIMENTAL.some(([v]) => (v as string) === "lists2")).toBe(false);
  });

  test("settings-redesign.md 3.6: one table gives each switch a hand-set tier; the tiers keep the Experimental count", () => {
    expect(SWITCHES.map(([v, , , tier]) => `${v}:${tier}`)).toEqual([
      "stack:context",
      "submodules:context",
      "twice:more-usage",
      "test-pass:more-usage",
      "show-unsure:check",
      "what-else:experimental",
      "obligations:experimental",
      "spec-focus:experimental",
      "blind-spots:experimental",
    ]);
    expect(switchesOf("check")).toEqual([SHOW_UNSURE]);
    // Show low-confidence findings is no Experimental switch, so the fold, the closed row, and the brief do not count it.
    const [d] = toDrafts([p("x", "X", { variants: ["show-unsure", "spec-focus"] })]) as [Draft];
    expect(rowSummary(d, "default model, default effort")).toBe("Runs with default model, default effort. Experimental: 1 on.");
    // test-pass is on by default, so the closed row names only the opt-in switches.
    const [t] = toDrafts([p("x", "X", { variants: ["test-pass", "twice"] })]) as [Draft];
    expect(rowSummary(t, "default model, default effort")).toBe("Runs with default model, default effort. Thorough review.");
    // test-pass.md section 4: the help names the size limit, the usage, and the switches that win over it.
    const passHelp = SWITCHES.find(([v]) => v === "test-pass")?.[2] ?? "";
    expect(passHelp).toContain(`from ${TEST_PASS_MIN_LINES} changed test lines`);
    expect(passHelp).toContain("Thorough review and What else? turn it off.");
    expect(passHelp.endsWith(verdictText("test-pass"))).toBe(true);
    expect(verdictText("test-pass")).toBe(
      "Measured on 29 cases: proven gain. The extra step added known problems found +18.2 points (90% range +6.5 to +30.3). Usage 1.29 times the review without it.",
    );
    // A hidden variant has no row, so a save keeps it untouched.
    expect(SWITCHES.some(([v]) => (v as string) === "lists2" || (v as string) === "recheck")).toBe(false);
  });

  test("withVariant changes only its own name and keeps the VARIANTS order", () => {
    expect(withVariant(["blind-spots", "lists2"], "stack", true)).toEqual(["blind-spots", "lists2", "stack"]);
    expect(withVariant(["lists2", "stack", "submodules"], "stack", false)).toEqual(["lists2", "submodules"]);
    expect(withVariant([], "submodules", false)).toEqual([]);
    expect(withVariant(["submodules"], "submodules", true)).toEqual(["submodules"]);
    expect(withVariant(["stack", "obligations"], "twice", true)).toEqual(["obligations", "stack", "twice"]);
    expect(withVariant(["twice", "obligations"], "twice", false)).toEqual(["obligations"]);
    expect(withVariant(["twice", "obligations"], "what-else", true)).toEqual(["obligations", "twice", "what-else"]);
    expect(withVariant(["what-else", "lists2"], "what-else", false)).toEqual(["lists2"]);
  });

  test("an edit of the switch saves the server form, so the saved list compares equal", () => {
    // lists2 has no switch in the editor, so a save must keep it.
    const saved = p("general", "General", { variants: ["blind-spots", "lists2"] });
    const next = change(toDrafts([saved]), {
      act: "edit",
      i: 0,
      patch: { variants: withVariant(["blind-spots", "lists2"], "stack", true) },
    });
    const out = toProfiles(next);
    const parsed = profileInput.parse(out[0]);
    expect(parsed.variants).toEqual(["blind-spots", "lists2", "stack"]);
    expect(sameProfiles(out, [parsed])).toBe(true);
    expect(toProfiles(change(next, { act: "duplicate", i: 0 }))[1]?.variants).toEqual(["blind-spots", "lists2", "stack"]);
  });
});

describe("shipped profile edits and Duplicate", () => {
  const shipped = p("general", "Review", { maxTurns: 100, modules: ["security"], reviewer: { model: null, effort: "high", mode: "auto" } });
  const names = { module: (m: string) => m.toUpperCase(), volume: (v: string) => v };

  test("editedOf lists the fields that differ from the shipped profile, in form order", () => {
    const [d] = toDrafts([shipped]) as [Draft];
    expect(editedOf(d, shipped)).toEqual([]);
    const e = { ...d, prompt: "Mine.", maxTurns: "60", reviewer: { ...d.reviewer, mode: "off" as const } };
    expect(editedOf(e, shipped)).toEqual(["prompt", "reviewer", "maxTurns"]);
    expect(SHIPPED_FIELDS.map(([k]) => k)).not.toContain("variants");
  });

  test("editedOf compares the saved form of each field, so only a real change shows a reset", () => {
    const [d] = toDrafts([shipped]) as [Draft];
    // The server trims text and stores "" as no flag, so these are no edits.
    expect(editedOf({ ...d, name: " Review ", model: "  ", maxTurns: " 100 " }, shipped)).toEqual([]);
    // A mark without its skill is not saved (profileInput).
    expect(editedOf({ ...d, alwaysSkills: ["gone"] }, shipped)).toEqual([]);
    // An empty name or a bad turn cap differs from the shipped value, so the reset can bring the field back.
    expect(editedOf({ ...d, name: "", maxTurns: "x" }, shipped)).toEqual(["name", "maxTurns"]);
    expect(editedOf({ ...d, docs: false, effort: "max", skills: ["a"], alwaysSkills: ["a"] }, shipped)).toEqual([
      "docs",
      "skills",
      "alwaysSkills",
      "effort",
    ]);
    expect(editedOf({ ...d, verifier: { ...d.verifier, effort: "low" }, mcp: [{ server: "s", tools: [] }] }, shipped)).toEqual([
      "mcp",
      "verifier",
    ]);
  });

  test("the skills reset of one row resets the skills and then the Always use marks", () => {
    let list = change(toDrafts([shipped]), { act: "edit", i: 0, patch: { skills: ["a", "b"], alwaysSkills: ["b"] } });
    expect(editedOf(list[0] as Draft, shipped)).toEqual(["skills", "alwaysSkills"]);
    for (const field of ["skills", "alwaysSkills"] as const) list = change(list, { act: "reset", i: 0, field, shipped });
    expect(editedOf(list[0] as Draft, shipped)).toEqual([]);
  });

  test("fieldWords names a field inside a sentence, and resetHint shows a short shipped value", () => {
    expect(fieldWords("maxTurns")).toBe("turn cap");
    expect(fieldWords("jiraFamily")).toBe("parent and sub-tasks");
    expect(fieldWords("mcp")).toBe("MCP servers");
    expect(resetHint("100")).toBe("Reset to the shipped value: 100");
    expect(resetHint("x".repeat(60))).toBe(`Reset to the shipped value: ${"x".repeat(60)}`);
    expect(resetHint("x".repeat(61))).toBe("Reset to the shipped value");
    expect(resetHint("Line one.\nLine two.")).toBe("Reset to the shipped value");
  });

  // docs/plans/review-v2/jira-wait-attachments.md WP-JW4: the switch "Wait for the Jira task".
  test("waitJira is a shipped field after the parent and sub-tasks: edit, value words, reset, and no copy", () => {
    const keys: string[] = SHIPPED_FIELDS.map(([k]) => k);
    expect(keys.indexOf("waitJira")).toBe(keys.indexOf("jiraFamily") + 1);
    expect(fieldWords("waitJira")).toBe("wait for the task");
    let list = change(toDrafts([shipped, p("perf", "Perf", { maxTurns: 100, modules: ["security"] })]), {
      act: "edit",
      i: 0,
      patch: { waitJira: true },
    });
    expect(toProfiles(list)[0]?.waitJira).toBe(true);
    expect(editedOf(list[0] as Draft, shipped)).toEqual(["waitJira"]);
    expect(shippedStatus(["waitJira"], [])).toBe("Shipped profile. You changed: Wait for the task.");
    expect(valueText("waitJira", shipped, names)).toBe("Off");
    expect(valueText("waitJira", { ...shipped, waitJira: true }, names)).toBe("On");
    // "Copy tools and switches" leaves it, as it leaves the parent and sub-tasks.
    expect(copyTargets(list, 0)).toEqual([]);
    list = change(list, { act: "reset", i: 0, field: "waitJira", shipped });
    expect(toProfiles(list)[0]?.waitJira).toBe(false);
    expect(editedOf(list[0] as Draft, shipped)).toEqual([]);
  });

  test("Reset to shipped sets one field back and keeps the other edits", () => {
    let list = change(toDrafts([shipped]), { act: "edit", i: 0, patch: { prompt: "Mine.", maxTurns: "60" } });
    list = change(list, { act: "reset", i: 0, field: "prompt", shipped });
    expect(toProfiles(list)[0]).toEqual({ ...shipped, maxTurns: 60 });
    expect(editedOf(list[0] as Draft, shipped)).toEqual(["maxTurns"]);
    // A skill reset drops the Always use marks of the skills that leave.
    list = change(list, { act: "edit", i: 0, patch: { skills: ["a"], alwaysSkills: ["a"] } });
    list = change(list, { act: "reset", i: 0, field: "skills", shipped });
    expect(toProfiles(list)[0]).toMatchObject({ skills: [], alwaysSkills: [] });
  });

  test("Duplicate adds a user profile with every field after its source, with a unique name and ID, and focuses its name", () => {
    let list = change(toDrafts([shipped, SAVED[2] as ProfileInput]), { act: "edit", i: 0, patch: { prompt: "Mine." } });
    list = change(list, { act: "duplicate", i: 0 });
    list = change(list, { act: "duplicate", i: 0 });
    const out = toProfiles(list);
    expect(out.map((x) => [x.id, x.name])).toEqual([
      ["general", "Review"],
      ["review-copy-2", "Review copy 2"],
      ["review-copy", "Review copy"],
      ["explain", "Explain"],
    ]);
    expect(out[2]).toEqual({ ...shipped, id: "review-copy", name: "Review copy", prompt: "Mine." });
    expect(new Set(list.map((d) => d.key)).size).toBe(4);
    expect(profileList.safeParse(out).success).toBe(true);
    // The copy does not share nested values with its source.
    list = change(list, { act: "edit", i: 2, patch: { modules: [] } });
    expect(toProfiles(list)[0]?.modules).toEqual(["security"]);
    expect(focusAfter({ act: "duplicate", i: 0 }, 4)).toBe(profileId(1, "name"));
    // A long name stays within the limit, and a full list takes no copy.
    const long = change(toDrafts([p("x", "n".repeat(LIMITS.name))]), { act: "duplicate", i: 0 });
    expect(toProfiles(long)[1]?.name.length).toBeLessThanOrEqual(LIMITS.name);
    const full = toDrafts(Array.from({ length: MAX_PROFILES }, (_, i) => p(`p${i}`, `P${i}`)));
    expect(change(full, { act: "duplicate", i: 0 })).toBe(full);
  });

  test("the agent pickers name the value of the main run when it is known", () => {
    expect(sameAsMain("opus")).toBe("Same as the main run (opus)");
    expect(sameAsMain("")).toBe("Same as the main run");
    expect(sameAsMain(undefined)).toBe("Same as the main run");
  });

  test("valueText gives plain words for the shipped value dialog", () => {
    expect(valueText("prompt", shipped, names)).toBe("Check Review.");
    expect(valueText("maxTurns", shipped, names)).toBe("100");
    expect(valueText("docs", shipped, names)).toBe("On");
    expect(valueText("modules", shipped, names)).toBe("SECURITY");
    expect(valueText("model", shipped, names)).toBe("Default");
    expect(valueText("reviewer", shipped, names)).toBe("Auto, model same as the main run, effort high");
    expect(valueText("verifier", shipped, names)).toBe("On, model same as the main run, effort medium, refuted findings hide");
    expect(valueText("mcp", { ...shipped, mcp: [{ server: "docs", tools: ["a", "b"] }] }, names)).toBe("docs (a, b)");
    expect(valueText("skills", shipped, names)).toBe("None");
  });
});

// docs/plans/settings-redesign.md sections 3.1, 3.4, and 3.5: one open profile, the closed row, the Kind control, and the shipped status.
describe("profile list, Kind, and shipped status", () => {
  test("one profile is open: the profile of the URL, else the first; Add and Duplicate open the new profile, where focusAfter points", () => {
    const d = toDrafts(SAVED);
    const [a, b, c] = d.map((x) => x.key) as [number, number, number];
    expect(firstOpen(d, null)).toBe(a);
    expect(firstOpen(d, "explain")).toBe(c);
    // An unknown or removed profile ID opens the first profile.
    expect(firstOpen(d, "gone")).toBe(a);
    expect(firstOpen([], "general")).toBeNull();

    const add: Change = { act: "add" };
    const added = change(d, add);
    expect(openAfter(add, added, b)).toBe(added.at(-1)?.key as number);
    expect(focusAfter(add, added.length)).toBe(profileId(added.length - 1, "name"));
    const dup: Change = { act: "duplicate", i: 0 };
    const copied = change(d, dup);
    expect(openAfter(dup, copied, c)).toBe(copied[1]?.key as number);
    expect(focusAfter(dup, copied.length)).toBe(profileId(1, "name"));
    // The other changes keep the open profile. A move keeps the key, so the moved profile stays open.
    for (const other of [
      { act: "move", i: 0, d: 1 },
      { act: "remove", i: 1 },
      { act: "edit", i: 0, patch: { name: "X" } },
    ] satisfies Change[])
      expect(openAfter(other, change(d, other), a)).toBe(a);
    expect(openAfter({ act: "remove", i: 0 }, change(d, { act: "remove", i: 0 }), null)).toBeNull();
  });

  test("Kind writes the stored explain flag; Explain to Review gives back the checks, the volume, the agents, and the check step", () => {
    const rich = p("general", "General", {
      modules: ["security", "tests"],
      volume: "thorough",
      reviewer: { model: "haiku", effort: "low", mode: "always" },
      verifier: { mode: "off", model: "opus", effort: "high", outcome: "demote" },
      variants: ["blind-spots", "show-unsure"],
    });
    const start = toDrafts([rich]);
    const explain = change(start, { act: "edit", i: 0, patch: { explain: true } });
    expect(toProfiles(explain)[0]).toEqual({ ...rich, explain: true });
    expect(profileInput.parse(toProfiles(explain)[0])).toEqual({ ...rich, explain: true });
    const back = change(explain, { act: "edit", i: 0, patch: { explain: false } });
    expect(toProfiles(back)).toEqual([rich]);
    expect(sameProfiles(toProfiles(back), [rich])).toBe(true);
    // The shipped value dialog and the reset name the kind.
    expect(SHIPPED_FIELDS.find(([k]) => k === "explain")?.[1]).toBe("Kind");
    expect(fieldWords("explain")).toBe("kind");
    const names = { module: String, volume: String };
    expect(valueText("explain", rich, names)).toBe("Review");
    expect(valueText("explain", { ...rich, explain: true }, names)).toBe("Explain");
  });

  test("the shipped badge counts the edits and the updates; a user profile is Yours", () => {
    expect(shippedBadge(null)).toBe("Yours");
    expect(shippedBadge([])).toBe("Shipped");
    expect(shippedBadge(["prompt"])).toBe("Shipped, 1 edit");
    expect(shippedBadge(["prompt", "modules"])).toBe("Shipped, 2 edits");
    // A field that the user reset leaves the update count at once, before the server reads the save.
    expect(newerOf(["prompt"], ["prompt", "maxTurns"])).toEqual(["prompt"]);
    expect(newerOf(null, ["prompt"])).toEqual([]);
    expect(updatesBadge([])).toBeNull();
    expect(updatesBadge(["prompt"])).toBe("1 update");
    expect(updatesBadge(["prompt", "modules"])).toBe("2 updates");
  });

  test("the status line names the profile kind, the edited fields in form order, and the fields with a newer shipped version", () => {
    expect(shippedStatus(null, [])).toBe("Your own profile. It gets no shipped updates.");
    expect(shippedStatus([], [])).toBe("Shipped profile. It gets each shipped update.");
    expect(shippedStatus(["prompt", "modules"], [])).toBe("Shipped profile. You changed: Prompt, Checks.");
    expect(shippedStatus(["prompt", "modules"], ["prompt"])).toBe(
      "Shipped profile. You changed: Prompt, Checks. A newer shipped version exists for Prompt.",
    );
    expect(shippedStatus(["explain", "prompt", "modules"], ["explain", "prompt", "modules"])).toBe(
      "Shipped profile. You changed: Kind, Prompt, Checks. A newer shipped version exists for Kind, Prompt, and Checks.",
    );
    expect(shippedStatus(["prompt", "mcp"], ["prompt", "mcp"])).toEndWith("exists for Prompt and MCP servers.");
  });

  test("the closed row names the setup, the opt-in context, the tools, and the Experimental switches that are on", () => {
    const [plain, rich] = toDrafts([
      p("general", "General"),
      p("x", "X", {
        variants: ["twice", "stack", "spec-focus", "blind-spots", "show-unsure"],
        skills: ["a", "b"],
        mcp: [{ server: "docs", tools: [] }],
      }),
    ]) as [Draft, Draft];
    expect(rowSummary(plain, "default model, default effort")).toBe("Runs with default model, default effort.");
    // show-unsure is a check box under Show, not an Experimental switch.
    expect(rowSummary(rich, "opus, high effort")).toBe(
      "Runs with opus, high effort. Stacked PRs, Thorough review. 2 skills, 1 MCP server. Experimental: 2 on.",
    );
    expect(rowSummary({ ...plain, mcp: [{ server: "docs", tools: [] }] }, "opus, high effort")).toBe(
      "Runs with opus, high effort. 1 MCP server.",
    );
    expect(missingText([], [])).toBe("");
    expect(missingText(["b"], ["claude.ai Example Tracker (needs sign-in)"])).toBe(
      "Not found: b. claude.ai Example Tracker (needs sign-in).",
    );
  });
});

// AC-B205, AC-B206: the Advisor field of the profile editor (docs/plans/review-v2/advisor.md).
describe("advisor", () => {
  const [d] = toDrafts([p("perf", "Perf")]) as [Draft];

  test("Off is the empty field, and a saved profile without the field reads as off", () => {
    expect(d.advisor).toBe("");
    expect(toProfiles([{ ...d, advisor: " opus " }])[0]?.advisor).toBe("opus");
    expect(toProfiles([{ ...d, advisor: "  " }])[0]?.advisor).toBeNull();
    const { advisor: _, ...old } = p("old", "Old");
    expect(profileInput.parse(old).advisor).toBeNull();
    expect(valueText("advisor", p("perf", "Perf"), { module: String, volume: String })).toBe("Off");
    expect(valueText("advisor", p("perf", "Perf", { advisor: "fable" }), { module: String, volume: String })).toBe("fable");
  });

  test("Haiku and an advisor below the main or check model are problems, and the payload keeps the saved advisor", () => {
    expect(problems({ ...d, advisor: "haiku" }).advisor).toBe("A Haiku model cannot be an advisor.");
    expect(problems({ ...d, model: "opus", advisor: "sonnet" }).advisor).toBe(
      "The advisor ranks below the model opus. Pick an advisor at or above it.",
    );
    expect(problems({ ...d, verifier: { ...d.verifier, model: "fable" }, advisor: "claude-opus-5-5" }).advisor).toBeTruthy();
    expect(problems({ ...d, advisor: "bad name" }).advisor).toBeTruthy();
    for (const ok of [
      { advisor: "opus" },
      { model: "sonnet", advisor: "opus" },
      { model: "opus", advisor: "opus" },
      { model: "claude-sonnet-5-5", advisor: "fable" },
      { advisor: "some-model" },
    ])
      expect(problems({ ...d, ...ok }).advisor).toBeUndefined();
    const saved = [p("perf", "Perf", { advisor: "opus" })];
    expect(toPayload([{ ...d, advisor: "haiku" }], saved)[0]?.advisor).toBe("opus");
    expect(toPayload([{ ...d, advisor: "fable" }], saved)[0]?.advisor).toBe("fable");
    // A model change can cause the problem: the model, the check model, and the advisor keep their saved values together.
    const pair = [p("perf", "Perf", { model: "sonnet", advisor: "sonnet" })];
    const [s] = toDrafts(pair) as [Draft];
    expect(toPayload([{ ...s, model: "opus" }], pair)[0]).toMatchObject({ model: "sonnet", advisor: "sonnet" });
    expect(toPayload([{ ...s, verifier: { ...s.verifier, model: "opus" } }], pair)[0]?.verifier.model).toBeNull();
    expect(toPayload([{ ...s, model: "opus", advisor: "opus" }], pair)[0]).toMatchObject({ model: "opus", advisor: "opus" });
  });

  test("a model with a syntax error keeps the saved advisor when the saved model ranks above the new advisor", () => {
    const saved = [p("perf", "Perf", { model: "opus" })];
    const [s] = toDrafts(saved) as [Draft];
    const out = toPayload([{ ...s, model: "bad name", advisor: "sonnet" }], saved);
    expect(out[0]).toMatchObject({ model: "opus", advisor: null });
    expect(profileList.safeParse(out).success).toBe(true);
    const check = [p("perf", "Perf", { verifier: { mode: "on", model: "opus", effort: null } })];
    const [c] = toDrafts(check) as [Draft];
    const out2 = toPayload([{ ...c, verifier: { ...c.verifier, model: "bad name" }, advisor: "sonnet" }], check);
    expect(out2[0]).toMatchObject({ advisor: null, verifier: { model: "opus" } });
    expect(profileList.safeParse(out2).success).toBe(true);
    expect(toPayload([{ ...s, model: "bad name", advisor: "fable" }], saved)[0]?.advisor).toBe("fable");
  });

  test("advisorInReviews is a shipped field: the diff, the shipped value, the save, and its reset", () => {
    const shipped = p("perf", "Perf", { advisor: "fable", advisorInReviews: false });
    const [draft] = toDrafts([shipped]) as [Draft];
    const [on] = change([draft], { act: "edit", i: 0, patch: { advisorInReviews: true } }) as [Draft];
    expect(editedOf(on, shipped)).toEqual(["advisorInReviews"]);
    expect(sameProfiles(toPayload([on], [shipped]), [shipped])).toBe(false);
    expect(toPayload([on], [shipped])[0]?.advisorInReviews).toBe(true);
    expect(valueText("advisorInReviews", shipped, { module: String, volume: String })).toBe("Off");
    expect(shippedStatus(["advisorInReviews"], [])).toContain("You changed: Advisor in PR reviews.");
    const [back] = change([on], { act: "reset", i: 0, field: "advisorInReviews", shipped }) as [Draft];
    expect(editedOf(back, shipped)).toEqual([]);
    const { advisorInReviews: _, ...old } = shipped;
    expect(profileInput.parse(old).advisorInReviews).toBe(true);
  });

  test("the advisor is a shipped field with its own reset", () => {
    expect(SHIPPED_FIELDS.map(([k]) => k)).toContain("advisor");
    expect(editedOf({ ...d, advisor: "opus" }, p("perf", "Perf"))).toEqual(["advisor"]);
    expect(change([d], { act: "reset", i: 0, field: "advisor", shipped: p("perf", "Perf") })[0]?.advisor).toBe("");
  });
});
