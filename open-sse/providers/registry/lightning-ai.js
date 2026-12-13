// Source: OmniRoute 7ee32f198 (belum rilis), registry/lightning-ai. License: MIT.
// manualRoutingOnly -> excludedFromAuto; bare model id tidak menginfer provider ini.
export default {
  id: "lightning-ai", alias: "lightning-ai",
  display: { name: "Lightning AI", icon: "api", color: "#6D28D9", textIcon: "LA", website: "https://lightning.ai/", notice: { apiKeyUrl: "https://lightning.ai/" } },
  category: "apikey", excludedFromAuto: true,
  transport: { baseUrl: "https://lightning.ai/api/v1/chat/completions" },
  passthroughModels: true,
  models: [{ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash" }],
  origin: "omniroute",
};
