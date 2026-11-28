-- Manual and hybrid execution (Phase 4).
ALTER TABLE runs ADD COLUMN kind TEXT NOT NULL DEFAULT 'automated'; -- automated | manual

-- Step verdicts entered by a person; `manual` = 1 when the step was judged by hand.
ALTER TABLE step_results ADD COLUMN manual INTEGER NOT NULL DEFAULT 0;
ALTER TABLE step_results ADD COLUMN actual_result TEXT;
ALTER TABLE step_results ADD COLUMN notes TEXT;

CREATE TABLE attachments (
    id             TEXT PRIMARY KEY,
    test_result_id TEXT NOT NULL REFERENCES test_results (id) ON DELETE CASCADE,
    step_index     INTEGER,            -- NULL = attached to the test result
    path           TEXT NOT NULL,
    kind           TEXT NOT NULL DEFAULT 'screenshot',
    created_at     INTEGER NOT NULL
);
CREATE INDEX attachments_result ON attachments (test_result_id, step_index);
