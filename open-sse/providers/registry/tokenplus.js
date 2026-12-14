// Source: OmniRoute W22 (belum rilis), registry-only. License: MIT.
// Paid BYOK, hasFree false — jangan masuk free pool/auto-onboarding.
export default {
  id: "tokenplus", alias: "tokenplus",
  display: { name: "TokenPlus", icon: "router", color: "#6D28D9", textIcon: "TP", website: "https://tokenplus.cn/", notice: { text: "Berbayar, tagihan dalam CNY, perlu verifikasi identitas. Tidak ada free tier.", apiKeyUrl: "https://tokenplus.cn/" } },
  category: "apikey", hasFree: false,
  transport: { baseUrl: "https://api.tokenplus.cn/v1/chat/completions" },
  modelsFetcher: { url: "https://api.tokenplus.cn/v1/models", type: "openai" },
  passthroughModels: true, models: [], origin: "omniroute",
};
