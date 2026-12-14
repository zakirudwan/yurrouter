// Source: OmniRoute W22 (belum rilis), registry-only. License: MIT.
// Paid BYOK, hasFree false — jangan masuk free pool/auto-onboarding.
export default {
  id: "jiekou", alias: "jiekou",
  display: { name: "JieKou AI", icon: "router", color: "#B91C1C", textIcon: "JK", website: "https://jiekou.ai/", notice: { text: "Prabayar (top-up saldo dulu). Endpoint alternatif: api.highwayapi.ai bila endpoint utama bermasalah.", apiKeyUrl: "https://jiekou.ai/" } },
  category: "apikey", hasFree: false,
  transport: { baseUrl: "https://api.jiekou.ai/openai/v1/chat/completions" },
  modelsFetcher: { url: "https://api.jiekou.ai/openai/v1/models", type: "openai" },
  passthroughModels: true, models: [], origin: "omniroute",
};
