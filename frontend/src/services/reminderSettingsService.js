import api from "./api";

export const reminderSettingsService = {
  async getSettings() {
    const { data } = await api.get("/reminder-settings");
    return data;
  },

  async updateSettings(settings) {
    const payload = Array.isArray(settings) ? { reminder_days: settings } : settings;

    const { data } = await api.put("/reminder-settings", payload);

    return data;
  },
};
