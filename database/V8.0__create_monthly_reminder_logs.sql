-- V8.0__create_monthly_reminder_logs.sql
BEGIN;

CREATE TABLE IF NOT EXISTS public.monthly_reminder_logs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id INTEGER NOT NULL,
    -- Sem FK para preservar o histórico mesmo após a exclusão da mensalidade.
    monthly_record_id INTEGER NOT NULL,
    reminder_type VARCHAR(10) NOT NULL
        CHECK (reminder_type IN ('7_days', '1_day')),
    due_date DATE NOT NULL,
    recipient_email VARCHAR(320) NOT NULL,
    status VARCHAR(12) NOT NULL
        CHECK (status IN ('pending', 'processing', 'sent', 'failed', 'cancelled')),
    attempt_count SMALLINT NOT NULL DEFAULT 0
        CHECK (attempt_count >= 0 AND attempt_count <= 3),
    next_attempt_at TIMESTAMP WITH TIME ZONE,
    processing_started_at TIMESTAMP WITH TIME ZONE,
    gmail_message_id VARCHAR(255),
    sent_at TIMESTAMP WITH TIME ZONE,
    last_error VARCHAR(2000),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_monthly_reminder_logs_user
        FOREIGN KEY (user_id)
        REFERENCES public.users(id)
        ON DELETE RESTRICT,

    CONSTRAINT uk_monthly_reminder_record_type_due
        UNIQUE (monthly_record_id, reminder_type, due_date)
);

CREATE INDEX IF NOT EXISTS idx_monthly_reminder_logs_status_retry
    ON public.monthly_reminder_logs(status, next_attempt_at);

CREATE INDEX IF NOT EXISTS idx_monthly_reminder_logs_user
    ON public.monthly_reminder_logs(user_id);

CREATE INDEX IF NOT EXISTS idx_monthly_reminder_logs_record
    ON public.monthly_reminder_logs(monthly_record_id);

CREATE INDEX IF NOT EXISTS idx_monthly_records_pending_due_date
    ON public.monthly_records(due_date)
    WHERE is_paid = FALSE;

COMMIT;
