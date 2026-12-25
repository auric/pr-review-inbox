// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Approve or Needs work, after a post or from the header. The status goes out only when every comment of the confirm is on the forge and
// the pull request has the head that the user saw. The state lives in the query cache, so it goes on when the user opens another pull
// request. localStorage keeps it after the tab closes. Only a new click sends the status then.
import { type QueryClient, useQuery } from "@tanstack/react-query";
import { toast } from "@/components/ui/toast";
import type { LiveHeadDto, PostDto, PrRow } from "../../shared/dto";
import { api } from "../api";
import { plural } from "../review/model";
import { type ReviewStatus, read, sendReviewStatus } from "../shell/data";
import { failText, prKey } from "../shell/model";
import { fetchPosts, postsKey } from "./data";

export type StatusPick = Exclude<ReviewStatus, "UNAPPROVED">;
// waiting: the comments or the status are on the way. failed: the status did not go out, or the forge refused it.
// head: the source head on screen when the confirm opened. After a move of the head, the new head, which the text told the user about.
export type AfterPost = { state: "waiting" | "failed"; status: StatusPick; head: string; text: string };

export const VERB: Record<StatusPick, string> = { APPROVED: "Approve", NEEDS_WORK: "Set Needs work" };
const NOT_SET: Record<StatusPick, string> = { APPROVED: "Your approval was not sent.", NEEDS_WORK: "Needs work was not set." };
const DONE: Record<StatusPick, string> = { APPROVED: "You approved", NEEDS_WORK: "Needs work is set on" };

// The label of the post button. status null: the post sets no status.
export const postLabel = (n: number, status: StatusPick | null) =>
  status ? `Post ${n} and ${status === "APPROVED" ? "approve" : "set Needs work"}` : "Post";

const POLL_MS = 1000;
const LIMIT_MS = 5 * 60_000;
const key = (pr: number) => ["after-post", pr] as const;
const store = (pr: number) => `rl:after-post:${pr}`;
// The pull requests with a status on the way in this page. This page also holds the lock store(pr) for each, so other tabs can tell.
const running = new Set<number>();

function save(qc: QueryClient, pr: number, a: AfterPost | null) {
  if (a) localStorage.setItem(store(pr), JSON.stringify(a));
  else localStorage.removeItem(store(pr));
  qc.setQueryData(key(pr), a);
}

function load(pr: number): AfterPost | null {
  const raw = localStorage.getItem(store(pr));
  return raw ? (JSON.parse(raw) as AfterPost) : null;
}

// A reload or a close of the page ends the wait, so a stored wait that no open tab holds shows as not sent.
export async function stored(pr: number): Promise<AfterPost | null> {
  if (load(pr)?.state !== "waiting") return load(pr);
  const locks = await navigator.locks?.query().catch(() => null);
  // The other tab can end the wait during the query.
  const a = load(pr);
  if (a?.state !== "waiting" || running.has(pr) || locks?.held?.some((l) => l.name === store(pr))) return a;
  return { ...a, state: "failed", text: `${NOT_SET[a.status]} The page was closed or loaded again before the app sent it.` };
}

export const useAfterPost = (pr: number) =>
  useQuery({
    queryKey: key(pr),
    queryFn: () => stored(pr),
    gcTime: Number.POSITIVE_INFINITY,
    // The end of a wait in another tab shows here too.
    refetchInterval: (q) => (q.state.data?.state === "waiting" && !running.has(pr) ? POLL_MS : false),
  }).data ?? null;

export const closeAfterPost = (qc: QueryClient, pr: number) => save(qc, pr, null);

// null: all comments are posted. "wait": one is on the way. Else why the status must stay back.
export function commentsEnd(ids: number[], rows: Pick<PostDto, "id" | "state">[]): null | "wait" | string {
  const states = ids.map((id) => rows.find((r) => r.id === id)?.state);
  if (states.some((s) => s === "failed")) return "A comment failed to post.";
  if (states.some((s) => s === "unknown")) return "It is not known if a comment was posted.";
  if (states.some((s) => s === undefined)) return "A comment was dropped.";
  return states.every((s) => s === "confirmed") ? null : "wait";
}

async function waitForComments(qc: QueryClient, pr: number, ids: number[]): Promise<string | null> {
  for (const end = Date.now() + LIMIT_MS; Date.now() < end; ) {
    // A failed read of the local server is no answer, so the next round reads again.
    const rows = await qc.fetchQuery({ queryKey: postsKey(pr), queryFn: () => fetchPosts(pr), staleTime: 0 }).catch(() => null);
    const out = rows ? commentsEnd(ids, rows) : "wait";
    if (out !== "wait") return out;
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  return "The comments were still on the way after 5 minutes.";
}

// ids: the rows of the confirm. null: the user clicked a button of the header or of the notice, so the comments hold nothing back.
export async function setStatusAfter(qc: QueryClient, pr: PrRow, o: { ids: number[] | null; status: StatusPick; head: string }) {
  if (running.has(pr.id)) return;
  running.add(pr.id);
  try {
    if (!navigator.locks) return await send(qc, pr, o);
    await navigator.locks.request(store(pr.id), { ifAvailable: true }, async (lock) => {
      if (lock) return send(qc, pr, o);
      toast.add({ title: `${prKey(pr)}: ${NOT_SET[o.status]}`, description: "Another tab still sends your review status." });
    });
  } finally {
    running.delete(pr.id);
    void qc.invalidateQueries({ queryKey: key(pr.id) });
  }
}

async function send(qc: QueryClient, pr: PrRow, o: { ids: number[] | null; status: StatusPick; head: string }) {
  const { ids, status } = o;
  const stop = (why: string, head = o.head) => {
    save(qc, pr.id, { state: "failed", status, head, text: `${NOT_SET[status]} ${why}` });
    // The notice shows only on its own pull request.
    if (
      !qc
        .getQueryCache()
        .find({ queryKey: key(pr.id) })
        ?.getObserversCount()
    )
      toast.add({ title: `${prKey(pr)}: ${NOT_SET[status]}`, description: why });
  };
  try {
    save(qc, pr.id, {
      state: "waiting",
      status,
      head: o.head,
      text: ids
        ? `${status === "APPROVED" ? "Your approval" : "Needs work"} goes out after ${plural(ids.length, "comment")}.`
        : "Setting your review status…",
    });
    const held = ids && (await waitForComments(qc, pr.id, ids));
    if (held) return stop(held);
    const posted = ids ? "The comments are posted. " : "";
    const live = await read<LiveHeadDto>(await api.api.prs[":id"]["live-head"].$get({ param: { id: String(pr.id) } }));
    if (live.head !== o.head) return stop(`${posted}The source branch has new commits that you did not see. Read them first.`, live.head);
    await sendReviewStatus(pr.id, status);
    save(qc, pr.id, null);
    toast.add({ title: `${DONE[status]} ${prKey(pr)}` });
  } catch (e) {
    stop(`${ids ? "The comments are posted. " : ""}${failText(e)}`);
  } finally {
    void qc.invalidateQueries({ queryKey: ["prs"] });
    void qc.invalidateQueries({ queryKey: ["pr", pr.id] });
  }
}
