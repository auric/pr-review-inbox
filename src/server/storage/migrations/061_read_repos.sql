-- Linked repositories (docs/plans/review-v2/linked-repos.md section 7.2): the repositories that the runs of PRs in this repository may read.
ALTER TABLE repo_instructions ADD COLUMN read_json TEXT NOT NULL DEFAULT '[]';
