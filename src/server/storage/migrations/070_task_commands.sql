-- docs/plans/review-v2/task-commands.md section 3.1: the command list of a task. NULL: no approved plan yet, so the defaults of the
-- repository (repo_task_settings.commands_json) apply. A task with an approved plan gets a copy of the defaults, in the same order, so no
-- setup mark and no gate hash moves.
ALTER TABLE task ADD COLUMN commands_json TEXT;
UPDATE task SET commands_json = (
    SELECT s.commands_json FROM repo_task_settings s WHERE s.project = task.project AND s.repo = task.repo)
  WHERE state NOT IN ('interview', 'spec_draft') AND COALESCE(stopped_from, '') NOT IN ('interview', 'spec_draft');
