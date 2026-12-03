const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";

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

  const data = await response.json().catch(() => ({}));

  if (!response.ok || !data.access_token) {
    const reason = data.error_description || data.error || "resposta inválida";
    throw new Error(`Falha ao renovar autorização Google (HTTP ${response.status}): ${reason}`);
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
