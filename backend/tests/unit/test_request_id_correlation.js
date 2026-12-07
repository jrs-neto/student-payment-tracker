import assert from "node:assert/strict";
import test from "node:test";

import { assistantController } from "../../src/controllers/assistantController.js";
import { errorHandler } from "../../src/middlewares/errorHandler.js";
import { requestIdMiddleware } from "../../src/middlewares/requestId.js";
import { createAssistantService } from "../../src/services/assistantService.js";
import { sendGmailMessageWithAttachment } from "../../src/services/gmailService.js";
import { assistantService } from "../../src/services/assistantService.js";
import { gmailConnectionService } from "../../src/services/gmailConnectionService.js";

function responseRecorder() {
  return {
    statusCode: null,
    body: null,
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(value) {
      this.statusCode = value;
      return this;
    },
    json(value) {
      this.body = value;
      return this;
    },
  };
}

function createRequestWithId() {
  const req = { method: "POST", path: "/api/test", baseUrl: "/api" };
  const res = responseRecorder();
  requestIdMiddleware(req, res, () => {});
  return { req, res };
}

test("Gmail log, header and error response share the request ID without duplicate logging", async () => {
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const envNames = ["GMAIL_OAUTH_CLIENT_ID", "GMAIL_OAUTH_CLIENT_SECRET"];
  const originalGetRefreshToken = gmailConnectionService.getRefreshToken;
  const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  const logs = [];
  console.error = (...args) => logs.push(args);
  globalThis.fetch = async (_url, options) =>
    options.headers?.Authorization
      ? Response.json(
          { error: { message: "private Gmail response", errors: [{ reason: "insufficientPermissions" }] } },
          { status: 403 },
        )
      : Response.json({ access_token: "synthetic-access-token", expires_in: 3600 });
  for (const name of envNames) process.env[name] = "synthetic-test-value";

  gmailConnectionService.getRefreshToken = async (userId) => {
    assert.equal(userId, 7);
    return "synthetic-refresh-token";
  };

  try {
    const { req, res } = createRequestWithId();
    await assert.rejects(
      sendGmailMessageWithAttachment({
        userId: 7,
        recipient: "private-recipient@example.test",
        subject: "Private receipt",
        text: "Private receipt content",
        attachment: Buffer.from("private PDF bytes"),
        filename: "recibo-000012.pdf",
        requestId: req.requestId,
      }),
      (error) => {
        errorHandler(error, req, res, () => {});
        return error.logged === true;
      },
    );

    assert.equal(res.headers["X-Request-Id"], req.requestId);
    assert.equal(res.body.error.requestId, req.requestId);
    assert.equal(res.statusCode, 500);
    assert.equal(logs.length, 1);
    assert.equal(logs[0][1].requestId, req.requestId);
    const safeLog = JSON.stringify(logs);
    assert.ok(!safeLog.includes("private-recipient@example.test"));
    assert.ok(!safeLog.includes("Private receipt content"));
    assert.ok(!safeLog.includes("private PDF bytes"));
    assert.ok(!safeLog.includes("synthetic-access-token"));
    assert.ok(!safeLog.includes("private Gmail response"));
  } finally {
    gmailConnectionService.getRefreshToken = originalGetRefreshToken;
    globalThis.fetch = originalFetch;
    console.error = originalError;
    for (const name of envNames)
      originalEnv[name] === undefined ? delete process.env[name] : (process.env[name] = originalEnv[name]);
  }
});

test("falha antecipada do assistente correlaciona log e resposta sem duplicação", async () => {
  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);
  try {
    const { req, res } = createRequestWithId();
    const service = createAssistantService(async () => {
      throw new Error("private prompt and provider payload");
    });
    await assert.rejects(service.sendMessage("synthetic prompt", null, 7, req.requestId), (error) => {
      errorHandler(error, req, res, () => {});
      return error.logged === true;
    });
    assert.equal(res.headers["X-Request-Id"], req.requestId);
    assert.equal(res.body.error.requestId, req.requestId);
    assert.equal(logs.length, 1);
    assert.equal(logs[0][1].requestId, req.requestId);
    assert.ok(!JSON.stringify(logs).includes("private prompt and provider payload"));
  } finally {
    console.error = originalError;
  }
});

test("controller encaminha o requestId existente ao serviço do assistente", async () => {
  const original = assistantService.sendMessage;
  let args;
  assistantService.sendMessage = async (...values) => {
    args = values;
    return { response: "ok" };
  };
  try {
    const requestId = "5a6a9f03-44ac-4a41-9424-3778eb81c9ac";
    await assistantController.sendMessage(
      { body: { message: "hello" }, user: { id: 7 }, requestId },
      {
        status() {
          return this;
        },
        json() {
          return this;
        },
      },
      (error) => {
        throw error;
      },
    );
    assert.equal(args[3], requestId);
  } finally {
    assistantService.sendMessage = original;
  }
});

test("assistente continua aceitando chamada de serviço sem contexto HTTP", async () => {
  const service = createAssistantService(async () => "synthetic answer");
  const result = await service.sendMessage("synthetic prompt", null, 7);
  assert.equal(result.response, "synthetic answer");
});
