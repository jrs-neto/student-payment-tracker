import pool from "../config/database.js";

const DEFAULT_REMINDER_DAYS = [7, 1];

export const reminderSettingsModel = {
  async findByUserId(userId) {
    const result = await pool.query(
      `
        SELECT COALESCE(
          (
            SELECT reminder_days
            FROM public.user_reminder_settings
            WHERE user_id = $1
          ),
          ARRAY[7, 1]::SMALLINT[]
        ) AS reminder_days
      `,
      [userId],
    );

    return result.rows[0]?.reminder_days ?? DEFAULT_REMINDER_DAYS;
  },

  async upsertByUserId(userId, reminderDays) {
    const result = await pool.query(
      `
        INSERT INTO public.user_reminder_settings (
          user_id,
          reminder_days,
          updated_at
        )
        VALUES ($1, $2::SMALLINT[], CURRENT_TIMESTAMP)
        ON CONFLICT (user_id)
        DO UPDATE SET
          reminder_days = EXCLUDED.reminder_days,
          updated_at = CURRENT_TIMESTAMP
        RETURNING reminder_days
      `,
      [userId, reminderDays],
    );

    return result.rows[0]?.reminder_days ?? reminderDays;
  },
};

export default reminderSettingsModel;
