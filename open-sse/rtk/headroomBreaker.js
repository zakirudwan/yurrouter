// Circuit breaker khusus Headroom (proxy kompresi eksternal).
//
// State-nya SENGAJA terpisah total dari breaker provider/model
// (src/lib/yur/circuitBreaker.js, flag circuitBreaker): proxy
// Headroom yang mati tidak boleh membuka breaker provider, dan
// kegagalan provider tidak boleh memblokir kompresi. Modul kecil
// ini dipakai jalur chat (open-sse/rtk/headroom.js) dan status API
// dashboard supaya status yang ditampilkan jujur.
//
// Perilaku: 3 kegagalan proxy beruntun -> OPEN 30 detik (kompresi
// dilewati fail-open tanpa fetch, tidak ada lagi ECONNREFUSED +
// timeout di tiap request). Sesudah cooldown, satu probe
// HALF_OPEN: sukses -> CLOSED, gagal -> OPEN lagi.

export const HEADROOM_BREAKER_FAILURE_THRESHOLD = 3;
export const HEADROOM_BREAKER_COOLDOWN_MS = 30_000;

let state = "CLOSED";
let failureCount = 0;
let openedAt = null;
let probeInFlight = false;
let lastFailureAt = null;

export function headroomBreakerAllow(now = Date.now()) {
  if (state === "CLOSED") return true;
  if (state === "OPEN") {
    if (openedAt != null && now - openedAt >= HEADROOM_BREAKER_COOLDOWN_MS) {
      state = "HALF_OPEN";
      probeInFlight = true;
      return true;
    }
    return false;
  }
  // HALF_OPEN: tepat satu probe.
  if (probeInFlight) return false;
  probeInFlight = true;
  return true;
}

export function headroomBreakerRecordSuccess() {
  state = "CLOSED";
  failureCount = 0;
  openedAt = null;
  probeInFlight = false;
  return headroomBreakerStatus();
}

export function headroomBreakerRecordFailure(now = Date.now()) {
  failureCount += 1;
  lastFailureAt = now;
  probeInFlight = false;
  if (state === "HALF_OPEN" || failureCount >= HEADROOM_BREAKER_FAILURE_THRESHOLD) {
    state = "OPEN";
    openedAt = now;
  }
  return headroomBreakerStatus();
}

// Probe HALF_OPEN yang ternyata tidak menyentuh proxy (bentuk
// request tidak eligible) dilepas, bukan dihitung sukses/gagal.
export function headroomBreakerReleaseProbe() {
  if (state === "HALF_OPEN") probeInFlight = false;
}

export function headroomBreakerStatus(now = Date.now()) {
  return {
    state,
    failureCount,
    threshold: HEADROOM_BREAKER_FAILURE_THRESHOLD,
    cooldownMs: HEADROOM_BREAKER_COOLDOWN_MS,
    retryAfterMs:
      state === "OPEN" && openedAt != null
        ? Math.max(0, HEADROOM_BREAKER_COOLDOWN_MS - (now - openedAt))
        : 0,
    openedAt: openedAt == null ? null : new Date(openedAt).toISOString(),
    lastFailureAt: lastFailureAt == null ? null : new Date(lastFailureAt).toISOString(),
  };
}

export function resetHeadroomBreaker() {
  state = "CLOSED";
  failureCount = 0;
  openedAt = null;
  probeInFlight = false;
  lastFailureAt = null;
  return headroomBreakerStatus();
}
