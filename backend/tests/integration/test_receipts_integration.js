import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pool from "../../src/config/database.js";
import { gmailService } from "../../src/services/gmailService.js";
import { receiptDeliveryService } from "../../src/services/receiptDeliveryService.js";
import { receiptService } from "../../src/services/receiptService.js";
import { userProfileService } from "../../src/services/userProfileService.js";

const EXPECTED_DATABASE = "student_payment_tracker_test";
const runId = randomUUID();
const createdUserIds = [];
const createdStudentIds = [];
const createdMonthIds = [];
const createdRecordIds = [];

const receiptInput = (overrides = {}) => ({
  amount_received: "125.50",
  payer_name: "Pagador de Integração",
  payer_document: "529.982.247-25",
  preposition: "à",
  description: "mensalidade escolar de aluno de integração, competência atual",
  issuer_name: "Emissor de Integração",
  issuer_document: "11.222.333/0001-81",
  issuer_phone: "+55 11 99999-0000",
  city: "São Paulo",
  payment_date: "2026-03-10",
  payment_method: "Pix",
  two_copies: false,
  recipient_email: "pagador@example.test",
  ...overrides,
});

async function assertAuthorizedDatabase() {
  const { rows } = await pool.query(`
    SELECT current_database() AS database,
           inet_server_addr()::text AS server_address,
           inet_server_port() AS server_port,
           current_setting('neon.endpoint_id', true) AS endpoint_id,
           current_setting('neon.branch_id', true) AS branch_id
  `);
  const identity = rows[0];
  const address = (identity.server_address || "").split("/")[0];
  assert.equal(identity.database, EXPECTED_DATABASE, "integração bloqueada fora do banco local autorizado");
  assert.ok(["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address), "servidor PostgreSQL precisa ser local");
  assert.equal(Number(identity.server_port), 5432, "porta PostgreSQL local inesperada");
  assert.equal(identity.endpoint_id, null, "integração proibida contra endpoint Neon");
  assert.equal(identity.branch_id, null, "integração proibida contra branch Neon");
}

async function createUser(label) {
  const email = `receipt-it.${runId}.${label}@test.local`;
  const { rows } = await pool.query(
    `INSERT INTO public.users (name, email, password_hash, is_demo)
     VALUES ($1, $2, NULL, FALSE) RETURNING id`,
    [`Receipt integration ${label}`, email],
  );
  const userId = rows[0].id;
  createdUserIds.push(userId);
  return userId;
}

async function createMonthlyRecord(userId, { paid, label }) {
  const suffix = `${runId}-${label}`;
  const [{ rows: students }, { rows: months }] = await Promise.all([
    pool.query(`INSERT INTO public.students (name, user_id) VALUES ($1, $2) RETURNING id`, [
      `Receipt student ${suffix}`,
      userId,
    ]),
    pool.query(
      `INSERT INTO public.reference_months (year, month, user_id)
       VALUES (2026, 1, $1)
       ON CONFLICT (user_id, year, month) DO NOTHING
       RETURNING id`,
      [userId],
    ),
  ]);
  const studentId = students[0].id;
  createdStudentIds.push(studentId);
  let monthId = months[0]?.id;
  if (!monthId) {
    const existingMonth = await pool.query(
      `SELECT id FROM public.reference_months WHERE user_id = $1 AND year = 2026 AND month = 1`,
      [userId],
    );
    monthId = existingMonth.rows[0].id;
  } else {
    createdMonthIds.push(monthId);
  }

  const { rows } = await pool.query(
    `INSERT INTO public.monthly_records
       (student_id, reference_month_id, student_name, amount, due_date, is_paid, user_id)
     VALUES ($1, $2, $3, 125.50, '2026-03-10', $4, $5)
     RETURNING id`,
    [studentId, monthId, `Receipt student ${suffix}`, paid, userId],
  );
  const recordId = rows[0].id;
  createdRecordIds.push(recordId);
  return recordId;
}

async function cleanup() {
  if (!createdUserIds.length) return;
  await pool.query("DELETE FROM public.receipts WHERE user_id = ANY($1::integer[])", [createdUserIds]);
  await pool.query("DELETE FROM public.receipt_number_counters WHERE user_id = ANY($1::integer[])", [createdUserIds]);
  await pool.query("DELETE FROM public.monthly_records WHERE user_id = ANY($1::integer[])", [createdUserIds]);
  await pool.query("DELETE FROM public.reference_months WHERE id = ANY($1::integer[])", [createdMonthIds]);
  await pool.query("DELETE FROM public.students WHERE id = ANY($1::integer[])", [createdStudentIds]);
  await pool.query("DELETE FROM public.users WHERE id = ANY($1::integer[])", [createdUserIds]);
}

test("receiptService usa PostgreSQL local e verifica isolamento e concorrência", async (t) => {
  try {
    await assertAuthorizedDatabase();
  } catch (error) {
    if (error.code === "3D000" || error.code === "ECONNREFUSED" || error.code === "ENOTFOUND") throw error;
    throw error;
  }

  t.after(async () => {
    await cleanup();
    await pool.end();
  });

  const schemaCheck = await pool.query(`
    SELECT to_regclass('public.receipts') AS receipts,
           to_regclass('public.receipt_number_counters') AS counters,
           to_regclass('public.uk_receipts_monthly_record') AS linked_receipt_index
  `);
  const schema = schemaCheck.rows[0];
  if (!schema.receipts || !schema.counters || !schema.linked_receipt_index) {
    t.skip("schema V9 ausente ou incompleto no banco local; não aplicar migration automaticamente");
    return;
  }

  const snapshotColumns = await pool.query(`
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND (table_name, column_name) IN (
        ('user_profiles', 'institution_name'),
        ('receipts', 'issuer_institution_name')
      )
  `);
  if (snapshotColumns.rows.length !== 2) {
    t.skip("migration V13 ausente; não aplicar migration automaticamente");
    return;
  }

  const v14Columns = await pool.query(`
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND (table_name, column_name) IN (
        ('students', 'student_document'),
        ('students', 'guardian_document'),
        ('receipts', 'payer_type')
      )
  `);

  if (v14Columns.rows.length !== 3) {
    t.skip("migration V14 ausente ou incompleta; não aplicar migration automaticamente");
    return;
  }

  const ownerId = await createUser("owner");
  const otherOwnerId = await createUser("other");
  const paidRecordId = await createMonthlyRecord(ownerId, { paid: true, label: "paid" });
  const pendingRecordId = await createMonthlyRecord(ownerId, { paid: false, label: "pending" });
  const otherOwnerRecordId = await createMonthlyRecord(otherOwnerId, { paid: true, label: "other" });

  await t.test("persiste snapshot institucional sem acompanhar alterações posteriores do perfil", async () => {
    await userProfileService.updateProfile(ownerId, { institution_name: "Colégio Horizonte" });
    const receipt = await receiptService.createReceipt(
      receiptInput({ issuer_institution_name: "Colégio Horizonte" }),
      ownerId,
    );
    await userProfileService.updateProfile(ownerId, { institution_name: "Instituto Novo" });
    const historicalReceipt = await receiptService.getReceipt(String(receipt.id), ownerId);
    assert.equal(historicalReceipt.issuer_institution_name, "Colégio Horizonte");
  });

  await t.test("emite recibo independente e mantém sequência por usuário", async () => {
    const first = await receiptService.createReceipt(receiptInput(), ownerId);
    const second = await receiptService.createReceipt(receiptInput({ amount_received: "80.00" }), ownerId);

    assert.equal(Number(second.receipt_number), Number(first.receipt_number) + 1);
    assert.equal(first.monthly_record_id, null);
  });

  await t.test("persiste payer_type para aluno, responsável, terceiro e mantém NULL quando omitido", async () => {
    const cases = [{ payer_type: "student" }, { payer_type: "guardian" }, { payer_type: "other" }, {}];

    const receipts = [];

    for (const overrides of cases) {
      const receipt = await receiptService.createReceipt(receiptInput(overrides), ownerId);
      receipts.push(receipt);
    }

    const receiptIds = receipts.map((receipt) => receipt.id);

    const { rows } = await pool.query(
      `SELECT id, payer_type
       FROM public.receipts
       WHERE id = ANY($1::integer[])
         AND user_id = $2`,
      [receiptIds, ownerId],
    );

    const persistedById = new Map(rows.map((row) => [String(row.id), row.payer_type]));

    const expectedTypes = ["student", "guardian", "other", null];

    assert.equal(rows.length, 4, "os quatro recibos devem estar persistidos");

    receipts.forEach((receipt, index) => {
      const expected = expectedTypes[index];

      assert.equal(receipt.payer_type, expected, `payer_type retornado incorreto para o caso ${index + 1}`);

      assert.equal(
        persistedById.get(String(receipt.id)),
        expected,
        `payer_type persistido incorreto para o caso ${index + 1}`,
      );
    });
  });

  await t.test("emite uma única vez para mensalidade paga e mantém snapshot após exclusão", async () => {
    const receipt = await receiptService.createReceipt(receiptInput({ monthly_record_id: paidRecordId }), ownerId);
    assert.equal(Number(receipt.monthly_record_id), paidRecordId);
    await assert.rejects(
      receiptService.createReceipt(receiptInput({ monthly_record_id: paidRecordId }), ownerId),
      (error) => error.status === 409,
    );
    await pool.query("DELETE FROM public.monthly_records WHERE id = $1", [paidRecordId]);
    const historicalReceipt = await receiptService.getReceipt(String(receipt.id), ownerId);
    assert.equal(historicalReceipt.monthly_record_id, null);
    assert.equal(historicalReceipt.payer_name, "Pagador de Integração");
  });

  await t.test("rejeita mensalidade pendente ou de outro usuário", async () => {
    await assert.rejects(
      receiptService.createReceipt(receiptInput({ monthly_record_id: pendingRecordId }), ownerId),
      (error) => error.status === 409,
    );
    await assert.rejects(
      receiptService.createReceipt(receiptInput({ monthly_record_id: otherOwnerRecordId }), ownerId),
      (error) => error.status === 404,
    );
  });

  await t.test("serializa emissões simultâneas e impede dois recibos por mensalidade", async () => {
    const [independentA, independentB] = await Promise.all([
      receiptService.createReceipt(receiptInput(), ownerId),
      receiptService.createReceipt(receiptInput(), ownerId),
    ]);
    assert.notEqual(independentA.receipt_number, independentB.receipt_number);

    const secondPaidRecordId = await createMonthlyRecord(ownerId, { paid: true, label: "concurrent" });
    const attempts = await Promise.allSettled([
      receiptService.createReceipt(receiptInput({ monthly_record_id: secondPaidRecordId }), ownerId),
      receiptService.createReceipt(receiptInput({ monthly_record_id: secondPaidRecordId }), ownerId),
    ]);
    assert.equal(attempts.filter((entry) => entry.status === "fulfilled").length, 1);
    assert.equal(attempts.filter((entry) => entry.status === "rejected" && entry.reason.status === 409).length, 1);
  });

  await t.test("consulta e listagem não revelam recibos de outro usuário", async () => {
    const ownReceipts = await receiptService.listReceipts(ownerId);
    const otherOwnerReceipt = await receiptService.createReceipt(receiptInput(), otherOwnerId);
    const otherReceipts = await receiptService.listReceipts(otherOwnerId);
    assert.ok(ownReceipts.length > 0);
    assert.equal(otherReceipts.length, 1);
    assert.equal(Number(otherOwnerReceipt.receipt_number), 1);
    await assert.rejects(
      receiptService.getReceipt(String(ownReceipts[0].id), otherOwnerId),
      (error) => error.status === 404,
    );
    await assert.rejects(
      receiptService.getReceipt(String(otherOwnerReceipt.id), ownerId),
      (error) => error.status === 404,
    );
  });

  await t.test("atualiza apenas o destinatário e impede alteração por outro usuário", async () => {
    const receipt = await receiptService.createReceipt(receiptInput(), ownerId);
    const changed = await receiptService.updateRecipientEmail(
      String(receipt.id),
      ownerId,
      "novo.destinatario@example.test",
    );
    assert.equal(changed.recipient_email, "novo.destinatario@example.test");
    for (const [key, value] of Object.entries(receipt)) {
      if (key !== "recipient_email") assert.deepEqual(changed[key], value, `campo ${key} foi alterado`);
    }
    await assert.rejects(
      receiptService.updateRecipientEmail(String(receipt.id), otherOwnerId, "intruso@example.test"),
      (error) => error.status === 404,
    );
    assert.equal(
      (await receiptService.getReceipt(String(receipt.id), ownerId)).recipient_email,
      "novo.destinatario@example.test",
    );
  });

  await t.test("gera e envia PDF do snapshot sem permitir acesso cruzado ou alterar o recibo", async () => {
    const receipt = await receiptService.createReceipt(receiptInput(), ownerId);
    const pdf = await receiptDeliveryService.getReceiptPdf(String(receipt.id), ownerId);
    assert.equal(pdf.buffer.subarray(0, 5).toString("ascii"), "%PDF-");
    assert.equal(pdf.filename, `recibo-${String(receipt.receipt_number).padStart(6, "0")}.pdf`);
    await assert.rejects(
      receiptDeliveryService.getReceiptPdf(String(receipt.id), otherOwnerId),
      (error) => error.status === 404,
    );

    const originalSend = gmailService.sendGmailMessageWithAttachment;
    const sentMessages = [];
    gmailService.sendGmailMessageWithAttachment = async (message) => {
      sentMessages.push(message);
      return { messageId: "mock-gmail-message" };
    };
    let sendResult;
    try {
      sendResult = await receiptDeliveryService.emailReceipt(String(receipt.id), ownerId, "outro@example.test");
      await assert.rejects(
        receiptDeliveryService.emailReceipt(String(receipt.id), otherOwnerId, "outro@example.test"),
        (error) => error.status === 404,
      );
    } finally {
      gmailService.sendGmailMessageWithAttachment = originalSend;
    }

    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].recipient, "outro@example.test");
    assert.equal(sentMessages[0].filename, pdf.filename);
    assert.ok(sentMessages[0].attachment.subarray(0, 5).equals(Buffer.from("%PDF-")));
    assert.equal(sendResult.messageId, "mock-gmail-message");
    assert.equal((await receiptService.getReceipt(String(receipt.id), ownerId)).recipient_email, "outro@example.test");
  });
});

test.after(async () => {
  try {
    await pool.end();
  } catch {}
});
