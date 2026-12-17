// Kanal invalidasi Rust→Node untuk mutasi provider-nodes
// (create docs/rust-nodes-pools-mutation-spec.md; PUT/DELETE
// docs/rust-nodes-pools-put-delete-spec.md). Logika murni +
// injeksi dependensi di sini; route internal mengimpor
// recordAuditEvent dengan specifier yang sama persis seperti
// nodesRepo supaya ring buffer audit instance-nya sama.
//
// Satu-satunya efek samping mutasi node di JS adalah audit
// provider_node.created/updated/deleted (tidak ada cache
// node: konsumen membaca DB segar per request). Mutasi
// proxy-pool tidak punya efek samping in-memory sama
// sekali di JS, jadi tidak ada event pool di kanal ini.
//
// Token per-proses yang sama dengan kanal combos/settings
// (YUR_INTERNAL_INVALIDATE_TOKEN dari launcher sidecar,
// hanya saat YUR_API_RUST_WRITE=1); tanpa token sah
// endpoint menolak semua.

import { isValidComboInvalidateToken } from "./comboInvalidate.js";

export const NODE_INVALIDATE_PATH = "/api/yur/internal/provider-node-invalidate";
export const NODE_INVALIDATE_MAX_BODY_BYTES = 16384;

const EVENT_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const PAYLOAD_KEYS = {
  "provider_node.created": ["v", "eventId", "type", "id", "name", "nodeType"],
  "provider_node.updated": ["v", "eventId", "type", "id", "fields"],
  "provider_node.deleted": ["v", "eventId", "type", "id", "name"],
};
const UPDATED_FIELDS = [
  ["name", "prefix", "baseUrl"],
  ["name", "prefix", "baseUrl", "apiType"],
];
const NODE_TYPES = new Set([
  "openai-compatible",
  "anthropic-compatible",
  "custom-embedding",
]);

/**
 * Validasi payload v1 ketat: kunci persis, tanpa koersi.
 * @returns {{ok:true,event:object}|{ok:false,error:string}}
 */
export function validateNodeInvalidatePayload(body) {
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
  if (body.type === "provider_node.created") {
    if (typeof body.name !== "string" || body.name.length < 1 || body.name.length > 4000) return bad("name tidak valid");
    if (!NODE_TYPES.has(body.nodeType)) return bad("nodeType tidak valid");
  } else if (body.type === "provider_node.updated") {
    const fieldsOk = Array.isArray(body.fields) &&
      UPDATED_FIELDS.some((want) =>
        want.length === body.fields.length &&
        want.every((f, i) => body.fields[i] === f));
    if (!fieldsOk) return bad("fields tidak valid");
  } else if (body.name !== null &&
      (typeof body.name !== "string" || body.name.length > 4000)) {
    return bad("name tidak valid");
  }
  return { ok: true, event: body };
}

// Dedupe eventId: ring 1000 terakhir, pola kanal combos.
const SEEN_MAX = 1000;
const seenIds = [];
const seenSet = new Set();
export function __resetNodeInvalidateSeenForTest() {
  seenIds.length = 0;
  seenSet.clear();
}

/**
 * Terapkan satu event persis nodesRepo: audit
 * provider_node.created {id,name,type}, .updated
 * {id,fields}, .deleted {id,name}.
 * deps: {recordAuditEvent}
 * @returns {{deduped:boolean}}
 */
export function applyNodeInvalidate(event, deps) {
  if (seenSet.has(event.eventId)) return { deduped: true };
  const detail = event.type === "provider_node.created"
    ? { id: event.id, name: event.name, type: event.nodeType }
    : event.type === "provider_node.updated"
      ? { id: event.id, fields: event.fields }
      : { id: event.id, name: event.name };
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
export function handleNodeInvalidate({ token, bodyText }, deps) {
  if (!isValidComboInvalidateToken(token)) {
    return { status: 403, body: { error: "Forbidden" } };
  }
  if (typeof bodyText !== "string" ||
      Buffer.byteLength(bodyText, "utf8") > NODE_INVALIDATE_MAX_BODY_BYTES) {
    return { status: 413, body: { error: "Payload too large" } };
  }
  let parsed;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { status: 400, body: { error: "JSON tidak valid" } };
  }
  const validated = validateNodeInvalidatePayload(parsed);
  if (!validated.ok) return { status: 400, body: { error: validated.error } };
  const { deduped } = applyNodeInvalidate(validated.event, deps);
  return { status: 200, body: deduped ? { ok: true, deduped: true } : { ok: true } };
}
