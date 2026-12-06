import { userProfileService } from "../services/userProfileService.js";

export const userProfileController = {
  async get(req, res, next) {
    try {
      return res.status(200).json(await userProfileService.getProfile(req.user.id));
    } catch (error) {
      next(error);
    }
  },

  async patch(req, res, next) {
    try {
      return res.status(200).json(await userProfileService.updateProfile(req.user.id, req.body));
    } catch (error) {
      next(error);
    }
  },

  async getAvatar(req, res, next) {
    try {
      const avatar = await userProfileService.getAvatar(req.user.id);
      return res
        .status(200)
        .set({
          "Content-Type": avatar.mimeType,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        })
        .send(avatar.buffer);
    } catch (error) {
      next(error);
    }
  },

  async putAvatar(req, res, next) {
    try {
      const contentType = String(req.get("content-type") || "").split(";")[0].trim().toLowerCase();
      const profile = await userProfileService.saveAvatar(req.user.id, req.body, contentType);
      return res.status(200).json(profile);
    } catch (error) {
      next(error);
    }
  },

  async deleteAvatar(req, res, next) {
    try {
      await userProfileService.deleteAvatar(req.user.id);
      return res.status(204).end();
    } catch (error) {
      next(error);
    }
  },
};
