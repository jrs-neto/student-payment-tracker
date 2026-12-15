import pool from "../config/database.js";
import reminderSettingsModel from "../models/reminderSettingsModel.js";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_ATTEMPTS = 3;
const STALE_PROCESSING_MINUTES = 15;
const DEFAULT_REMINDER_DAYS = [7, 1];

const NEXT_DAILY_RETRY_SQL = `(
  date_trunc('day', NOW() AT TIME ZONE 'America/Sao_Paulo')
  + INTERVAL '1 day 9 hours'
) AT TIME ZONE 'America/Sao_Paulo'`;

const RECIPIENT_SQL = `
  CASE
    WHEN NULLIF(BTRIM(s.guardian_email), '') ~ '^[^[:space:]@]+@[^[:space:]@]+\\.[^[:space:]@]+$'
      THEN LOWER(BTRIM(s.guardian_email))
    WHEN NULLIF(BTRIM(s.email), '') ~ '^[^[:space:]@]+@[^[:space:]@]+\\.[^[:space:]@]+$'
      THEN LOWER(BTRIM(s.email))
    ELSE NULL
  END
`;

const CONFIGURED_DAYS_SQL = `
  COALESCE(urs.reminder_days, ARRAY[7, 1]::SMALLINT[])
`;

export function getSaoPauloDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;

  return `${year}-${month}-${day}`;
}

export function resolveRecipientEmail(guardianEmail, studentEmail) {
  const guardian = typeof guardianEmail === "string" ? guardianEmail.trim() : "";
  if (EMAIL_PATTERN.test(guardian)) return guardian.toLowerCase();

  const student = typeof studentEmail === "string" ? studentEmail.trim() : "";
  if (EMAIL_PATTERN.test(student)) return student.toLowerCase();

  return null;
}

export function groupReminderRows(rows) {
  const groups = new Map();

  for (const row of rows) {
    const recipient = String(row.recipient_email || "")
      .trim()
      .toLowerCase();

    if (!EMAIL_PATTERN.test(recipient)) continue;

    const userId = row.user_id ?? row.userId;
    const ownerId = String(userId ?? "missing-user");
    const groupKey = `${ownerId}:${recipient}`;

    if (!groups.has(groupKey)) {
      groups.set(groupKey, { userId, recipient, rows: [] });
    }

    groups.get(groupKey).rows.push(row);
  }

  return groups;
}

function getDaysUntilDue(dueDate, today) {
  const due = new Date(`${String(dueDate).slice(0, 10)}T00:00:00.000Z`);
  const current = new Date(`${String(today).slice(0, 10)}T00:00:00.000Z`);

  return Math.round((due.getTime() - current.getTime()) / 86400000);
}

function formatDueDate(value) {
  const [year, month, day] = String(value).slice(0, 10).split("-").map(Number);

  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "UTC",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

function formatCompetency(year, month) {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "UTC",
    month: "long",
    year: "numeric",
  }).format(new Date(Date.UTC(Number(year), Number(month) - 1, 1)));
}

function formatAmount(value) {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(Number(value));
}

function buildReminderItems(rows, today) {
  return rows
    .map((row) => {
      const daysUntilDue = getDaysUntilDue(row.due_date, today);
      const dayLabel = daysUntilDue === 1 ? "dia" : "dias";
      const reminderLabel = daysUntilDue === 1 ? "Vencimento amanhã" : `Vencimento em ${daysUntilDue} ${dayLabel}`;

      return [
        `Aluno: ${row.student_name}`,
        `Competência: ${formatCompetency(row.reference_year, row.reference_month)}`,
        `Valor: ${formatAmount(row.amount)}`,
        `Vencimento: ${formatDueDate(row.due_date)}`,
        `Aviso: ${reminderLabel}`,
      ].join("\n");
    })
    .join("\n\n------------------------------\n\n");
}

const DEFAULT_EMAIL_INTRO = [
  "Olá!",
  "",
  "Este é um lembrete automático do Student Payment Tracker sobre mensalidades pendentes:",
].join("\n");

const DEFAULT_EMAIL_CLOSING = [
  "Caso o pagamento já tenha sido realizado, desconsidere esta mensagem.",
  "",
  "Esta é uma mensagem automática. Não é necessário responder.",
].join("\n");

export function buildReminderEmail(rows, today = getSaoPauloDate()) {
  const subject = rows.length > 1 ? "Lembretes de mensalidades" : "Lembrete de mensalidade";

  const text = [DEFAULT_EMAIL_INTRO, buildReminderItems(rows, today), DEFAULT_EMAIL_CLOSING].join("\n\n");

  return { subject, text };
}

function buildReminderEmailWithTemplate(rows, today, template) {
  const defaults = buildReminderEmail(rows, today);

  const intro = template?.email_intro?.trim() || DEFAULT_EMAIL_INTRO;
  const closing = template?.email_closing?.trim() || DEFAULT_EMAIL_CLOSING;

  return {
    subject: template?.email_subject?.trim() || defaults.subject,
    text: [intro, buildReminderItems(rows, today), closing].join("\n\n"),
  };
}

async function getPreviewRows(client, today) {
  const query = `
    SELECT
      mr.id AS monthly_record_id,
      mr.user_id,
      mr.student_name,
      mr.amount::text AS amount,
      mr.due_date::text AS due_date,
      rm.year AS reference_year,
      rm.month AS reference_month,
      ${RECIPIENT_SQL} AS recipient_email,
      configured.days_before_due
    FROM monthly_records mr
    JOIN students s
      ON s.id = mr.student_id
     AND s.user_id = mr.user_id
    JOIN reference_months rm
      ON rm.id = mr.reference_month_id
     AND rm.user_id = mr.user_id
    JOIN users u
      ON u.id = mr.user_id
    LEFT JOIN user_reminder_settings urs
      ON urs.user_id = mr.user_id
    CROSS JOIN LATERAL unnest(${CONFIGURED_DAYS_SQL})
      AS configured(days_before_due)
    WHERE mr.is_paid = FALSE
      AND u.is_demo = FALSE
      AND mr.due_date = $1::date + configured.days_before_due
      AND ${RECIPIENT_SQL} IS NOT NULL
      AND NOT EXISTS (
        SELECT 1
        FROM monthly_reminder_logs l
        WHERE l.monthly_record_id = mr.id
          AND l.days_before_due = configured.days_before_due
          AND l.due_date = mr.due_date
          AND l.status IN ('sent', 'processing', 'pending', 'failed')
      )

    UNION ALL

    SELECT
      mr.id AS monthly_record_id,
      mr.user_id,
      mr.student_name,
      mr.amount::text AS amount,
      mr.due_date::text AS due_date,
      rm.year AS reference_year,
      rm.month AS reference_month,
      ${RECIPIENT_SQL} AS recipient_email,
      l.days_before_due
    FROM monthly_reminder_logs l
    JOIN monthly_records mr
      ON mr.id = l.monthly_record_id
     AND mr.user_id = l.user_id
     AND mr.due_date = l.due_date
     AND mr.is_paid = FALSE
    JOIN students s
      ON s.id = mr.student_id
     AND s.user_id = mr.user_id
    JOIN reference_months rm
      ON rm.id = mr.reference_month_id
     AND rm.user_id = mr.user_id
    JOIN users u
      ON u.id = mr.user_id
    LEFT JOIN user_reminder_settings urs
      ON urs.user_id = mr.user_id
    WHERE l.status IN ('pending', 'failed')
      AND l.attempt_count < $2
      AND (l.next_attempt_at IS NULL OR l.next_attempt_at <= NOW())
      AND mr.due_date > $1::date
      AND l.days_before_due = ANY(${CONFIGURED_DAYS_SQL})
      AND u.is_demo = FALSE
      AND ${RECIPIENT_SQL} IS NOT NULL
    ORDER BY recipient_email, due_date, monthly_record_id;
  `;

  const result = await client.query(query, [today, MAX_ATTEMPTS]);
  return result.rows;
}

async function claimReminderRows(client, today) {
  const query = `
    WITH claimable AS (
      SELECT
        l.id,
        ${RECIPIENT_SQL} AS recipient_email,
        mr.student_name,
        mr.amount::text AS amount,
        mr.due_date::text AS due_date,
        rm.year AS reference_year,
        rm.month AS reference_month,
        l.days_before_due
      FROM monthly_reminder_logs l
      JOIN monthly_records mr
        ON mr.id = l.monthly_record_id
       AND mr.user_id = l.user_id
       AND mr.due_date = l.due_date
       AND mr.is_paid = FALSE
      JOIN students s
        ON s.id = mr.student_id
       AND s.user_id = mr.user_id
      JOIN reference_months rm
        ON rm.id = mr.reference_month_id
       AND rm.user_id = mr.user_id
      JOIN users u
        ON u.id = mr.user_id
      LEFT JOIN user_reminder_settings urs
        ON urs.user_id = mr.user_id
      WHERE l.status IN ('pending', 'failed')
        AND l.attempt_count < $2
        AND (l.next_attempt_at IS NULL OR l.next_attempt_at <= NOW())
        AND mr.due_date > $1::date
        AND l.days_before_due = ANY(${CONFIGURED_DAYS_SQL})
        AND u.is_demo = FALSE
        AND ${RECIPIENT_SQL} IS NOT NULL
      ORDER BY l.id
      FOR UPDATE OF l SKIP LOCKED
    ),
    claimed AS (
      UPDATE monthly_reminder_logs l
      SET
        status = 'processing',
        recipient_email = c.recipient_email,
        attempt_count = l.attempt_count + 1,
        next_attempt_at = NULL,
        processing_started_at = NOW(),
        updated_at = NOW(),
        last_error = NULL
      FROM claimable c
      WHERE l.id = c.id
      RETURNING
        l.id,
        l.user_id,
        l.monthly_record_id,
        l.days_before_due,
        l.due_date,
        l.recipient_email
    )
    SELECT
      c.id AS log_id,
      c.user_id,
      c.monthly_record_id,
      c.days_before_due,
      c.due_date::text AS due_date,
      c.recipient_email,
      q.student_name,
      q.amount,
      q.reference_year,
      q.reference_month
    FROM claimed c
    JOIN claimable q ON q.id = c.id
    ORDER BY c.recipient_email, c.due_date, c.monthly_record_id;
  `;

  const result = await client.query(query, [today, MAX_ATTEMPTS]);
  return result.rows;
}

async function markGroupSent(logIds, messageId) {
  await pool.query(
    `
      UPDATE monthly_reminder_logs
      SET
        status = 'sent',
        gmail_message_id = $2,
        sent_at = NOW(),
        processing_started_at = NULL,
        updated_at = NOW(),
        last_error = NULL
      WHERE id = ANY($1::bigint[])
        AND status = 'processing';
    `,
    [logIds, messageId || null],
  );
}

async function markGroupFailed(logIds, error) {
  const message = String(error?.message || error || "Erro desconhecido").slice(0, 2000);

  await pool.query(
    `
      UPDATE monthly_reminder_logs
      SET
        status = 'failed',
        next_attempt_at = CASE
          WHEN attempt_count < $2 THEN ${NEXT_DAILY_RETRY_SQL}
          ELSE NULL
        END,
        processing_started_at = NULL,
        updated_at = NOW(),
        last_error = $3
      WHERE id = ANY($1::bigint[])
        AND status = 'processing';
    `,
    [logIds, MAX_ATTEMPTS, message],
  );
}

async function refreshClaimedRows(logIds, today) {
  const query = `
    WITH current_rows AS MATERIALIZED (
      SELECT
        l.id,
        l.user_id,
        l.monthly_record_id,
        l.days_before_due,
        l.due_date,
        ${RECIPIENT_SQL} AS recipient_email,
        mr.student_name,
        mr.amount::text AS amount,
        rm.year AS reference_year,
        rm.month AS reference_month
      FROM monthly_reminder_logs l
      JOIN monthly_records mr
        ON mr.id = l.monthly_record_id
       AND mr.user_id = l.user_id
       AND mr.due_date = l.due_date
       AND mr.is_paid = FALSE
      JOIN students s
        ON s.id = mr.student_id
       AND s.user_id = mr.user_id
      JOIN reference_months rm
        ON rm.id = mr.reference_month_id
       AND rm.user_id = mr.user_id
      JOIN users u
        ON u.id = mr.user_id
      LEFT JOIN user_reminder_settings urs
        ON urs.user_id = mr.user_id
      WHERE l.id = ANY($1::bigint[])
        AND l.status = 'processing'
        AND mr.due_date > $2::date
        AND l.days_before_due = ANY(${CONFIGURED_DAYS_SQL})
        AND u.is_demo = FALSE
        AND ${RECIPIENT_SQL} IS NOT NULL
    ),
    cancelled AS (
      UPDATE monthly_reminder_logs l
      SET
        status = 'cancelled',
        next_attempt_at = NULL,
        processing_started_at = NULL,
        updated_at = NOW(),
        last_error = 'Mensalidade alterada, prazo removido ou contato inválido antes do envio.'
      WHERE l.id = ANY($1::bigint[])
        AND l.status = 'processing'
        AND NOT EXISTS (SELECT 1 FROM current_rows c WHERE c.id = l.id)
      RETURNING l.id
    ),
    refreshed AS (
      UPDATE monthly_reminder_logs l
      SET recipient_email = c.recipient_email, updated_at = NOW()
      FROM current_rows c
      WHERE l.id = c.id
        AND l.status = 'processing'
      RETURNING l.id
    )
    SELECT
      c.id AS log_id,
      c.user_id,
      c.monthly_record_id,
      c.days_before_due,
      c.due_date::text AS due_date,
      c.recipient_email,
      c.student_name,
      c.amount,
      c.reference_year,
      c.reference_month
    FROM current_rows c
    JOIN refreshed r ON r.id = c.id
    JOIN monthly_reminder_logs l ON l.id = c.id AND l.status = 'processing'
    ORDER BY c.recipient_email, c.due_date, c.monthly_record_id;
  `;

  const result = await pool.query(query, [logIds, today]);
  return result.rows;
}

export const monthlyReminderService = {
  async preview() {
    const today = getSaoPauloDate();
    const result = await getPreviewRows(pool, today);
    const groups = groupReminderRows(result);

    return {
      dryRun: true,
      today,
      eligibleRecords: result.length,
      recipientGroups: groups.size,
    };
  },

  async send({ sendEmail, today: requestedToday }) {
    if (typeof sendEmail !== "function") {
      throw new TypeError("A função sendEmail é obrigatória.");
    }

    const today = requestedToday || getSaoPauloDate();
    const client = await pool.connect();
    let rows = [];

    try {
      await client.query("BEGIN");

      await client.query(
        `
          UPDATE monthly_reminder_logs
          SET
            status = 'failed',
            next_attempt_at = NOW(),
            processing_started_at = NULL,
            updated_at = NOW(),
            last_error = COALESCE(last_error, 'Execução anterior interrompida.')
          WHERE status = 'processing'
            AND processing_started_at < NOW() - ($1::integer * INTERVAL '1 minute');
        `,
        [STALE_PROCESSING_MINUTES],
      );

      await client.query(
        `
          UPDATE monthly_reminder_logs l
          SET
            status = 'cancelled',
            next_attempt_at = NULL,
            processing_started_at = NULL,
            updated_at = NOW(),
            last_error = 'Mensalidade paga, excluída, vencimento alterado ou prazo removido.'
          WHERE l.status IN ('pending', 'failed')
            AND NOT EXISTS (
              SELECT 1
              FROM monthly_records mr
              JOIN students s
                ON s.id = mr.student_id
               AND s.user_id = mr.user_id
              JOIN users u
                ON u.id = mr.user_id
              LEFT JOIN user_reminder_settings urs
                ON urs.user_id = mr.user_id
              WHERE mr.id = l.monthly_record_id
                AND mr.user_id = l.user_id
                AND mr.is_paid = FALSE
                AND mr.due_date = l.due_date
                AND mr.due_date > $1::date
                AND l.days_before_due = ANY(${CONFIGURED_DAYS_SQL})
                AND u.is_demo = FALSE
                AND ${RECIPIENT_SQL} IS NOT NULL
            );
        `,
        [today],
      );

      await client.query(
        `
          INSERT INTO monthly_reminder_logs (
            user_id,
            monthly_record_id,
            days_before_due,
            due_date,
            recipient_email,
            status,
            attempt_count,
            next_attempt_at
          )
          SELECT
            mr.user_id,
            mr.id,
            configured.days_before_due,
            mr.due_date,
            ${RECIPIENT_SQL},
            'pending',
            0,
            NOW()
          FROM monthly_records mr
          JOIN students s
            ON s.id = mr.student_id
           AND s.user_id = mr.user_id
          JOIN users u
            ON u.id = mr.user_id
          LEFT JOIN user_reminder_settings urs
            ON urs.user_id = mr.user_id
          CROSS JOIN LATERAL unnest(${CONFIGURED_DAYS_SQL})
            AS configured(days_before_due)
          WHERE mr.is_paid = FALSE
            AND u.is_demo = FALSE
            AND mr.due_date = $1::date + configured.days_before_due
            AND ${RECIPIENT_SQL} IS NOT NULL
          ON CONFLICT (monthly_record_id, days_before_due, due_date)
          DO UPDATE SET
            recipient_email = EXCLUDED.recipient_email,
            status = 'pending',
            attempt_count = 0,
            next_attempt_at = NOW(),
            processing_started_at = NULL,
            last_error = NULL,
            updated_at = NOW()
          WHERE monthly_reminder_logs.status = 'cancelled';
        `,
        [today],
      );

      rows = await claimReminderRows(client, today);
      await client.query("COMMIT");
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Falha ao reverter transação de lembretes:", rollbackError.message);
      }

      throw error;
    } finally {
      client.release();
    }

    const currentRows =
      rows.length > 0
        ? await refreshClaimedRows(
            rows.map((row) => row.log_id),
            today,
          )
        : [];

    const groups = groupReminderRows(currentRows);
    let sentGroups = 0;
    let failedGroups = 0;

    const userEmailTemplateCache = new Map();

    for (const { userId, recipient, rows: groupRows } of groups.values()) {
      const logIds = groupRows.map((row) => row.log_id);

      try {
        if (!userEmailTemplateCache.has(userId)) {
          userEmailTemplateCache.set(userId, reminderSettingsModel.findEmailTemplateByUserId(userId));
        }

        const template = await userEmailTemplateCache.get(userId);

        const { subject, text } = buildReminderEmailWithTemplate(groupRows, today, template);

        const result = await sendEmail({ userId, recipient, subject, text });
        await markGroupSent(logIds, result?.messageId || null);
        sentGroups += 1;
      } catch (error) {
        failedGroups += 1;

        try {
          await markGroupFailed(logIds, error);
        } catch (updateError) {
          console.error("Não foi possível registrar falha de envio:", updateError.message);
        }

        console.error("Falha ao enviar um grupo de lembretes:", error.message);
      }
    }

    return {
      today,
      claimedRecords: rows.length,
      recipientGroups: groups.size,
      sentGroups,
      failedGroups,
    };
  },
};
