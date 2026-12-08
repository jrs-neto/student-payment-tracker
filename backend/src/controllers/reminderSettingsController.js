import { reminderSettingsService } from "../services/reminderSettingsService.js";

export const reminderSettingsController = {
  async get(req, res, next) {
    try {
      const settings = await reminderSettingsService.getSettings(req.user.id);
      return res.status(200).json(settings);
    } catch (error) {
      return next(error);
    }
  },

  async update(req, res, next) {
    try {
      const settings = await reminderSettingsService.updateSettings(req.user.id, req.body);

      return res.status(200).json(settings);
    } catch (error) {
      return next(error);
    }
  },
};

export default reminderSettingsController;
