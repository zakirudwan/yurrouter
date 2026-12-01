// Openference — hand-ported for Fase B item 16.
// Source: OmniRoute cc595e50, open-sse/config/providers/registry/openference/index.ts
// + src/lib/oauth/providers/openference.ts + src/shared/constants/providers/oauth.ts.
// OIDC authorization_code_pkce against openference.com; the client_id is the
// public literal "omniroute" (upstream's own public client — YurRouter keeps
// public client ids as literals in the registry, same as kimi/antigravity).
// Status: BELUM DIVERIFIKASI (quarantine) sampai lolos probe liveness.
export default {
  id: "openference",
  alias: "of",
  display: {
    name: "Openference",
    icon: "openference",
    color: "#6366F1",
    textIcon: "OF",
    website: "https://openference.com",
  },
  category: "oauth",
  hasFree: true,
  transport: {
    baseUrl: "https://api.openference.com/v1/chat/completions",
    auth: {
      combined: true,
      header: "Authorization",
      scheme: "bearer",
    },
  },
  passthroughModels: true,
  models: [
    { id: "GLM-5.2", name: "GLM 5.2", contextLength: 850000 },
    { id: "Qwen3.8 27b", name: "Qwen3.8 27B", contextLength: 262144 },
    { id: "Llama 3.2 3B", name: "Llama 3.2 3B", contextLength: 131072 },
  ],
  oauth: {
    clientId: "omniroute",
    authorizeUrl: "https://openference.com/app/oauth/authorize",
    tokenUrl: "https://openference.com/oauth/token",
    userinfoUrl: "https://openference.com/oauth/userinfo",
    scope: "openid profile email model:invoke offline_access",
    codeChallengeMethod: "S256",
    loopbackPort: 56123,
    callbackPath: "/callback",
    callbackHost: "127.0.0.1",
  },
  origin: "omniroute",
};
