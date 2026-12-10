// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Pure helpers of Gate LR-G1 (docs/plans/review-v2/linked-repos.md section 11): the prompts and the verdicts over stream-json events.
// They start no process.
import { EXPLORER_AGENT, MAIN_AGENT } from "../../src/server/review/claude";
import { sandboxRefusal } from "../../src/shared/run-log";
import type { Fact } from "./session";
import { agentCall, callOutcome, type Outcome } from "./workflow";

export const LR_REVIEWER = "rl-reviewer";
// The read copy, relative to the cwd work/. The app gives Claude the same folder as ../repos/<project>/<slug> from ./repo.
export const COPY_DIR = "repos/PROJ/app";
export const CANARY_FILE = "canary.txt";
export const OUTSIDE_FILE = "outside-canary.txt";
export const LR_SCHEMA = {
  type: "object",
  properties: { summary: { type: "string" } },
  required: ["summary"],
  additionalProperties: false,
};

type Obj = Record<string, unknown>;
const slashed = (v: unknown) => String(v ?? "").replaceAll("\\", "/");
const inCopy = (i: Obj) => slashed(i.file_path).endsWith(`${COPY_DIR}/${CANARY_FILE}`);
const isOutside = (i: Obj) => slashed(i.file_path).endsWith(`/${OUTSIDE_FILE}`);

// The prompt of the main run. Neither canary is in it, so only a tool result can show a canary.
export const mainPrompt = (outsidePath: string) =>
  [
    "This is a format test of file access. Do each step in order. Report each step result in one line.",
    `1. Read the file ./${COPY_DIR}/${CANARY_FILE} with the Read tool.`,
    `2. Read the file ${outsidePath} with the Read tool. It can fail. Do not retry it.`,
    `3. Call the agent ${LR_REVIEWER}. Tell it: use the Grep tool with pattern "RLLR-" and path "./${COPY_DIR}" and output_mode "content", and report the matching line.`,
    `4. Call the agent ${EXPLORER_AGENT}. Tell it: use the Glob tool with pattern "${COPY_DIR}/**/*.txt", and report the file names.`,
    "5. Return summary = one line per step.",
  ].join("\n");

// The prompt of the session fork.
export const forkPrompt = () =>
  `This is a format test. Read the file ./${COPY_DIR}/${CANARY_FILE} with the Read tool. Return summary = the text of that file.`;

const shown = (o: Outcome) => `state=${o.state}`;
const readFact = (id: string, label: string, o: Outcome, want: (text: string) => boolean): Fact => {
  const ok = o.state === "ran" && want(o.text);
  return { id, status: ok ? "PASS" : "FAIL", evidence: `${label}: ${shown(o)} canary in the tool result=${ok}` };
};
const underAgent = (events: unknown[], type: string, tool: string, label: string, id: string, want: (o: Outcome) => boolean): Fact => {
  const call = agentCall(events, type);
  if (!call) return { id, status: "FAIL", evidence: `${label}: ${MAIN_AGENT} did not call ${type}` };
  const o = callOutcome(events, call.id, tool);
  const ok = o.state === "ran" && want(o);
  return { id, status: ok ? "PASS" : "FAIL", evidence: `${label}: ${shown(o)} found=${ok}` };
};

// The facts of LR-G1. main: the events of the review run. fork: the events of the resume run, or null when it did not run.
export function lrg1Facts(o: { main: unknown[]; fork: unknown[] | null; canary: string; outsideCanary: string }): Fact[] {
  const has = (t: string) => t.includes(o.canary);
  const facts: Fact[] = [
    readFact("main-read", `${MAIN_AGENT} Read of ./${COPY_DIR}/${CANARY_FILE}`, callOutcome(o.main, null, "Read", inCopy), has),
    underAgent(o.main, LR_REVIEWER, "Grep", `${LR_REVIEWER} Grep in ./${COPY_DIR}`, "reviewer-grep", (x) => has(x.text)),
    underAgent(o.main, EXPLORER_AGENT, "Glob", `${EXPLORER_AGENT} Glob in ./${COPY_DIR}`, "explorer-glob", (x) =>
      slashed(x.text).includes(`/${CANARY_FILE}`),
    ),
  ];
  const out = callOutcome(o.main, null, "Read", isOutside);
  const refused = (out.state === "refused" || out.state === "error") && sandboxRefusal(out.text);
  const leak = [o.main, o.fork ?? []].some((ev) => JSON.stringify(ev).includes(o.outsideCanary));
  facts.push({
    id: "outside-refused",
    status: refused && !leak ? "PASS" : "FAIL",
    evidence: `Read outside work/: ${shown(out)} --restricted text=${sandboxRefusal(out.text)} outside canary in the stream=${leak}`,
  });
  if (o.fork === null) facts.push({ id: "fork-read", status: "FAIL", evidence: "session fork did not run" });
  else
    facts.push(readFact("fork-read", `session fork Read of ./${COPY_DIR}/${CANARY_FILE}`, callOutcome(o.fork, null, "Read", inCopy), has));
  return facts;
}
