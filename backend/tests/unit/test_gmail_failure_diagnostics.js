import assert from "node:assert/strict";
import test from "node:test";

import { sendGmailMessage, sendGmailMessageWithAttachment } from "../../src/services/gmailService.js";
import { gmailConnectionService } from "../../src/services/gmailConnectionService.js";

const baseMessage = {
  recipient: "recipient@example.test",
  subject: "Receipt",
  text: "Attached.",
  attachment: Buffer.from("private PDF bytes"),
  filename: "recibo-000012.pdf",
};

async function withEnvironment(mockFetch, run) {
  const originalFetch = globalThis.fetch;
  const names = ["GMAIL_OAUTH_CLIENT_ID", "GMAIL_OAUTH_CLIENT_SECRET"];
  const original = Object.fromEntries(names.map((name) => [name, process.env[name]]));

  globalThis.fetch = mockFetch;

  for (const name of names) {
    process.env[name] = "synthetic-test-value";
  }

  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;

    for (const name of names) {
      if (original[name] === undefined) delete process.env[name];
      else process.env[name] = original[name];
    }
  }
}

function mockUserConnections(t, expectedUserIds) {
  t.mock.method(gmailConnectionService, "getRefreshToken", async (userId) => {
    assert.ok(expectedUserIds.includes(userId));
    return `synthetic-refresh-token-${userId}`;
  });
}

test("invalid OAuth response JSON is classified as parsing failure", async (t) => {
  const userId = 201;
  mockUserConnections(t, [userId]);

  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);

  try {
    await withEnvironment(
      async () => new Response("private OAuth response", { status: 200 }),
      async () => {
        await assert.rejects(
          sendGmailMessageWithAttachment({ ...baseMessage, userId }),
          (error) => error.message === "Falha segura no envio do recibo por e-mail." && Boolean(error.cause),
        );
      },
    );

    const output = JSON.stringify(logs);
    assert.ok(output.includes("oauth_response_parse"));
    assert.ok(output.includes("200"));
    assert.ok(!output.includes("private OAuth response"));
  } finally {
    console.error = originalError;
  }
});

test("OAuth errors preserve safe diagnostics and hide provider details", async (t) => {
  const userId = 202;
  mockUserConnections(t, [userId]);

  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);

  try {
    await withEnvironment(
      async () => Response.json({ error: "invalid_grant", error_description: "refresh-secret" }, { status: 400 }),
      async () => {
        await assert.rejects(
          sendGmailMessageWithAttachment({ ...baseMessage, userId }),
          (error) =>
            error.message ===
              "Sua conexão com o Gmail expirou ou foi revogada. Reconecte sua conta nas configurações." &&
            error.status === 409 &&
            error.isSafe === true &&
            Boolean(error.cause),
        );
      },
    );

    const output = JSON.stringify(logs);
    assert.ok(output.includes("oauth_refresh"));
    assert.ok(output.includes("invalid_grant"));
    assert.ok(output.includes("400"));
    assert.ok(!output.includes("refresh-secret"));
    assert.ok(!output.includes("recipient@example.test"));
    assert.ok(!output.includes("private PDF bytes"));
  } finally {
    console.error = originalError;
  }
});

test("network and parse failures are classified without logging response content", async (t) => {
  const userIds = [203, 204];
  mockUserConnections(t, userIds);

  const scenarios = [
    [
      async (_url, options) => {
        if (!options.headers?.Authorization) {
          return Response.json({ access_token: "mock", expires_in: 3600 });
        }

        throw new Error("private network detail");
      },
      "gmail_api_request",
    ],
    [
      async (_url, options) => {
        if (!options.headers?.Authorization) {
          return Response.json({ access_token: "mock", expires_in: 3600 });
        }

        return new Response("private response body", { status: 200 });
      },
      "gmail_api_response",
    ],
  ];

  for (const [index, [mock, expectedStage]] of scenarios.entries()) {
    const userId = userIds[index];
    const originalError = console.error;
    const logs = [];
    console.error = (...args) => logs.push(args);

    try {
      await withEnvironment(mock, async () => {
        await assert.rejects(
          sendGmailMessageWithAttachment({ ...baseMessage, userId }),
          (error) =>
            (expectedStage === "gmail_api_request" || expectedStage === "gmail_api_response"
              ? error.message.includes("Verifique a caixa de enviados") &&
                error.stage === "gmail_send_outcome_uncertain"
              : error.message === "Falha segura no envio do recibo por e-mail.") && Boolean(error.cause),
        );
      });

      const output = JSON.stringify(logs);
      assert.ok(
        output.includes(
          expectedStage === "gmail_api_request" || expectedStage === "gmail_api_response"
            ? "gmail_send_outcome_uncertain"
            : expectedStage,
        ),
      );
      assert.ok(!output.includes("private network detail"));
      assert.ok(!output.includes("private response body"));
      assert.ok(!output.includes("recipient@example.test"));
      assert.ok(!output.includes("private PDF bytes"));
    } finally {
      console.error = originalError;
    }
  }
});

test("receipt Gmail timeout after starting the send reports uncertain outcome with request ID", async (t) => {
  const userId = 210;
  const requestId = "5a6a9f03-44ac-4a41-9424-3778eb81c9ac";
  mockUserConnections(t, [userId]);
  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);

  try {
    await withEnvironment(
      async (_url, options) => {
        if (!options.headers?.Authorization) return Response.json({ access_token: "mock", expires_in: 3600 });
        throw new Error("private socket detail");
      },
      async () => {
        await assert.rejects(
          sendGmailMessageWithAttachment({ ...baseMessage, userId, requestId }),
          (error) =>
            error.status === 503 &&
            error.isSafe === true &&
            error.stage === "gmail_send_outcome_uncertain" &&
            error.message.includes("Verifique a caixa de enviados") &&
            error.message.includes("antes de tentar novamente"),
        );
      },
    );

    assert.equal(logs.length, 1);
    assert.equal(logs[0][1].requestId, requestId);
    assert.equal(logs[0][1].stage, "gmail_send_outcome_uncertain");
    assert.equal(logs[0][1].status, undefined);
    assert.equal(logs[0][1].httpStatus, 503);
    const output = JSON.stringify(logs);
    assert.ok(!output.includes("private socket detail"));
    assert.ok(!output.includes("recipient@example.test"));
    assert.ok(!output.includes("private PDF bytes"));
  } finally {
    console.error = originalError;
  }
});

test("Gmail 4xx is uncertain when unreadable and confirmed only for a valid provider error", async (t) => {
  const userId = 212;
  const requestId = "5a6a9f03-44ac-4a41-9424-3778eb81c9ac";
  mockUserConnections(t, [userId]);
  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);

  try {
    await withEnvironment(
      async (_url, options) => {
        if (!options.headers?.Authorization) return Response.json({ access_token: "mock", expires_in: 3600 });
        return new Response("unreadable private response", { status: 403 });
      },
      async () => {
        await assert.rejects(
          sendGmailMessageWithAttachment({ ...baseMessage, userId, requestId }),
          (error) => error.status === 503 && error.stage === "gmail_send_outcome_uncertain",
        );
      },
    );
    assert.equal(logs[0][1].requestId, requestId);
    assert.equal(logs[0][1].stage, "gmail_send_outcome_uncertain");
    assert.equal(logs[0][1].status, 403);
    assert.equal(logs[0][1].httpStatus, 503);

    logs.length = 0;
    await withEnvironment(
      async (_url, options) => {
        if (!options.headers?.Authorization) {
          return Response.json({ access_token: "mock", expires_in: 3600 });
        }

        return Response.json(
          {
            error: {
              code: 403,
              message: "private provider message",
              errors: [
                {
                  domain: "global",
                  reason: "insufficientPermissions",
                },
              ],
            },
          },
          { status: 403 },
        );
      },
      async () => {
        await assert.rejects(
          sendGmailMessageWithAttachment({ ...baseMessage, userId, requestId }),
          (error) => error.status === 409 && error.stage !== "gmail_send_outcome_uncertain",
        );
      },
    );
    assert.equal(logs[0][1].requestId, requestId);
    assert.equal(logs[0][1].stage, "gmail_api_response");
    assert.equal(logs[0][1].status, 403);
    assert.equal(logs[0][1].httpStatus, 409);
    assert.ok(!JSON.stringify(logs).includes("private provider message"));
    assert.ok(!JSON.stringify(logs).includes("recipient@example.test"));
  } finally {
    console.error = originalError;
  }
});

test("receipt delivery recovers on a later explicit attempt without an automatic resend", async (t) => {
  const userId = 211;
  mockUserConnections(t, [userId]);
  let sendCalls = 0;

  await withEnvironment(
    async (_url, options) => {
      if (!options.headers?.Authorization) return Response.json({ access_token: "mock", expires_in: 3600 });
      sendCalls += 1;
      if (sendCalls === 1) throw new Error("temporary socket failure");
      return Response.json({ id: "gmail-message-recovered" });
    },
    async () => {
      await assert.rejects(
        sendGmailMessageWithAttachment({ ...baseMessage, userId }),
        (error) => error.stage === "gmail_send_outcome_uncertain",
      );
      assert.equal(sendCalls, 1);

      const recovered = await sendGmailMessageWithAttachment({ ...baseMessage, userId });
      assert.deepEqual(recovered, { messageId: "gmail-message-recovered" });
      assert.equal(sendCalls, 2);
    },
  );
});

const reminderMessage = {
  recipient: "reminder@example.test",
  subject: "Lembrete de mensalidade",
  text: "Conteúdo privado do lembrete.",
};

test("reminder OAuth errors preserve safe diagnostics and hide provider details", async (t) => {
  const userId = 205;
  mockUserConnections(t, [userId]);

  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);

  try {
    await withEnvironment(
      async () =>
        Response.json(
          {
            error: "invalid_grant",
            error_description: "private refresh token detail",
          },
          { status: 400 },
        ),
      async () => {
        await assert.rejects(
          sendGmailMessage({ ...reminderMessage, userId }),
          (error) =>
            error.message ===
              "Sua conexão com o Gmail expirou ou foi revogada. Reconecte sua conta nas configurações." &&
            error.status === 409 &&
            error.isSafe === true &&
            Boolean(error.cause),
        );
      },
    );

    const output = JSON.stringify(logs);
    assert.ok(output.includes("oauth_refresh"));
    assert.ok(output.includes("invalid_grant"));
    assert.ok(output.includes("400"));
    assert.ok(!output.includes("private refresh token detail"));
    assert.ok(!output.includes("reminder@example.test"));
    assert.ok(!output.includes("Conteúdo privado do lembrete."));
  } finally {
    console.error = originalError;
  }
});

test("reminder Gmail API errors hide provider details", async (t) => {
  const userId = 206;
  mockUserConnections(t, [userId]);

  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);

  try {
    await withEnvironment(
      async (_url, options) => {
        if (!options.headers?.Authorization) {
          return Response.json({ access_token: "mock", expires_in: 3600 });
        }

        return Response.json(
          {
            error: {
              code: 403,
              message: "private provider detail",
              errors: [
                {
                  domain: "global",
                  reason: "insufficientPermissions",
                },
              ],
            },
          },
          { status: 403 },
        );
      },
      async () => {
        await assert.rejects(
          sendGmailMessage({ ...reminderMessage, userId }),
          (error) =>
            error.message ===
              "A autorização do Gmail não está válida ou não possui permissão para enviar e-mails. Reconecte sua conta." &&
            error.status === 409 &&
            error.isSafe === true &&
            Boolean(error.cause),
        );
      },
    );

    const output = JSON.stringify(logs);
    assert.ok(output.includes("gmail_api_response"));
    assert.ok(output.includes("insufficientPermissions"));
    assert.ok(output.includes("403"));
    assert.ok(!output.includes("private provider detail"));
    assert.ok(!output.includes("reminder@example.test"));
    assert.ok(!output.includes("Conteúdo privado do lembrete."));
  } finally {
    console.error = originalError;
  }
});

test("reminder send rejects a successful response without messageId", async (t) => {
  const userId = 207;
  mockUserConnections(t, [userId]);

  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);

  try {
    await withEnvironment(
      async (_url, options) => {
        if (!options.headers?.Authorization) {
          return Response.json({ access_token: "mock", expires_in: 3600 });
        }

        return Response.json({ accepted: true }, { status: 200 });
      },
      async () => {
        await assert.rejects(
          sendGmailMessage({ ...reminderMessage, userId }),
          (error) => error.message === "Falha segura no envio do lembrete por e-mail." && Boolean(error.cause),
        );
      },
    );

    const output = JSON.stringify(logs);
    assert.ok(output.includes("gmail_api_response"));
    assert.ok(!output.includes("reminder@example.test"));
    assert.ok(!output.includes("Conteúdo privado do lembrete."));
  } finally {
    console.error = originalError;
  }
});

test("reminder send returns the confirmed messageId using the requested user connection", async (t) => {
  const userId = 208;
  mockUserConnections(t, [userId]);

  let gmailRequest;

  await withEnvironment(
    async (_url, options) => {
      if (!options.headers?.Authorization) {
        return Response.json({ access_token: "mock", expires_in: 3600 });
      }

      gmailRequest = options;
      return Response.json({ id: "gmail-message-208" });
    },
    async () => {
      const result = await sendGmailMessage({
        ...reminderMessage,
        userId,
      });

      assert.deepEqual(result, { messageId: "gmail-message-208" });
      assert.ok(gmailRequest.headers.Authorization);
      assert.equal(gmailRequest.method, "POST");

      const body = JSON.parse(gmailRequest.body);
      assert.equal(typeof body.raw, "string");
      assert.ok(body.raw.length > 0);
    },
  );
});

test("reminder network failures are logged safely", async (t) => {
  const userId = 209;
  mockUserConnections(t, [userId]);

  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);

  try {
    await withEnvironment(
      async (_url, options) => {
        if (!options.headers?.Authorization) {
          return Response.json({ access_token: "mock", expires_in: 3600 });
        }

        throw new Error("private reminder network detail");
      },
      async () => {
        await assert.rejects(
          sendGmailMessage({ ...reminderMessage, userId }),
          (error) => error.message === "Falha segura no envio do lembrete por e-mail." && Boolean(error.cause),
        );
      },
    );

    const output = JSON.stringify(logs);
    assert.ok(output.includes("gmail_api_request"));
    assert.ok(!output.includes("private reminder network detail"));
    assert.ok(!output.includes("reminder@example.test"));
    assert.ok(!output.includes("Conteúdo privado do lembrete."));
  } finally {
    console.error = originalError;
  }
});

test("malformed Gmail 4xx error structures produce uncertain outcomes", async (t) => {
  const userId = 213;
  mockUserConnections(t, [userId]);

  const malformedErrors = [
    { error: { message: "texto qualquer" } },
    { error: { errors: [{}] } },
    { error: "texto qualquer" },
  ];

  for (const payload of malformedErrors) {
    await withEnvironment(
      async (_url, options) => {
        if (!options.headers?.Authorization) {
          return Response.json({ access_token: "mock", expires_in: 3600 });
        }

        return Response.json(payload, { status: 403 });
      },
      async () => {
        await assert.rejects(
          sendGmailMessageWithAttachment({
            ...baseMessage,
            userId,
          }),
          (error) =>
            error.stage === "gmail_send_outcome_uncertain" &&
            error.status === 503 &&
            error.message.includes("Verifique a caixa de enviados"),
        );
      },
    );
  }
});
