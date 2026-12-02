// llama.cpp — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Catatan: Local fixed-port (preseden ollama-local/sdwebui/coqui): baseUrl localhost port default, tanpa override per-koneksi.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "llama-cpp",
  alias: "llamacpp",
  display: {
    name: "llama.cpp",
    icon: "memory",
    color: "#795548",
    textIcon: "LC",
    website: "https://github.com/ggml-org/llama.cpp",
  },
  category: "apikey",
  noAuth: true,
  authHint: "Server lokal di port default 8080 — jalankan dulu servernya. UI tidak menyediakan override host per-koneksi; key opsional upstream tidak diteruskan (noAuth).",
  transport: {
    baseUrl: "http://127.0.0.1:8080/v1/chat/completions",
  },
  passthroughModels: true,
  models: [],
  origin: "9routerx",
};
