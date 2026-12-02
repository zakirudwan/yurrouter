// Helper murni halaman API Keys v2 — logika yang sama dengan
// EndpointPageClient.js + KeyAccessControls.js, tanpa efek samping.

/** Samarkan key: 6 awal + • + 4 akhir (algoritma sama dengan halaman lama). */
export function maskKey(fullKey) {
  if (!fullKey || fullKey.length <= 10) return fullKey || "";
  return fullKey.slice(0, 6) + "•".repeat(fullKey.length - 10) + fullKey.slice(-4);
}

/** Key dibatasi tapi daftar izin kosong = tidak bisa memanggil apa pun. */
export function isKeyBlocked(key) {
  const access = key?.access || { restricted: false, allow: [] };
  return access.restricted === true && (access.allow || []).length === 0;
}

export function isKeyPaused(key) {
  return key?.isActive === false;
}

/**
 * Peringatan tingkat halaman, urutan sama dengan halaman lama:
 * endpoint terbuka tanpa key, lalu key yang tidak bisa dipakai.
 * `isRemoteHost` = halaman dibuka bukan dari localhost.
 */
export function pageWarnings({ keys = [], requireApiKey = false, isRemoteHost = false } = {}) {
  const warnings = [];
  if (isRemoteHost && !requireApiKey) {
    warnings.push({
      id: "exposed",
      message: "Endpoint terbuka tanpa API key — siapa pun yang bisa menjangkau alamat ini dapat memakainya.",
    });
  }
  const blocked = keys.filter(isKeyBlocked);
  if (blocked.length) {
    warnings.push({
      id: "blocked",
      message:
        blocked.length === 1
          ? `Key "${blocked[0].name}" tidak bisa dipakai: batas akses menyala tapi daftar izinnya kosong.`
          : `${blocked.length} key tidak bisa dipakai: batas akses menyala tapi daftar izinnya kosong.`,
    });
  }
  return warnings;
}

/** Ringkasan batas akses satu key untuk bagian "Batas akses". */
export function accessSummary(key) {
  const access = key?.access || { restricted: false, allow: [] };
  const allow = access.allow || [];
  if (!access.restricted) return { restricted: false, allow, label: "Tanpa batas — boleh memanggil semua combo dan model." };
  if (allow.length === 0) return { restricted: true, allow, label: "Dibatasi, tapi belum ada yang diizinkan." };
  return { restricted: true, allow, label: `Dibatasi — ${allow.length} diizinkan.` };
}

const TIER_LABELS = { light: "Ringan", medium: "Sedang", heavy: "Berat" };

/** Baris ringkasan aturan routing + templat (baca saja di S1). */
export function routingRows(key) {
  const rules = key?.routingRules || {};
  const rows = [];
  if (key?.keyGroup) rows.push({ label: "Grup", value: key.keyGroup });
  if (key?.keyTemplate) rows.push({ label: "Templat", value: key.keyTemplate });
  if (rules.allowCombos?.length) rows.push({ label: "Combo diizinkan", value: rules.allowCombos.join(", ") });
  if (rules.allowModels?.length) rows.push({ label: "Model diizinkan", value: rules.allowModels.join(", ") });
  if (rules.allowTiers?.length)
    rows.push({ label: "Tingkat diizinkan", value: rules.allowTiers.map((t) => TIER_LABELS[t] || t).join(", ") });
  if (rules.maxPower != null) rows.push({ label: "Kekuatan maks", value: `${rules.maxPower}/10` });
  if (rules.defaultTier) rows.push({ label: "Tingkat bawaan", value: TIER_LABELS[rules.defaultTier] || rules.defaultTier });
  if (key?.rpmLimit != null) rows.push({ label: "Batas RPM", value: String(key.rpmLimit) });
  if (key?.tpmLimit != null) rows.push({ label: "Batas TPM", value: String(key.tpmLimit) });
  return rows;
}

export function formatCreatedAt(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
}

/** Nama key wajib terisi (server menolak kosong dengan 400). */
export function validateKeyName(name) {
  const trimmed = String(name || "").trim();
  if (!trimmed) return { ok: false, error: "Nama key wajib diisi." };
  return { ok: true, name: trimmed };
}

/**
 * Access berikutnya setelah satu aksi batas akses — cerminan
 * KeyAccessControls.js: menambah entri menyalakan batas, menghapus
 * entri membiarkan batas menyala (bisa jadi kosong = terblokir,
 * persis perilaku legacy), mematikan batas mempertahankan daftar.
 * Duplikat ditolak tanpa memandang huruf besar/kecil.
 * Mengembalikan { ok, access } atau { ok:false, error }.
 */
export function nextAccess(key, action) {
  const access = key?.access || { restricted: false, allow: [] };
  const allow = [...(access.allow || [])];
  if (action.type === "restrict") {
    return { ok: true, access: { restricted: true, allow } };
  }
  if (action.type === "unrestrict") {
    return { ok: true, access: { restricted: false, allow } };
  }
  if (action.type === "add") {
    const entry = String(action.entry || "").trim();
    if (!entry) return { ok: false, error: "Isi nama combo atau model dulu." };
    if (allow.some((e) => e.toLowerCase() === entry.toLowerCase())) {
      return { ok: false, error: `"${entry}" sudah ada di daftar izin.` };
    }
    return { ok: true, access: { restricted: true, allow: [...allow, entry] } };
  }
  if (action.type === "remove") {
    return { ok: true, access: { restricted: true, allow: allow.filter((e) => e !== action.entry) } };
  }
  return { ok: false, error: "Aksi tidak dikenal." };
}

/** Terapkan key balikan server ke daftar lokal (tanpa mengubah urutan). */
export function replaceKey(keys, updated) {
  if (!updated?.id) return keys;
  return keys.map((k) => (k.id === updated.id ? { ...k, ...updated } : k));
}

/**
 * Usulan perbaikan satu ketukan untuk key terblokir (batas menyala,
 * daftar izin kosong) — cerminan KeyAccessControls legacy: izinkan
 * semua combo yang ada sekarang (batas tetap menyala); bila belum ada
 * combo sama sekali, usulannya mematikan batas akses. Belum ada yang
 * disimpan sampai pengguna mengonfirmasi diff-nya.
 */
export function blockedKeyFix(comboNames) {
  const names = [];
  for (const raw of comboNames || []) {
    const name = String(raw || "").trim();
    if (name && !names.some((n) => n.toLowerCase() === name.toLowerCase())) names.push(name);
  }
  if (names.length > 0) {
    return { mode: "allow-combos", after: names, access: { restricted: true, allow: names } };
  }
  return { mode: "unrestrict", after: [], access: { restricted: false, allow: [] } };
}
