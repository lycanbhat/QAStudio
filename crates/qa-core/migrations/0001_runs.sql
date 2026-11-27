-- Run history. Timestamps are milliseconds since the Unix epoch.
-- `created_by` keeps the model user-aware for future team features.

CREATE TABLE runs (
    id              TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    status          TEXT NOT NULL,      -- running | passed | failed | skipped | stopped | error | interrupted
    trigger         TEXT NOT NULL,      -- ui | cli | schedule
    browser         TEXT NOT NULL,
    viewport_width  INTEGER NOT NULL,
    viewport_height INTEGER NOT NULL,
    base_url        TEXT,
    total           INTEGER NOT NULL DEFAULT 0,
    passed          INTEGER NOT NULL DEFAULT 0,
    failed          INTEGER NOT NULL DEFAULT 0,
    skipped         INTEGER NOT NULL DEFAULT 0,
    started_at      INTEGER NOT NULL,
    finished_at     INTEGER,
    duration_ms     INTEGER,
    created_by      TEXT NOT NULL
);
CREATE INDEX runs_started_at ON runs (started_at DESC);

CREATE TABLE test_results (
    id            TEXT PRIMARY KEY,
    run_id        TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    ordinal       INTEGER NOT NULL,
    test_id       TEXT NOT NULL,
    test_path     TEXT NOT NULL,
    title         TEXT NOT NULL,
    status        TEXT NOT NULL,        -- queued | running | passed | failed | skipped | stopped | error | interrupted
    attempt       INTEGER NOT NULL DEFAULT 1,
    started_at    INTEGER,
    finished_at   INTEGER,
    duration_ms   INTEGER,
    error_message TEXT,
    artifact_dir  TEXT
);
CREATE INDEX test_results_run ON test_results (run_id, ordinal);
CREATE INDEX test_results_test ON test_results (test_id, started_at DESC);

CREATE TABLE step_results (
    test_result_id  TEXT NOT NULL REFERENCES test_results (id) ON DELETE CASCADE,
    step_index      INTEGER NOT NULL,
    step_id         TEXT NOT NULL,
    action          TEXT NOT NULL,
    label           TEXT NOT NULL,
    status          TEXT NOT NULL,      -- passed | failed | skipped | stopped
    started_at      INTEGER NOT NULL,
    duration_ms     INTEGER NOT NULL,
    error_kind      TEXT,
    error_message   TEXT,
    expected        TEXT,
    actual          TEXT,
    skip_reason     TEXT,
    screenshot_path TEXT,
    healed_with     INTEGER,
    url             TEXT,
    PRIMARY KEY (test_result_id, step_index)
);
