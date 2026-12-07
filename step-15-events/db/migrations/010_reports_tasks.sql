ALTER TABLE reports DROP CONSTRAINT IF EXISTS reports_status_check;
ALTER TABLE reports
  ADD CONSTRAINT reports_status_check
  CHECK (status IN ('running', 'input_required', 'awaiting_approval', 'published', 'refused', 'failed', 'cancelled'));

ALTER TABLE reports ADD COLUMN IF NOT EXISTS months INTEGER NOT NULL DEFAULT 12;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS progress_percent INTEGER NOT NULL DEFAULT 0;
