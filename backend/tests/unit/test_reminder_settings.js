import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { reminderSettingsModel } from "../../src/models/reminderSettingsModel.js";
import { reminderSettingsService } from "../../src/services/reminderSettingsService.js";

const originalMethods = {
  findByUserId: reminderSettingsModel.findByUserId,
  upsertByUserId: reminderSettingsModel.upsertByUserId,
  findEmailTemplateByUserId: reminderSettingsModel.findEmailTemplateByUserId,
  upsertEmailTemplateByUserId: reminderSettingsModel.upsertEmailTemplateByUserId,
};

let storedDays = [7, 1];
let storedTemplate = {};

function mockModel() {
  storedDays = [7, 1];
  storedTemplate = {
    email_subject: null,
    email_intro: null,
    email_closing: null,
  };

  reminderSettingsModel.findByUserId = async () => storedDays;

  reminderSettingsModel.upsertByUserId = async (userId, days) => {
    storedDays = days;
    return days;
  };

  reminderSettingsModel.findEmailTemplateByUserId = async () => ({
    ...storedTemplate,
  });

  reminderSettingsModel.upsertEmailTemplateByUserId = async (userId, subject, intro, closing) => {
    storedTemplate = {
      email_subject: subject,
      email_intro: intro,
      email_closing: closing,
    };

    return { ...storedTemplate };
  };
}

afterEach(() => {
  Object.assign(reminderSettingsModel, originalMethods);
});

test("retorna prazos e modelo padrão quando não há personalização", async () => {
  mockModel();

  const result = await reminderSettingsService.getSettings(10);

  assert.deepEqual(result, {
    reminder_days: [7, 1],
    email_subject: null,
    email_intro: null,
    email_closing: null,
  });
});

test("salva assunto, introdução e encerramento personalizados", async () => {
  mockModel();

  const result = await reminderSettingsService.updateSettings(10, {
    email_subject: "Lembrete de mensalidade",
    email_intro: "Olá! Gostaríamos de lembrar sobre as mensalidades pendentes.",
    email_closing: "Agradecemos a atenção!",
  });

  assert.equal(result.email_subject, "Lembrete de mensalidade");
  assert.equal(result.email_intro, "Olá! Gostaríamos de lembrar sobre as mensalidades pendentes.");
  assert.equal(result.email_closing, "Agradecemos a atenção!");
});

test("permite restaurar o modelo padrão com campos vazios", async () => {
  mockModel();

  await reminderSettingsService.updateSettings(10, {
    email_subject: "Meu assunto",
    email_intro: "Minha introdução",
    email_closing: "Meu encerramento",
  });

  const result = await reminderSettingsService.updateSettings(10, {
    email_subject: "",
    email_intro: "",
    email_closing: "",
  });

  assert.equal(result.email_subject, null);
  assert.equal(result.email_intro, null);
  assert.equal(result.email_closing, null);
});

test("aceita chaves e símbolos como texto comum, sem interpretar variáveis", async () => {
  mockModel();

  const result = await reminderSettingsService.updateSettings(10, {
    email_intro: "Olá, {{nome_profissional}}! Texto {{qualquer_coisa}}.",
  });

  assert.equal(result.email_intro, "Olá, {{nome_profissional}}! Texto {{qualquer_coisa}}.");
});

test("rejeita assunto acima do limite", async () => {
  mockModel();

  await assert.rejects(
    reminderSettingsService.updateSettings(10, {
      email_subject: "A".repeat(161),
    }),
    /160 caracteres/,
  );
});

test("rejeita introdução acima do limite", async () => {
  mockModel();

  await assert.rejects(
    reminderSettingsService.updateSettings(10, {
      email_intro: "A".repeat(2001),
    }),
    /2000 caracteres/,
  );
});

test("rejeita encerramento acima do limite", async () => {
  mockModel();

  await assert.rejects(
    reminderSettingsService.updateSettings(10, {
      email_closing: "A".repeat(1501),
    }),
    /1500 caracteres/,
  );
});

test("rejeita configurações com campos desconhecidos", async () => {
  mockModel();

  await assert.rejects(
    reminderSettingsService.updateSettings(10, {
      email_subject: "Teste",
      outro_campo: "Não permitido",
    }),
    /Configurações inválidas/,
  );
});

test("permite atualizar prazos sem apagar a personalização do e-mail", async () => {
  mockModel();

  await reminderSettingsService.updateSettings(10, {
    email_subject: "Meu assunto",
    email_intro: "Minha introdução",
    email_closing: "Meu encerramento",
  });

  await reminderSettingsService.updateSettings(10, {
    reminder_days: [5, 2],
  });

  assert.deepEqual(storedDays, [5, 2]);
  assert.equal(storedTemplate.email_subject, "Meu assunto");
  assert.equal(storedTemplate.email_intro, "Minha introdução");
  assert.equal(storedTemplate.email_closing, "Meu encerramento");
});

test("rejeita assunto com quebra de linha", async () => {
  mockModel();

  await assert.rejects(
    reminderSettingsService.updateSettings(10, {
      email_subject: "Mensalidade\nPendente",
    }),
    /assunto não pode conter quebras de linha/i,
  );
});

test("preserva os demais campos em atualizações parciais", async () => {
  mockModel();

  await reminderSettingsService.updateSettings(10, {
    email_subject: "Meu assunto",
    email_intro: "Minha introdução",
    email_closing: "Meu encerramento",
  });

  const result = await reminderSettingsService.updateSettings(10, {
    email_intro: "Nova introdução",
  });

  assert.equal(result.email_subject, "Meu assunto");
  assert.equal(result.email_intro, "Nova introdução");
  assert.equal(result.email_closing, "Meu encerramento");
});

test("mantém modelos personalizados independentes entre usuários", async () => {
  const templates = new Map();

  reminderSettingsModel.findEmailTemplateByUserId = async (userId) => ({
    ...(templates.get(userId) ?? {
      email_subject: null,
      email_intro: null,
      email_closing: null,
    }),
  });

  reminderSettingsModel.upsertEmailTemplateByUserId = async (userId, subject, intro, closing) => {
    const template = {
      email_subject: subject,
      email_intro: intro,
      email_closing: closing,
    };

    templates.set(userId, template);
    return { ...template };
  };

  await reminderSettingsService.updateSettings(10, {
    email_subject: "Mensagem da Maria",
    email_intro: "Olá, Maria!",
    email_closing: "Atenciosamente, Maria.",
  });

  await reminderSettingsService.updateSettings(20, {
    email_subject: "Mensagem do João",
    email_intro: "Olá, João!",
    email_closing: "Atenciosamente, João.",
  });

  const maria = await reminderSettingsModel.findEmailTemplateByUserId(10);
  const joao = await reminderSettingsModel.findEmailTemplateByUserId(20);

  assert.equal(maria.email_subject, "Mensagem da Maria");
  assert.equal(maria.email_intro, "Olá, Maria!");
  assert.equal(joao.email_subject, "Mensagem do João");
  assert.equal(joao.email_intro, "Olá, João!");
  assert.notDeepEqual(maria, joao);
});
