-- "Description may be out of date". head: the PR source head that the posted description was written for. NULL: no record, so no chip.
-- ask: the request of a reviewer about the PR text from a task comment run. NULL: no request. Its own table, because a change of
-- pull_request makes the migration check every child table of pull_request for orphan rows.
CREATE TABLE pr_description (
  pr INTEGER PRIMARY KEY REFERENCES pull_request(id) ON DELETE CASCADE,
  head TEXT,
  ask TEXT
);
