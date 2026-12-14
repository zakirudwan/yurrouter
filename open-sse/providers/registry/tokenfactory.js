// Source: OmniRoute W22 (belum rilis), registry-only. License: MIT.
// Paid BYOK, hasFree false — jangan masuk free pool/auto-onboarding.
export default {
  id: "tokenfactory", alias: "tokenfactory",
  display: { name: "TokenFactory", icon: "router", color: "#A16207", textIcon: "TF", website: "https://tokenfactory.cn/", notice: { text: "Berbayar, tagihan dalam CNY. Bukan free pool.", apiKeyUrl: "https://tokenfactory.cn/" } },
  category: "apikey", hasFree: false,
  transport: { baseUrl: "https://api.tokenfactory.cn/v1/chat/completions" },
  modelsFetcher: { url: "https://api.tokenfactory.cn/v1/models", type: "openai" },
  passthroughModels: true, models: [], origin: "omniroute",
};
