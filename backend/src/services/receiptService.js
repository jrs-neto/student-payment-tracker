import pool from "../config/database.js";
import { receiptModel } from "../models/receiptModel.js";

const PREPOSITIONS = new Set(["à", "a", "às", "ao", "aos"]);
const PAYMENT_METHODS = new Set([
  "Dinheiro",
  "Pix",
  "Cheque",
  "Transferência/Depósito",
  "Cartão de Crédito/Débito",
  "Boleto",
]);
const RECEIPT_FIELDS = new Set([
  "monthly_record_id",
  "amount_received",
  "payer_name",
  "payer_document",
  "payer_type",
  "preposition",
  "description",
  "issuer_name",
  "issuer_institution_name",
  "issuer_document",
  "issuer_phone",
  "city",
  "payment_date",
  "payment_method",
  "two_copies",
  "recipient_email",
]);
const MAX_BIGINT = 9223372036854775807n;

function createError(message, status) {
  const error = new Error(message);
  error.status = status;
  error.isSafe = true;
  return error;
}

function validateUserId(userId) {
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw createError("Usuário autenticado inválido.", 401);
  }
}

function validateId(value, fieldName, maxValue = Number.MAX_SAFE_INTEGER) {
  if (!((typeof value === "number" && Number.isSafeInteger(value)) || (typeof value === "string" && /^[1-9]\d*$/.test(value)))) {
    throw createError(`${fieldName} inválido.`, 400);
  }

  const numeric = Number(value);
  if (!Number.isSafeInteger(numeric) || numeric <= 0 || numeric > maxValue) {
    throw createError(`${fieldName} inválido.`, 400);
  }

  return numeric;
}

function validateReceiptId(value) {
  if (!(typeof value === "number" && Number.isSafeInteger(value)) && !(typeof value === "string" && /^[1-9]\d*$/.test(value))) {
    throw createError("ID do recibo inválido.", 400);
  }

  try {
    const parsed = BigInt(value);
    if (parsed <= 0n || parsed > MAX_BIGINT) throw new Error();
  } catch {
    throw createError("ID do recibo inválido.", 400);
  }

  return String(value);
}

function isValidCivilDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;

  const isLeapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, isLeapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= daysInMonth[month - 1];
}

function normalizeOptionalText(value, fieldName, maxLength) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim().length > maxLength) {
    throw createError(`${fieldName} inválido.`, 400);
  }
  const normalized = value.trim();
  return normalized || null;
}

function normalizeRecipientEmail(value) {
  if (typeof value !== "string" || value.trim().length > 320) {
    throw createError("E-mail do destinatário inválido.", 400);
  }
  const email = value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw createError("E-mail do destinatário inválido.", 400);
  }
  return email;
}

export function validateBrazilianDocument(value, fieldName) {
  const original = normalizeOptionalText(value, fieldName, 18);
  if (original === null) return null;
  if (!/^[A-Za-z0-9.\-/\s]+$/.test(original)) throw createError(`${fieldName} inválido.`, 400);
  const document = original.toUpperCase();

  const digits = document.replace(/[.\-/\s]/g, "");
  if (digits.length === 11 && /^\d{11}$/.test(digits) && isValidCpf(digits)) return document;
  if (digits.length === 14 && /^\d{14}$/.test(digits) && isValidCnpj(digits)) return document;
  if (digits.length === 14 && /^[A-Z0-9]{12}\d{2}$/.test(digits) && isValidAlphanumericCnpj(digits)) return document;
  throw createError(`${fieldName} deve ser um CPF ou CNPJ válido.`, 400);
}

function isRepeatedDigits(value) {
  return /^([0-9])\1+$/.test(value);
}

function isValidCpf(cpf) {
  if (cpf.length !== 11 || isRepeatedDigits(cpf)) return false;
  const digit = (length) => {
    let sum = 0;
    for (let index = 0; index < length; index += 1) sum += Number(cpf[index]) * (length + 1 - index);
    const remainder = (sum * 10) % 11;
    return remainder === 10 ? 0 : remainder;
  };
  return digit(9) === Number(cpf[9]) && digit(10) === Number(cpf[10]);
}

function isValidCnpj(cnpj) {
  if (cnpj.length !== 14 || isRepeatedDigits(cnpj)) return false;
  const calculateDigit = (length) => {
    const weights = length === 12
      ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
      : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const sum = weights.reduce((total, weight, index) => total + Number(cnpj[index]) * weight, 0);
    const remainder = sum % 11;
    return remainder < 2 ? 0 : 11 - remainder;
  };
  return calculateDigit(12) === Number(cnpj[12]) && calculateDigit(13) === Number(cnpj[13]);
}

function isValidAlphanumericCnpj(cnpj) {
  const calculateDigit = (length) => {
    let sum = 0;
    for (let index = 0; index < length; index += 1) {
      const value = cnpj.charCodeAt(index) - 48;
      const weight = 2 + ((length - 1 - index) % 8);
      sum += value * weight;
    }
    const remainder = sum % 11;
    return remainder < 2 ? 0 : 11 - remainder;
  };
  return calculateDigit(12) === Number(cnpj[12]) && calculateDigit(13) === Number(cnpj[13]);
}

function normalizeAmount(value) {
  if (typeof value !== "string" && typeof value !== "number") throw createError("Valor recebido inválido.", 400);
  const amount = String(value).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(amount)) throw createError("Valor recebido inválido.", 400);
  const [integerPart] = amount.split(".");
  if (integerPart.length > 10 || Number(amount) <= 0) throw createError("Valor recebido deve ser maior que zero e estar dentro do limite permitido.", 400);
  return amount;
}

function normalizeReceipt(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw createError("Dados inválidos.", 400);
  if (Object.keys(body).some((key) => !RECEIPT_FIELDS.has(key))) {
    throw createError("Foram enviados campos não permitidos.", 400);
  }

  const requiredText = (value, fieldName, maxLength) => {
    if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) {
      throw createError(`${fieldName} obrigatório ou inválido.`, 400);
    }
    return value.trim();
  };

  let monthlyRecordId = null;
  if (body.monthly_record_id !== undefined && body.monthly_record_id !== null) {
    monthlyRecordId = validateId(body.monthly_record_id, "ID da mensalidade", 2147483647);
  }

  if (!PREPOSITIONS.has(body.preposition)) throw createError("Preposição inválida.", 400);
  if (body.payer_type !== undefined && body.payer_type !== null && !["student", "guardian", "other"].includes(body.payer_type)) {
    throw createError("Tipo de pagador inválido.", 400);
  }
  if (!PAYMENT_METHODS.has(body.payment_method)) throw createError("Forma de pagamento inválida.", 400);
  if (!isValidCivilDate(body.payment_date)) throw createError("Data do pagamento inválida.", 400);
  if (body.two_copies !== undefined && typeof body.two_copies !== "boolean") {
    throw createError("O campo two_copies deve ser booleano.", 400);
  }

  const recipientEmail = normalizeOptionalText(body.recipient_email, "E-mail do destinatário", 320);
  if (recipientEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
    throw createError("E-mail do destinatário inválido.", 400);
  }

  const phone = normalizeOptionalText(body.issuer_phone, "Telefone do emissor", 32);
  const institutionName = normalizeOptionalText(body.issuer_institution_name, "Nome da escola ou instituição", 150);
  return {
    monthly_record_id: monthlyRecordId,
    amount_received: normalizeAmount(body.amount_received),
    payer_name: requiredText(body.payer_name, "Nome do pagador", 150),
    payer_document: validateBrazilianDocument(body.payer_document, "Documento do pagador"),
    payer_type: body.payer_type === undefined ? null : body.payer_type,
    preposition: body.preposition,
    description: requiredText(body.description, "Descrição", 10000),
    issuer_name: requiredText(body.issuer_name, "Nome do emissor", 150),
    issuer_institution_name: institutionName,
    issuer_document: validateBrazilianDocument(body.issuer_document, "Documento do emissor"),
    issuer_phone: phone,
    city: requiredText(body.city, "Cidade", 150),
    payment_date: body.payment_date,
    payment_method: body.payment_method,
    two_copies: body.two_copies ?? false,
    recipient_email: recipientEmail,
  };
}

export const receiptService = {
  async createReceipt(body, userId) {
    validateUserId(userId);
    const receipt = normalizeReceipt(body);
    const client = await pool.connect();
    let transactionStarted = false;

    try {
      await client.query("BEGIN");
      transactionStarted = true;

      if (receipt.monthly_record_id !== null) {
        const monthlyRecord = await receiptModel.lockPaidMonthlyRecord(client, receipt.monthly_record_id, userId);
        if (!monthlyRecord) throw createError("Mensalidade não encontrada.", 404);
        if (monthlyRecord.is_paid !== true) throw createError("Só é possível emitir recibo para mensalidade paga.", 409);

        const existingReceipt = await receiptModel.findByMonthlyRecord(client, receipt.monthly_record_id, userId);
        if (existingReceipt) throw createError("Já existe um recibo para esta mensalidade.", 409);
      }

      const receiptNumber = await receiptModel.nextReceiptNumber(client, userId);
      const createdReceipt = await receiptModel.create(client, receipt, userId, receiptNumber);
      await client.query("COMMIT");
      transactionStarted = false;
      return createdReceipt;
    } catch (error) {
      if (transactionStarted) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error("Erro crítico ao executar ROLLBACK da emissão de recibo:", rollbackError);
        }
      }

      if (error.code === "23505" && error.constraint === "uk_receipts_monthly_record") {
        throw createError("Já existe um recibo para esta mensalidade.", 409);
      }
      throw error;
    } finally {
      client.release();
    }
  },

  async listReceipts(userId) {
    validateUserId(userId);
    return receiptModel.listByUser(userId);
  },

  async getReceipt(receiptIdParam, userId) {
    validateUserId(userId);
    const receiptId = validateReceiptId(receiptIdParam);
    const receipt = await receiptModel.findById(receiptId, userId);
    if (!receipt) throw createError("Recibo não encontrado.", 404);
    return receipt;
  },

  async updateRecipientEmail(receiptIdParam, userId, recipientEmail) {
    validateUserId(userId);
    const receiptId = validateReceiptId(receiptIdParam);
    const normalizedEmail = normalizeRecipientEmail(recipientEmail);
    const receipt = await receiptModel.updateRecipientEmail(receiptId, userId, normalizedEmail);
    if (!receipt) throw createError("Recibo não encontrado.", 404);
    return receipt;
  },
};
