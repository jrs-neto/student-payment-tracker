import test from "node:test";
import assert from "node:assert/strict";
import {
  addCivilDays,
  buildReminderEmail,
  createRawMimeMessage,
  getRecipientEmail,
  getSaoPauloDate,
  groupReminderRecords,
  isValidEmail,
  normalizeEmail,
} from "../../src/services/monthlyReminderService.js";

test("normaliza e valida endereços de e-mail", () => {
  assert.equal(normalizeEmail("  CONTATO@EXAMPLE.COM "), "contato@example.com");
  assert.equal(isValidEmail("contato@example.com"), true);
  assert.equal(isValidEmail("endereço inválido"), false);
  assert.equal(isValidEmail(""), false);
});

test("prioriza o e-mail válido do responsável e usa o do aluno como alternativa", () => {
  assert.equal(
    getRecipientEmail({
      guardian_email: " RESPONSAVEL@EXAMPLE.COM ",
      email: "aluno@example.com",
    }),
    "responsavel@example.com",
  );

  assert.equal(
    getRecipientEmail({
      guardian_email: "endereço inválido",
      email: " ALUNO@EXAMPLE.COM ",
    }),
    "aluno@example.com",
  );

  assert.equal(
    getRecipientEmail({
      guardian_email: null,
      email: null,
    }),
    null,
  );
});

test("determina a data civil de São Paulo sem depender do fuso do runner", () => {
  // 02:30 UTC ainda corresponde a 23:30 do dia anterior em São Paulo.
  assert.equal(getSaoPauloDate(new Date("2026-12-03T02:30:00.000Z")), "2026-12-02");
  assert.equal(getSaoPauloDate(new Date("2026-12-03T12:00:00.000Z")), "2026-12-03");
});

test("soma dias civis corretamente, inclusive na virada de ano e ano bissexto", () => {
  assert.equal(addCivilDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addCivilDays("2028-02-28", 1), "2028-02-29");
  assert.equal(addCivilDays("2028-03-01", -1), "2028-02-29");
  assert.throws(() => addCivilDays("2026-02-30", 1), /inválida/i);
  assert.throws(() => addCivilDays("2026-12-01", 1.5), /inteiro/i);
});

test("agrupa pelo endereço e pelo usuário, sem misturar dados entre contas", () => {
  const records = [
    { user_id: 1, recipient_email: "contato@example.com", student_name: "Ana" },
    { user_id: 1, recipient_email: " CONTATO@example.com ", student_name: "Bruno" },
    { user_id: 2, recipient_email: "contato@example.com", student_name: "Carla" },
    { user_id: 1, recipient_email: "outro@example.com", student_name: "Davi" },
    { user_id: 1, recipient_email: "inválido", student_name: "Eva" },
  ];

  const groups = groupReminderRecords(records);

  assert.equal(groups.length, 3);

  const sameAccountGroup = groups.find(
    (group) => group.userId === 1 && group.recipientEmail === "contato@example.com",
  );

  assert.ok(sameAccountGroup);
  assert.deepEqual(
    sameAccountGroup.records.map((record) => record.student_name),
    ["Ana", "Bruno"],
  );

  assert.ok(
    groups.some((group) => group.userId === 2 && group.records[0].student_name === "Carla"),
  );
});

test("monta um e-mail agrupado com competência, vencimento, valor e tipo do lembrete", () => {
  const email = buildReminderEmail([
    {
      student_name: "Ana Lima",
      reference_year: 2026,
      reference_month: 12,
      due_date: "2026-12-10",
      amount: "350.00",
      reminder_type: "7_days",
    },
    {
      student_name: "Bruno Costa",
      reference_year: 2026,
      reference_month: 12,
      due_date: "2026-12-04",
      amount: "420.00",
      reminder_type: "1_day",
    },
  ]);

  assert.match(email.subject, /Student Payment Tracker/);
  assert.match(email.text, /Ana Lima/);
  assert.match(email.text, /Bruno Costa/);
  assert.match(email.text, /12\/2026/);
  assert.match(email.text, /10\/12\/2026/);
  assert.match(email.text, /04\/12\/2026/);
  assert.match(email.text, /7 dias antes do vencimento/);
  assert.match(email.text, /1 dia antes do vencimento/);
  assert.match(email.text, /R\$\s?350,00/);
  assert.match(email.text, /R\$\s?420,00/);
});

test("gera mensagem MIME compatível com a Gmail API e impede cabeçalhos injetados", () => {
  const raw = createRawMimeMessage({
    recipient: "contato@example.com",
    subject: "Lembrete de mensalidades",
    text: "Olá!\r\nHá mensalidades pendentes.",
  });

  const decoded = Buffer.from(raw, "base64url").toString("utf8");

  assert.match(decoded, /To: contato@example.com/);
  assert.match(decoded, /Subject: =\?UTF-8\?B\?/);
  assert.match(decoded, /Content-Type: text\/plain; charset=UTF-8/);
  assert.match(decoded, /Auto-Submitted: auto-generated/);
  assert.match(decoded, /Há mensalidades pendentes/);

  assert.throws(
    () => createRawMimeMessage({
      recipient: "contato@example.com\r\nBcc: vitima@example.com",
      subject: "Teste",
      text: "Conteúdo",
    }),
    /destinatário/i,
  );

  assert.throws(
    () => createRawMimeMessage({
      recipient: "contato@example.com",
      subject: "Teste\r\nBcc: vitima@example.com",
      text: "Conteúdo",
    }),
    /assunto/i,
  );
});

test("não monta e-mail sem registros ou com valores inválidos", () => {
  assert.throws(() => buildReminderEmail([]), /ao menos uma mensalidade/i);
  assert.throws(
    () => buildReminderEmail([{
      student_name: "Ana",
      reference_year: 2026,
      reference_month: 12,
      due_date: "2026-12-10",
      amount: "valor inválido",
      reminder_type: "7_days",
    }]),
    /valor inválido/i,
  );
});
