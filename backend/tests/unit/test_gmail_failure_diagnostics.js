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
          (error) => error.message === "Falha segura no envio do recibo por e-mail." && Boolean(error.cause),
        );
      });

      const output = JSON.stringify(logs);
      assert.ok(output.includes(expectedStage));
      assert.ok(!output.includes("private network detail"));
      assert.ok(!output.includes("private response body"));
      assert.ok(!output.includes("recipient@example.test"));
      assert.ok(!output.includes("private PDF bytes"));
    } finally {
      console.error = originalError;
    }
  }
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
              status: "insufficientPermissions",
              message: "private provider detail",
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
