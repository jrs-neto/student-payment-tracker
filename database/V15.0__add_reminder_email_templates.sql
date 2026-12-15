ALTER TABLE public.user_reminder_settings
  ADD COLUMN IF NOT EXISTS email_subject VARCHAR(160),
  ADD COLUMN IF NOT EXISTS email_body TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'user_reminder_settings_email_subject_length'
  ) THEN
    ALTER TABLE public.user_reminder_settings
      ADD CONSTRAINT user_reminder_settings_email_subject_length
      CHECK (
        email_subject IS NULL
        OR char_length(email_subject) <= 160
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'user_reminder_settings_email_body_length'
  ) THEN
    ALTER TABLE public.user_reminder_settings
      ADD CONSTRAINT user_reminder_settings_email_body_length
      CHECK (
        email_body IS NULL
        OR char_length(email_body) <= 5000
      );
  END IF;
END
$$;