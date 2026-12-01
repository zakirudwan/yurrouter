// FreeLLMAPI platform provider — ported for Fase B item 16.
// Source: FreeLLMAPI monthly snapshot 2026.11.30 (MIT, tashfeenahmed/freellmapi),
// model list mirrored from the snapshot; the free-pool seed
// (scripts/freellmapi-seed.json) is the live catalog for these models.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "waterfall",
  alias: "waterfall",
  display: {
    name: "Waterfall",
    icon: "cloud",
    color: "#6366F1",
    textIcon: "WF",
    website: "https://getwaterfall.org",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.getwaterfall.org/v1/chat/completions",
  },
  modelsFetcher: { url: "https://api.getwaterfall.org/v1/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "nemotron-3-nano-omni-30b-a3b-reasoning-free", name: "nemotron-3-nano-omni-30b-a3b-reasoning", contextLength: 262144 },
    { id: "nemotron-3-super-120b-a12b-free", name: "nemotron-3-super-120b-a12b", contextLength: 262144 },
    { id: "nemotron-3-super-120b-free", name: "nemotron-3-super-120b" },
    { id: "nemotron-3.5-lightning-free", name: "nemotron-3.5-lightning", contextLength: 1048576 },
    { id: "laguna-s-2.1-free", name: "laguna-s-2.1", contextLength: 262144 },
    { id: "lfm-2.5-2.6b-free", name: "lfm-2.5-2.6b", contextLength: 32768 },
    { id: "ling-3.0-flash-sante-free", name: "ling-3.0-flash-sante", contextLength: 262144 },
    { id: "ling-3.0-flash-vl-free", name: "ling-3.0-flash-vl", contextLength: 262144 },
    { id: "nex-n2.5-mini-free", name: "nex-n2.5-mini", contextLength: 262144 },
    { id: "nex-n2.5-pro-free", name: "nex-n2.5-pro", contextLength: 262144 },
    { id: "kimi-k3-nvidia-direct", name: "Kimi K3 NVIDIA Direct" },
  ],
  origin: "freellmapi",
};
