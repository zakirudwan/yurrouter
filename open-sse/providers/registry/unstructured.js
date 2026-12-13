// Source: OmniRoute 69746b0d (belum rilis), provider OCR async. License: MIT.
// ToS §3.2(a): data pelanggan boleh dipakai melatih model mereka — tosAvoid.
export default {
  id: "unstructured", alias: "unstructured",
  display: { name: "Unstructured", icon: "document_scanner", color: "#D97706", textIcon: "UN", website: "https://unstructured.io", notice: { apiKeyUrl: "https://unstructured.io" } },
  category: "apikey", hasFree: true, tosAvoid: true,
  freeQuotas: [{ amount: 150, unit: "usd", period: "once" }],
  freeNote: "Kredit $150 sekali; data boleh dipakai training per ToS (checked 2026-12-07)",
  serviceKinds: ["ocr"],
  ocrConfig: { baseUrl: "https://transform.unstructured.io/api/v2/parse", authHeader: "unstructured-api-key", documentInputs: ["data"], models: ["balanced", "best"], validateUrl: "https://transform.unstructured.io/api/v2/jobs?limit=1" },
  models: [], origin: "omniroute",
};
