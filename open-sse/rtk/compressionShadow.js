// Kompresi shadow U1: pengukuran bayangan 4 stage token-saver
// (rtk -> headroom -> injections -> pxpipe) TANPA mengubah perilaku
// saver asal. Modul murni: hanya angka char/token-estimasi masuk,
// event skema tertutup keluar — nol prompt, nol secret, nol body.
//
// Estimator chars4-v1: ceil(chars/4). Ini estimasi kasar untuk
// membandingkan stage, BUKAN klaim hemat; ground truth tetap usage
// provider yang di-join lewat requestId+attemptSeq (gate calculator
// di src/lib/yur/compressionShadowGate.js).
//
// gross/overhead/net SIGNED tanpa clamp: stage yang membengkakkan
// body (injeksi prompt, pxpipe rugi) tercatat overhead/net negatif,
// tidak disembunyikan jadi 0 seperti tokensSavedEst saver asal.
// Stage applied=false delta-nya 0: perubahan snapshot yang bukan
// ulah stage itu tidak diklaim sebagai hemat/overhead stage.
//
// Scope pengukuran = post_translate_chatcore saja. Blind spot yang
// DICATAT di event (notes enum, bukan teks bebas): RTK pipeline +
// GCF jalan di chatPipeline SEBELUM dispatch (baseline shadow sudah
// sesudah keduanya), persona di-resolve pre-dispatch di chatPipeline
// (injeksinya tercampur stage injections, porsi persona sendiri
// tidak terpisah), RTK cursor jalan pre-translate. Efeknya TIDAK
// tertangkap event ini — jangan baca net sebagai total saver.

export const COMPRESSION_SHADOW_ESTIMATOR = "chars4-v1";

export function estTokensChars4V1(chars) {
  if (typeof chars !== "number" || !Number.isFinite(chars) || chars <= 0) return 0;
  return Math.ceil(chars / 4);
}

function cleanChars(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

function cleanCount(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

// Hanya kode reason aman (snake_case pendek) yang boleh masuk event;
// teks bebas dari summary (detail error dsb.) tidak pernah diteruskan.
function cleanReason(value) {
  return typeof value === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value)
    ? value
    : null;
}

// Identifier strata/join dibatasi panjang+charset: nilai rusak
// (terlalu panjang, spasi, karakter kontrol/HTML) jadi null, bukan
// diteruskan ke JSONL/strata. [] diizinkan untuk penanda konteks
// model sah seperti "gpt-6-sol[1m]". requestId null = keyless.
const ID_CAPS = { provider: 64, model: 128, format: 32, requestId: 64 };
function cleanId(value, cap) {
  return typeof value === "string"
    && value.length >= 1 && value.length <= cap
    && /^[A-Za-z0-9][A-Za-z0-9._\-/:+@\[\]]*$/.test(value)
    ? value
    : null;
}

export const COMPRESSION_SHADOW_SCOPE = "post_translate_chatcore";
export const COMPRESSION_SHADOW_NOTES = Object.freeze([
  "rtk_pipeline_pre_dispatch_not_measured",
  "gcf_pre_dispatch_not_measured",
  "persona_pre_dispatch_not_measured",
  "rtk_cursor_pre_translate_not_measured",
]);
const NOTE_SET = new Set(COMPRESSION_SHADOW_NOTES);
function cleanNotes(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((n) => NOTE_SET.has(n)))];
}

function charStage(applied, charsBefore, charsAfter) {
  const isApplied = applied === true;
  // Tidak applied = delta 0; snapshot sesudah dinormalisasi ke
  // sebelum supaya tidak ada klaim dari perubahan pihak lain.
  if (!isApplied) charsAfter = charsBefore;
  const tokensBeforeEst = estTokensChars4V1(charsBefore);
  const tokensAfterEst = estTokensChars4V1(charsAfter);
  const deltaTokensEst = tokensAfterEst - tokensBeforeEst;
  return {
    applied: isApplied,
    charsBefore,
    charsAfter,
    deltaChars: charsAfter - charsBefore,
    tokensBeforeEst,
    tokensAfterEst,
    deltaTokensEst,
    grossSavedTokensEst: Math.max(0, -deltaTokensEst),
    overheadTokensEst: Math.max(0, deltaTokensEst),
    netSavedTokensEst: deltaTokensEst === 0 ? 0 : -deltaTokensEst,
    charAggregate: true,
  };
}

// Pxpipe beda: body hasil LEBIH BESAR dalam char (base64 PNG) tapi
// token gambar dihitung dari piksel. Karena itu charAggregate=false
// dan tokensAfterEst diambil dari summary pxpipe (sisa teks estimasi
// + token gambar), BUKAN chars/4 body hasil. Tidak applied = delta 0.
function pxpipeStage(charsBefore, charsAfter, summary) {
  const tokensBeforeEst = estTokensChars4V1(charsBefore);
  const applied = summary?.applied === true;
  let tokensAfterEst = tokensBeforeEst;
  let summaryInvalid = false;
  if (applied) {
    if (typeof summary.tokensAfterEst === "number"
      && Number.isFinite(summary.tokensAfterEst) && summary.tokensAfterEst >= 0) {
      tokensAfterEst = Math.round(summary.tokensAfterEst);
    } else if (summary.tokensAfterEst !== undefined && summary.tokensAfterEst !== null) {
      summaryInvalid = true; // ada tapi rusak (negatif/NaN/Infinity)
    } else if (
      typeof summary.originalChars === "number" && Number.isFinite(summary.originalChars)
      && summary.originalChars > 0
      && typeof summary.imagedChars === "number" && Number.isFinite(summary.imagedChars)
      && summary.imagedChars >= 0 && summary.imagedChars <= summary.originalChars
      && ((summary.imageTokensEst === undefined
          && summary.imagedChars < summary.originalChars)
        || (typeof summary.imageTokensEst === "number"
          && Number.isFinite(summary.imageTokensEst) && summary.imageTokensEst >= 0))
    ) {
      const remainingChars = summary.originalChars - summary.imagedChars;
      tokensAfterEst = estTokensChars4V1(remainingChars)
        + cleanCount(summary.imageTokensEst);
    } else {
      // Summary applied tapi angka tidak bisa dipercaya: delta 0.
      // Dulu jalur ini jatuh ke tokensAfter 0 = klaim hemat 100%.
      summaryInvalid = true;
    }
  } else {
    charsAfter = charsBefore;
  }
  const deltaTokensEst = tokensAfterEst - tokensBeforeEst;
  return {
    applied,
    charsBefore,
    charsAfter,
    deltaChars: charsAfter - charsBefore,
    tokensBeforeEst,
    tokensAfterEst,
    deltaTokensEst,
    grossSavedTokensEst: Math.max(0, -deltaTokensEst),
    overheadTokensEst: Math.max(0, deltaTokensEst),
    netSavedTokensEst: deltaTokensEst === 0 ? 0 : -deltaTokensEst,
    charAggregate: false,
    imageCount: applied && !summaryInvalid ? cleanCount(summary.imageCount) : 0,
    reason: summaryInvalid ? "summary_invalid" : cleanReason(summary?.reason),
  };
}

/**
 * Bangun satu event shadow per attempt. Input hanya snapshot char di
 * batas stage yang sudah ada di chatCore + summary pxpipe; field lain
 * di input DIABAIKAN (skema tertutup).
 */
export function buildCompressionShadowEvent(input = {}) {
  const snapshots = input.snapshots || {};
  const applied = input.applied || {};
  const baselineChars = cleanChars(snapshots.baselineChars);
  const afterRtkChars = cleanChars(snapshots.afterRtkChars);
  const afterHeadroomChars = cleanChars(snapshots.afterHeadroomChars);
  const afterInjectionsChars = cleanChars(snapshots.afterInjectionsChars);
  const afterPxpipeChars = cleanChars(snapshots.afterPxpipeChars);

  // Pxpipe: pakai chars dari summary bila ada (originalChars /
  // compressedBodyChars, ukuran JSON.stringify yang sama) supaya
  // chatCore tidak perlu stringify ulang body sesudah pxpipe.
  const pxSummary = input.pxpipeSummary;
  const pxCharsBefore = cleanChars(pxSummary?.originalChars) || afterInjectionsChars;
  const pxCharsAfter = cleanChars(pxSummary?.compressedBodyChars) || afterPxpipeChars;
  const stages = {
    rtk: charStage(applied.rtk, baselineChars, afterRtkChars),
    headroom: charStage(applied.headroom, afterRtkChars, afterHeadroomChars),
    injections: charStage(applied.injections, afterHeadroomChars, afterInjectionsChars),
    pxpipe: pxpipeStage(pxCharsBefore, pxCharsAfter, pxSummary),
  };

  const baselineTokensEst = estTokensChars4V1(baselineChars);
  const finalTokensEst = stages.pxpipe.tokensAfterEst;
  let grossSavedTokensEst = 0;
  let overheadTokensEst = 0;
  for (const stage of Object.values(stages)) {
    grossSavedTokensEst += stage.grossSavedTokensEst;
    overheadTokensEst += stage.overheadTokensEst;
  }
  const netSavedTokensEst = grossSavedTokensEst - overheadTokensEst;

  return {
    v: 1,
    ts: typeof input.ts === "number" && Number.isFinite(input.ts) ? input.ts : Date.now(),
    requestId: cleanId(input.requestId, ID_CAPS.requestId),
    attemptSeq: Number.isInteger(input.attemptSeq) && input.attemptSeq > 0
      ? input.attemptSeq
      : null,
    provider: cleanId(input.provider, ID_CAPS.provider),
    model: cleanId(input.model, ID_CAPS.model),
    format: cleanId(input.format, ID_CAPS.format),
    scope: COMPRESSION_SHADOW_SCOPE,
    notes: cleanNotes(input.notes),
    estimator: COMPRESSION_SHADOW_ESTIMATOR,
    baselineChars,
    baselineTokensEst,
    stages,
    finalChars: stages.pxpipe.charsAfter,
    finalTokensEst,
    grossSavedTokensEst,
    overheadTokensEst,
    netSavedTokensEst,
    netSavedPct: baselineTokensEst > 0
      ? +((netSavedTokensEst / baselineTokensEst) * 100).toFixed(2)
      : null,
  };
}
