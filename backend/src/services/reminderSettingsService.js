import { reminderSettingsModel } from "../models/reminderSettingsModel.js";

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

function validateReminderDays(days) {
  if (
    !Array.isArray(days) ||
    days.length < 1 ||
    days.length > 3 ||
    days.some((day) => !Number.isInteger(day) || day < 1 || day > 90) ||
    new Set(days).size !== days.length
  ) {
    throw createSafeError("Informe de um a três prazos diferentes, entre 1 e 90 dias.", 400);
  }

  return [...days];
}

function validateTemplateField(value, fieldName, maxLength) {
  if (typeof value !== "string") {
    throw createSafeError(`${fieldName} deve ser um texto.`, 400);
  }

  const normalized = value.trim();

  if (normalized.length > maxLength) {
    throw createSafeError(`${fieldName} deve ter no máximo ${maxLength} caracteres.`, 400);
  }

  if (fieldName === "Assunto" && /[\r\n]/.test(normalized)) {
    throw createSafeError("O assunto não pode conter quebras de linha.", 400);
  }

  return normalized || null;
}

export const reminderSettingsService = {
  async getSettings(userId) {
    validateUserId(userId);

    const [reminderDays, emailTemplate] = await Promise.all([
      reminderSettingsModel.findByUserId(userId),
      reminderSettingsModel.findEmailTemplateByUserId(userId),
    ]);

    return {
      reminder_days: reminderDays,
      email_subject: emailTemplate.email_subject,
      email_intro: emailTemplate.email_intro,
      email_closing: emailTemplate.email_closing,
    };
  },

  async updateSettings(userId, settings) {
    validateUserId(userId);

    if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
      throw createSafeError("Configurações inválidas.", 400);
    }

    const allowedKeys = new Set(["reminder_days", "email_subject", "email_intro", "email_closing"]);

    const keys = Object.keys(settings);

    if (keys.length === 0 || keys.some((key) => !allowedKeys.has(key))) {
      throw createSafeError("Configurações inválidas.", 400);
    }

    const result = {};

    if (Object.hasOwn(settings, "reminder_days")) {
      const reminderDays = validateReminderDays(settings.reminder_days);

      result.reminder_days = await reminderSettingsModel.upsertByUserId(userId, reminderDays);
    }

    const templateFields = ["email_subject", "email_intro", "email_closing"];

    if (templateFields.some((field) => Object.hasOwn(settings, field))) {
      const currentTemplate = await reminderSettingsModel.findEmailTemplateByUserId(userId);

      const emailSubject = Object.hasOwn(settings, "email_subject")
        ? validateTemplateField(settings.email_subject, "Assunto", 160)
        : currentTemplate.email_subject;

      const emailIntro = Object.hasOwn(settings, "email_intro")
        ? validateTemplateField(settings.email_intro, "Introdução", 2000)
        : currentTemplate.email_intro;

      const emailClosing = Object.hasOwn(settings, "email_closing")
        ? validateTemplateField(settings.email_closing, "Encerramento", 1500)
        : currentTemplate.email_closing;

      const savedTemplate = await reminderSettingsModel.upsertEmailTemplateByUserId(
        userId,
        emailSubject,
        emailIntro,
        emailClosing,
      );

      result.email_subject = savedTemplate.email_subject;
      result.email_intro = savedTemplate.email_intro;
      result.email_closing = savedTemplate.email_closing;
    }

    return result;
  },
};
