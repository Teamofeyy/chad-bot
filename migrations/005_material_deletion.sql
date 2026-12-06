ALTER TABLE materials ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
