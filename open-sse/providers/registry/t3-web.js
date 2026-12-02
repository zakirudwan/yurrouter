// t3.chat Web — ditambah Fase 3 (katalog tampil >= 400, jalur provider).
// Source: OmniRoute registry + web-cookie constants (MIT, ~/workspace/omniroute-repo)
// — data dibaca sebagai teks, tidak ada kode Omni yang dijalankan/disalin;
// entry ditulis ulang ke format YurRouter. Lane sesi web t3.chat; tidak ada provider t3 lain di registry.
// Web-cookie: registry entry saja; executor khusus BELUM ada (jalur lain) dan
// flag webCookie default OFF. Jangan anggap lane ini bisa dipakai sebelum
// executor + probe liveness lolos.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "t3-web",
  alias: "t3chat",
  display: {
    name: "t3.chat Web",
    icon: "auto_awesome",
    color: "#7C3AED",
    textIcon: "T3",
    website: "https://t3.chat",
  },
  category: "webCookie",
  authType: "cookie",
  // Sesi web tidak resmi untuk router: tandai tosAvoid supaya dikecualikan
  // dari pemilihan otomatis (auto) secara bawaan.
  tosAvoid: true,
  authHint: "Paste the convex-session-id value from t3.chat Local Storage plus the Cookie header from any t3.chat request. Executor web-cookie belum ada di YurRouter (flag webCookie default OFF) — entry registry saja.",
  transport: {
    baseUrl: "https://t3.chat/api/chat",
    format: "openai",
    authType: "cookie",
  },
  passthroughModels: true,
  models: [
    { id: "gpt-5", name: "GPT-5 (via t3.chat)" },
    { id: "claude-sonnet-4", name: "Claude Sonnet 4 (via t3.chat)" },
  ],
  origin: "omniroute",
};
