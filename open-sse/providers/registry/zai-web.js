// Z.ai Web — ditambah Fase 3 (katalog tampil >= 400, jalur provider).
// Source: OmniRoute registry + web-cookie constants (MIT, ~/workspace/omniroute-repo)
// — data dibaca sebagai teks, tidak ada kode Omni yang dijalankan/disalin;
// entry ditulis ulang ke format YurRouter. Lane sesi web chat.z.ai; beda dari zai/glm (api.z.ai API key).
// Web-cookie: registry entry saja; executor khusus BELUM ada (jalur lain) dan
// flag webCookie default OFF. Jangan anggap lane ini bisa dipakai sebelum
// executor + probe liveness lolos.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "zai-web",
  alias: "zw",
  display: {
    name: "Z.ai Web",
    icon: "auto_awesome",
    color: "#2563EB",
    textIcon: "ZW",
    website: "https://chat.z.ai",
  },
  category: "webCookie",
  authType: "cookie",
  // Sesi web tidak resmi untuk router: tandai tosAvoid supaya dikecualikan
  // dari pemilihan otomatis (auto) secara bawaan.
  tosAvoid: true,
  authHint: "Copy the token value from chat.z.ai DevTools -> Application -> Local Storage. Executor web-cookie belum ada di YurRouter (flag webCookie default OFF) — entry registry saja.",
  transport: {
    baseUrl: "https://chat.z.ai",
    format: "openai",
    authType: "cookie",
  },
  passthroughModels: true,
  models: [
    { id: "glm-5.3", name: "GLM-5.3 (Z.ai Web)" },
    { id: "glm-5.2", name: "GLM-5.2 (Z.ai Web)" },
  ],
  origin: "omniroute",
};
