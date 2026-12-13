// Source: OmniRoute 69746b0d (belum rilis), provider OCR. License: MIT.
// Kuota free per-IP/hari — relay multi-user cepat kena limit.
export default {
  id: "ocr-space", alias: "ocr-space",
  display: { name: "OCR.space", icon: "document_scanner", color: "#2563EB", textIcon: "OC", website: "https://ocr.space", notice: { apiKeyUrl: "https://ocr.space/ocrapi/freekey" } },
  category: "apikey", hasFree: true,
  freeQuotas: [{ amount: 25000, unit: "requests", period: "month" }],
  freeNote: "25.000 req/bln, 500/hari/IP, maks 1MB & 3 halaman PDF (checked 2026-12-07)",
  serviceKinds: ["ocr"],
  ocrConfig: { baseUrl: "https://api.ocr.space/parse/image", authHeader: "apikey", documentInputs: ["url", "data"], models: ["1", "2", "3"] },
  models: [], origin: "omniroute",
};
