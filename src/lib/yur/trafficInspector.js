// YurRouter Fase D (item 35) — Traffic Inspector: lihat request/response
// yang lewat router secara live, TAPI hanya data yang sudah dimask/diredaksi.
//
// Lapisan data (TIDAK ada join key antar lapisan — tidak ada id/session yang
// sama di usageHistory dan yurRoutingLog):
// - usageHistory (via getUsageHistoryPage): baris request terbaru — timestamp,
//   provider, model, connectionId, status, token, cost. TIDAK punya kolom
//   latensi dan TIDAK menyimpan isi request/response sama sekali.
// - yurRoutingLog (via listRoutingDecisions): keputusan routing — strategi,
//   tier, skor, alasan, model terpilih, latensi, outcome. Ditampilkan sebagai
//   lapis kedua yang terpisah; kaitan ke satu request hanya heuristik
//   (model sama + createdAt dekat, lihat matchRoutingForRequest) dan SELALU
//   dilabeli sebagai kandidat, bukan kaitan pasti.
// - requestDetails (via getRequestDetails/getRequestDetailById): satu-satunya
//   lapis yang menyimpan payload — dan payload itu SELALU diredaksi menjadi
//   {redacted:true} sebelum keluar (redactRequestDetail, sama seperti
//   /api/usage/request-details dan export item 37). Tabel ini bisa kosong
//   (saveRequestDetail tidak punya pemanggil di src/) — itu kondisi data,
//   bukan bug.
//
// Keamanan (aturan persis, diterapkan di authorizeTrafficInspector):
// - Tanpa cookie auth_token yang valid (klaim authenticated !== true) → 401.
// - Token valid tapi BUKAN sesi penuh — yaitu login password/OIDC/SAML tanpa
//   klaim totpVerified padahal MFA (TOTP) sedang aktif → 403. Aturan "sesi
//   penuh" memakai ulang isFullDashboardSession (item 27a, diperketat item
//   27b untuk OIDC dan perbaikan SAML untuk SAML): token SAML dulu lolos apa
//   adanya dengan alasan "MFA urusan IdP" — celah itu kini ditutup, SAML
//   diperlakukan sama seperti password/OIDC.
// - Gate ini diterapkan DI ROUTE, bukan hanya di dashboardGuard: guard
//   mengizinkan lewat bila settings.requireLogin === false, sedangkan
//   inspector menuntut sesi penuh dalam kondisi apa pun.
// - Tidak ada jalur apa pun yang mengembalikan isi request/response mentah.
//
// Live (SSE): endpoint stream TIDAK mengubah hot path saveRequestUsage /
// saveRoutingDecision (tanpa emit baru). Stream melakukan polling DB sendiri
// tiap TRAFFIC_POLL_MS (3 detik) dan hanya mendorong baris yang belum pernah
// dikirim (dilacak dari id terbesar yang sudah terlihat). Keterlambatan
// maks ~3 detik masih "live" untuk inspector.

import { getDashboardAuthSession } from "@/lib/auth/dashboardSession";
import { isFullDashboardSession } from "@/lib/auth/mfaSession";
import { redactRequestDetail } from "@/lib/yur/logExport";

export const TRAFFIC_POLL_MS = 3000;
export const TRAFFIC_DEFAULT_PAGE_SIZE = 20;
export const TRAFFIC_MAX_PAGE_SIZE = 100;
// Jendela heuristik kaitan request ↔ keputusan routing (model sama + waktu dekat).
export const TRAFFIC_ROUTING_MATCH_WINDOW_MS = 120_000;

export { redactRequestDetail };

// ─── Gate auth + MFA (murni, unit-testable) ────────────────────────────────

// payload = hasil getDashboardAuthSession (atau null bila token tak valid).
// Mengembalikan status HTTP yang harus dipakai route:
// - 200: sesi penuh (atau MFA mati dan token password lama tanpa klaim).
// - 401: tidak ada sesi dashboard yang valid.
// - 403: sesi valid tapi belum MFA padahal MFA aktif.
export function classifyTrafficSession(payload, mfaEnabled) {
  if (!payload || payload.authenticated !== true) return { status: 401, error: "Unauthorized" };
  if (payload.totpVerified === true) return { status: 200 };
  // Item 27b + perbaikan SAML: token password/OIDC/SAML tanpa totpVerified
  // tidak lagi lolos begitu saja saat MFA aktif — SAML dulu dikecualikan
  // dengan alasan "MFA urusan IdP"; celah itu kini ditutup.
  if (mfaEnabled) return { status: 403, error: "MFA diperlukan: selesaikan verifikasi TOTP dulu" };
  return { status: 200 };
}

// Gate route: baca cookie auth_token, bedakan 401 (tanpa sesi) vs 403
// (sesi tanpa MFA saat MFA aktif). Memakai ulang isFullDashboardSession
// supaya definisi "sesi penuh" tidak bercabang dari item 27a.
export async function authorizeTrafficInspector(request) {
  const token = request?.cookies?.get?.("auth_token")?.value || null;
  const payload = await getDashboardAuthSession(token);
  if (!payload || payload.authenticated !== true) {
    return { status: 401, error: "Unauthorized" };
  }
  if (await isFullDashboardSession(token)) return { status: 200 };
  return { status: 403, error: "MFA diperlukan: selesaikan verifikasi TOTP dulu" };
}

// ─── Parsing query ─────────────────────────────────────────────────────────

export function parseTrafficParams(searchParams) {
  const pageRaw = parseInt(searchParams.get("page"), 10);
  const page = Number.isNaN(pageRaw) ? 1 : pageRaw;
  const pageSizeRaw = parseInt(searchParams.get("pageSize"), 10);
  const pageSize = Number.isNaN(pageSizeRaw) ? TRAFFIC_DEFAULT_PAGE_SIZE : pageSizeRaw;
  if (page < 1) return { error: "Page must be >= 1", status: 400 };
  if (pageSize < 1 || pageSize > TRAFFIC_MAX_PAGE_SIZE) {
    return { error: `PageSize must be between 1 and ${TRAFFIC_MAX_PAGE_SIZE}`, status: 400 };
  }
  const filters = { page, pageSize };
  for (const key of ["provider", "model", "connectionId", "status"]) {
    const v = searchParams.get(key);
    if (v) filters[key] = v;
  }
  // Tanggal invalid → 400, bukan 500 (cermin parseExportParams di
  // logExport.js): new Date(...).toISOString() di route melempar
  // RangeError untuk tanggal invalid.
  for (const key of ["startDate", "endDate"]) {
    const v = searchParams.get(key);
    if (v) {
      const d = new Date(v);
      if (Number.isNaN(d.getTime())) {
        return { error: `${key} bukan tanggal valid`, status: 400 };
      }
      filters[key] = v;
    }
  }
  return { filters };
}

// ─── Bentuk baris ──────────────────────────────────────────────────────────

export function toTrafficRequest(row) {
  const tokens = row.tokens || {};
  return {
    id: `usage-${row.id}`,
    source: "usage",
    timestamp: row.timestamp ?? null,
    provider: row.provider ?? null,
    model: row.model ?? null,
    connectionId: row.connectionId ?? null,
    apiKeyMasked: row.apiKeyMasked ?? null,
    endpoint: row.endpoint ?? null,
    status: row.status ?? "ok",
    // usageHistory tidak punya kolom latensi — null, bukan 0 (jangan mengarang).
    latencyMs: null,
    promptTokens: tokens.prompt_tokens ?? tokens.input_tokens ?? row.promptTokens ?? 0,
    completionTokens: tokens.completion_tokens ?? tokens.output_tokens ?? row.completionTokens ?? 0,
    cost: row.cost ?? 0,
    // Isi request/response tidak pernah ada di lapis ini (tidak disimpan).
    request: { redacted: true },
    response: { redacted: true },
  };
}

export function toTrafficRouting(decision) {
  return {
    id: `routing-${decision.id}`,
    source: "routing",
    timestamp: decision.createdAt ?? null,
    mode: decision.mode ?? null,
    sessionId: decision.sessionId ?? null,
    strategy: decision.strategy ?? null,
    tier: decision.tier ?? null,
    score: decision.score ?? null,
    reasons: Array.isArray(decision.reasons) ? decision.reasons : [],
    steps: Array.isArray(decision.steps) ? decision.steps : [],
    chosenModel: decision.chosenModel ?? null,
    actualModel: decision.actualModel ?? null,
    outcome: decision.outcome ?? null,
    latencyMs: decision.latencyMs ?? null,
    costMicroUsd: decision.costMicroUsd ?? null,
    shadowDiffers: !!decision.shadowDiffers,
  };
}

// Kaitan heuristik request ↔ keputusan routing: model sama (chosen/actual)
// dan createdAt dalam jendela ±TRAFFIC_ROUTING_MATCH_WINDOW_MS dari timestamp
// request. Diurutkan dari yang terdekat waktunya. Hasilnya KANDIDAT —
// panggil di UI/route sebagai "kemungkinan terkait", bukan kaitan pasti.
export function matchRoutingForRequest(requestRow, decisions, windowMs = TRAFFIC_ROUTING_MATCH_WINDOW_MS) {
  const ts = requestRow?.timestamp ? Date.parse(requestRow.timestamp) : NaN;
  if (Number.isNaN(ts) || !Array.isArray(decisions)) return [];
  const model = requestRow.model;
  return decisions
    .filter((d) => {
      if (!d?.createdAt) return false;
      if (model && d.chosenModel !== model && d.actualModel !== model) return false;
      const dt = Math.abs(Date.parse(d.createdAt) - ts);
      return !Number.isNaN(dt) && dt <= windowMs;
    })
    .sort((a, b) => Math.abs(Date.parse(a.createdAt) - ts) - Math.abs(Date.parse(b.createdAt) - ts))
    .map(toTrafficRouting);
}

// ─── Id detail: "usage-<id>" | "details-<id>" | "routing-<id>" ───────────

export function parseTrafficId(id) {
  if (typeof id !== "string") return null;
  const m = id.match(/^(usage|details|routing)-(.+)$/);
  if (!m) return null;
  return { kind: m[1], raw: m[2] };
}
