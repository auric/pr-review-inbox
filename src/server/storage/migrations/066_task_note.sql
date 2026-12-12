-- The note of the user for every Claude step of a task, from the Build form or the Task view. NULL: no note, also for a task made
-- before this migration.
ALTER TABLE task ADD COLUMN note TEXT;
