// Kanal invalidasi Rust→Node untuk mutasi combos
// (docs/rust-combo-invalidation-spec.md). Logika murni + injeksi
// dependensi di sini; route internal mengimpor
// comboSteps/combo/securityLog dengan specifier yang sama persis
// seperti route combos supaya instance modulnya sama (Map cache
// wildcard, state rotation, ring buffer audit).
//
// Token per-proses YUR_INTERNAL_INVALIDATE_TOKEN dibangkitkan
// launcher sidecar hanya saat YUR_API_RUST_WRITE=1 dan diteruskan
// ke anak Rust; tanpa token sah endpoint ini menolak semua.

export const COMBO_INVALIDATE_PATH = "/api/yur/internal/combo-invalidate";
export const COMBO_INVALIDATE_TOKEN_HEADER = "x-yur-internal-token";
export const COMBO_INVALIDATE_MAX_BODY_BYTES = 16384;

const EVENT_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const FIELDS_ALLOWED = new Set(["name", "models", "kind"]);
const KEYS_BY_TYPE = {
  "combo.created": ["v", "eventId", "type", "id", "name", "modelsCount"],
  "combo.updated": ["v", "eventId", "type", "id", "name", "prevName", "fields"],
  "combo.deleted": ["v", "eventId", "type", "id", "prevName"],
};

/** Token sah: env terisi ≥32 karakter dan cocok constant-time. */
export function isValidComboInvalidateToken(provided, expected = process.env.YUR_INTERNAL_INVALIDATE_TOKEN) {
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  if (expected.length < 32 || provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

function isShortString(v) {
  return typeof v === "string" && v.length >= 1 && v.length <= 4000;
}

/**
 * Validasi payload v1 ketat: kunci persis per type, tanpa koersi.
 * @returns {{ok:true,event:object}|{ok:false,error:string}}
 */
export function validateComboInvalidatePayload(body) {
  const bad = (error) => ({ ok: false, error });
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad("payload bukan objek");
  if (body.v !== 1) return bad("versi payload tidak dikenal");
  const keys = KEYS_BY_TYPE[body.type];
  if (!keys) return bad("type tidak dikenal");
  const actual = Object.keys(body);
  if (actual.length !== keys.length || !keys.every((k) => Object.hasOwn(body, k))) {
    return bad("kunci payload tidak persis");
  }
  if (typeof body.eventId !== "string" || !EVENT_ID_RE.test(body.eventId)) return bad("eventId tidak valid");
  if (!isShortString(body.id)) return bad("id tidak valid");
  if (body.type === "combo.created") {
    if (!isShortString(body.name)) return bad("name tidak valid");
    if (!Number.isInteger(body.modelsCount) || body.modelsCount < 0 || body.modelsCount > 10000000) {
      return bad("modelsCount tidak valid");
    }
  }
  if (body.type === "combo.updated") {
    if (!isShortString(body.name) || !isShortString(body.prevName)) return bad("name/prevName tidak valid");
    if (!Array.isArray(body.fields) || body.fields.length > 3 ||
        !body.fields.every((f) => FIELDS_ALLOWED.has(f)) ||
        new Set(body.fields).size !== body.fields.length) {
      return bad("fields tidak valid");
    }
  }
  if (body.type === "combo.deleted" && !isShortString(body.prevName)) return bad("prevName tidak valid");
  return { ok: true, event: body };
}

// Dedupe eventId: ring 1000 terakhir. Rust mengirim tepat satu
// kali; ini melindungi audit dari kiriman ulang/replay.
const SEEN_MAX = 1000;
const seenIds = [];
const seenSet = new Set();
export function __resetComboInvalidateSeenForTest() {
  seenIds.length = 0;
  seenSet.clear();
}

/**
 * Terapkan satu event persis urutan route JS: audit (combosRepo),
 * reset rotation (PUT/DELETE saja), invalidate wildcard.
 * deps: {recordAuditEvent, resetComboRotation, invalidateWildcardCache}
 * @returns {{deduped:boolean}}
 */
export function applyComboInvalidate(event, deps) {
  if (seenSet.has(event.eventId)) return { deduped: true };
  if (event.type === "combo.created") {
    deps.recordAuditEvent({
      type: "combo.created", actor: "dashboard",
      detail: { id: event.id, name: event.name, models: event.modelsCount },
    });
  } else if (event.type === "combo.updated") {
    deps.recordAuditEvent({
      type: "combo.updated", actor: "dashboard",
      detail: { id: event.id, fields: [...event.fields] },
    });
    deps.resetComboRotation(event.prevName);
    if (event.name && event.name !== event.prevName) deps.resetComboRotation(event.name);
  } else {
    deps.recordAuditEvent({
      type: "combo.deleted", actor: "dashboard",
      detail: { id: event.id },
    });
    deps.resetComboRotation(event.prevName);
  }
  deps.invalidateWildcardCache();
  seenSet.add(event.eventId);
  seenIds.push(event.eventId);
  if (seenIds.length > SEEN_MAX) seenSet.delete(seenIds.shift());
  return { deduped: false };
}

/**
 * Pintu route: token -> ukuran -> JSON -> validasi -> terapkan.
 * @returns {{status:number, body:object}}
 */
export function handleComboInvalidate({ token, bodyText }, deps) {
  if (!isValidComboInvalidateToken(token)) {
    return { status: 403, body: { error: "Forbidden" } };
  }
  if (typeof bodyText !== "string" ||
      Buffer.byteLength(bodyText, "utf8") > COMBO_INVALIDATE_MAX_BODY_BYTES) {
    return { status: 413, body: { error: "Payload too large" } };
  }
  let parsed;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { status: 400, body: { error: "JSON tidak valid" } };
  }
  const validated = validateComboInvalidatePayload(parsed);
  if (!validated.ok) return { status: 400, body: { error: validated.error } };
  const { deduped } = applyComboInvalidate(validated.event, deps);
  return { status: 200, body: deduped ? { ok: true, deduped: true } : { ok: true } };
}
