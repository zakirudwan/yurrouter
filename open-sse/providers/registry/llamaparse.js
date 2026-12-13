// Source: OmniRoute 69746b0d (belum rilis), provider OCR async. License: MIT.
export default {
  id: "llamaparse", alias: "llamaparse",
  display: { name: "LlamaParse", icon: "document_scanner", color: "#7C3AED", textIcon: "LP", website: "https://www.llamaindex.ai/llamaparse", notice: { apiKeyUrl: "https://cloud.llamaindex.ai" } },
  category: "apikey", hasFree: true,
  freeQuotas: [{ amount: 10000, unit: "credits", period: "month" }],
  freeNote: "10.000 credits/bln pay-as-you-go (checked 2026-12-07)",
  serviceKinds: ["ocr"],
  ocrConfig: { baseUrl: "https://api.cloud.llamaindex.ai/api/v2/parse/upload", authHeader: "bearer", documentInputs: ["data"], models: ["fast", "cost_effective", "agentic", "agentic_plus"], validateUrl: "https://api.cloud.llamaindex.ai/api/v2/parse" },
  models: [], origin: "omniroute",
};
