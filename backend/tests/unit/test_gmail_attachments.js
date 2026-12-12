import assert from "node:assert/strict";
import test from "node:test";

import { sendGmailMessage, sendGmailMessageWithAttachment } from "../../src/services/gmailService.js";
import { gmailConnectionService } from "../../src/services/gmailConnectionService.js";

async function withGoogleFetch(mockFetch, run) {
  const originalFetch = globalThis.fetch;
  const envNames = ["GMAIL_OAUTH_CLIENT_ID", "GMAIL_OAUTH_CLIENT_SECRET"];
  const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));

  globalThis.fetch = mockFetch;
  process.env.GMAIL_OAUTH_CLIENT_ID = "test-client-id";
  process.env.GMAIL_OAUTH_CLIENT_SECRET = "test-client-secret";

  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;

    for (const name of envNames) {
      if (originalEnv[name] === undefined) delete process.env[name];
      else process.env[name] = originalEnv[name];
    }
  }
}

function mockUserConnection(t, expectedUserId) {
  t.mock.method(gmailConnectionService, "getRefreshToken", async (userId) => {
    assert.equal(userId, expectedUserId);
    return `test-refresh-token-${expectedUserId}`;
  });
}

test("falha de OAuth mantém erro externo genérico e registra metadados sem detalhes sensíveis", async (t) => {
  const userId = 101;
  mockUserConnection(t, userId);

  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);

  try {
    await withGoogleFetch(
      async () => Response.json({ error: "invalid_grant", error_description: "refresh-token-secret" }, { status: 400 }),
      async () => {
        await assert.rejects(
          sendGmailMessageWithAttachment({
            recipient: "responsavel@example.test",
            subject: "Recibo",
            text: "Segue anexo.",
            attachment: Buffer.from("private PDF bytes"),
            filename: "recibo-000012.pdf",
            userId,
          }),
          (error) =>
            error.message ===
              "Sua conexão com o Gmail expirou ou foi revogada. Reconecte sua conta nas configurações." &&
            error.status === 409 &&
            error.isSafe === true &&
            Boolean(error.cause),
        );
      },
    );

    const serializedLogs = JSON.stringify(logs);
    assert.ok(serializedLogs.includes("oauth_refresh"));
    assert.ok(!serializedLogs.includes("refresh-token-secret"));
    assert.ok(!serializedLogs.includes("responsavel@example.test"));
    assert.ok(!serializedLogs.includes("private PDF bytes"));
  } finally {
    console.error = originalError;
  }
});

test("Gmail MIME anexa PDF Base64 e codifica assunto e corpo UTF-8", async (t) => {
  const userId = 102;
  mockUserConnection(t, userId);

  const pdf = Buffer.from("PDF fixture áéçã");
  const requests = [];

  await withGoogleFetch(
    async (_url, options) => {
      requests.push(options);

      if (!options.headers?.Authorization) {
        return Response.json({ access_token: "mock-access-token", expires_in: 3600 });
      }

      return Response.json({ id: "gmail-message-123" });
    },
    async () => {
      const result = await sendGmailMessageWithAttachment({
        recipient: "responsavel@example.test",
        subject: "Recibo nº 12 — março",
        text: "Olá, segue o recibo da mensalidade.",
        attachment: pdf,
        filename: "recibo-000012.pdf",
        userId,
      });

      assert.deepEqual(result, { messageId: "gmail-message-123" });
    },
  );

  const requestBody = JSON.parse(requests.at(-1).body);
  const mime = Buffer.from(requestBody.raw, "base64url").toString("utf8");

  assert.match(mime, /Content-Type: multipart\/mixed; boundary=/i);
  assert.match(mime, /Subject: =\?UTF-8\?B\?/);
  assert.match(mime, /filename="recibo-000012\.pdf"/);
  assert.match(mime, /Content-Type: application\/pdf/);
  assert.match(mime, /Content-Transfer-Encoding: base64/);
  assert.ok(mime.includes(pdf.toString("base64")));
  assert.ok(mime.includes(Buffer.from("Olá, segue o recibo da mensalidade.").toString("base64")));

  const encodedSubject = mime.match(/Subject: =\?UTF-8\?B\?([^?]+)\?=/)?.[1];
  assert.equal(Buffer.from(encodedSubject, "base64").toString("utf8"), "Recibo nº 12 — março");
});

test("sendGmailMessage mantém envio texto simples sem anexo", async (t) => {
  const userId = 103;
  mockUserConnection(t, userId);

  let raw;

  await withGoogleFetch(
    async (_url, options) => {
      if (options.headers?.Authorization) {
        raw = JSON.parse(options.body).raw;
        return Response.json({ id: "gmail-message-1" });
      }

      return Response.json({ access_token: "mock-access-token", expires_in: 3600 });
    },
    async () => {
      const result = await sendGmailMessage({
        recipient: "responsavel@example.test",
        subject: "Lembrete",
        text: "Olá!",
        userId,
      });

      assert.deepEqual(result, { messageId: "gmail-message-1" });
    },
  );

  const mime = Buffer.from(raw, "base64url").toString("utf8");

  assert.match(mime, /Content-Type: text\/plain; charset=UTF-8/);
  assert.ok(!mime.includes("multipart/mixed"));
  assert.ok(!mime.includes("application/pdf"));
});

test("envio com anexo rejeita resposta sem messageId", async (t) => {
  const userId = 104;
  mockUserConnection(t, userId);

  await withGoogleFetch(
    async (_url, options) => {
      if (!options.headers?.Authorization) {
        return Response.json({ access_token: "mock-access-token", expires_in: 3600 });
      }

      return Response.json({});
    },
    async () => {
      await assert.rejects(
        sendGmailMessageWithAttachment({
          recipient: "responsavel@example.test",
          subject: "Recibo nº 12",
          text: "Segue o recibo.",
          attachment: Buffer.from("PDF"),
          filename: "recibo-000012.pdf",
          userId,
        }),
        (error) =>
          error.status === 503 &&
          error.stage === "gmail_send_outcome_uncertain" &&
          error.message.includes("Verifique a caixa de enviados") &&
          error.cause?.message === "Gmail API não confirmou o envio do recibo.",
      );
    },
  );
});

test("falha externa do Gmail não propaga conteúdo sensível", async (t) => {
  const userId = 105;
  mockUserConnection(t, userId);

  await withGoogleFetch(
    async (_url, options) => {
      if (!options.headers?.Authorization) {
        return Response.json({ access_token: "mock-access-token", expires_in: 3600 });
      }

      return Response.json({ error: { message: "private credential detail" } }, { status: 500 });
    },
    async () => {
      await assert.rejects(
        sendGmailMessageWithAttachment({
          recipient: "responsavel@example.test",
          subject: "Recibo",
          text: "Segue o recibo.",
          attachment: Buffer.from("private PDF bytes"),
          filename: "recibo-000012.pdf",
          userId,
        }),
        (error) => !error.message.includes("private credential detail") && !error.message.includes("private PDF bytes"),
      );
    },
  );
});

test("envio de texto rejeita usuário ausente ou inválido", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;

  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("O Gmail não deveria ser chamado.");
  };

  try {
    for (const userId of [undefined, 0, "10"]) {
      await assert.rejects(
        sendGmailMessage({
          recipient: "responsavel@example.test",
          subject: "Lembrete",
          text: "Olá!",
          userId,
        }),
        /Usuário inválido para envio pelo Gmail/,
      );
    }

    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("envio de recibo rejeita usuário ausente ou inválido", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;

  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("O Gmail não deveria ser chamado.");
  };

  try {
    for (const userId of [undefined, 0, "10"]) {
      await assert.rejects(
        sendGmailMessageWithAttachment({
          recipient: "responsavel@example.test",
          subject: "Recibo",
          text: "Segue o recibo.",
          attachment: Buffer.from("PDF"),
          filename: "recibo-000012.pdf",
          userId,
        }),
        (error) =>
          error.message === "Falha segura no envio do recibo por e-mail." &&
          error.cause?.message === "Usuário inválido para envio pelo Gmail.",
      );
    }

    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
