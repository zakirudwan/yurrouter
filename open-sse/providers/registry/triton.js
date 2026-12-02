// NVIDIA Triton — ditambah Fase 2 item 18 (katalog 400+).
// Source: 9RouterX registry (MIT, ~/workspace/9routerx-ref) — data dibaca sebagai teks,
// tidak ada kode 9RouterX yang dijalankan/disalin; entry ditulis ulang ke format YurRouter.
// Catatan: Local fixed-port (preseden ollama-local/sdwebui/coqui): baseUrl localhost port default, tanpa override per-koneksi.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "triton",
  alias: "triton",
  display: {
    name: "NVIDIA Triton",
    icon: "developer_board",
    color: "#76B900",
    textIcon: "NT",
    website: "https://developer.nvidia.com/triton-inference-server",
  },
  category: "apikey",
  noAuth: true,
  authHint: "Server lokal di port default 8000 — jalankan dulu servernya. UI tidak menyediakan override host per-koneksi; key opsional upstream tidak diteruskan (noAuth).",
  transport: {
    baseUrl: "http://localhost:8000/v1/chat/completions",
  },
  passthroughModels: true,
  models: [],
  origin: "9routerx",
};
