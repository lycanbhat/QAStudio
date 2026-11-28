-- Phase 8: linked issue tracker bugs and analytics indexes.

CREATE TABLE IF NOT EXISTS linked_bugs (
  id              TEXT PRIMARY KEY,
  run_id          TEXT NOT NULL,
  test_result_id  TEXT NOT NULL,
  test_id         TEXT NOT NULL,
  step_index      INTEGER NOT NULL,
  tracker         TEXT NOT NULL,
  issue_key       TEXT NOT NULL,
  issue_url       TEXT NOT NULL,
  title           TEXT NOT NULL,
  created_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_linked_bugs_run ON linked_bugs(run_id);
CREATE INDEX IF NOT EXISTS idx_linked_bugs_test ON linked_bugs(test_id);
CREATE INDEX IF NOT EXISTS idx_test_results_test ON test_results(test_id, run_id);
CREATE INDEX IF NOT EXISTS idx_runs_started ON runs(started_at);
