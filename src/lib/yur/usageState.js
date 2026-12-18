// Kanal state Rust<-Node read-only untuk GET
// /api/usage/stats + /api/usage/history
// (docs/rust-usage-stats-history-spec.md). Logika murni
// + injeksi dependensi di sini; route internal mengimpor
// getUsageStateSnapshot dari usageRepo dengan file yang
// sama persis seperti getUsageStats, supaya state
// in-memory instance-nya sama (pendingRequests +
// lastErrorProvider global).
//
// Token per-proses YUR_INTERNAL_STATE_TOKEN dibangkitkan
// launcher sidecar hanya saat YUR_API_RUST=1 dan
// diteruskan ke anak Rust. TERPISAH dari token
// invalidasi (YUR_INTERNAL_INVALIDATE_TOKEN, hanya flag
// tulis): token baca state tidak bisa menginvalidasi,
// token invalidasi tidak bisa membaca state. Tanpa
// token sah endpoint menolak semua.

export const USAGE_STATE_PATH = "/api/yur/internal/usage-state";
export const USAGE_STATE_TOKEN_HEADER = "x-yur-internal-token";

/** Token sah: env terisi >=32 karakter dan cocok constant-time. */
export function isValidUsageStateToken(provided, expected = process.env.YUR_INTERNAL_STATE_TOKEN) {
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  if (expected.length < 32 || provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Pintu route: token -> snapshot state v1.
 * deps: {getUsageStateSnapshot} mengembalikan
 * {pending:{byModel,byAccount}, errorProvider} snapshot
 * dalam (bukan referensi hidup).
 * @returns {{status:number, body:object}}
 */
export function handleUsageState({ token }, deps) {
  if (!isValidUsageStateToken(token)) {
    return { status: 403, body: { error: "Forbidden" } };
  }
  const snapshot = deps.getUsageStateSnapshot();
  return {
    status: 200,
    body: {
      v: 1,
      pending: snapshot.pending,
      errorProvider: snapshot.errorProvider,
    },
  };
}
