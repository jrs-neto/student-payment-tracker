import pool from "../config/database.js";

export const gmailConnectionModel = {
  async findByUserId(userId, client = pool) {
    const result = await client.query(
      `
        SELECT
          user_id,
          gmail_email,
          created_at,
          updated_at
        FROM public.user_gmail_connections
        WHERE user_id = $1
        LIMIT 1;
      `,
      [userId],
    );

    return result.rows[0] || null;
  },

  async findEncryptedRefreshTokenByUserId(userId, client = pool) {
    const result = await client.query(
      `
        SELECT refresh_token_encrypted
        FROM public.user_gmail_connections
        WHERE user_id = $1
        LIMIT 1;
      `,
      [userId],
    );

    return result.rows[0]?.refresh_token_encrypted || null;
  },

  async saveOAuthState({ stateHash, userId, expiresAt }, client = pool) {
    await client.query(
      `
        DELETE FROM public.user_gmail_oauth_states
        WHERE expires_at <= CURRENT_TIMESTAMP;
      `,
    );

    await client.query(
      `
        INSERT INTO public.user_gmail_oauth_states (
          state_hash,
          user_id,
          expires_at
        )
        VALUES ($1, $2, $3);
      `,
      [stateHash, userId, expiresAt],
    );
  },

  async consumeOAuthState(stateHash, client = pool) {
    const result = await client.query(
      `
        DELETE FROM public.user_gmail_oauth_states
        WHERE state_hash = $1
        RETURNING
          user_id,
          expires_at > CURRENT_TIMESTAMP AS is_valid;
      `,
      [stateHash],
    );

    return result.rows[0] || null;
  },

  async saveConnection(userId, gmailEmail, encryptedRefreshToken, client = pool) {
    const result = await client.query(
      `
        INSERT INTO public.user_gmail_connections (
          user_id,
          gmail_email,
          refresh_token_encrypted
        )
        VALUES ($1, $2, $3)
        ON CONFLICT (user_id) DO UPDATE SET
          gmail_email = EXCLUDED.gmail_email,
          refresh_token_encrypted = EXCLUDED.refresh_token_encrypted,
          updated_at = CURRENT_TIMESTAMP
        RETURNING
          user_id,
          gmail_email,
          created_at,
          updated_at;
      `,
      [userId, gmailEmail, encryptedRefreshToken],
    );

    return result.rows[0];
  },

  async deleteConnection(userId, client = pool) {
    const result = await client.query(
      `
        DELETE FROM public.user_gmail_connections
        WHERE user_id = $1
        RETURNING user_id;
      `,
      [userId],
    );

    return result.rowCount > 0;
  },
};
