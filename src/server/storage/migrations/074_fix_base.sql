-- docs/plans/judge-feedback.md section 4.3: the fix commits that the pull request does not hold yet.
-- copy_hash: the commit in the app cache with the tree of a clone commit. NULL: the app has no exact copy, the row is an app-branch commit,
-- or the row is from before this migration. pr_head: the source head of the pull request at the clone commit.
ALTER TABLE fix_commit ADD COLUMN copy_hash TEXT;
ALTER TABLE fix_commit ADD COLUMN pr_head TEXT;
-- The fix_commit row whose commit the fix run read. NULL: the run read its source_head. No foreign key: a deleted row must not read as NULL.
ALTER TABLE review_run ADD COLUMN fix_base INTEGER;
