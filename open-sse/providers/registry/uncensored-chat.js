// Source: OmniRoute 7ee32f198 (belum rilis), registry/uncensored-chat. License: MIT.
// API key hanya paid plan; resale butuh izin tertulis eksplisit.
export default {
  id: "uncensored-chat", alias: "uncensored-chat",
  display: { name: "Uncensored Chat", icon: "api", color: "#7C3AED", textIcon: "UC", website: "https://uncensored.chat/", notice: { apiKeyUrl: "https://uncensored.chat/" } },
  category: "apikey", tosAvoid: true,
  transport: { baseUrl: "https://uncensored.chat/api/v1/chat/completions" },
  modelsFetcher: { url: "https://uncensored.chat/api/v1/models", type: "openai" },
  passthroughModels: true, models: [], origin: "omniroute",
};
