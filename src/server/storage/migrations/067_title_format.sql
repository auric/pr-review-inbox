-- The PR title format of task PRs in this repository (Settings > Project instructions). Empty: the form of recent PR titles.
ALTER TABLE repo_instructions ADD COLUMN title_format TEXT NOT NULL DEFAULT '';
