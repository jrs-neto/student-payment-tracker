const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const REMINDER_DAYS = Object.freeze([7, 1]);
export const MAX_REMINDER_ATTEMPTS = 3;

export function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function isValidEmail(value) {
  return EMAIL_PATTERN.test(normalizeEmail(value));
}

export function getRecipientEmail(student) {
  const guardianEmail = normalizeEmail(student?.guardian_email);
  if (isValidEmail(guardianEmail)) return guardianEmail;

  const studentEmail = normalizeEmail(student?.email);
  if (isValidEmail(studentEmail)) return studentEmail;

  return null;
}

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

  if (!year || !month || !day) {
    throw new Error("Não foi possível determinar a data atual de São Paulo.");
  }

  return `${year}-${month}-${day}`;
}

export function addCivilDays(dateString, days) {
  if (typeof dateString !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dateString)) {
    throw new TypeError("A data deve estar no formato YYYY-MM-DD.");
  }
  if (!Number.isInteger(days)) {
    throw new TypeError("A quantidade de dias deve ser um número inteiro.");
  }

  const [year, month, day] = dateString.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new TypeError("A data informada é inválida.");
  }

  date.setUTCDate(date.getUTCDate() + days);

  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
    String(date.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

export function groupReminderRecords(records) {
  const groups = new Map();

  for (const record of records) {
    const recipientEmail = normalizeEmail(record.recipient_email);
    if (!isValidEmail(recipientEmail)) continue;

    const userId = Number(record.user_id);
    if (!Number.isSafeInteger(userId) || userId <= 0) continue;

    // O user_id faz parte da chave para impedir agrupamento entre contas diferentes.
    const key = `${userId}:${recipientEmail}`;

    if (!groups.has(key)) {
      groups.set(key, {
        userId,
        recipientEmail,
        records: [],
      });
    }

    groups.get(key).records.push(record);
  }

  return [...groups.values()].map((group) => ({
    ...group,
    records: group.records.sort((a, b) => {
      const dateComparison = String(a.due_date).localeCompare(String(b.due_date));
      if (dateComparison !== 0) return dateComparison;
      return String(a.student_name).localeCompare(String(b.student_name), "pt-BR");
    }),
  }));
}

function formatDateBR(value) {
  const dateString = String(value).slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateString);
  if (!match) throw new TypeError("Data de vencimento inválida no lembrete.");

  return `${match[3]}/${match[2]}/${match[1]}`;
}

function formatCompetency(year, month) {
  return `${String(month).padStart(2, "0")}/${year}`;
}

function formatAmount(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) {
    throw new TypeError("Valor inválido em uma mensalidade.");
  }

  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(amount);
}

export function buildReminderEmail(records) {
  if (!Array.isArray(records) || records.length === 0) {
    throw new TypeError("É necessário informar ao menos uma mensalidade.");
  }

  const lines = [
    "Olá!",
    "",
    "Este é um lembrete automático de mensalidade do Student Payment Tracker.",
    "",
    "Confira as mensalidades pendentes:",
    "",
  ];

  for (const record of records) {
    const reminderLabel = record.reminder_type === "7_days"
      ? "7 dias antes do vencimento"
      : "1 dia antes do vencimento";

    lines.push(
      `• ${record.student_name}`,
      `  Competência: ${formatCompetency(record.reference_year, record.reference_month)}`,
      `  Vencimento: ${formatDateBR(record.due_date)}`,
      `  Valor: ${formatAmount(record.amount)}`,
      `  Lembrete: ${reminderLabel}`,
      "",
    );
  }

  lines.push(
    "Caso o pagamento já tenha sido realizado, desconsidere esta mensagem.",
    "",
    "Esta é uma mensagem automática. Por favor, não responda.",
  );

  return {
    subject: "Lembrete de mensalidades - Student Payment Tracker",
    text: lines.join("\r\n"),
  };
}

export function createRawMimeMessage({ recipient, subject, text }) {
  const normalizedRecipient = normalizeEmail(recipient);
  if (!isValidEmail(normalizedRecipient)) {
    throw new TypeError("O destinatário do e-mail é inválido.");
  }
  if (typeof subject !== "string" || !subject.trim() || /[\r\n]/.test(subject)) {
    throw new TypeError("O assunto do e-mail é inválido.");
  }
  if (typeof text !== "string" || !text.trim()) {
    throw new TypeError("O conteúdo do e-mail está vazio.");
  }

  const encodedSubject = Buffer.from(subject, "utf8").toString("base64");
  const mimeMessage = [
    `To: ${normalizedRecipient}`,
    `Subject: =?UTF-8?B?${encodedSubject}?=`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
    "Auto-Submitted: auto-generated",
    "",
    text,
  ].join("\r\n");

  return Buffer.from(mimeMessage, "utf8").toString("base64url");
}
