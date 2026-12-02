// LM Studio — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Catatan: Local fixed-port (preseden ollama-local/sdwebui/coqui): baseUrl localhost port default, tanpa override per-koneksi.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "lm-studio",
  alias: "lmstudio",
  display: {
    name: "LM Studio",
    icon: "server",
    color: "#4A148C",
    textIcon: "LS",
    website: "https://lmstudio.ai",
  },
  category: "apikey",
  noAuth: true,
  authHint: "Server lokal di port default 1234 — jalankan dulu servernya. UI tidak menyediakan override host per-koneksi; key opsional upstream tidak diteruskan (noAuth).",
  transport: {
    baseUrl: "http://localhost:1234/v1/chat/completions",
  },
  passthroughModels: true,
  models: [],
  origin: "9routerx",
};
