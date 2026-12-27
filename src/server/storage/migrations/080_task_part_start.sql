-- docs/plans/review-v2/add-repo.md WAR-6: the start commit of each added repository in one part. Parts of a task start at different
-- commits, and task_repo holds one commit for all of them. No row: a part that an older version started takes the fallback of startOf.
CREATE TABLE task_part_start (
  part INTEGER NOT NULL REFERENCES task_part(id) ON DELETE CASCADE,
  task_repo INTEGER NOT NULL REFERENCES task_repo(id) ON DELETE CASCADE,
  base_commit TEXT NOT NULL,
  PRIMARY KEY (part, task_repo)
);
