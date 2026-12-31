// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The text of a box whose start can wait (docs/plans/review-v2/wait-for-slot.md section 7, A15 to A17). The box keeps its stored draft
// until a run with this text exists. settleBox holds the rules.
import { useLayoutEffect, useState } from "react";
import type { RunWaitDto } from "../../shared/dto";
import { loadDraft, loadSent, saveDraft, saveSent } from "../ask/data";
import { type BoxFacts, type Sent, settleBox, type Waiting } from "./wait-model";

// key: the storage key of the draft. wait: finds the start of this box in the list. runs: the runs of this box only. get and set: a store with its own memory copy.
// onRan: a run took the text that waited.
export function useWaitBox(
  key: string,
  o: {
    wait: (sent: Sent | null) => Waiting | undefined;
    runs: (sent: Sent | null) => BoxFacts["runs"];
    get?: () => string;
    set?: (text: string) => void;
    onRan?: () => void;
  },
) {
  const { get = () => loadDraft(key), set = (t: string) => saveDraft(key, t) } = o;
  const [text, setText] = useState(get);
  const [sent, setSent] = useState(() => loadSent(key));
  const wait = o.wait(sent);
  const now = settleBox(text, sent, { wait, runs: o.runs(sent) });

  // The storage changes only when it still holds the text of this page. Another tab can hold a newer text.
  const store = (from: string, to: string) => {
    const kept = loadDraft(key).trim();
    if (!kept || kept === from.trim()) set(to);
  };
  const record = (s: Sent | null) => {
    if (s || !sent || loadSent(key)?.at === sent.at) saveSent(key, s);
    setSent(s);
  };
  useLayoutEffect(() => {
    if (now.text !== text) {
      setText(now.text);
      store(text, now.text);
    }
    if (now.sent?.at !== sent?.at || now.sent?.text !== sent?.text) record(now.sent);
    if (sent && !now.sent && !now.text) o.onRan?.();
  });

  return {
    text: now.text,
    // The entry of this box in the list. held: the box shows its text, so it is read-only.
    wait,
    held: now.held,
    // The record of the click. clearing: a run took the text, and the box is not empty yet, so a fill would go with it.
    sent: now.sent,
    clearing: sent !== null && now.sent === null,
    // A text of the server in an empty box. The storage does not hold it.
    fill: setText,
    change: (v: string) => {
      setText(v);
      set(v);
      // The text did not start, and the user changes it now. A text that still waits keeps its record.
      if (now.sent && !wait && now.text.trim() === now.sent.text) record(null);
    },
    // The answer of the server: this text waits.
    hold: ({ at, id }: RunWaitDto["waiting"], said: string, targets?: string[]) => record({ at, text: said, id, targets }),
    // A run started with this text. A text that the user typed after the click stays.
    started: (said: string) => {
      setText((t) => (t.trim() === said ? "" : t));
      store(said, "");
      if (now.sent?.text === said) record(null);
    },
  };
}
