-- docs/plans/review-v2/task-stops.md section 3.5: how the user ended the task. NULL: the task is open, its PRs merged, or it closed before
-- this migration.
ALTER TABLE task ADD COLUMN closed_as TEXT CHECK (closed_as IN ('finished', 'abandoned'));
