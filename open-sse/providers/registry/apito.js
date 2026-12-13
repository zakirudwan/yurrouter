// Source: OmniRoute 7ee32f198 (belum rilis; stable v3.8.55), registry/apito. License: MIT.
// ToS Apito melarang packaging sebagai external API relay — tosAvoid.
export default {
  id: "apito", alias: "apito",
  display: { name: "Apito", icon: "router", color: "#B45309", textIcon: "AP", website: "https://apito.ai/en/", notice: { apiKeyUrl: "https://apito.ai/en/" } },
  category: "apikey", tosAvoid: true,
  transport: { baseUrl: "https://gw.apito.ai/v1/messages", format: "claude" },
  modelsFetcher: { url: "https://gw.apito.ai/v1/models", type: "openai" },
  passthroughModels: true, models: [], origin: "omniroute",
};
