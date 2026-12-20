import { GITLAB_CONFIG } from "../constants/oauth.js";
import { fetchOAuth } from "../../../shared/utils/ssrfGuard.js";
import { readBodyTextCapped } from "../../../../open-sse/utils/proxyShared.js";

// GitLab Duo - Authorization Code Flow with PKCE
// Supports two login modes via loginMode metadata: "oauth" (default) or "pat"
const gitlab = {
  config: GITLAB_CONFIG,
  flowType: "authorization_code_pkce",
  buildAuthUrl: (config, redirectUri, state, codeChallenge, meta = {}) => {
    const baseUrl = meta.baseUrl || config.defaultBaseUrl;
    const clientId = meta.clientId || "";
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      state,
      scope: config.scope,
      code_challenge: codeChallenge,
      code_challenge_method: config.codeChallengeMethod,
    });
    return `${baseUrl}${config.authorizeUrlPath}?${params.toString()}`;
  },
  exchangeToken: async (config, code, redirectUri, codeVerifier, state, meta = {}) => {
    const baseUrl = meta.baseUrl || config.defaultBaseUrl;
    const clientId = meta.clientId || "";
    const clientSecret = meta.clientSecret || "";
    const body = new URLSearchParams({
      client_id: clientId,
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    });
    if (clientSecret) body.set("client_secret", clientSecret);
    // Fetcher ter-thread dari route: remote fetchOAuth public,
    // lokal fetchOAuth configured (GitLab self-hosted LAN sah,
    // hop keluar publik). Default configured, bukan fetch mentah.
    const fetcher = typeof meta.fetcher === "function"
      ? meta.fetcher
      : (u, i) => fetchOAuth(u, i, { mode: "configured" });
    const response = await fetcher(`${baseUrl}${config.tokenUrlPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: body.toString(),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      throw new Error(`GitLab token exchange failed: ${await readBodyTextCapped(response, 1024 * 1024, "GitLab token body").catch(() => "")}`);
    }
    const tokens = JSON.parse(await readBodyTextCapped(response, 1024 * 1024, "GitLab token body"));
    // Fetch user info
    const userRes = await fetcher(`${baseUrl}${config.userInfoUrlPath}`, {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
      signal: AbortSignal.timeout(15000),
    });
    const user = userRes.ok
      ? JSON.parse(await readBodyTextCapped(userRes, 1024 * 1024, "GitLab user body").catch(() => "{}"))
      : (await userRes.body?.cancel?.().catch(() => {}), {});
    return { ...tokens, _user: user, _baseUrl: baseUrl, _clientId: clientId };
  },
  mapTokens: (tokens) => ({
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresIn: tokens.expires_in,
    scope: tokens.scope,
    providerSpecificData: {
      username: tokens._user?.username || "",
      email: tokens._user?.email || tokens._user?.public_email || "",
      name: tokens._user?.name || "",
      baseUrl: tokens._baseUrl,
      clientId: tokens._clientId,
      authKind: "oauth",
    },
  }),
};

export default gitlab;
