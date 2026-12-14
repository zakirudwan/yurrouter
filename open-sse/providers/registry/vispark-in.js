// Source: OmniRoute 053b89ed (belum rilis; stable v3.8.55), registry wave C5. License: MIT.
// Paid BYOK, hasFree false — jangan masuk free pool/auto-onboarding.
export default {
  id: "vispark-in", alias: "vispark-in",
  display: { name: "Vispark", icon: "router", color: "#B45309", textIcon: "VS", website: "https://vispark.in/", notice: { text: "Berbayar per-token, tidak ada free API terpublikasi. Model ID berawalan vispark/.", apiKeyUrl: "https://vispark.in/" } },
  category: "apikey", hasFree: false,
  transport: { baseUrl: "https://api.lab.vispark.in/v1/chat/completions" },
  modelsFetcher: { url: "https://api.lab.vispark.in/v1/models", type: "openai" },
  passthroughModels: true, models: [], origin: "omniroute",
};
