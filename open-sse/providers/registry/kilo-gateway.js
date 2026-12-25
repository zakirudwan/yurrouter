// Kilo Gateway keyless (adapted from 9RouterX 15e441d + 77bf0e5, MIT):
// gateway menerima request anonim tanpa header Authorization. Katalog free
// disegarkan dari GET https://api.kilo.ai/api/gateway/models (probe 23 Des
// 2026: 15 model isFree:true dari 478). API key opsional untuk tier berbayar
// (optionalAuth: koneksi API key aktif milik user dipakai lebih dulu; koneksi
// virtual "noauth" hanya fallback bila tidak ada koneksi aktif); tanpa key
// Authorization TIDAK dikirim (probe: no-auth 200, "Bearer public" 401
// INVALID_TOKEN). Route /api/providers/kilo/free-models menyegarkan daftar
// free live untuk UI.
export default {
  id: "kilo-gateway",
  alias: "kgw",
  aliases: [
    "kilo-gateway",
    "kilogateway",
  ],
  uiAlias: "kgw",
  category: "free",
  noAuth: true,
  optionalAuth: true,
  hasFree: true,
  display: {
    name: "Kilo Gateway",
    icon: "login",
    color: "#8B5CF6",
    textIcon: "KG",
    website: "https://kilo.ai",
    notice: {
      apiKeyUrl: "https://kilo.ai/dashboard?tab=apiKeys",
    },
  },
  authType: "apikey",
  authModes: ["apikey"],
  transport: {
    baseUrl: "https://api.kilo.ai/api/gateway/chat/completions",
    validateUrl: "https://api.kilo.ai/api/gateway/models",
    noAuth: true,
    auth: {
      combined: true,
      header: "Authorization",
      scheme: "bearer",
      optional: true,
    },
  },
  models: [
    { id: "kilo-auto/free", name: "Auto Free", contextLength: 256000 },
    { id: "upstage/solar-mini-4-5-free", name: "Upstage: Solar Mini 4.5 (free)", contextLength: 524288 },
    { id: "prime-intellect/intellect-4:free", name: "Prime Intellect: INTELLECT-4 (free)", contextLength: 1048576 },
    { id: "~recursive/flint-latest:free", name: "Recursive: Flint Latest (free)", contextLength: 262144 },
    { id: "recursive/flint-v1.1:free", name: "Recursive: Flint 1.1 (free)", contextLength: 262144 },
    { id: "scaledown/toolcall:free", name: "ScaleDown: Toolcall (free)", contextLength: 1000000 },
    { id: "liquid/lfm-3-1.7b:free", name: "LiquidAI: LFM3-1.7B (free)", contextLength: 262144 },
    { id: "particle-ai/particle-1:free", name: "Particle AI: Particle-1 (free)", contextLength: 1048576 },
    { id: "nvidia/nemotron-3.5-super-vl:free", name: "NVIDIA: Nemotron 3.5 Super VL (free)", contextLength: 1000000 },
    { id: "nvidia/nemotron-3.5-lightning:free", name: "NVIDIA: Nemotron 3.5 Lightning (free)", contextLength: 1000000 },
    { id: "nvidia/nemotron-3-ultra-550b-a55b:free", name: "NVIDIA: Nemotron 3 Ultra (free)", contextLength: 1000000 },
    { id: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free", name: "NVIDIA: Nemotron 3 Nano Omni (free)", contextLength: 256000 },
    { id: "openrouter/free", name: "OpenRouter Free Models Router", contextLength: 200000 },
    { id: "reflection/beam-contributor", name: "Reflection: Beam 1.0 Contributor", contextLength: 1048576 },
    { id: "stealth/glyph-cluster", name: "Glyph Cluster", contextLength: 256000 },
  ],
};
