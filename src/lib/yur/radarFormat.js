// YurRouter Fase F (item 31) — format angka/limit untuk halaman Radar.
//
// Kolom katalog freeCatalog tidak selalu angka: monthlyTokenBudget adalah
// TEXT berisi deskripsi batas manusiawi ("$0.25/week shared recurring
// credit", "Kudos queue (no token cap)", "~3M") pada semua 426 baris —
// Number() membabi buta atas string itu menghasilkan NaN, yang tampil
// sebagai "NaN token/bulan" di setiap kartu penawaran.
//
// Aturan: angka (atau string numerik) diformat id-ID + satuan; string
// deskriptif non-numerik ditampilkan apa adanya (itu justru informatif);
// null/undefined/string kosong = tidak ada nilai.

export function fmtNum(v) {
  if (v === null || v === undefined) return "—";
  if (typeof v === "string" && v.trim() === "") return "—";
  const n = Number(v);
  if (!Number.isFinite(n)) return typeof v === "string" ? String(v) : "—";
  return n.toLocaleString("id-ID");
}

export function fmtLimit(v, unit) {
  if (v === null || v === undefined) return null;
  if (typeof v === "string" && v.trim() === "") return null;
  const n = Number(v);
  // Deskripsi batas manusiawi sudah lengkap sendiri — jangan tempeli satuan
  // ("$0.25/week shared recurring credit token/bulan" tidak masuk akal).
  if (!Number.isFinite(n)) return typeof v === "string" ? String(v) : null;
  return `${n.toLocaleString("id-ID")} ${unit}`;
}
