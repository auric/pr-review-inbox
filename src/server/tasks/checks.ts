// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The build, test, and lint commands of a task (docs/plans/review-v2/spec.md section 6.7 "Checks", design.md section 10 Q2). The app
// runs only the argv lists that the user approved for the repository, after the one-time warning, in the task worktree only. No shell
// runs: Bun.spawn gets the argument array. Each command has its timeout and a process-tree kill. Native Windows has no OS sandbox.
import type { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, isAbsolute, join, resolve } from "node:path";
import {
  type CommandKind,
  EXCERPT_CUT,
  limitText,
  notFound,
  OUTPUT_TAIL,
  type StepDetail,
  TASK_CACHE_ENV,
  type TaskCommand,
} from "../../shared/task";
import { log } from "../log";
import { removePath } from "../remove";
import { childEnv, contain, killTree, RUN_MARKER } from "../review/claude";
import { endStep, insertStep, patchStep } from "./implement";
import { repoSettings, taskCommands } from "./tasks";
import { inside, taskDir, tasksRoot, type Worktree } from "./worktree";

// A child that a kill leaves can hold the pipes open. It must not block the step.
const DRAIN_MS = 5_000;
export const CHECK_KINDS: readonly CommandKind[] = ["build", "test", "lint"];

type StepCommand = StepDetail["commands"][number];
export type CommandResult = StepCommand & { stopped: boolean };

// spec.md section 6.7: the scrubbed child env (BRIEF section 7, "Child environment"). The app adds no CI variable, as a normal clone has
// none (fix-setup-checks.md Q1). The GIT_* and SSH_ASKPASS variables go too, as for every git child (git.ts baseEnv): they can name
// another repository, config, or credential prompt. home: the folder for HOME, and USERPROFILE on Windows (Node os.homedir() reads it
// there). null keeps the user's home.
export function checkEnv(home: string | null): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(childEnv())) {
    if (/^GIT_/i.test(k) || /^SSH_ASKPASS$/i.test(k) || /^CLAUDE_CODE_DISABLE_BACKGROUND_TASKS$/i.test(k)) continue;
    env[k] = v;
  }
  if (home !== null) {
    for (const k of Object.keys(env)) if (/^(HOME|USERPROFILE)$/i.test(k)) delete env[k];
    env.HOME = home;
    if (process.platform === "win32") env.USERPROFILE = home;
  }
  return env;
}

// The program of argv[0]: a path is taken as is (relative to cwd), a bare name goes through PATH of env.
// Windows: a .cmd or .bat file runs through cmd.exe, which parses the arguments again (CVE-2024-27980), so it is refused.
// reason: the short text of the Log row.
export function program(
  argv0: string,
  cwd: string,
  env: Record<string, string>,
): { path: string } | { error: string; reason: string; refused: boolean } {
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const path = /[\\/]/.test(argv0)
    ? isAbsolute(argv0)
      ? argv0
      : resolve(cwd, argv0)
    : Bun.which(argv0, { PATH: env[pathKey] ?? "", cwd });
  if (!path || !statSync(path, { throwIfNoEntry: false })?.isFile())
    return { error: `The command ${argv0} is not found.`, reason: notFound(argv0), refused: false };
  if (process.platform === "win32" && [".cmd", ".bat"].includes(extname(path).toLowerCase()))
    return {
      error: `${argv0} is a ${extname(path)} script, which runs through cmd.exe. Use the program itself, such as node.exe with the script.`,
      reason: `Refused: ${argv0} runs through cmd.exe`,
      refused: true,
    };
  return { path };
}

// task-builder-v2.md section 6.1: the approval judges argv[0] by the rule of program(), with no worktree. A path relative to the
// worktree can be a file that the setup or the build makes, so only the run can judge it: null.
export function hostProgram(argv0: string): ReturnType<typeof program> | null {
  if (/[\\/]/.test(argv0) && !isAbsolute(argv0)) return null;
  return program(argv0, tmpdir(), checkEnv(null));
}

// task-builder-v2.md section 6.3: a command that did not start on this computer is a fault of the environment. A skipped row follows
// its build.
export const envFault = (c: Pick<StepCommand, "notRun" | "skipped">) => c.notRun !== null && !c.skipped;

// Keeps the last max bytes of a stream of chunks.
function tailBuffer(max: number) {
  let chunks: Uint8Array[] = [];
  let size = 0;
  return {
    add(c: Uint8Array) {
      chunks.push(c);
      size += c.length;
      while (chunks.length > 1 && size - (chunks[0] as Uint8Array).length >= max) size -= (chunks.shift() as Uint8Array).length;
    },
    text() {
      const all = Buffer.concat(chunks);
      chunks = [all];
      return new TextDecoder().decode(all.subarray(Math.max(0, all.length - max)));
    },
  };
}

// spec.md section 6.7, Excerpt: an error line of a command output, after errorKey. Each pattern follows a documented format: MSBuild
// and VC "<origin>: error <code>: <text>", GCC, Clang, and Rust "error:" and "error[E0308]:", Node "Error:", git "fatal:", a Python
// traceback with its last line "<Name>Error: <text>", GNU make "*** [<target>] Error <n>", pytest and ctest "FAILED", go test
// "--- FAIL:", GoogleTest "[  FAILED  ]", Jest "FAIL <file>", the ESLint stylish "<line>:<col>  error", and the C library text of
// EACCES. A bare "error" also matches "0 Error(s)", "-Werror", and file names.
const ERROR_LINES = [
  /\berror(?:\[[A-Z]\d+\]| [A-Za-z]+\d+)?\s*:/i,
  /\*\*\* \[[^\]]*\] Error \d+/,
  /^fatal:/,
  /^Traceback \(most recent call last\):/,
  /^(?:[A-Za-z_][\w.]*\.)?[A-Za-z_]*(?:Error|Exception)(?::|$)/,
  /^(?:--- )?FAIL\b|\bFAILED\b/,
  /^\d+:\d+\s+error\s/,
  /\bPermission denied\b/,
];
// One output line without ANSI codes, the node prefix "<n>>" of a parallel MSBuild, runs of white space, and the time at the end of a
// test result line: GoogleTest "(3 ms)", go test "(0.01s)", and Jest "(5.123 s)". The time changes from run to run.
export const errorKey = (line: string) =>
  Bun.stripANSI(line)
    .trim()
    .replace(/^\d+>\s*/, "")
    .replace(/\s+/g, " ")
    .replace(/ ?\(\d+(?:\.\d+)? ?m?s\)$/, "");
export const isErrorLine = (line: string) => {
  const k = errorKey(line);
  return ERROR_LINES.some((r) => r.test(k));
};
// The distinct error lines of an output, as errorKey gives them.
export const errorLines = (text: string) => [...new Set(text.replaceAll("\r\n", "\n").split("\n").filter(isErrorLine).map(errorKey))];

export const EXCERPT_MAX = 8 * 1024;
export const EXCERPT_WINDOWS = 3;
export const EXCERPT_LINES = 20;

// A line around an error line keeps at most this many bytes, so one long line does not take the room of the error lines.
const CONTEXT_LINE_MAX = 1024;
// text cut to max bytes.
const cut = (text: string, max: number) => {
  const b = Buffer.from(text);
  return b.length <= max ? text : b.subarray(0, max).toString();
};

// The first EXCERPT_WINDOWS error lines of a stream of lines, each with EXCERPT_LINES lines before and after, within max bytes. An error
// line inside a window keeps the window open. The error line that opens a window comes first, and the lines before it take the room that
// is left. A window keeps the byte offset of its first line.
export function excerptLines(max = EXCERPT_MAX) {
  const windows: { at: number; lines: string[] }[] = [];
  let ring: { at: number; text: string }[] = [];
  let open: (typeof windows)[number] | null = null;
  let after = 0;
  let at = 0;
  let room = max;
  const take = (text: string, limit: number) => {
    const t = cut(text, Math.min(limit, room));
    room = Math.max(0, room - Buffer.byteLength(t) - 1);
    return t;
  };
  return {
    // bytes: the bytes of the line with its line end.
    line(text: string, bytes: number) {
      const start = at;
      at += bytes;
      if (room === 0) return;
      const hit = isErrorLine(text);
      if (open) {
        open.lines.push(take(text, hit ? max : CONTEXT_LINE_MAX));
        after = hit ? EXCERPT_LINES : after - 1;
        if (after === 0) open = null;
        return;
      }
      if (hit && windows.length < EXCERPT_WINDOWS) {
        const own = take(text, max);
        const before: string[] = [];
        let first = start;
        for (let k = ring.length - 1; k >= 0 && room > 0; k--) {
          const r = ring[k] as (typeof ring)[number];
          if (Math.min(Buffer.byteLength(r.text), CONTEXT_LINE_MAX) + 1 > room) break;
          before.unshift(take(r.text, CONTEXT_LINE_MAX));
          first = r.at;
        }
        open = { at: first, lines: [...before, own] };
        windows.push(open);
        ring = [];
        after = EXCERPT_LINES;
        return;
      }
      ring.push({ at: start, text });
      if (ring.length > EXCERPT_LINES) ring.shift();
    },
    // true: no later line can go into the excerpt.
    full: () => room === 0 || (windows.length >= EXCERPT_WINDOWS && open === null),
    // The windows that start before the byte offset before, joined by EXCERPT_CUT. null: none.
    text(before = Number.POSITIVE_INFINITY): string | null {
      const kept = windows.filter((w) => w.at < before).map((w) => w.lines.join("\n"));
      return kept.length ? kept.join(`\n${EXCERPT_CUT}\n`) : null;
    },
  };
}

// The excerpt of a text, as runCommand keeps it from a stream.
export function excerptOf(text: string, max = EXCERPT_MAX): string | null {
  const e = excerptLines(max);
  for (const l of text.split("\n")) e.line(l.replace(/\r$/, ""), Buffer.byteLength(l) + 1);
  return e.text();
}

// Feeds the lines of a byte stream to an excerpt. A line ends at LF. A line keeps at most EXCERPT_MAX bytes, so an output with no LF,
// such as a progress bar with CR, holds no more memory. The splitter stops when the excerpt is full.
function lineSplitter(e: ReturnType<typeof excerptLines>) {
  let rest: Uint8Array[] = [];
  let kept = 0;
  let size = 0;
  const decoder = new TextDecoder();
  const part = (b: Uint8Array) => {
    size += b.length;
    if (kept >= EXCERPT_MAX) return;
    const s = b.slice(0, EXCERPT_MAX - kept);
    rest.push(s);
    kept += s.length;
  };
  const flush = () => {
    e.line(decoder.decode(Buffer.concat(rest)).replace(/\r$/, ""), size + 1);
    rest = [];
    kept = 0;
    size = 0;
  };
  return {
    add(c: Uint8Array) {
      let from = 0;
      for (let i = c.indexOf(10); i !== -1 && !e.full(); i = c.indexOf(10, from)) {
        part(c.subarray(from, i));
        flush();
        from = i + 1;
      }
      if (!e.full() && from < c.length) part(c.subarray(from));
    },
    end() {
      if (size && !e.full()) flush();
    },
  };
}

async function pump(stream: ReadableStream<Uint8Array>, add: (c: Uint8Array) => void) {
  const r = stream.getReader();
  for (let c = await r.read(); !c.done; c = await r.read()) add(c.value);
}

// The least time between two onOutput calls of one command.
export const OUTPUT_MS = 1_000;

// Runs one command. The output keeps the last tailBytes of stdout and stderr together, in arrival order. exit is null when the
// timeout or the signal killed the process tree. onOutput gets the output so far, at most once per OUTPUT_MS, while new output comes.
export async function runCommand(
  cmd: Pick<TaskCommand, "name" | "argv" | "timeoutSec"> & { id?: string },
  o: {
    cwd: string;
    env: Record<string, string>;
    signal?: AbortSignal;
    tailBytes?: number;
    onOutput?: (tail: string, ms: number) => void;
  },
): Promise<CommandResult> {
  const started = performance.now();
  const base = { id: cmd.id ?? null, name: cmd.name, argv: cmd.argv, running: false, skipped: false, timeoutSec: cmd.timeoutSec };
  const done = (
    exit: number | null,
    tail: string,
    timedOut = false,
    stopped = false,
    notRun: string | null = null,
    excerpt: string | null = null,
  ): CommandResult => ({
    ...base,
    exit,
    ms: Math.round(performance.now() - started),
    tail,
    ...(excerpt !== null && { excerpt }),
    notRun,
    timedOut,
    stopped,
  });
  if (o.signal?.aborted) return done(null, "The app stopped the checks before this command.", false, true);
  const prog = program(cmd.argv[0] as string, o.cwd, o.env);
  if ("error" in prog) return done(null, prog.error, false, false, prog.reason);
  const max = o.tailBytes ?? OUTPUT_TAIL;
  const out = tailBuffer(max);
  const excerpt = excerptLines();
  const lines = lineSplitter(excerpt);
  let total = 0;
  const marker = crypto.randomUUID();
  const spawn = () =>
    Bun.spawn([prog.path, ...cmd.argv.slice(1)], {
      cwd: o.cwd,
      env: { ...o.env, [RUN_MARKER]: marker },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      // POSIX: a new process group, so one kill ends the command and its children.
      detached: process.platform !== "win32",
    });
  let p: ReturnType<typeof spawn>;
  try {
    p = spawn();
  } catch (e) {
    return done(null, `The command ${cmd.argv[0]} did not start: ${(e as Error).message}`, false, false, `Did not start: ${cmd.argv[0]}`);
  }
  contain(p.pid, marker);
  let timedOut = false;
  let stopped = false;
  const kill = () => void killTree(p.pid);
  const timer = setTimeout(() => {
    timedOut = true;
    kill();
  }, cmd.timeoutSec * 1000);
  const onAbort = () => {
    stopped = true;
    kill();
  };
  o.signal?.addEventListener("abort", onAbort, { once: true });
  let fresh = false;
  const add = (c: Uint8Array) => {
    out.add(c);
    lines.add(c);
    total += c.length;
    fresh = true;
  };
  const live = o.onOutput
    ? setInterval(() => {
        if (!fresh) return;
        fresh = false;
        try {
          o.onOutput?.(out.text(), Math.round(performance.now() - started));
        } catch (e) {
          // An error in a timer callback ends the process.
          log(`Could not show the output of ${cmd.name}: ${(e as Error).message}`);
        }
      }, OUTPUT_MS)
    : undefined;
  const pipes = Promise.all([pump(p.stdout, add), pump(p.stderr, add)]).catch(() => {});
  const code = await p.exited;
  clearTimeout(timer);
  clearInterval(live);
  o.signal?.removeEventListener("abort", onAbort);
  // A process that the command left, such as a build server, ends with the command.
  await killTree(p.pid, true);
  // A leftover that the kill missed can hold the pipes.
  await Promise.race([pipes, Bun.sleep(DRAIN_MS)]);
  const note = timedOut
    ? `\n[The command reached its time limit of ${limitText(cmd.timeoutSec)}. The app stopped it after ${cmd.timeoutSec} s.]\n`
    : stopped
      ? "\n[The app stopped the command.]\n"
      : "";
  lines.end();
  // A window that starts inside the kept tail is in the tail already.
  const head = total > max ? excerpt.text(total - max) : null;
  return done(timedOut || stopped ? null : code, out.text() + note, timedOut, stopped, null, head);
}

export type ChecksInput = {
  db: Database;
  dataDir: string;
  project: string;
  repo: string;
  wt: Worktree;
  // setup runs once per worktree. build, test, and lint are the checks after a step.
  kinds: readonly CommandKind[];
  // The isolate_home setting of the repository. Absent: the stored setting.
  isolateHome?: boolean;
  signal?: AbortSignal;
  // The task of the commands (task-commands.md R6). With the task_cache setting, each command gets REVIEW_LOOP_TASK_CACHE=<task
  // folder>/cache.
  task: number;
  // The commands so far: the ended ones, then the running one with its output so far.
  onProgress?: (commands: StepCommand[]) => void;
  // skip-check.md section 7: the marks of an ended command that the user skipped for the part. userSkip counts a red command as green.
  passes?: (c: CommandResult) => Pick<StepCommand, "userSkip" | "before" | "unsure" | "base" | "noCompare"> | null;
};

const detailOf = ({ stopped: _, ...c }: CommandResult): StepCommand => c;

export type ChecksResult =
  | { status: "ran"; green: boolean; commands: CommandResult[]; notes: string[] }
  | { status: "refused"; reason: string };

// Runs the approved commands of the kinds in the order of taskCommands: by kind, and in the order of commands_json inside a kind
// (task-builder-v2.md section 6.2). After a build that did not exit with 0, each later test and lint command is skipped. Green: every
// command exited with 0, or has userSkip, or was skipped after a build with userSkip. The run stops at a stopped command. The commands
// come only from the stored list of the task, never from a caller. The warning, home, cache, and shell settings stay those of the
// repository (task-commands.md R6).
export async function runChecks(i: ChecksInput): Promise<ChecksResult> {
  const s = repoSettings(i.db, i.project, i.repo);
  if (s.warnedAt === null) return { status: "refused", reason: "Accept the warning about app-run commands first." };
  if (!inside(tasksRoot(i.dataDir), i.wt.repo) || !inside(i.wt.dir, i.wt.repo))
    return { status: "refused", reason: "The app runs commands only in a task folder." };
  const list = taskCommands(i.db, i.task).filter((c) => i.kinds.includes(c.kind));
  const cache = s.taskCache ? join(taskDir(i.dataDir, i.db, i.task), "cache") : null;
  if (cache) mkdirSync(cache, { recursive: true });
  const home = (i.isolateHome ?? s.isolateHome) ? mkdtempSync(join(tmpdir(), "rl-home-")) : null;
  const env = checkEnv(home);
  if (cache) env[TASK_CACHE_ENV] = cache;
  const commands: CommandResult[] = [];
  const row = { exit: null, running: false, skipped: false, timedOut: false };
  let failedBuild: string | null = null;
  try {
    for (const c of list) {
      const { id, name, argv, timeoutSec } = c;
      if (failedBuild !== null && (c.kind === "test" || c.kind === "lint")) {
        const tail = `The app did not run this command, because the build ${failedBuild} failed.`;
        commands.push({
          ...row,
          id,
          name,
          argv,
          timeoutSec,
          ms: 0,
          tail,
          notRun: `Skipped: build ${failedBuild} failed`,
          skipped: true,
          stopped: false,
        });
        log(`Task check ${name}: skipped after the build ${failedBuild}.`);
        continue;
      }
      const show = (tail: string, ms: number) =>
        i.onProgress?.([...commands.map(detailOf), { ...row, id, name, argv, timeoutSec, ms, tail, notRun: null, running: true }]);
      show("", 0);
      const r = await runCommand(c, { cwd: i.wt.repo, env, signal: i.signal, onOutput: show });
      log(
        `Task check ${name}: ${r.notRun ?? `exit ${r.exit ?? "none"}`} in ${r.ms} ms${r.timedOut ? " (timed out)" : r.stopped ? " (stopped)" : ""}.`,
      );
      commands.push(r.stopped ? r : { ...r, ...i.passes?.(r) });
      if (r.stopped) break;
      if (c.kind === "build" && r.exit !== 0) failedBuild ??= name;
    }
  } finally {
    if (home) await removePath(home).catch(() => {});
  }
  return {
    status: "ran",
    green: commands.length === list.length && commands.every((c) => c.exit === 0 || c.userSkip || c.skipped),
    commands,
    notes: [],
  };
}

// The checks with their step row (kind check) for the Log tab: each command with argv, exit code, time, and the output tail.
// baseline: the checks on the part base (StepDetail.baseline). onChange: the step row got the output so far (spec.md section 6.7, Log).
export async function checkStep(
  i: ChecksInput & {
    task: number;
    part: number;
    item?: string | null;
    attempt?: number;
    baseline?: boolean;
    now?: () => number;
    onChange?: () => void;
  },
): Promise<ChecksResult & { step: number }> {
  const now = i.now ?? Date.now;
  const step = insertStep(i.db, { task: i.task, part: i.part, kind: "check", item: i.item ?? null, attempt: i.attempt ?? 1 }, now());
  const onProgress = (commands: StepCommand[]) => {
    patchStep(i.db, step, { commands });
    i.onChange?.();
  };
  const r = await runChecks({ ...i, onProgress }).catch((e): ChecksResult => ({ status: "refused", reason: (e as Error).message }));
  if (r.status === "refused") endStep(i.db, step, "failed", { notes: [r.reason] }, now());
  else
    endStep(
      i.db,
      step,
      r.green ? "ok" : r.commands.some((c) => c.stopped) ? "cancelled" : "failed",
      {
        commands: r.commands.map(detailOf),
        notes: r.notes,
        baseline: i.baseline ?? false,
      },
      now(),
    );
  return { ...r, step };
}
