-- Phase 6: execution evidence (video, trace, HAR, DOM snapshots, console, JS errors, network).

ALTER TABLE test_results ADD COLUMN video_path TEXT;
ALTER TABLE test_results ADD COLUMN trace_path TEXT;
ALTER TABLE test_results ADD COLUMN har_path TEXT;

ALTER TABLE step_results ADD COLUMN dom_snapshot_path TEXT;

CREATE TABLE console_logs (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    test_result_id TEXT NOT NULL REFERENCES test_results (id) ON DELETE CASCADE,
    level          TEXT NOT NULL,
    text           TEXT NOT NULL,
    url            TEXT,
    line           INTEGER,
    col            INTEGER,
    timestamp      INTEGER NOT NULL
);
CREATE INDEX console_logs_result ON console_logs (test_result_id, id);

CREATE TABLE page_errors (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    test_result_id TEXT NOT NULL REFERENCES test_results (id) ON DELETE CASCADE,
    name           TEXT NOT NULL,
    message        TEXT NOT NULL,
    stack          TEXT,
    timestamp      INTEGER NOT NULL
);
CREATE INDEX page_errors_result ON page_errors (test_result_id, id);

CREATE TABLE network_requests (
    id                      INTEGER PRIMARY KEY AUTOINCREMENT,
    test_result_id          TEXT NOT NULL REFERENCES test_results (id) ON DELETE CASCADE,
    request_id              TEXT NOT NULL,
    method                  TEXT NOT NULL,
    url                     TEXT NOT NULL,
    resource_type           TEXT NOT NULL,
    status                  INTEGER,
    status_text             TEXT,
    request_headers         TEXT,
    response_headers        TEXT,
    post_data               TEXT,
    response_body           TEXT,
    response_body_truncated INTEGER NOT NULL DEFAULT 0,
    mime_type               TEXT,
    duration_ms             REAL,
    size_bytes              INTEGER,
    error_text              TEXT,
    mocked                  INTEGER NOT NULL DEFAULT 0,
    timestamp               INTEGER NOT NULL
);
CREATE INDEX network_requests_result ON network_requests (test_result_id, id);
