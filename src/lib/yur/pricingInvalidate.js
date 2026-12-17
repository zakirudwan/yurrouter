// Kanal invalidasi Rust→Node untuk mutasi pricing
// (docs/rust-pricing-spec.md). Logika murni + injeksi
// dependensi di sini; route internal mengimpor
// invalidatePricingCache dari pricingRepo dengan file yang
// sama persis seperti route pricing (lewat localDb) +
// ladder/savings supaya cache getPricing 5 detik instance-
// nya sama.
//
// Satu-satunya efek samping mutasi pricing di JS adalah
// invalidate() cache pricingRepo (tanpa audit: route+repo
// pricing memang tanpa audit). GET pricing Rust selalu
// segar dari DB; kanal ini memastikan konsumen Node
// (ladder/savings/GET Node) tidak membaca cache basi
// sesudah PATCH/DELETE Rust commit.
//
// Token per-proses yang sama dengan kanal combos/settings/
// node/key/connection (YUR_INTERNAL_INVALIDATE_TOKEN dari
// launcher sidecar, hanya saat YUR_API_RUST_WRITE=1);
// tanpa token sah endpoint menolak semua.

import { isValidComboInvalidateToken } from "./comboInvalidate.js";

export const PRICING_INVALIDATE_PATH = "/api/yur/internal/pricing-invalidate";
export const PRICING_INVALIDATE_MAX_BODY_BYTES = 16384;

const EVENT_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const PAYLOAD_KEYS = ["v", "eventId", "type"];

/**
 * Validasi payload v1 ketat: kunci persis, tanpa koersi.
 * Type warisan Object.prototype ditolak hasOwn/persis.
 * @returns {{ok:true,event:object}|{ok:false,error:string}}
 */
export function validatePricingInvalidatePayload(body) {
  const bad = (error) => ({ ok: false, error });
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad("payload bukan objek");
  if (body.v !== 1) return bad("versi payload tidak dikenal");
  if (body.type !== "pricing.updated") return bad("type tidak dikenal");
  const actual = Object.keys(body);
  if (actual.length !== PAYLOAD_KEYS.length || !PAYLOAD_KEYS.every((k) => Object.hasOwn(body, k))) {
    return bad("kunci payload tidak persis");
  }
  if (typeof body.eventId !== "string" || !EVENT_ID_RE.test(body.eventId)) return bad("eventId tidak valid");
  return { ok: true, event: body };
}

// Dedupe eventId: ring 1000 terakhir, pola kanal combos.
const SEEN_MAX = 1000;
const seenIds = [];
const seenSet = new Set();
export function __resetPricingInvalidateSeenForTest() {
  seenIds.length = 0;
  seenSet.clear();
}

/**
 * Terapkan satu event persis mutasi pricing JS:
 * invalidate() cache getPricing. Tanpa audit.
 * deps: {invalidatePricingCache}
 * @returns {{deduped:boolean}}
 */
export function applyPricingInvalidate(event, deps) {
  if (seenSet.has(event.eventId)) return { deduped: true };
  deps.invalidatePricingCache();
  seenSet.add(event.eventId);
  seenIds.push(event.eventId);
  if (seenIds.length > SEEN_MAX) seenSet.delete(seenIds.shift());
  return { deduped: false };
}

/**
 * Pintu route: token -> ukuran -> JSON -> validasi -> terapkan.
 * @returns {{status:number, body:object}}
 */
export function handlePricingInvalidate({ token, bodyText }, deps) {
  if (!isValidComboInvalidateToken(token)) {
    return { status: 403, body: { error: "Forbidden" } };
  }
  if (typeof bodyText !== "string" ||
      Buffer.byteLength(bodyText, "utf8") > PRICING_INVALIDATE_MAX_BODY_BYTES) {
    return { status: 413, body: { error: "Payload too large" } };
  }
  let parsed;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { status: 400, body: { error: "JSON tidak valid" } };
  }
  const validated = validatePricingInvalidatePayload(parsed);
  if (!validated.ok) return { status: 400, body: { error: validated.error } };
  const { deduped } = applyPricingInvalidate(validated.event, deps);
  return { status: 200, body: deduped ? { ok: true, deduped: true } : { ok: true } };
}
