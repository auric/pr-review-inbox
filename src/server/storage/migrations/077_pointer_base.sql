-- docs/plans/review-v2/spec.md section 6.16.8: after "Point <parent> at the merged commit", the merge commit is the head and the base commit
-- of the merged submodule. An older version moved the head only, so the merge commit counted as work that is not on the server. The commit
-- step of the move names the commit.
UPDATE task_pr SET base_commit = head
WHERE state = 'merged' AND head <> base_commit AND EXISTS (
  SELECT 1 FROM task_step s, json_each(s.detail_json, '$.notes') n
  WHERE s.part = task_pr.part AND s.kind = 'commit' AND s.item = 'pointer' AND s.state = 'ok'
    AND n.value LIKE 'Pointed %' AND instr(n.value, ' at ' || task_pr.head || '.') > 0
);
