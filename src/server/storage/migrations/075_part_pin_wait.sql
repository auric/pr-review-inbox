-- docs/plans/review-v2/add-repo.md WAR-5, Start commits: why a planned part does not start yet (tasks.ts PinWait), as JSON. The
-- scheduler reads it only while the start commits of the row did not move and a part in it still works.
ALTER TABLE task_part ADD COLUMN pin_wait TEXT;
