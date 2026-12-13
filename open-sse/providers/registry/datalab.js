// Source: OmniRoute 69746b0d (belum rilis), provider OCR async. License: MIT.
// ToS §7 melarang pemakaian untuk pihak ketiga tanpa izin tertulis — tosAvoid.
export default {
  id: "datalab", alias: "datalab",
  display: { name: "Datalab", icon: "document_scanner", color: "#059669", textIcon: "DL", website: "https://www.datalab.to", notice: { apiKeyUrl: "https://www.datalab.to/app/keys" } },
  category: "apikey", hasFree: true, tosAvoid: true,
  freeQuotas: [{ amount: 5, unit: "usd", period: "once" }],
  freeNote: "Kredit $5-10 sekali (checked 2026-12-07)",
  serviceKinds: ["ocr"],
  ocrConfig: { baseUrl: "https://www.datalab.to/api/v1/convert", authHeader: "x-api-key", documentInputs: ["data"], models: ["lite", "fast", "balanced", "accurate"], validateUrl: "https://www.datalab.to/api/v1/user_health" },
  models: [], origin: "omniroute",
};
