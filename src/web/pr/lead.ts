// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The one main button of a pull request (docs/plans/ui-polish-design.md section 3). Approve never leads.
export type Lead = "check" | "post" | "none" | "apply" | "judge" | "rereview" | "review";

export type LeadInput = {
  // The drafts, questions, and reply drafts that wait for a decision (shared/outcome.ts undecided).
  open: number;
  // The posts of the post plan. An accepted draft that cannot post is not one of them.
  posts: number;
  // A review runs, starts, or waits for a run slot.
  reviewing: boolean;
  // Your own pull request.
  own: boolean;
  // A finished fix run has ticked edits.
  edits: boolean;
  // The comments without a current verdict. On the pull request of a live task: the comments that wait for you.
  need: number;
  // The server takes a review of the new commits.
  rereview: boolean;
};

export function leadOf(s: LeadInput): Lead {
  if (s.open > 0) return "check";
  if (s.posts > 0) return "post";
  if (s.reviewing) return "none";
  if (s.own && s.edits) return "apply";
  if (s.own && s.need > 0) return "judge";
  return s.rereview ? "rereview" : "review";
}

// The style and the mark of the button id. filled: false while the post confirm is open, because its Post is the filled button then.
export const leadAttrs = (id: Exclude<Lead, "none">, lead: Lead, filled: boolean) => ({
  variant: id === lead && filled ? ("default" as const) : ("outline" as const),
  "data-pr-primary": id === lead ? id : undefined,
});
export type LeadAttrs = ReturnType<typeof leadAttrs>;
