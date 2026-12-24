-- The checks and the volume that the user picked in the brief for one run (dto.ts runSetup), as JSON. NULL: the run used its profile as it
-- was, or the row is from before this migration.
ALTER TABLE review_run ADD COLUMN setup_json TEXT;
