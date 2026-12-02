// HuggingChat — ditambah Fase 3 (katalog tampil >= 400, jalur provider).
// Source: OmniRoute registry + web-cookie constants (MIT, ~/workspace/omniroute-repo)
// — data dibaca sebagai teks, tidak ada kode Omni yang dijalankan/disalin;
// entry ditulis ulang ke format YurRouter. Lane sesi web huggingface.co/chat; beda dari huggingface (Inference API).
// Web-cookie: registry entry saja; executor khusus BELUM ada (jalur lain) dan
// flag webCookie default OFF. Jangan anggap lane ini bisa dipakai sebelum
// executor + probe liveness lolos.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "huggingchat",
  alias: "huggingchat",
  display: {
    name: "HuggingChat",
    icon: "auto_awesome",
    color: "#FFD21E",
    textIcon: "HC",
    website: "https://huggingface.co/chat",
  },
  category: "webCookie",
  authType: "cookie",
  // Sesi web tidak resmi untuk router: tandai tosAvoid supaya dikecualikan
  // dari pemilihan otomatis (auto) secara bawaan.
  tosAvoid: true,
  authHint: "Paste the full Cookie header from huggingface.co/chat (should include hf-chat). Executor web-cookie belum ada di YurRouter (flag webCookie default OFF) — entry registry saja.",
  transport: {
    baseUrl: "https://huggingface.co/chat/conversation",
    format: "openai",
    authType: "cookie",
  },
  passthroughModels: true,
  models: [
    { id: "deepseek-ai/DeepSeek-V4-Pro", name: "DeepSeek V4 Pro (HuggingChat)" },
    { id: "google/gemma-4-31B-it", name: "Gemma 4 31B (HuggingChat)" },
  ],
  origin: "omniroute",
};
