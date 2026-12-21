-- docs/plans/judge-feedback.md section 4.2: the input of a follow-up fix run ("Tell Claude"), stored at the run start:
-- {"text", "output", "threads", "findings", "anyway", "base"}. NULL: a plain fix run, another run kind, or a run from before this migration.
ALTER TABLE review_run ADD COLUMN fix_input_json TEXT;
