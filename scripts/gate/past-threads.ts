// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The count script of docs/plans/review-v2/suggested-checks.md section 11: how many past review threads of a repository are usable for
// check suggestions. It uses the rules of src/server/review/past-threads.ts and sends GET requests only, one at a time.
// Usage: bun run gate:threads -- <repository URL or PROJECT/repo> [more]
//        bun run gate:threads -- --dry-run
// Token: GATE_BITBUCKET_TOKEN, else the token of scripts/gate0/set-token.ts, only for the stored URL origin.
// PROJECT/repo needs the server from a repository URL in the same call or from the stored URL.
// It never opens the app data. So it cannot tell missed from covered, and each usable thread is "not known".
// The output holds fixed text and numbers. A self-check exits 3 before any output when the text holds a sensitive value.
// --dry-run: two repositories of a loopback fake Bitbucket. It reads no secret.
import { ForgeError } from "../../src/server/bitbucket/client";
import { createBitbucketProvider } from "../../src/server/bitbucket/provider";
import { enoughThreads, type PastThread, type PastThreads, RULES, type Rule, readPastThreads } from "../../src/server/review/past-threads";
import { secureUrl } from "../../src/shared/links";
import { parsePrUrl } from "../../src/shared/pr-url";
import type { ForgeErrorKind, User } from "../../src/shared/types";
import { forms, leaks, type Needle } from "./ci";

const SERVICE = "review-loop";
const USAGE = [
  "usage: bun run gate:threads -- <repository URL or PROJECT/repo> [more]",
  "       bun run gate:threads -- --dry-run",
  "Token: GATE_BITBUCKET_TOKEN, else the stored token.",
].join("\n");

function usage(msg: string): never {
  console.error(msg);
  console.error(USAGE);
  process.exit(2);
}

export type Target = { project: string; repo: string };
type Counted = PastThreads & { ms: number };
// repos: the count, or why the repository was not read. stop: the answer that ended the script.
type Outcome = { repos: (Counted | { failed: ForgeErrorKind })[]; stop: { kind: ForgeErrorKind; status?: number } | null };

const RULE_TEXT: Record<Rule, string> = {
  general: "a general comment, not on a line",
  file: "a comment on a whole file",
  author: "written by the author of the pull request",
  service: "written by a service account",
  unmarked: "Bitbucket does not say if the line changed later",
  resolved: "resolved, but the line did not change later",
  unchanged: "not resolved, and the line did not change later",
  app: "written by you on a commit diff, so the app can be its writer",
};
const FAILED: Record<ForgeErrorKind, string> = {
  network: "no connection",
  timeout: "no answer in time",
  auth: "the server rejects the token",
  forbidden: "the token has no permission",
  not_found: "not found, or no access",
  rate: "too many requests, or the server is busy",
  server: "server error",
  shape: "the answer has an unknown form",
};
// Facts about the usable threads that integration-check.md does not answer for old pull requests of a real server.
const FACTS: [string, (t: PastThread) => boolean][] = [
  ["written from an account that is not active now", (t) => t.root.authorInactive === true],
  ["a task", (t) => t.root.severity === "BLOCKER"],
  ["on a commit diff, as this app writes for a colleague too", (t) => (t.root.anchor as { diffType?: unknown }).diffType !== "EFFECTIVE"],
  ["without the code lines", (t) => !t.root.excerpt],
  ["without the commit of the comment", (t) => typeof (t.root.anchor as { toHash?: unknown }).toHash !== "string"],
  ["with a reply", (t) => t.replies.length > 0],
];

const row = (label: string, value: number | string) => `  ${label.padEnd(75)} ${String(value).padStart(5)}`;

export function report(o: Outcome): string {
  const out = ["GET requests only. The script does not open the data of the app, so each usable thread counts as not known."];
  for (const [i, r] of o.repos.entries()) {
    out.push("", `Repository ${i + 1}`);
    if ("failed" in r) {
      out.push(`  Not read: ${FAILED[r.failed]}.`);
      continue;
    }
    const unread = Object.values(r.unread).reduce((a, b) => a + b, 0);
    const prs = new Set(r.usable.map((t) => t.pr)).size;
    out.push(
      row("Newest merged pull requests in the list", r.listed),
      row("  left out: closed more than 180 days ago", r.old),
      row("  left out: no close date", r.undated),
      row("  left out: the comments have an unknown form", r.unread.shape ?? 0),
      row("  left out: the comments could not be read for another reason", unread - (r.unread.shape ?? 0)),
      row("Merged pull requests read", r.listed - r.old - r.undated - unread),
      row("Threads", r.threads),
      ...RULES.map((k) => row(`  removed: ${RULE_TEXT[k]}`, r.removed[k])),
      row("Usable threads", r.usable.length),
      row("  missed", 0),
      row("  covered", 0),
      row("  not known", r.usable.length),
      row("Pull requests with a usable thread", prs),
      ...FACTS.map(([text, is]) => row(`  usable threads: ${text}`, r.usable.filter(is).length)),
      row("Time", `${(r.ms / 1000).toFixed(1)} s`),
      enoughThreads(r.usable)
        ? "  Enough for a search: two or more pull requests have a usable thread. A suggestion needs the same point in two of them."
        : "  Not enough for a search: fewer than two pull requests have a usable thread.",
    );
  }
  if (o.stop) {
    const { kind, status } = o.stop;
    out.push("", `Stopped${status ? ` at HTTP ${status}` : ""}: ${FAILED[kind]}. The script sent no more requests.`);
  }
  return out.join("\n");
}

// The same report with zeros: a sensitive value that also occurs here is a word of the fixed text, and no leak.
function blank(o: Outcome): string {
  const removed = Object.fromEntries(RULES.map((r) => [r, 0])) as Record<Rule, number>;
  const none = { listed: 0, old: 0, undated: 0, unread: {}, reads: [], threads: 0, removed, ms: 0 };
  const thread = (pr: number) => ({ pr, root: { anchor: {} }, replies: [] }) as unknown as PastThread;
  const zeros = (usable: PastThread[]) => report({ ...o, repos: o.repos.map((r) => ("failed" in r ? r : { ...none, usable })) });
  return `${zeros([])}\n${zeros([thread(1), thread(2)])}`;
}

export async function count(o: { baseUrl: string; token: string; targets: Target[] }): Promise<{ outcome: Outcome; needles: Needle[] }> {
  const forge = createBitbucketProvider(o);
  const seen = new Map<string, string>();
  const add = (kind: string, ...values: (string | undefined)[]) => {
    for (const v of values) if (v && !seen.has(v)) seen.set(v, kind);
  };
  const person = (u: User) => add("person", u.slug, u.login, u.name);
  const u = new URL(o.baseUrl);
  add("server", o.baseUrl, u.host, u.hostname);
  add("token", o.token);
  for (const t of o.targets) {
    add("project", t.project);
    add("repository", t.repo);
  }
  // Every value that the server gives is a sensitive value for the self-check.
  const provider: Parameters<typeof readPastThreads>[0]["provider"] = {
    async mergedPullRequests(project, repo) {
      const list = await forge.mergedPullRequests(project, repo);
      for (const p of list) {
        person(p.author);
        add("title", p.title);
        add("branch", p.branch, p.target);
      }
      return list;
    },
    async listComments(ref) {
      const r = await forge.listComments(ref);
      for (const c of r.items) {
        person(c.author);
        add("comment", c.text);
        const a = c.anchor as { path?: string; fromHash?: string; toHash?: string } | undefined;
        add("path", a?.path);
        add("commit", a?.fromHash, a?.toHash);
      }
      return r;
    },
  };
  const outcome: Outcome = { repos: [], stop: null };
  try {
    const me = await forge.currentUser();
    add("person", me);
    for (const t of o.targets) {
      const start = performance.now();
      try {
        const r = await readPastThreads({ provider, ...t, known: { me } });
        outcome.repos.push({ ...r, ms: performance.now() - start });
      } catch (e) {
        if (!(e instanceof ForgeError)) throw e;
        if (e.kind === "auth" || e.kind === "forbidden" || e.kind === "rate") throw e;
        outcome.repos.push({ failed: e.kind });
      }
    }
  } catch (e) {
    if (!(e instanceof ForgeError)) throw e;
    outcome.stop = { kind: e.kind, status: e.status };
  }
  // A value without a letter can equal a count, and a comment of one or two characters can be anywhere.
  const needles = [...seen]
    .filter(([v, kind]) => /\p{L}/u.test(v) && (v.length > 2 || kind !== "comment"))
    // encodeURIComponent throws on half of a surrogate pair, which free text can hold.
    .flatMap(([v, kind]) => (kind === "comment" || kind === "title" ? [v] : forms(v)).map((value) => ({ kind, value })));
  return { outcome, needles };
}

async function dryRun() {
  const { FAKE_TOKEN, FAKE_USER, key, pastPrRoutes, startFakeBitbucket } = await import("../../tests/support/fake-bitbucket");
  const closed = Date.now() - 86_400_000;
  const fake = startFakeBitbucket({
    routes: {
      [key("GET", "/rest/api/1.0/dashboard/pull-requests")]: { status: 200, body: {} },
      ...pastPrRoutes("PROJ", "sample-repo", [
        {
          id: 1,
          closed,
          comments: [
            { id: 10, replies: [["bwhite", "Done."]] },
            { id: 20, resolved: true, anchor: { orphaned: false } },
          ],
        },
        {
          id: 2,
          closed,
          comments: [
            { id: 30, severity: "BLOCKER" },
            { id: 40, by: FAKE_USER, anchor: { diffType: "COMMIT" } },
          ],
        },
        { id: 3, closed: 1, comments: [{ id: 50 }] },
      ]),
      ...pastPrRoutes("PROJ", "other-repo", [
        { id: 1, closed, comments: [{ id: 10 }, { id: 20, by: "build-bot", account: { type: "SERVICE" } }] },
        { id: 2, closed, comments: [{ id: 30, anchor: null }] },
      ]),
    },
  });
  const targets: Target[] = [
    { project: "PROJ", repo: "sample-repo" },
    { project: "PROJ", repo: "other-repo" },
  ];
  return { fake, input: { baseUrl: fake.url, token: FAKE_TOKEN, targets } };
}

// A repository URL, also with a longer path such as /browse. base: the server URL with its context path.
export function parseTarget(arg: string): Target & { base?: string } {
  if (!/^https?:/i.test(arg)) {
    const m = arg.match(/^([^/\s]+)\/([^/\s]+)$/);
    if (!m?.[1] || !m[2]) throw new Error("Not PROJECT/repo.");
    return { project: m[1], repo: m[2] };
  }
  const u = new URL(arg);
  const m = u.pathname.match(/^(.*?)(\/(?:projects|users)\/[^/]+\/repos\/[^/]+)/);
  if (!m || !secureUrl(u) || u.username || u.password) throw new Error("Not a repository URL.");
  const { project, repo } = parsePrUrl(`${u.origin}${m[2]}/pull-requests/1`, u.origin);
  return { project, repo, base: u.origin + m[1] };
}

async function realInput(args: string[]) {
  if (!args.length) usage("A repository is required.");
  const targets = args.map((a, i) => {
    try {
      return parseTarget(a);
    } catch {
      return usage(`Argument ${i + 1} is no repository. Use an https URL <server>/projects/<PROJECT>/repos/<repo>, or PROJECT/repo.`);
    }
  });
  const bases = [...new Set(targets.flatMap((t) => t.base ?? []))];
  if (bases.length > 1) usage("All repositories must be on one server.");
  let token = process.env.GATE_BITBUCKET_TOKEN;
  let baseUrl = bases[0];
  if (token && !baseUrl) usage("With GATE_BITBUCKET_TOKEN, give a repository URL, so that the token goes to the right server.");
  if (!token) {
    const storedUrl = await Bun.secrets.get({ service: SERVICE, name: "bitbucket-url" });
    token = (await Bun.secrets.get({ service: SERVICE, name: "bitbucket-token" })) ?? undefined;
    if (!token) usage("No token. Set GATE_BITBUCKET_TOKEN, or run: bun scripts/gate0/set-token.ts");
    if (!storedUrl || (baseUrl && new URL(storedUrl).origin !== new URL(baseUrl).origin))
      usage("Refused: the stored token belongs to another server, or no server URL is stored. Set GATE_BITBUCKET_TOKEN and give a URL.");
    baseUrl ??= storedUrl;
  }
  return { baseUrl: baseUrl as string, token, targets: targets.map(({ project, repo }) => ({ project, repo })) };
}

async function main() {
  const args = process.argv.slice(2);
  const dry = args.includes("--dry-run");
  if (dry && args.length > 1) usage("--dry-run takes no other argument.");
  if (!dry && args.some((a) => a.startsWith("--"))) usage("Unknown option.");
  const d = dry ? await dryRun() : null;
  const input = d?.input ?? (await realInput(args));
  let got: Awaited<ReturnType<typeof count>>;
  try {
    console.error("Reading. This can take a few minutes.");
    got = await count(input);
  } catch (e) {
    // Only the error class: a message can quote a URL.
    console.error(`Failed: ${(e as Error).name}. Nothing was counted.`);
    process.exit(1);
  } finally {
    d?.fake.stop();
  }
  const { outcome, needles } = got;
  const text = report(outcome);
  const fixed = blank(outcome);
  const problems = leaks([text], needles).length
    ? leaks(
        [text],
        needles.filter((n) => !leaks([fixed], [n]).length),
      )
    : [];
  if (problems.length) {
    console.error(`self-check failed: the output holds a value of kind: ${problems.join(", ")}. Nothing was printed.`);
    process.exit(3);
  }
  if (dry) console.log("[dry run: loopback fake Bitbucket, no secret read]");
  console.log(text);
  process.exitCode = outcome.stop || outcome.repos.some((r) => "failed" in r) ? 1 : 0;
}

if (import.meta.main) await main();
