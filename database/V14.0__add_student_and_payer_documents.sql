BEGIN;

ALTER TABLE public.students
    ADD COLUMN student_document VARCHAR(14) NULL,
    ADD COLUMN guardian_document VARCHAR(14) NULL;

ALTER TABLE public.receipts
    ADD COLUMN payer_type VARCHAR(16) NULL
        CHECK (payer_type IN ('student', 'guardian', 'other'));

COMMIT;
