// Source: OmniRoute W22 (belum rilis), registry-only. License: MIT.
// Paid BYOK, hasFree false — jangan masuk free pool/auto-onboarding.
export default {
  id: "matrixorigin", alias: "matrixorigin",
  display: { name: "Genesis", icon: "router", color: "#047857", textIcon: "GN", website: "https://matrixorigin.cn/genesis", notice: { text: "Berbayar pakai credits, perlu verifikasi identitas. Resale dilarang — pakai untuk akun sendiri saja.", apiKeyUrl: "https://matrixorigin.cn/genesis" } },
  category: "apikey", hasFree: false,
  transport: { baseUrl: "https://token.moi.matrixorigin.cn/v1/chat/completions" },
  modelsFetcher: { url: "https://token.moi.matrixorigin.cn/v1/models", type: "openai" },
  passthroughModels: true, models: [], origin: "omniroute",
};
