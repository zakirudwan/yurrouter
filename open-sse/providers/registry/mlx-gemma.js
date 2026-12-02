// MLX Gemma 26B — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Catatan: Local fixed-port (preseden ollama-local/sdwebui/coqui): baseUrl localhost port default, tanpa override per-koneksi.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "mlx-gemma",
  alias: "mlx-gemma",
  display: {
    name: "MLX Gemma 26B",
    icon: "memory",
    color: "#8B5CF6",
    textIcon: "MG",
    website: "https://github.com/ml-explore/mlx",
  },
  category: "apikey",
  noAuth: true,
  authHint: "Server lokal di port default 11435 — jalankan dulu servernya. UI tidak menyediakan override host per-koneksi; key opsional upstream tidak diteruskan (noAuth).",
  transport: {
    baseUrl: "http://localhost:11435/v1/chat/completions",
  },
  passthroughModels: true,
  models: [],
  origin: "9routerx",
};
