BEGIN;

CREATE TABLE public.user_profiles (
    user_id INTEGER PRIMARY KEY,
    professional_name VARCHAR(150),
    tax_document VARCHAR(18),
    phone VARCHAR(32),
    city VARCHAR(150),
    avatar_data BYTEA,
    avatar_mime_type VARCHAR(32),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_user_profiles_user
        FOREIGN KEY (user_id)
        REFERENCES public.users(id)
        ON DELETE CASCADE,
    CONSTRAINT chk_user_profiles_avatar_size
        CHECK (avatar_data IS NULL OR octet_length(avatar_data) <= 2097152),
    CONSTRAINT chk_user_profiles_avatar_type
        CHECK (
            (avatar_data IS NULL AND avatar_mime_type IS NULL)
            OR (
                avatar_data IS NOT NULL
                AND avatar_mime_type IS NOT NULL
                AND avatar_mime_type = 'image/webp'
            )
        )
);

COMMIT;
