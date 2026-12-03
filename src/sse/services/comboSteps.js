// YurRouter Fase C (item 22) — langkah combo: combo-ref + provider-wildcard.
//
// Bentuk `models` satu combo (kolom combos.models, JSON):
//   - string "provider/model" .............. langkah model (bentuk lama, tetap jalan)
//   - { type: "model", model } ............. sama dengan string (bentuk eksplisit)
//   - { type: "combo-ref", combo: "Nama" } . sisipkan anggota combo lain
//   - { type: "wildcard", pattern } ........ cocokkan glob terhadap model
//     provider yang terhubung (hanya `*` dan `?`, tanpa regex)
//
// Semantik ekspansi (dipakai semua handler — chat, image, tts, fetch, search):
//   - FLATTEN: ref disisipkan sebagai daftar model datar; strategi combo
//     induk (fallback/round-robin/smart/fusion) berlaku untuk seluruh
//     daftar hasil ekspansi. Tidak ada state round-robin/sticky "anak"
//     yang bisa bocor antar induk, karena tidak ada level anak saat
//     eksekusi — anak sudah diratakan di resolver.
//   - Siklus dicek DUA kali: saat simpan (DFS atas graf semua combo,
//     validateComboGraph) dan saat runtime (path-stack + kedalaman maks).
//     Diamond (combo sama dirujuk 2x dari cabang berbeda) BUKAN siklus:
//     path-stack dihapus saat kembali dari cabang, anggota di-dedupe.
//   - Batas: kedalaman maks 3, total anggota maks 50, waktu ekspansi
//     maks 5 dtk; wildcard maks 20 hasil per langkah.
//   - Langkah yang tidak menghasilkan apa pun (wildcard tanpa hasil,
//     ref ke combo yang tidak ada / tidak diizinkan) dilewati + peringatan,
//     bukan gagal total. Semua langkah kosong -> combo gagal dengan pesan
//     jelas (ditangani pemanggil dari `members.length === 0`).
//   - Keamanan (item 28+30): ekspansi menerima predikat opsional
//     `isComboAllowed(nama)`; ref ke combo yang predikatnya menolak
//     dilewati + dicatat di `blocked` (bukan diam-diam lolos). Penegak
//     key-access (keyAccess.js) memakai ini + closure transitif.
//
// Migrasi fail-open: entri `models` yang bentuknya tidak dikenal dilewati
// + peringatan, bukan error — combo datar lama tidak rusak.

import { getCombos, getComboByName } from "@/lib/localDb";
import { getProviderConnections, getModelHealthMapSync, listFreeCatalogEntries } from "@/lib/db/index.js";
import REGISTRY from "open-sse/providers/registry/index.js";
import { withFreeNoAuthProviders } from "@/lib/yur/freeNoAuth.js";

export const COMBO_MAX_DEPTH = 3;
export const COMBO_MAX_MEMBERS = 50;
export const COMBO_EXPAND_TIMEOUT_MS = 5000;
export const MAX_WILDCARD_MATCHES = 20;
export const WILDCARD_CACHE_TTL_MS = 60_000;

const lower = (s) => String(s).toLowerCase();

// Alias provider -> id kanonik (registry), sama seperti ladder.js.
const ALIAS_TO_ID = new Map();
// Id kanonik -> semua ejaan aliasnya (untuk pencocokan wildcard: pola
// "ag/gemini-*" harus cocok dengan entri kanonik "antigravity/gemini-*").
const ID_TO_ALIASES = new Map();
for (const entry of REGISTRY || []) {
  if (entry.alias) ALIAS_TO_ID.set(entry.alias, entry.id);
  for (const a of entry.aliases || []) ALIAS_TO_ID.set(a, entry.id);
  ALIAS_TO_ID.set(entry.id, entry.id);
  const variants = new Set([entry.id]);
  if (entry.alias) variants.add(entry.alias);
  for (const a of entry.aliases || []) variants.add(a);
  ID_TO_ALIASES.set(entry.id, [...variants]);
}
function canonicalProviderId(provider) {
  if (!provider) return provider;
  return ALIAS_TO_ID.get(provider) || provider;
}
export { canonicalProviderId };

/**
 * Normalisasi satu entri `models` menjadi langkah.
 * @returns {{step: object|null, warning: string|null}}
 */
export function normalizeStep(entry) {
  if (typeof entry === "string") {
    const model = entry.trim();
    if (!model) return { step: null, warning: null };
    return { step: { type: "model", model }, warning: null };
  }
  if (entry && typeof entry === "object") {
    if (entry.type === "model" && typeof entry.model === "string" && entry.model.trim()) {
      return { step: { type: "model", model: entry.model.trim() }, warning: null };
    }
    if (entry.type === "combo-ref" && typeof entry.combo === "string" && entry.combo.trim()) {
      return { step: { type: "combo-ref", combo: entry.combo.trim() }, warning: null };
    }
    if (entry.type === "wildcard" && typeof entry.pattern === "string" && entry.pattern.trim()) {
      return { step: { type: "wildcard", pattern: entry.pattern.trim() }, warning: null };
    }
    return { step: null, warning: `langkah combo tidak dikenal, dilewati: ${JSON.stringify(entry).slice(0, 120)}` };
  }
  return { step: null, warning: `langkah combo tidak dikenal, dilewati: ${String(entry).slice(0, 120)}` };
}

/** Label satu langkah untuk UI/log (string atau objek). */
export function stepLabel(entry) {
  const { step } = normalizeStep(entry);
  if (!step) return String(entry ?? "");
  if (step.type === "model") return step.model;
  if (step.type === "combo-ref") return `↪ ${step.combo}`;
  if (step.type === "wildcard") return `✳ ${step.pattern}`;
  return String(entry ?? "");
}

/** Apakah entri ini langkah combo-ref ke combo bernama `name`? */
export function isComboRefTo(entry, name) {
  const { step } = normalizeStep(entry);
  return !!step && step.type === "combo-ref" && lower(step.combo) === lower(name);
}

/** Daftar combo yang mereferensikan `name` (untuk blokir hapus/ganti nama). */
export function findComboReferrers(name, allCombos = []) {
  const out = [];
  for (const c of allCombos || []) {
    if (lower(c?.name) === lower(name)) continue;
    const models = Array.isArray(c?.models) ? c.models : [];
    if (models.some((m) => isComboRefTo(m, name))) out.push(c.name);
  }
  return out;
}

// ─── Wildcard ───────────────────────────────────────────────────────────────

/**
 * Glob -> RegExp: HANYA `*` (0+ karakter) dan `?` (1 karakter) yang istimewa;
 * semua karakter lain di-escape (tanpa regex). Cocokkan SELURUH string,
 * case-insensitive (normalisasi huruf).
 */
export function globToRegExp(pattern) {
  const escaped = String(pattern)
    .split("")
    .map((ch) => {
      if (ch === "*") return ".*";
      if (ch === "?") return ".";
      return ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("");
  return new RegExp(`^${escaped}$`, "i");
}

// Cache hasil wildcard: pola -> { at, matches, total, truncated }.
// TTL 60 dtk + invalidasi eksplisit saat sinkronisasi model.
const wildcardCache = new Map();
export function invalidateWildcardCache() {
  wildcardCache.clear();
}

/**
 * Semesta pencocokan wildcard: model dari koneksi AKTIF + provider free
 * no-auth LLM (opencode, devin-cli, pollinations — tanpa baris koneksi,
 * koneksi virtual noauth; yang semua koneksinya nonaktif tersingkir).
 * Sumber: model LLM registry provider hidup, model healthy di health
 * map (menutup model yang upstream layani tapi registry tidak daftarkan),
 * dan entri katalog free provider hidup. Modalitas non-chat
 * (image/tts/embedding/audio) disaring — jangan sampai model embedding
 * atau gambar masuk combo chat. Urutan deterministik: prioritas provider
 * (registry, naik), lalu id model (naik).
 * @returns {Promise<string[]>} "provider/model" (id kanonik provider)
 */
export async function listLiveProviderModels() {
  const [allConnections, catalog] = await Promise.all([
    // Semua koneksi: deteksi deactivated provider free no-auth.
    getProviderConnections().catch(() => []),
    listFreeCatalogEntries().catch(() => []),
  ]);
  const liveProviders = withFreeNoAuthProviders(
    (allConnections || [])
      .filter((c) => c && c.isActive !== false)
      .map((c) => canonicalProviderId(c.provider)),
    allConnections
  );
  const priority = new Map();
  for (const entry of REGISTRY || []) {
    priority.set(entry.id, entry.priority ?? 999);
    if (entry.alias) priority.set(canonicalProviderId(entry.alias), entry.priority ?? 999);
  }
  const NON_CHAT_ID = /(image|tts|embedding|audio)/i;
  const seen = new Set();
  const out = [];
  const add = (provider, model) => {
    if (!provider || !model) return;
    const modelStr = `${canonicalProviderId(provider)}/${model}`;
    const key = lower(modelStr);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(modelStr);
  };
  for (const entry of REGISTRY || []) {
    if (!liveProviders.has(entry.id)) continue;
    for (const m of entry.models || []) {
      if (!m?.id) continue;
      if (m.kind && m.kind !== "llm") continue;
      if (m.imageGen) continue;
      if (NON_CHAT_ID.test(m.id)) continue;
      add(entry.id, m.id);
    }
  }
  try {
    const healthMap = getModelHealthMapSync();
    for (const [key, row] of healthMap) {
      if (row?.status !== "healthy") continue;
      const slash = key.indexOf("/");
      if (slash <= 0) continue;
      const provider = key.slice(0, slash);
      const model = key.slice(slash + 1);
      if (!liveProviders.has(canonicalProviderId(provider))) continue;
      if (NON_CHAT_ID.test(model)) continue;
      add(provider, model);
    }
  } catch { /* health tak terbaca = lewati sumber ini */ }
  for (const e of catalog || []) {
    if (e.status !== "active" || e.routable !== 1) continue;
    if (!liveProviders.has(canonicalProviderId(e.provider))) continue;
    if (NON_CHAT_ID.test(e.modelId)) continue;
    add(e.provider, e.modelId);
  }
  out.sort((a, b) => {
    const pa = priority.get(canonicalProviderId(a.split("/")[0])) ?? 999;
    const pb = priority.get(canonicalProviderId(b.split("/")[0])) ?? 999;
    return pa - pb || a.localeCompare(b);
  });
  return out;
}

/**
 * Resolusi satu pola wildcard terhadap semesta live.
 * Pola dicocokkan terhadap bentuk kanonik ("antigravity/...") DAN semua
 * ejaan alias providernya ("ag/...") — pengguna menulis alias di mana-mana.
 * Anggota yang dikembalikan selalu bentuk kanonik.
 * @returns {Promise<{matches: string[], total: number, truncated: boolean}>}
 */
export async function resolveWildcard(pattern) {
  const cached = wildcardCache.get(pattern);
  if (cached && Date.now() - cached.at < WILDCARD_CACHE_TTL_MS) return cached;
  const re = globToRegExp(pattern);
  const universe = await listLiveProviderModels();
  const all = universe.filter((m) => {
    if (re.test(m)) return true;
    const slash = m.indexOf("/");
    if (slash <= 0) return false;
    const provider = m.slice(0, slash);
    const rest = m.slice(slash);
    for (const a of ID_TO_ALIASES.get(provider) || []) {
      if (re.test(`${a}${rest}`)) return true;
    }
    return false;
  });
  const result = {
    at: Date.now(),
    matches: all.slice(0, MAX_WILDCARD_MATCHES),
    total: all.length,
    truncated: all.length > MAX_WILDCARD_MATCHES,
  };
  wildcardCache.set(pattern, result);
  return result;
}

// ─── Ekspansi ───────────────────────────────────────────────────────────────

/**
 * Ekspansi daftar langkah menjadi model datar.
 * @param {Array} models langkah mentah (string | objek langkah)
 * @param {object} opts
 * @param {Array} [opts.combos] daftar combo yang sudah dimuat (hemat 1 query)
 * @param {Function} [opts.isComboAllowed] (nama) => boolean — ref ke combo
 *   yang ditolak dilewati + dicatat di `blocked` (keamanan item 28+30)
 * @param {string|null} [opts.ownerName] nama combo pemilik langkah ini
 *   (untuk jejak ekspansi)
 * @param {boolean} [opts.allowWildcard=true] — handler non-chat
 *   (fetch/search: anggotanya provider, bukan model chat) mematikan
 *   wildcard karena semestanya model chat; combo-ref tetap jalan.
 * @returns {Promise<{members: string[], expansion: Array<{combo, via, depth}>,
 *   warnings: string[], blocked: Array<{combo, reason, path?}>}>}
 */
export async function expandComboSteps(models, opts = {}) {
  const combos = opts.combos || (await getCombos().catch(() => []));
  const byName = new Map((combos || []).map((c) => [lower(c?.name), c]));
  const out = { members: [], expansion: [], warnings: [], blocked: [] };
  const seen = new Set();
  const deadline = Date.now() + COMBO_EXPAND_TIMEOUT_MS;

  async function walk(steps, ownerName, path, depth) {
    for (const raw of steps || []) {
      if (out.members.length >= COMBO_MAX_MEMBERS) {
        out.warnings.push(`batas ${COMBO_MAX_MEMBERS} anggota tercapai — sisa langkah dilewati`);
        return;
      }
      if (Date.now() > deadline) {
        out.warnings.push("batas waktu ekspansi tercapai — sisa langkah dilewati");
        return;
      }
      const { step, warning } = normalizeStep(raw);
      if (warning) {
        out.warnings.push(warning);
        continue;
      }
      if (!step) continue;
      if (step.type === "model") {
        const key = lower(step.model);
        if (!seen.has(key)) {
          seen.add(key);
          out.members.push(step.model);
        }
        continue;
      }
      if (step.type === "wildcard") {
        if (opts.allowWildcard === false) {
          out.warnings.push(`wildcard "${step.pattern}" tidak didukung di handler ini — langkah dilewati`);
          continue;
        }
        let res;
        try {
          res = await resolveWildcard(step.pattern);
        } catch {
          out.warnings.push(`wildcard "${step.pattern}" gagal diresolusi — langkah dilewati`);
          continue;
        }
        if (!res.matches.length) {
          out.warnings.push(`wildcard "${step.pattern}" tidak cocok dengan model apa pun — langkah dilewati`);
          continue;
        }
        if (res.truncated) {
          out.warnings.push(`wildcard "${step.pattern}" cocok ${res.total} model — dibatasi ${MAX_WILDCARD_MATCHES} pertama`);
        }
        for (const m of res.matches) {
          if (out.members.length >= COMBO_MAX_MEMBERS) break;
          const key = lower(m);
          if (!seen.has(key)) {
            seen.add(key);
            out.members.push(m);
          }
        }
        continue;
      }
      // combo-ref
      const target = step.combo;
      const tkey = lower(target);
      if (path.includes(tkey)) {
        const cycle = [...path, tkey].join(" → ");
        out.warnings.push(`siklus combo-ref terdeteksi: ${cycle} — ref dilewati`);
        out.blocked.push({ combo: target, reason: "cycle", path: [...path, tkey] });
        continue;
      }
      if (depth + 1 > COMBO_MAX_DEPTH) {
        out.warnings.push(`combo-ref "${target}" melebihi kedalaman maks ${COMBO_MAX_DEPTH} — dilewati`);
        continue;
      }
      if (opts.isComboAllowed && !opts.isComboAllowed(target)) {
        out.warnings.push(`combo-ref "${target}" tidak diizinkan key ini — dilewati`);
        out.blocked.push({ combo: target, reason: "not-allowed" });
        continue;
      }
      const targetCombo = byName.get(tkey);
      if (!targetCombo) {
        out.warnings.push(`combo-ref "${target}" tidak ditemukan — dilewati`);
        continue;
      }
      // Combo virtual (auto/smart, auto/free, auto/image, auto/tts) bukan
      // daftar model — tidak bisa dirujuk.
      if (targetCombo.kind && targetCombo.kind !== "llm") {
        out.warnings.push(`combo-ref "${target}" adalah combo virtual (kind ${targetCombo.kind}) — dilewati`);
        continue;
      }
      out.expansion.push({ combo: targetCombo.name, via: ownerName || null, depth: depth + 1 });
      await walk(targetCombo.models || [], targetCombo.name, [...path, tkey], depth + 1);
    }
  }

  await walk(models || [], opts.ownerName || null, opts.ownerName ? [lower(opts.ownerName)] : [], 0);
  return out;
}

/**
 * Ekspansi satu combo berdasarkan nama. Null bila combo tidak ditemukan.
 * @param {string} name
 * @param {object} opts diteruskan ke expandComboSteps (+ `combos` preload)
 */
export async function expandComboByName(name, opts = {}) {
  const combos = opts.combos || (await getCombos().catch(() => []));
  // Lookup NAMA combo itu EXACT (case-sensitive) — sama seperti getComboByName
  // di bawah dan getModelInfo: "MAIN" tidak boleh me-resolve ke combo "Main"
  // (key-access: "MAIN" me-route ke openai/MAIN, bukan ke combo; pencocokan
  // allow-list yang case-insensitive terjadi di keyAccess.js, bukan di sini).
  const combo = (combos || []).find((c) => c?.name === name)
    || (await getComboByName(name).catch(() => null));
  if (!combo) return null;
  const result = await expandComboSteps(combo.models || [], { ...opts, combos, ownerName: combo.name });
  return { ...result, combo };
}

// ─── Validasi saat simpan ────────────────────────────────────────────────────

/**
 * Validasi langkah combo SEBELUM disimpan (POST/PUT /api/combos).
 * - entri tak dikenal -> error
 * - combo-ref ke combo yang tidak ada -> error
 * - siklus (DFS + path-stack atas graf semua combo, combo yang diedit
 *   disubstitusi) -> error berisi jalur siklus
 * Diamond bukan siklus (path-stack, bukan visited global).
 * @param {object} args { name, models, allCombos }
 * @returns {{errors: string[], warnings: string[]}}
 */
export function validateComboGraph({ name, models, allCombos = [] }) {
  const errors = [];
  const warnings = [];
  const steps = Array.isArray(models) ? models : [];
  for (const raw of steps) {
    const { step, warning } = normalizeStep(raw);
    if (warning) errors.push(warning);
    if (step?.type === "wildcard" && !/[*?]/.test(step.pattern)) {
      warnings.push(`wildcard "${step.pattern}" tidak mengandung * atau ? — hanya cocok persis satu model`);
    }
  }
  // Graf: nama combo -> daftar nama combo-ref (case-insensitive).
  const graph = new Map();
  for (const c of allCombos || []) {
    if (lower(c?.name) === lower(name)) continue;
    const refs = [];
    for (const raw of Array.isArray(c?.models) ? c.models : []) {
      const { step } = normalizeStep(raw);
      if (step?.type === "combo-ref") refs.push(lower(step.combo));
    }
    graph.set(lower(c.name), refs);
  }
  const selfRefs = [];
  for (const raw of steps) {
    const { step } = normalizeStep(raw);
    if (step?.type === "combo-ref") selfRefs.push(lower(step.combo));
  }
  graph.set(lower(name), selfRefs);
  const known = new Set([...graph.keys()]);
  const byNameLower = new Map((allCombos || []).map((c) => [lower(c?.name), c]));
  // Ref ke combo yang tidak ada -> error (target harus sudah ada; penghapusan
  // combo yang masih dirujuk diblokir di DELETE, jadi ref tidak bisa yatim).
  // Ref ke combo virtual (auto/smart, auto/free, ...) -> error juga.
  for (const ref of selfRefs) {
    if (!known.has(ref)) errors.push(`combo-ref "${ref}" tidak ditemukan — buat dulu combo "${ref}" sebelum merujuknya`);
    else {
      const target = byNameLower.get(ref);
      if (target?.kind && target.kind !== "llm") {
        errors.push(`combo-ref "${ref}" adalah combo virtual (kind ${target.kind}) — hanya combo model biasa yang bisa dirujuk`);
      }
    }
  }
  // DFS + path-stack dari combo ini.
  const stack = [];
  const dfs = (node) => {
    if (stack.includes(node)) {
      const idx = stack.indexOf(node);
      errors.push(`siklus combo-ref terdeteksi: ${[...stack.slice(idx), node].join(" → ")}`);
      return;
    }
    stack.push(node);
    for (const next of graph.get(node) || []) dfs(next);
    stack.pop();
  };
  dfs(lower(name));
  return { errors, warnings };
}
