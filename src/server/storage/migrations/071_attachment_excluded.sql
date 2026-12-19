-- docs/plans/review-v2/jira-wait-attachments.md section 3: 1 after the user cleared the box of a file, so the Settings switch "Include
-- Jira attachments in pull request runs" leaves it out. A tick sets it back to 0.
ALTER TABLE task_attachment ADD COLUMN excluded INTEGER NOT NULL DEFAULT 0;
