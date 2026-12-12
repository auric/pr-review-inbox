-- docs/plans/task-builder-v2.md section 7.1 (TB-5a): the ask columns of task_question. A row that has an answer is answered.
ALTER TABLE task_question ADD COLUMN cause TEXT;
ALTER TABLE task_question ADD COLUMN state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'assumed', 'answered', 'overridden', 'withdrawn'));
ALTER TABLE task_question ADD COLUMN part INTEGER REFERENCES task_part (id) ON DELETE SET NULL;
ALTER TABLE task_question ADD COLUMN blocking INTEGER NOT NULL DEFAULT 1 CHECK (blocking IN (0, 1));
ALTER TABLE task_question ADD COLUMN payload_json TEXT;
UPDATE task_question SET state = 'answered' WHERE answered_at IS NOT NULL;
