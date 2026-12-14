// Source: OmniRoute W22 (belum rilis), registry-only. License: MIT.
// Paid BYOK, hasFree false — jangan masuk free pool/auto-onboarding.
export default {
  id: "pipellm", alias: "pipellm",
  display: { name: "PipeLLM", icon: "router", color: "#1E40AF", textIcon: "PL", website: "https://pipellm.ai/", notice: { text: "Aggregator berbayar BYOK, tidak ada free tier terpublikasi. Bukan free pool.", apiKeyUrl: "https://pipellm.ai/" } },
  category: "apikey", hasFree: false,
  transport: { baseUrl: "https://api.pipellm.ai/v1/chat/completions" },
  modelsFetcher: { url: "https://api.pipellm.ai/v1/models", type: "openai" },
  passthroughModels: true, models: [], origin: "omniroute",
};
