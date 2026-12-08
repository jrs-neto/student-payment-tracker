import { createHash, createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import jwt from "jsonwebtoken";
import { OAuth2Client } from "google-auth-library";

import { gmailConnectionModel } from "../models/gmailConnectionModel.js";

const GOOGLE_GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.send";
const OAUTH_STATE_TTL_SECONDS = 600;
const OAUTH_STATE_ISSUER = "student-payment-tracker";
const OAUTH_STATE_AUDIENCE = "student-payment-tracker-gmail-oauth";
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function createSafeError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  error.isSafe = true;
  return error;
}

function validateUserId(userId) {
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw createSafeError("Usuário autenticado inválido.", 401);
  }
}

function getOAuthConfiguration() {
  const clientId = process.env.GMAIL_OAUTH_CLIENT_ID;
  const clientSecret = process.env.GMAIL_OAUTH_CLIENT_SECRET;
  const redirectUri = process.env.GMAIL_OAUTH_REDIRECT_URI;

  if (!clientId || !clientSecret || !redirectUri) {
    throw new Error("Configuração OAuth do Gmail incompleta.");
  }

  return { clientId, clientSecret, redirectUri };
}

function createOAuthClient() {
  const { clientId, clientSecret, redirectUri } = getOAuthConfiguration();

  return new OAuth2Client(clientId, clientSecret, redirectUri);
}

function getStateSigningKey() {
  const jwtSecret = process.env.JWT_SECRET;

  if (!jwtSecret || jwtSecret.length < 32) {
    throw new Error("JWT_SECRET não configurado corretamente.");
  }

  // Derivação de chave exclusiva para o state OAuth Gmail.
  return createHmac("sha256", jwtSecret).update("student-payment-tracker:gmail-oauth-state:v1").digest();
}

function getEncryptionKey() {
  const configuredKey = process.env.GMAIL_TOKEN_ENCRYPTION_KEY?.trim();

  if (!configuredKey) {
    throw new Error("GMAIL_TOKEN_ENCRYPTION_KEY não configurada.");
  }

  let key;

  if (/^[a-f0-9]{64}$/i.test(configuredKey)) {
    key = Buffer.from(configuredKey, "hex");
  } else {
    // Aceita Base64 padrão, com padding canônico.
    const isValidBase64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(configuredKey);

    if (!isValidBase64) {
      throw new Error("GMAIL_TOKEN_ENCRYPTION_KEY possui formato inválido.");
    }

    key = Buffer.from(configuredKey, "base64");

    if (key.toString("base64") !== configuredKey) {
      throw new Error("GMAIL_TOKEN_ENCRYPTION_KEY possui formato inválido.");
    }
  }

  if (key.length !== 32) {
    throw new Error("GMAIL_TOKEN_ENCRYPTION_KEY deve representar exatamente 32 bytes.");
  }

  return key;
}

function hashState(state) {
  return createHash("sha256").update(state).digest("hex");
}

function encryptRefreshToken(refreshToken) {
  const key = getEncryptionKey();
  const iv = randomBytes(12);

  const cipher = createCipheriv("aes-256-gcm", key, iv);

  const encrypted = Buffer.concat([cipher.update(refreshToken, "utf8"), cipher.final()]);

  const authTag = cipher.getAuthTag();

  return ["v1", iv.toString("base64url"), authTag.toString("base64url"), encrypted.toString("base64url")].join(".");
}

function decryptRefreshToken(encryptedValue) {
  try {
    const [version, encodedIv, encodedTag, encodedData] = encryptedValue.split(".");

    if (version !== "v1" || !encodedIv || !encodedTag || !encodedData) {
      throw new Error("Formato inválido.");
    }

    const key = getEncryptionKey();
    const iv = Buffer.from(encodedIv, "base64url");
    const authTag = Buffer.from(encodedTag, "base64url");
    const encrypted = Buffer.from(encodedData, "base64url");

    if (iv.length !== 12 || authTag.length !== 16 || encrypted.length === 0) {
      throw new Error("Dados criptográficos inválidos.");
    }

    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(authTag);

    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("Não foi possível recuperar a credencial Gmail armazenada.");
  }
}

function validateOAuthState(state) {
  if (typeof state !== "string" || state.length > 4096) {
    throw createSafeError("Autorização Gmail inválida ou expirada.", 400);
  }

  let decoded;

  try {
    decoded = jwt.verify(state, getStateSigningKey(), {
      algorithms: ["HS256"],
      issuer: OAUTH_STATE_ISSUER,
      audience: OAUTH_STATE_AUDIENCE,
    });
  } catch {
    throw createSafeError("Autorização Gmail inválida ou expirada.", 400);
  }

  if (
    !decoded ||
    typeof decoded !== "object" ||
    !/^[1-9]\d*$/.test(String(decoded.sub)) ||
    typeof decoded.jti !== "string" ||
    decoded.purpose !== "gmail_connection"
  ) {
    throw createSafeError("Autorização Gmail inválida ou expirada.", 400);
  }

  return decoded;
}

export const gmailConnectionService = {
  async getConnection(userId) {
    validateUserId(userId);

    const connection = await gmailConnectionModel.findByUserId(userId);

    if (!connection) {
      return {
        connected: false,
        gmail_email: null,
        created_at: null,
      };
    }

    return {
      connected: true,
      gmail_email: connection.gmail_email,
      created_at: connection.created_at,
    };
  },

  async startAuthorization(userId) {
    validateUserId(userId);

    const oauthClient = createOAuthClient();

    const jti = randomBytes(32).toString("base64url");

    const state = jwt.sign(
      {
        sub: String(userId),
        jti,
        purpose: "gmail_connection",
      },
      getStateSigningKey(),
      {
        algorithm: "HS256",
        issuer: OAUTH_STATE_ISSUER,
        audience: OAUTH_STATE_AUDIENCE,
        expiresIn: OAUTH_STATE_TTL_SECONDS,
      },
    );

    const expiresAt = new Date(Date.now() + OAUTH_STATE_TTL_SECONDS * 1000);

    await gmailConnectionModel.saveOAuthState({
      stateHash: hashState(state),
      userId,
      expiresAt,
    });

    const authorizationUrl = oauthClient.generateAuthUrl({
      access_type: "offline",
      prompt: "consent select_account",
      include_granted_scopes: true,
      scope: ["openid", "email", GOOGLE_GMAIL_SCOPE],
      state,
    });

    return authorizationUrl;
  },

  async completeAuthorization({ code, state, providerError }) {
    const decodedState = validateOAuthState(state);

    const consumedState = await gmailConnectionModel.consumeOAuthState(hashState(state));

    if (
      !consumedState ||
      consumedState.is_valid !== true ||
      Number(consumedState.user_id) !== Number(decodedState.sub)
    ) {
      throw createSafeError("Autorização Gmail inválida ou expirada.", 400);
    }

    if (providerError) {
      throw createSafeError("A autorização Gmail foi cancelada ou recusada.", 400);
    }

    if (typeof code !== "string" || !code.trim()) {
      throw createSafeError("O Google não retornou um código de autorização válido.", 400);
    }

    const oauthClient = createOAuthClient();
    const { clientId } = getOAuthConfiguration();

    let tokens;

    try {
      const response = await oauthClient.getToken(code);
      tokens = response.tokens;
    } catch {
      throw createSafeError("Não foi possível concluir a autorização Gmail.", 400);
    }

    if (!tokens?.refresh_token || !tokens?.id_token) {
      throw createSafeError("O Google não forneceu todas as credenciais necessárias. Tente autorizar novamente.", 400);
    }

    const grantedScopes = String(tokens.scope || "").split(/\s+/);

    if (!grantedScopes.includes(GOOGLE_GMAIL_SCOPE)) {
      throw createSafeError("A autorização não concedeu permissão para enviar e-mails pelo Gmail.", 403);
    }

    let payload;

    try {
      const ticket = await oauthClient.verifyIdToken({
        idToken: tokens.id_token,
        audience: clientId,
      });

      payload = ticket.getPayload();
    } catch {
      throw createSafeError("Não foi possível confirmar a conta Google autorizada.", 400);
    }

    if (!payload || typeof payload.email !== "string" || payload.email_verified !== true) {
      throw createSafeError("O Google não confirmou o endereço de e-mail autorizado.", 400);
    }

    const gmailEmail = payload.email.trim().toLowerCase();

    if (!EMAIL_PATTERN.test(gmailEmail) || gmailEmail.length > 320) {
      throw createSafeError("O Google retornou um endereço de e-mail inválido.", 400);
    }

    const encryptedRefreshToken = encryptRefreshToken(tokens.refresh_token);
    const userId = Number(decodedState.sub);

    const connection = await gmailConnectionModel.saveConnection(userId, gmailEmail, encryptedRefreshToken);

    return {
      connected: true,
      gmail_email: connection.gmail_email,
      created_at: connection.created_at,
    };
  },

  async disconnect(userId) {
    validateUserId(userId);
    await gmailConnectionModel.deleteConnection(userId);
  },

  async getRefreshToken(userId) {
    validateUserId(userId);

    const encryptedToken = await gmailConnectionModel.findEncryptedRefreshTokenByUserId(userId);

    if (!encryptedToken) {
      throw createSafeError("Nenhuma conta Gmail está conectada para este usuário.", 409);
    }

    return decryptRefreshToken(encryptedToken);
  },
};
