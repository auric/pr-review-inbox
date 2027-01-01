-- docs/plans/review-v2/suggested-checks.md section 8. check_search: the newest search of each repository. A new search deletes the row of
-- the old one and gets a new ID, so a late write of the old search finds no row.
CREATE TABLE check_search (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT NOT NULL,
  repo TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed', 'stopped')),
  error_kind TEXT CHECK (error_kind IN ('usage_limit', 'auth', 'max_turns', 'schema', 'tool_check', 'workspace', 'process', 'restart')),
  error_text TEXT,
  counts_json TEXT NOT NULL,
  log_json TEXT NOT NULL DEFAULT '[]',
  usage_json TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  UNIQUE (project, repo),
  CHECK ((status = 'running') = (finished_at IS NULL))
);

-- An edit never changes text: the old row becomes replaced, and a new row holds the new text. So a run that names an ID names one text.
CREATE TABLE repo_check (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT NOT NULL,
  repo TEXT NOT NULL,
  text TEXT NOT NULL,
  why TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('proposed', 'kept', 'dismissed', 'replaced')),
  sources_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  CHECK ((status = 'proposed') = (decided_at IS NULL))
);
CREATE UNIQUE INDEX repo_check_kept ON repo_check (project, repo, text) WHERE status = 'kept';
