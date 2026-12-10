-- Linked repositories stage 2 (docs/plans/review-v2/linked-repos.md section 8): the branch of a linked repository that the user picked for one PR.
CREATE TABLE pr_read_ref (
  pr INTEGER NOT NULL REFERENCES pull_request (id) ON DELETE CASCADE,
  project TEXT NOT NULL,
  repo TEXT NOT NULL,
  branch TEXT NOT NULL,
  PRIMARY KEY (pr, project, repo)
);
