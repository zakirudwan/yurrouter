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

function charStage(applied, charsBefore, charsAfter) {
  const tokensBeforeEst = estTokensChars4V1(charsBefore);
  const tokensAfterEst = estTokensChars4V1(charsAfter);
  const deltaTokensEst = tokensAfterEst - tokensBeforeEst;
  return {
    applied: applied === true,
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
  if (applied) {
    if (typeof summary.tokensAfterEst === "number" && Number.isFinite(summary.tokensAfterEst)) {
      tokensAfterEst = Math.max(0, Math.round(summary.tokensAfterEst));
    } else {
      const remainingChars = Math.max(
        0,
        cleanChars(summary.originalChars) - cleanChars(summary.imagedChars),
      );
      tokensAfterEst = estTokensChars4V1(remainingChars) + cleanCount(summary.imageTokensEst);
    }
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
    imageCount: applied ? cleanCount(summary.imageCount) : 0,
    reason: cleanReason(summary?.reason),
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

  const stages = {
    rtk: charStage(applied.rtk, baselineChars, afterRtkChars),
    headroom: charStage(applied.headroom, afterRtkChars, afterHeadroomChars),
    injections: charStage(applied.injections, afterHeadroomChars, afterInjectionsChars),
    pxpipe: pxpipeStage(afterInjectionsChars, afterPxpipeChars, input.pxpipeSummary),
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
    requestId: typeof input.requestId === "string" && input.requestId ? input.requestId : null,
    attemptSeq: Number.isInteger(input.attemptSeq) && input.attemptSeq > 0
      ? input.attemptSeq
      : null,
    provider: typeof input.provider === "string" ? input.provider : null,
    model: typeof input.model === "string" ? input.model : null,
    format: typeof input.format === "string" ? input.format : null,
    estimator: COMPRESSION_SHADOW_ESTIMATOR,
    baselineChars,
    baselineTokensEst,
    stages,
    finalChars: afterPxpipeChars,
    finalTokensEst,
    grossSavedTokensEst,
    overheadTokensEst,
    netSavedTokensEst,
    netSavedPct: baselineTokensEst > 0
      ? +((netSavedTokensEst / baselineTokensEst) * 100).toFixed(2)
      : null,
  };
}
