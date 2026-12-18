// Kanal invalidasi Rust→Node untuk mutasi apiKeys
// (create docs/rust-keys-mutation-spec.md; PUT isActive
// + DELETE docs/rust-keys-put-delete-spec.md; PUT
// access/grup/templat/aturan
// docs/rust-keys-access-group-template-rules-spec.md).
// Logika murni + injeksi dependensi di sini; route
// internal mengimpor recordAuditEvent dengan specifier
// yang sama
// persis seperti apiKeysRepo supaya ring buffer audit
// instance-nya sama.
//
// Satu-satunya efek samping mutasi key di JS adalah
// audit api_key.created/updated/deleted (tidak ada cache
// key: konsumen membaca DB segar per request). Payload
// tidak pernah membawa plaintext key, hash, machineId,
// atau nilai field apa pun.
//
// Token per-proses yang sama dengan kanal combos/
// settings/node (YUR_INTERNAL_INVALIDATE_TOKEN dari
// launcher sidecar, hanya saat YUR_API_RUST_WRITE=1);
// tanpa token sah endpoint menolak semua.

import { isValidComboInvalidateToken } from "./comboInvalidate.js";

export const KEY_INVALIDATE_PATH = "/api/yur/internal/api-key-invalidate";
export const KEY_INVALIDATE_MAX_BODY_BYTES = 16384;

const EVENT_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
// Kunci payload persis per type; fields updated dikunci
// ke subhimpunan terurut rute batch #18 (urutan sisip
// updateData route PUT keys) — batch berikutnya yang
// menambah field wajib memperluas validator ini.
const UPDATED_FIELDS = [
  "isActive", "access", "keyGroup", "keyTemplate", "routingRules",
];
const PAYLOAD_KEYS = {
  "api_key.created": ["v", "eventId", "type", "id", "name"],
  "api_key.updated": ["v", "eventId", "type", "id", "fields"],
  "api_key.deleted": ["v", "eventId", "type", "id"],
};

/**
 * Validasi payload v1 ketat: kunci persis per type,
 * tanpa koersi. Kunci ekstra (termasuk key/hash) ditolak.
 * @returns {{ok:true,event:object}|{ok:false,error:string}}
 */
export function validateKeyInvalidatePayload(body) {
  const bad = (error) => ({ ok: false, error });
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad("payload bukan objek");
  if (body.v !== 1) return bad("versi payload tidak dikenal");
  if (!Object.hasOwn(PAYLOAD_KEYS, body.type)) return bad("type tidak dikenal");
  const keys = PAYLOAD_KEYS[body.type];
  const actual = Object.keys(body);
  if (actual.length !== keys.length || !keys.every((k) => Object.hasOwn(body, k))) {
    return bad("kunci payload tidak persis");
  }
  if (typeof body.eventId !== "string" || !EVENT_ID_RE.test(body.eventId)) return bad("eventId tidak valid");
  if (typeof body.id !== "string" || body.id.length < 1 || body.id.length > 400) return bad("id tidak valid");
  if (body.type === "api_key.created" &&
      (typeof body.name !== "string" || body.name.length < 1 || body.name.length > 4000)) {
    return bad("name tidak valid");
  }
  if (body.type === "api_key.updated") {
    // Subhimpunan tak kosong terurut rute: indeks di
    // UPDATED_FIELDS naik ketat (tanpa duplikat/asing).
    const fields = body.fields;
    const valid = Array.isArray(fields) && fields.length >= 1 &&
      fields.every((f, i) => {
        const idx = UPDATED_FIELDS.indexOf(f);
        return idx >= 0 &&
          (i === 0 || idx > UPDATED_FIELDS.indexOf(fields[i - 1]));
      });
    if (!valid) return bad("fields tidak valid");
  }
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
 * Terapkan satu event persis apiKeysRepo: audit
 * api_key.created detail {id, name}, api_key.updated
 * detail {id, fields}, api_key.deleted detail {id}.
 * deps: {recordAuditEvent}
 * @returns {{deduped:boolean}}
 */
export function applyKeyInvalidate(event, deps) {
  if (seenSet.has(event.eventId)) return { deduped: true };
  const detail = event.type === "api_key.created"
    ? { id: event.id, name: event.name }
    : event.type === "api_key.updated"
      ? { id: event.id, fields: [...event.fields] }
      : { id: event.id };
  deps.recordAuditEvent({
    type: event.type,
    actor: "dashboard",
    detail,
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
