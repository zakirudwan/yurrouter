// Ringkasan hasil "Uji semua model" (Fase A) — tally ala OmniRoute
// testAllSummaryMessages / testAllResultsText ("{ok} of {total} models
// working") di providerPageHelpers.ts, diadaptasi ke Bahasa Indonesia
// dengan hitungan berhasil/gagal yang eksplisit + varian parsial bila
// batch berhenti sebelum semua model teruji.
// (MIT License, Copyright (c) 2026 Cheaper Inference - Diego Souza;
// see LICENSE-OMNIROUTE.)

function count(value) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Bangun ringkasan satu batch uji-semua-model.
 * @param {{succeeded?: number, failed?: number, total?: number, partial?: boolean}} tally
 * @returns {{kind: "success"|"warning"|"error", message: string,
 *            tested: number, untested: number, partial: boolean}}
 * `partial` otomatis true bila yang teruji (berhasil+gagal) < total,
 * walau pemanggil tidak menandainya (mis. batch terputus di tengah).
 */
export function testAllSummary({ succeeded = 0, failed = 0, total = 0, partial = false } = {}) {
  const ok = count(succeeded);
  const error = count(failed);
  const tested = ok + error;
  const target = Math.max(count(total), tested);
  const untested = target - tested;
  const isPartial = partial === true || untested > 0;

  const message = isPartial
    ? `Uji berhenti sebelum selesai: ${tested} dari ${target} model teruji — ${ok} berhasil, ${error} gagal, ${untested} belum teruji`
    : `${ok} dari ${target} model berfungsi — ${ok} berhasil, ${error} gagal`;

  let kind;
  if (isPartial) {
    // Belum tuntas tidak pernah "success"; semua yang teruji gagal = error.
    kind = tested > 0 && ok === 0 ? "error" : "warning";
  } else if (error === 0) {
    kind = "success";
  } else if (ok === 0) {
    kind = "error";
  } else {
    kind = "warning";
  }

  return { kind, message, tested, untested, partial: isPartial };
}
