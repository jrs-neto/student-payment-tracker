import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import pool from "../../src/config/database.js";
import { reminderSettingsService } from "../../src/services/reminderSettingsService.js";

const EXPECTED_DATABASE = "student_payment_tracker_test";
const runId = randomUUID();
const createdUserIds = [];

async function assertAuthorizedDatabase() {
  const { rows } = await pool.query(`
    SELECT current_database() AS database,
           inet_server_addr()::text AS server_address,
           inet_server_port() AS server_port
  `);

  const identity = rows[0];
  const address = (identity.server_address || "").split("/")[0];

  assert.equal(identity.database, EXPECTED_DATABASE, "integração bloqueada fora do banco autorizado");
  assert.ok(["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address), "servidor PostgreSQL precisa ser local");
  assert.equal(Number(identity.server_port), 5432);
}

async function createUser(label) {
  const email = `reminder-template.${runId}.${label}@test.local`;

  const { rows } = await pool.query(
    `INSERT INTO public.users (name, email, password_hash, is_demo)
     VALUES ($1, $2, NULL, FALSE)
     RETURNING id`,
    [`Reminder template ${label}`, email],
  );

  createdUserIds.push(rows[0].id);
  return rows[0].id;
}

test("modelos de lembrete persistem e permanecem isolados por usuário", async () => {
  let authorized = false;

  try {
    await assertAuthorizedDatabase();
    authorized = true;

    const userA = await createUser("A");
    const userB = await createUser("B");

    await reminderSettingsService.updateSettings(userA, {
      reminder_days: [7, 1],
      email_subject: "Lembrete da mensalidade",
      email_intro: "Olá! Esta é uma mensagem da Escola A.",
      email_closing: "Atenciosamente, equipe da Escola A.",
    });

    await reminderSettingsService.updateSettings(userB, {
      reminder_days: [5, 2],
      email_subject: "Lembrete particular",
      email_intro: "Olá! Mensagem da Escola B.",
      email_closing: "Atenciosamente, equipe da Escola B.",
    });

    await reminderSettingsService.updateSettings(userA, {
      email_intro: "Olá! Confira as mensalidades pendentes da Escola A.",
    });

    const settingsA = await reminderSettingsService.getSettings(userA);
    const settingsB = await reminderSettingsService.getSettings(userB);

    assert.deepEqual(settingsA.reminder_days, [7, 1]);
    assert.equal(settingsA.email_subject, "Lembrete da mensalidade");
    assert.equal(settingsA.email_intro, "Olá! Confira as mensalidades pendentes da Escola A.");
    assert.equal(settingsA.email_closing, "Atenciosamente, equipe da Escola A.");

    assert.deepEqual(settingsB.reminder_days, [5, 2]);
    assert.equal(settingsB.email_subject, "Lembrete particular");
    assert.equal(settingsB.email_intro, "Olá! Mensagem da Escola B.");
    assert.equal(settingsB.email_closing, "Atenciosamente, equipe da Escola B.");

    const { rows } = await pool.query(
      `SELECT user_id, email_subject, email_intro, email_closing
       FROM public.user_reminder_settings
       WHERE user_id = ANY($1::int[])
       ORDER BY user_id`,
      [createdUserIds],
    );

    assert.equal(rows.length, 2);
    assert.notEqual(rows[0].email_subject, rows[1].email_subject);
    assert.notEqual(rows[0].email_intro, rows[1].email_intro);
    assert.notEqual(rows[0].email_closing, rows[1].email_closing);
  } finally {
    try {
      if (authorized && createdUserIds.length) {
        await pool.query(`DELETE FROM public.users WHERE id = ANY($1::int[])`, [createdUserIds]);

        const residue = await pool.query(
          `SELECT count(*)
           FROM public.user_reminder_settings
           WHERE user_id = ANY($1::int[])`,
          [createdUserIds],
        );

        assert.equal(Number(residue.rows[0].count), 0);
      }
    } finally {
      await pool.end();
    }
  }
});
