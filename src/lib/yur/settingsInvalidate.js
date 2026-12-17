// Kanal invalidasi Rust→Node untuk PATCH settings allowlist
// (docs/rust-settings-patch-spec.md). Logika murni + injeksi
// dependensi di sini; route internal mengimpor getSettings /
// recordAuditEvent dengan specifier yang sama persis seperti
// route settings + settingsRepo supaya instance modulnya sama
// (cache flag lapis-settings, ring buffer audit).
//
// Token per-proses yang sama dengan kanal combos
// (YUR_INTERNAL_INVALIDATE_TOKEN dari launcher sidecar, hanya
// saat YUR_API_RUST_WRITE=1); tanpa token sah endpoint menolak
// semua.

import { isValidComboInvalidateToken } from "./comboInvalidate.js";

export const SETTINGS_INVALIDATE_PATH = "/api/yur/internal/settings-invalidate";
export const SETTINGS_INVALIDATE_MAX_BODY_BYTES = 16384;

// Allowlist PATCH settings yang ditangani Rust (spec batch
// mutasi #2 + #3 featureFlags/comboStrategy): kunci skalar
// batch #2 + featureFlags/strategi rotasi global batch #3
// yang efek route-nya dicerminkan applySettingsInvalidate.
// Daftar ini cermin settings_mut.rs; golden memverifikasi
// tiap kunci hidup lawan sidecar.
export const SETTINGS_PATCH_SAFE_FIELDS = Object.freeze([
  "rtkEnabled", "headroomEnabled", "headroomCompressUserMessages",
  "cavemanEnabled", "ponytailEnabled", "customPromptEnabled",
  "reaAllowEnabled", "pxpipeEnabled", "pxpipeAutoInstall",
  "enableObservability",
  "headroomUrl", "cavemanLevel", "ponytailLevel", "customPrompt",
  "headroomTimeoutMs", "pxpipeMinChars", "pxpipeTimeoutMs",
  "observabilityMaxRecords", "observabilityBatchSize",
  "observabilityFlushIntervalMs", "observabilityMaxJsonSize",
  "featureFlags", "comboStrategy", "comboStickyRoundRobinLimit",
  "fallbackStrategy", "stickyRoundRobinLimit",
]);

// Efek route settings batch #3 yang diturunkan dari fields:
// comboStrategy/comboSticky -> resetComboRotation() semua;
// featureFlags -> ensureAlertScanner(settings) fire-and-forget.
const ROTATION_RESET_FIELDS = ["comboStrategy", "comboStickyRoundRobinLimit"];

const EVENT_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const FIELDS_ALLOWED = new Set(SETTINGS_PATCH_SAFE_FIELDS);
const PAYLOAD_KEYS = ["v", "eventId", "type", "fields"];

/**
 * Validasi payload v1 ketat: kunci persis, tanpa koersi.
 * @returns {{ok:true,event:object}|{ok:false,error:string}}
 */
export function validateSettingsInvalidatePayload(body) {
  const bad = (error) => ({ ok: false, error });
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad("payload bukan objek");
  if (body.v !== 1) return bad("versi payload tidak dikenal");
  if (body.type !== "settings.updated") return bad("type tidak dikenal");
  const actual = Object.keys(body);
  if (actual.length !== PAYLOAD_KEYS.length || !PAYLOAD_KEYS.every((k) => Object.hasOwn(body, k))) {
    return bad("kunci payload tidak persis");
  }
  if (typeof body.eventId !== "string" || !EVENT_ID_RE.test(body.eventId)) return bad("eventId tidak valid");
  if (!Array.isArray(body.fields) || body.fields.length > SETTINGS_PATCH_SAFE_FIELDS.length ||
      !body.fields.every((f) => FIELDS_ALLOWED.has(f)) ||
      new Set(body.fields).size !== body.fields.length) {
    return bad("fields tidak valid");
  }
  return { ok: true, event: body };
}

// Dedupe eventId: ring 1000 terakhir, pola kanal combos.
const SEEN_MAX = 1000;
const seenIds = [];
const seenSet = new Set();
export function __resetSettingsInvalidateSeenForTest() {
  seenIds.length = 0;
  seenSet.clear();
}

/**
 * Terapkan satu event persis urutan route+updateSettings JS:
 * setSettingsFlags (lewat getSettings yang membaca DB hasil
 * commit), audit fields (kosong = tanpa audit; gerbang
 * securityLog dinilai sesudah cache flag segar), lalu efek
 * batch #3: reset rotasi combo (sinkron) dan ensure scanner
 * alert (fire-and-forget di route internal, error warn saja
 * persis route settings).
 * deps: {getSettings, recordAuditEvent,
 *        resetComboRotation?, ensureAlertScanner?}
 * @returns {Promise<{deduped:boolean}>}
 */
export async function applySettingsInvalidate(event, deps) {
  if (seenSet.has(event.eventId)) return { deduped: true };
  // Tandai seen SEBELUM await: kiriman ulang bersamaan tidak
  // boleh audit dobel. Gagal terapkan = tanda dicabut supaya
  // kiriman ulang sesudah pulih tetap jalan.
  seenSet.add(event.eventId);
  seenIds.push(event.eventId);
  if (seenIds.length > SEEN_MAX) seenSet.delete(seenIds.shift());
  let settings;
  try {
    settings = await deps.getSettings();
  } catch (error) {
    seenSet.delete(event.eventId);
    const i = seenIds.indexOf(event.eventId);
    if (i >= 0) seenIds.splice(i, 1);
    throw error;
  }
  if (event.fields.length) {
    deps.recordAuditEvent({
      type: "settings.updated", actor: "dashboard",
      detail: { fields: [...event.fields] },
    });
  }
  if (ROTATION_RESET_FIELDS.some((f) => event.fields.includes(f))) {
    deps.resetComboRotation?.();
  }
  if (event.fields.includes("featureFlags")) {
    deps.ensureAlertScanner?.(settings);
  }
  return { deduped: false };
}

/**
 * Pintu route: token -> ukuran -> JSON -> validasi -> terapkan.
 * @returns {Promise<{status:number, body:object}>}
 */
export async function handleSettingsInvalidate({ token, bodyText }, deps) {
  if (!isValidComboInvalidateToken(token)) {
    return { status: 403, body: { error: "Forbidden" } };
  }
  if (typeof bodyText !== "string" ||
      Buffer.byteLength(bodyText, "utf8") > SETTINGS_INVALIDATE_MAX_BODY_BYTES) {
    return { status: 413, body: { error: "Payload too large" } };
  }
  let parsed;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { status: 400, body: { error: "JSON tidak valid" } };
  }
  const validated = validateSettingsInvalidatePayload(parsed);
  if (!validated.ok) return { status: 400, body: { error: validated.error } };
  const { deduped } = await applySettingsInvalidate(validated.event, deps);
  return { status: 200, body: deduped ? { ok: true, deduped: true } : { ok: true } };
}
