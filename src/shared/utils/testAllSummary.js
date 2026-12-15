// Ringkasan hasil "Uji semua model" (Fase A).
//
// Tally system taken from OmniRoute cc595e50
// (src/app/(dashboard)/dashboard/providers/[id]/providerPageHelpers.ts:
// testAllResultsText / recordTestAllOutcome / testAllSummaryMessages),
// MIT License, Copyright (c) 2026 Cheaper Inference - Diego Souza;
// see LICENSE-OMNIROUTE. Type annotations stripped; the translator `t`
// is optional in YurRouter (no next-intl) — without it the OmniRoute
// fallback template "{ok} of {total} models working" is interpolated.
// testAllSummary below is the YurRouter Indonesian presentation layer
// (explicit berhasil/gagal + partial variant) on top of that tally.

function count(value) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * OmniRoute providerText fallback behaviour: with a translator, delegate
 * (key, fallback, vars); without one, interpolate {var} in the fallback.
 */
function providerText(t, key, fallback, vars) {
  if (typeof t === "function") return t(key, fallback, vars);
  return fallback.replace(/\{(\w+)\}/g, (_, name) => String(vars?.[name] ?? ""));
}

/**
 * "Test all models" result toast. Centralises the i18n variable contract so the
 * call sites cannot drift from the `testAllResults` template again — the template
 * is `"{ok} of {total} models working"`, so it MUST receive `ok` and `total`.
 */
export function testAllResultsText(t, ok, total) {
  return providerText(t, "testAllResults", "{ok} of {total} models working", { ok, total });
}

/** Fresh running counts for a "Test all models" batch (OmniRoute TestAllTally). */
export function createTestAllTally() {
  return { ok: 0, error: 0, skipped: 0, skipReason: undefined };
}

/** Count one model's Test All outcome; `reason` is the entry's error message. */
export function recordTestAllOutcome(tally, outcome, reason) {
  if (outcome.skipped) {
    tally.skipped++;
    tally.skipReason ??= reason;
  } else if (outcome.status === "ok") {
    tally.ok++;
  } else {
    tally.error++;
  }
}

/**
 * The toast lines for a finished "Test all models" batch: the count covers only
 * the models that were tested, then the runner's skip reason is shown, as the
 * single-model test does.
 */
export function testAllSummaryMessages(t, tally) {
  const { ok, error, skipped, skipReason } = tally;
  const tested = ok + error;
  const messages = tested > 0 || skipped === 0 ? [testAllResultsText(t, ok, tested)] : [];
  if (skipped > 0 && skipReason) messages.push(skipReason);
  return messages.length > 0 ? messages : [testAllResultsText(t, ok, tested)];
}

/**
 * Bangun ringkasan satu batch uji-semua-model.
 * @param {{succeeded?: number, failed?: number, total?: number, partial?: boolean}} tally
 * @returns {{kind: "success"|"warning"|"error", message: string,
 *            tested: number, untested: number, partial: boolean}}
 * `partial` otomatis true bila yang teruji (berhasil+gagal) < total,
 * walau pemanggil tidak menandainya (mis. batch terputus di tengah).
 */
export function testAllSummary({ succeeded = 0, failed = 0, inconclusive = 0, total = 0, partial = false } = {}) {
  const ok = count(succeeded);
  const error = count(failed);
  // Sibuk/timeout/rate-limit: teruji tapi belum dapat dinilai — bukan gagal,
  // bukan pula belum teruji. Tanpa bucket ini batch free-tier yang lambat
  // terbaca "0 dari N berfungsi" padahal providernya hidup.
  const unknown = count(inconclusive);
  const tested = ok + error + unknown;
  const target = Math.max(count(total), tested);
  const untested = target - tested;
  const isPartial = partial === true || untested > 0;
  const unknownText = unknown > 0 ? `, ${unknown} belum dapat dinilai (sibuk/timeout)` : "";

  const message = isPartial
    ? `Uji berhenti sebelum selesai: ${tested} dari ${target} model teruji — ${ok} berhasil, ${error} gagal${unknownText}, ${untested} belum teruji`
    : `${ok} dari ${target} model berfungsi — ${ok} berhasil, ${error} gagal${unknownText}`;

  let kind;
  if (isPartial) {
    // Belum tuntas tidak pernah "success"; semua yang teruji gagal = error.
    kind = error > 0 && ok === 0 && unknown === 0 ? "error" : "warning";
  } else if (error === 0 && unknown === 0) {
    kind = "success";
  } else if (ok === 0 && unknown === 0) {
    kind = "error";
  } else {
    kind = "warning";
  }

  return { kind, message, tested, untested, inconclusive: unknown, partial: isPartial };
}
