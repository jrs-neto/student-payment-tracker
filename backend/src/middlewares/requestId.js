import { randomUUID } from "node:crypto";

export function requestIdMiddleware(req, res, next) {
  const requestId = randomUUID();
  req.requestId = requestId;
  res.setHeader("X-Request-Id", requestId);
  const sendJson = res.json.bind(res);
  res.json = (body) => {
    if (body && typeof body === "object" && body.error && typeof body.error === "object" && !body.error.requestId) {
      return sendJson({ ...body, error: { ...body.error, requestId } });
    }
    return sendJson(body);
  };
  next();
}
