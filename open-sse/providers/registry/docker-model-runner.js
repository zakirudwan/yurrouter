// Docker Model Runner — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Catatan: Local fixed-port (preseden ollama-local/sdwebui/coqui): baseUrl localhost port default, tanpa override per-koneksi.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "docker-model-runner",
  alias: "dmr",
  display: {
    name: "Docker Model Runner",
    icon: "inventory_2",
    color: "#2496ED",
    textIcon: "DM",
    website: "https://docs.docker.com/ai/model-runner/",
  },
  category: "apikey",
  noAuth: true,
  authHint: "Server lokal di port default 12434 — jalankan dulu servernya. UI tidak menyediakan override host per-koneksi; key opsional upstream tidak diteruskan (noAuth).",
  transport: {
    baseUrl: "http://localhost:12434/engines/v1/chat/completions",
  },
  passthroughModels: true,
  models: [],
  origin: "9routerx",
};
