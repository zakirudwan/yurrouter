// Blackbox Web — ditambah Fase 3 (katalog tampil >= 400, jalur provider).
// Source: OmniRoute registry + web-cookie constants (MIT, ~/workspace/omniroute-repo)
// — data dibaca sebagai teks, tidak ada kode Omni yang dijalankan/disalin;
// entry ditulis ulang ke format YurRouter. Lane sesi web app.blackbox.ai; beda dari blackbox (API key).
// Web-cookie: registry entry saja; executor khusus BELUM ada (jalur lain) dan
// flag webCookie default OFF. Jangan anggap lane ini bisa dipakai sebelum
// executor + probe liveness lolos.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "blackbox-web",
  alias: "bb-web",
  display: {
    name: "Blackbox Web",
    icon: "view_in_ar",
    color: "#1A1A2E",
    textIcon: "BW",
    website: "https://app.blackbox.ai",
  },
  category: "webCookie",
  authType: "cookie",
  // Sesi web tidak resmi untuk router: tandai tosAvoid supaya dikecualikan
  // dari pemilihan otomatis (auto) secara bawaan.
  tosAvoid: true,
  authHint: "Paste your __Secure-authjs.session-token value or full cookie header from app.blackbox.ai. Executor web-cookie belum ada di YurRouter (flag webCookie default OFF) — entry registry saja.",
  transport: {
    baseUrl: "https://app.blackbox.ai/api/chat",
    format: "openai",
    authType: "cookie",
  },
  passthroughModels: true,
  models: [
    { id: "gpt-4-turbo", name: "GPT-4 Turbo (Blackbox Web)" },
    { id: "claude-3-opus", name: "Claude 3 Opus (Blackbox Web)" },
  ],
  origin: "omniroute",
};
