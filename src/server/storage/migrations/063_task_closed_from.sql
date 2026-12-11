-- docs/plans/review-v2/spec.md section 6.35: the state of a task before Close. REOPEN returns the task to it. NULL: the task is not
-- closed, its PRs merged, or it closed before this migration. Then no Reopen applies, so a stored task needs no backfill.
ALTER TABLE task ADD COLUMN closed_from TEXT CHECK (closed_from IN ('spec_pr_open', 'ready', 'stopped'));
