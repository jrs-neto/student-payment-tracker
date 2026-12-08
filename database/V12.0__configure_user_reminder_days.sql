
BEGIN;

-- Valida de 1 a 3 prazos distintos, entre 1 e 90 dias.
CREATE OR REPLACE FUNCTION public.is_valid_reminder_days(p_days SMALLINT[])
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
    SELECT CASE
        WHEN p_days IS NULL
          OR cardinality(p_days) NOT BETWEEN 1 AND 3
          OR array_position(p_days, NULL) IS NOT NULL
        THEN FALSE
        ELSE (
            SELECT COALESCE(
                bool_and(day BETWEEN 1 AND 90)
                AND COUNT(*) = COUNT(DISTINCT day),
                FALSE
            )
            FROM unnest(p_days) AS item(day)
        )
    END;
$$;

-- Configurações personalizadas por usuário.
-- Usuários sem registro utilizam o padrão [7, 1] na aplicação.
CREATE TABLE public.user_reminder_settings (
    user_id INTEGER PRIMARY KEY,
    reminder_days SMALLINT[] NOT NULL DEFAULT ARRAY[7, 1]::SMALLINT[],
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_user_reminder_settings_user
        FOREIGN KEY (user_id)
        REFERENCES public.users(id)
        ON DELETE CASCADE,

    CONSTRAINT ck_user_reminder_settings_days
        CHECK (public.is_valid_reminder_days(reminder_days))
);

-- Adiciona o novo campo ao histórico.
ALTER TABLE public.monthly_reminder_logs
    ADD COLUMN days_before_due SMALLINT;

-- Preserva os prazos dos registros existentes.
UPDATE public.monthly_reminder_logs
SET days_before_due = CASE reminder_type
    WHEN '7_days' THEN 7
    WHEN '1_day' THEN 1
END;

ALTER TABLE public.monthly_reminder_logs
    ALTER COLUMN days_before_due SET NOT NULL;

ALTER TABLE public.monthly_reminder_logs
    ADD CONSTRAINT ck_monthly_reminder_logs_days
    CHECK (days_before_due BETWEEN 1 AND 90);

-- Substitui a unicidade baseada nos nomes antigos.
ALTER TABLE public.monthly_reminder_logs
    DROP CONSTRAINT uk_monthly_reminder_record_type_due;

ALTER TABLE public.monthly_reminder_logs
    DROP CONSTRAINT monthly_reminder_logs_reminder_type_check;

ALTER TABLE public.monthly_reminder_logs
    DROP COLUMN reminder_type;

ALTER TABLE public.monthly_reminder_logs
    ADD CONSTRAINT uk_monthly_reminder_record_days_due
    UNIQUE (monthly_record_id, days_before_due, due_date);

COMMIT;
