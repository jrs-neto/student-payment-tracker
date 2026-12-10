BEGIN;

ALTER TABLE public.user_profiles
    ADD COLUMN institution_name VARCHAR(150);

ALTER TABLE public.receipts
    ADD COLUMN issuer_institution_name VARCHAR(150);

COMMIT;
