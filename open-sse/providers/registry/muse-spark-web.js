// Muse Spark Web (Meta AI) — ditambah Fase 3 (katalog tampil >= 400, jalur provider).
// Source: OmniRoute registry + web-cookie constants (MIT, ~/workspace/omniroute-repo)
// — data dibaca sebagai teks, tidak ada kode Omni yang dijalankan/disalin;
// entry ditulis ulang ke format YurRouter. Lane sesi web meta.ai; beda dari muse/muse-web (muse.ai).
// Web-cookie: registry entry saja; executor khusus BELUM ada (jalur lain) dan
// flag webCookie default OFF. Jangan anggap lane ini bisa dipakai sebelum
// executor + probe liveness lolos.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "muse-spark-web",
  alias: "ms-web",
  display: {
    name: "Muse Spark Web (Meta AI)",
    icon: "auto_awesome",
    color: "#0866FF",
    textIcon: "MS",
    website: "https://www.meta.ai",
  },
  category: "webCookie",
  authType: "cookie",
  // Sesi web tidak resmi untuk router: tandai tosAvoid supaya dikecualikan
  // dari pemilihan otomatis (auto) secara bawaan.
  tosAvoid: true,
  authHint: "Paste your ecto_1_sess cookie AND the ecto1:... WS auth token from meta.ai. Executor web-cookie belum ada di YurRouter (flag webCookie default OFF) — entry registry saja.",
  transport: {
    baseUrl: "https://www.meta.ai/api/graphql",
    format: "openai",
    authType: "cookie",
  },
  passthroughModels: true,
  models: [
    { id: "muse-spark", name: "Muse Spark" },
    { id: "muse-spark-thinking", name: "Muse Spark Thinking" },
  ],
  origin: "omniroute",
};
