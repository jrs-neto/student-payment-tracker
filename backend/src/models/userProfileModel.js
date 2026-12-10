import pool from "../config/database.js";

const PROFILE_FIELDS = ["professional_name", "tax_document", "phone", "city", "institution_name"];

function profileSelect() {
  return `
    user_id,
    professional_name,
    tax_document,
    phone,
    city,
    institution_name,
    avatar_data IS NOT NULL AS has_avatar,
    updated_at,
    CASE WHEN avatar_data IS NULL THEN NULL ELSE updated_at END AS avatar_updated_at
  `;
}

export const userProfileModel = {
  async findByUserId(userId, client = pool) {
    const result = await client.query(
      `SELECT ${profileSelect()} FROM public.user_profiles WHERE user_id = $1 LIMIT 1;`,
      [userId],
    );
    return result.rows[0] || null;
  },

  async updateFields(userId, patch, client = pool) {
    const values = PROFILE_FIELDS.map((field) => Object.hasOwn(patch, field) ? patch[field] : null);
    const supplied = PROFILE_FIELDS.map((field) => Object.hasOwn(patch, field));
    const result = await client.query(
      `
        INSERT INTO public.user_profiles (user_id, professional_name, tax_document, phone, city, institution_name)
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (user_id) DO UPDATE SET
          professional_name = CASE WHEN $7 THEN EXCLUDED.professional_name ELSE user_profiles.professional_name END,
          tax_document = CASE WHEN $8 THEN EXCLUDED.tax_document ELSE user_profiles.tax_document END,
          phone = CASE WHEN $9 THEN EXCLUDED.phone ELSE user_profiles.phone END,
          city = CASE WHEN $10 THEN EXCLUDED.city ELSE user_profiles.city END,
          institution_name = CASE WHEN $11 THEN EXCLUDED.institution_name ELSE user_profiles.institution_name END,
          updated_at = CURRENT_TIMESTAMP
        RETURNING ${profileSelect()};
      `,
      [userId, ...values, ...supplied],
    );
    return result.rows[0];
  },

  async saveAvatar(userId, imageBuffer, mimeType, client = pool) {
    const result = await client.query(
      `
        INSERT INTO public.user_profiles (user_id, avatar_data, avatar_mime_type)
        VALUES ($1, $2, $3)
        ON CONFLICT (user_id) DO UPDATE SET
          avatar_data = EXCLUDED.avatar_data,
          avatar_mime_type = EXCLUDED.avatar_mime_type,
          updated_at = CURRENT_TIMESTAMP
        RETURNING ${profileSelect()};
      `,
      [userId, imageBuffer, mimeType],
    );
    return result.rows[0];
  },

  async findAvatarByUserId(userId, client = pool) {
    const result = await client.query(
      `SELECT avatar_data, avatar_mime_type FROM public.user_profiles WHERE user_id = $1 AND avatar_data IS NOT NULL LIMIT 1;`,
      [userId],
    );
    return result.rows[0] || null;
  },

  async deleteAvatar(userId, client = pool) {
    const result = await client.query(
      `
        UPDATE public.user_profiles
        SET avatar_data = NULL, avatar_mime_type = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE user_id = $1 AND avatar_data IS NOT NULL
        RETURNING user_id;
      `,
      [userId],
    );
    return result.rowCount > 0;
  },
};
