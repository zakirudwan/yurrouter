// Gizmo — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Catatan: Juga platform FreeLLMAPI tersisa (snapshot 2026.11.30).
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "gizmo",
  alias: "gizmo",
  display: {
    name: "Gizmo",
    icon: "hub",
    color: "#3B82F6",
    textIcon: "GI",
    website: "https://gizmoplatforms.com",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.gizmoplatforms.com/api/v1/chat/completions",
  },
  passthroughModels: true,
  models: [],
  origin: "9routerx",
};
