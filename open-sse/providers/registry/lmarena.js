// Arena Web (LMArena) — ditambah Fase 3 (katalog tampil >= 400, jalur provider).
// Source: OmniRoute registry + web-cookie constants (MIT, ~/workspace/omniroute-repo)
// — data dibaca sebagai teks, tidak ada kode Omni yang dijalankan/disalin;
// entry ditulis ulang ke format YurRouter. Lane sesi web arena.ai (dulu LMArena), katalog Direct-chat statis di Omni; model seed dikosongkan sampai executor ada.
// Web-cookie: registry entry saja; executor khusus BELUM ada (jalur lain) dan
// flag webCookie default OFF. Jangan anggap lane ini bisa dipakai sebelum
// executor + probe liveness lolos.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "lmarena",
  alias: "lma",
  display: {
    name: "Arena Web (LMArena)",
    icon: "auto_awesome",
    color: "#FF6B6B",
    textIcon: "AR",
    website: "https://arena.ai",
  },
  category: "webCookie",
  authType: "cookie",
  // Sesi web tidak resmi untuk router: tandai tosAvoid supaya dikecualikan
  // dari pemilihan otomatis (auto) secara bawaan.
  tosAvoid: true,
  authHint: "Paste the full Cookie header from arena.ai (include arena-auth-prod-v1.0/.1 and cf_clearance when present). Executor web-cookie belum ada di YurRouter (flag webCookie default OFF) — entry registry saja.",
  transport: {
    baseUrl: "https://arena.ai/nextjs-api/stream/create-evaluation",
    format: "openai",
    authType: "cookie",
  },
  passthroughModels: true,
  models: [],
  origin: "omniroute",
};
