// Kimi Web — ditambah Fase 3 (katalog tampil >= 400, jalur provider).
// Source: OmniRoute registry + web-cookie constants (MIT, ~/workspace/omniroute-repo)
// — data dibaca sebagai teks, tidak ada kode Omni yang dijalankan/disalin;
// entry ditulis ulang ke format YurRouter. Lane sesi web www.kimi.ai; beda dari kimi (Kimi Code OAuth/API key).
// Web-cookie: registry entry saja; executor khusus BELUM ada (jalur lain) dan
// flag webCookie default OFF. Jangan anggap lane ini bisa dipakai sebelum
// executor + probe liveness lolos.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "kimi-web",
  alias: "kimi-web",
  display: {
    name: "Kimi Web",
    icon: "auto_awesome",
    color: "#2563EB",
    textIcon: "KW",
    website: "https://www.kimi.ai",
  },
  category: "webCookie",
  authType: "cookie",
  // Sesi web tidak resmi untuk router: tandai tosAvoid supaya dikecualikan
  // dari pemilihan otomatis (auto) secara bawaan.
  tosAvoid: true,
  authHint: "Paste access_token from www.kimi.ai DevTools -> Application -> Local Storage. Executor web-cookie belum ada di YurRouter (flag webCookie default OFF) — entry registry saja.",
  transport: {
    baseUrl: "https://www.kimi.ai",
    format: "openai",
    authType: "cookie",
  },
  passthroughModels: true,
  models: [
    { id: "k3", name: "K3 (Kimi Web)" },
    { id: "k2d6", name: "K2.6 (Kimi Web)" },
  ],
  origin: "omniroute",
};
