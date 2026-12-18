// YurRouter Fase 3 (item 19 akhir) — RTK token-saver per-tool + style
// directives, port perilaku dari 9RouterX internal/tokensaver (MIT, lihat
// LICENSE-9ROUTERX). Data 55 filter ada di rtkFilters.json (field `tests`
// dari sumber dibuang; sisanya apa adanya).
//
// STATUS: mesin ini NYATA dan teruji (tests/unit/fase3-rest-rtk.test.js),
// ter-wire Fase 4 lewat chatPipeline.js (flag `rtk` + opt-in per combo;
// saat aktif untuk combo itu, RTK lama open-sse dimatikan per-request
// supaya tidak kompresi ganda). Jalur chat lama memakai
// open-sse/rtk (11 filter JS + caveman, digerbang setting rtkEnabled yang
// default-nya true di settingsRepo). Modul ini digerbang flag `rtk`
// (default OFF) + opt-in per combo; wiring Fase 4 mematikan RTK lama
// per-request saat mesin ini aktif, karena dua mesin kompresi bertumpuk
// = output tool terpotong dua kali.
//
// Guard (sama seperti sumbernya):
//   - Dokumen JSON utuh TIDAK PERNAH di-rewrite filter baris-per-baris.
//   - Pesan tool_calls/function_call tidak disentuh; hanya isi teks hasil
//     tool (role "tool" / blok tool_result) yang boleh dikompres.
//   - Filter bernama-command hanya dipilih lewat command-nya; bila command
//     diketahui dan tak ada filter yang mengklaimnya, teks tidak di-rewrite
//     berdasarkan isi saja (kecuali generic-output).

import { isEnabled } from "./featureFlags.js";
import RAW_FILTERS from "./rtkFilters.json" with { type: "json" };
import { deduplicateLines, normalizeCommand } from "./native.js";

// deduplicateLines + normalizeCommand: unit Rust R2 (native.js,
// fallback JS identik di sana); filter regex tetap di modul ini.
export { deduplicateLines, normalizeCommand };

export function rtkEnabled(opts = {}) {
  if (typeof opts.enabled === "boolean") return opts.enabled;
  return isEnabled("rtk", opts);
}

const ANSI_RE = /\x1b\[[0-9;]*[a-zA-Z]/g;
// Round-6: warning/denied/killed/segfault/timed out/abort ikut
// blocker — baris diagnostik itu tidak boleh hilang jadi pesan
// ringkas sukses / terbuang include-drop (mis. "Permission denied",
// "process killed", "request timed out", "abort: ...").
const SEVERITY_RE = /(error|failed|failure|exception|traceback|fail|ts\d{4}|✖|fatal|panic|critical|warning|warn\b|denied|killed|segfault|sigsegv|segmentation fault|timeout|timed[ -]?out|abort)/i;

// Batas keamanan/perf mesin B (audit RTK): pola filter berasal dari
// data 55 filter; tanpa cap, satu baris 16KB memicu ReDoS shell-grep
// (±5,3 dtk terukur) dan 900 baris spasi 1024 memicu ReDoS
// vitest/jest `\s+at\s+` (13,7 dtk terukur reviewer). Match pola
// hanya di window kepala, tiap baris dipotong sebelum regex, baris
// whitespace-only dilewati sebelum includePatterns, pola stack-trace
// ditulis ulang non-backtracking (compileSafe), dan ada budget
// total per panggilan compressToolMessages. Teks di luar cap
// dilewatkan utuh (fail-open kompresi; output normal di bawah cap
// tidak berubah).
export const RTK_LIMITS = Object.freeze({
  maxTextChars: 1_000_000,
  minTextChars: 100,
  matchWindowChars: 4096,
  maxLineCharsForMatch: 512,
  maxLineCharsForApply: 512,
  maxLinesPerMessage: 20_000,
  maxTotalCharsPerCall: 2_000_000,
  // Round-4 budget kerja: maxTexts turun 512->256 (teks yang benar
  // berubah) dan tiap teks yang diproses membayar biaya kerja
  // tetap di atas panjangnya: 2x window match (cap
  // workCharsPerText) untuk scan pola 55 filter + entries, supaya
  // 400 teks no-match tidak lolos budget chars saja lalu makan
  // detik. Refund: json-guard/no-change tidak makan kuota teks;
  // json-guard juga refund chars+biaya tetap (sisa 1/32 panjang +
  // 64 untuk parse, tanpa scan pola) agar log sesudah JSON besar
  // tetap kompres. No-change chars+biaya kerja TIDAK direfund —
  // itu budget kerja nyatanya. Round-5: total refund json-guard
  // per panggilan dibatasi pool ini (dan tidak melebihi
  // budgetChars): JSON raksasa berurutan tidak bisa refund
  // selamanya lalu mem-parse tanpa batas; sesudah pool habis,
  // json-guard membayar chars+biaya kerja penuh seperti
  // no-change.
  maxToolTextsPerCall: 256,
  workCharsPerText: 8192,
  maxJsonRefundCharsPerCall: 1_000_000,
  maxCommandChars: 8192,
  maxArgsChars: 8192,
  maxJsonDepth: 100,
});
// View baris untuk regex (round-3): run whitespace >8 diringkas ke 8
// spasi (indent trimStart+cap: ^\s+, ^\s{2}, ^\s{4} tetap sama,
// tapi pola \s+\d+:\d+ eslint / ^\s+.*_test go tidak lagi
// kuadratik di baris 512 spasi+karakter), run karakter sama >16
// diringkas ke 16 (y*600+error tetap terlihat; hash {7,40}/[a-f0-9]{12}
// dan \d{4} tetap terpenuhi), lalu cap 512. Output normal: tidak ada
// pola katalog yang butuh run >8 whitespace / >16 karakter sama.
const isWsCode = (c) =>
  c === 32 || (c >= 9 && c <= 13) || c === 160 || c === 5760 ||
  (c >= 8192 && c <= 8202) || c === 8232 || c === 8233 || c === 8239 ||
  c === 8287 || c === 12288 || c === 65279;
function matchView(line) {
  // Deteksi run manual satu lintasan atas 512 karakter pertama
  // (regex backreference per baris jauh lebih mahal di sweep evil
  // 55 filter). Round-6: baris >512 tanpa run yang perlu
  // diringkas di 512 pertama view-nya persis potongan 512 pertama
  // — peringkasan run sesudah posisi 512 tidak mengubah awalan
  // 512 hasil — jadi regex collapse tidak lagi memindai seluruh
  // baris unik panjang (sweep evil unik turun). Run yang perlu
  // diringkas di dalam 512 pertama tetap jalur collapse penuh
  // (y*600+error, 600 spasi+error tetap terlihat).
  const n = Math.min(line.length, RTK_LIMITS.maxLineCharsForApply);
  let run = 1;
  let wsRun = isWsCode(line.charCodeAt(0)) ? 1 : 0;
  for (let i = 1; i < n; i++) {
    run = line[i] === line[i - 1] ? run + 1 : 1;
    wsRun = isWsCode(line.charCodeAt(i)) ? wsRun + 1 : 0;
    if (run > 16 || wsRun > 8) {
      return line
        .replace(/\s{9,}/g, " ".repeat(8))
        .replace(/(.)\1{16,}/g, (m) => m[0].repeat(16))
        .slice(0, RTK_LIMITS.maxLineCharsForApply);
    }
  }
  return line.length <= RTK_LIMITS.maxLineCharsForApply
    ? line
    : line.slice(0, RTK_LIMITS.maxLineCharsForApply);
}
const testView = (re, view) => re.test(view);
// Scan blocker/include ke teks penuh: per baris view cap, dan baris
// panjang >512 dipindai chunk overlap (512, langkah 384, overlap
// 128) supaya error sesudah 600 spasi / y*600 / awalan unik panjang
// tetap memblokir pesan sukses. Anchor ^ di chunk lanjutan longgar
// (false-positive blocker/include = aman: baris ekstra
// dipertahankan). Round-6: scan adalah PLAN multi-set satu
// lintasan — chunk, awal token, dan kandidat head+tail dihitung
// SEKALI per entri lalu di-cache di entri, dan tahap include
// menguji set blocker + set include dalam lintasan chunk/token
// yang sama (dulu isBlocker scan penuh lalu includeTail scan penuh
// lagi: sweep evil baris unik >512 membayar dua kali). Plan dibuat
// sekali per tahap/filter, bukan per baris.
function makeScanPlan(sets) {
  return {
    sets,
    // Kandidat head+tail hanya berguna untuk pola yang bisa
    // menjembatani segmen panjang (quantifier .{..}/\S{..}/\S+/
    // \w+/\d+/\s+/kelas karakter +); pola literal lain sudah
    // terlihat view/chunk/token. Menyaringnya membuat kandidat
    // murah di sweep evil (composer 4 pola, bukan 17).
    candidate: sets.map((patterns) => patterns.filter((re) =>
      /(\.\{|\\S\{|\\S\+|\\w\+|\\d\+|\\s\+|\]\+|\.\*|\.\+)/.test(re.source))),
    // Pola anchored (^...) sesudah pad: ruff `^[A-Z]\d{3}` di
    // "<pad> E501 ..." tidak terlihat view/chunk (anchor di tengah
    // baris). Pindai awal token (sesudah whitespace) untuk pola
    // anchored saja, suffix cap 128. Round-4: berlaku juga baris
    // <=512 non-indent. Token hanya diuji ke pola yang karakter
    // awalnya mungkin cocok (anchoredStarters); starter kosong
    // (mis. ^\s+) tidak pernah cocok di awal token, dibuang di sini.
    anchored: sets.flatMap((patterns, idx) =>
      anchoredWithStarters(patterns)
        .filter(([, starters]) => !starters || starters.size > 0)
        .map(([re, starters]) => ({ re, starters, idx }))),
  };
}
function entryChunks(e) {
  if (!e._chunks) {
    e._chunks = [];
    for (let start = 384; start < e.line.length; start += 384) {
      e._chunks.push(matchView(e.line.slice(start, start + RTK_LIMITS.maxLineCharsForApply)));
    }
  }
  return e._chunks;
}
function entryTokenStarts(e) {
  if (!e._tokenStarts) {
    // Awal token dicari regex (scan C++), bukan loop per karakter
    // JS, lalu di-cache: scan berikutnya untuk entri yang sama
    // tidak membayar pencarian token lagi.
    e._tokenStarts = [];
    const tokenRe = /\s(?=\S)/g;
    let m;
    while ((m = tokenRe.exec(e.line)) !== null) e._tokenStarts.push(m.index + 1);
    // Cap token-padat (reviewer P0): baris 200 token x 1000 baris
    // membuat fase token 4,5 dtk sinkron. Scan awal token dibatasi
    // 24 kepala + 24 ekor per baris; pola anchored sesudah pad
    // panjang tetap terlihat (token diagnostik di kepala/ekor),
    // chunk scan menutup tengah. Tradeoff: anchored persis di
    // token tengah baris sangat padat bisa lolos — arahnya hanya
    // kehilangan baris include, bukan data-loss blocker SEVERITY
    // (itu diuji view/chunk/kandidat, bukan token).
    if (e._tokenStarts.length > 48) {
      e._tokenStarts = [...e._tokenStarts.slice(0, 24), ...e._tokenStarts.slice(-24)];
    }
  }
  return e._tokenStarts;
}
// Kandidat head+tail gabungan (round-6): segmen UNIK >512 di tengah
// pola diagnostik (composer `Class <segmen> not found` /
// `requires <constraint> but`, kubectl
// `deployment.apps/<segmen> created`, df `^/dev/<segmen>\s+`)
// tidak terlihat view kepala (suffix belum muncul), chunk tengah
// (prefix hilang), maupun ekor saja (prefix hilang); run karakter
// sama lolos karena matchView meruntuhkannya, segmen unik tidak.
// Gabungan 256 kepala + 256 ekor menjembatani segmen itu: prefix
// dan suffix pola bertemu lagi dalam kandidat <=512, cap
// compileSafe .{1,512}/\S{1,512} terpenuhi. Varian matchView ikut
// diuji bila beda (run panjang di kepala/ekor). False-positive =
// baris ekstra dipertahankan, arah aman.
function entryCandidate(e) {
  if (!e._candidate) {
    const raw = e.line.slice(0, 256) + e.line.slice(-256);
    const view = matchView(raw);
    e._candidate = view === raw ? [raw] : [raw, view];
  }
  return e._candidate;
}
const SKIP_INCLUDE_VIEW = new Set([1]);
const CANDIDATE_BOTH_SETS = new Set([0, 1]);
// Satu lintasan view -> kandidat -> chunk -> token untuk semua set
// di plan. opts: skipViewRe (pola sudah diuji caller ke view dan
// gagal, mis. SEVERITY di tahap include — chunk/token tetap
// diuji), skipViewSets (set sudah diuji caller ke view dan gagal),
// knownFalseSets (set sudah pasti gagal dari scan sebelumnya),
// candidateSets (set yang diuji ke kandidat head+tail),
// stopOnAny (berhenti begitu satu set cocok — tahap include cukup
// tahu baris dipertahankan). complete=false berarti ada set yang
// belum pasti (berhenti dini); caller tidak boleh meng-cache
// false untuk set itu.
// Cache hasil scan per pola di entri (round-6): scan yang selesai
// penuh dengan set gagal membuktikan tiap pola di set itu gagal di
// view+chunk+token, jadi scan berikutnya untuk entri yang sama
// (matchOutput -> blocker/include -> preserved diagnostik) tidak
// menguji pola itu lagi. Kandidat head+tail dikecualikan: pola
// yang gagal view/chunk/token masih bisa cocok di kandidat, jadi
// fase kandidat selalu menguji pola kandidat yang belum pernah
// diuji ke kandidat entri ini (e._candidateFalse).
function lineScan(plan, e, opts = {}) {
  const results = plan.sets.map(() => false);
  const cachedFalse = e._scanFalse;
  const active = plan.sets.map((patterns, idx) =>
    opts.knownFalseSets?.has(idx)
      ? []
      : patterns.filter((re) => !cachedFalse?.has(re)));
  const done = () => results.every(Boolean) ||
    (opts.stopOnAny && results.some(Boolean));
  const finish = () => ({ results, complete: results.every(Boolean) });
  const resolved = () => results.every((r, idx) => r || active[idx].length === 0);
  active.forEach((patterns, idx) => {
    if (opts.skipViewSets?.has(idx)) return;
    if (patterns.some((re) => re !== opts.skipViewRe && testView(re, e.view))) {
      results[idx] = true;
    }
  });
  if (done()) return finish();
  if (opts.candidateSets && e.line.length > RTK_LIMITS.maxLineCharsForApply) {
    const candActive = plan.candidate.map((patterns, idx) =>
      opts.candidateSets.has(idx) && !results[idx] &&
        !opts.knownFalseSets?.has(idx)
        ? patterns.filter((re) => !e._candidateFalse?.has(re))
        : []);
    if (candActive.some((patterns) => patterns.length)) {
      for (const cand of entryCandidate(e)) {
        candActive.forEach((patterns, idx) => {
          if (!results[idx] && patterns.some((re) => re.test(cand))) {
            results[idx] = true;
          }
        });
        if (done()) return finish();
      }
      // Semua kandidat gagal untuk set yang tetap gagal: pola
      // kandidatnya terbukti gagal di kandidat entri ini.
      candActive.forEach((patterns, idx) => {
        if (!results[idx] && patterns.length) {
          e._candidateFalse ??= new Set();
          for (const re of patterns) e._candidateFalse.add(re);
        }
      });
    }
  }
  if (resolved()) {
    // Semua set cocok atau polanya sudah terbukti gagal di scan
    // sebelumnya (kandidat sudah diuji di atas bila diminta).
    cacheScanFalse(plan, e, results, opts);
    return { results, complete: true };
  }
  if (e.line.length > RTK_LIMITS.maxLineCharsForApply) {
    for (const chunk of entryChunks(e)) {
      active.forEach((patterns, idx) => {
        if (!results[idx] && patterns.some((re) => testView(re, chunk))) {
          results[idx] = true;
        }
      });
      if (done()) return finish();
    }
  }
  const anchoredActive = plan.anchored.filter((a) =>
    !results[a.idx] && active[a.idx].includes(a.re));
  if (anchoredActive.length) {
    for (const i of entryTokenStarts(e)) {
      const c = e.line[i];
      let suffix = null;
      for (const a of anchoredActive) {
        if (results[a.idx]) continue;
        if (a.starters && !a.starters.has(c)) continue;
        suffix ??= e.line.slice(i, i + 128);
        if (a.re.test(suffix)) results[a.idx] = true;
      }
      if (done()) return finish();
    }
  }
  cacheScanFalse(plan, e, results, opts);
  return { results, complete: true };
}
// Scan selesai penuh: set yang gagal membuktikan semua polanya
// gagal view+chunk+token untuk entri ini (view yang di-skip
// dijamin caller gagal). Set yang cocok tidak di-cache per pola:
// pola mana yang cocok tidak diketahui (some() berhenti dini).
function cacheScanFalse(plan, e, results, opts) {
  plan.sets.forEach((patterns, idx) => {
    if (results[idx] || opts.knownFalseSets?.has(idx)) return;
    e._scanFalse ??= new Set();
    for (const re of patterns) e._scanFalse.add(re);
  });
}
const anchoredCache = new WeakMap();
function anchoredWithStarters(patterns) {
  if (!anchoredCache.has(patterns)) {
    anchoredCache.set(patterns, patterns
      .filter((re) => re.source.startsWith("^"))
      .map((re) => [re, anchoredStarters(re)]));
  }
  return anchoredCache.get(patterns);
}
// Karakter awal yang mungkin untuk pola anchored, dari atom pertama
// sesudah ^ (kelas [A-Z], \d, literal, grup alternatif, \s*/\s+).
// null = tidak diketahui (uji semua token); Set kosong = tidak
// pernah cocok di awal token. Flag i: huruf dua kasus dimasukkan.
const starterCache = new WeakMap();
function anchoredStarters(re) {
  if (!starterCache.has(re)) {
    starterCache.set(re, firstAtomStarters(re.source.slice(1), re.flags.includes("i")));
  }
  return starterCache.get(re);
}
function addChar(set, ch, ci) {
  set.add(ch);
  if (ci) { set.add(ch.toLowerCase()); set.add(ch.toUpperCase()); }
}
function firstAtomStarters(src, ci) {
  if (!src) return null;
  let set = new Set();
  let rest = "";
  const c = src[0];
  if (c === "\\") {
    const e = src[1];
    if (e === "d") { for (const d of "0123456789") set.add(d); rest = src.slice(2); }
    else if (e === "w") { for (const d of "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_") set.add(d); rest = src.slice(2); }
    else if (e === "s") {
      // ^\s+ / ^\s{2} / ^\s: awal token non-whitespace, tak cocok.
      // ^\s* / ^\s{0,..}: lewati atom, starter dari atom berikutnya.
      const q = src.slice(2);
      if (q.startsWith("*") || q.startsWith("?") || /^\{0[,\}]/.test(q)) {
        return firstAtomStarters(q.replace(/^(?:[*?]|\{\d+(?:,\d*)?\})/, ""), ci);
      }
      return set; // kosong
    }
    else if (e === "b" || e === "B") return firstAtomStarters(src.slice(2), ci);
    else if (e && !"SwWSdDbB".includes(e)) { addChar(set, e, ci); rest = src.slice(2); }
    else return null;
  } else if (c === "[") {
    const end = src.indexOf("]");
    if (end < 0 || src[1] === "^") return null;
    const body = src.slice(1, end);
    for (let i = 0; i < body.length; i++) {
      if (body[i] === "\\") {
        const e = body[++i];
        if (e === "d") { for (const d of "0123456789") set.add(d); }
        else if (e === "w") { for (const d of "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_") set.add(d); }
        else if (e) addChar(set, e, ci);
        else return null;
      } else if (body[i + 1] === "-" && body[i + 2] && body[i + 2] !== "]") {
        const lo = body.charCodeAt(i), hi = body.charCodeAt(i + 2);
        if (hi - lo > 128) return null;
        for (let k = lo; k <= hi; k++) addChar(set, String.fromCharCode(k), ci);
        i += 2;
      } else addChar(set, body[i], ci);
    }
    rest = src.slice(end + 1);
  } else if (c === "(") {
    // Grup (?:a|b|...) / (a|b): union starter tiap alternatif.
    const inner = src.startsWith("(?:") ? src.slice(3) : src.slice(1);
    if (inner.startsWith("?")) return null;
    let depth = 0, end = -1;
    for (let i = 0; i < inner.length; i++) {
      if (inner[i] === "\\") i++;
      else if (inner[i] === "(") depth++;
      else if (inner[i] === ")") { if (depth === 0) { end = i; break; } depth--; }
    }
    if (end < 0) return null;
    const alts = [];
    let d2 = 0, last = 0;
    const body = inner.slice(0, end);
    for (let i = 0; i < body.length; i++) {
      if (body[i] === "\\") i++;
      else if (body[i] === "(") d2++;
      else if (body[i] === ")") d2--;
      else if (body[i] === "|" && d2 === 0) { alts.push(body.slice(last, i)); last = i + 1; }
    }
    alts.push(body.slice(last));
    for (const alt of alts) {
      const s = firstAtomStarters(alt, ci);
      if (!s) return null;
      for (const ch of s) set.add(ch);
    }
    rest = inner.slice(end + 1);
  } else if (c === "$") {
    return set; // kosong: suffix token tak pernah kosong
  } else if (".*+?|)^".includes(c)) {
    return null;
  } else {
    addChar(set, c, ci);
    rest = src.slice(1);
  }
  // Atom pertama opsional (* ? {0,..}): starter atom berikutnya ikut.
  if (rest.startsWith("*") || rest.startsWith("?") || /^\{0[,\}]/.test(rest)) {
    const next = firstAtomStarters(rest.replace(/^(?:[*?]|\{\d+(?:,\d*)?\})/, ""), ci);
    if (!next) return null;
    for (const ch of next) set.add(ch);
  }
  return set;
}
function matchesAnyLine(patterns, entries) {
  const plan = makeScanPlan([patterns]);
  for (const e of entries) {
    if (!e.hasText) continue;
    if (lineScan(plan, e).results[0]) return true;
  }
  return false;
}
// Entri baris: view + hasText dihitung SEKALI, dipakai semua tahap
// (blocker/drop/include/collapse/preserved) — sweep evil 975KB tidak
// membayar matchView/trim berulang per pola per tahap.
const toEntries = (lines) => lines.map((line) => ({
  line, view: matchView(line), hasText: /\S/.test(line),
}));
function matchWindow(text) {
  return text.slice(0, RTK_LIMITS.matchWindowChars)
    .split("\n")
    .map(matchView)
    .join("\n");
}

export function normalizeFilterCategory(cat) {
  switch (String(cat || "").trim().toLowerCase()) {
    case "git": return "git";
    case "build": return "build";
    case "test": return "test";
    case "package": return "package";
    case "docker": case "cloud": case "infra": return "docker";
    default: return "system"; // system/shell/generic/lainnya
  }
}

function compileSafe(pat) {
  if (!pat) return null;
  // Penulisan ulang non-backtracking umum (round-3, generalisasi dari
  // `\s+at\s+` vitest/jest): pola katalog apa adanya dari data, tapi
  // bentuk kuadratiknya di baris spasi/karakter panjang dimatikan
  // tanpa mengubah hasil match normal (test keberadaan saja):
  // - `\s+at\s+` -> `(?:^|\s)at\s` (satu spasi sebelum "at" cukup).
  // - `\s+` di AWAL pola tanpa anchor (eslint `\s+\d+:\d+...`,
  //   du `\s+total$`) -> `\s`: whitespace terakhir sebelum token
  //   selalu memenuhi, engine tidak lagi mencoba tiap posisi spasi
  //   dengan scan \s+ sampai ujung. `^\s+` TIDAK diubah (indent).
  // - `^\s+.*` (go `^\s+.*_test\.go:\d+`) -> `^\s.*`: .* menelan
  //   sisa indent, partisi \s+/.* yang kuadratik hilang.
  // - `.*` -> cap berbatas: anchored `^` (satu posisi awal per
  //   baris) `.{0,512}` = selebar view baris (path eslint >384
  //   tidak lagi dibuang; backtrack anchored tetap linear di view
  //   512), tak-anchored `.{0,256}`.
  // - `.+` / `\S+` sebelum `\s` -> cap 512 (round-5, naik dari
  //   384/448/256): selebar view baris, jadi segmen sah sepanjang
  //   apa pun yang masih terlihat view tidak dibuang (composer
  //   `Class .+ not found` FQCN ~490, `requires .+ but`
  //   constraint panjang, device df `/dev/...` >448, nama kubectl
  //   `deployment.apps/...` >256). Pola katalog tak-anchored
  //   semua berprefix literal, jadi posisi awal yang membayar
  //   backtrack hanya sesudah literal itu, dan view 512 membatasi
  //   kerja per baris. `=+` -> `={1,64}` (banner pytest; view
  //   meruntuhkan run = ke 16).
  let safe = String(pat).replaceAll("\\s+at\\s+", "(?:^|\\s)at\\s");
  if (safe.startsWith("\\s+")) safe = `\\s${safe.slice(3)}`;
  safe = safe.replace(/^\^\\s\+\.\*/, "^\\s.*");
  const anchored = safe.startsWith("^");
  safe = safe
    .replaceAll(".*", anchored ? ".{0,512}" : ".{0,256}")
    .replaceAll(".+", ".{1,512}")
    .replaceAll("\\S+\\s", "\\S{1,512}\\s")
    .replaceAll("=+", "={1,64}");
  try { return new RegExp(safe, "im"); } catch { /* pola Go RE2 yang tak valid di JS */ }
  try { return new RegExp(safe); } catch { return null; }
}
const compileList = (pats) => (pats || []).map(compileSafe).filter(Boolean);

let compiled = null;
export function loadRtkFilters() {
  if (compiled) return compiled;
  compiled = RAW_FILTERS.map((raw) => ({
    id: raw.id,
    label: raw.label || raw.id,
    description: raw.description || "",
    rawCategory: raw.category || "",
    category: normalizeFilterCategory(raw.category),
    priority: raw.priority || 0,
    commands: compileList(raw.match?.commands),
    patterns: compileList(raw.match?.patterns),
    includePatterns: compileList(raw.rules?.includePatterns),
    dropPatterns: compileList(raw.rules?.dropPatterns),
    collapsePatterns: compileList(raw.rules?.collapsePatterns),
    matchOutputs: (raw.rules?.matchOutput || [])
      .map((mo) => ({ pattern: compileSafe(mo.pattern), message: mo.message, unless: compileSafe(mo.unless) }))
      .filter((mo) => mo.pattern),
    errorPatterns: compileList(raw.preserve?.errorPatterns),
    summaryPatterns: compileList(raw.preserve?.summaryPatterns),
    stripAnsi: !!raw.rules?.stripAnsi,
    deduplicate: !!raw.rules?.deduplicate,
    maxLines: raw.rules?.maxLines || 0,
    headLines: raw.rules?.headLines || 0,
    tailLines: raw.rules?.tailLines || 0,
    onEmpty: raw.rules?.onEmpty || "",
  })).sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  return compiled;
}

export function rtkFilterCatalog(opts = {}) {
  return loadRtkFilters().map((f) => ({
    id: f.id, label: f.label, category: f.category,
    description: f.description, priority: f.priority,
    enabled: isFilterEnabled(f, opts),
  }));
}

function isFilterEnabled(f, opts = {}) {
  // Per-combo storage: array allowlists; direct callers: maps {id:bool}.
  // Both present = AND. Entries dinormalisasi trim+lowercase (kategori
  // juga alias cloud->docker dll), konsisten dengan pipelineSettings
  // dan GET /api/yur/rtk/filters.
  let filterOk = true, categoryOk = true;
  if (Array.isArray(opts.filters)) {
    filterOk = opts.filters.some((v) => String(v).trim().toLowerCase() === f.id);
  } else if (opts.filters && Object.prototype.hasOwnProperty.call(opts.filters, f.id)) filterOk = !!opts.filters[f.id];
  if (Array.isArray(opts.categories)) categoryOk = opts.categories.map(normalizeFilterCategory).includes(f.category);
  else if (opts.categories && Object.prototype.hasOwnProperty.call(opts.categories, f.category)) categoryOk = !!opts.categories[f.category];
  return filterOk && categoryOk;
}

/** Kedalaman nesting kurung JSON (sadar string/escape), berhenti di cap. */
function jsonDepthExceeds(t, cap) {
  let depth = 0, inString = false, escaped = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") { if (++depth > cap) return true; }
    else if (ch === "}" || ch === "]") depth = Math.max(0, depth - 1);
  }
  return false;
}

/** Dokumen JSON utuh? (guard utama — jangan rewrite JSON per baris) */
export function isStructuredJson(text) {
  const raw = String(text || "");
  if (raw.length > RTK_LIMITS.maxTextChars) return false; // tolak cepat
  const t = raw.trim();
  // Tolak cepat tanpa regex full-text: hanya dokumen yang dibuka dan
  // ditutup kurung JSON yang layak di-parse.
  if (t.length < 2 || (t[0] !== "{" && t[0] !== "[") || (t.at(-1) !== "}" && t.at(-1) !== "]")) return false;
  // Nesting dalam: perlakukan sebagai JSON terstruktur TANPA parse
  // penuh (guard saja — teks dilewatkan utuh, tidak di-rewrite).
  if (jsonDepthExceeds(t, RTK_LIMITS.maxJsonDepth)) return true;
  try { JSON.parse(t); return true; } catch { return false; }
}

export function matchRtkFilter(text, command, opts = {}) {
  if (String(text ?? "").length > RTK_LIMITS.maxTextChars) return null;
  // opts._jsonChecked: pemanggil sudah menjalankan isStructuredJson
  // sekali; jangan parse ulang di sini.
  if (!opts._jsonChecked && isStructuredJson(text)) return null;
  const filters = loadRtkFilters();
  // Cap command SEBELUM normalize/regex: command raksasa tidak boleh
  // jadi vektor ReDoS pola commands.
  const cmd = normalizeCommand(String(command ?? "").slice(0, RTK_LIMITS.maxCommandChars));
  if (cmd) {
    for (const f of filters) {
      if (!isFilterEnabled(f, opts)) continue;
      if (f.commands.some((re) => re.test(cmd))) return f;
    }
  }
  const window = matchWindow(String(text ?? ""));
  for (const f of filters) {
    if (f.id === "generic-output" || !isFilterEnabled(f, opts)) continue;
    if (cmd && f.commands.length > 0) continue;
    if (f.patterns.some((re) => re.test(window))) return f;
  }
  const generic = filters.find((f) => f.id === "generic-output");
  return generic && isFilterEnabled(generic, opts) ? generic : null;
}

function preservedDiagnosticLines(middle, kept, f) {
  const keptSet = new Set(kept.map((e) => e.line));
  const patterns = [SEVERITY_RE, ...f.errorPatterns, ...f.summaryPatterns];
  const plan = makeScanPlan([patterns]);
  return middle.filter((e) =>
    e.hasText &&
    !keptSet.has(e.line) &&
    // Baris diagnostik panjang: scan chunk overlap yang sama dengan
    // blocker (chunk/token dari cache entri), error sesudah awalan
    // >512 tetap dipertahankan.
    lineScan(plan, e).results[0]);
}

export function applyRtkFilter(f, text, maxLinesLimit = 0) {
  const techniques = [f.id];
  let curr = String(text);
  if (f.stripAnsi) curr = curr.replace(ANSI_RE, "");
  let entries = toEntries(curr.split("\n"));
  const origCount = entries.length;
  // Cap baris per pesan: di luar ini passthrough utuh (fail-open).
  if (origCount > RTK_LIMITS.maxLinesPerMessage) return { text: curr, techniques };
  const moWindow = matchWindow(curr);
  for (const mo of f.matchOutputs) {
    if (!mo.pattern.test(moWindow)) continue;
    // unless + errorPatterns filter + SEVERITY_RE dicek ke TEKS
    // PENUH (scan murah per baris ber-cap), bukan hanya window
    // kepala: error di ekor tidak boleh diganti pesan sukses
    // ("vite: build ok" / "git: switched branch"). errorPatterns
    // jadi unless implisit untuk matchOutput tanpa unless (mis.
    // git-branch "Already on"). Round-5: SEVERITY_RE ikut memblokir
    // karena errorPatterns/unless katalog sempit (git/vite hanya
    // error|failed, ruff ^[A-Z]\d{3}/error:, prettier [error]) —
    // baris "fatal: ..." / "Exception ..." sesudah penanda sukses
    // tidak boleh hilang jadi pesan ringkas.
    const blockers = [...(mo.unless ? [mo.unless] : []), ...f.errorPatterns, SEVERITY_RE];
    if (blockers.length && matchesAnyLine(blockers, entries)) continue;
    return { text: mo.message, techniques: [...techniques, `${f.id}:match-output`] };
  }
  // Round-4: baris blocker error (errorPatterns filter + SEVERITY)
  // ditandai sekali dan DIPERTAHANKAN di output, bukan hanya
  // memblokir pesan ringkas matchOutput. Error sesudah pad unik/
  // token >500 tidak terlihat view 512, jadi drop/include yang
  // hanya menguji view membuangnya (vite/git/prettier). Tanda
  // dihitung malas (hanya baris yang akan dibuang/tidak ter-include)
  // lewat lineScan (chunk overlap + token anchored), lalu
  // di-cache di entri untuk tahap berikutnya.
  const blockerPatterns = [...f.errorPatterns, SEVERITY_RE];
  const blockerPlan = makeScanPlan([blockerPatterns]);
  const isBlocker = (e, severityViewChecked = false) => {
    if (e.blocker === undefined) {
      e.blocker = e.hasText && lineScan(blockerPlan, e, {
        skipViewRe: severityViewChecked ? SEVERITY_RE : null,
      }).results[0];
    }
    return e.blocker;
  };
  if (f.dropPatterns.length) {
    // Baris whitespace-only: keputusan drop cukup diuji sekali ke
    // sampel kosong, bukan regex per baris spasi panjang.
    const dropBlank = f.dropPatterns.some((re) => re.test(" ".repeat(64)) || re.test(""));
    entries = entries.filter((e) =>
      e.hasText
        ? !f.dropPatterns.some((re) => testView(re, e.view)) || isBlocker(e)
        : !dropBlank);
  }
  if (f.includePatterns.length) {
    // Baris whitespace-only dilewati SEBELUM regex: tidak pernah jadi
    // baris diagnostik, dan pola `\s+at\s+` di baris spasi 1024 adalah
    // vektor ReDoS yang dilaporkan reviewer.
    // Round-6: baris >512 yang gagal include+severity di view diuji
    // SATU lintasan gabungan (set blocker + set include): kandidat
    // head+tail (segmen unik >512 kubectl/composer/df, path eslint
    // >512) lalu chunk/token dari cache entri yang sama. Dulu
    // isBlocker scan chunk/token penuh, lalu includeTail scan
    // chunk/token penuh lagi + ekor dua kali — sweep evil unik
    // membayar ganda. Hasil per set di-cache di entri
    // (e.blocker/e.includeLong) hanya bila pasti; berhenti dini
    // saat satu set cocok tidak meng-cache false set lainnya.
    // Baris <=512: cukup isBlocker (token anchored), include view
    // sudah gagal di predikat.
    const longPlan = makeScanPlan([blockerPatterns, f.includePatterns]);
    const longLineKept = (e) => {
      if (e.blocker || e.includeLong) return true;
      if (e.line.length <= RTK_LIMITS.maxLineCharsForApply) return isBlocker(e, true);
      if (e.blocker === false && e.includeLong === false) return false;
      const knownFalseSets = (e.blocker === false || e.includeLong === false)
        ? new Set([
            ...(e.blocker === false ? [0] : []),
            ...(e.includeLong === false ? [1] : []),
          ])
        : null;
      const { results, complete } = lineScan(longPlan, e, {
        skipViewRe: SEVERITY_RE,
        skipViewSets: SKIP_INCLUDE_VIEW,
        knownFalseSets,
        candidateSets: CANDIDATE_BOTH_SETS,
        stopOnAny: true,
      });
      if (results[0]) e.blocker = true;
      if (results[1]) e.includeLong = true;
      if (complete) { e.blocker = results[0]; e.includeLong = results[1]; }
      return results[0] || results[1];
    };
    const kept = entries.filter((e) =>
      e.hasText &&
      (f.includePatterns.some((re) => testView(re, e.view)) ||
        testView(SEVERITY_RE, e.view) || longLineKept(e)));
    if (kept.length > 0) { entries = kept; techniques.push(`${f.id}:include`); }
  }
  if (f.collapsePatterns.length) {
    const seen = new Set();
    entries = entries.filter((e) => {
      if (!e.hasText) return true; // baris kosong bukan baris collapse
      if (!f.collapsePatterns.some((re) => testView(re, e.view))) return true;
      const key = e.line.trim();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  if (f.deduplicate) {
    const d = deduplicateLines(entries.map((e) => e.line).join("\n"));
    if (d.changed) { entries = toEntries(d.text.split("\n")); techniques.push(`${f.id}:deduplicate`); }
  }
  let effMax = f.maxLines;
  if (effMax <= 0 || (maxLinesLimit > 0 && maxLinesLimit < effMax)) effMax = maxLinesLimit;
  if (effMax > 0 && entries.length > effMax) {
    // Hard cap: total output <= effMax, TERMASUK marker + preserved.
    // Budget: 1 marker, preserved diagnostik diprioritaskan berikutnya,
    // head/tail mengisi sisa budget saja.
    let headCount = f.headLines > 0 ? f.headLines : Math.floor(effMax / 2);
    let tailCount = f.tailLines > 0 ? f.tailLines : Math.floor(effMax / 2);
    const contentBudget = Math.max(0, effMax - 1); // marker selalu 1 baris
    if (headCount + tailCount > contentBudget) {
      const scale = contentBudget / (headCount + tailCount);
      headCount = Math.min(contentBudget, Math.max(contentBudget > 0 ? 1 : 0, Math.floor(headCount * scale)));
      tailCount = Math.max(0, contentBudget - headCount);
    }
    if (headCount + tailCount >= entries.length) {
      headCount = Math.floor(entries.length / 2);
      tailCount = entries.length - headCount;
    }
    let head = entries.slice(0, headCount);
    let tail = tailCount > 0 ? entries.slice(entries.length - tailCount) : [];
    const middle = entries.slice(headCount, entries.length - tailCount);
    const preservedAll = preservedDiagnosticLines(middle, [...head, ...tail], f);
    const preserved = preservedAll.slice(0, contentBudget);
    // Sisa budget untuk head/tail setelah preserved: susutkan proporsional.
    const headTailBudget = contentBudget - preserved.length;
    if (head.length + tail.length > headTailBudget) {
      const total = head.length + tail.length;
      const keepHead = total > 0 ? Math.min(head.length, Math.round(headTailBudget * (head.length / total))) : 0;
      const keepTail = Math.min(tail.length, headTailBudget - keepHead);
      head = head.slice(0, keepHead);
      tail = keepTail > 0 ? tail.slice(tail.length - keepTail) : [];
      // Sisa slot (pembulatan) kembalikan ke head dulu.
      const spare = headTailBudget - head.length - tail.length;
      if (spare > 0 && head.length < headCount) head = entries.slice(0, Math.min(headCount, head.length + spare));
    }
    const keptCount = head.length + preserved.length + tail.length;
    const dropped = entries.length - keptCount;
    const marker = `... (${dropped} lines truncated by ${f.id})`;
    entries = [...head, { line: marker, view: marker, hasText: true }, ...preserved, ...tail];
    techniques.push(`${f.id}:truncate`);
  }
  let out = entries.map((e) => e.line).join("\n");
  if (out.trim() === "" && f.onEmpty) out = f.onEmpty;
  if (entries.length < origCount) techniques.push(`${f.id}:filter`);
  return { text: out, techniques };
}

/**
 * Kompres satu output tool. Flag OFF (default) = passthrough utuh.
 * opts: { enabled, command, maxLines, filters:{id:bool}, categories:{cat:bool} }
 */
export function compressToolOutput(text, opts = {}) {
  const input = String(text ?? "");
  const base = { text: input, filterId: null, techniques: [], changed: false, savedChars: 0 };
  if (!rtkEnabled(opts)) return { ...base, reason: "flag-off" };
  if (!input) return { ...base, reason: "empty" };
  if (input.length > RTK_LIMITS.maxTextChars) return { ...base, reason: "too-large" };
  if (isStructuredJson(input)) return { ...base, reason: "json-guard" };
  if (input.length < RTK_LIMITS.minTextChars) return { ...base, reason: "too-small" };
  // Cap baris per pesan (hitung murah, berhenti di cap).
  let lineCount = 1;
  for (let i = 0; i < input.length && lineCount <= RTK_LIMITS.maxLinesPerMessage; i++) {
    if (input.charCodeAt(i) === 10) lineCount++;
  }
  if (lineCount > RTK_LIMITS.maxLinesPerMessage) return { ...base, reason: "too-many-lines" };
  const f = matchRtkFilter(input, opts.command || "", { ...opts, _jsonChecked: true });
  if (!f) return { ...base, reason: "no-filter" };
  const { text: out, techniques } = applyRtkFilter(f, input, opts.maxLines || 0);
  // Jangan pernah mengembalikan hasil yang lebih panjang dari aslinya.
  if (out.length >= input.length) return { ...base, filterId: f.id, reason: "no-saving" };
  return {
    text: out, filterId: f.id, techniques,
    changed: out !== input, savedChars: input.length - out.length, reason: "ok",
  };
}

// Ekstrak command dari argumen tool-call (bash/shell style):
// {command|cmd|script: "..."} sebagai object atau string JSON.
// Cap SEBELUM JSON.parse/regex: argumen string >8KB tidak di-parse
// sama sekali, command dipotong 8KB.
function commandFromArgs(args) {
  let obj = args;
  if (typeof args === "string") {
    if (args.length > RTK_LIMITS.maxArgsChars) return "";
    try { obj = JSON.parse(args); } catch { return ""; }
  }
  if (!obj || typeof obj !== "object") return "";
  for (const key of ["command", "cmd", "script"]) {
    if (typeof obj[key] === "string" && obj[key].trim()) {
      return obj[key].slice(0, RTK_LIMITS.maxCommandChars);
    }
  }
  return "";
}

// Daftarkan command tool-call SATU pesan ke antrean FIFO per id
// (round-5). Dipanggil SESUDAH pesan itu diproses sebagai hasil
// (sekuensial): hasil hanya boleh memakai tool_call SEBELUMNYA.
// Id yang sama boleh muncul berkali-kali — se-pesan (tool_calls
// paralel id sama), antar giliran (id reuse), atau interleave id
// lain — tiap kemunculan masuk antrean id-nya, dan tiap hasil
// mengonsumsi KEPALA antrean id itu, jadi hasil ke-n selalu
// memakai command tool_call ke-n dengan id tersebut. Tool-call
// tanpa command terekstrak (mis. read-file; nama tool saja bukan
// command) masuk sebagai sentinel null: hasil pasangannya tidak
// dikompres memakai command basi dari kemunculan sebelumnya
// (round-4 df -> read-file id sama), dan antrean tetap sejajar
// untuk hasil berikutnya.
// Round-6 dedup hybrid per pesan: pesan hybrid membawa panggilan
// yang SAMA dalam dua representasi sekaligus (tool_calls +
// content tool_use, function_call + type function_call, dst).
// Kemunculan id yang sama dari SUMBER BERBEDA dalam satu pesan
// adalah duplikat representasi, didaftarkan sekali saja — kalau
// tidak, antrean punya sisa basi yang dikonsumsi hasil berikutnya
// yang tidak berhubungan. Kemunculan dari sumber yang sama
// (tool_calls paralel id sama, dua blok tool_use id sama) tetap
// panggilan berbeda dan tetap antre berurutan. Bila representasi
// pertama sentinel null (argumen tak terekstrak) dan representasi
// berikutnya membawa command, slot antrean yang sama di-upgrade,
// bukan ditambah slot baru.
function registerCommands(msg, queues) {
  // Dedup per ORDINAL kemunculan (reviewer P1): kemunculan ke-n id
  // yang sama dari sumber mana pun adalah representasi panggilan
  // ke-n; hanya ordinal baru yang menambah slot. Dua panggilan
  // paralel id sama di dua representasi = 2 slot, bukan 3-4.
  const seen = new Map(); // id -> { counts:Map, slots:[{q,index}] }
  const put = (id, cmd, source) => {
    if (id == null) return;
    const key = String(id);
    const val = cmd || null;
    let prev = seen.get(key);
    if (!prev) { prev = { counts: new Map(), slots: [] }; seen.set(key, prev); }
    const ordinal = prev.counts.get(source) || 0;
    prev.counts.set(source, ordinal + 1);
    if (ordinal < prev.slots.length) {
      const slot = prev.slots[ordinal];
      if (val && !slot.q.items[slot.index]) slot.q.items[slot.index] = val;
      return;
    }
    let q = queues.get(key);
    if (!q) { q = { items: [], head: 0 }; queues.set(key, q); }
    const slot = { q, index: q.items.length };
    q.items.push(val);
    prev.slots.push(slot);
  };
  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      put(tc?.id, commandFromArgs(tc?.function?.arguments ?? tc?.arguments), "tool_calls");
    }
  }
  if (msg.function_call) {
    put(msg.id, commandFromArgs(msg.function_call.arguments), "function_call");
  }
  if (msg.type === "function_call") {
    put(msg.call_id || msg.id, commandFromArgs(msg.arguments), "type_function_call");
  }
  if (Array.isArray(msg.content)) {
    for (const block of msg.content) {
      if (block?.type === "tool_use" && block.id) {
        put(block.id, commandFromArgs(block.input), "tool_use");
      }
    }
  }
}

// Varian is_error/status dari berbagai client dinormalisasi:
// true/"true"/1, isError, status error|failed|failure (case bebas),
// atau field error terisi pada hasil tool.
function isErrorResult(x) {
  if (!x || typeof x !== "object") return false;
  const flag = x.is_error ?? x.isError;
  if (flag === true || flag === 1 || String(flag).trim().toLowerCase() === "true") return true;
  const status = String(x.status ?? "").trim().toLowerCase();
  if (status === "error" || status === "failed" || status === "failure" || status === "errored") return true;
  return Boolean(x.error);
}

/**
 * Kompres isi hasil tool di daftar pesan (OpenAI role:"tool" string content,
 * Anthropic blok tool_result teks). Pesan tool_calls/function_call dan isi
 * JSON dilewatkan utuh. Mengembalikan salinan; input tidak dimutasi.
 * Budget total per panggilan (opts.budgetChars / opts.maxToolTexts
 * untuk override): teks hasil tool di luar budget dilewatkan utuh.
 */
export function compressToolMessages(messages, opts = {}) {
  if (!Array.isArray(messages) || !rtkEnabled(opts)) {
    return { messages, changedCount: 0, savedChars: 0 };
  }
  const budgetChars = Number.isFinite(opts.budgetChars) && opts.budgetChars > 0
    ? opts.budgetChars : RTK_LIMITS.maxTotalCharsPerCall;
  const maxTexts = Number.isFinite(opts.maxToolTexts) && opts.maxToolTexts > 0
    ? opts.maxToolTexts : RTK_LIMITS.maxToolTextsPerCall;
  const commandQueues = new Map();
  // Konsumsi kepala antrean FIFO id (round-5): sentinel null /
  // antrean kosong / id tak dikenal = tanpa command tool-call,
  // jatuh ke opts.command eksplisit pemanggil bila ada. Pointer
  // head (bukan shift) supaya konsumsi O(1) walau antrean panjang.
  const consumeCommand = (id) => {
    if (id == null) return opts.command || "";
    const key = String(id);
    const q = commandQueues.get(key);
    if (!q || q.head >= q.items.length) return opts.command || "";
    const cmd = q.items[q.head++];
    if (q.head >= q.items.length) commandQueues.delete(key);
    return cmd || opts.command || "";
  };
  // Dedup konsumsi hybrid per pesan (round-6, pasangan dedup
  // registerCommands): hasil yang sama muncul dalam dua
  // representasi sekaligus (role tool + blok tool_result,
  // function_call_output + blok tool_result) mengonsumsi kepala
  // antrean SEKALI dan kedua representasi memakai command yang
  // sama. Kemunculan berikutnya dari sumber yang sama (dua blok
  // tool_result id sama) adalah hasil berbeda: konsumsi lagi.
  let consumedThisMsg = new Map(); // id -> { counts:Map, commands:[] }
  const consumeHybrid = (source, id) => {
    if (id == null) return opts.command || "";
    const key = String(id);
    let prev = consumedThisMsg.get(key);
    if (!prev) { prev = { counts: new Map(), commands: [] }; consumedThisMsg.set(key, prev); }
    const ordinal = prev.counts.get(source) || 0;
    prev.counts.set(source, ordinal + 1);
    if (ordinal < prev.commands.length) return prev.commands[ordinal];
    const command = consumeCommand(id);
    prev.commands.push(command);
    return command;
  };
  let changedCount = 0;
  let savedChars = 0;
  let spentChars = 0;
  let spentTexts = 0;
  // Pool refund json-guard (round-5): total refund chars per
  // panggilan dibatasi, bukan per teks.
  let jsonRefundPool = Math.min(
    RTK_LIMITS.maxJsonRefundCharsPerCall, budgetChars,
  );
  const tryCompress = (text, command) => {
    // Teks mungil (<minTextChars, pasti too-small) dan teks raksasa
    // (>maxTextChars, pasti too-large) tidak menghabiskan budget:
    // keduanya ditolak tanpa kerja regex, jadi teks besar berikutnya
    // yang benar-benar bisa dikompres tidak ikut terblokir.
    if (text.length < RTK_LIMITS.minTextChars || text.length > RTK_LIMITS.maxTextChars) return null;
    if (spentTexts >= maxTexts || spentChars + text.length > budgetChars) return null;
    // Budget kerja (round-4): biaya tetap per teks dihitung di
    // spentChars (scan pola/window/entries tidak gratis walau teks
    // kecil), jadi jumlah teks yang benar-benar diproses berbatas
    // walau total chars di bawah budget. Cek masuk tetap memakai
    // text.length saja supaya teks pertama yang muat budgetChars
    // eksplisit tidak ditolak biaya tetapnya sendiri.
    const workCharge = Math.min(2 * text.length, RTK_LIMITS.workCharsPerText);
    spentTexts++;
    spentChars += text.length + workCharge;
    const r = compressToolOutput(text, { ...opts, enabled: true, command });
    if (!r.changed) {
      // Refund kuota teks untuk json-guard/no-change: keduanya
      // tidak menghasilkan kompresi, jadi tidak boleh menghabiskan
      // maxTexts untuk log berikutnya. Json-guard juga refund
      // chars+biaya tetap (sisa 1/32 panjang + 64 untuk parse,
      // tanpa scan pola) agar log sesudah JSON besar tetap
      // kompres; no-change chars+biaya kerja dipertahankan
      // sebagai budget kerja.
      spentTexts--;
      if (r.reason === "json-guard") {
        // Refund diambil dari pool total (round-5): pool habis =
        // tidak ada refund lagi, teks JSON berikutnya membayar
        // penuh dan budgetChars akhirnya menutup pintu.
        const refund = Math.min(
          jsonRefundPool,
          text.length + workCharge - Math.ceil(text.length / 32) - 64,
        );
        jsonRefundPool -= refund;
        spentChars -= refund;
      }
      return null;
    }
    changedCount++; savedChars += r.savedChars;
    return r.text;
  };
  const out = [];
  for (const msg of messages) {
    if (!msg || typeof msg !== "object") { out.push(msg); continue; }
    let next = msg;
    // Tiap kemunculan hasil di pesan ini mengonsumsi kepala
    // antrean FIFO id-nya SEKALI, urut kemunculan, termasuk hasil
    // is_error / di luar budget / pesan yang tidak dikompres:
    // antrean harus tetap sejajar dengan urutan tool_call.
    // Konsumsi terjadi sebelum registerCommands pesan ini, jadi
    // hasil tidak pernah memakai tool_call di pesan yang sama.
    let roleCommand = null;
    let fnCommand = null;
    const blockCommands = new Map();
    consumedThisMsg = new Map();
    if (msg.role === "tool" && msg.tool_call_id != null) {
      roleCommand = consumeHybrid("role_tool", msg.tool_call_id);
    }
    if (msg.type === "function_call_output" && msg.call_id != null) {
      fnCommand = consumeHybrid("function_call_output", msg.call_id);
    }
    if (Array.isArray(msg.content)) {
      msg.content.forEach((block, i) => {
        if (block?.type === "tool_result" && block.tool_use_id != null) {
          blockCommands.set(i, consumeHybrid("tool_result", block.tool_use_id));
        }
      });
    }
    if (!msg.tool_calls && !msg.function_call && !isErrorResult(msg)) {
      if (msg.role === "tool" && typeof msg.content === "string") {
        const text = tryCompress(msg.content, roleCommand ?? (opts.command || ""));
        if (text != null) next = { ...msg, content: text };
      } else if (msg.type === "function_call_output" && typeof msg.output === "string") {
        const text = tryCompress(msg.output, fnCommand ?? (opts.command || ""));
        if (text != null) next = { ...msg, output: text };
      } else if (Array.isArray(msg.content)) {
        let touched = false;
        const content = msg.content.map((block, i) => {
          if (!block || block.type !== "tool_result" || isErrorResult(block)) return block;
          const command = blockCommands.get(i) ?? (opts.command || "");
          if (typeof block.content === "string") {
            const text = tryCompress(block.content, command);
            if (text == null) return block;
            touched = true;
            return { ...block, content: text };
          }
          if (Array.isArray(block.content)) {
            const inner = block.content.map((b) => {
              if (!b || b.type !== "text" || typeof b.text !== "string") return b;
              const text = tryCompress(b.text, command);
              if (text == null) return b;
              touched = true;
              return { ...b, text };
            });
            return { ...block, content: inner };
          }
          return block;
        });
        if (touched) next = { ...msg, content };
      }
    }
    out.push(next);
    // Sekuensial: command pesan ini baru tersedia untuk hasil
    // BERIKUTNYA, bukan hasil di pesan yang sama/sebelumnya.
    registerCommands(msg, commandQueues);
  }
  return { messages: out, changedCount, savedChars };
}

// ── Style directives ────────────────────────────────────────────────────
// Teks ditulis sendiri (ringkas); konsepnya dari caveman/terse 9RouterX.
// open-sse/rtk/cavemanPrompts.js yang sudah hidup TIDAK diganti modul ini.
export const STYLE_DIRECTIVES = Object.freeze({
  "caveman-lite": "Answer tersely: drop filler and pleasantries, keep full sentences, keep all technical detail exact.",
  "caveman": "Answer like a terse caveman: short fragments, no filler, no pleasantries. Technical substance, code, and numbers stay exact. Drop the style for security warnings and irreversible actions.",
  "caveman-ultra": "Answer in minimal fragments. Abbreviate prose, never code, identifiers, or numbers. No filler at all. Drop the style for security warnings.",
  "terse": "Be terse: lead with the answer, no preamble, no recap, no closing offer. Prefer short sentences and lists over paragraphs.",
  "terse-ultra": "Be extremely terse: answer only, fewest words that stay unambiguous. No preamble, no recap.",
});

const STYLE_MARKER = "[yur-style]";

/** Sisipkan directive gaya ke body OpenAI/Anthropic. Idempoten, flag-gated. */
export function injectStyleDirective(body, style, opts = {}) {
  if (!body || typeof body !== "object" || !rtkEnabled(opts)) return { body, applied: false };
  const directive = STYLE_DIRECTIVES[style];
  if (!directive) return { body, applied: false };
  const text = `${STYLE_MARKER} ${directive}`;
  const clone = { ...body };
  if (typeof clone.system === "string") {
    if (clone.system.includes(STYLE_MARKER)) return { body, applied: false };
    clone.system = `${text}\n\n${clone.system}`;
    return { body: clone, applied: true };
  }
  if (Array.isArray(clone.system)) {
    if (clone.system.some((b) => typeof b?.text === "string" && b.text.includes(STYLE_MARKER))) {
      return { body, applied: false };
    }
    clone.system = [{ type: "text", text }, ...clone.system];
    return { body: clone, applied: true };
  }
  const msgs = Array.isArray(clone.messages) ? clone.messages : [];
  if (msgs.some((m) => typeof m?.content === "string" && m.content.includes(STYLE_MARKER))) {
    return { body, applied: false };
  }
  clone.messages = [{ role: "system", content: text }, ...msgs];
  return { body: clone, applied: true };
}
