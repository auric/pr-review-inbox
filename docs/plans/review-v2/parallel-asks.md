# Parallel asks and talks, question talks, and Ask polish

Status: built on main on 2026-12-10 and 2026-12-11 (commits 1a79e78, 4913e5c, a5b2292). User decisions of 2026-12-10. This note records the decisions. spec.md holds the behavior and the acceptance criteria.

## 1. Asks and talks side by side (1a79e78)

- Ask runs and talk runs on one pull request run beside each other. Each run has its own pool slot and its own CLI runner. See [spec.md 6.26.1](spec.md#6261-asks-and-talks-side-by-side-user-decisions-of-2026-12-10).
- Only asks and talks run beside each other. Every other PR run (review, re-review, Fix, reply drafts, Explain, Write description, session) holds its PR alone. An ask or a talk refuses to start while such a run works.
- One running turn per item. Talks on different items run at the same time. A second message to an item with a running turn gets 409 DISCUSS_TURN_RUNS, and the box keeps the text.
- Ask follow-ups stay one chain. A follow-up of a running ask gets 409 ASK_WAITS. A new question starts a new chain beside the others.
- "Runs at once" counts every ask and talk. A full pool refuses as before. Nothing queues.
- Storage does not change.

## 2. Talk about a question (1a79e78)

- Each question card in Drafts has "Ask <runner> about this" (key t). See [spec.md 2.20](spec.md#220-talk-about-a-question-user-decisions-of-2026-12-10).
- The talk keeps (upheld), rewords (revised), or withdraws (withdrawn) the question. Withdrawn means that the code answers the question. The answer stays in the talk.
- A talk never turns a question into a finding. A posted question takes no talk.
- A reworded question waits on the card. "Use the new text" takes it, and "Keep mine" drops it.

## 3. Ask and talk usability (a5b2292)

See [spec.md 2.21](spec.md#221-ask-and-talk-usability-ux-audit-user-decisions-of-2026-12-10).

- "Ask again" on a failed, cancelled, or outdated Ask turn, and on a talk turn that applied nothing.
- Unsent talk text stays in the browser after a reload.
- The Ask box and each talk box show a character counter near the cap, and a note when a paste was cut.
- "Follow up" continues an earlier Ask conversation.
- A general comment offers a talk for each finding in it.
- "Add as draft" (user decision): an Ask answer can become a draft. An answer with a place in the diff becomes a finding with a severity that the user picks. Else it becomes a question. The draft posts only after the user accepts it and clicks Post.

## 4. Post anyway for a pre-existing finding (4913e5c)

- A pre-existing finding has "Post anyway" (user decision). The click removes the mark and accepts the finding. It posts with the next Post click. See [spec.md 3.7](spec.md#37-add-as-draft-and-post-anyway-user-decisions-of-2026-12-10).
