-- docs/plans/review-v2/library-again.md section 5: the merged PRs that this repository of the part had before the PR of the row, the oldest
-- first: [{"pr", "remotePr", "branch", "pushed", "base", "step"}]. base: its base branch. step: the newest task_step of the part. NULL: none.
ALTER TABLE task_pr ADD COLUMN earlier_json TEXT;
-- Section 4: the head of a merged row that a branch of somebody else on the server has. It is no new work of the part. NULL: none.
ALTER TABLE task_pr ADD COLUMN other_head TEXT;
