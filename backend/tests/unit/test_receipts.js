import test from "node:test";
import assert from "node:assert/strict";
import pool from "../../src/config/database.js";
import { receiptModel } from "../../src/models/receiptModel.js";
import { receiptService } from "../../src/services/receiptService.js";
import { receiptController } from "../../src/controllers/receiptController.js";
import receiptRoutes from "../../src/routes/receiptRoutes.js";
import { authMiddleware } from "../../src/middlewares/authMiddleware.js";
import { readOnlyDemoMiddleware } from "../../src/middlewares/readOnlyDemoMiddleware.js";

const validReceipt = {
  amount_received: "125.50",
  payer_name: "Maria da Silva",
  payer_document: null,
  preposition: "à",
  description: "mensalidade escolar de João da Silva, competência março de 2026",
  issuer_name: "Escola Exemplo",
  issuer_document: null,
  issuer_phone: null,
  city: "São Paulo",
  payment_date: "2026-03-10",
  payment_method: "Pix",
  two_copies: false,
  recipient_email: null,
};

async function withServiceDoubles({ record = null, duplicate = false, failCreate = false } = {}, run) {
  const originals = {
    connect: pool.connect,
    lockPaidMonthlyRecord: receiptModel.lockPaidMonthlyRecord,
    findByMonthlyRecord: receiptModel.findByMonthlyRecord,
    nextReceiptNumber: receiptModel.nextReceiptNumber,
    create: receiptModel.create,
    listByUser: receiptModel.listByUser,
    findById: receiptModel.findById,
    updateRecipientEmail: receiptModel.updateRecipientEmail,
  };
  const queries = [];
  const client = {
    async query(sql) {
      queries.push(sql.trim().toUpperCase());
      return { rows: [] };
    },
    release() {},
  };
  pool.connect = async () => client;
  receiptModel.lockPaidMonthlyRecord = async () => record;
  receiptModel.findByMonthlyRecord = async () => duplicate ? { id: 88 } : null;
  receiptModel.nextReceiptNumber = async () => 7;
  receiptModel.create = async (_client, data, userId, receiptNumber) => {
    if (failCreate) throw new Error("falha simulada na inserção");
    return { id: "501", user_id: userId, receipt_number: receiptNumber, ...data };
  };

  try {
    await run({ queries, client });
  } finally {
    Object.assign(pool, { connect: originals.connect });
    Object.assign(receiptModel, {
      lockPaidMonthlyRecord: originals.lockPaidMonthlyRecord,
      findByMonthlyRecord: originals.findByMonthlyRecord,
      nextReceiptNumber: originals.nextReceiptNumber,
      create: originals.create,
      listByUser: originals.listByUser,
      findById: originals.findById,
      updateRecipientEmail: originals.updateRecipientEmail,
    });
  }
}

test("emite recibo independente com número transacional por usuário", async () => {
  await withServiceDoubles({}, async ({ queries }) => {
    const result = await receiptService.createReceipt(validReceipt, 42);
    assert.equal(result.user_id, 42);
    assert.equal(result.receipt_number, 7);
    assert.ok(queries.includes("BEGIN"));
    assert.ok(queries.includes("COMMIT"));
  });
});

test("persiste os tipos de pagador e preserva snapshots sem preenchimento automático", async () => {
  for (const payer_type of ["student", "guardian", "other", null, undefined]) {
    await withServiceDoubles({}, async () => {
      const result = await receiptService.createReceipt({
        ...validReceipt, payer_type, payer_name: "Nome capturado", payer_document: "529.982.247-25",
      }, 42);
      assert.equal(result.payer_type, payer_type ?? null);
      assert.equal(result.payer_name, "Nome capturado");
      assert.equal(result.payer_document, "529.982.247-25");
    });
  }
  await assert.rejects(
    receiptService.createReceipt({ ...validReceipt, payer_type: "school" }, 42),
    (error) => error.status === 400,
  );
});

test("modelo inclui payer_type no INSERT e no resultado do banco", async () => {
  let captured;
  const fakeClient = {
    async query(sql, values) {
      captured = { sql, values };
      return { rows: [{ payer_type: values[6], payer_name: values[4], payer_document: values[5] }] };
    },
  };
  const receipt = await receiptModel.create(fakeClient, {
    ...validReceipt, payer_type: "guardian", payer_name: "Snapshot", payer_document: "529.982.247-25",
  }, 42, 7);
  assert.match(captured.sql, /payer_type/);
  assert.equal(captured.values[6], "guardian");
  assert.deepEqual(receipt, { payer_type: "guardian", payer_name: "Snapshot", payer_document: "529.982.247-25" });
});

test("preserva integralmente o nome Unicode do emissor no snapshot emitido", async () => {
  await withServiceDoubles({}, async () => {
    const result = await receiptService.createReceipt({ ...validReceipt, issuer_name: "José Exemplo" }, 42);
    assert.equal(result.issuer_name, "José Exemplo");
  });
});

test("salva o nome da instituição no snapshot sem depender de alterações futuras no perfil", async () => {
  let profileInstitution = "Escola da Serra";
  await withServiceDoubles({}, async () => {
    const result = await receiptService.createReceipt({
      ...validReceipt,
      issuer_institution_name: profileInstitution,
    }, 42);
    profileInstitution = "Instituto Novo";
    assert.equal(result.issuer_institution_name, "Escola da Serra");
    assert.equal(profileInstitution, "Instituto Novo");
  });
});

test("valida nome de instituição opcional e limite de 150 caracteres no recibo", async () => {
  await withServiceDoubles({}, async () => {
    const blank = await receiptService.createReceipt({ ...validReceipt, issuer_institution_name: "  " }, 42);
    assert.equal(blank.issuer_institution_name, null);
    await assert.rejects(
      receiptService.createReceipt({ ...validReceipt, issuer_institution_name: "x".repeat(151) }, 42),
      (error) => error.status === 400,
    );
  });
});

test("modelo inclui instituição no INSERT e salva o valor recebido no snapshot", async () => {
  let captured;
  const fakeClient = {
    async query(sql, values) {
      captured = { sql, values };
      return { rows: [{ issuer_institution_name: values[10] }] };
    },
  };
  const receipt = await receiptModel.create(fakeClient, {
    ...validReceipt,
    issuer_institution_name: "Escola Central",
  }, 42, 7);
  assert.match(captured.sql, /issuer_institution_name/);
  assert.equal(captured.values[10], "Escola Central");
  assert.equal(receipt.issuer_institution_name, "Escola Central");
});

test("emite recibo vinculado somente quando a mensalidade está paga", async () => {
  await withServiceDoubles({ record: { id: 91, is_paid: true } }, async () => {
    const result = await receiptService.createReceipt({ ...validReceipt, monthly_record_id: 91 }, 42);
    assert.equal(result.monthly_record_id, 91);
  });
});

test("rejeita mensalidade pendente e desfaz a transação", async () => {
  await withServiceDoubles({ record: { id: 91, is_paid: false } }, async ({ queries }) => {
    await assert.rejects(
      receiptService.createReceipt({ ...validReceipt, monthly_record_id: 91 }, 42),
      (error) => error.status === 409,
    );
    assert.ok(queries.includes("ROLLBACK"));
    assert.ok(!queries.includes("COMMIT"));
  });
});

test("retorna não encontrado quando mensalidade pertence a outro usuário", async () => {
  await withServiceDoubles({ record: null }, async ({ queries }) => {
    await assert.rejects(
      receiptService.createReceipt({ ...validReceipt, monthly_record_id: 91 }, 42),
      (error) => error.status === 404,
    );
    assert.ok(queries.includes("ROLLBACK"));
  });
});

test("rejeita segundo recibo para a mesma mensalidade", async () => {
  await withServiceDoubles({ record: { id: 91, is_paid: true }, duplicate: true }, async ({ queries }) => {
    await assert.rejects(
      receiptService.createReceipt({ ...validReceipt, monthly_record_id: 91 }, 42),
      (error) => error.status === 409,
    );
    assert.ok(queries.includes("ROLLBACK"));
  });
});

test("valida campos obrigatórios, valor e opções antes de abrir transação", async () => {
  const invalidPayloads = [
    { ...validReceipt, amount_received: "0" },
    { ...validReceipt, amount_received: "1.999" },
    { ...validReceipt, payer_name: " " },
    { ...validReceipt, preposition: "para" },
    { ...validReceipt, payment_method: "Crédito" },
    { ...validReceipt, payment_date: "2026-02-30" },
    { ...validReceipt, unknown: "campo" },
    { ...validReceipt, user_id: 99 },
  ];

  for (const payload of invalidPayloads) {
    await assert.rejects(receiptService.createReceipt(payload, 42), (error) => error.status === 400);
  }
});

test("valida CPF/CNPJ e e-mail somente quando informados", async () => {
  for (const payload of [
    { ...validReceipt, payer_document: "111.111.111-11" },
    { ...validReceipt, issuer_document: "12.345.678/0001-00" },
    { ...validReceipt, recipient_email: "nao-e-email" },
  ]) {
    await assert.rejects(receiptService.createReceipt(payload, 42), (error) => error.status === 400);
  }

  await withServiceDoubles({}, async () => {
    const result = await receiptService.createReceipt({
      ...validReceipt,
      payer_document: "529.982.247-25",
      issuer_document: "11.222.333/0001-81",
      recipient_email: "pagador@example.test",
    }, 42);
    assert.equal(result.payer_document, "529.982.247-25");
  });
});

test("aceita CNPJ alfanumérico oficial com e sem máscara e normaliza para maiúsculas", async () => {
  for (const document of [
    "12ABC34501DE35",
    "12abc34501de35",
    "12.ABC.345/01DE-35",
    "12.abc.345/01de-35",
  ]) {
    await withServiceDoubles({}, async () => {
      const result = await receiptService.createReceipt({ ...validReceipt, issuer_document: document }, 42);
      assert.equal(result.issuer_document, document.toUpperCase());
    });
  }
});

test("rejeita Unicode que vira ASCII ao normalizar CNPJ para maiúsculas", async () => {
  await withServiceDoubles({}, async () => {
    await assert.rejects(
      receiptService.createReceipt({ ...validReceipt, issuer_document: "12.ſBC.345/01DE-48" }, 42),
      (error) => error.status === 400,
    );

    await assert.rejects(
      receiptService.createReceipt({ ...validReceipt, issuer_document: "12AБC34501DE35" }, 42),
      (error) => error.status === 400,
    );
  });
});

test("aceita datas civis nos anos 0001 e 0099 e ano bissexto válido", async () => {
  for (const payment_date of ["0001-01-01", "0099-12-31", "2024-02-29"]) {
    await withServiceDoubles({}, async () => {
      const result = await receiptService.createReceipt({ ...validReceipt, payment_date }, 42);
      assert.equal(result.payment_date, payment_date);
    });
  }
});

test("rejeita datas inexistentes e formato de data incorreto", async () => {
  for (const payment_date of [
    "2025-02-29",
    "2025-04-31",
    "2025-13-01",
    "2025-00-10",
    "2025-2-03",
  ]) {
    await assert.rejects(
      receiptService.createReceipt({ ...validReceipt, payment_date }, 42),
      (error) => error.status === 400,
    );
  }
});

test("rejeita CNPJ alfanumérico com DV incorreto", async () => {
  await assert.rejects(
    receiptService.createReceipt({ ...validReceipt, issuer_document: "12.ABC.345/01DE-36" }, 42),
    (error) => error.status === 400,
  );
});

test("rejeita caracteres inválidos e comprimentos incorretos em documentos", async () => {
  for (const document of ["12.ABC.345/01D@-35", "12.ABC.345/01DE-3", "12AБC34501DE35"]) {
    await assert.rejects(
      receiptService.createReceipt({ ...validReceipt, issuer_document: document }, 42),
      (error) => error.status === 400,
    );
  }
});

test("aceita CNPJ numérico válido e rejeita CNPJ numérico ou CPF inválido", async () => {
  await withServiceDoubles({}, async () => {
    const result = await receiptService.createReceipt({ ...validReceipt, issuer_document: "11.222.333/0001-81" }, 42);
    assert.equal(result.issuer_document, "11.222.333/0001-81");
  });

  for (const document of ["11.222.333/0001-80", "529.982.247-24"]) {
    await assert.rejects(
      receiptService.createReceipt({ ...validReceipt, payer_document: document }, 42),
      (error) => error.status === 400,
    );
  }
});

test("faz rollback se a gravação do recibo falhar", async () => {
  await withServiceDoubles({ failCreate: true }, async ({ queries }) => {
    await assert.rejects(receiptService.createReceipt(validReceipt, 42), /falha simulada/);
    assert.ok(queries.includes("ROLLBACK"));
    assert.ok(!queries.includes("COMMIT"));
  });
});

test("consulta e lista por usuário sem revelar recibos de outro proprietário", async () => {
  const originalFindById = receiptModel.findById;
  const originalListByUser = receiptModel.listByUser;
  let findArgs;
  let listArgs;
  receiptModel.findById = async (...args) => { findArgs = args; return null; };
  receiptModel.listByUser = async (...args) => { listArgs = args; return []; };
  try {
    assert.deepEqual(await receiptService.listReceipts(42), []);
    assert.equal(listArgs[0], 42);
    await assert.rejects(receiptService.getReceipt("999", 42), (error) => error.status === 404);
    assert.equal(findArgs[1], 42);
  } finally {
    receiptModel.findById = originalFindById;
    receiptModel.listByUser = originalListByUser;
  }
});

test("atualiza somente o destinatário após validar proprietário e e-mail", async () => {
  const originalUpdate = receiptModel.updateRecipientEmail;
  const originalFind = receiptModel.findById;
  const original = { id: "501", user_id: 42, recipient_email: "old@example.test", amount_received: "125.50" };
  let updateArgs;
  receiptModel.updateRecipientEmail = async (...args) => {
    updateArgs = args;
    if (args[0] === "999") return null;
    return { ...original, recipient_email: args[2] };
  };
  try {
    const updated = await receiptService.updateRecipientEmail("501", 42, "  NEW@example.test  ");
    assert.deepEqual(updateArgs, ["501", 42, "NEW@example.test"]);
    assert.equal(updated.recipient_email, "NEW@example.test");
    assert.equal(updated.amount_received, original.amount_received);
    for (const invalid of ["bad-email", `${"a".repeat(316)}@b.co`]) {
      await assert.rejects(receiptService.updateRecipientEmail("501", 42, invalid), (error) => error.status === 400);
    }
    await assert.rejects(receiptService.updateRecipientEmail("999", 42, "x@example.test"), (error) => error.status === 404);
  } finally {
    receiptModel.updateRecipientEmail = originalUpdate;
    receiptModel.findById = originalFind;
  }
});

test("modelo atualiza exclusivamente recipient_email e limita a atualização ao proprietário", async () => {
  const originalQuery = pool.query;
  let call;
  pool.query = async (sql, values) => { call = { sql, values }; return { rows: [{ id: "5" }] }; };
  try {
    await receiptModel.updateRecipientEmail("5", 42, "x@example.test");
    assert.match(call.sql, /SET recipient_email = \$1/i);
    assert.doesNotMatch(call.sql, /SET[^;]*amount_received\s*=/i);
    assert.match(call.sql, /WHERE id = \$2 AND user_id = \$3/i);
    assert.deepEqual(call.values, ["x@example.test", "5", 42]);
  } finally {
    pool.query = originalQuery;
  }
});

test("controller usa exclusivamente req.user.id e rotas protegem escrita Demo", async () => {
  const originalCreate = receiptService.createReceipt;
  let args;
  receiptService.createReceipt = async (...values) => { args = values; return { id: "1" }; };
  try {
    let status;
    let body;
    await receiptController.create({ user: { id: 42 }, body: validReceipt }, {
      status(code) { status = code; return this; },
      json(value) { body = value; return this; },
    }, (error) => { throw error; });
    assert.equal(args[1], 42);
    assert.equal(status, 201);
    assert.equal(body.id, "1");
  } finally {
    receiptService.createReceipt = originalCreate;
  }

  const postLayer = receiptRoutes.stack.find((layer) => layer.route?.path === "/" && layer.route.methods.post);
  assert.ok(postLayer.route.stack.some((handler) => handler.handle === readOnlyDemoMiddleware));
  assert.ok(receiptRoutes.stack.some((layer) => layer.handle === authMiddleware));
});

test("modelo bloqueia mensalidade e incrementa contador com UPSERT atômico", async () => {
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      if (/SELECT id, is_paid/i.test(sql)) return { rows: [{ id: 91, is_paid: true }] };
      return { rows: [{ last_number: "8" }] };
    },
  };

  const record = await receiptModel.lockPaidMonthlyRecord(client, 91, 42);
  const number = await receiptModel.nextReceiptNumber(client, 42);
  assert.equal(record.is_paid, true);
  assert.match(calls[0].sql, /FOR UPDATE/i);
  assert.deepEqual(calls[0].values, [91, 42]);
  assert.match(calls[1].sql, /ON CONFLICT \(user_id\)\s+DO UPDATE/i);
  assert.match(calls[1].sql, /RETURNING last_number/i);
  assert.deepEqual(calls[1].values, [42]);
  assert.equal(number, "8");
});

test.after(async () => {
  try { await pool.end(); } catch {}
});
