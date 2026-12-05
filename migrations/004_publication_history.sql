ALTER TABLE materials ADD COLUMN IF NOT EXISTS ever_published boolean;

-- A legacy hidden row can have either history. Preserve that distinction.
UPDATE materials SET ever_published = true WHERE published AND ever_published IS NULL;
