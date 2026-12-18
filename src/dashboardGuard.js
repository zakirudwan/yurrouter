import { NextResponse } from "next/server";
import { getSettings, validateApiKey } from "@/lib/localDb";
import { getConsistentMachineId } from "@/shared/utils/machineId";
import { isFullDashboardSession } from "@/lib/auth/mfaSession";
import { hasTrustedPeerHeaders } from "@/lib/auth/trustedPeer";
import {
  COMBO_INVALIDATE_PATH,
  COMBO_INVALIDATE_TOKEN_HEADER,
  isValidComboInvalidateToken,
} from "@/lib/yur/comboInvalidate.js";
import { SETTINGS_INVALIDATE_PATH } from "@/lib/yur/settingsInvalidate.js";
import { NODE_INVALIDATE_PATH } from "@/lib/yur/nodeInvalidate.js";
import { KEY_INVALIDATE_PATH } from "@/lib/yur/keyInvalidate.js";
import { CONNECTION_INVALIDATE_PATH } from "@/lib/yur/connectionInvalidate.js";
import { PRICING_INVALIDATE_PATH } from "@/lib/yur/pricingInvalidate.js";
import { MODELS_INVALIDATE_PATH } from "@/lib/yur/modelsInvalidate.js";
import {
  USAGE_STATE_PATH,
  USAGE_STATE_TOKEN_HEADER,
  isValidUsageStateToken,
} from "@/lib/yur/usageState.js";
import {
  TUNNEL_STATE_PATH,
  TUNNEL_STATE_TOKEN_HEADER,
  isValidTunnelStateToken,
} from "@/lib/yur/tunnelState.js";

const CLI_TOKEN_HEADER = "x-9r-cli-token";
const CLI_TOKEN_SALT = "9r-cli-auth";


// Origin publik untuk redirect middleware: NextResponse.redirect menolak
// URL relatif, dan request.url di belakang tunnel/proxy memakai host
// internal (localhost) yang bocor ke browser. Pakai BASE_URL terkonfigurasi
// atau header forwarded/host publik (cermin getPublicOrigin di lib/auth/oidc,
// tanpa menarik modul OIDC ke middleware).
function publicOrigin(request) {
  const configured = (process.env.BASE_URL || process.env.NEXT_PUBLIC_BASE_URL || "").replace(/\/+$/, "");
  if (configured) return configured;
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host") || "";
  if (host) {
    const proto = (request.headers.get("x-forwarded-proto") || new URL(request.url).protocol).replace(/:$/, "");
    return `${proto}://${host}`;
  }
  return new URL(request.url).origin;
}

// Keputusan gate bergantung header Origin (isLocalRequest menolak Origin
// non-loopback), jadi semua respons gate membawa Vary: Origin — cache
// bersama tidak boleh menyajikan hasil gate satu Origin ke Origin lain.
const VARY_ORIGIN_HEADERS = { Vary: "Origin" };

function nextWithVary() {
  return NextResponse.next({ headers: VARY_ORIGIN_HEADERS });
}

function jsonWithVary(body, status) {
  return NextResponse.json(body, { status, headers: VARY_ORIGIN_HEADERS });
}

function redirectPublic(request, pathname) {
  return NextResponse.redirect(new URL(pathname, publicOrigin(request)), {
    headers: VARY_ORIGIN_HEADERS,
  });
}

let cachedCliToken = null;
async function getCliToken() {
  if (!cachedCliToken) cachedCliToken = await getConsistentMachineId(CLI_TOKEN_SALT);
  return cachedCliToken;
}

async function hasValidCliToken(request) {
  const token = request.headers.get(CLI_TOKEN_HEADER);
  if (!token) return false;
  const expected = await getCliToken();
  if (token.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < token.length; i++) diff |= token.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

// Public API paths — no auth required (LLM API has its own key auth inside handler).
const PUBLIC_API_PATHS = [
  "/api/health",
  "/api/init",
  "/api/locale",
  "/api/auth/login",
  "/api/auth/logout",
  "/api/auth/status",
  "/api/auth/mfa/verify", // langkah kedua login — auth-nya cookie pending, bukan sesi penuh
  "/api/auth/oidc",
  "/api/auth/saml",
  "/api/version",
  "/api/settings/require-login",
];

// Public top-level prefixes (LLM API endpoints with their own API key auth).
// Keep root-level rewrites here too: middleware runs before Next.js rewrites.
const PUBLIC_PREFIXES = ["/v1", "/v1beta", "/api/v1", "/api/v1beta", "/codex", "/responses"];

// YurRouter Fase 10 — mode publik.
//
// YUR_PUBLIC_MODE=1 berarti instance ini duduk di belakang reverse proxy
// publik (Caddy, :26085) dan HANYA melayani API LLM. Caddy menandai tiap
// request yang ia teruskan dengan header `x-yur-public: 1` (nilai kiriman
// klien dihapus dulu di Caddyfile, jadi header ini hanya bisa berasal dari
// proxy lokal). Request bertanda itu hanya boleh ke jalur publik di bawah;
// yang lain dijawab 404 (bukan 401/redirect — jangan beri tahu penyerang
// bahwa dashboard itu ada).
//
// Request TANPA tanda itu = akses langsung ke loopback (admin lewat SSH
// tunnel ke 127.0.0.1:20129) → perilaku normal: dashboard tetap butuh auth
// JWT seperti biasa. Inilah pemisahan dashboard vs API publik: satu proses,
// dua jalur masuk, yang publik tidak pernah melihat dashboard.
//
// CATATAN: mode ini HANYA aman bila aplikasi di-bind ke loopback
// (HOSTNAME=127.0.0.1) dan semua trafik publik lewat Caddy. Bila port
// aplikasi diekspos langsung tanpa Caddy, semua request datang tanpa tanda
// dan dashboard terbuka seperti biasa — jadi jangan pernah lakukan itu.
// Jalur `/_next/static`, `/_next/image`, `favicon.ico` tidak melewati
// middleware sama sekali (matcher di proxy.js); Caddy-lah yang memblokirnya
// di jalur publik.
const PUBLIC_MODE_HEADER = "x-yur-public";
// Di jalur publik, selain prefix LLM di atas, hanya health + version yang
// boleh lewat (health untuk healthcheck systemd/Caddy, version untuk
// verifikasi update). /api/auth/*, /api/settings, /api/keys, /login dan
// semua halaman dashboard TIDAK PERNAH lewat jalur publik.
const PUBLIC_MODE_PATHS = ["/api/health", "/api/version"];

export function isPublicMode() {
  return process.env.YUR_PUBLIC_MODE === "1";
}

export function isPublicModeRequest(request) {
  return isPublicMode() && request.headers.get(PUBLIC_MODE_HEADER) === "1";
}

export function isPublicModeAllowedPath(pathname) {
  // Lowercase dulu: pencocokan rute/rewrite Next tidak peka huruf besar,
  // jadi /V1/... mencapai handler yang sama dengan /v1/... — gate yang
  // case-sensitive bisa dilewati hanya dengan kapitalisasi path.
  const path = String(pathname || "").toLowerCase();
  if (isPublicLlmApi(path)) return true;
  return PUBLIC_MODE_PATHS.some((p) => path === p || path.startsWith(`${p}/`));
}

// Always require JWT token regardless of requireLogin setting
const ALWAYS_PROTECTED = [
  "/api/shutdown",
  "/api/settings/database",
  "/api/version/shutdown",
  "/api/version/restart",
  "/api/version/update",
  "/api/oauth/cursor/auto-import",
  "/api/oauth/kiro/auto-import",
  "/api/oauth/zed/auto-import",
  "/api/oauth/minimax-code/lease",
  "/api/oauth/minimax-code-global/lease",
];

// Require auth, but allow through if requireLogin is disabled
const PROTECTED_API_PATHS = [
  "/api/settings",
  "/api/keys",
  "/api/providers",
  "/api/provider-nodes",
  "/api/proxy-pools",
  "/api/combos",
  "/api/models",
  "/api/usage",
  "/api/oauth",
  "/api/cloud",
  "/api/media-providers",
  "/api/pricing",
  "/api/tags",
  "/api/cli-tools",
  "/api/mcp",
  "/api/translator",
  "/api/tunnel",
];

// Routes that spawn child processes or read host secrets — restrict to localhost.
const LOCAL_ONLY_PATHS = [
  "/api/cli-tools/cowork-settings",
  "/api/cli-tools/antigravity-mitm",
  "/api/mcp/",
  "/api/tunnel/tailscale-install",
  "/api/tunnel/tailscale-enable",
  "/api/tunnel/tailscale-disable",
  "/api/tunnel/tailscale-check",
  "/api/tunnel/enable",
  "/api/tunnel/disable",
  "/api/oauth/cursor/auto-import",
  "/api/oauth/kiro/auto-import",
  "/api/oauth/zed/auto-import",
  "/api/oauth/minimax-code/lease",
  "/api/oauth/minimax-code-global/lease",
  "/api/auth/reset-password",
  "/api/headroom/start",
  "/api/headroom/stop",
  "/api/headroom/proxy",
  "/api/headroom/extras",
  "/api/headroom/restart",
  "/api/pxpipe/install",
  "/api/pxpipe/start",
  "/api/pxpipe/restart",
  "/api/pxpipe/stop",
  "/api/pxpipe/health",
  "/api/pxpipe/logs",
  "/api/pxpipe/status",
  "/api/pxpipe/stats",
];

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

// Accepts a Host header, a URL hostname or a raw socket address. Splitting on the first
// colon only works for IPv4 and would reduce every IPv6 form to "", so a dual-stack
// listener handing back ::ffff:127.0.0.1 would not read as loopback.
function isLoopbackHostname(h) {
  if (!h) return false;
  let name = String(h).trim().toLowerCase();
  if (name.startsWith("[")) {
    const end = name.indexOf("]");
    if (end === -1) return false;
    name = name.slice(1, end);
  } else if (name.indexOf(":") !== -1 && name.indexOf(":") === name.lastIndexOf(":")) {
    name = name.slice(0, name.indexOf(":"));
  }
  if (name.startsWith("::ffff:")) name = name.slice(7);
  return LOOPBACK_HOSTS.has(name);
}

function isLoopbackPeer(request) {
  if (hasTrustedPeerHeaders(request)) {
    return isLoopbackHostname(request.headers.get("x-9r-real-ip"));
  }
  // Bare `next dev` forks its server, so the wrapper never loads and no peer address
  // reaches us. Host is spoofable, so this stays confined to development.
  if (process.env.NODE_ENV === "development") {
    return isLoopbackHostname(request.headers.get("host"));
  }
  return false;
}

export function isLocalRequest(request) {
  // Stamped by custom-server.js when forwarding headers exist: request came through
  // a reverse proxy, so the loopback socket is the proxy hop, not the end-user.
  if (request.headers.get("x-9r-via-proxy")) return false;
  if (!isLoopbackPeer(request)) return false;
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      if (!isLoopbackHostname(new URL(origin).hostname)) return false;
    } catch { return false; }
  }
  return true;
}

function isPublicLlmApi(pathname) {
  const path = String(pathname || "").toLowerCase();
  return PUBLIC_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
}

function extractApiKey(request) {
  const authHeader = request.headers.get("Authorization");
  if (authHeader?.startsWith("Bearer ")) return authHeader.slice(7);
  const apiKeyHeader = request.headers.get("x-api-key");
  if (apiKeyHeader) return apiKeyHeader;
  const googleApiKeyHeader = request.headers.get("x-goog-api-key");
  if (googleApiKeyHeader) return googleApiKeyHeader;
  return request.nextUrl.searchParams?.get("key") || null;
}

async function hasValidApiKey(request) {
  const apiKey = extractApiKey(request);
  if (!apiKey) return false;
  return await validateApiKey(apiKey);
}

async function canAccessPublicLlmApi(request) {
  if (isLocalRequest(request)) return true;
  if (await hasValidCliToken(request)) return true;
  return await hasValidApiKey(request);
}

async function canAccessLocalOnlyRoute(request) {
  if (await hasValidCliToken(request)) return true;
  // Browser on host: loopback Host + Origin (blocks tunnel/CSRF) + auth (JWT or requireLogin=false)
  if (isLocalRequest(request) && await isAuthenticated(request)) return true;
  return false;
}

async function hasValidToken(request) {
  const token = request.cookies.get("auth_token")?.value;
  // Fase S (item 27a, diperketat 27b + perbaikan SAML): sesi penuh = token
  // valid + klaim totpVerified bila TOTP aktif — berlaku untuk password,
  // OIDC, DAN SAML (SAML dulu lolos apa adanya; celah itu kini ditutup).
  return await isFullDashboardSession(token);
}

// Read settings directly from DB to avoid self-fetch deadlock in proxy
async function loadSettings() {
  try {
    return await getSettings();
  } catch {
    return null;
  }
}

async function isAuthenticated(request) {
  if (await hasValidToken(request)) return true;
  const settings = await loadSettings();
  // requireLogin=false hanya untuk pemakaian lokal: remote tetap wajib
  // login, dan situs jahat tidak bisa CSRF-tulis ke loopback tanpa sesi.
  if (settings && settings.requireLogin === false && isLocalRequest(request)) return true;
  return false;
}

function isPublicApi(pathname) {
  const path = String(pathname || "").toLowerCase();
  if (isPublicLlmApi(path)) return true;
  return PUBLIC_API_PATHS.some((p) => path === p || path.startsWith(`${p}/`));
}

// Shared with src/proxy.js — the mimo login branch must respect dashboard auth.
export { isAuthenticated };

export const __test__ = {
  isLocalRequest,
  isPublicLlmApi,
  extractApiKey,
  canAccessPublicLlmApi,
  canAccessLocalOnlyRoute,
  isPublicMode,
  isPublicModeRequest,
  isPublicModeAllowedPath,
};

export async function proxy(request) {
  // Lowercase untuk SEMUA pencocokan gate: /V1, /API/V1, /Dashboard dan
  // varian kapital lain mencapai handler yang sama di Next (rewrite/rute
  // tidak peka huruf besar), jadi tanpa ini kapitalisasi = bypass auth.
  // Pathname asli tidak diubah — hanya salinan untuk pengecekan.
  const pathname = String(request.nextUrl.pathname || "").toLowerCase();
  // CSRF: mutasi cookie-auth wajib same-origin. Origin beda host / Sec-Fetch-Site
  // cross-site ditolak; jalur LLM API-key publik dikecualikan (CORS sendiri).
  if (["POST","PUT","PATCH","DELETE"].includes(request.method) && pathname.startsWith("/api/") && !isPublicLlmApi(pathname) && pathname!=="/api/auth/saml/acs") {
    const sfs=request.headers.get("sec-fetch-site");
    if (sfs==="cross-site") return jsonWithVary({error:"CSRF: cross-site ditolak"},403);
    const origin=request.headers.get("origin");
    if (origin) { try { const oh=new URL(origin).host.toLowerCase(); const hh=(request.headers.get("host")||"").toLowerCase(); if (hh && oh!==hh) return jsonWithVary({error:"CSRF: Origin tidak sama"},403); } catch { return jsonWithVary({error:"CSRF: Origin tidak valid"},403); } }
  }

  // Fase 10 — mode publik: request dari reverse proxy publik yang bukan
  // jalur API publik → 404 (dashboard tidak ada di jalur ini).
  if (isPublicModeRequest(request) && !isPublicModeAllowedPath(pathname)) {
    return jsonWithVary({ error: "Not found" }, 404);
  }

  // Kanal invalidasi Rust->Node (mutasi combos + settings +
  // provider-node + api-key + connection + pricing + models, spec
  // docs/rust-combo-invalidation-spec.md +
  // docs/rust-settings-patch-spec.md +
  // docs/rust-nodes-pools-mutation-spec.md +
  // docs/rust-keys-mutation-spec.md +
  // docs/rust-keys-put-delete-spec.md +
  // docs/rust-providers-mutation-spec.md +
  // docs/rust-pricing-spec.md +
  // docs/rust-models-list-spec.md): pengecualian
  // sempit sesudah CSRF + mode publik. Hanya POST path persis
  // + token per-proses valid yang lewat; route memeriksa
  // token lagi. Selain itu deny-by-default di bawah (401 anon).
  if (request.method === "POST" &&
      (pathname === COMBO_INVALIDATE_PATH || pathname === SETTINGS_INVALIDATE_PATH ||
       pathname === NODE_INVALIDATE_PATH || pathname === KEY_INVALIDATE_PATH ||
       pathname === CONNECTION_INVALIDATE_PATH ||
       pathname === PRICING_INVALIDATE_PATH ||
       pathname === MODELS_INVALIDATE_PATH) &&
      isValidComboInvalidateToken(request.headers.get(COMBO_INVALIDATE_TOKEN_HEADER))) {
    return nextWithVary();
  }

  // Kanal state Rust<-Node read-only (usage stats/history,
  // spec docs/rust-usage-stats-history-spec.md):
  // pengecualian sempit yang sama sesudah mode publik.
  // Hanya GET path persis + token state per-proses valid
  // (terpisah dari token invalidasi) yang lewat; route
  // memeriksa token lagi. Selain itu deny-by-default.
  if (request.method === "GET" &&
      pathname === USAGE_STATE_PATH &&
      isValidUsageStateToken(request.headers.get(USAGE_STATE_TOKEN_HEADER))) {
    return nextWithVary();
  }

  // Kanal state Rust<-Node read-only (tunnel status,
  // spec docs/rust-tunnel-status-spec.md): pengecualian
  // sempit yang sama sesudah CSRF + mode publik. Hanya
  // GET path persis + token state per-proses valid
  // (token yang sama dengan usage-state, terpisah dari
  // token invalidasi) yang lewat; route memeriksa token
  // lagi sebelum probe apa pun. Selain itu
  // deny-by-default di bawah (401 anon).
  if (request.method === "GET" &&
      pathname === TUNNEL_STATE_PATH &&
      isValidTunnelStateToken(request.headers.get(TUNNEL_STATE_TOKEN_HEADER))) {
    return nextWithVary();
  }

  // Local-only gate for spawn-capable / host-secret routes.
  if (LOCAL_ONLY_PATHS.some((p) => pathname.startsWith(p))) {
    if (!(await canAccessLocalOnlyRoute(request))) {
      return jsonWithVary({ error: "Local only: CLI token required" }, 403);
    }
  }

  // Always protected - require valid JWT or local CLI token (machineId-based)
  if (ALWAYS_PROTECTED.some((p) => pathname.startsWith(p))) {
    if (await hasValidCliToken(request) || await hasValidToken(request))
      return nextWithVary();
    return jsonWithVary({ error: "Unauthorized" }, 401);
  }

  if (isPublicLlmApi(pathname)) {
    const cl = Number(request.headers.get("content-length") || 0);
    const cap = /(chat|completions|responses|embeddings|search)/.test(pathname) ? 32*1024*1024 : 128*1024*1024;
    if (Number.isFinite(cl) && cl > cap) return jsonWithVary({ error: "Payload too large" }, 413);
    if (!cl && /chunked/i.test(request.headers.get("transfer-encoding")||"") && cap<128*1024*1024) return jsonWithVary({ error: "Content-Length required" }, 411);
    if (request.method === "OPTIONS") {
      return new NextResponse(null, { status: 204, headers: {
        ...VARY_ORIGIN_HEADERS,
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type, x-api-key, x-goog-api-key",
      }});
    }
    if (await canAccessPublicLlmApi(request)) return nextWithVary();
    return jsonWithVary({ error: "API key required for remote API access" }, 401);
  }

  // Deny-by-default for /api/* — public allow-list bypasses, everything else requires auth.
  if (pathname.startsWith("/api/")) {
    if (isPublicApi(pathname)) return nextWithVary();
    if (await hasValidCliToken(request) || await isAuthenticated(request))
      return nextWithVary();
    return jsonWithVary({ error: "Unauthorized" }, 401);
  }

  // Protect all dashboard routes
  if (pathname.startsWith("/dashboard")) {
    let requireLogin = true;
    let tunnelDashboardAccess = true;

    try {
      const settings = await loadSettings();
      if (settings) {
        requireLogin = settings.requireLogin !== false;
        tunnelDashboardAccess = settings.tunnelDashboardAccess === true;

        // Block tunnel/tailscale access if disabled (redirect to login)
        if (!tunnelDashboardAccess) {
          const host = (request.headers.get("host") || "").split(":")[0].toLowerCase();
          const tunnelHost = settings.tunnelUrl ? new URL(settings.tunnelUrl).hostname.toLowerCase() : "";
          const tailscaleHost = settings.tailscaleUrl ? new URL(settings.tailscaleUrl).hostname.toLowerCase() : "";
          if ((tunnelHost && host === tunnelHost) || (tailscaleHost && host === tailscaleHost)) {
            return redirectPublic(request, "/login");
          }
        }
      }
    } catch {
      // On error, keep defaults (require login, block tunnel)
    }

    // If login not required, allow through
    if (!requireLogin && isLocalRequest(request)) return nextWithVary();

    // Verify JWT token (Fase S item 27a: sesi penuh, termasuk klaim TOTP)
    const token = request.cookies.get("auth_token")?.value;
    if (token) {
      if (await isFullDashboardSession(token)) {
        return nextWithVary();
      } else {
        return redirectPublic(request, "/login");
      }
    }

    return redirectPublic(request, "/login");
  }

  // Redirect / to /dashboard if logged in, or /dashboard if it's the root
  if (pathname === "/") {
    return redirectPublic(request, "/dashboard");
  }

  return nextWithVary();
}
