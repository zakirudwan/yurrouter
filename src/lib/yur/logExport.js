// YurRouter Fase D (item 37) — export log (CSV/JSON).
// Satu-satunya tempat yang tahu bentuk kolom tiap sumber log + redaksi.
// Dipakai route GET /api/usage/export; diuji unit di tests/unit/logExport.test.js.
//
// Sumber:
// - usage: usageHistory (via getUsageHistory) — hanya kolom yang sudah
//   terekspos API baca; API key hanya versi mask (apiKeyMasked), bukan mentah.
// - routing: yurRoutingLog (via listRoutingDecisions) — apiKeyHash saja.
// - request-details: requestDetails (via getRequestDetails) — payload
//   request/providerRequest/providerResponse/response SELALU diredaksi
//   menjadi {redacted:true}, persis seperti API baca /api/usage/request-details.
//
// Batas: maks 10.000 baris per export (didokumentasikan di route + UI).
// Di atas itu pengguna harus mempersempit filter (provider/model/tanggal).

export const LOG_EXPORT_MAX_ROWS = 10000;
export const LOG_EXPORT_PAGE_SIZE = 500;
export const LOG_EXPORT_SOURCES = ["usage", "routing", "request-details"];
export const LOG_EXPORT_FORMATS = ["csv", "json"];

// Kunci payload yang tidak boleh keluar mentah — sama persis dengan daftar
// di src/app/api/usage/request-details/route.js. Jangan tambah/kurangi
// sepihak; kalau API baca berubah, ubah keduanya.
export const REDACTED_PAYLOAD_KEYS = ["request", "providerRequest", "providerResponse", "response"];

export function redactRequestDetail(detail) {
  const redacted = { ...detail };
  for (const key of REDACTED_PAYLOAD_KEYS) {
    if (redacted[key] !== undefined) redacted[key] = { redacted: true };
  }
  return redacted;
}

// ─── CSV ───────────────────────────────────────────────────────────────────

// RFC 4180: field yang mengandung koma, kutip ganda, \r atau \n dibungkus
// kutip ganda dan kutip di dalamnya digandakan. null/undefined -> "".
// Anti formula injection (perbaikan L1): sel yang diawali `=`, `+`, `-`,
// atau `@` diberi prefix `'` (penanda teks spreadsheet) supaya spreadsheet
// tidak mengeksekusinya sebagai formula saat CSV dibuka — nilai yang
// diekspor berasal dari log/model yang bisa berisi teks arbitrer.
export function csvEscape(value) {
  if (value === null || value === undefined) return "";
  let s = typeof value === "string" ? value : String(value);
  if (/^[\s\t]*[=+\-@|%]/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsvLine(values) {
  return values.map(csvEscape).join(",");
}

function jsonCell(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

function tokenCount(tokens, ...keys) {
  if (!tokens || typeof tokens !== "object") return "";
  for (const k of keys) {
    if (tokens[k] !== undefined && tokens[k] !== null) return tokens[k];
  }
  return "";
}

// ─── Kolom per sumber ──────────────────────────────────────────────────────
// columns: header CSV. rowToValues(row): nilai per kolom (urutan sama).
// rowToObject(row): bentuk baris untuk format JSON.

export const LOG_EXPORT_COLUMNS = {
  usage: ["timestamp", "provider", "model", "connectionId", "apiKeyMasked", "endpoint", "status", "promptTokens", "completionTokens", "cost"],
  routing: ["id", "createdAt", "mode", "sessionId", "apiKeyHash", "promptChars", "score", "tier", "strategy", "chosenModel", "actualModel", "outcome", "latencyMs", "costMicroUsd", "shadowDiffers", "reasons", "steps", "candidates", "escalations", "judge"],
  "request-details": ["id", "timestamp", "provider", "model", "connectionId", "status", "promptTokens", "completionTokens", "latency", "request", "providerRequest", "providerResponse", "response"],
};

export function exportRowToValues(source, row) {
  if (source === "usage") {
    const tokens = row.tokens || {};
    return [
      row.timestamp ?? "", row.provider ?? "", row.model ?? "", row.connectionId ?? "",
      row.apiKeyMasked ?? "", row.endpoint ?? "", row.status ?? "",
      tokenCount(tokens, "prompt_tokens", "input_tokens"),
      tokenCount(tokens, "completion_tokens", "output_tokens"),
      row.cost ?? "",
    ];
  }
  if (source === "routing") {
    return [
      row.id ?? "", row.createdAt ?? "", row.mode ?? "", row.sessionId ?? "",
      row.apiKeyHash ?? "", row.promptChars ?? "", row.score ?? "", row.tier ?? "",
      row.strategy ?? "", row.chosenModel ?? "", row.actualModel ?? "", row.outcome ?? "",
      row.latencyMs ?? "", row.costMicroUsd ?? "", row.shadowDiffers ? 1 : 0,
      jsonCell(row.reasons), jsonCell(row.steps), jsonCell(row.candidates),
      jsonCell(row.escalations), jsonCell(row.judge),
    ];
  }
  // request-details — redaksi dulu, baru ambil kolom.
  const d = redactRequestDetail(row);
  const tokens = d.tokens || {};
  return [
    d.id ?? "", d.timestamp ?? "", d.provider ?? "", d.model ?? "", d.connectionId ?? "",
    d.status ?? "",
    tokenCount(tokens, "prompt_tokens", "input_tokens"),
    tokenCount(tokens, "completion_tokens", "output_tokens"),
    jsonCell(d.latency),
    d.request !== undefined ? jsonCell(d.request) : "",
    d.providerRequest !== undefined ? jsonCell(d.providerRequest) : "",
    d.providerResponse !== undefined ? jsonCell(d.providerResponse) : "",
    d.response !== undefined ? jsonCell(d.response) : "",
  ];
}

export function exportRowToObject(source, row) {
  const cols = LOG_EXPORT_COLUMNS[source];
  const values = exportRowToValues(source, row);
  const obj = {};
  cols.forEach((c, i) => { obj[c] = values[i]; });
  return obj;
}

// ─── Parsing + validasi query ──────────────────────────────────────────────

export function parseExportParams(searchParams) {
  const source = searchParams.get("source") || "usage";
  if (!LOG_EXPORT_SOURCES.includes(source)) {
    return { error: `source tidak dikenal (usage|routing|request-details)`, status: 400 };
  }
  const format = searchParams.get("format") || "csv";
  if (!LOG_EXPORT_FORMATS.includes(format)) {
    return { error: `format tidak dikenal (csv|json)`, status: 400 };
  }
  const limitRaw = searchParams.get("limit");
  let limit = LOG_EXPORT_MAX_ROWS;
  if (limitRaw !== null && limitRaw !== "") {
    const n = Number(limitRaw);
    if (!Number.isInteger(n) || n < 1) {
      return { error: `limit harus bilangan bulat >= 1 (maks ${LOG_EXPORT_MAX_ROWS})`, status: 400 };
    }
    limit = Math.min(n, LOG_EXPORT_MAX_ROWS);
  }
  const filters = {};
  for (const k of ["provider", "model", "connectionId", "status", "mode"]) {
    const v = searchParams.get(k);
    if (v) filters[k] = v;
  }
  for (const k of ["startDate", "endDate"]) {
    const v = searchParams.get(k);
    if (v) {
      const d = new Date(v);
      if (Number.isNaN(d.getTime())) {
        return { error: `${k} bukan tanggal valid`, status: 400 };
      }
      filters[k] = v;
    }
  }
  return { source, format, limit, filters };
}

export function exportFilename(source, format) {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  return `yurrouter-logs-${source}-${stamp}.${format}`;
}
