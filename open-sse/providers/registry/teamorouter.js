// Source: OmniRoute 7ee32f198 (belum rilis), registry/teamorouter. License: MIT.
// ToS: resale butuh izin tertulis; model "Free" tetap ditagih — tosAvoid.
export default {
  id: "teamorouter", alias: "teamorouter",
  display: { name: "TeamoRouter", icon: "router", color: "#1D4ED8", textIcon: "TR", website: "https://teamorouter.com/", notice: { apiKeyUrl: "https://teamorouter.com/" } },
  category: "apikey", tosAvoid: true,
  transport: { baseUrl: "https://api.teamorouter.com/v1/chat/completions" },
  modelsFetcher: { url: "https://api.teamorouter.com/v1/models", type: "openai" },
  passthroughModels: true, models: [], origin: "omniroute",
};
