// FreeLLMAPI platform provider — ported for Fase B item 16.
// Source: FreeLLMAPI monthly snapshot 2026.11.30 (MIT, tashfeenahmed/freellmapi),
// model list mirrored from the snapshot; the free-pool seed
// (scripts/freellmapi-seed.json) is the live catalog for these models.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "dreamprompting",
  alias: "dreamprompting",
  display: {
    name: "DreamPrompting",
    icon: "cloud",
    color: "#6366F1",
    textIcon: "DP",
    website: "https://dreamprompting.com",
  },
  category: "apikey",
  transport: {
    baseUrl: "https://dreamprompting.com/api/v1/chat/completions",
  },
  modelsFetcher: { url: "https://dreamprompting.com/api/v1/models", type: "openai" },
  passthroughModels: true,
  models: [
    { id: "auto", name: "Auto route", contextLength: 131072 },
    { id: "groq/openai/gpt-oss-120b", name: "GPT-OSS 120B (via Groq)", contextLength: 131072 },
    { id: "groq/openai/gpt-oss-20b", name: "GPT-OSS 20B (via Groq)", contextLength: 131072 },
    { id: "groq/groq/compound-mini", name: "Groq Compound Mini", contextLength: 131072 },
    { id: "nvidia/nvidia/nemotron-3-super-120b-a12b", name: "Nemotron 3 Super 120B (via NVIDIA)", contextLength: 262144 },
    { id: "nvidia-vision/meta/llama-3.2-11b-vision-instruct", name: "Llama 3.2 11B Vision", contextLength: 131072 },
    { id: "codestral/codestral-latest", name: "Codestral", contextLength: 32000 },
    { id: "chat/ch.at", name: "ch.at" },
    { id: "google/gemini-2.5-flash", name: "Gemini 2.5 Flash", contextLength: 1048576 },
    { id: "google/gemini-3.1-flash-lite", name: "Gemini 3.1 Flash-Lite", contextLength: 1048576 },
    { id: "cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast", name: "Llama 3.3 70B fp8-fast", contextLength: 24000 },
    { id: "cloudflare/@cf/ibm-granite/granite-4.0-h-micro", name: "Granite 4.0 H Micro", contextLength: 131072 },
    { id: "cloudflare-vision/@cf/meta/llama-4-scout-17b-16e-instruct", name: "Llama 4 Scout", contextLength: 131072 },
  ],
  origin: "freellmapi",
};
