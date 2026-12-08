import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pool from "../../src/config/database.js";
import { monthlyReminderService } from "../../src/services/monthlyReminderService.js";

const EXPECTED_DATABASE = "student_payment_tracker_test";
const runId = randomUUID();
const todayDate = new Date();
todayDate.setUTCDate(todayDate.getUTCDate() + 40);
const TODAY = todayDate.toISOString().slice(0, 10);

const dueIn = (days) => {
  const date = new Date(`${TODAY}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

const created = {
  userIds: [],
  studentIds: [],
  monthIds: [],
  recordIds: [],
  logIds: [],
};

let ownerSequence = 0;
let studentSequence = 0;

async function assertAuthorizedDatabase(client = pool) {
  const { rows } = await client.query(`
    SELECT current_database() AS database,
           inet_server_addr()::text AS server_address,
           inet_server_port() AS server_port
  `);

  const identity = rows[0];
  const address = (identity.server_address || "").split("/")[0];

  assert.equal(identity.database, EXPECTED_DATABASE, "integração bloqueada fora do banco autorizado");

  assert.ok(["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address), "servidor PostgreSQL precisa ser local");

  assert.equal(Number(identity.server_port), 5432, "porta PostgreSQL local inesperada");
}

async function createOwner({ demo = false } = {}) {
  ownerSequence += 1;

  const email = `reminder-it.${runId}.${ownerSequence}@test.local`;

  const { rows } = await pool.query(
    `INSERT INTO public.users (name, email, password_hash, is_demo)
     VALUES ($1, $2, NULL, $3) RETURNING id`,
    [`Reminder integration ${ownerSequence}`, email, demo],
  );

  const id = rows[0].id;
  created.userIds.push(id);

  return id;
}

async function createRecord(
  userId,
  {
    dueDate = dueIn(1),
    paid = false,
    guardianEmail = null,
    studentEmail = `student.${runId}.${studentSequence + 1}@example.test`,
    amount = "125.00",
    name,
  } = {},
) {
  studentSequence += 1;

  const { rows: months } = await pool
    .query(
      `INSERT INTO public.reference_months (year, month, user_id)
       VALUES ($1, $2, $3) RETURNING id`,
      [Number(TODAY.slice(0, 4)), Number(TODAY.slice(5, 7)), userId],
    )
    .catch(async (error) => {
      if (error.code !== "23505") throw error;

      return pool.query(
        `SELECT id
         FROM public.reference_months
         WHERE year=$1 AND month=$2 AND user_id=$3`,
        [Number(TODAY.slice(0, 4)), Number(TODAY.slice(5, 7)), userId],
      );
    });

  const monthId = months[0].id;

  if (!created.monthIds.includes(monthId)) {
    created.monthIds.push(monthId);
  }

  const { rows: students } = await pool.query(
    `INSERT INTO public.students
       (name, guardian_name, guardian_email, email, user_id)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [name || `Reminder student ${studentSequence}`, "Guardian", guardianEmail, studentEmail, userId],
  );

  const studentId = students[0].id;
  created.studentIds.push(studentId);

  const { rows: records } = await pool.query(
    `INSERT INTO public.monthly_records
       (student_id, reference_month_id, student_name, amount, due_date, is_paid, user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [studentId, monthId, name || `Reminder student ${studentSequence}`, amount, dueDate, paid, userId],
  );

  const id = records[0].id;
  created.recordIds.push(id);

  return id;
}

async function insertLog(
  userId,
  recordId,
  {
    daysBeforeDue = 1,
    dueDate = dueIn(daysBeforeDue),
    recipient = "old@example.test",
    status = "pending",
    attempts = 0,
    processingStartedAt = null,
    nextAttemptAt = null,
  } = {},
) {
  const { rows } = await pool.query(
    `INSERT INTO public.monthly_reminder_logs
       (user_id, monthly_record_id, days_before_due, due_date, recipient_email, status,
        attempt_count, processing_started_at, next_attempt_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [userId, recordId, daysBeforeDue, dueDate, recipient, status, attempts, processingStartedAt, nextAttemptAt],
  );

  created.logIds.push(rows[0].id);

  return rows[0].id;
}

async function setReminderDays(userId, reminderDays) {
  await pool.query(
    `
      INSERT INTO public.user_reminder_settings (user_id, reminder_days)
      VALUES ($1, $2::SMALLINT[])
      ON CONFLICT (user_id)
      DO UPDATE SET
        reminder_days = EXCLUDED.reminder_days,
        updated_at = CURRENT_TIMESTAMP
    `,
    [userId, reminderDays],
  );
}

async function logsFor(ids = null) {
  const query = ids?.length
    ? {
        text: `
          SELECT id, user_id, monthly_record_id, days_before_due, due_date::text,
                 recipient_email, status, attempt_count, next_attempt_at, last_error
          FROM public.monthly_reminder_logs
          WHERE id = ANY($1::bigint[])
          ORDER BY id
        `,
        values: [ids],
      }
    : {
        text: `
          SELECT id, user_id, monthly_record_id, days_before_due, due_date::text,
                 recipient_email, status, attempt_count, next_attempt_at, last_error
          FROM public.monthly_reminder_logs
          WHERE monthly_record_id = ANY($1::bigint[])
          ORDER BY id
        `,
        values: [created.recordIds],
      };

  if (!ids?.length && !created.recordIds.length) return [];

  const { rows } = await pool.query(query.text, query.values);
  return rows;
}

async function send(sendEmail = async () => ({ messageId: "integration-stub" })) {
  return monthlyReminderService.send({
    sendEmail,
    today: TODAY,
  });
}

async function cleanup() {
  if (created.userIds.length) {
    await pool.query(
      `DELETE FROM public.monthly_reminder_logs
       WHERE user_id = ANY($1::int[])`,
      [created.userIds],
    );
  }

  if (created.recordIds.length) {
    await pool.query(
      `DELETE FROM public.monthly_records
       WHERE id = ANY($1::int[])`,
      [created.recordIds],
    );
  }

  if (created.studentIds.length) {
    await pool.query(
      `DELETE FROM public.students
       WHERE id = ANY($1::int[])`,
      [created.studentIds],
    );
  }

  if (created.monthIds.length) {
    await pool.query(
      `DELETE FROM public.reference_months
       WHERE id = ANY($1::int[])`,
      [created.monthIds],
    );
  }

  if (created.userIds.length) {
    await pool.query(
      `DELETE FROM public.users
       WHERE id = ANY($1::int[])`,
      [created.userIds],
    );
  }

  const residue = await pool.query(
    `
    SELECT
      (SELECT count(*) FROM public.monthly_reminder_logs WHERE user_id = ANY($1::int[])) AS logs,
      (SELECT count(*) FROM public.monthly_records WHERE id = ANY($2::int[])) AS records,
      (SELECT count(*) FROM public.students WHERE id = ANY($3::int[])) AS students,
      (SELECT count(*) FROM public.reference_months WHERE id = ANY($4::int[])) AS months,
      (SELECT count(*) FROM public.users WHERE id = ANY($1::int[])) AS users
    `,
    [created.userIds, created.recordIds, created.studentIds, created.monthIds],
  );

  assert.deepEqual(Object.values(residue.rows[0]).map(Number), [0, 0, 0, 0, 0], "limpeza dos dados temporários");
}

test("monthlyReminderService usa PostgreSQL real, isola dados e limpa os fixtures", async (t) => {
  let authorized = false;

  try {
    await assertAuthorizedDatabase();
    authorized = true;
    const ownerA = await createOwner();
    const ownerB = await createOwner();
    const demoOwner = await createOwner({ demo: true });

    await t.test("V12 contém configurações individuais e histórico por prazo", async () => {
      const { rows: columns } = await pool.query(`
    SELECT column_name, data_type, is_nullable, column_default
    FROM information_schema.columns
    WHERE table_schema='public' AND table_name='monthly_reminder_logs'
    ORDER BY ordinal_position
  `);

      assert.ok(columns.some((column) => column.column_name === "days_before_due"));
      assert.ok(!columns.some((column) => column.column_name === "reminder_type"));

      assert.equal(columns.find((column) => column.column_name === "days_before_due").data_type, "smallint");

      const { rows: settingsColumns } = await pool.query(`
    SELECT column_name, data_type, is_nullable
    FROM information_schema.columns
    WHERE table_schema='public' AND table_name='user_reminder_settings'
  `);

      assert.ok(settingsColumns.some((column) => column.column_name === "user_id"));
      assert.ok(settingsColumns.some((column) => column.column_name === "reminder_days"));

      const { rows: constraints } = await pool.query(`
    SELECT conname, contype, pg_get_constraintdef(oid) AS definition
    FROM pg_constraint
    WHERE conrelid IN (
      'public.monthly_reminder_logs'::regclass,
      'public.user_reminder_settings'::regclass
    )
    ORDER BY conname
  `);

      const definitions = Object.fromEntries(constraints.map((row) => [row.conname, row.definition]));

      assert.match(
        definitions.fk_monthly_reminder_logs_user,
        /FOREIGN KEY \(user_id\) REFERENCES users\(id\) ON DELETE RESTRICT/i,
      );

      assert.match(
        definitions.fk_user_reminder_settings_user,
        /FOREIGN KEY \(user_id\) REFERENCES users\(id\) ON DELETE CASCADE/i,
      );

      assert.match(
        definitions.uk_monthly_reminder_record_days_due,
        /UNIQUE \(monthly_record_id, days_before_due, due_date\)/i,
      );

      assert.ok(definitions.ck_user_reminder_settings_days);
      assert.ok(definitions.ck_monthly_reminder_logs_days);

      assert.match(definitions.monthly_reminder_logs_status_check, /pending.*processing.*sent.*failed.*cancelled/s);

      assert.match(definitions.monthly_reminder_logs_attempt_count_check, /0.*3/s);

      const { rows: indexes } = await pool.query(`
    SELECT indexname, indexdef
    FROM pg_indexes
    WHERE schemaname='public'
      AND tablename IN ('monthly_reminder_logs','monthly_records')
    ORDER BY indexname
  `);

      const indexDefs = Object.fromEntries(indexes.map((row) => [row.indexname, row.indexdef]));

      assert.match(indexDefs.idx_monthly_records_pending_due_date, /WHERE \(is_paid = false\)/i);

      assert.ok(indexDefs.uk_monthly_reminder_record_days_due);
      assert.ok(indexDefs.idx_monthly_reminder_logs_status_retry);
      assert.ok(indexDefs.idx_monthly_reminder_logs_user);
      assert.ok(indexDefs.idx_monthly_reminder_logs_record);

      console.log(
        `V12 verificada: ${columns.length} colunas de histórico, ${settingsColumns.length} colunas de configuração, ${constraints.length} constraints, ${indexes.length} índices.`,
      );
    });

    await t.test("cria 7 e 1 dia, resolve contato, exclui pagos/demo/inválidos e agrupa por usuário", async () => {
      const guardianRecord = await createRecord(ownerA, {
        dueDate: dueIn(7),
        guardianEmail: "Guardian@Example.Test",
      });

      const fallbackRecord = await createRecord(ownerA, {
        dueDate: dueIn(1),
        guardianEmail: "inválido",
        studentEmail: "fallback@example.test",
      });

      const paidRecord = await createRecord(ownerA, {
        dueDate: dueIn(1),
        paid: true,
      });

      const noContactRecord = await createRecord(ownerA, {
        dueDate: dueIn(1),
        guardianEmail: "bad",
        studentEmail: "also-bad",
      });

      const demoRecord = await createRecord(demoOwner, {
        dueDate: dueIn(1),
        studentEmail: "demo@example.test",
      });

      const sameRecipientOtherUser = await createRecord(ownerB, {
        dueDate: dueIn(1),
        studentEmail: "fallback@example.test",
      });

      const calls = [];

      await send(async (message) => {
        calls.push(message);
        return { messageId: "stubbed" };
      });

      const { rows } = await pool.query(
        `
        SELECT monthly_record_id, days_before_due, recipient_email, status
        FROM public.monthly_reminder_logs
        WHERE user_id = ANY($1::int[])
        ORDER BY monthly_record_id
        `,
        [[ownerA, ownerB, demoOwner]],
      );

      assert.equal(rows.length, 3);

      assert.deepEqual(
        new Set(rows.map((row) => row.monthly_record_id)),
        new Set([guardianRecord, fallbackRecord, sameRecipientOtherUser]),
      );

      assert.equal(rows.find((row) => row.monthly_record_id === guardianRecord).days_before_due, 7);

      assert.equal(
        rows.find((row) => row.monthly_record_id === guardianRecord).recipient_email,
        "guardian@example.test",
      );

      assert.equal(
        rows.find((row) => row.monthly_record_id === fallbackRecord).recipient_email,
        "fallback@example.test",
      );

      assert.ok(!rows.some((row) => [paidRecord, noContactRecord, demoRecord].includes(row.monthly_record_id)));

      assert.equal(calls.length, 3, "mesmo destinatário em usuários distintos permanece em grupos separados");

      assert.equal(calls.filter((call) => call.recipient === "fallback@example.test").length, 2);
    });

    await t.test("idempotência e UNIQUE impedem duplicidade; enviados não são reenviados", async () => {
      let sent = 0;

      await send(async () => {
        sent += 1;
      });

      assert.equal(sent, 0);

      const existing = (
        await pool.query(`SELECT * FROM public.monthly_reminder_logs WHERE user_id=$1 LIMIT 1`, [ownerA])
      ).rows[0];

      await assert.rejects(
        pool.query(
          `
    INSERT INTO public.monthly_reminder_logs
      (user_id, monthly_record_id, days_before_due, due_date, recipient_email, status)
    VALUES ($1,$2,$3,$4,$5,'pending')
    `,
          [
            existing.user_id,
            existing.monthly_record_id,
            existing.days_before_due,
            existing.due_date,
            existing.recipient_email,
          ],
        ),
        { code: "23505" },
      );
    });

    await t.test("FK do histórico ON DELETE RESTRICT protege usuário com histórico", async () => {
      const isolatedUser = await createOwner();

      const { rows } = await pool.query(
        `
        INSERT INTO public.monthly_reminder_logs
          (user_id, monthly_record_id, days_before_due, due_date, recipient_email, status)
        VALUES ($1, $2, 1, $3, 'fk-test@example.test', 'pending')
        RETURNING id
        `,
        [isolatedUser, 2147483647, dueIn(1)],
      );

      created.logIds.push(rows[0].id);

      await assert.rejects(pool.query(`DELETE FROM public.users WHERE id=$1`, [isolatedUser]), { code: "23001" });

      // Confirma que o usuário continua protegido pela FK.
      assert.equal((await pool.query(`SELECT 1 FROM public.users WHERE id=$1`, [isolatedUser])).rowCount, 1);

      // Marca o registro de teste como cancelado para não interferir
      // nos testes seguintes.
      await pool.query(
        `UPDATE public.monthly_reminder_logs
     SET status = 'cancelled'
     WHERE id = $1`,
        [rows[0].id],
      );
    });

    await t.test("atualiza destinatário e valor atuais antes de enviar", async () => {
      const userId = await createOwner();

      const recordId = await createRecord(userId, {
        dueDate: dueIn(1),
        studentEmail: "before@example.test",
        amount: "100.00",
      });

      const logId = await insertLog(userId, recordId, {
        recipient: "before@example.test",
      });

      await pool.query(`UPDATE public.students SET email='after@example.test' WHERE id=$1`, [
        created.studentIds.at(-1),
      ]);

      await pool.query(`UPDATE public.monthly_records SET amount=275.50 WHERE id=$1`, [recordId]);

      const calls = [];

      await send(async (message) => {
        calls.push(message);
        return {};
      });

      assert.equal(calls.length, 1);
      assert.equal(calls[0].recipient, "after@example.test");
      assert.match(calls[0].text, /R\$\s?275,50/);
      assert.equal((await logsFor([logId]))[0].recipient_email, "after@example.test");
    });

    await t.test("cancela mensalidade paga ou removida sem enviar", async () => {
      const userId = await createOwner();

      const paidId = await createRecord(userId, { dueDate: dueIn(1) });
      const deletedId = await createRecord(userId, { dueDate: dueIn(1) });

      const paidLog = await insertLog(userId, paidId);
      const deletedLog = await insertLog(userId, deletedId);

      await pool.query(`UPDATE public.monthly_records SET is_paid=TRUE WHERE id=$1`, [paidId]);

      await pool.query(`DELETE FROM public.monthly_records WHERE id=$1`, [deletedId]);

      let calls = 0;

      await send(async () => {
        calls += 1;
      });

      assert.equal(calls, 0);

      assert.deepEqual(
        (await logsFor([paidLog, deletedLog])).map((row) => row.status),
        ["cancelled", "cancelled"],
      );
    });

    await t.test("cancela vencimento antigo e cria log para o novo vencimento", async () => {
      const userId = await createOwner();
      const recordId = await createRecord(userId, { dueDate: dueIn(1) });
      const oldLog = await insertLog(userId, recordId);

      await pool.query(`UPDATE public.monthly_records SET due_date=$2 WHERE id=$1`, [recordId, dueIn(7)]);

      let calls = 0;

      await send(async () => {
        calls += 1;
        return {};
      });

      const { rows } = await pool.query(
        `
        SELECT days_before_due, due_date::text, status
        FROM public.monthly_reminder_logs
        WHERE monthly_record_id=$1
        ORDER BY id
        `,
        [recordId],
      );

      assert.equal(calls, 1);

      assert.equal(rows.find((row) => row.status === "cancelled").days_before_due, 1);

      assert.ok(rows.some((row) => row.days_before_due === 7 && row.due_date === dueIn(7) && row.status === "sent"));

      assert.equal((await logsFor([oldLog]))[0].status, "cancelled");
    });

    await t.test("recupera processing abandonado e limita retries por prazo", async () => {
      const userId = await createOwner();

      const staleRecord = await createRecord(userId, { dueDate: dueIn(7) });

      const staleLog = await insertLog(userId, staleRecord, {
        daysBeforeDue: 7,
        dueDate: dueIn(7),
        status: "processing",
        attempts: 1,
        processingStartedAt: new Date(Date.now() - 16 * 60_000),
      });

      const retry7Record = await createRecord(userId, {
        dueDate: dueIn(7),
      });

      const retry7Log = await insertLog(userId, retry7Record, {
        daysBeforeDue: 7,
        dueDate: dueIn(7),
      });

      const retry1Record = await createRecord(userId, {
        dueDate: dueIn(1),
      });

      const retry1Log = await insertLog(userId, retry1Record, {
        daysBeforeDue: 1,
        dueDate: dueIn(1),
      });

      let attempts = 0;
      const originalError = console.error;
      console.error = () => {};

      try {
        await send(async () => {
          attempts += 1;
          throw new Error("falha simulada");
        });
      } finally {
        console.error = originalError;
      }

      assert.equal(attempts, 3);

      let results = await logsFor([staleLog, retry7Log, retry1Log]);

      assert.ok(results.every((row) => row.status === "failed"));
      assert.equal(results.find((row) => row.id === staleLog).attempt_count, 2);

      for (const logId of [staleLog, retry7Log, retry1Log]) {
        assert.ok(
          results.find((row) => row.id === logId).next_attempt_at,
          `Log ${logId} deve ter próxima tentativa agendada`,
        );
      }

      let resent = 0;

      await send(async () => {
        resent += 1;
      });

      assert.equal(resent, 0, "Todos os prazos devem aguardar next_attempt_at");

      await pool.query(
        `
    UPDATE public.monthly_reminder_logs
    SET next_attempt_at = NOW() - INTERVAL '1 second'
    WHERE id = ANY($1::INTEGER[])
    `,
        [[staleLog, retry7Log, retry1Log]],
      );

      const retryError = console.error;
      console.error = () => {};

      try {
        await send(async () => {
          throw new Error("segunda tentativa");
        });
      } finally {
        console.error = retryError;
      }

      results = await logsFor([staleLog, retry7Log, retry1Log]);

      assert.equal(results.find((row) => row.id === staleLog).attempt_count, 3);
      assert.equal(results.find((row) => row.id === retry7Log).attempt_count, 2);
      assert.equal(results.find((row) => row.id === retry1Log).attempt_count, 2);

      await pool.query(
        `
    UPDATE public.monthly_reminder_logs
    SET attempt_count = 3, status = 'failed', next_attempt_at = NULL
    WHERE id = $1
    `,
        [retry7Log],
      );

      let finalAttempts = 0;

      await send(async () => {
        finalAttempts += 1;
        throw new Error("não deve ocorrer");
      });

      assert.equal(finalAttempts, 0, "Um log com três tentativas não pode ser reenviado");
      assert.equal((await logsFor([retry7Log]))[0].attempt_count, 3);
    });

    await t.test("usa os prazos padrão [7, 1] quando o usuário não configura", async () => {
      const userId = await createOwner();

      const record7 = await createRecord(userId, { dueDate: dueIn(7) });
      const record1 = await createRecord(userId, { dueDate: dueIn(1) });

      await send(async () => ({ messageId: "default-reminder" }));

      const rows = await logsFor();

      assert.ok(
        rows.some((row) => row.user_id === userId && row.monthly_record_id === record7 && row.days_before_due === 7),
      );

      assert.ok(
        rows.some((row) => row.user_id === userId && row.monthly_record_id === record1 && row.days_before_due === 1),
      );
    });

    await t.test("mantém prazos personalizados isolados por usuário", async () => {
      const userA = await createOwner();
      const userB = await createOwner();

      await setReminderDays(userA, [30, 15]);
      await setReminderDays(userB, [5]);

      const recordA30 = await createRecord(userA, { dueDate: dueIn(30) });
      const recordA15 = await createRecord(userA, { dueDate: dueIn(15) });
      const recordB5 = await createRecord(userB, { dueDate: dueIn(5) });

      const recordA5 = await createRecord(userA, { dueDate: dueIn(5) });
      const recordB30 = await createRecord(userB, { dueDate: dueIn(30) });

      await send(async () => ({ messageId: "custom-reminder" }));

      const rows = await logsFor();

      assert.ok(
        rows.some((row) => row.user_id === userA && row.monthly_record_id === recordA30 && row.days_before_due === 30),
      );

      assert.ok(
        rows.some((row) => row.user_id === userA && row.monthly_record_id === recordA15 && row.days_before_due === 15),
      );

      assert.ok(
        rows.some((row) => row.user_id === userB && row.monthly_record_id === recordB5 && row.days_before_due === 5),
      );

      assert.ok(!rows.some((row) => row.monthly_record_id === recordA5 || row.monthly_record_id === recordB30));
    });

    await t.test("cancela lembretes pendentes quando o prazo é removido", async () => {
      const userId = await createOwner();

      await setReminderDays(userId, [30, 15]);

      const record30 = await createRecord(userId, { dueDate: dueIn(30) });
      const record15 = await createRecord(userId, { dueDate: dueIn(15) });

      const log30 = await insertLog(userId, record30, {
        daysBeforeDue: 30,
        dueDate: dueIn(30),
      });

      const log15 = await insertLog(userId, record15, {
        daysBeforeDue: 15,
        dueDate: dueIn(15),
      });

      await setReminderDays(userId, [15]);

      let calls = 0;

      await send(async () => {
        calls += 1;
        return { messageId: "remaining-reminder" };
      });

      const rows = await logsFor([log30, log15]);

      assert.equal(rows.find((row) => row.id === log30).status, "cancelled");

      assert.equal(rows.find((row) => row.id === log15).status, "sent");

      assert.equal(calls, 1);
    });

    await t.test("envio stubado registra falha sem e-mail real", async () => {
      const userId = await createOwner();
      const recordId = await createRecord(userId, { dueDate: dueIn(1) });
      const logId = await insertLog(userId, recordId);

      const sentMessages = [];
      const originalError = console.error;
      console.error = () => {};

      try {
        const result = await send(async (message) => {
          sentMessages.push(message);
          throw new Error("SMTP stub failure");
        });

        assert.equal(result.failedGroups, 1);
      } finally {
        console.error = originalError;
      }

      assert.equal(sentMessages.length, 1);
      assert.equal((await logsFor([logId]))[0].status, "failed");
    });

    await t.test("duas transações independentes respeitam FOR UPDATE SKIP LOCKED", async () => {
      const userId = await createOwner();
      const recordId = await createRecord(userId, { dueDate: dueIn(1) });
      const logId = await insertLog(userId, recordId);

      const first = await pool.connect();
      const second = await pool.connect();

      try {
        await first.query("BEGIN");
        await second.query("BEGIN");

        const locked = await first.query(
          `SELECT id
           FROM public.monthly_reminder_logs
           WHERE id=$1
           FOR UPDATE`,
          [logId],
        );

        assert.equal(locked.rowCount, 1);

        const skipped = await second.query(
          `SELECT id
           FROM public.monthly_reminder_logs
           WHERE id=$1
           FOR UPDATE SKIP LOCKED`,
          [logId],
        );

        assert.equal(skipped.rowCount, 0);

        await first.query("COMMIT");

        const available = await second.query(
          `SELECT id
           FROM public.monthly_reminder_logs
           WHERE id=$1
           FOR UPDATE SKIP LOCKED`,
          [logId],
        );

        assert.equal(available.rowCount, 1);

        await second.query("COMMIT");
      } finally {
        await first.query("ROLLBACK").catch(() => {});
        await second.query("ROLLBACK").catch(() => {});
        first.release();
        second.release();
      }
    });

    await t.test("duas execuções simultâneas do serviço não enviam o mesmo lembrete", async () => {
      const userId = await createOwner();
      const recordId = await createRecord(userId, { dueDate: dueIn(1) });

      const callsA = [];
      const callsB = [];

      let releaseFirstSend;
      let rejectFirstSend;

      const firstSendStarted = new Promise((resolve, reject) => {
        releaseFirstSend = resolve;
        rejectFirstSend = reject;
      });

      let releaseFirstSendCompletion;

      const firstSendGate = new Promise((resolve) => {
        releaseFirstSendCompletion = resolve;
      });

      const sendA = send(async (message) => {
        callsA.push(message);
        releaseFirstSend();
        await firstSendGate;
        return { messageId: "concurrent-a" };
      }).catch((error) => {
        rejectFirstSend(error);
        throw error;
      });

      await firstSendStarted;

      try {
        const resultB = await send(async (message) => {
          callsB.push(message);
          return { messageId: "concurrent-b" };
        });

        assert.equal(resultB.claimedRecords, 0);
        assert.equal(callsB.length, 0);
      } finally {
        releaseFirstSendCompletion();
        await sendA;
      }

      const { rows } = await pool.query(
        `
        SELECT status, attempt_count, gmail_message_id
        FROM public.monthly_reminder_logs
        WHERE monthly_record_id = $1
        `,
        [recordId],
      );

      assert.equal(rows.length, 1);
      assert.equal(rows[0].status, "sent");
      assert.equal(rows[0].attempt_count, 1);
      assert.equal(rows[0].gmail_message_id, "concurrent-a");
    });
  } finally {
    try {
      if (authorized) {
        await cleanup();
      }
    } finally {
      await pool.end();
    }
  }
});
