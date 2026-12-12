import assert from "node:assert/strict";
import test from "node:test";

import pool from "../../src/config/database.js";
import { receiptController } from "../../src/controllers/receiptController.js";
import { receiptModel } from "../../src/models/receiptModel.js";
import receiptRoutes from "../../src/routes/receiptRoutes.js";
import { receiptDeliveryService } from "../../src/services/receiptDeliveryService.js";
import { receiptPdfService } from "../../src/services/receiptPdfService.js";
import { gmailService } from "../../src/services/gmailService.js";
import { readOnlyDemoMiddleware } from "../../src/middlewares/readOnlyDemoMiddleware.js";

const sampleReceipt = {
  id: "42",
  user_id: 7,
  receipt_number: "12",
  amount_received: "1234.56",
  payer_name: "João da Silva",
  payer_document: "529.982.247-25",
  preposition: "à",
  description: "mensalidade de março",
  issuer_name: "Escola Exemplo",
  issuer_document: "12.ABC.345/01DE-35",
  issuer_phone: "+55 11 99999-0000",
  city: "São Paulo",
  payment_date: "2026-03-10",
  payment_method: "Pix",
  two_copies: false,
  recipient_email: "responsavel@example.test",
};

async function withDeliveryDoubles(run, { receipt = sampleReceipt } = {}) {
  const originals = {
    findById: receiptModel.findById,
    updateRecipientEmail: receiptModel.updateRecipientEmail,
    generateReceiptPdf: receiptPdfService.generateReceiptPdf,
    sendGmailMessageWithAttachment: gmailService.sendGmailMessageWithAttachment,
  };
  const generatedBuffer = Buffer.from("%PDF-test");
  const sent = [];
  let generatedPdfs = 0;

  receiptModel.findById = async (id, userId) =>
    String(id) === String(receipt.id) && Number(userId) === Number(receipt.user_id) ? receipt : null;

  receiptModel.updateRecipientEmail = async (id, userId, email) => {
    if (String(id) !== String(receipt.id) || Number(userId) !== Number(receipt.user_id)) return null;
    receipt.recipient_email = email;
    return receipt;
  };

  receiptPdfService.generateReceiptPdf = async (data) => {
    generatedPdfs += 1;
    return { buffer: generatedBuffer, filename: "recibo-000012.pdf", source: data };
  };

  gmailService.sendGmailMessageWithAttachment = async (message) => {
    sent.push(message);
    return { messageId: "gmail-message-123" };
  };

  try {
    await run({ generatedBuffer, generatedPdfs: () => generatedPdfs, sent });
  } finally {
    receiptModel.findById = originals.findById;
    receiptModel.updateRecipientEmail = originals.updateRecipientEmail;
    receiptPdfService.generateReceiptPdf = originals.generateReceiptPdf;
    gmailService.sendGmailMessageWithAttachment = originals.sendGmailMessageWithAttachment;
  }
}

test("download e e-mail geram o PDF do recibo persistido e usam seu destinatário", async () => {
  await withDeliveryDoubles(async ({ generatedBuffer, sent }) => {
    const download = await receiptDeliveryService.getReceiptPdf("42", 7);
    assert.equal(download.buffer, generatedBuffer);
    assert.equal(download.filename, "recibo-000012.pdf");

    const requestId = "5a6a9f03-44ac-4a41-9424-3778eb81c9ac";
    const result = await receiptDeliveryService.emailReceipt("42", 7, "novo@example.test", requestId);

    assert.deepEqual(result, {
      message: "Recibo enviado por e-mail.",
      recipientEmailSaved: true,
      messageId: "gmail-message-123",
    });

    assert.equal(sent.length, 1);
    assert.equal(sent[0].recipient, "novo@example.test");
    assert.equal(sampleReceipt.recipient_email, "novo@example.test");
    assert.equal(sent[0].subject, "Recibo nº 12");
    assert.match(sent[0].text, /recibo nº 12/i);
    assert.equal(sent[0].filename, download.filename);
    assert.equal(sent[0].attachment, generatedBuffer);
    assert.equal(sent[0].requestId, requestId);
  });
});

test("e-mail inválido é rejeitado sem gerar PDF ou enviar", async () => {
  await withDeliveryDoubles(
    async ({ generatedPdfs, sent }) => {
      for (const invalid of ["", "email-invalido", `${"a".repeat(316)}@b.co`]) {
        await assert.rejects(receiptDeliveryService.emailReceipt("42", 7, invalid), (error) => error.status === 400);
      }

      assert.equal(generatedPdfs(), 0);
      assert.equal(sent.length, 0);
    },
    { receipt: { ...sampleReceipt, recipient_email: null } },
  );
});

test("mantém o envio confirmado quando falha a persistência do destinatário", async (t) => {
  const receipt = {
    ...sampleReceipt,
    recipient_email: "responsavel@example.test",
  };
  const requestId = "5a6a9f03-44ac-4a41-9424-3778eb81c9ac";
  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);
  t.after(() => {
    console.error = originalError;
  });

  await withDeliveryDoubles(
    async ({ sent }) => {
      receiptModel.updateRecipientEmail = async () => {
        throw new Error("Database unavailable");
      };

      const result = await receiptDeliveryService.emailReceipt("42", 7, "novo@example.test", requestId);

      assert.equal(sent.length, 1);
      assert.equal(sent[0].recipient, "novo@example.test");
      assert.equal(result.recipientEmailSaved, false);
      assert.equal(result.messageId, "gmail-message-123");
      assert.match(result.message, /e-mail foi enviado/i);
      assert.match(result.message, /não reenvie/i);
      assert.equal(receipt.recipient_email, "responsavel@example.test");
    },
    { receipt },
  );

  assert.equal(logs.length, 1);
  assert.deepEqual(logs[0][1], {
    requestId,
    stage: "recipient_email_persistence_after_send",
    errorType: "Error",
    httpStatus: undefined,
  });
  assert.ok(!JSON.stringify(logs).includes("novo@example.test"));
  assert.ok(!JSON.stringify(logs).includes("Database unavailable"));
});

test("conta Demo recebe 403 na rota de e-mail", () => {
  let status;
  let body;
  let continued = false;

  readOnlyDemoMiddleware(
    { user: { isDemo: true } },
    {
      status(code) {
        status = code;
        return this;
      },
      json(value) {
        body = value;
        return this;
      },
    },
    () => {
      continued = true;
    },
  );

  assert.equal(status, 403);
  assert.equal(body.error.status, 403);
  assert.equal(continued, false);
});

test("recibo de outro usuário ou inexistente não pode ser baixado nem enviado", async () => {
  await withDeliveryDoubles(async ({ sent }) => {
    for (const operation of [
      receiptDeliveryService.getReceiptPdf("42", 8),
      receiptDeliveryService.emailReceipt("42", 8, "novo@example.test"),
      receiptDeliveryService.getReceiptPdf("999", 7),
      receiptDeliveryService.emailReceipt("999", 7, "novo@example.test"),
    ]) {
      await assert.rejects(operation, (error) => error.status === 404);
    }

    assert.equal(sent.length, 0);
  });
});

test("falha simulada do Gmail não modifica o destinatário persistido", async () => {
  const original = structuredClone(sampleReceipt);

  await withDeliveryDoubles(async ({ sent }) => {
    gmailService.sendGmailMessageWithAttachment = async () => {
      throw new Error("Falha segura no Gmail");
    };

    await assert.rejects(receiptDeliveryService.emailReceipt("42", 7, "novo@example.test"), /Falha segura no Gmail/);

    assert.deepEqual(sent, []);
    assert.deepEqual(sampleReceipt, original);
  });
});

test("falha ao gerar PDF recebe etapa para correlacionar o erro sem enviar", async () => {
  await withDeliveryDoubles(async ({ sent }) => {
    receiptPdfService.generateReceiptPdf = async () => {
      throw new Error("private PDF engine detail");
    };

    await assert.rejects(
      receiptDeliveryService.emailReceipt("42", 7, "novo@example.test", "5a6a9f03-44ac-4a41-9424-3778eb81c9ac"),
      (error) => error.stage === "receipt_pdf_generation" && error.message === "private PDF engine detail",
    );
    assert.equal(sent.length, 0);
  });
});

test("controller envia PDF com headers seguros e usa usuário autenticado", async () => {
  const original = receiptDeliveryService.getReceiptPdf;
  let args;
  let status;
  let headers;
  let body;

  receiptDeliveryService.getReceiptPdf = async (...values) => {
    args = values;
    return { buffer: Buffer.from("pdf"), filename: "recibo-000012.pdf" };
  };

  const response = {
    status(code) {
      status = code;
      return this;
    },
    set(values) {
      headers = values;
      return this;
    },
    send(value) {
      body = value;
      return this;
    },
  };

  try {
    await receiptController.downloadPdf({ params: { id: "42" }, user: { id: 7 } }, response, (error) => {
      throw error;
    });

    assert.deepEqual(args, ["42", 7]);
    assert.equal(status, 200);
    assert.equal(headers["Content-Type"], "application/pdf");
    assert.match(headers["Content-Disposition"], /^attachment; filename="recibo-000012\.pdf"$/);
    assert.equal(body.toString(), "pdf");
  } finally {
    receiptDeliveryService.getReceiptPdf = original;
  }
});

test("controller de e-mail retorna confirmação e rota bloqueia conta Demo", async () => {
  const original = receiptDeliveryService.emailReceipt;
  let args;
  let responseStatus;
  let body;

  receiptDeliveryService.emailReceipt = async (...values) => {
    args = values;
    return { messageId: "gmail-message-123" };
  };

  try {
    const requestId = "5a6a9f03-44ac-4a41-9424-3778eb81c9ac";

    await receiptController.email(
      {
        params: { id: "42" },
        user: { id: 7 },
        requestId,
        body: { recipient_email: "novo@example.test" },
      },
      {
        status(code) {
          responseStatus = code;
          return this;
        },
        json(value) {
          body = value;
          return this;
        },
      },
      (error) => {
        throw error;
      },
    );

    assert.deepEqual(args, ["42", 7, "novo@example.test", requestId]);
    assert.equal(responseStatus, 200);
    assert.equal(body.messageId, "gmail-message-123");
  } finally {
    receiptDeliveryService.emailReceipt = original;
  }

  const emailRoute = receiptRoutes.stack.find(
    (layer) => layer.route?.path === "/:id/email" && layer.route.methods.post,
  );

  assert.ok(emailRoute);
  assert.ok(emailRoute.route.stack.some((handler) => handler.handle === readOnlyDemoMiddleware));
});

test.after(async () => {
  try {
    await pool.end();
  } catch {}
});
