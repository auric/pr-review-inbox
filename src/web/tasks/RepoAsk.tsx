// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The form of a task that waits on blocked kind repo (docs/plans/review-v2/add-repo.md section 5.4): the runner's reason as plain text,
// the repository, and its base branch. The main button "Add the repository" of the card submits this form. "Go on without it" stands beside it.
import { CircleAlert, LoaderCircle } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { cn } from "@/lib/utils";
import type { TaskRepoAskDto } from "../../shared/dto";
import { BaseField } from "./BranchSection";
import { useBranches, useRepoSearch, useTaskRepos } from "./data";
import { askedRepo, REPO_ASK_FORM, type RepoChoice, repoChoices } from "./model";
import { RepoField } from "./RepoField";

export type RepoPick = { project: string; repo: string; base?: string };

const FIELD = "task-repo-ask-repo";

export function RepoAskForm(props: {
  ask: TaskRepoAskDto;
  // The part takes no repository, so only the reason shows.
  ended?: boolean;
  runner: string;
  // The main repository, "PROJ/app".
  main: string;
  branch: string | null;
  // The repositories that the user added to the task before. Each one keeps its base branch.
  joined: { project: string | null; repo: string | null; baseBranch: string | null }[];
  busy: boolean;
  // The last sent pick. A new mount of the form starts with it, so the error stands beside its repository.
  first: RepoPick | null;
  // The answer that the server works on. add null: "Go on without it".
  sending: { add: RepoPick | null } | null;
  error: string | null;
  stopping: boolean;
  onAdd: (r: RepoPick) => void;
  // The user changed a field, so the last error no longer fits.
  onEdit: () => void;
  onStop: () => void;
}) {
  const { ask, runner, sending } = props;
  const listed = useTaskRepos(true);
  const cut = listed.data?.complete === false;
  const search = useRepoSearch(cut);
  // Past the cap of the list, the server searches the name of the runner once.
  const named = useRepoSearch(cut, "write", ask.repo);
  const [picked, setPicked] = useState<RepoChoice | null>(props.first && (repoChoices([], [props.first])[0] ?? null));
  const [base, setBase] = useState<string | null>(props.first?.base ?? null);
  const [tried, setTried] = useState(false);
  const known = [...(listed.data?.repos ?? []), ...named.repos];
  const chosen = picked ?? askedRepo(ask.repo, repoChoices([], known), cut ? named.complete : listed.isSuccess);
  // The picked repository stays a choice after a server search ends.
  const choices = repoChoices(chosen ? [chosen] : [], [...known, ...search.repos]);
  const branches = useBranches(chosen?.project ?? "", chosen?.repo ?? "", "", chosen !== null);
  // The placeholder data can belong to the repository before the last pick.
  const start = base ?? (chosen && !branches.isPlaceholderData ? branches.data?.defaultBranch : null) ?? null;
  // The match can come after a click without a repository.
  const missing = tried && !chosen;
  const joined = props.joined.find((r) => r.project === chosen?.project && r.repo === chosen?.repo);
  const looking = listed.isPending || named.searching;
  const added = sending?.add && `${sending.add.project}/${sending.add.repo}`;

  return (
    <form
      id={REPO_ASK_FORM}
      aria-labelledby="task-repo-ask-title"
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (props.busy) return;
        if (!chosen) {
          setTried(true);
          document.getElementById(FIELD)?.focus();
          return;
        }
        props.onAdd({ project: chosen.project, repo: chosen.repo, ...(start && !joined && { base: start }) });
      }}
    >
      <div className="grid gap-0.5">
        {/* The status of the card says the same. */}
        <p id="task-repo-ask-title" className="sr-only">
          {runner} needs another repository
        </p>
        <p className="m-0 max-w-[72ch] text-sm text-ink-2 [overflow-wrap:anywhere]">
          {runner}'s reason: {ask.why || "None given."}
        </p>
      </div>
      <div className={cn("flex flex-wrap items-center gap-2 text-sm", !sending && "sr-only")}>
        <div className="flex min-w-0 items-start gap-2">
          {sending && <LoaderCircle aria-hidden className="mt-0.5 size-4 shrink-0 motion-safe:animate-spin" />}
          {/* The live region stays in the page, so a screen reader reads its new text. */}
          <p role="status" className="m-0 min-w-0 [overflow-wrap:anywhere]">
            {added
              ? `Adding ${added}. The first copy of a repository can take some minutes.`
              : sending
                ? `Going on without ${ask.repo}…`
                : ""}
          </p>
        </div>
        {/* The More menu with its Stop is off during the send. */}
        {added && (
          <Button type="button" variant="outline" size="sm" disabled={props.stopping} onClick={props.onStop}>
            Stop
          </Button>
        )}
      </div>
      {props.error && !sending && (
        <p role="alert" className="m-0 flex items-start gap-1.5 text-sm text-destructive">
          <CircleAlert aria-hidden className="mt-0.5 size-[15px] shrink-0" />
          <span className="min-w-0 [overflow-wrap:anywhere]">{props.error}</span>
        </p>
      )}
      <fieldset
        hidden={props.ended}
        disabled={props.busy || props.ended}
        aria-labelledby="task-repo-ask-title"
        className="m-0 min-w-0 border-0 p-0"
      >
        <FieldGroup className="gap-3">
          <Field className="gap-1.5" data-invalid={missing || undefined}>
            <FieldLabel htmlFor={FIELD}>Repository</FieldLabel>
            <div className="w-full max-w-[44ch]">
              <RepoField
                id={FIELD}
                value={chosen?.key ?? ""}
                choices={choices}
                note={listed.isPending ? "Reading the repositories…" : search.note}
                invalid={missing || undefined}
                describedBy={missing ? `${FIELD}-error` : chosen || listed.error ? undefined : `${FIELD}-help`}
                onText={search.setText}
                empty={search.searching ? "" : undefined}
                onPick={(key) => {
                  const r = choices.find((c) => c.key === key);
                  if (!r) return;
                  setPicked(r);
                  if (r.key !== chosen?.key) setBase(null);
                  props.onEdit();
                }}
              />
            </div>
            {listed.error ? (
              <p role="alert" className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-destructive">
                <span className="min-w-0 [overflow-wrap:anywhere]">Cannot list the repositories. {listed.error.message}</span>
                <Button type="button" variant="outline" size="xs" onClick={() => void listed.refetch()}>
                  Try again
                </Button>
              </p>
            ) : missing ? (
              <FieldError id={`${FIELD}-error`}>Pick a repository, or go on without it.</FieldError>
            ) : (
              !chosen && (
                <FieldDescription id={`${FIELD}-help`} className="[overflow-wrap:anywhere]">
                  {looking ? (
                    "Reading the repositories…"
                  ) : (
                    <>
                      {runner} asked for <span translate="no">{ask.repo}</span>. The app found no single match that you can push to. Pick
                      the repository.
                    </>
                  )}
                </FieldDescription>
              )
            )}
          </Field>
          {joined && (
            <Field className="gap-1.5">
              <FieldLabel>Base branch</FieldLabel>
              <FieldDescription className="[overflow-wrap:anywhere]">
                The task has this repository already, with the base branch{" "}
                <span translate="no" className="font-mono">
                  {joined.baseBranch}
                </span>
                .
              </FieldDescription>
            </Field>
          )}
          {chosen && !joined && (
            <BaseField
              // A new repository starts with its own branch list.
              key={chosen.key}
              id="task-repo-ask-base"
              project={chosen.project}
              repo={chosen.repo}
              base={start ?? ""}
              name={chosen.key}
              help="The task branch starts here, and the PR goes into it."
              direct
              onBase={async (b) => {
                setBase(b);
                props.onEdit();
              }}
            />
          )}
        </FieldGroup>
      </fieldset>
      <div hidden={props.ended} className="grid max-w-[72ch] gap-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
        <p className="m-0">
          The app copies this repository and creates the branch{" "}
          {props.branch && (
            <span translate="no" className="font-mono">
              {props.branch}{" "}
            </span>
          )}
          in its own copy. Nothing goes to the server until you push.
        </p>
        <p className="m-0">{runner} follows the instructions and skills of this repository.</p>
        <p className="m-0">
          No checks run in this repository, only in <span translate="no">{props.main}</span>.
        </p>
      </div>
    </form>
  );
}
