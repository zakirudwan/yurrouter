// Claude Web — ditambah Fase 3 (katalog tampil >= 400, jalur provider).
// Source: OmniRoute registry + web-cookie constants (MIT, ~/workspace/omniroute-repo)
// — data dibaca sebagai teks, tidak ada kode Omni yang dijalankan/disalin;
// entry ditulis ulang ke format YurRouter. Lane sesi web claude.ai; beda dari claude (OAuth/API).
// Web-cookie: registry entry saja; executor khusus BELUM ada (jalur lain) dan
// flag webCookie default OFF. Jangan anggap lane ini bisa dipakai sebelum
// executor + probe liveness lolos.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "claude-web",
  alias: "cw",
  display: {
    name: "Claude Web",
    icon: "auto_awesome",
    color: "#D97757",
    textIcon: "CW",
    website: "https://claude.ai",
  },
  category: "webCookie",
  authType: "cookie",
  // Sesi web tidak resmi untuk router: tandai tosAvoid supaya dikecualikan
  // dari pemilihan otomatis (auto) secara bawaan.
  tosAvoid: true,
  authHint: "Paste your session cookie from claude.ai. Executor web-cookie belum ada di YurRouter (flag webCookie default OFF) — entry registry saja.",
  transport: {
    baseUrl: "https://claude.ai/api/organizations",
    format: "openai",
    authType: "cookie",
  },
  passthroughModels: true,
  models: [
    { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6 (web)" },
    { id: "claude-haiku-4-5-20251001", name: "Claude Haiku 4.5 (web)" },
  ],
  origin: "omniroute",
};
