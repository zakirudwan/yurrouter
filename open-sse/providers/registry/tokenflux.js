// Source: OmniRoute W22 (belum rilis), registry-only. License: MIT.
// Paid BYOK, hasFree false — jangan masuk free pool/auto-onboarding.
export default {
  id: "tokenflux", alias: "tokenflux",
  display: { name: "TokenFlux", icon: "router", color: "#155E75", textIcon: "TX", website: "https://tokenflux.dev/", notice: { text: "Berbayar kredit/plan. Key harus dari grup Chat Completions. Resale dilarang — pakai untuk akun sendiri saja.", apiKeyUrl: "https://tokenflux.dev/" } },
  category: "apikey", hasFree: false,
  transport: { baseUrl: "https://tokenflux.dev/v1/chat/completions" },
  modelsFetcher: { url: "https://tokenflux.dev/v1/models", type: "openai" },
  passthroughModels: true, models: [], origin: "omniroute",
};
