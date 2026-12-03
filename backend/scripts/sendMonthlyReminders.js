import "dotenv/config";
import pool from "../src/config/database.js";
import {
  addCivilDays,
  buildReminderEmail,
  createRawMimeMessage,
  getSaoPauloDate,
  groupReminderRecords,
  MAX_REMINDER_ATTEMPTS,
} from "../src/services/monthlyReminderService.js";

const ADVISORY_LOCK_NAMESPACE = 20261203;
const ADVISORY_LOCK_KEY = 1;
const EMAIL_SQL_PATTERN = "^[^[:space:]@]+@[^[:space:]@]+\\.[^[:space:]@]+$";

const dryRun = process.env.DRY_RUN === "true" || process.env.ENABLE_MONTHLY_REMINDERS !== "true";

function getContactSql() {
  return `
    CASE
      WHEN NULLIF(BTRIM(s.guardian_email), '') ~* '${EMAIL_SQL_PATTERN}'
        THEN LOWER(BTRIM(s.guardian_email))
      WHEN NULLIF(BTRIM(s.email), '') ~* '${EMAIL_SQL_PATTERN}'
        THEN LOWER(BTRIM(s.email))
      ELSE NULL
    END
  `;
}

async function refreshGmailAccessToken() {
  const required = [
    "GMAIL_OAUTH_CLIENT_ID",
    "GMAIL_OAUTH_CLIENT_SECRET",
    "GMAIL_OAUTH_REFRESH_TOKEN",
  ];

  for (const name of required) {
    if (!process.env[name]?.trim()) {
      throw new Error(`A variável obrigatória ${name} não foi configurada.`);
    }
  }

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GMAIL_OAUTH_CLIENT_ID,
      client_secret: process.env.GMAIL_OAUTH_CLIENT_SECRET,
      refresh_token: process.env.GMAIL_OAUTH_REFRESH_TOKEN,
      grant_type: "refresh_token",
    }),
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok || !data.access_token) {
    throw new Error(
      `Falha ao renovar o token do Gmail (HTTP ${response.status}): ${data.error_description || data.error || "erro desconhecido"}`,
    );
  }

  return data.access_token;
}

async function sendGmailMessage(accessToken, recipient, email) {
  const raw = createRawMimeMessage({
    recipient,
    subject: email.subject,
    text: email.text,
  });

  const response = await fetch(
    "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ raw }),
    },
  );

  const data = await response.json().catch(() => ({}));

  if (!response.ok || !data.id) {
    throw new Error(
      `Falha no envio pela Gmail API (HTTP ${response.status}): ${data.error?.message || "resposta sem identificador da mensagem"}`,
    );
  }

  return data.id;
}

async function findNewReminderCandidates(today) {
  const sevenDaysDate = addCivilDays(today, 7);
  const oneDayDate = addCivilDays(today, 1);
  const contactSql = getContactSql();

  const result = await pool.query(
    `
      SELECT
        mr.id AS monthly_record_id,
        mr.user_id,
        mr.student_name,
        mr.amount::TEXT AS amount,
        TO_CHAR(mr.due_date, 'YYYY-MM-DD') AS due_date,
        rm.year AS reference_year,
        rm.month AS reference_month,
        ${contactSql} AS recipient_email,
        CASE
          WHEN mr.due_date = $2::DATE THEN '7_days'
          ELSE '1_day'
        END AS reminder_type
      FROM public.monthly_records mr
      INNER JOIN public.students s
        ON s.id = mr.student_id
       AND s.user_id = mr.user_id
      INNER JOIN public.reference_months rm
        ON rm.id = mr.reference_month_id
       AND rm.user_id = mr.user_id
      INNER JOIN public.users u
        ON u.id = mr.user_id
      WHERE mr.is_paid = FALSE
        AND u.is_demo = FALSE
        AND mr.due_date = ANY($1::DATE[])
        AND (${contactSql}) IS NOT NULL
        AND NOT EXISTS (
          SELECT 1
          FROM public.monthly_reminder_logs sent_log
          WHERE sent_log.monthly_record_id = mr.id
            AND sent_log.reminder_type = CASE
              WHEN mr.due_date = $2::DATE THEN '7_days'
              ELSE '1_day'
            END
            AND sent_log.due_date = mr.due_date
            AND sent_log.status = 'sent'
        )
      ORDER BY mr.user_id, recipient_email, mr.due_date, mr.student_name;
    `,
    [[sevenDaysDate, oneDayDate], sevenDaysDate],
  );

  return result.rows;
}

async function cancelInvalidUnsentReminders(today) {
  const contactSql = getContactSql();

  await pool.query(
    `
      UPDATE public.monthly_reminder_logs l
      SET
        status = 'cancelled',
        last_error = CASE
          WHEN mr.is_paid THEN 'Mensalidade marcada como paga.'
          WHEN u.is_demo THEN 'Conta de demonstração não recebe lembretes.'
          WHEN mr.due_date <> l.due_date THEN 'Data de vencimento alterada.'
          WHEN mr.due_date < $1::DATE THEN 'Data de vencimento já passou.'
          ELSE 'Nenhum endereço de e-mail válido está disponível.'
        END,
        updated_at = NOW()
      FROM public.monthly_records mr
      INNER JOIN public.students s
        ON s.id = mr.student_id
       AND s.user_id = mr.user_id
      INNER JOIN public.users u
        ON u.id = mr.user_id
      WHERE l.monthly_record_id = mr.id
        AND l.user_id = mr.user_id
        AND l.status IN ('pending', 'failed')
        AND (
          mr.is_paid = TRUE
          OR u.is_demo = TRUE
          OR mr.due_date <> l.due_date
          OR mr.due_date < $1::DATE
          OR (${contactSql}) IS NULL
        );
    `,
    [today],
  );
}

async function refreshPendingRecipients() {
  const contactSql = getContactSql();

  await pool.query(
    `
      UPDATE public.monthly_reminder_logs l
      SET
        recipient_email = (${contactSql}),
        updated_at = NOW()
      FROM public.monthly_records mr
      INNER JOIN public.students s
        ON s.id = mr.student_id
       AND s.user_id = mr.user_id
      INNER JOIN public.users u
        ON u.id = mr.user_id
      WHERE l.monthly_record_id = mr.id
        AND l.user_id = mr.user_id
        AND l.status IN ('pending', 'failed')
        AND mr.is_paid = FALSE
        AND u.is_demo = FALSE
        AND mr.due_date = l.due_date
        AND (${contactSql}) IS NOT NULL
        AND l.recipient_email <> (${contactSql});
    `,
  );
}

async function recoverStaleProcessing(today) {
  await pool.query(
    `
      UPDATE public.monthly_reminder_logs
      SET
        status = CASE WHEN due_date < $1::DATE THEN 'cancelled' ELSE 'failed' END,
        last_error = 'Execução anterior interrompida durante o processamento.',
        updated_at = NOW()
      WHERE status = 'processing'
        AND updated_at < NOW() - INTERVAL '1 hour';
    `,
    [today],
  );
}

async function registerNewCandidates(candidates) {
  for (const candidate of candidates) {
    await pool.query(
      `
        INSERT INTO public.monthly_reminder_logs AS existing (
          monthly_record_id,
          user_id,
          reminder_type,
          due_date,
          recipient_email,
          status
        )
        VALUES ($1, $2, $3, $4::DATE, $5, 'pending')
        ON CONFLICT (monthly_record_id, reminder_type, due_date)
        DO UPDATE SET
          recipient_email = CASE
            WHEN existing.status = 'cancelled'
             AND existing.sent_at IS NULL
            THEN EXCLUDED.recipient_email
            ELSE existing.recipient_email
          END,
          status = CASE
            WHEN existing.status = 'cancelled'
             AND existing.sent_at IS NULL
            THEN 'pending'
            ELSE existing.status
          END,
          attempt_count = CASE
            WHEN existing.status = 'cancelled'
             AND existing.sent_at IS NULL
            THEN 0
            ELSE existing.attempt_count
          END,
          last_error = CASE
            WHEN existing.status = 'cancelled'
             AND existing.sent_at IS NULL
            THEN NULL
            ELSE existing.last_error
          END,
          updated_at = NOW();
      `,
      [
        candidate.monthly_record_id,
        candidate.user_id,
        candidate.reminder_type,
        candidate.due_date,
        candidate.recipient_email,
      ],
    );
  }
}

async function findSendableReminders(today) {
  const contactSql = getContactSql();

  const result = await pool.query(
    `
      SELECT
        l.id AS log_id,
        l.monthly_record_id,
        l.user_id,
        l.reminder_type,
        TO_CHAR(l.due_date, 'YYYY-MM-DD') AS due_date,
        (${contactSql}) AS recipient_email,
        mr.student_name,
        mr.amount::TEXT AS amount,
        rm.year AS reference_year,
        rm.month AS reference_month
      FROM public.monthly_reminder_logs l
      INNER JOIN public.monthly_records mr
        ON mr.id = l.monthly_record_id
       AND mr.user_id = l.user_id
      INNER JOIN public.students s
        ON s.id = mr.student_id
       AND s.user_id = mr.user_id
      INNER JOIN public.reference_months rm
        ON rm.id = mr.reference_month_id
       AND rm.user_id = mr.user_id
      INNER JOIN public.users u
        ON u.id = l.user_id
      WHERE l.status IN ('pending', 'failed')
        AND l.attempt_count < $2
        AND l.due_date >= $1::DATE
        AND mr.due_date = l.due_date
        AND mr.is_paid = FALSE
        AND u.is_demo = FALSE
        AND (${contactSql}) IS NOT NULL
      ORDER BY l.user_id, recipient_email, l.due_date, mr.student_name;
    `,
    [today, MAX_REMINDER_ATTEMPTS],
  );

  return result.rows;
}

async function claimReminderLogs(records, today) {
  const logIds = records.map((record) => record.log_id);
  const contactSql = getContactSql();

  const result = await pool.query(
    `
      UPDATE public.monthly_reminder_logs l
      SET
        status = 'processing',
        attempt_count = l.attempt_count + 1,
        updated_at = NOW()
      FROM public.monthly_records mr
      INNER JOIN public.students s
        ON s.id = mr.student_id
       AND s.user_id = mr.user_id
      INNER JOIN public.users u
        ON u.id = mr.user_id
      WHERE l.id = ANY($1::BIGINT[])
        AND l.monthly_record_id = mr.id
        AND l.user_id = mr.user_id
        AND l.status IN ('pending', 'failed')
        AND l.attempt_count < $2
        AND l.due_date >= $3::DATE
        AND mr.due_date = l.due_date
        AND mr.is_paid = FALSE
        AND u.is_demo = FALSE
        AND (${contactSql}) = l.recipient_email
      RETURNING l.id;
    `,
    [logIds, MAX_REMINDER_ATTEMPTS, today],
  );

  const claimedIds = new Set(result.rows.map((row) => String(row.id)));
  return records.filter((record) => claimedIds.has(String(record.log_id)));
}

async function markLogsAsSent(records, gmailMessageId) {
  const logIds = records.map((record) => record.log_id);

  await pool.query(
    `
      UPDATE public.monthly_reminder_logs
      SET
        status = 'sent',
        gmail_message_id = $2,
        sent_at = NOW(),
        last_error = NULL,
        updated_at = NOW()
      WHERE id = ANY($1::BIGINT[])
        AND status = 'processing';
    `,
    [logIds, gmailMessageId],
  );
}

async function markLogsAsFailed(records, error) {
  const logIds = records.map((record) => record.log_id);
  const safeMessage = String(error?.message || error || "Erro desconhecido").slice(0, 1000);

  await pool.query(
    `
      UPDATE public.monthly_reminder_logs
      SET
        status = 'failed',
        last_error = $2,
        updated_at = NOW()
      WHERE id = ANY($1::BIGINT[])
        AND status = 'processing';
    `,
    [logIds, safeMessage],
  );
}

async function previewDryRun(today, candidates) {
  const existing = await findSendableReminders(today);
  const combined = new Map();

  for (const record of [...candidates, ...existing]) {
    const key = `${record.monthly_record_id}:${record.reminder_type}:${record.due_date}`;
    combined.set(key, record);
  }

  const groups = groupReminderRecords([...combined.values()]);
  const recordCount = groups.reduce((total, group) => total + group.records.length, 0);

  console.log("Execução em modo de simulação; nenhum e-mail será enviado.");
  console.log(`Grupos de destinatários: ${groups.length}`);
  console.log(`Lembretes elegíveis: ${recordCount}`);
}

async function run() {
  let lockClient;
  let lockAcquired = false;

  try {
    if (!process.env.DATABASE_URL && !process.env.DB_HOST) {
      throw new Error("Configure DATABASE_URL ou as variáveis DB_* para conectar ao PostgreSQL.");
    }

    lockClient = await pool.connect();

    const lockResult = await lockClient.query(
      "SELECT pg_try_advisory_lock($1, $2) AS acquired",
      [ADVISORY_LOCK_NAMESPACE, ADVISORY_LOCK_KEY],
    );

    lockAcquired = lockResult.rows[0]?.acquired === true;

    if (!lockAcquired) {
      console.log("Outra execução de lembretes já está em andamento. Esta execução será encerrada.");
      return;
    }

    const today = getSaoPauloDate();
    const candidates = await findNewReminderCandidates(today);

    if (dryRun) {
      await previewDryRun(today, candidates);
      return;
    }

    // A autenticação é validada antes de criar ou reivindicar registros de envio.
    const accessToken = await refreshGmailAccessToken();

    await recoverStaleProcessing(today);
    await cancelInvalidUnsentReminders(today);
    await refreshPendingRecipients();
    await registerNewCandidates(candidates);

    const sendableRecords = await findSendableReminders(today);
    const groups = groupReminderRecords(sendableRecords);

    let sentGroups = 0;
    let failedGroups = 0;
    let sentReminders = 0;

    for (const group of groups) {
      const claimedRecords = await claimReminderLogs(group.records, today);
      if (claimedRecords.length === 0) continue;

      try {
        const email = buildReminderEmail(claimedRecords);
        const gmailMessageId = await sendGmailMessage(
          accessToken,
          group.recipientEmail,
          email,
        );

        await markLogsAsSent(claimedRecords, gmailMessageId);
        sentGroups += 1;
        sentReminders += claimedRecords.length;
      } catch (error) {
        await markLogsAsFailed(claimedRecords, error);
        failedGroups += 1;
        console.error("Falha ao enviar um grupo de lembretes:", error.message);
      }
    }

    console.log("Processamento de lembretes concluído.");
    console.log(`Grupos enviados: ${sentGroups}`);
    console.log(`Lembretes enviados: ${sentReminders}`);
    console.log(`Grupos com falha: ${failedGroups}`);

    if (failedGroups > 0) {
      process.exitCode = 1;
    }
  } finally {
    if (lockClient) {
      if (lockAcquired) {
        await lockClient
          .query("SELECT pg_advisory_unlock($1, $2)", [
            ADVISORY_LOCK_NAMESPACE,
            ADVISORY_LOCK_KEY,
          ])
          .catch(() => {});
      }
      lockClient.release();
    }

    await pool.end();
  }
}

run().catch((error) => {
  console.error("Falha na execução dos lembretes:", error.message);
  process.exitCode = 1;
});
