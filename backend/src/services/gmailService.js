import { randomBytes } from "node:crypto";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";

const SAFE_PROVIDER_CODES = new Set([
  "invalid_grant", "invalid_client", "unauthorized_client", "invalid_scope", "access_denied",
  "authError", "insufficientPermissions", "rateLimitExceeded", "backendError",
  "invalidArgument", "notFound", "failedPrecondition", "accessNotConfigured",
]);

function safeProviderCode(value) {
  return typeof value === "string" && SAFE_PROVIDER_CODES.has(value) ? value : undefined;
}

function logAttachmentFailure(error, stage, status, providerCode, requestId) {
  console.error("Falha no envio de recibo pelo Gmail:", {
    stage,
    ...(typeof requestId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId) ? { requestId } : {}),
    errorType: typeof error?.name === "string" && /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(error.name) ? error.name : "Error",
    status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined,
    providerCode: safeProviderCode(providerCode),
  });
}

let cachedAccessToken = null;
let accessTokenExpiresAt = 0;

function getRequiredEnvironmentValue(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Variável obrigatória ausente: ${name}`);
  }
  return value;
}

async function getAccessToken() {
  if (cachedAccessToken && accessTokenExpiresAt > Date.now() + 60000) {
    return cachedAccessToken;
  }

  const clientId = getRequiredEnvironmentValue("GMAIL_OAUTH_CLIENT_ID");
  const clientSecret = getRequiredEnvironmentValue("GMAIL_OAUTH_CLIENT_SECRET");
  const refreshToken = getRequiredEnvironmentValue("GMAIL_OAUTH_REFRESH_TOKEN");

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
      const error = new Error("OAuth response parsing failed.", { cause: parseError });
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

  cachedAccessToken = data.access_token;
  accessTokenExpiresAt = Date.now() + Math.max(Number(data.expires_in) || 3600, 60) * 1000;

  return cachedAccessToken;
}

export async function sendGmailMessage({ recipient, subject, text }) {
  if (typeof recipient !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    throw new TypeError("Destinatário de e-mail inválido.");
  }
  if (typeof subject !== "string" || !subject.trim() || /[\r\n]/.test(subject)) {
    throw new TypeError("Assunto do e-mail inválido.");
  }
  if (typeof text !== "string" || !text.trim()) {
    throw new TypeError("Corpo do e-mail inválido.");
  }

  const accessToken = await getAccessToken();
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

  const raw = Buffer.from(mimeMessage, "utf8").toString("base64url");
  const response = await fetch(SEND_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ raw }),
    signal: AbortSignal.timeout(20000),
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok || !data.id) {
    const reason = data.error?.message || "resposta inválida";
    throw new Error(`Falha no envio pela Gmail API (HTTP ${response.status}): ${reason}`);
  }

  return { messageId: data.id };
}

function wrapBase64(value) {
  return value.match(/.{1,76}/g)?.join("\r\n") || "";
}

export async function sendGmailMessageWithAttachment({ recipient, subject, text, attachment, filename, requestId }) {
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
    logAttachmentFailure(error, "mime_prepare", undefined, undefined, requestId);
    const safeError = new Error("Falha segura no envio do recibo por e-mail.", { cause: error });
    safeError.logged = true;
    throw safeError;
  }

  let stage = "oauth_refresh";
  let responseStatus;
  let providerCode;
  try {
    const accessToken = await getAccessToken();
    stage = "gmail_api_request";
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
    try {
      data = await response.json();
    } catch (parseError) {
      if (response.ok) throw parseError;
      data = {};
    }
    providerCode = safeProviderCode(data?.error?.status) || safeProviderCode(data?.error?.errors?.[0]?.reason);
    if (!response.ok) throw new Error("Gmail API indisponível.");
    return data.id ? { messageId: data.id } : {};
  } catch (error) {
    responseStatus ??= Number.isInteger(error?.status) ? error.status : undefined;
    providerCode ??= safeProviderCode(error?.providerCode);
    stage = error?.stage || stage;
    logAttachmentFailure(error, stage, responseStatus, providerCode, requestId);
    const safeError = new Error("Falha segura no envio do recibo por e-mail.", { cause: error });
    safeError.logged = true;
    throw safeError;
  }
}

export const gmailService = {
  sendGmailMessage,
  sendGmailMessageWithAttachment,
};
