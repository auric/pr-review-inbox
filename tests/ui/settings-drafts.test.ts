// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The pure parts of Settings and the task drafts: the stop note next to Save, the task rules of a repository, and the stored drafts.
import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { RepoTaskSettingsDto } from "../../src/shared/dto";
import type { ShellMode } from "../../src/shared/task";
import { stopNote, storedUrl } from "../../src/web/settings/connection";
import { commandsSummary, parseRules, ruleRows } from "../../src/web/settings/repoRules";
import {
  EMPTY_FORM,
  loadAnswer,
  loadEdit,
  loadForm,
  loadPrText,
  loadTaskDraft,
  markPrTextSent,
  prSlot,
  saveAnswer,
  saveEdit,
  saveForm,
  savePrText,
  saveTaskDraft,
} from "../../src/web/tasks/drafts";
import { TellClaude } from "../../src/web/tasks/TellClaude";

describe("stopNote", () => {
  const URL = "https://forge.example.com/context";
  test("a new URL stops every run; the same URL with another spelling stops none", () => {
    expect(stopNote(URL, "https://other.example.com", "", 2)).toBe("2 runs will stop. A new URL stops every run.");
    expect(stopNote(URL, "https://forge.example.com/context/", "", 2)).toBeNull();
    expect(storedUrl(" https://forge.example.com/context// ")).toBe(URL);
  });
  test("a typed token may sign in as another user; no runs, no saved URL, or a refused URL give no note", () => {
    expect(stopNote(URL, URL, "token", 1)).toBe("1 run will stop if this token signs in as another user.");
    expect(stopNote(URL, "https://other.example.com", "", 0)).toBeNull();
    expect(stopNote(null, "https://other.example.com", "token", 3)).toBeNull();
    expect(stopNote(URL, "ftp://forge.example.com", "", 3)).toBeNull();
    expect(stopNote(URL, "https://user:pw@forge.example.com", "", 3)).toBeNull();
  });
});

describe("parseRules", () => {
  const base = { specDir: "specs/{key}/", approvals: 1, excludeGlobs: null, lineBudget: 400, maxOpen: 2 };
  test("valid rows give the values to save, and empty excluded files give null", () => {
    const rows = { ...ruleRows(base), specDir: "docs/{key}/", approvals: "0", exclude: " *.lock \n\n dist/** ", budget: "900" };
    expect(parseRules(rows, base)).toEqual({
      rules: { specDir: "docs/{key}/", approvals: 0, excludeGlobs: ["*.lock", "dist/**"], lineBudget: 900, maxOpen: 2 },
      problems: {},
    });
    expect(parseRules(ruleRows(base), base).rules).toEqual(base);
  });
  test("a value out of the server bounds keeps its stored value and names its problem", () => {
    const rows = { ...ruleRows(base), specDir: "../up", approvals: "21", budget: "1.5", maxOpen: "", exclude: "x".repeat(201) };
    const r = parseRules(rows, base);
    expect(r.rules).toEqual(base);
    expect(r.problems).toEqual({
      specDir: "Use a relative folder with / separators.",
      approvals: "Enter a whole number from 0 to 20.",
      budget: "Enter a whole number from 1 to 100000.",
      maxOpen: "Enter a whole number from 1 to 20.",
      exclude: "Enter 50 globs at most, each with 200 characters at most.",
    });
    expect(parseRules({ ...ruleRows(base), specDir: " " }, base).problems.specDir).toBe("Enter a folder.");
  });
});

// settings-redesign.md section 2.2: the line of a closed row of "Repository commands and rules".
describe("commandsSummary", () => {
  // Only the list lengths and the mode count.
  const rows = (commands: number, mode: ShellMode, patterns: number) => ({
    commands: Array(commands).fill({}) as RepoTaskSettingsDto["commands"],
    shellMode: mode,
    allow: Array(patterns).fill({}) as RepoTaskSettingsDto["allow"],
  });
  test("counts the commands and, in the Allowlist mode only, the patterns", () => {
    expect(commandsSummary(rows(3, "allowlist", 2))).toBe("3 commands, Allowlist, 2 patterns");
    expect(commandsSummary(rows(1, "allowlist", 1))).toBe("1 command, Allowlist, 1 pattern");
    expect(commandsSummary(rows(0, "allowlist", 0))).toBe("No commands, Allowlist, 0 patterns");
    expect(commandsSummary(rows(0, "any", 2))).toBe("No commands, Most commands");
    expect(commandsSummary(rows(1, "unrestricted", 0))).toBe("1 command, Unrestricted");
  });
});

describe("task drafts", () => {
  afterEach(() => Reflect.deleteProperty(globalThis, "localStorage"));
  const memory = () => {
    const m = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => m.get(k) ?? null,
        setItem: (k: string, v: string) => void m.set(k, v),
        removeItem: (k: string) => void m.delete(k),
      },
    });
    return m;
  };

  test("a draft stays per task and slot, and an empty text removes it", () => {
    const m = memory();
    saveTaskDraft(7, "tell:3", "Rename the flag.");
    saveTaskDraft(8, "tell:3", "Other task.");
    expect(loadTaskDraft(7, "tell:3")).toBe("Rename the flag.");
    expect(loadTaskDraft(7, "tell:4")).toBe("");
    saveTaskDraft(7, "tell:3", "");
    expect(m.has("rl:task:7:tell:3")).toBe(false);
    expect(loadTaskDraft(8, "tell:3")).toBe("Other task.");
  });

  test("the Tell box starts on its stored draft, not on the text of a stopped send", () => {
    memory();
    saveTaskDraft(7, "tell:3", "Newer text.");
    const html = renderToStaticMarkup(
      createElement(TellClaude, {
        draft: { task: 7, part: 3 },
        runner: "Runner",
        box: "open",
        pending: false,
        restore: { id: 1, text: "Stopped send." },
        onSend: async () => {},
      }),
    );
    expect(html).toContain("Newer text.");
    expect(html).not.toContain("Stopped send.");
  });

  test("an answer keeps its option and note; a damaged or cleared answer gives null", () => {
    const m = memory();
    saveAnswer(7, 12, { choice: 1, text: "Only on Windows." });
    expect(loadAnswer(7, 12)).toEqual({ choice: 1, text: "Only on Windows." });
    m.set("rl:task:7:q:13", "{not json");
    m.set("rl:task:7:q:14", JSON.stringify({ choice: "1", text: "x" }));
    expect(loadAnswer(7, 13)).toBeNull();
    expect(loadAnswer(7, 14)).toBeNull();
    saveAnswer(7, 12, null);
    expect(loadAnswer(7, 12)).toBeNull();
  });

  test("an edit keeps the text that it began on, stays in its task, and is gone when the server has the same text", () => {
    const m = memory();
    saveEdit(7, "doc:card", { base: "Old.", text: "Mine." });
    expect(loadEdit(7, "doc:card", "Newer.")).toEqual({ base: "Old.", text: "Mine." });
    expect(loadEdit(7, "doc:card", "Mine.")).toBeNull();
    expect(loadEdit(8, "doc:card", "Old.")).toBeNull();
    m.set("rl:task:7:note", JSON.stringify({ text: "x" }));
    expect(loadEdit(7, "note", "")).toBeNull();
    saveEdit(7, "doc:card", null);
    expect(m.has("rl:task:7:doc:card")).toBe(false);
  });

  test("a PR text stays per part and repository, keeps only typed fields, and gets the sent mark", () => {
    const m = memory();
    savePrText(7, prSlot(3), { head: "a1", title: "" });
    expect(loadPrText(7, prSlot(3))).toEqual({ head: "a1", title: "" });
    expect(loadPrText(7, prSlot(3, 9))).toBeNull();
    markPrTextSent(7, prSlot(3));
    expect(loadPrText(7, prSlot(3))).toEqual({ head: "a1", title: "", sent: true });
    markPrTextSent(7, prSlot(4));
    expect(m.size).toBe(1);
    savePrText(7, prSlot(4), { head: null });
    expect(loadPrText(7, prSlot(4))).toBeNull();
  });

  test("the Build form keeps its fields, and an empty form keeps nothing", () => {
    const m = memory();
    expect(loadForm()).toBeNull();
    saveForm({ ...EMPTY_FORM, key: "PROJ-1", note: "Read the guide." });
    expect(loadForm()).toEqual({ ...EMPTY_FORM, key: "PROJ-1", note: "Read the guide." });
    m.set("rl:task:0:form", '{"key":3,"repo":"PROJ/app"}');
    expect(loadForm()).toEqual({ ...EMPTY_FORM, repo: "PROJ/app" });
    saveForm(EMPTY_FORM);
    expect(m.size).toBe(0);
  });

  test("blocked or absent storage keeps nothing and throws nothing", () => {
    expect(loadTaskDraft(1, "again")).toBe("");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("blocked");
      },
    });
    expect(() => saveTaskDraft(1, "again", "text")).not.toThrow();
    expect(loadTaskDraft(1, "again")).toBe("");
    expect(loadAnswer(1, 2)).toBeNull();
  });
});
