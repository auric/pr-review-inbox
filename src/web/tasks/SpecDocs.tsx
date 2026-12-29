// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The Spec tab (docs/plans/review-v2/spec.md section 6.12): the plan files rendered as Markdown. Before the approval, "Edit" switches a
// file to a text area and "Save" stores it. "Copy" copies one file, and "Copy all" copies every file. A tasks grammar error keeps the old text and names the line (spec.md section 6.14).
// The browser keeps an unsaved edit of each file (drafts.ts).
import { Pencil } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { TaskDto } from "../../shared/dto";
import { TASK_DOCS, type TaskDoc } from "../../shared/task";
import { CopyButton } from "../lib/CopyButton";
import { Text } from "../pr/Thread";
import { docSlot, type EditDraft, loadEdit, saveEdit } from "./drafts";
import { allDocsText, CARD_NOTE, docList, docPath, docView, DOC_FILE as NAME } from "./model";
import { NewerText } from "./NewerText";

export function SpecDocs(props: {
  t: TaskDto;
  // The file in edit mode, or null.
  editing: TaskDoc | null;
  editable: boolean;
  busy: boolean;
  error: string | null;
  onEdit: (doc: TaskDoc | null) => void;
  // done: the server took the text. The stored edit then goes.
  onSave: (doc: TaskDoc, text: string, done: () => void) => void;
}) {
  const { t, editing } = props;
  const docs = docList(t);
  const [drafts, setDrafts] = useState<Partial<Record<TaskDoc, EditDraft | null>>>(() =>
    Object.fromEntries(TASK_DOCS.map((d) => [d, loadEdit(t.id, docSlot(d), t.docs?.[d] ?? "")])),
  );
  const keep = (doc: TaskDoc, e: EditDraft | null) => {
    saveEdit(t.id, docSlot(doc), e);
    setDrafts((all) => ({ ...all, [doc]: e }));
  };
  if (!docs.length) return <p className="m-0 text-sm text-muted-foreground">The plan files show here when the plan is ready.</p>;
  return (
    <div className="grid gap-5">
      <div className="flex">
        <CopyButton text={() => allDocsText(t)} title={`Copy ${docs.map((d) => NAME[d]).join(", ")}`}>
          Copy all
        </CopyButton>
      </div>
      {docs.map((d) => {
        const text = t.docs?.[d] as string;
        const on = editing === d;
        const kept = drafts[d];
        const draft = kept && kept.text !== text ? kept : null;
        const value = draft?.text ?? text;
        return (
          <section key={d} aria-labelledby={`doc-${d}`} className="grid gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 id={`doc-${d}`} translate="no" className="m-0 font-mono text-sm font-semibold">
                {docPath(t.specDir, d)}
              </h3>
              <CopyButton text={text} label={`Copy ${NAME[d]}`} className="ml-auto">
                Copy
              </CopyButton>
              {draft && !on && <span className="text-sm text-warn">You have an unsaved edit.</span>}
              {(props.editable || draft) && !on && (
                <Button variant="ghost" size="xs" aria-label={`Edit ${NAME[d]}`} onClick={() => props.onEdit(d)}>
                  <Pencil aria-hidden data-icon="inline-start" />
                  Edit
                </Button>
              )}
            </div>
            {d === "card" && <p className="m-0 text-sm text-muted-foreground">{CARD_NOTE}</p>}
            {on ? (
              <form
                className="grid gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  props.onSave(d, value, () => keep(d, null));
                }}
              >
                <Textarea
                  id={`doc-edit-${d}`}
                  aria-label={`Text of ${NAME[d]}`}
                  rows={18}
                  spellCheck={false}
                  className="font-mono text-xs"
                  value={value}
                  onChange={(e) => keep(d, e.target.value === text ? null : { base: draft?.base ?? text, text: e.target.value })}
                />
                {draft && draft.base !== text && <NewerText what={NAME[d]} text={text} onTake={() => keep(d, null)} />}
                {!props.editable && (
                  <p role="status" className="m-0 text-sm text-ink-2">
                    The plan cannot change now, so you cannot save this edit. The app keeps your text until you click Cancel.
                  </p>
                )}
                {props.error && (
                  <p role="alert" className="m-0 text-sm text-destructive">
                    {props.error}
                  </p>
                )}
                <div className="flex gap-2">
                  <Button type="submit" size="sm" disabled={props.busy || !props.editable}>
                    Save
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      keep(d, null);
                      props.onEdit(null);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            ) : (
              <div className="rl-read max-w-[86ch] rounded-md border bg-card px-4 py-3 [overflow-wrap:anywhere]">
                <Text text={docView(d, text)} />
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
