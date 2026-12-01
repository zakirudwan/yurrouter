// MegaBrain — hand-ported for Fase B item 16.
// Source: OmniRoute cc595e50, open-sse/config/providers/registry/megabrain/index.ts
// + src/lib/oauth/providers/megabrain.ts. Its gateway is built on Kilo's, so
// it signs in with the same device-auth flow (POST {apiBaseUrl}/api/device-auth/codes,
// poll /codes/{code}); only the host differs — the OAuth module reuses kilocode's.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "megabrain",
  alias: "mb",
  display: {
    name: "MegaBrain",
    icon: "psychology",
    color: "#6D5DF6",
    textIcon: "MB",
    website: "https://getmegabrain.com",
  },
  category: "oauth",
  transport: {
    baseUrl: "https://api.getmegabrain.com/api/openrouter/chat/completions",
    auth: {
      combined: true,
      header: "Authorization",
      scheme: "bearer",
    },
  },
  models: [
    { id: "mb-auto", name: "MegaBrain Auto", contextLength: 128000 },
    { id: "mb-free", name: "MegaBrain Free", contextLength: 128000 },
    { id: "z-ai/glm-5.3", name: "GLM 5.3" },
    { id: "z-ai/glm-5.3-prime", name: "GLM 5.3 Prime" },
    { id: "moonshotai/kimi-k3", name: "Kimi K3" },
    { id: "moonshotai/kimi-k3.1-pro", name: "Kimi K3.1 Pro" },
    { id: "moonshotai/kimi-k2.7-code", name: "Kimi K2.7 Code" },
    { id: "minimax/minimax-m3", name: "MiniMax M3" },
    { id: "x-ai/grok-4.7", name: "Grok 4.7" },
    { id: "x-ai/grok-build-0.1", name: "Grok Build 0.1" },
  ],
  modelsFetcher: { url: "https://api.getmegabrain.com/api/openrouter/models", type: "openrouter-free" },
  passthroughModels: true,
  oauth: {
    apiBaseUrl: "https://api.getmegabrain.com",
    initiateUrl: "https://api.getmegabrain.com/api/device-auth/codes",
    pollUrlBase: "https://api.getmegabrain.com/api/device-auth/codes",
  },
  origin: "omniroute",
};
