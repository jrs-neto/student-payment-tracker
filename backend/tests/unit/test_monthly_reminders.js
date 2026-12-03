import test from "node:test";
import assert from "node:assert/strict";
import pool from "../../src/config/database.js";
import {
  buildReminderEmail,
  getSaoPauloDate,
  groupReminderRows,
  resolveRecipientEmail,
} from "../../src/services/monthlyReminderService.js";

test("1. Usa a data civil de São Paulo, inclusive perto da virada UTC", () => {
  const date = new Date("2026-12-03T02:30:00.000Z");
  assert.equal(getSaoPauloDate(date), "2026-12-02");
});

test("2. Prioriza e-mail válido do responsável", () => {
  assert.equal(
    resolveRecipientEmail("  RESPONSAVEL@EXAMPLE.COM ", "aluno@example.com"),
    "responsavel@example.com",
  );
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
});
test("6. Monta e-mail com os dados e o tipo correto de lembrete", () => {
  const email = buildReminderEmail([
    {
      reminder_type: "7_days",
      student_name: "Ana Lima",
      reference_year: 2026,
      reference_month: 12,
      amount: "350.00",
      due_date: "2026-12-10",
    },
    {
      reminder_type: "1_day",
      student_name: "Pedro Costa",
      reference_year: 2026,
      reference_month: 12,
      amount: "420.00",
      due_date: "2026-12-04",
    },
  ], "2026-12-03");

  assert.equal(email.subject, "Lembretes de mensalidades");
  assert.match(email.text, /Ana Lima/);
  assert.match(email.text, /Pedro Costa/);
  assert.match(email.text, /R\$\s?350,00/);
  assert.match(email.text, /Vencimento em 7 dias/);
  assert.match(email.text, /Vencimento amanhã/);
});

test.after(async () => {
  await pool.end();
});
