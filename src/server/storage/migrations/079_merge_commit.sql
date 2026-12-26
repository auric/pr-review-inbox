-- merged-below.md: the commit of the MERGED activity of a merged PR. No row: not read yet. Empty: the server named none. A table of its own,
-- because a change of pull_request checks each child table, and an old orphan row there would block the upgrade.
CREATE TABLE pr_merge_commit (
  pr INTEGER PRIMARY KEY REFERENCES pull_request(id) ON DELETE CASCADE,
  hash TEXT NOT NULL
);
