// Microsoft Copilot Web — ditambah Fase 3 (katalog tampil >= 400, jalur provider).
// Source: OmniRoute registry + web-cookie constants (MIT, ~/workspace/omniroute-repo)
// — data dibaca sebagai teks, tidak ada kode Omni yang dijalankan/disalin;
// entry ditulis ulang ke format YurRouter. Lane sesi web copilot.microsoft.com (WebSocket); beda dari github (Copilot API).
// Web-cookie: registry entry saja; executor khusus BELUM ada (jalur lain) dan
// flag webCookie default OFF. Jangan anggap lane ini bisa dipakai sebelum
// executor + probe liveness lolos.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "copilot-web",
  alias: "copilot-web",
  display: {
    name: "Microsoft Copilot Web",
    icon: "auto_awesome",
    color: "#0078D4",
    textIcon: "CP",
    website: "https://copilot.microsoft.com",
  },
  category: "webCookie",
  authType: "cookie",
  // Sesi web tidak resmi untuk router: tandai tosAvoid supaya dikecualikan
  // dari pemilihan otomatis (auto) secara bawaan.
  tosAvoid: true,
  authHint: "Paste the access_token from an authenticated copilot.microsoft.com request (DevTools -> Network -> Authorization). Executor web-cookie belum ada di YurRouter (flag webCookie default OFF) — entry registry saja.",
  transport: {
    baseUrl: "wss://copilot.microsoft.com/c/api/chat?api-version=2",
    format: "openai",
    authType: "cookie",
  },
  passthroughModels: true,
  models: [
    { id: "copilot-pro", name: "Copilot Pro (web)" },
    { id: "gpt-4-turbo", name: "GPT-4 Turbo (via Copilot Web)" },
  ],
  origin: "omniroute",
};
