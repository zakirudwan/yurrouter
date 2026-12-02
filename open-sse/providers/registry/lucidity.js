// Lucidity — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "lucidity",
  alias: "lucidity",
  display: {
    name: "Lucidity",
    icon: "hub",
    color: "#3B82F6",
    textIcon: "LU",
    website: "https://lucidity.sh",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://composite.lucidity.sh/v1/chat/completions",
  },
  passthroughModels: true,
  models: [
    { id: "synth-2.5-preview", name: "synth-2.5-preview" },
  ],
  origin: "9routerx",
};
