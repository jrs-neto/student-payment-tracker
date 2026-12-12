const SAFE_ERROR_CODES = new Set(["INVALID_PASSWORD", "AUTH_REQUIRED", "23505", "23503", "23514", "23502"]);

function safeLogCode(value) {
  return typeof value === "string" && SAFE_ERROR_CODES.has(value) ? value : undefined;
}

export const errorHandler = (err, req, res, next) => {
  // Tratamento específico para JSON inválido enviado pelo cliente
  if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
    return res.status(400).json({
      error: {
        status: 400,
        message: "JSON inválido enviado no corpo da requisição.",
        ...(req.requestId ? { requestId: req.requestId } : {}),
      },
    });
  }

  // Extrai o código de status do erro
  let statusCode = Number(err.status ?? err.statusCode ?? err.response?.status);

  // Garante um código HTTP válido entre 400 e 599
  if (!Number.isInteger(statusCode) || statusCode < 400 || statusCode > 599) {
    statusCode = 500;
  }

  // Utiliza mensagens controladas para erros conhecidos
  const safeMessages = {
    429: "Você atingiu o limite de requisições. Aguarde antes de tentar novamente.",
    502: "Não foi possível estabelecer comunicação com o serviço de IA.",
    503: "O serviço de IA está temporariamente indisponível. Tente novamente em instantes.",
    504: "O serviço de IA demorou demais para responder. Tente novamente.",
  };

  let message;
  const errorCode = err.isSafe === true && err.code === "INVALID_PASSWORD" ? err.code : undefined;

  // Mensagens explicitamente seguras podem ser exibidas em erros 4xx e 5xx.
  if (
    statusCode >= 400 &&
    statusCode < 600 &&
    err.isSafe === true &&
    typeof err.message === "string" &&
    err.message.trim()
  ) {
    message = err.message.trim();
  } else {
    message = safeMessages[statusCode] || "Ocorreu um erro ao processar a requisição.";
  }

  const isUnexpectedClientError =
    statusCode >= 400 &&
    statusCode < 500 &&
    err.isSafe !== true &&
    err.code !== "AUTH_REQUIRED" &&
    !SAFE_ERROR_CODES.has(err.code);

  // Registra erros inesperados sem expor mensagem, corpo ou dados pessoais.
  if ((statusCode >= 500 || isUnexpectedClientError) && err.logged !== true) {
    console.error(statusCode >= 500 ? "Falha interna na requisicao:" : "Falha inesperada na requisicao:", {
      requestId: req.requestId,
      method: req.method,
      path: typeof req.route?.path === "string" ? `${req.baseUrl || ""}${req.route.path}` : req.baseUrl || "/",
      status: statusCode,
      errorType: typeof err.name === "string" && /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(err.name) ? err.name : "Error",
      code: safeLogCode(err.code),
      stage: typeof err.stage === "string" && /^[a-z_]{1,40}$/.test(err.stage) ? err.stage : undefined,
    });
  }

  return res.status(statusCode).json({
    error: {
      status: statusCode,
      message,
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(errorCode ? { code: errorCode } : {}),
    },
  });
};
