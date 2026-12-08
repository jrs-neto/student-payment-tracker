import { reminderSettingsModel } from "../models/reminderSettingsModel.js";

const DEFAULT_REMINDER_DAYS = [7, 1];
const MIN_REMINDER_DAYS = 1;
const MAX_REMINDER_DAYS = 90;
const MAX_REMINDER_OFFSETS = 3;

function createSafeError(message, status) {
  const error = new Error(message);
  error.status = status;
  error.isSafe = true;
  return error;
}

function validateUserId(userId) {
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw createSafeError("Usuário autenticado inválido.", 401);
  }
}

function validateReminderDays(reminderDays) {
  if (!Array.isArray(reminderDays) || reminderDays.length < 1 || reminderDays.length > MAX_REMINDER_OFFSETS) {
    throw createSafeError("Configure entre 1 e 3 prazos de lembrete.", 400);
  }

  if (reminderDays.some((day) => !Number.isInteger(day) || day < MIN_REMINDER_DAYS || day > MAX_REMINDER_DAYS)) {
    throw createSafeError("Cada prazo deve ser um número inteiro entre 1 e 90 dias.", 400);
  }

  if (new Set(reminderDays).size !== reminderDays.length) {
    throw createSafeError("Não é permitido repetir dias de antecedência.", 400);
  }

  return [...reminderDays];
}

export const reminderSettingsService = {
  async getSettings(userId) {
    validateUserId(userId);

    const reminderDays = await reminderSettingsModel.findByUserId(userId);

    return { reminder_days: reminderDays };
  },

  async updateSettings(userId, body) {
    validateUserId(userId);

    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).length !== 1 ||
      !Object.hasOwn(body, "reminder_days")
    ) {
      throw createSafeError("Dados de configuração de lembretes inválidos.", 400);
    }

    const reminderDays = validateReminderDays(body.reminder_days);

    const savedDays = await reminderSettingsModel.upsertByUserId(userId, reminderDays);

    return { reminder_days: savedDays };
  },
};

export { DEFAULT_REMINDER_DAYS };
