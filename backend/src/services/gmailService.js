import { createHash, randomBytes } from "node:crypto";

import { gmailConnectionService } from "./gmailConnectionService.js";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";

const SAFE_PROVIDER_CODES = new Set([
  "invalid_grant",
  "invalid_client",
  "unauthorized_client",
  "invalid_scope",
  "access_denied",
  "authError",
  "insufficientPermissions",
  "rateLimitExceeded",
  "backendError",
  "invalidArgument",
  "notFound",
  "failedPrecondition",
  "accessNotConfigured",
]);

function safeProviderCode(value) {
  return typeof value === "string" && SAFE_PROVIDER_CODES.has(value) ? value : undefined;
}

function hasExplicitProviderError(data, responseStatus) {
  const providerError = data?.error;

  if (!providerError || typeof providerError !== "object" || Array.isArray(providerError)) {
    return false;
  }

  const validHttpCode =
    Number.isInteger(providerError.code) &&
    providerError.code === responseStatus &&
    providerError.code >= 400 &&
    providerError.code <= 599;

  const validMessage = typeof providerError.message === "string" && providerError.message.trim().length > 0;

  const validProviderReason =
    Array.isArray(providerError.errors) &&
    providerError.errors.some(
      (item) =>
        item !== null &&
        typeof item === "object" &&
        !Array.isArray(item) &&
        typeof item.reason === "string" &&
        safeProviderCode(item.reason) !== undefined,
    );

  return validHttpCode && validMessage && validProviderReason;
}

function createSafeGmailError(
  error,
  providerCode,
  status,
  fallbackMessage = "Não foi possível enviar o e-mail. Tente novamente mais tarde.",
) {
  // Preserva erros seguros já produzidos pelo serviço de conexão.
  if (error?.isSafe === true) {
    error.logged = true;
    return error;
  }

  let message = fallbackMessage;
  let safeStatus = 503;

  if (providerCode === "invalid_grant") {
    message = "Sua conexão com o Gmail expirou ou foi revogada. Reconecte sua conta nas configurações.";
    safeStatus = 409;
  } else if (
    providerCode === "authError" ||
    providerCode === "insufficientPermissions" ||
    providerCode === "access_denied"
  ) {
    message =
      "A autorização do Gmail não está válida ou não possui permissão para enviar e-mails. Reconecte sua conta.";
    safeStatus = 409;
  } else if (providerCode === "accessNotConfigured") {
    message = "O serviço Gmail não está habilitado no projeto. Entre em contato com o administrador.";
    safeStatus = 503;
  } else if (providerCode === "rateLimitExceeded" || status === 429) {
    message = "O limite temporário de envio do Gmail foi atingido. Tente novamente mais tarde.";
    safeStatus = 429;
  } else if (
    providerCode === "invalid_client" ||
    providerCode === "unauthorized_client" ||
    providerCode === "invalid_scope"
  ) {
    message = "A configuração de autorização do Gmail precisa ser verificada pelo administrador.";
    safeStatus = 503;
  }

  const safeError = new Error(message, { cause: error });
  safeError.status = safeStatus;
  safeError.isSafe = true;
  safeError.logged = true;

  return safeError;
}

function logAttachmentFailure(error, stage, status, providerCode, requestId, httpStatus) {
  console.error("Falha no envio de recibo pelo Gmail:", {
    stage,
    ...(typeof requestId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)
      ? { requestId }
      : {}),
    errorType: typeof error?.name === "string" && /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(error.name) ? error.name : "Error",
    status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined,
    httpStatus: Number.isInteger(httpStatus) && httpStatus >= 400 && httpStatus <= 599 ? httpStatus : undefined,
    providerCode: safeProviderCode(providerCode),
  });
}

function getRequiredEnvironmentValue(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Variável obrigatória ausente: ${name}`);
  }
  return value;
}

const cachedAccessTokens = new Map();

async function getAccessToken(userId) {
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new Error("Usuário inválido para envio pelo Gmail.");
  }

  const refreshToken = await gmailConnectionService.getRefreshToken(userId);

  if (typeof refreshToken !== "string" || !refreshToken.trim()) {
    throw new Error("Conta Gmail não conectada para este usuário.");
  }

  // A chave identifica usuário e credencial sem armazenar
  // o refresh token em texto puro.
  const credentialHash = createHash("sha256").update(refreshToken).digest("hex");

  const cacheKey = `user:${userId}:${credentialHash}`;

  const cached = cachedAccessTokens.get(cacheKey);

  if (cached && cached.expiresAt > Date.now() + 60000) {
    return cached.accessToken;
  }

  const clientId = getRequiredEnvironmentValue("GMAIL_OAUTH_CLIENT_ID");
  const clientSecret = getRequiredEnvironmentValue("GMAIL_OAUTH_CLIENT_SECRET");

  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
    signal: AbortSignal.timeout(15000),
  });

  let data;

  try {
    data = await response.json();
  } catch (parseError) {
    if (response.ok) {
      const error = new Error("OAuth response parsing failed.", {
        cause: parseError,
      });

      error.stage = "oauth_response_parse";
      error.status = response.status;

      throw error;
    }

    data = {};
  }

  if (!response.ok || !data.access_token) {
    const error = new Error("OAuth refresh failed.");
    error.stage = "oauth_refresh";
    error.status = response.status;
    error.providerCode = safeProviderCode(data.error);

    throw error;
  }

  const expiresAt = Date.now() + Math.max(Number(data.expires_in) || 3600, 60) * 1000;

  // Remove entradas expiradas para evitar acúmulo desnecessário.
  for (const [key, value] of cachedAccessTokens) {
    if (value.expiresAt <= Date.now()) {
      cachedAccessTokens.delete(key);
    }
  }

  cachedAccessTokens.set(cacheKey, {
    accessToken: data.access_token,
    expiresAt,
  });

  return data.access_token;
}

export async function sendGmailMessage({ recipient, subject, text, userId }) {
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new Error("Usuário inválido para envio pelo Gmail.");
  }

  if (typeof recipient !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    throw new TypeError("Destinatário de e-mail inválido.");
  }
  if (typeof subject !== "string" || !subject.trim() || /[\r\n]/.test(subject)) {
    throw new TypeError("Assunto do e-mail inválido.");
  }
  if (typeof text !== "string" || !text.trim()) {
    throw new TypeError("Corpo do e-mail inválido.");
  }

  const encodedSubject = Buffer.from(subject, "utf8").toString("base64");
  const mimeMessage = [
    `To: ${recipient.trim()}`,
    `Subject: =?UTF-8?B?${encodedSubject}?=`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    text,
  ].join("\r\n");

  let stage = "oauth_refresh";
  let responseStatus;
  let providerCode;

  try {
    const accessToken = await getAccessToken(userId);

    stage = "gmail_api_request";
    const response = await fetch(SEND_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        raw: Buffer.from(mimeMessage, "utf8").toString("base64url"),
      }),
      signal: AbortSignal.timeout(20000),
    });

    responseStatus = response.status;
    stage = "gmail_api_response";

    let data;
    try {
      data = await response.json();
    } catch (parseError) {
      if (response.ok) throw parseError;
      data = {};
    }

    providerCode =
      safeProviderCode(data?.error?.status) ||
      safeProviderCode(data?.error?.errors?.[0]?.reason) ||
      safeProviderCode(data?.error);

    if (!response.ok) {
      throw new Error("Gmail API indisponível.");
    }

    if (typeof data?.id !== "string" || !data.id) {
      throw new Error("Gmail API não confirmou o envio do lembrete.");
    }

    return { messageId: data.id };
  } catch (error) {
    responseStatus ??= Number.isInteger(error?.status) ? error.status : undefined;

    providerCode ??= safeProviderCode(error?.providerCode);
    stage = error?.stage || stage;

    console.error("Falha no envio de e-mail pelo Gmail:", {
      stage,
      errorType:
        typeof error?.name === "string" && /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(error.name) ? error.name : "Error",
      status:
        Number.isInteger(responseStatus) && responseStatus >= 100 && responseStatus <= 599 ? responseStatus : undefined,
      providerCode,
    });

    throw createSafeGmailError(error, providerCode, responseStatus, "Falha segura no envio do lembrete por e-mail.");
  }
}

function wrapBase64(value) {
  return value.match(/.{1,76}/g)?.join("\r\n") || "";
}

export async function sendGmailMessageWithAttachment({
  recipient,
  subject,
  text,
  attachment,
  filename,
  requestId,
  userId,
}) {
  if (typeof recipient !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    throw new TypeError("Destinatário de e-mail inválido.");
  }
  if (typeof subject !== "string" || !subject.trim() || /[\r\n]/.test(subject)) {
    throw new TypeError("Assunto do e-mail inválido.");
  }
  if (typeof text !== "string" || !text.trim()) {
    throw new TypeError("Corpo do e-mail inválido.");
  }
  if (!Buffer.isBuffer(attachment)) throw new TypeError("Anexo de e-mail inválido.");
  if (typeof filename !== "string" || !/^recibo-\d+\.pdf$/.test(filename)) {
    throw new TypeError("Nome de anexo inválido.");
  }

  let mimeMessage;
  try {
    const boundary = `receipt-${randomBytes(18).toString("hex")}`;
    const encodedSubject = Buffer.from(subject, "utf8").toString("base64");
    const encodedText = wrapBase64(Buffer.from(text, "utf8").toString("base64"));
    const encodedAttachment = wrapBase64(attachment.toString("base64"));
    mimeMessage = [
      `To: ${recipient.trim()}`,
      `Subject: =?UTF-8?B?${encodedSubject}?=`,
      "MIME-Version: 1.0",
      `Content-Type: multipart/mixed; boundary=\"${boundary}\"`,
      "",
      `--${boundary}`,
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      encodedText,
      `--${boundary}`,
      `Content-Type: application/pdf; name=\"${filename}\"`,
      `Content-Disposition: attachment; filename=\"${filename}\"`,
      "Content-Transfer-Encoding: base64",
      "",
      encodedAttachment,
      `--${boundary}--`,
      "",
    ].join("\r\n");
  } catch (error) {
    logAttachmentFailure(error, "mime_prepare", undefined, undefined, requestId, 503);

    const safeError = new Error("Falha segura no envio do recibo por e-mail.", { cause: error });
    safeError.status = 503;
    safeError.isSafe = true;
    safeError.logged = true;

    throw safeError;
  }

  let stage = "oauth_refresh";
  let responseStatus;
  let providerCode;
  let sendRequestStarted = false;
  let explicitProviderRejection = false;
  try {
    const accessToken = await getAccessToken(userId);
    stage = "gmail_api_request";
    sendRequestStarted = true;
    const response = await fetch(SEND_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ raw: Buffer.from(mimeMessage, "utf8").toString("base64url") }),
      signal: AbortSignal.timeout(20000),
    });

    responseStatus = response.status;
    stage = "gmail_api_response";
    let data;
    let responseParsed = true;
    try {
      data = await response.json();
    } catch (parseError) {
      responseParsed = false;
      if (response.ok) throw parseError;
      data = {};
    }
    providerCode = safeProviderCode(data?.error?.status) || safeProviderCode(data?.error?.errors?.[0]?.reason);
    explicitProviderRejection =
      responseParsed && responseStatus >= 400 && responseStatus < 500 && hasExplicitProviderError(data, responseStatus);
    if (!response.ok) throw new Error("Gmail API indisponível.");
    if (typeof data?.id !== "string" || !data.id) {
      throw new Error("Gmail API não confirmou o envio do recibo.");
    }

    return { messageId: data.id };
  } catch (error) {
    responseStatus ??= Number.isInteger(error?.status) ? error.status : undefined;

    providerCode ??= safeProviderCode(error?.providerCode);
    stage = error?.stage || stage;

    const outcomeUncertain = sendRequestStarted && !explicitProviderRejection;
    const safeError = createSafeGmailError(
      error,
      providerCode,
      responseStatus,
      outcomeUncertain
        ? "Não foi possível confirmar se o Gmail aceitou o envio. Verifique a caixa de enviados e o destinatário antes de tentar novamente."
        : "Falha segura no envio do recibo por e-mail.",
    );
    if (outcomeUncertain) safeError.stage = "gmail_send_outcome_uncertain";
    logAttachmentFailure(
      error,
      outcomeUncertain ? "gmail_send_outcome_uncertain" : stage,
      responseStatus,
      providerCode,
      requestId,
      safeError.status,
    );
    throw safeError;
  }
}

export const gmailService = {
  sendGmailMessage,
  sendGmailMessageWithAttachment,
};
