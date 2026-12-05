-- V9.0__create_receipts.sql

BEGIN;

-- A constraint composta permite validar que o vínculo opcional aponta para
-- uma mensalidade do mesmo usuário. O índice também é necessário como alvo
-- da chave estrangeira composta de receipts.
ALTER TABLE public.monthly_records
    ADD CONSTRAINT uq_monthly_records_id_user
    UNIQUE (id, user_id);

-- Contador independente por usuário. A emissão futura deverá incrementar
-- last_number em uma transação usando INSERT ... ON CONFLICT DO UPDATE
-- ... RETURNING; o bloqueio da linha serializa emissões concorrentes.
CREATE TABLE public.receipt_number_counters (
    user_id INTEGER PRIMARY KEY,
    last_number BIGINT NOT NULL DEFAULT 0
        CHECK (last_number >= 0),

    CONSTRAINT fk_receipt_number_counters_user
        FOREIGN KEY (user_id)
        REFERENCES public.users(id)
        ON DELETE RESTRICT
);

CREATE TABLE public.receipts (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id INTEGER NOT NULL,
    receipt_number BIGINT NOT NULL CHECK (receipt_number > 0),
    issued_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,

    -- Sem dependência obrigatória da mensalidade: ao excluí-la, apenas o
    -- vínculo é removido e o snapshot do recibo permanece intacto.
    monthly_record_id INTEGER,

    amount_received NUMERIC(12, 2) NOT NULL
        CHECK (amount_received > 0),
    payer_name VARCHAR(150) NOT NULL
        CHECK (BTRIM(payer_name) <> ''),
    payer_document VARCHAR(18),
    preposition VARCHAR(3) NOT NULL
        CHECK (preposition IN ('à', 'a', 'às', 'ao', 'aos')),
    description TEXT NOT NULL
        CHECK (BTRIM(description) <> ''),
    issuer_name VARCHAR(150) NOT NULL
        CHECK (BTRIM(issuer_name) <> ''),
    issuer_document VARCHAR(18),
    issuer_phone VARCHAR(32),
    city VARCHAR(150) NOT NULL
        CHECK (BTRIM(city) <> ''),
    payment_date DATE NOT NULL,
    payment_method VARCHAR(40) NOT NULL
        CHECK (payment_method IN (
            'Dinheiro',
            'Pix',
            'Cheque',
            'Transferência/Depósito',
            'Cartão de Crédito/Débito',
            'Boleto'
        )),
    two_copies BOOLEAN NOT NULL DEFAULT FALSE,
    recipient_email VARCHAR(320),

    CONSTRAINT fk_receipts_user
        FOREIGN KEY (user_id)
        REFERENCES public.users(id)
        ON DELETE RESTRICT,

    CONSTRAINT fk_receipts_monthly_record_user
        FOREIGN KEY (monthly_record_id, user_id)
        REFERENCES public.monthly_records(id, user_id)
        ON DELETE SET NULL (monthly_record_id),

    CONSTRAINT uk_receipts_user_number
        UNIQUE (user_id, receipt_number)
);

CREATE INDEX idx_receipts_user_issued_at
    ON public.receipts(user_id, issued_at DESC);

CREATE UNIQUE INDEX uk_receipts_monthly_record
    ON public.receipts(monthly_record_id)
    WHERE monthly_record_id IS NOT NULL;

COMMIT;
