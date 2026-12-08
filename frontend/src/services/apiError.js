const CONNECTION_MESSAGE = "Não foi possível conectar ao servidor. Verifique sua conexão e tente novamente.";
const TIMEOUT_MESSAGE = "A solicitação demorou mais que o esperado. Tente novamente.";
const GENERIC_MESSAGE = "Não foi possível concluir a solicitação. Tente novamente.";
const SERVER_MESSAGE = "Ocorreu um erro interno. Tente novamente mais tarde.";

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function getSafeMessage(data) {
  const message = isRecord(data?.error) ? data.error.message : undefined;
  return typeof message === "string" && message.trim() ? message.trim() : null;
}

function getSafeRequestId(data) {
  const requestId = isRecord(data?.error) ? data.error.requestId : undefined;
  return typeof requestId === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(requestId) ? requestId : null;
}

async function readErrorBody(response) {
  const data = response?.data;
  if (typeof Blob === "undefined" || !(data instanceof Blob)) return data;
  if (!/\bjson\b|\+json\b/i.test(data.type)) return null;

  try {
    return JSON.parse(await data.text());
  } catch {
    return null;
  }
}

function isPublicAuthRequest(error) {
  const url = typeof error?.config?.url === "string" ? error.config.url : "";
  return /(?:^|\/)auth\/(?:login|register|google)(?:\?|$)/.test(url);
}

function withReference(message, requestId) {
  return requestId ? `${message}\nCódigo de referência: ${requestId}` : message;
}

export async function normalizeApiError(error) {
  const status = error?.response?.status;
  const isTimeout = ["ECONNABORTED", "ETIMEDOUT"].includes(error?.code);
  const isAxiosError = error?.isAxiosError === true || Boolean(error?.config && (error?.request || error?.response));

  if (!Number.isInteger(status)) {
    if (isTimeout) return { message: TIMEOUT_MESSAGE, requestId: null };
    if (isAxiosError) return { message: CONNECTION_MESSAGE, requestId: null };
    return { message: GENERIC_MESSAGE, requestId: null };
  }

  const data = await readErrorBody(error.response);
  const safeMessage = getSafeMessage(data);
  const requestId = getSafeRequestId(data);

  if (status === 401) {
    if (data?.error?.code === "INVALID_PASSWORD" && safeMessage) {
      return { message: safeMessage, requestId };
    }
    const publicAuthRequest = isPublicAuthRequest(error);
    return {
      message: publicAuthRequest
        ? safeMessage || "Não foi possível autenticar. Confira os dados e tente novamente."
        : "Sua sessão expirou ou precisa ser renovada. Entre novamente.",
      requestId,
    };
  }

  if (status === 403) {
    return {
      message: safeMessage || "Você não tem permissão para realizar esta operação.",
      requestId,
    };
  }

  if (status === 429) {
    return {
      message: safeMessage || "Você realizou muitas solicitações em pouco tempo. Aguarde e tente novamente.",
      requestId,
    };
  }

  if (status >= 500) {
    return { message: withReference(safeMessage || SERVER_MESSAGE, requestId), requestId };
  }

  if (status === 400 || status === 409 || (status >= 400 && status < 500)) {
    return { message: safeMessage || GENERIC_MESSAGE, requestId };
  }

  return { message: GENERIC_MESSAGE, requestId: null };
}

export async function getApiErrorMessage(error) {
  const normalized = await normalizeApiError(error);
  return normalized.message;
}
