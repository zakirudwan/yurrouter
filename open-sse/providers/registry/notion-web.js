// Notion AI Web — ditambah Fase 3 (katalog tampil >= 400, jalur provider).
// Source: OmniRoute registry + web-cookie constants (MIT, ~/workspace/omniroute-repo)
// — data dibaca sebagai teks, tidak ada kode Omni yang dijalankan/disalin;
// entry ditulis ulang ke format YurRouter. Lane sesi web Notion AI (endpoint internal tidak terdokumentasi); model seed dikosongkan sampai executor ada.
// Web-cookie: registry entry saja; executor khusus BELUM ada (jalur lain) dan
// flag webCookie default OFF. Jangan anggap lane ini bisa dipakai sebelum
// executor + probe liveness lolos.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "notion-web",
  alias: "nw",
  display: {
    name: "Notion AI Web",
    icon: "auto_awesome",
    color: "#000000",
    textIcon: "NW",
    website: "https://www.notion.so",
  },
  category: "webCookie",
  authType: "cookie",
  // Sesi web tidak resmi untuk router: tandai tosAvoid supaya dikecualikan
  // dari pemilihan otomatis (auto) secara bawaan.
  tosAvoid: true,
  authHint: "Paste only the token_v2 cookie VALUE from app.notion.com (DevTools -> Application -> Cookies -> token_v2). Executor web-cookie belum ada di YurRouter (flag webCookie default OFF) — entry registry saja.",
  transport: {
    baseUrl: "https://app.notion.com/api/v3/runInferenceTranscript",
    format: "openai",
    authType: "cookie",
  },
  passthroughModels: true,
  models: [],
  origin: "omniroute",
};
