DO $$
BEGIN
    LOCK TABLE materials IN SHARE UPDATE EXCLUSIVE MODE;
    IF EXISTS (
        SELECT FROM pg_constraint
        WHERE conrelid = 'materials'::regclass AND conname = 'materials_format_check'
    ) THEN
        ALTER TABLE materials
            DROP CONSTRAINT materials_format_check,
            ADD CONSTRAINT materials_supported_format_check
                CHECK (format IN ('PDF', 'PPTX', 'DOCX', 'TXT'));
    END IF;
END
$$;
