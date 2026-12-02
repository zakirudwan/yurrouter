// Sail — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Catatan: Upstream memakai wire OpenAI Responses (polling di 9RouterX); YurRouter format openai-responses dipakai apa adanya.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "sail",
  alias: "sail",
  display: {
    name: "Sail",
    icon: "hub",
    color: "#6366F1",
    textIcon: "SA",
    website: "https://sailresearch.com",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.sailresearch.com/v1/responses",
    format: "openai-responses",
  },
  passthroughModels: true,
  models: [
    { id: "openai/gpt-oss-120b", name: "openai/gpt-oss-120b" },
  ],
  origin: "9routerx",
};
