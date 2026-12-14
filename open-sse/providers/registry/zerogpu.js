// Source: OmniRoute 053b89ed (belum rilis; stable v3.8.55), registry wave C5. License: MIT.
// Paid BYOK, hasFree false — jangan masuk free pool/auto-onboarding.
export default {
  id: "zerogpu", alias: "zerogpu",
  display: { name: "Herogpu", icon: "router", color: "#1D4ED8", textIcon: "HG", website: "https://herogpu.com/", notice: { text: "Pay-as-you-go saldo prabayar. Terms membatasi resale/managed-service — pakai untuk akun sendiri.", apiKeyUrl: "https://herogpu.com/" } },
  category: "apikey", hasFree: false,
  transport: { baseUrl: "https://api.herogpu.com/v1/chat/completions" },
  modelsFetcher: { url: "https://api.herogpu.com/v1/models", type: "openai" },
  passthroughModels: true, models: [], origin: "omniroute",
};
