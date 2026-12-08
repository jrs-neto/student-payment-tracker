import api from "./api";

export const reminderSettingsService = {
  async getSettings() {
    const { data } = await api.get("/reminder-settings");
    return data;
  },

  async updateSettings(reminderDays) {
    const { data } = await api.put("/reminder-settings", {
      reminder_days: reminderDays,
    });

    return data;
  },
};
