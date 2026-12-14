// Source: OmniRoute 053b89ed (belum rilis; stable v3.8.55), registry wave C5. License: MIT.
// Paid BYOK, hasFree false — jangan masuk free pool/auto-onboarding.
export default {
  id: "clfaigateway", alias: "clfaigateway",
  display: { name: "CLF AI Gateway", icon: "router", color: "#9A3412", textIcon: "CL", website: "https://clfaigateway.dev/", notice: { text: "Inference prabayar per-token (Cloudflare Workers AI). Satu akun per orang/org; key perlu scope chat + saldo.", apiKeyUrl: "https://clfaigateway.dev/" } },
  category: "apikey", hasFree: false,
  transport: { baseUrl: "https://api.clfaigateway.dev/v1/chat/completions" },
  modelsFetcher: { url: "https://api.clfaigateway.dev/v1/models", type: "openai" },
  passthroughModels: true, models: [], origin: "omniroute",
};
