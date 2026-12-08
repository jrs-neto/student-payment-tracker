import assert from "node:assert/strict";
import test from "node:test";

import { errorHandler } from "../../src/middlewares/errorHandler.js";
import { requestIdMiddleware } from "../../src/middlewares/requestId.js";
import { studentService } from "../../src/services/studentService.js";

function responseRecorder() {
  return {
    statusCode: null,
    body: null,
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

test("errorHandler mantém mensagens seguras 4xx e requestId", () => {
  const res = responseRecorder();
  errorHandler({ status: 400, isSafe: true, message: "Campo obrigatório." }, { requestId: "request-1" }, res, () => {});
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body.error, { status: 400, message: "Campo obrigatório.", requestId: "request-1" });
});

test("errorHandler oculta mensagem interna e registra somente metadados permitidos", () => {
  const originalError = console.error;
  const entries = [];
  console.error = (...args) => entries.push(args);
  try {
    const res = responseRecorder();
    errorHandler(
      { status: 500, message: "secret@example.test token=secret", stack: "private stack", code: "23505" },
      {
        requestId: "request-2",
        method: "POST",
        path: "/api/receipts/4/email",
        originalUrl: "/api/receipts/4/email?token=secret",
      },
      res,
      () => {},
    );
    assert.equal(res.statusCode, 500);
    assert.equal(res.body.error.message, "Ocorreu um erro ao processar a requisi\u00e7\u00e3o.");
    assert.equal(res.body.error.requestId, "request-2");
    const serializedLog = JSON.stringify(entries);
    assert.ok(!serializedLog.includes("secret@example.test"));
    assert.ok(!serializedLog.includes("token=secret"));
    assert.ok(!serializedLog.includes("private stack"));
    assert.ok(serializedLog.includes("23505"));
  } finally {
    console.error = originalError;
  }
});

test("requestIdMiddleware cria ID próprio e define header de resposta", () => {
  const req = {};
  const res = responseRecorder();
  let header;
  let continued = false;
  res.setHeader = (name, value) => {
    header = [name, value];
  };
  requestIdMiddleware(req, res, () => {
    continued = true;
  });
  assert.match(req.requestId, /^[0-9a-f-]{36}$/i);
  assert.deepEqual(header, ["X-Request-Id", req.requestId]);
  assert.equal(continued, true);
  res.status(401).json({ error: { status: 401, message: "Autenticação necessária." } });
  assert.equal(res.body.error.requestId, req.requestId);
});

test("validações de aluno são marcadas como seguras sem liberar erros inesperados", async () => {
  await assert.rejects(studentService.createStudent({}, 7), (error) => {
    assert.equal(error.status, 400);
    assert.equal(error.isSafe, true);
    assert.match(error.message, /name/);
    return true;
  });
  const res = responseRecorder();
  errorHandler(new Error("database secret"), { requestId: "request-3" }, res, () => {});
  assert.equal(res.body.error.message, "Ocorreu um erro ao processar a requisi\u00e7\u00e3o.");
});

test("errorHandler preserva mensagens seguras 5xx", () => {
  const res = responseRecorder();

  errorHandler(
    {
      status: 503,
      isSafe: true,
      logged: true,
      message: "O serviço Gmail está temporariamente indisponível. Tente novamente.",
    },
    { requestId: "request-4" },
    res,
    () => {},
  );

  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.body.error, {
    status: 503,
    message: "O serviço Gmail está temporariamente indisponível. Tente novamente.",
    requestId: "request-4",
  });
});
