-- docs/plans/judge-panel.md WP2: the step of a Judge comments chain, stored at the launch of the run: {"root", "step", "chain"}. chain:
-- on the judge run only, written again at each state change. NULL: the run is no chain step, or it is from before this migration and
-- its summary_json can hold $.judge.
ALTER TABLE review_run ADD COLUMN judge_json TEXT;
