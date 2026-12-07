import { gmailConnectionService } from "../services/gmailConnectionService.js";

function getFrontendUrl() {
  const configuredUrl = process.env.FRONTEND_URL?.trim();

  if (!configuredUrl) {
    throw new Error("FRONTEND_URL não configurada.");
  }

  return configuredUrl.replace(/\/+$/, "");
}

export const gmailConnectionController = {
  async get(req, res, next) {
    try {
      const connection = await gmailConnectionService.getConnection(req.user.id);
      return res.status(200).json(connection);
    } catch (error) {
      next(error);
    }
  },

  async connect(req, res, next) {
    try {
      const authorizationUrl = await gmailConnectionService.startAuthorization(req.user.id);

      return res.status(200).json({ authorizationUrl });
    } catch (error) {
      next(error);
    }
  },

  async callback(req, res, next) {
    let frontendUrl;

    try {
      frontendUrl = getFrontendUrl();

      await gmailConnectionService.completeAuthorization({
        code: req.query.code,
        state: req.query.state,
        providerError: req.query.error,
      });

      return res.redirect(302, `${frontendUrl}/?gmail_connection=success`);
    } catch (error) {
      if (!frontendUrl) {
        return next(error);
      }

      const status = error.status === 400 || error.status === 403 ? "failed" : "error";

      return res.redirect(302, `${frontendUrl}/?gmail_connection=${status}`);
    }
  },

  async disconnect(req, res, next) {
    try {
      await gmailConnectionService.disconnect(req.user.id);
      return res.status(204).end();
    } catch (error) {
      next(error);
    }
  },
};
