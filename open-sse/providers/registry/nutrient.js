// Nutrient — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "nutrient",
  alias: "nutrient",
  display: {
    name: "Nutrient",
    icon: "hub",
    color: "#3B82F6",
    textIcon: "NU",
    website: "https://nutrient.io",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.nutrient.io/ai/v1/chat/completions",
  },
  passthroughModels: true,
  freeQuotas: [{ amount: 5, unit: "usd", period: "month" }],
  freeNote: "OCR: $5/bln, output free ber-watermark sampai wallet $25 (checked 2026-12-07)",
  serviceKinds: ["llm", "ocr"],
  ocrConfig: { baseUrl: "https://api.nutrient.io/extraction/parse", authHeader: "bearer", documentInputs: ["data"], models: ["text", "structure", "understand", "agentic", "auto"] },
  models: [
    { id: "nutrient-s", name: "nutrient-s" },
    { id: "nutrient-m", name: "nutrient-m" },
  ],
  origin: "9routerx",
};
