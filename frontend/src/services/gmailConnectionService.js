import api from "./api";

export const gmailConnectionService = {
  async getConnection() {
    const { data } = await api.get("/profile/gmail");
    return data;
  },

  async startAuthorization() {
    const { data } = await api.post("/profile/gmail/connect");

    if (!data?.authorizationUrl) {
      throw new Error("Não foi possível iniciar a conexão com o Gmail.");
    }

    return data.authorizationUrl;
  },

  async disconnect() {
    await api.delete("/profile/gmail");
  },
};
