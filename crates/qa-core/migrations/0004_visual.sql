-- Phase 7: visual regression comparison paths and diff score per step.

ALTER TABLE step_results ADD COLUMN visual_baseline_path TEXT;
ALTER TABLE step_results ADD COLUMN visual_actual_path TEXT;
ALTER TABLE step_results ADD COLUMN visual_diff_path TEXT;
ALTER TABLE step_results ADD COLUMN visual_diff_percent REAL;
