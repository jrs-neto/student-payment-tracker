
BEGIN;

-- Uma conta Gmail autorizada por usuário da aplicação.
CREATE TABLE public.user_gmail_connections (
    user_id INTEGER PRIMARY KEY,
    gmail_email VARCHAR(320) NOT NULL,
    refresh_token_encrypted TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_user_gmail_connections_user
        FOREIGN KEY (user_id)
        REFERENCES public.users(id)
        ON DELETE CASCADE
);

-- Estados OAuth pendentes.
-- O valor original do state nunca é armazenado no banco.
CREATE TABLE public.user_gmail_oauth_states (
    state_hash CHAR(64) PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_user_gmail_oauth_states_user
        FOREIGN KEY (user_id)
        REFERENCES public.users(id)
        ON DELETE CASCADE
);

CREATE INDEX idx_user_gmail_oauth_states_expires_at
    ON public.user_gmail_oauth_states(expires_at);

COMMIT;
