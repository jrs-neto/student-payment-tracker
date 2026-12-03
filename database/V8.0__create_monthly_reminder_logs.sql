-- V8.0__create_monthly_reminder_logs.sql
-- Controle idempotente dos lembretes automáticos de mensalidades.

BEGIN;

-- Chave composta para garantir que o histórico pertença ao mesmo usuário
-- da mensalidade relacionada.
ALTER TABLE public.monthly_records
    ADD CONSTRAINT uq_monthly_records_id_user
    UNIQUE (id, user_id);

CREATE TABLE public.monthly_reminder_logs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    monthly_record_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    reminder_type VARCHAR(20) NOT NULL,
    due_date DATE NOT NULL,
    recipient_email VARCHAR(150) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    attempt_count INTEGER NOT NULL DEFAULT 0,
    gmail_message_id VARCHAR(255),
    sent_at TIMESTAMP WITH TIME ZONE,
    last_error TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT ck_monthly_reminder_type
        CHECK (reminder_type IN ('7_days', '1_day')),

    CONSTRAINT ck_monthly_reminder_status
        CHECK (status IN ('pending', 'processing', 'sent', 'failed', 'cancelled')),

    CONSTRAINT ck_monthly_reminder_attempt_count
        CHECK (attempt_count >= 0),

    CONSTRAINT uq_monthly_reminder_record_type_due
        UNIQUE (monthly_record_id, reminder_type, due_date),

    CONSTRAINT fk_monthly_reminder_record_user
        FOREIGN KEY (monthly_record_id, user_id)
        REFERENCES public.monthly_records (id, user_id)
        ON DELETE CASCADE,

    CONSTRAINT fk_monthly_reminder_user
        FOREIGN KEY (user_id)
        REFERENCES public.users (id)
        ON DELETE RESTRICT
);

CREATE INDEX idx_monthly_reminder_logs_status_due
    ON public.monthly_reminder_logs (status, due_date, attempt_count);

CREATE INDEX idx_monthly_reminder_logs_user_recipient
    ON public.monthly_reminder_logs (user_id, recipient_email);

CREATE INDEX idx_monthly_records_pending_due_date
    ON public.monthly_records (due_date)
    WHERE is_paid = FALSE;

COMMIT;
