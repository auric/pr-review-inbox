-- docs/plans/review-v2/writing-subagents.md R6 (agent-workflow.md section 3.2): the workflow pin of a task, written at Build. It holds
-- the text of each agent, so a later preset change reaches only new tasks. NULL: App steps, also for a task made before this migration.
ALTER TABLE task ADD COLUMN workflow_json TEXT;
