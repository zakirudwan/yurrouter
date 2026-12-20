import { WORKBUDDY_CONFIG } from "../constants/oauth.js";
import { fetchOAuth } from "../../../shared/utils/ssrfGuard.js";

// WorkBuddy (Tencent — www.workbuddy.ai) — custom device-auth flow.
//   1. POST stateUrl?platform=CLI -> { code: 0, data: { state, authUrl } }
//   2. Open authUrl in the browser and sign in
//   3. GET tokenUrl?state=<state> until { code: 0, data.accessToken }
//      (11217 = "login ing...", keep polling)
//
// Deliberately NOT an alias of `codebuddyCn`. WorkBuddy is a separate Tencent
// product with its own host and account system — it happens to speak the same
// plugin-auth protocol shape, which is why this module reads similarly, but it
// carries its own config and its own headers. Reusing the CodeBuddy module would
// send the state request to copilot.tencent.com and mint a CodeBuddy credential.
//
// Header set is the minimum the gateway documents: `X-Product: SaaS` on every
// route. CodeBuddy's `X-Domain` / `X-No-Authorization` / `X-No-User-Id` family is
// intentionally absent — those are CodeBuddy-specific and unverified here.
//
// The token is one-shot: the first successful poll returns it and a second poll
// reverts to 11217, so the response must be consumed once and stored.
//
// Ported for Fase B item 16 from OmniRoute cc595e50
// (src/lib/oauth/providers/workbuddy.ts, verified live 2026-09-19).
// Adaptation: pending (11217) is reported as { ok: true, data: { error:
// "authorization_pending" } } — the shape YurRouter's pollForToken expects
// (see codebuddy-cn.js); OmniRoute's { ok: false } shape would surface as a
// hard error here.
const workbuddy = {
  config: WORKBUDDY_CONFIG,
  flowType: "device_code",
  requestDeviceCode: async (config) => {
    // `platform` is read from the QUERY string, not the JSON body — the same
    // convention CodeBuddy uses. Send it both ways so either reader is satisfied.
    const stateUrl = `${config.stateUrl}?platform=${encodeURIComponent(config.platform)}`;
    const response = await fetchOAuth(stateUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Product": "SaaS",
      },
      body: JSON.stringify({ platform: config.platform }),
    });

    if (!response.ok) {
      await response.text();
      throw new Error(`WorkBuddy state request failed (${response.status})`);
    }

    const json = await response.json();
    if (json.code !== 0 || !json.data?.state) {
      throw new Error(`WorkBuddy state error: ${json.msg || "no state in response"}`);
    }

    const state = String(json.data.state);
    const authUrl = String(json.data.authUrl || json.data.url || "");
    return {
      device_code: state,
      user_code: state,
      verification_uri: authUrl,
      verification_uri_complete: authUrl,
      expires_in: 600,
      interval: Math.max(1, Math.floor((config.pollInterval || 5000) / 1000)),
      _isWorkBuddy: true,
    };
  },
  pollToken: async (config, deviceCode) => {
    // GET with `state` as a query param (not POST/body) — matches the gateway's
    // /v2/plugin/auth/token?state=... shape.
    const response = await fetchOAuth(`${config.tokenUrl}?state=${encodeURIComponent(deviceCode)}`, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-Product": "SaaS",
      },
    });
    if (!response.ok) return { ok: false, data: { error: "request_failed" } };

    const data = await response.json();
    // code 11217 = pending, code 0 = success (token is one-shot).
    if (data.code === 0 && data.data?.accessToken) {
      return {
        ok: true,
        data: {
          access_token: data.data.accessToken,
          refresh_token: data.data.refreshToken || null,
          token_type: data.data.tokenType ? String(data.data.tokenType) : "Bearer",
          expires_in: data.data.expiresIn,
        },
      };
    }
    if (data.code === 11217) return { ok: true, data: { error: "authorization_pending" } };
    return { ok: false, data: { error: data.msg || "unknown_error" } };
  },
  mapTokens: (tokens) => ({
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    // The gateway issues a long-lived token (~361 days) and does not always
    // report expiresIn. Defaulting to a day, as the sibling CodeBuddy flow does,
    // would push a connection into a refresh loop it does not need; a long
    // default keeps the stored token in use until the gateway actually rotates it.
    expiresIn: tokens.expires_in || 31104000,
    providerSpecificData: {},
  }),
};

export default workbuddy;
