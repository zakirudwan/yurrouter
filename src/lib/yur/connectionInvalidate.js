// Kanal invalidasi Rust→Node untuk mutasi providerConnections
// (create apikey docs/rust-providers-mutation-spec.md; DELETE
// docs/rust-providers-put-delete-spec.md). Logika murni +
// injeksi dependensi di sini; route internal mengimpor
// recordAuditEvent dengan specifier yang sama persis
// seperti connectionsRepo supaya ring buffer audit
// instance-nya sama.
//
// Satu-satunya efek samping mutasi koneksi di JS adalah
// audit connection.saved/deleted (PUT isActive tanpa
// audit; tidak ada cache koneksi: konsumen membaca DB
// segar per request). Payload tidak pernah membawa
// apiKey, envelope, atau nama koneksi.
//
// Token per-proses yang sama dengan kanal combos/
// settings/node/key (YUR_INTERNAL_INVALIDATE_TOKEN dari
// launcher sidecar, hanya saat YUR_API_RUST_WRITE=1);
// tanpa token sah endpoint menolak semua.

import { isValidComboInvalidateToken } from "./comboInvalidate.js";

export const CONNECTION_INVALIDATE_PATH = "/api/yur/internal/connection-invalidate";
export const CONNECTION_INVALIDATE_MAX_BODY_BYTES = 16384;

const EVENT_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const PROVIDER_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;
const PAYLOAD_KEYS = {
  "connection.saved": ["v", "eventId", "type", "id", "provider", "authType"],
  "connection.deleted": ["v", "eventId", "type", "id"],
};

/**
 * Validasi payload v1 ketat: kunci persis per type,
 * tanpa koersi. Kunci ekstra (termasuk apiKey/envelope)
 * ditolak.
 * @returns {{ok:true,event:object}|{ok:false,error:string}}
 */
export function validateConnectionInvalidatePayload(body) {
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
  if (body.type === "connection.saved") {
    if (typeof body.provider !== "string" || !PROVIDER_RE.test(body.provider)) return bad("provider tidak valid");
    if (body.authType !== "apikey") return bad("authType tidak valid");
  }
  return { ok: true, event: body };
}

// Dedupe eventId: ring 1000 terakhir, pola kanal combos.
const SEEN_MAX = 1000;
const seenIds = [];
const seenSet = new Set();
export function __resetConnectionInvalidateSeenForTest() {
  seenIds.length = 0;
  seenSet.clear();
}

/**
 * Terapkan satu event persis connectionsRepo: audit
 * connection.saved detail {id, provider, authType},
 * connection.deleted detail {id}.
 * deps: {recordAuditEvent}
 * @returns {{deduped:boolean}}
 */
export function applyConnectionInvalidate(event, deps) {
  if (seenSet.has(event.eventId)) return { deduped: true };
  deps.recordAuditEvent({
    type: event.type,
    actor: "dashboard",
    detail: event.type === "connection.saved"
      ? { id: event.id, provider: event.provider, authType: event.authType }
      : { id: event.id },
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
export function handleConnectionInvalidate({ token, bodyText }, deps) {
  if (!isValidComboInvalidateToken(token)) {
    return { status: 403, body: { error: "Forbidden" } };
  }
  if (typeof bodyText !== "string" ||
      Buffer.byteLength(bodyText, "utf8") > CONNECTION_INVALIDATE_MAX_BODY_BYTES) {
    return { status: 413, body: { error: "Payload too large" } };
  }
  let parsed;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { status: 400, body: { error: "JSON tidak valid" } };
  }
  const validated = validateConnectionInvalidatePayload(parsed);
  if (!validated.ok) return { status: 400, body: { error: validated.error } };
  const { deduped } = applyConnectionInvalidate(validated.event, deps);
  return { status: 200, body: deduped ? { ok: true, deduped: true } : { ok: true } };
}
