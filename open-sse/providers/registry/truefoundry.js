// TrueFoundry AI Gateway — ditambah Fase 2 item 18 (katalog 400+).
// Source: dokumentasi publik provider (endpoint OpenAI-compatible), dicek 2026-12-02.
// Catatan: Model format <provider-account>/<model>; akun provider harus dikonfigurasi dulu di workspace TrueFoundry.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "truefoundry",
  alias: "truefoundry",
  display: {
    name: "TrueFoundry AI Gateway",
    icon: "hub",
    color: "#65A30D",
    textIcon: "TA",
    website: "https://www.truefoundry.com",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://gateway.truefoundry.ai/chat/completions",
  },
  passthroughModels: true,
  models: [],
  origin: "public-docs",
};
