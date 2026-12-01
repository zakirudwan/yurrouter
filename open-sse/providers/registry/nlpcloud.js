// NLP Cloud — hand-ported for Fase B item 16.
// Source: OmniRoute cc595e50, open-sse/config/providers/registry/nlpcloud/index.ts.
// Executor "default" in OmniRoute posts to this baseUrl verbatim (no path
// appended), so YurRouter's DefaultExecutor does the same.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "nlpcloud",
  alias: "nlpc",
  display: {
    name: "NLP Cloud",
    icon: "psychology",
    color: "#2196F3",
    textIcon: "NLPC",
    website: "https://docs.nlpcloud.com",
  },
  category: "apikey",
  hasFree: true,
  transport: {
    baseUrl: "https://api.nlpcloud.io/v1/gpu",
  },
  models: [
    { id: "chatdolphin", name: "ChatDolphin", contextLength: 8192 },
    { id: "dolphin", name: "Dolphin", contextLength: 16384 },
    { id: "finetuned-llama-3-70b", name: "Fine-tuned LLaMA 3.3 70B" },
    { id: "llama-3-1-405b", name: "LLaMA 3.1 405B" },
    { id: "llama-3-8b-instruct", name: "Llama 3 8B" },
  ],
  origin: "omniroute",
};
