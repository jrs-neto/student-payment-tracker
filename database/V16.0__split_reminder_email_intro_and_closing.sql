ALTER TABLE public.user_reminder_settings
  ADD COLUMN IF NOT EXISTS email_subject VARCHAR(160),
  ADD COLUMN IF NOT EXISTS email_intro TEXT,
  ADD COLUMN IF NOT EXISTS email_closing TEXT;

ALTER TABLE public.user_reminder_settings
  DROP CONSTRAINT IF EXISTS user_reminder_settings_email_body_length;

ALTER TABLE public.user_reminder_settings
  DROP COLUMN IF EXISTS email_body;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'user_reminder_settings_email_subject_length'
      AND conrelid = 'public.user_reminder_settings'::regclass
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
    WHERE conname = 'user_reminder_settings_email_intro_length'
      AND conrelid = 'public.user_reminder_settings'::regclass
  ) THEN
    ALTER TABLE public.user_reminder_settings
      ADD CONSTRAINT user_reminder_settings_email_intro_length
      CHECK (
        email_intro IS NULL
        OR char_length(email_intro) <= 2000
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'user_reminder_settings_email_closing_length'
      AND conrelid = 'public.user_reminder_settings'::regclass
  ) THEN
    ALTER TABLE public.user_reminder_settings
      ADD CONSTRAINT user_reminder_settings_email_closing_length
      CHECK (
        email_closing IS NULL
        OR char_length(email_closing) <= 1500
      );
  END IF;
END
$$;
