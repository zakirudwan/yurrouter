// WorkBuddy — hand-ported for Fase B item 16.
// Source: OmniRoute cc595e50, open-sse/config/providers/registry/workbuddy/index.ts
// + src/lib/oauth/providers/workbuddy.ts (verified live 2026-09-19).
// Separate Tencent product from CodeBuddy CN: own host, own account, own catalog.
// Same plugin-auth protocol shape (POST stateUrl → open authUrl → GET
// tokenUrl?state=), but the two credentials are NOT interchangeable.
// LIMITATIONS (recorded, not hidden):
// - YurRouter has no `strictChatHistory` / `bodyStringReplacements` support, so
//   multi-turn agent sessions may fail upstream with 11148/11155. Single-turn
//   chat works; the gateway's per-turn headers (X-Agent-Intent/Purpose/Type)
//   are carried verbatim.
// - No per-provider token-refresh service exists in YurRouter for this flow
//   (same as its sibling codebuddy-cn). The gateway issues a long-lived token
//   (~361 days), so refresh is a non-issue in practice.
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "workbuddy",
  alias: "wb",
  display: {
    name: "WorkBuddy",
    icon: "smart_toy",
    color: "#1A73E8",
    textIcon: "WB",
    website: "https://www.workbuddy.ai",
  },
  category: "oauth",
  transport: {
    baseUrl: "https://www.workbuddy.ai/v2/chat/completions",
    forceStream: true,
    headers: {
      "X-Product": "SaaS",
      "X-Agent-Intent": "craft",
      "X-Agent-Purpose": "conversation",
      "X-Agent-Type": "main",
    },
    auth: {
      combined: true,
      header: "Authorization",
      scheme: "bearer",
    },
  },
  // No static models: the gateway has no public catalog; live discovery via
  // passthroughModels (address any model the account is entitled to).
  passthroughModels: true,
  models: [],
  oauth: {
    baseUrl: "https://www.workbuddy.ai",
    stateUrl: "https://www.workbuddy.ai/v2/plugin/auth/state",
    tokenUrl: "https://www.workbuddy.ai/v2/plugin/auth/token",
    refreshUrl: "https://www.workbuddy.ai/v2/plugin/auth/token/refresh",
    platform: "CLI",
    pollInterval: 5000,
  },
  origin: "omniroute",
};
