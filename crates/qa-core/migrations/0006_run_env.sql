-- Where a run happened, for reports and test case documents.
ALTER TABLE runs ADD COLUMN os TEXT;
ALTER TABLE runs ADD COLUMN time_zone TEXT;
ALTER TABLE runs ADD COLUMN browser_version TEXT;
