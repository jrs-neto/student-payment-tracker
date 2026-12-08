import test from "node:test";
import assert from "node:assert/strict";
import pool from "../../src/config/database.js";
import {
  buildReminderEmail,
  getSaoPauloDate,
  groupReminderRows,
  resolveRecipientEmail,
  monthlyReminderService,
} from "../../src/services/monthlyReminderService.js";

const TODAY = "2026-12-03";

test("1. Usa a data civil de São Paulo, inclusive perto da virada UTC", () => {
  const date = new Date("2026-12-03T02:30:00.000Z");
  assert.equal(getSaoPauloDate(date), "2026-12-02");
});

test("2. Prioriza e-mail válido do responsável", () => {
  assert.equal(resolveRecipientEmail("  RESPONSAVEL@EXAMPLE.COM ", "aluno@example.com"), "responsavel@example.com");
});

test("3. Usa o e-mail do aluno quando o responsável está vazio ou inválido", () => {
  assert.equal(resolveRecipientEmail("", " ALUNO@example.com "), "aluno@example.com");
  assert.equal(resolveRecipientEmail("endereco-invalido", "aluno@example.com"), "aluno@example.com");
});

test("4. Retorna null quando nenhum endereço é válido", () => {
  assert.equal(resolveRecipientEmail("", ""), null);
  assert.equal(resolveRecipientEmail("invalido", "tambem-invalido"), null);
});

test("5. Agrupa pelo endereço dentro do mesmo usuário, sem misturar contas", () => {
  const groups = groupReminderRows([
    { user_id: 10, recipient_email: "RESPONSAVEL@example.com", monthly_record_id: 1 },
    { user_id: 10, recipient_email: "responsavel@example.com", monthly_record_id: 2 },
    { user_id: 10, recipient_email: "outro@example.com", monthly_record_id: 3 },
    { user_id: 20, recipient_email: "responsavel@example.com", monthly_record_id: 4 },
    { user_id: 10, recipient_email: "inválido", monthly_record_id: 5 },
  ]);

  assert.equal(groups.size, 3);
  assert.equal(groups.get("10:responsavel@example.com").rows.length, 2);
  assert.equal(groups.get("10:outro@example.com").rows.length, 1);
  assert.equal(groups.get("20:responsavel@example.com").rows.length, 1);
  assert.equal(groups.get("10:responsavel@example.com").userId, 10);
  assert.equal(groups.get("20:responsavel@example.com").userId, 20);
});

test("6. Monta e-mail com diferentes prazos de vencimento", () => {
  const email = buildReminderEmail(
    [
      {
        days_before_due: 30,
        student_name: "Ana Lima",
        reference_year: 2026,
        reference_month: 12,
        amount: "350.00",
        due_date: "2027-01-02",
      },
      {
        days_before_due: 1,
        student_name: "Pedro Costa",
        reference_year: 2026,
        reference_month: 12,
        amount: "420.00",
        due_date: "2026-12-04",
      },
    ],
    TODAY,
  );

  assert.equal(email.subject, "Lembretes de mensalidades");
  assert.match(email.text, /Ana Lima/);
  assert.match(email.text, /Pedro Costa/);
  assert.match(email.text, /R\$\s?350,00/);
  assert.match(email.text, /Vencimento em 30 dias/);
  assert.match(email.text, /Vencimento amanhã/);
});

test("6a. Usa assunto singular para um único lembrete", () => {
  const email = buildReminderEmail(
    [
      {
        days_before_due: 3,
        student_name: "Ana Lima",
        reference_year: 2026,
        reference_month: 12,
        amount: "350.00",
        due_date: "2026-12-06",
      },
    ],
    TODAY,
  );

  assert.equal(email.subject, "Lembrete de mensalidade");
  assert.match(email.text, /Vencimento em 3 dias/);
});

function createReminderDb({ logs = [], records = [], settings = {}, refreshedRows } = {}) {
  const calls = [];
  let lastClaimedRows = [];

  const db = {
    logs: structuredClone(logs),
    records: structuredClone(records),
    settings: structuredClone(settings),
    calls,

    getReminderDays(userId) {
      return db.settings[userId] ?? [7, 1];
    },

    async connect() {
      return {
        async query(sql, params = []) {
          calls.push({ sql, params, transaction: true });

          if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(sql)) {
            return { rows: [] };
          }

          if (sql.includes("processing_started_at < NOW()")) {
            const staleBefore = Date.now() - 15 * 60 * 1000;

            for (const log of db.logs) {
              if (log.status === "processing" && log.processingStartedAt < staleBefore) {
                log.status = "failed";
                log.nextAttemptAt = Date.now();
                log.processingStartedAt = null;
              }
            }

            return { rows: [] };
          }

          if (sql.includes("SET\n            status = 'cancelled'")) {
            const today = params[0];

            for (const log of db.logs) {
              if (!["pending", "failed"].includes(log.status)) continue;

              const record = db.records.find((item) => item.id === log.monthlyRecordId);
              const valid =
                record &&
                record.userId === log.userId &&
                !record.isPaid &&
                record.dueDate === log.dueDate &&
                record.dueDate > today &&
                Boolean(record.recipientEmail) &&
                db.getReminderDays(log.userId).includes(log.daysBeforeDue);

              if (!valid) {
                log.status = "cancelled";
                log.nextAttemptAt = null;
              }
            }

            return { rows: [] };
          }

          if (sql.includes("INSERT INTO monthly_reminder_logs")) {
            const today = new Date(`${params[0]}T00:00:00.000Z`).getTime();

            for (const record of db.records) {
              if (record.isPaid || !record.recipientEmail) continue;

              const due = new Date(`${record.dueDate}T00:00:00.000Z`).getTime();
              const daysUntilDue = Math.round((due - today) / 86400000);

              for (const daysBeforeDue of db.getReminderDays(record.userId)) {
                if (daysUntilDue !== daysBeforeDue) continue;

                const existing = db.logs.find(
                  (log) =>
                    log.monthlyRecordId === record.id &&
                    log.daysBeforeDue === daysBeforeDue &&
                    log.dueDate === record.dueDate,
                );

                if (!existing) {
                  db.logs.push(
                    reminderLog({
                      id: Math.max(0, ...db.logs.map((log) => log.id)) + 1,
                      userId: record.userId,
                      monthlyRecordId: record.id,
                      daysBeforeDue,
                      dueDate: record.dueDate,
                    }),
                  );
                } else if (existing.status === "cancelled") {
                  existing.status = "pending";
                  existing.attemptCount = 0;
                  existing.nextAttemptAt = null;
                  existing.recipientEmail = record.recipientEmail;
                }
              }
            }

            return { rows: [] };
          }

          if (sql.includes("WITH claimable AS")) {
            const claimed = [];

            for (const log of db.logs) {
              const record = db.records.find((item) => item.id === log.monthlyRecordId);

              if (
                !record ||
                !["pending", "failed"].includes(log.status) ||
                record.userId !== log.userId ||
                record.isPaid ||
                record.dueDate !== log.dueDate ||
                record.dueDate <= params[0] ||
                !record.recipientEmail ||
                !db.getReminderDays(log.userId).includes(log.daysBeforeDue) ||
                log.attemptCount >= 3 ||
                (log.nextAttemptAt && log.nextAttemptAt > Date.now())
              ) {
                continue;
              }

              log.status = "processing";
              log.attemptCount += 1;

              claimed.push({
                ...record,
                monthly_record_id: record.id,
                log_id: log.id,
                user_id: log.userId,
                days_before_due: log.daysBeforeDue,
                due_date: log.dueDate,
                recipient_email: record.recipientEmail,
              });
            }

            lastClaimedRows = claimed;
            return { rows: claimed };
          }

          return { rows: [] };
        },

        release() {},
      };
    },

    async query(sql, params = []) {
      calls.push({ sql, params, transaction: false });

      if (sql.includes("status = 'sent'")) {
        for (const log of db.logs) {
          if (params[0].includes(log.id) && log.status === "processing") {
            log.status = "sent";
          }
        }

        return { rows: [] };
      }

      if (sql.includes("status = 'failed'")) {
        for (const log of db.logs) {
          if (params[0].includes(log.id) && log.status === "processing") {
            log.status = "failed";
            log.nextAttemptAt = log.attemptCount < params[1] ? Date.now() + 24 * 60 * 60 * 1000 : null;
          }
        }

        return { rows: [] };
      }

      if (sql.includes("ANY($1::bigint[])")) {
        const currentRows = refreshedRows === undefined ? lastClaimedRows : refreshedRows;
        const currentIds = new Set(currentRows.map((row) => row.log_id));

        for (const log of db.logs) {
          if (log.status === "processing" && !currentIds.has(log.id)) {
            log.status = "cancelled";
          }
        }

        return { rows: currentRows };
      }

      return { rows: [] };
    },
  };

  return db;
}

async function runReminderSend(db, sendEmail) {
  const originalConnect = pool.connect;
  const originalQuery = pool.query;

  pool.connect = db.connect.bind(db);
  pool.query = db.query.bind(db);

  try {
    return await monthlyReminderService.send({
      sendEmail,
      today: TODAY,
    });
  } finally {
    pool.connect = originalConnect;
    pool.query = originalQuery;
  }
}

const reminderRecord = (overrides = {}) => ({
  id: 51,
  monthly_record_id: 51,
  user_id: 10,
  userId: 10,
  student_name: "Ana Lima",
  amount: "350.00",
  due_date: "2026-12-04",
  dueDate: "2026-12-04",
  reference_year: 2026,
  reference_month: 12,
  recipient_email: "responsavel@example.com",
  recipientEmail: "responsavel@example.com",
  isPaid: false,
  ...overrides,
});

const reminderLog = (overrides = {}) => ({
  id: 91,
  userId: 10,
  monthlyRecordId: 51,
  daysBeforeDue: 1,
  dueDate: "2026-12-04",
  status: "pending",
  attemptCount: 0,
  ...overrides,
});

test("7. Não envia lembretes de mensalidade paga ou excluída", async () => {
  for (const records of [[reminderRecord({ isPaid: true })], []]) {
    const db = createReminderDb({
      logs: [reminderLog()],
      records,
    });

    let sent = 0;

    await runReminderSend(db, async () => {
      sent += 1;
    });

    assert.equal(sent, 0);
    assert.equal(db.logs[0].status, "cancelled");
  }
});

test("8. Cancela log quando a data de vencimento foi alterada", async () => {
  const db = createReminderDb({
    logs: [reminderLog()],
    records: [reminderRecord({ dueDate: "2026-12-11" })],
  });

  let sent = 0;

  await runReminderSend(db, async () => {
    sent += 1;
  });

  assert.equal(sent, 0);
  assert.equal(db.logs[0].status, "cancelled");
});

test("8a. Cria lembrete para o novo vencimento após alteração da data", async () => {
  const db = createReminderDb({
    logs: [reminderLog()],
    records: [
      reminderRecord({
        dueDate: "2026-12-10",
        due_date: "2026-12-10",
      }),
    ],
  });

  const emails = [];

  await runReminderSend(db, async (email) => {
    emails.push(email);
  });

  assert.equal(db.logs[0].status, "cancelled");
  assert.equal(db.logs.length, 2);
  assert.equal(db.logs[1].dueDate, "2026-12-10");
  assert.equal(db.logs[1].daysBeforeDue, 7);
  assert.equal(db.logs[1].status, "sent");
  assert.match(emails[0].text, /Vencimento em 7 dias/);
});

test("9. Usa o destinatário atualizado no instante do envio", async () => {
  const currentRow = {
    ...reminderRecord({ recipient_email: "novo@example.com" }),
    log_id: 91,
    days_before_due: 1,
  };

  const db = createReminderDb({
    logs: [reminderLog()],
    records: [reminderRecord()],
    refreshedRows: [currentRow],
  });

  const recipients = [];

  await runReminderSend(db, async ({ recipient }) => {
    recipients.push(recipient);
  });

  assert.deepEqual(recipients, ["novo@example.com"]);
});

test("9a. Inclui o valor atualizado se a mensalidade mudar após a reserva", async () => {
  const currentRow = {
    ...reminderRecord({ amount: "375.00" }),
    log_id: 91,
    days_before_due: 1,
  };

  const db = createReminderDb({
    logs: [reminderLog()],
    records: [reminderRecord()],
    refreshedRows: [currentRow],
  });

  let emailText = "";

  await runReminderSend(db, async ({ text }) => {
    emailText = text;
  });

  assert.match(emailText, /R\$\s?375,00/);
});

test("10. Cancela log quando não há contato válido", async () => {
  const db = createReminderDb({
    logs: [reminderLog()],
    records: [reminderRecord({ recipientEmail: null })],
  });

  let sent = 0;

  await runReminderSend(db, async () => {
    sent += 1;
  });

  assert.equal(sent, 0);
  assert.equal(db.logs[0].status, "cancelled");
});

test("11. Envia em grupos distintos para usuários diferentes com o mesmo destinatário", async () => {
  const first = {
    ...reminderRecord(),
    log_id: 91,
    days_before_due: 1,
  };

  const second = {
    ...reminderRecord({
      id: 52,
      monthly_record_id: 52,
      user_id: 20,
      userId: 20,
    }),
    log_id: 92,
    user_id: 20,
    days_before_due: 1,
  };

  const db = createReminderDb({
    logs: [
      reminderLog(),
      reminderLog({
        id: 92,
        userId: 20,
        monthlyRecordId: 52,
      }),
    ],
    records: [
      reminderRecord(),
      reminderRecord({
        id: 52,
        monthly_record_id: 52,
        user_id: 20,
        userId: 20,
      }),
    ],
    refreshedRows: [first, second],
  });

  const sentEmails = [];

  await runReminderSend(db, async ({ userId, recipient }) => {
    sentEmails.push({ userId, recipient });
  });

  assert.deepEqual(sentEmails, [
    { userId: 10, recipient: "responsavel@example.com" },
    { userId: 20, recipient: "responsavel@example.com" },
  ]);
});

test("12. Recupera processing parado há mais de quinze minutos", async () => {
  const db = createReminderDb({
    logs: [
      reminderLog({
        daysBeforeDue: 7,
        dueDate: "2026-12-10",
        status: "processing",
        attemptCount: 1,
        processingStartedAt: Date.now() - 16 * 60 * 1000,
      }),
    ],
    records: [
      reminderRecord({
        dueDate: "2026-12-10",
        due_date: "2026-12-10",
      }),
    ],
  });

  let sent = 0;

  await runReminderSend(db, async () => {
    sent += 1;
  });

  assert.equal(sent, 1);
  assert.equal(db.logs[0].status, "sent");
});

test("13. Não ultrapassa três tentativas para qualquer prazo", async () => {
  const db = createReminderDb({
    logs: [
      reminderLog({
        daysBeforeDue: 30,
        dueDate: "2027-01-02",
        attemptCount: 3,
        status: "failed",
      }),
    ],
    records: [
      reminderRecord({
        dueDate: "2027-01-02",
        due_date: "2027-01-02",
      }),
    ],
    settings: {
      10: [30],
    },
  });

  let sent = 0;

  await runReminderSend(db, async () => {
    sent += 1;
  });

  assert.equal(sent, 0);
  assert.equal(db.logs[0].attemptCount, 3);
});

test("13a. Permite novas tentativas para um prazo personalizado", async () => {
  const db = createReminderDb({
    logs: [
      reminderLog({
        daysBeforeDue: 30,
        dueDate: "2027-01-02",
      }),
    ],
    records: [
      reminderRecord({
        dueDate: "2027-01-02",
        due_date: "2027-01-02",
      }),
    ],
    settings: {
      10: [30],
    },
  });

  const originalError = console.error;
  console.error = () => {};

  try {
    await runReminderSend(db, async () => {
      throw new Error("falha simulada");
    });
  } finally {
    console.error = originalError;
  }

  assert.equal(db.logs[0].status, "failed");
  assert.equal(db.logs[0].attemptCount, 1);
  assert.ok(db.logs[0].nextAttemptAt > Date.now());

  let attempts = 0;

  await runReminderSend(db, async () => {
    attempts += 1;
  });

  assert.equal(attempts, 0);

  db.logs[0].nextAttemptAt = Date.now() - 1;

  await runReminderSend(db, async () => {
    attempts += 1;
  });

  assert.equal(attempts, 1);
  assert.equal(db.logs[0].status, "sent");
  assert.equal(db.logs[0].attemptCount, 2);
});

test("14. Não envia novamente log já marcado como enviado", async () => {
  const db = createReminderDb({
    logs: [
      reminderLog({
        status: "sent",
        attemptCount: 1,
      }),
    ],
    records: [reminderRecord()],
  });

  let sent = 0;

  await runReminderSend(db, async () => {
    sent += 1;
  });

  assert.equal(sent, 0);
  assert.equal(db.logs[0].status, "sent");
});

test("15. Revalida mensalidade após reserva antes de enviar", async () => {
  const db = createReminderDb({
    logs: [reminderLog()],
    records: [reminderRecord()],
    refreshedRows: [],
  });

  let sent = 0;

  await runReminderSend(db, async () => {
    sent += 1;
  });

  assert.equal(sent, 0);
  assert.equal(db.logs[0].status, "cancelled");
});

test("16. Usa os prazos personalizados do usuário em vez dos padrões", async () => {
  const db = createReminderDb({
    records: [
      reminderRecord({
        dueDate: "2027-01-02",
        due_date: "2027-01-02",
      }),
      reminderRecord({
        id: 52,
        monthly_record_id: 52,
        dueDate: "2026-12-10",
        due_date: "2026-12-10",
      }),
    ],
    settings: {
      10: [30],
    },
  });

  await runReminderSend(db, async () => {});

  assert.equal(db.logs.length, 1);
  assert.equal(db.logs[0].daysBeforeDue, 30);
  assert.equal(db.logs[0].dueDate, "2027-01-02");
});

test("17. Usa os prazos padrão [7, 1] quando o usuário não tem configuração", async () => {
  const db = createReminderDb({
    records: [
      reminderRecord(),
      reminderRecord({
        id: 52,
        monthly_record_id: 52,
        dueDate: "2026-12-10",
        due_date: "2026-12-10",
      }),
    ],
  });

  await runReminderSend(db, async () => {});

  assert.equal(db.logs.length, 2);
  assert.deepEqual(
    db.logs.map((log) => log.daysBeforeDue).sort((a, b) => a - b),
    [1, 7],
  );
});

test("18. Não mistura as configurações de lembrete de usuários diferentes", async () => {
  const db = createReminderDb({
    records: [
      reminderRecord({
        dueDate: "2027-01-02",
        due_date: "2027-01-02",
      }),
      reminderRecord({
        id: 52,
        monthly_record_id: 52,
        user_id: 20,
        userId: 20,
        dueDate: "2026-12-10",
        due_date: "2026-12-10",
      }),
    ],
    settings: {
      10: [30],
      20: [7],
    },
  });

  await runReminderSend(db, async () => {});

  assert.equal(db.logs.length, 2);
  assert.ok(db.logs.some((log) => log.userId === 10 && log.daysBeforeDue === 30));
  assert.ok(db.logs.some((log) => log.userId === 20 && log.daysBeforeDue === 7));
});

test("19. Cancela lembrete pendente quando o usuário remove aquele prazo", async () => {
  const db = createReminderDb({
    logs: [
      reminderLog({
        daysBeforeDue: 7,
        dueDate: "2026-12-10",
      }),
    ],
    records: [
      reminderRecord({
        dueDate: "2026-12-10",
        due_date: "2026-12-10",
      }),
    ],
    settings: {
      10: [30, 1],
    },
  });

  let sent = 0;

  await runReminderSend(db, async () => {
    sent += 1;
  });

  assert.equal(sent, 0);
  assert.equal(db.logs[0].status, "cancelled");
});

test("20. Não envia prazo removido durante a revalidação final", async () => {
  const db = createReminderDb({
    logs: [
      reminderLog({
        daysBeforeDue: 30,
        dueDate: "2027-01-02",
      }),
    ],
    records: [
      reminderRecord({
        dueDate: "2027-01-02",
        due_date: "2027-01-02",
      }),
    ],
    settings: {
      10: [30],
    },
    refreshedRows: [],
  });

  let sent = 0;

  await runReminderSend(db, async () => {
    sent += 1;
  });

  assert.equal(sent, 0);
  assert.equal(db.logs[0].status, "cancelled");
});

test.after(async () => {
  await pool.end();
});
