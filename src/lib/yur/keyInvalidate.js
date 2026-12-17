// Kanal invalidasi Rust→Node untuk create apiKeys
// (docs/rust-keys-mutation-spec.md). Logika murni +
// injeksi dependensi di sini; route internal mengimpor
// recordAuditEvent dengan specifier yang sama persis
// seperti apiKeysRepo supaya ring buffer audit
// instance-nya sama.
//
// Satu-satunya efek samping create key di JS adalah
// audit api_key.created (tidak ada cache key: konsumen
// membaca DB segar per request). Payload tidak pernah
// membawa plaintext key, hash, atau machineId.
//
// Token per-proses yang sama dengan kanal combos/
// settings/node (YUR_INTERNAL_INVALIDATE_TOKEN dari
// launcher sidecar, hanya saat YUR_API_RUST_WRITE=1);
// tanpa token sah endpoint menolak semua.

import { isValidComboInvalidateToken } from "./comboInvalidate.js";

export const KEY_INVALIDATE_PATH = "/api/yur/internal/api-key-invalidate";
export const KEY_INVALIDATE_MAX_BODY_BYTES = 16384;

const EVENT_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const PAYLOAD_KEYS = ["v", "eventId", "type", "id", "name"];

/**
 * Validasi payload v1 ketat: kunci persis, tanpa koersi.
 * Kunci ekstra (termasuk key/hash) ditolak.
 * @returns {{ok:true,event:object}|{ok:false,error:string}}
 */
export function validateKeyInvalidatePayload(body) {
  const bad = (error) => ({ ok: false, error });
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad("payload bukan objek");
  if (body.v !== 1) return bad("versi payload tidak dikenal");
  if (body.type !== "api_key.created") return bad("type tidak dikenal");
  const actual = Object.keys(body);
  if (actual.length !== PAYLOAD_KEYS.length || !PAYLOAD_KEYS.every((k) => Object.hasOwn(body, k))) {
    return bad("kunci payload tidak persis");
  }
  if (typeof body.eventId !== "string" || !EVENT_ID_RE.test(body.eventId)) return bad("eventId tidak valid");
  if (typeof body.id !== "string" || body.id.length < 1 || body.id.length > 400) return bad("id tidak valid");
  if (typeof body.name !== "string" || body.name.length < 1 || body.name.length > 4000) return bad("name tidak valid");
  return { ok: true, event: body };
}

// Dedupe eventId: ring 1000 terakhir, pola kanal combos.
const SEEN_MAX = 1000;
const seenIds = [];
const seenSet = new Set();
export function __resetKeyInvalidateSeenForTest() {
  seenIds.length = 0;
  seenSet.clear();
}

/**
 * Terapkan satu event persis apiKeysRepo.createApiKey:
 * audit api_key.created detail {id, name}.
 * deps: {recordAuditEvent}
 * @returns {{deduped:boolean}}
 */
export function applyKeyInvalidate(event, deps) {
  if (seenSet.has(event.eventId)) return { deduped: true };
  deps.recordAuditEvent({
    type: "api_key.created",
    actor: "dashboard",
    detail: { id: event.id, name: event.name },
  });
  seenSet.add(event.eventId);
  seenIds.push(event.eventId);
  if (seenIds.length > SEEN_MAX) seenSet.delete(seenIds.shift());
  return { deduped: false };
}

/**
 * Pintu route: token -> ukuran -> JSON -> validasi -> terapkan.
 * @returns {{status:number, body:object}}
 */
export function handleKeyInvalidate({ token, bodyText }, deps) {
  if (!isValidComboInvalidateToken(token)) {
    return { status: 403, body: { error: "Forbidden" } };
  }
  if (typeof bodyText !== "string" ||
      Buffer.byteLength(bodyText, "utf8") > KEY_INVALIDATE_MAX_BODY_BYTES) {
    return { status: 413, body: { error: "Payload too large" } };
  }
  let parsed;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { status: 400, body: { error: "JSON tidak valid" } };
  }
  const validated = validateKeyInvalidatePayload(parsed);
  if (!validated.ok) return { status: 400, body: { error: validated.error } };
  const { deduped } = applyKeyInvalidate(validated.event, deps);
  return { status: 200, body: deduped ? { ok: true, deduped: true } : { ok: true } };
}
