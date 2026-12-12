import assert from "node:assert/strict";
import test from "node:test";

import { normalizeApiError } from "../src/services/apiError.js";

const safeEnvelope = (status, message, requestId) => ({
  response: {
    status,
    data: { error: { status, message, ...(requestId ? { requestId } : {}) } },
  },
  isAxiosError: true,
});

test("normalizes connection failures and timeouts without exposing Axios messages", async () => {
  assert.equal(
    (await normalizeApiError({ isAxiosError: true, request: {}, message: "Network Error" })).message,
    "Não foi possível conectar ao servidor. Verifique sua conexão e tente novamente.",
  );
  assert.equal(
    (await normalizeApiError({ isAxiosError: true, code: "ECONNABORTED", message: "timeout of 100ms exceeded" }))
      .message,
    "A solicitação demorou mais que o esperado. Tente novamente.",
  );
});

test("uses session guidance for protected 401 while preserving login credential errors", async () => {
  const auth = await normalizeApiError(safeEnvelope(401, "Autenticação necessária.", "abc123"));
  assert.equal(auth.message, "Sua sessão expirou ou precisa ser renovada. Entre novamente.");
  assert.equal(auth.requestId, "abc123");

  const loginError = safeEnvelope(401, "E-mail ou senha incorretos.");
  loginError.config = { url: "/auth/login" };
  assert.equal((await normalizeApiError(loginError)).message, "E-mail ou senha incorretos.");

  const passwordError = safeEnvelope(401, "A senha atual está incorreta.");
  passwordError.response.data.error.code = "INVALID_PASSWORD";
  passwordError.config = { url: "/auth/google/link" };
  assert.equal((await normalizeApiError(passwordError)).message, "A senha atual está incorreta.");
});

test("preserves safe backend messages for 403 and 429", async () => {
  assert.equal(
    (await normalizeApiError(safeEnvelope(403, "A autorização do Gmail não está válida. Reconecte sua conta.")))
      .message,
    "A autorização do Gmail não está válida. Reconecte sua conta.",
  );

  assert.equal(
    (
      await normalizeApiError(
        safeEnvelope(429, "O limite temporário de envio do Gmail foi atingido. Tente novamente mais tarde."),
      )
    ).message,
    "O limite temporário de envio do Gmail foi atingido. Tente novamente mais tarde.",
  );
});

test("preserves safe validation and conflict messages", async () => {
  assert.equal(
    (await normalizeApiError(safeEnvelope(400, "O campo nome é obrigatório."))).message,
    "O campo nome é obrigatório.",
  );
  assert.equal(
    (await normalizeApiError(safeEnvelope(409, "Este registro já existe."))).message,
    "Este registro já existe.",
  );
});

test("preserves safe 5xx message and adds reference ID only when available", async () => {
  const withId = await normalizeApiError(safeEnvelope(500, "O serviço está temporariamente indisponível.", "abc123"));
  assert.deepEqual(withId, {
    message: "O serviço está temporariamente indisponível.\nCódigo de referência: abc123",
    requestId: "abc123",
  });

  const withoutId = await normalizeApiError({ ...safeEnvelope(500, ""), message: "Axios internal detail" });
  assert.deepEqual(withoutId, {
    message: "Ocorreu um erro interno. Tente novamente mais tarde.",
    requestId: null,
  });
  assert.ok(!withoutId.message.includes("Axios internal detail"));
});

test("preserves Gmail uncertain delivery guidance and request reference", async () => {
  const result = await normalizeApiError(
    safeEnvelope(
      503,
      "Não foi possível confirmar se o Gmail aceitou o envio. Verifique a caixa de enviados antes de tentar novamente.",
      "abc123",
    ),
  );
  assert.equal(result.requestId, "abc123");
  assert.match(result.message, /Gmail aceitou o envio/);
  assert.match(result.message, /Verifique a caixa de enviados/);
  assert.match(result.message, /Código de referência: abc123/);
});

test("does not expose unexpected exception messages or malformed request IDs", async () => {
  const result = await normalizeApiError({
    ...safeEnvelope(500, "Safe server error", "<script>alert(1)</script>"),
    message: "private library detail",
  });
  assert.equal(result.requestId, null);
  assert.equal(result.message, "Safe server error");
  assert.ok(!result.message.includes("private library detail"));

  const noEnvelope = await normalizeApiError({
    isAxiosError: true,
    response: { status: 500, data: { message: "untrusted response detail" } },
  });
  assert.equal(noEnvelope.message, "Ocorreu um erro interno. Tente novamente mais tarde.");
  assert.ok(!noEnvelope.message.includes("untrusted response detail"));
});

test("extracts safe message and requestId from JSON Blob error bodies", async () => {
  const response = {
    status: 500,
    data: new Blob([JSON.stringify({ error: { status: 500, message: "Erro seguro.", requestId: "abc123" } })], {
      type: "application/json",
    }),
  };
  assert.deepEqual(await normalizeApiError({ response, isAxiosError: true }), {
    message: "Erro seguro.\nCódigo de referência: abc123",
    requestId: "abc123",
  });
});

test("uses safe fallback for invalid JSON Blob and non-JSON Blob", async () => {
  for (const data of [
    new Blob(["not json"], { type: "application/json" }),
    new Blob(["private binary"], { type: "application/pdf" }),
  ]) {
    assert.deepEqual(await normalizeApiError({ response: { status: 500, data }, isAxiosError: true }), {
      message: "Ocorreu um erro interno. Tente novamente mais tarde.",
      requestId: null,
    });
  }
});

test("does not attach reference IDs to ordinary validation errors", async () => {
  assert.deepEqual(await normalizeApiError(safeEnvelope(400, "Campo inválido.", "abc123")), {
    message: "Campo inválido.",
    requestId: "abc123",
  });
});
