-- docs/plans/review-v2/add-repo.md WAR-6: the start commit of each added repository in one part. Parts of a task start at different
-- commits, and task_repo holds one commit for all of them. No row: a part that an older version started takes the fallback of startOf.
CREATE TABLE task_part_start (
  part INTEGER NOT NULL REFERENCES task_part(id) ON DELETE CASCADE,
  task_repo INTEGER NOT NULL REFERENCES task_repo(id) ON DELETE CASCADE,
  base_commit TEXT NOT NULL,
  PRIMARY KEY (part, task_repo)
);

-- spec.md section 6.16.7: "Pick a base branch" after the part started. The commits of the part in the repository stand on the old base, so
-- the next update of the part rebases them and removes the row. task_repo.base_changed stays for a submodule only: a part that starts later
-- takes its gitlink, not its base head, so it gets a row at its start.
CREATE TABLE task_base_change (
  part INTEGER NOT NULL REFERENCES task_part(id) ON DELETE CASCADE,
  task_repo INTEGER NOT NULL REFERENCES task_repo(id) ON DELETE CASCADE,
  PRIMARY KEY (part, task_repo)
);
INSERT INTO task_base_change (part, task_repo)
  SELECT p.id, r.id FROM task_part p JOIN task_repo r ON r.task = p.task WHERE r.base_changed = 1 AND p.adopted = 0 AND p.state <> 'planned';
UPDATE task_repo SET base_changed = 0 WHERE role <> 'submodule';
